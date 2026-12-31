/**
 * The unwinding traps' pins: under `panic = "unwind"` a trap and
 * a `std/process` exit unwind through the try_table landing pads, and every
 * `defer` and every RC `Drop` between the trap and the export boundary runs
 * in reverse order; under `abort` (the default) the bytes and the behavior
 * are today's.
 *
 * Every scenario runs the real pipeline (compile + instantiate) and drives
 * the trap from the machinery the acceptance names: an out-of-bounds read
 * (kind 1), the exit handoff's throw, and a host callback re-entering an
 * export. The order law is observed through a Drop hook and deferred
 * prints over a shared audit array — expectations in code, no comments
 * parsed by any tool.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  lowerModule,
  readRhoAbi,
  RhoExit,
  RHO_DEBUG_NAMESPACE,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_INDEX_OOB,
  trapState,
} from "../src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import { buildUnwindPads } from "../src/unwind.js";
import type { EnumDef, IrFunc, IrModule } from "../src/index.js";

/** Compile a program under a panic mode; fail loudly on diagnostics and on
 * an unbalanced RC walk — every runtime pin here rides a build whose books
 * the balance verifier names clean. */
function compileOk(source: string, panic: "abort" | "unwind") {
  const result = compile(source, { build: { panic } });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.rcVerify?.ok, true, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  return result.wasm!;
}

/** The audit trail as text: println ends every call with its newline, so
 * the write chunks join into one deterministic string. */
function audit(chunks: string[]): string {
  return chunks.join("");
}

const NESTED_SCOPES_PROGRAM = [
  "struct Box { v: i32 }",
  "impl Drop for Box {",
  "  fn drop(mut self) { println(\"drop\", self.v); }",
  "}",
  "fn panicNow() {",
  "  let mut a: Array[i32] = Array.new();",
  "  a.push(1);",
  "  let x = a[9];",
  "}",
  "fn middle() {",
  "  let b = Box { v: 2 };",
  "  defer println(\"defer middle\");",
  "  panicNow();",
  "}",
  "fn outer() {",
  "  let c = Box { v: 3 };",
  "  defer println(\"defer outer\");",
  "  {",
  "    let d = Box { v: 4 };",
  "    defer println(\"defer block\");",
  "    middle();",
  "  }",
  "}",
  "fn main() -> i32 {",
  "  let e = Box { v: 5 };",
  "  defer println(\"defer main\");",
  "  outer();",
  "  0",
  "}",
].join("\n");

describe("unwind: a trap below three nested scopes runs their defers and drops in reverse order", () => {
  it("the audit trail is exact: innermost first, defers before each frame's drops, the exit check reads zero", async () => {
    const wasm = compileOk(NESTED_SCOPES_PROGRAM, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // The order law, held to the exact line: the unwinding visits the
    // frames innermost function first, and each function's pad replays ITS
    // defers (reverse registration — outer's pad carries the block's
    // registration ahead of its own) before dropping ITS frames' slots.
    assert.equal(audit(chunks), "defer middle\ndrop 2\ndefer block\ndefer outer\ndrop 4\ndrop 3\ndefer main\ndrop 5\n");
    // Everything the trapped call owned was released on the way out: the
    // leak answer reads zero (the exit check's unwind-build shape — under
    // abort the same program leaks its five boxes and two arrays).
    const leaked = (instance.exports["__rho_trap_leaked"] as () => number)();
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(live, 0, "every frame's objects were released on the unwind");
    assert.equal(leaked, 0);
    // The trap record is the trapping operation's own: kind 1, index 9.
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0);
  });

  it("under abort the same program is today's shape: no cleanup, the leak counted", async () => {
    const wasm = compileOk(NESTED_SCOPES_PROGRAM, "abort");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // No defer ran, no Drop ran: the trap stopped the call.
    assert.deepEqual(chunks, []);
    // The survivors are counted and readable — today's leak law.
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.ok(state.leaked >= 5, `the trapped call's objects survive (${state.leaked})`);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), state.leaked);
  });
});

