/**
 * The unwinding traps' pins (item 129): under `panic = "unwind"` a trap and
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
  compile,
  instantiateRho,
  readRhoAbi,
  RhoExit,
  TRAP_KIND_INDEX_OOB,
  trapState,
} from "../src/index.js";

/** Compile a program under a panic mode; fail loudly on diagnostics. */
function compileOk(source: string, panic: "abort" | "unwind") {
  const result = compile(source, { build: { panic } });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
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
    const stdRoot = join(here, "../../../std");
    const project = compileProject(source, {
      build: { panic: "unwind" },
      path: join(stdRoot, "..", "unwind-exit-probe.rho"),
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