describe("unwind: exit inside a defer-guarded block runs the defers", () => {
  it("the exit handoff unwinds the pads and throws RhoExit after them", async () => {
    const source = [
      'import "std/process" as process;',
      "struct Badge { name: string }",
      "impl Drop for Badge {",
      "  fn drop(mut self) { println(\"badge\", self.name); }",
      "}",
      "fn work() {",
      "  let b = Badge { name: \"alpha\" };",
      "  defer println(\"defer work\");",
      "  process.exit(3);",
      "}",
      "fn main() -> i32 {",
      "  let g = Badge { name: \"zeta\" };",
      "  defer println(\"defer main\");",
      "  work();",
      "  0",
      "}",
    ].join("\n");
    // The program needs the std dependency (a project-shaped resolve): the
    // std root is the repo's own std/ tree, the resolver joins the import
    // against it — the same shape tools/std-test-shared drives.
    const { compileProject } = await import("../src/index.js");
    const { readFileSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const here = dirname(fileURLToPath(import.meta.url));
    // The std dependency root is the canonical package tree (packages/std's
    // src/ source root), four levels up from the compiled test file; the
    // probe file stays at the repository root.
    const stdRoot = join(here, "..", "..", "..", "..", "packages", "std", "src");
    const project = compileProject(source, {
      build: { panic: "unwind" },
      path: join(here, "..", "..", "..", "..", "unwind-exit-probe.rho"),
      scopes: [{ dir: dirname(fileURLToPath(import.meta.url)), dependencies: [{ name: "std", root: stdRoot }] }],
      resolve: (p, importingFile) => {
        try {
          return readFileSync(p.startsWith("std/") ? join(stdRoot, p.slice(4)) : join(dirname(importingFile), p), "utf8");
        } catch {
          return null;
        }
      },
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const { rhoProcessGroupFor } = await import("../src/index.js");
    const groups = rhoProcessGroupFor(project.result.wasm!);
    const chunks: string[] = [];
    const instance = await instantiateRho(project.result.wasm!.slice(), (s) => chunks.push(s), () => null, {
      ...(groups !== undefined ? { imports: groups } : {}),
    });
    // The exit is NOT a trap: the host's shim throws RhoExit with the
    // status, after every pad between the call and the boundary ran.
    let status: number | undefined;
    try {
      (instance.exports["main"] as () => number)();
      assert.fail("exit never returns");
    } catch (e) {
      assert.ok(e instanceof RhoExit, `the exit surfaces as RhoExit, got ${e?.constructor?.name}`);
      status = (e as RhoExit).code;
    }
    assert.equal(status, 3);
    assert.equal(audit(chunks), "defer work\nbadge alpha\ndefer main\nbadge zeta\n");
    // Exit is not a trap: the record stays clean, the instance usable.
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("unwind: a trap in a callback re-entered from a host call", () => {
  it("unwinds to the re-entrant frame's boundary; the host's recovery lets the caller finish; the budget still bites", async () => {
    // The host callback re-enters the module through the export door it
    // holds (the glue's own shape): outer calls `recurse`, the host calls
    // the `reentrant` export, whose frame traps below a defer-guarded
    // scope. The trap surfaces at the host's INNERMOST shim as the ordinary
    // RuntimeError — the re-entrant frame's pad ran to its own boundary —
    // and the host's recovery (catch, answer 0) lets every frame above
    // continue: reentrant's next depth exits normally, outer exits
    // normally, and the next entry computes exactly.
    const source = [
      "struct Kit { id: i32 }",
      "impl Drop for Kit {",
      "  fn drop(mut self) { println(\"kit\", self.id); }",
      "}",
      "extern \"host\" fn recurse(depth: i32) -> i32;",
      "pub fn reentrant(depth: i32) -> i32 {",
      "  let k = Kit { id: 7 };",
      "  defer println(\"defer reentrant\");",
      "  if depth > 0 {",
      "    return recurse(depth - 1);",
      "  }",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(0);",
      "  let x = a[4];",
      "  0",
      "}",
      "pub fn probe() -> i32 { 41 }",
      "pub fn outer() -> i32 {",
      "  let k = Kit { id: 8 };",
      "  defer println(\"defer outer\");",
      "  recurse(1)",
      "}",
      "fn spin(n: i32) -> i32 {",
      "  if n == 0 { 0 } else { 1 + spin(n - 1) }",
      "}",
      "pub fn deep(n: i32) -> i32 { spin(n) }",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    let recovered = false;
    let instance: WebAssembly.Instance | undefined;
    const host = {
      recurse(depth: number): number {
        // Re-enter through the export door; the deepest level traps, and
        // THIS shim recovers the way a glue's callback may.
        try {
          return (instance!.exports["reentrant"] as (d: number) => number)(depth);
        } catch (e) {
          assert.ok(e instanceof WebAssembly.RuntimeError, `the re-entry traps, got ${e?.constructor?.name}`);
          recovered = true;
          return 0;
        }
      },
    };
    instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null, { imports: { host } });
    assert.equal((instance.exports["outer"] as () => number)(), 0, "the recovery handed 0 back");
    assert.equal(recovered, true, "the trap surfaced at the host's shim");
    // The trapped frame's pad ran to ITS boundary; the frames above the
    // recovery exited through their own normal paths (their pads' defers
    // replayed at the natural ends, so the pads' guards skip them there).
    assert.equal(
      audit(chunks),
      "defer reentrant\nkit 7\ndefer reentrant\nkit 7\ndefer outer\nkit 8\n",
    );
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    // The next entry answers exactly, and the frame budget still bites: a
    // recursion past the ceiling traps with the budget's own record, its
    // unwinding released the deep frames' locals, and the restore left a
    // sane counter for every later entry.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.throws(() => (instance.exports["deep"] as (n: number) => number)(1000000), WebAssembly.RuntimeError);
    const state = trapState(instance);
    assert.equal(state.kind, 4, "the budget-exceeded record");
    assert.equal(state.leaked, 0, "the unwind released the deep frames' locals");
  });

  it("a trap that propagates through the callback fails the outer call; the next entry starts clean", async () => {
    const source = [
      "extern \"host\" fn recurse(depth: i32) -> i32;",
      "pub fn reentrant(depth: i32) -> i32 {",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(2);",
      "  let x = a[6];",
      "  depth",
      "}",
      "pub fn outer() -> i32 { recurse(0) }",
      "pub fn probe() -> i32 { 41 }",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    let instance: WebAssembly.Instance | undefined;
    const host = {
      recurse(depth: number): number {
        // No recovery: the trap propagates through the shim into the
        // caller's frames (a wasm trap is not a catchable exception).
        return (instance!.exports["reentrant"] as (d: number) => number)(depth);
      },
    };
    instance = await instantiateRho(wasm.slice(), () => {}, () => null, { imports: { host } });
    assert.throws(() => (instance.exports["outer"] as () => number)(), WebAssembly.RuntimeError);
    const state = trapState(instance);
    assert.equal(state.kind, 1, "the out-of-bounds record, written at the boundary");
    // The next export entry starts clean (the entry law): the probe answers
    // exactly and the record is cleared at its door.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });
});

describe("unwind: abort stays byte-identical; the pad facts are unwind-only", () => {
  it("panic unset, panic abort, and the pre-flag emitter agree byte for byte", () => {
    const programs = [
      NESTED_SCOPES_PROGRAM,
      "fn main() -> i32 { 7 }",
      "fn main() { let mut a: Array[string] = Array.new(); a.push(\"x\"); defer println(a[0]); }",
    ];
    for (const source of programs) {
      const unset = compile(source);
      assert.equal(unset.ok, true);
      const abort = compile(source, { build: { panic: "abort" } });
      assert.equal(abort.ok, true);
      assert.deepEqual(unset.wasm, abort.wasm, "unset and abort agree");
      const unwind = compile(source, { build: { panic: "unwind" } });
      assert.equal(unwind.ok, true);
      assert.notDeepEqual(unset.wasm, unwind.wasm, "the unwind build differs (the pads and the tier)");
      // The tier records only in the unwind build.
      assert.equal(readRhoAbi(unset.wasm!)?.features.includes("exception-handling"), false);
      assert.equal(readRhoAbi(unwind.wasm!)?.features.includes("exception-handling"), true);
    }
  });

  it("a normal (non-trapping) run under unwind answers exactly and leaks nothing — the pads cost nothing on the happy path", async () => {
    const source = [
      "struct Box { v: i32 }",
      "impl Drop for Box {",
      "  fn drop(mut self) { println(\"drop\", self.v); }",
      "}",
      "fn main() -> i32 {",
      "  let b = Box { v: 1 };",
      "  defer println(\"defer main\");",
      "  {",
      "    let c = Box { v: 2 };",
      "    defer println(\"defer block\");",
      "  }",
      "  println(\"before return\");",
      "  9",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.equal((instance.exports["main"] as () => number)(), 9);
    // The natural exits replay exactly as the abort build's frame law runs
    // them: each defer at its scope's end (the block's before the tail
    // statement), the frames' boxes at the function's frame-end walk.
    assert.equal(audit(chunks), "defer block\nbefore return\ndefer main\ndrop 2\ndrop 1\n");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("unwind: a v128 local under the pads", () => {
  // The boundary landing's payload scratch is declared after the
  // function's own wasm locals — an INDEX-space position. The frame's
  // byte-unit count is not that position: a v128 slot weighs two units
  // but takes one index, so a base read off the unit count points the
  // scratch past the declared locals and hands the engine an invalid
  // module. The pin: any function carrying a vector local instantiates
  // and answers under the pads.
  it("a function carrying a v128 local instantiates and answers under unwind", async () => {
    const source = "fn main() -> i32 { let v = (1.0f32).f32x4Splat(); return v.f32x4ExtractLane(0) as i32; }";
    const wasm = compileOk(source, "unwind");
    const instance = await instantiateRho(wasm.slice(), () => null);
    assert.equal((instance.exports["main"] as () => number)(), 1);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("the boundary scratch lands where the declared locals end, v128 slots included", async () => {
    // A v128 local riding a heap sibling: the entry's scratch must sit
    // after the vector slot's one index, not after its two frame units.
    const source = [
      "fn main() -> i32 {",
      "  let mut xs: Array[f32] = Array.new(4, fn(i: i32) -> f32 { (i + 2) as f32 });",
      "  let v = xs.loadF32x4(0).bits();",
      "  return v.f32x4ExtractLane(0) as i32;",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const instance = await instantiateRho(wasm.slice(), () => null);
    assert.equal((instance.exports["main"] as () => number)(), 2);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

// ---------------------------------------------------------------------------
// The trap-in-cleanup edges: a trap inside a defer's own work (the natural
// replay's and the pad's replay's own answers), the boundary landing under a
// trap during its own cleanup, the exit landing's deferred exit and trapping
// defer, the panic hook's own failure, loops whose slots hold heap values,
// the two modes' happy-path agreement, the instrumented builds, and the
// landing-pad refusal ladder. The replay law's answers, pinned.
// ---------------------------------------------------------------------------

/** A project-shaped unwind compile for the rows that need the std
 * dependency (`process.exit`) or the hook's composite core route. Returns
 * an instantiate function so one compile serves several instantiations. */
async function compileProjectUnwind(source: string) {
  const { compileProject, rhoProcessGroupFor } = await import("../src/index.js");
  const { readFileSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const here = dirname(fileURLToPath(import.meta.url));
  // The std dependency root is the canonical package tree (packages/std's
  // src/ source root), four levels up from the compiled test file; the
  // probe file stays at the repository root.
  const stdRoot = join(here, "..", "..", "..", "..", "packages", "std", "src");
  const project = compileProject(source, {
    build: { panic: "unwind" },
    path: join(here, "..", "..", "..", "..", "unwind-edge-probe.rho"),
    scopes: [{ dir: here, dependencies: [{ name: "std", root: stdRoot }] }],
    resolve: (p, importingFile) => {
      try {
        return readFileSync(p.startsWith("std/") ? join(stdRoot, p.slice(4)) : join(dirname(importingFile), p), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  const groups = rhoProcessGroupFor(project.result.wasm!);
  return async () => {
    const chunks: string[] = [];
    const instance = await instantiateRho(project.result.wasm!.slice(), (s) => chunks.push(s), () => null, {
      ...(groups !== undefined ? { imports: groups } : {}),
    });
    return { chunks, instance };
  };
}

describe("unwind: a trap inside a defer's own work", () => {
  const TRAPPING_DEFER_SOURCE = [
    "struct Tag { id: i32 }",
    "impl Drop for Tag {",
    "  fn drop(mut self) { println(\"drop\", self.id); }",
    "}",
    "fn boom() {",
    "  println(\"boom enter\");",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    "  let x = a[9];",
    "}",
    "pub fn probe() -> i32 { 41 }",
    "fn main() -> i32 {",
    "  let g = Tag { id: 3 };",
    "  defer println(\"defer main\");",
    "  {",
    "    defer boom();",
    "  }",
    "  println(\"after\");",
    "  0",
    "}",
  ].join("\n");

  it("the natural replay's trap unwinds: the boundary replays the still-armed defers, drops the frames, and the already-run registration never runs twice", async () => {
    const wasm = compileOk(TRAPPING_DEFER_SOURCE, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // The block's defer ran naturally and trapped mid-action ("boom enter"
    // printed exactly once — the pad's guard skips the disarmed
    // registration); the still-armed defer replays in main's pad, then the
    // frame's tag drops. "after" never prints — the trap unwound past it.
    assert.equal(audit(chunks), "boom enter\ndefer main\ndrop 3\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB, "the record is the defer's own trap");
    assert.equal(state.leaked, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    // The instance stays usable: the next entry answers and starts clean.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });

  it("under abort the same program is today's shape: the defer ran, nothing cleaned up, the leak counted", async () => {
    const wasm = compileOk(TRAPPING_DEFER_SOURCE, "abort");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    assert.deepEqual(audit(chunks), "boom enter\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB, "the same record, both modes");
    assert.ok(state.leaked >= 2, `the tag and boom's array survive (${state.leaked})`);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), state.leaked);
  });

  it("the boundary's own pad replay trapping still ends as today's trap: the record is the inner trap's own, the state restored", async () => {
    // main's body traps (a division fault, kind 3); the boundary's pad
    // replays the deferred boom, whose own trap (an out-of-bounds read,
    // kind 1) fires INSIDE the landing — the last handler. The guard ends
    // the run at the ordinary `unreachable` with the inner trap's record
    // (the kind word stays the trapping operation's own), never as an
    // uncaught tag at the host.
    const source = [
      "fn boom() {",
      "  println(\"boom enter\");",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(1);",
      "  let x = a[9];",
      "}",
      "fn divpair(n: i32, d: i32) -> i32 { n / d }",
      "pub fn probe() -> i32 { 41 }",
      "fn main() -> i32 {",
      "  defer boom();",
      "  let z = divpair(1, 0);",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError,
      "the host sees today's trap, not an uncaught tag");
    assert.equal(audit(chunks), "boom enter\n", "the defer ran exactly once, in the boundary's pad");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB, "the inner trap's kind wins over the outer division fault");
    assert.equal(state.leaked, 0, "boom's own pad released its frame before the rethrow");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    // The restore ran: the next entry answers exactly and starts clean.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });

  it("an intermediate frame's pad replay trapping escapes to the next enclosing handler: the enclosing cleanup runs, nothing twice, the record the inner trap's own", async () => {
    // middle's pad replays boom (a division fault) while unwinding
    // victim's out-of-bounds trap; the escape skips the REST of middle's
    // pad and lands in main's handler — main's defer still replays, the
    // unwinding still terminates at the boundary, and the record names the
    // innermost failure.
    const source = [
      "fn divpair(n: i32, d: i32) -> i32 { n / d }",
      "fn boom() {",
      "  println(\"boom enter\");",
      "  let z = divpair(1, 0);",
      "}",
      "fn victim() {",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(1);",
      "  let x = a[9];",
      "}",
      "fn middle() {",
      "  defer boom();",
      "  victim();",
      "}",
      "pub fn probe() -> i32 { 41 }",
      "fn main() -> i32 {",
      "  defer println(\"defer main\");",
      "  middle();",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    assert.equal(audit(chunks), "boom enter\ndefer main\n", "each action ran exactly once, the enclosing pad included");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_DIV_FAULT, "the record is the innermost trap's own, not victim's out-of-bounds");
    // The instance survives the escape: the next entry answers and starts clean.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });
});

describe("unwind: the exit landing's own work", () => {
  it("a deferred exit during the exit unwinding hands its own status to the host; the record stays clean and the instance usable", async () => {
    const make = await compileProjectUnwind([
      'import "std/process" as process;',
      "pub fn probe() -> i32 { 41 }",
      "fn main() -> i32 {",
      "  defer process.exit(7);",
      "  process.exit(3);",
      "  0",
      "}",
    ].join("\n"));
    const { chunks, instance } = await make();
    let status: number | undefined;
    try {
      (instance.exports["main"] as () => number)();
      assert.fail("exit never returns");
    } catch (e) {
      assert.ok(e instanceof RhoExit, `the exit surfaces as RhoExit, got ${e?.constructor?.name}`);
      status = (e as RhoExit).code;
    }
    assert.equal(status, 7, "the deferred exit's status wins — the last requested exit hands to the host");
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 }, "exit is not a trap, even mid-cleanup");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    // The instance stays usable after the exit unwound its pads.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
    assert.equal(audit(chunks), "");
  });

  it("a defer that traps during the exit unwinding ends as today's trap with the record written", async () => {
    const make = await compileProjectUnwind([
      'import "std/process" as process;',
      "fn boom() {",
      "  println(\"boom enter\");",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(1);",
      "  let x = a[9];",
      "}",
      "fn main() -> i32 {",
      "  defer boom();",
      "  process.exit(3);",
      "  0",
      "}",
    ].join("\n"));
    const { chunks, instance } = await make();
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError,
      "the trapping defer during the exit cleanup ends the run, not an uncaught tag");
    assert.equal(audit(chunks), "boom enter\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB, "the defer's own trap record replaces the abandoned exit");
    assert.equal(state.leaked, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("unwind: a panic hook's own failure at the boundary", () => {
  it("a hook that traps ends as today's trap with the hook's own record; it never fires twice", async () => {
    const make = await compileProjectUnwind([
      "fn hook(t: TrapInfo) {",
      "  println(\"hook fires\");",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(0);",
      "  let x = a[5];",
      "}",
      "fn divpair(n: i32, d: i32) -> i32 { n / d }",
      "fn main() -> i32 {",
      "  setPanicHook(hook);",
      "  let z = divpair(1, 0);",
      "  0",
      "}",
    ].join("\n"));
    const { chunks, instance } = await make();
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError,
      "the hook's failure ends the run at the ordinary trap, not an uncaught tag");
    assert.equal(audit(chunks), "hook fires\n", "the hook fired exactly once — the failure never recurses");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB, "the record is the hook's own trap, over the division fault that armed it");
    assert.ok(state.leaked <= 0, `nothing of the program's frames survived the unwinding (${state.leaked})`);
    assert.ok((instance.exports["__rho_live_objects"] as () => number)() <= 0);
  });

  it("a hook that exits during its fire hands the status through the landing; the armed trap's record stands", async () => {
    const make = await compileProjectUnwind([
      'import "std/process" as process;',
      "fn hook(t: TrapInfo) {",
      "  println(\"hook fires\");",
      "  process.exit(7);",
      "}",
      "fn main() -> i32 {",
      "  setPanicHook(hook);",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(1);",
      "  let x = a[9];",
      "  0",
      "}",
    ].join("\n"));
    const { chunks, instance } = await make();
    let status: number | undefined;
    try {
      (instance.exports["main"] as () => number)();
      assert.fail("exit never returns");
    } catch (e) {
      assert.ok(e instanceof RhoExit, `the hook's exit surfaces as RhoExit, got ${e?.constructor?.name}`);
      status = (e as RhoExit).code;
    }
    assert.equal(status, 7);
    assert.equal(audit(chunks), "hook fires\n");
    // The record was written by the boundary before the fire; the exit
    // handed to the host leaves it standing (exit is not a trap; only an
    // entry clears the record).
    assert.equal(trapState(instance).kind, TRAP_KIND_INDEX_OOB);
  });
});

describe("unwind: a trap around a loop whose slots hold heap values", () => {
  it("a trap below the loop: every completed iteration dropped at its natural end, the pad's walk reads the zeroed slots as no-ops", async () => {
    const source = [
      "struct Tag { id: i32 }",
      "impl Drop for Tag {",
      "  fn drop(mut self) { println(\"drop\", self.id); }",
      "}",
      "fn main() -> i32 {",
      "  let mut i = 0;",
      "  while i < 3 {",
      "    let t = Tag { id: i };",
      "    i = i + 1;",
      "  }",
      "  let mut a: Array[i32] = Array.new();",
      "  a.push(7);",
      "  let x = a[9];",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // Exactly three drops — one per iteration, at its own scope's end; the
    // pad's drop walk re-reads those slots as zeros and never prints again.
    assert.equal(audit(chunks), "drop 0\ndrop 1\ndrop 2\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0, "the array the trap interrupted is released by the pad");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a trap inside the loop: the interrupted iteration's slots drop in the pad, reverse-initialization order, every earlier iteration's exactly once", async () => {
    const source = [
      "struct Tag { id: i32 }",
      "impl Drop for Tag {",
      "  fn drop(mut self) { println(\"drop\", self.id); }",
      "}",
      "fn spin(stop: i32) -> i32 {",
      "  let mut i = 0;",
      "  while i < 5 {",
      "    let t = Tag { id: i };",
      "    let mut a: Array[i32] = Array.new();",
      "    a.push(i);",
      "    if i == stop { let x = a[9]; }",
      "    i = i + 1;",
      "  }",
      "  0",
      "}",
      "fn main() -> i32 { spin(3); 0 }",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // Iterations 0-2 completed (their drops at each scope's end); the trap
    // hit iteration 3 mid-body, and its tag dropped from the PAD — "drop 3"
    // is the pad's, the interrupted scope never reached its natural end.
    assert.equal(audit(chunks), "drop 0\ndrop 1\ndrop 2\ndrop 3\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0, "nothing leaked: the interrupted iteration's array and tag released");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("unwind: the two modes agree on the happy path", () => {
  it("the same program's non-trapping run prints the same trail and returns the same value under abort and unwind", async () => {
    const source = [
      "struct Box { v: i32 }",
      "impl Drop for Box {",
      "  fn drop(mut self) { println(\"drop\", self.v); }",
      "}",
      "fn main() -> i32 {",
      "  let b = Box { v: 1 };",
      "  defer println(\"defer main\");",
      "  {",
      "    let c = Box { v: 2 };",
      "    defer println(\"defer block\");",
      "  }",
      "  println(\"before return\");",
      "  9",
      "}",
    ].join("\n");
    const trails: string[] = [];
    const values: number[] = [];
    for (const panic of ["abort", "unwind"] as const) {
      const wasm = compileOk(source, panic);
      const chunks: string[] = [];
      const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
      values.push((instance.exports["main"] as () => number)());
      trails.push(audit(chunks));
      assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, `live objects under ${panic}`);
    }
    assert.deepEqual(values, [9, 9]);
    assert.equal(trails[0], trails[1], "the natural replay order is the pads' replay order");
    assert.equal(trails[0], "defer block\nbefore return\ndefer main\ndrop 2\ndrop 1\n");
  });
});

describe("unwind: the instrumented builds across a trap", () => {
  const INSTRUMENTED_SOURCE = [
    "struct Box { v: i32 }",
    "impl Drop for Box {",
    "  fn drop(mut self) { println(\"drop\", self.v); }",
    "}",
    "fn middle() {",
    "  let b = Box { v: 2 };",
    "  defer println(\"defer middle\");",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    "  let x = a[9];",
    "}",
    "pub fn probe() -> i32 { let v = 41; v }",
    "pub fn oob(n: i32) -> i32 {",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(n);",
    "  let x = a[9];",
    "  0",
    "}",
    "fn main() -> i32 {",
    "  let e = Box { v: 5 };",
    "  defer println(\"defer main\");",
    "  middle();",
    "  0",
    "}",
  ].join("\n");

  it("a debug unwind build: the pads run over the shadow-stack build, the restore leaves a sane counter, and a second entry traps with its own record", async () => {
    const wasm = compile(INSTRUMENTED_SOURCE, { build: { panic: "unwind", debug: true } });
    assert.equal(wasm.ok, true, JSON.stringify(wasm.diagnostics));
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.wasm!.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    assert.equal(audit(chunks), "defer middle\ndrop 2\ndefer main\ndrop 5\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0);
    // The next entry answers exactly (the restore left a sane counter), and
    // a SECOND trap writes its own kind over a sane shadow stack.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
    assert.throws(() => (instance.exports["oob"] as (n: number) => number)(3), WebAssembly.RuntimeError);
    const second = trapState(instance);
    assert.equal(second.kind, TRAP_KIND_INDEX_OOB, "the second trap's own record");
    assert.equal(second.leaked, 0, "the second unwinding released its frames too");
    assert.equal((instance.exports["probe"] as () => number)(), 41);
  });

  it("a step-hook unwind build: the steps fire, the trap unwinds its pads, and the instance still steps for the next entry", async () => {
    const wasm = compile(INSTRUMENTED_SOURCE, { build: { panic: "unwind", debug: "full" } });
    assert.equal(wasm.ok, true, JSON.stringify(wasm.diagnostics));
    const chunks: string[] = [];
    let steps = 0;
    const instance = await instantiateRho(wasm.wasm!.slice(), (s) => chunks.push(s), () => null, {
      imports: { [RHO_DEBUG_NAMESPACE]: { step: () => { steps++; } } },
    });
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    assert.ok(steps > 0, "the step hook drove the instrumented build");
    assert.equal(audit(chunks), "defer middle\ndrop 2\ndefer main\ndrop 5\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0);
    // The instance stays usable: the next entry steps again through the
    // same hook.
    const before = steps;
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.ok(steps > before, "the next entry still steps");
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });
});

describe("unwind: a value-struct-returning padded function (the multi-value wrapper)", () => {
  it("a `mut self` method's flattened results ride the wrapper's typed blocks on both paths — the trap unwinding included", async () => {
    // bump returns a value struct: its wrapper's outermost block carries the
    // flattened member results (the multi-value blocktype, interned), and
    // its pad (the defer plus the array slot) composes under that shape.
    // The happy call answers through the wrapper's normal path; the
    // trapping call unwinds through the same typed blocks to the boundary.
    const source = [
      "struct Pair { a: i32, b: i32 }",
      "impl Pair {",
      "  fn bump(mut self, by: i32) -> Pair {",
      "    defer println(\"defer bump\");",
      "    if by < 0 {",
      "      let mut arr: Array[i32] = Array.new();",
      "      arr.push(0);",
      "      let x = arr[9];",
      "    }",
      "    self.a = self.a + by;",
      "    self",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let mut p = Pair { a: 1, b: 2 };",
      "  let q = p.bump(5);",
      "  println(\"q\", q.a);",
      "  let r = p.bump(-1);",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // The happy call's defer at its natural end, the answer printed, then
    // the trapping call's defer from the pad (the trap hit mid-body — the
    // natural replay never ran).
    assert.equal(audit(chunks), "defer bump\nq 6\ndefer bump\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0, "the trapping bump's array released by its own pad");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a unit-returning `mut self` method's writeback members ride the wrapper the same way", async () => {
    // scale mutates its value-struct receiver in place: the writeback
    // channel's member values are extra results every return path pushes —
    // the wrapper's typed blocks carry them, the trap landing included.
    const source = [
      "struct Pair { a: i32, b: i32 }",
      "impl Pair {",
      "  fn scale(mut self, k: i32) {",
      "    defer println(\"defer scale\");",
      "    if k < 0 {",
      "      let mut arr: Array[i32] = Array.new();",
      "      arr.push(0);",
      "      let x = arr[9];",
      "    }",
      "    self.a = self.a * k;",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let mut p = Pair { a: 3, b: 4 };",
      "  p.scale(2);",
      "  println(\"p\", p.a);",
      "  let mut r = Pair { a: 1, b: 1 };",
      "  r.scale(-1);",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // The happy scale's defer at its natural end and the writeback read;
    // the trapping scale's defer from the pad, its array released there.
    assert.equal(audit(chunks), "defer scale\np 6\ndefer scale\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("unwind: the landing-pad refusal ladder (E9001)", () => {
  /** A real pipeline's main, then rc-insert — the facts every pad composes
   * from; each row mutates one fact into a malformed shape and holds the
   * refusal to its own named message (no generic cover-all). */
  function loweredMain(): { module: IrModule; fn: IrFunc } {
    const res = check([
      "struct Box { v: i32 }",
      "fn main() -> i32 {",
      "  let b = Box { v: 1 };",
      "  let mut n = 0;",
      "  n = n + 1;",
      "  0",
      "}",
    ].join("\n"));
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const ir = lowerModule(res, { panic: true });
    // The insertion through the manager's rc-insert selection — the
    // registered pass the full compile runs, never a hand-rolled call list.
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: ["rc-insert"],
    });
    const main = ir.funcs.find((f) => f.name === "main");
    assert.ok(main !== undefined);
    const heap = main.locals.find((l) => l.heap === true);
    assert.ok(heap !== undefined, "the box is a heap slot");
    return { module: ir, fn: main };
  }

  it("a pad drop naming a local the function does not declare refuses with its own message", () => {
    const { module, fn } = loweredMain();
    fn.unwindFrames = [[99]];
    const result = buildUnwindPads(module);
    assert.equal(result.ok, false);
    assert.deepEqual(result.diagnostics.map((d) => d.message), [
      "pad drop names local #99, which the function does not declare",
    ]);
  });

  it("a pad drop naming a non-heap slot refuses with the slot's own name", () => {
    const { module, fn } = loweredMain();
    const scalar = fn.locals.find((l) => l.heap !== true && l.name !== undefined && !l.name!.startsWith("$"));
    assert.ok(scalar !== undefined, "the program carries a named scalar local");
    fn.unwindFrames = [[scalar.index]];
    const result = buildUnwindPads(module);
    assert.equal(result.ok, false);
    assert.deepEqual(result.diagnostics.map((d) => d.message), [
      `pad drop names '${scalar.name}', which is not a heap slot`,
    ]);
  });

  it("a pad dropping one slot twice refuses naming the slot", () => {
    const { module, fn } = loweredMain();
    const heap = fn.locals.find((l) => l.heap === true)!;
    fn.unwindFrames = [[heap.index], [heap.index]];
    const result = buildUnwindPads(module);
    assert.equal(result.ok, false);
    assert.deepEqual(result.diagnostics.map((d) => d.message), [
      `pad drops '${heap.name}' twice`,
    ]);
  });

  it("a pad defer replaying over an already-consumed slot refuses through the balance verifier's own voice", () => {
    const { module, fn } = loweredMain();
    const heap = fn.locals.find((l) => l.heap === true)!;
    const scratch = fn.locals.find((l) => l.heap !== true)!;
    fn.unwindFrames = [[heap.index]];
    fn.padDefers = [
      {
        k: "if",
        cond: scratch.index,
        then: [
          { k: "storeLocal", src: heap.index, dst: scratch.index, wasm: "i32" },
          { k: "dupReg", reg: heap.index },
        ],
        else: [],
      },
    ];
    const result = buildUnwindPads(module);
    assert.equal(result.ok, false);
    assert.deepEqual(result.diagnostics.map((d) => d.message), [
      `pad defer: dupReg on non-owned slot '${heap.name}'`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// The guarded-layout pins: a user-declared enum whose payload slot carries a
// heap handle qualifies INLINE (the guarded lever — a tag word plus the
// guarded handle word, no heap record), and the audit's two rides over a
// trap had no fixture: a defer whose capture is such a group, and the boxed
// enum whose variant slot embeds the group member-wise (the disposal walk's
// embedded twin). Every pin asserts the RC balance verifier named the build
// clean (compileOk's law), the landing's live count, and the exact trail.
// ---------------------------------------------------------------------------

/** The layout premise behind both fixtures: the payload enum rides the
 * guarded inline layout and the embedding enum boxes (the nested-guard
 * refusal), so the fixtures below exercise exactly the rides they name. */
function assertGuardedFixtureLayouts(ir: { enums: EnumDef[] }): void {
  const opt = ir.enums.find((e) => e.name === "Opt");
  assert.ok(opt !== undefined, "the fixture declares Opt");
  assert.equal(opt.inline, true, "Opt rides the inline layout");
  assert.equal(opt.variants[0]!.slots[0]!.heap, true, "Opt's payload slot is the guarded heap handle");
  const outer = ir.enums.find((e) => e.name === "Outer");
  if (outer === undefined) return;
  assert.notEqual(outer.inline, true, "Outer boxes (the nested-guard refusal)");
  assert.equal(outer.variants[0]!.slots[0]!.heap, false, "Outer's slot embeds the group, not a pointer");
  assert.equal(outer.variants[0]!.slots[0]!.type.kind, "enum", "Outer's slot embeds the guarded enum member-wise");
}

describe("unwind: a defer whose capture rides the guarded inline-enum layout", () => {
  const GUARDED_DEFER_SOURCE = [
    "struct S3 { name: string, n: i32 }",
    "enum Opt { Some(S3), None }",
    "fn show(o: Opt) {",
    "  match o {",
    "    Opt.Some(s) => println(\"defer saw\", s.n, s.name),",
    "    Opt.None => println(\"defer saw none\"),",
    "  }",
    "}",
    "fn boom() {",
    "  println(\"boom enter\");",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    "  let x = a[9];",
    "}",
    "pub fn probe() -> i32 { 41 }",
    "fn main() -> i32 {",
    "  let o = Opt.Some(S3 { name: \"payload\", n: 7 });",
    "  defer show(o);",
    "  boom();",
    "  0",
    "}",
  ].join("\n");

  it("the fixtures' enums ride the layouts the pins name", () => {
    const result = compile(GUARDED_DEFER_SOURCE, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assertGuardedFixtureLayouts(result.ir!);
  });

  it("a trap mid-frame replays the defer exactly once with the exact payload value; the landing releases everything", async () => {
    const wasm = compileOk(GUARDED_DEFER_SOURCE, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    // The defer's capture copied the guarded group member-wise at
    // registration; the pad's guarded replay read it back exactly once —
    // tag and handle both — and the frame's own binding dropped with it.
    assert.equal(audit(chunks), "boom enter\ndefer saw 7 payload\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0, "the pad released the frame's group binding and its payload");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    // The instance stays usable: the next entry answers and starts clean.
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });

  it("under abort the same program is today's shape: no replay, no cleanup, the leak counted", async () => {
    const wasm = compileOk(GUARDED_DEFER_SOURCE, "abort");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    assert.deepEqual(audit(chunks), "boom enter\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.ok(state.leaked >= 1, `the frame's group binding and its payload survive (${state.leaked})`);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), state.leaked);
  });

  it("the natural replay at the scope's end runs the defer once and leaks nothing", async () => {
    const source = [
      "struct S3 { name: string, n: i32 }",
      "enum Opt { Some(S3), None }",
      "fn show(o: Opt) {",
      "  match o {",
      "    Opt.Some(s) => println(\"defer saw\", s.n, s.name),",
      "    Opt.None => println(\"defer saw none\"),",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let o = Opt.Some(S3 { name: \"payload\", n: 7 });",
      "  defer show(o);",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.equal((instance.exports["main"] as () => number)(), 0);
    // The natural replay ran the defer exactly once — the pad's guard skips
    // the disarmed registration at the function's own end.
    assert.equal(audit(chunks), "defer saw 7 payload\n");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("unwind: a boxed enum whose variant slot embeds a guarded group", () => {
  // The nested-guard refusal boxes any enum whose payload embeds a guarded
  // inline enum, and the disposal walk's enum arm releases each embedded
  // group's handle words under the embedded enum's OWN tag ((mask >> tag) & 1
  // — the struct-field law's twin). The fixture holds the boxed enum over a
  // live payload and pins the walk's release on every death path.
  const BOXED_OVER_GUARDED_SOURCE = [
    "struct S3 { name: string, n: i32 }",
    "impl Drop for S3 {",
    "  fn drop(mut self) { println(\"drop inner\", self.name); }",
    "}",
    "enum Opt { Some(S3), None }",
    "enum Outer { Hold(Opt), Empty }",
    "pub fn probe() -> i32 { 41 }",
    "fn boom() {",
    "  println(\"boom enter\");",
    "  let mut a: Array[i32] = Array.new();",
    "  a.push(1);",
    "  let x = a[9];",
    "}",
    "fn main() -> i32 {",
    "  let outer = Outer.Hold(Opt.Some(S3 { name: \"payload\", n: 5 }));",
    "  println(\"built\");",
    "  boom();",
    "  0",
    "}",
  ].join("\n");

  it("the fixtures' enums ride the layouts the pins name", () => {
    const result = compile(BOXED_OVER_GUARDED_SOURCE, { build: { panic: "unwind" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assertGuardedFixtureLayouts(result.ir!);
  });

  it("the natural frame-end release fires the embedded payload's hook exactly once", async () => {
    const source = BOXED_OVER_GUARDED_SOURCE.replace("  boom();\n", "");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.equal((instance.exports["main"] as () => number)(), 0);
    assert.equal(audit(chunks), "built\ndrop inner payload\n");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a trap below the embedding frame releases through the pad's walk; nothing left alive", async () => {
    const wasm = compileOk(BOXED_OVER_GUARDED_SOURCE, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.throws(() => (instance.exports["main"] as () => number)(), WebAssembly.RuntimeError);
    assert.equal(audit(chunks), "built\nboom enter\ndrop inner payload\n");
    const state = trapState(instance);
    assert.equal(state.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(state.leaked, 0, "the pad's drop walked the boxed enum's embedded group");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
    assert.equal((instance.exports["probe"] as () => number)(), 41);
    assert.deepEqual(trapState(instance), { kind: 0, leaked: 0 });
  });

  it("an overwrite releases the old embedded words before the new value lands, twice over", async () => {
    const source = [
      "struct S3 { name: string, n: i32 }",
      "impl Drop for S3 {",
      "  fn drop(mut self) { println(\"drop inner\", self.name); }",
      "}",
      "enum Opt { Some(S3), None }",
      "enum Outer { Hold(Opt), Empty }",
      "fn main() -> i32 {",
      "  let mut outer = Outer.Hold(Opt.Some(S3 { name: \"first\", n: 5 }));",
      "  println(\"built first\");",
      "  outer = Outer.Hold(Opt.Some(S3 { name: \"second\", n: 6 }));",
      "  println(\"built second\");",
      "  outer = Outer.Empty;",
      "  println(\"emptied\");",
      "  0",
      "}",
    ].join("\n");
    const wasm = compileOk(source, "unwind");
    const chunks: string[] = [];
    const instance = await instantiateRho(wasm.slice(), (s) => chunks.push(s), () => null);
    assert.equal((instance.exports["main"] as () => number)(), 0);
    // Each whole-variant replace released the old embedded group exactly
    // once, under the embedded enum's own tag — the Empty tail released the
    // second payload, and nothing doubled or survived.
    assert.equal(audit(chunks), "built first\ndrop inner first\nbuilt second\ndrop inner second\nemptied\n");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
