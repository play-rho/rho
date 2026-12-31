/**
 * The panic hook, end to end through the real pipeline: `setPanicHook`
 * records a function the runtime calls on every trap before the exit, with
 * `TrapInfo` carrying the record's kind, message, source location and —
 * debug builds — the shadow-stack frames; the hook may log and end the run
 * with its own exit code; a trap inside the hook ends the run immediately;
 * and a module whose reachable code never registers emits the trap path's
 * bytes byte-identical to the shape without the hook.
 *
 * Every scenario compiles through the project driver (the core route's fire
 * path rides the composite) and runs on the in-process engine.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  compileProject,
  instantiateRho,
  rhoProcessGroupFor,
  RhoExit,
  TRAP_KIND_INDEX_OOB,
  type ProjectScope,
  type RhoTrapState,
} from "../src/index.js";
import { readRhoAbi } from "../src/abi.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

/** Compile a std-importing project, run main, answer what the host saw. */
async function run(
  source: string,
  opts: { debug?: boolean } = {},
): Promise<{ stdout: string; exit: number | undefined; trap: RhoTrapState | undefined; live: number }> {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
    ...(opts.debug !== undefined ? { build: { debug: opts.debug } } : {}),
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  const wasm = project.result.wasm!;
  const procGroup = rhoProcessGroupFor(wasm);
  const chunks: string[] = [];
  let exit: number | undefined;
  let trap: RhoTrapState | undefined;
  const instance = await instantiateRho(wasm.slice(), (text) => chunks.push(text), () => null, {
    ...(procGroup !== undefined ? { imports: procGroup } : {}),
  });
  try {
    (instance.exports["main"] as () => number)();
  } catch (err) {
    if (err instanceof RhoExit) {
      exit = err.code;
    } else {
      trap = undefined;
      // The engine's RuntimeError: read the trap record the law leaves.
      const memory = instance.exports["memory"] as WebAssembly.Memory;
      const view = new DataView(memory.buffer);
      const kind = view.getUint32(3840, true);
      trap = { kind, leaked: 0 };
    }
  }
  return {
    stdout: chunks.join(""),
    exit,
    trap,
    live: (instance.exports["__rho_live_objects"] as () => number)(),
  };
}

describe("panic hook: the program-facing trap seam", () => {
  it("a registered hook logs the trap's kind and location, then exits with its own code", async () => {
    const { stdout, exit } = await run(
      [
        'import "std/process" as process;',
        "",
        "fn boom(xs: Array[i32], n: i32) -> i32 {",
        "  if n == 0 {",
        "    return xs[3];",
        "  }",
        "  let v = boom(xs, n - 1);",
        "  return v + 1;",
        "}",
        "",
        "fn hook(trap: TrapInfo) {",
        '  println("kind=${trap.kind} file=${trap.file} offset=${trap.offset} msg=${trap.msg}");',
        '  println("frames=${trap.frames.len()} first=${trap.frames[0]} last=${trap.frames[trap.frames.len() - 1]}");',
        "  process.exit(7);",
        "}",
        "",
        "fn main() -> i32 {",
        "  setPanicHook(hook);",
        "  let xs = Array.new[i32]();",
        "  let _ = boom(xs, 2);",
        "  return 0;",
        "}",
      ].join("\n"),
      { debug: true },
    );
    // The hook ran before the exit: the record's contents logged, then the
    // hook's own status handed to the host.
    assert.match(stdout, /kind=1 /, "the bounds trap's kind word");
    assert.match(stdout, /file=\/proj\/src\/main\.rho /, "the entry source path");
    assert.match(stdout, /offset=\d+/, "the failing site's byte offset");
    assert.match(stdout, /msg=/, "the empty message the bounds kind carries");
    // Debug build: the shadow stack's frames in flight, innermost first —
    // the recursive descent's self calls pushed one entry each, the entry
    // at main's call site names main.
    assert.match(stdout, /frames=3 first=boom last=main/, "the debug frames, innermost first");
    assert.equal(exit, 7, "the hook's own exit code reached the host");
  });

  it("a registration outside the reachable code arms nothing", () => {
    // The dead function's body carries the registration; nothing reachable
    // calls it. The reach walk roots the fire path from reachable bodies
    // alone, so the module keeps the plain trap path and the section records
    // the zero byte — the same shape a hook-less program always emitted.
    const withDeadCall = [
      "fn deadHook(t: TrapInfo) {",
      "  let _ = t.kind;",
      "}",
      "fn dead() {",
      "  setPanicHook(deadHook);",
      "}",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    const a = compileProject(withDeadCall, { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES });
    assert.equal(a.result.ok, true, JSON.stringify(a.result.diagnostics));
    assert.equal(readRhoAbi(a.result.wasm!)?.hookPath, false, "a dead registration records the zero byte");
  });

  it("a trap inside the hook ends the run immediately, never recurses", async () => {
    const { stdout, trap } = await run(
      [
        "fn hook(trap: TrapInfo) {",
        "  let _ = trap.kind;",
        "  let xs = Array.new[i32]();",
        "  let _ = xs[9];",
        "}",
        "",
        "fn main() -> i32 {",
        "  setPanicHook(hook);",
        "  let ys = Array.new[i32]();",
        "  let _ = ys[1];",
        "  return 0;",
        "}",
      ].join("\n"),
    );
    assert.equal(stdout, "", "the re-entered trap fires no hook and logs nothing");
    assert.equal(trap?.kind, TRAP_KIND_INDEX_OOB, "the record names the hook's own trap");
  });

  it("the registration surface refuses the misshapes by name", () => {
    const refusals: Array<[string, string]> = [
      [
        ["fn main() -> i32 {", "  setPanicHook();", "  0", "}"].join("\n"),
        "expects 1 argument",
      ],
      [
        [
          "fn wrong(t: i32) { let _ = t; }",
          "fn main() -> i32 {",
          "  setPanicHook(wrong);",
          "  0",
          "}",
        ].join("\n"),
        "setPanicHook hook",
      ],
      [
        [
          "fn wrongRet(t: TrapInfo) -> i32 {",
          "  0",
          "}",
          "fn main() -> i32 {",
          "  setPanicHook(wrongRet);",
          "  0",
          "}",
        ].join("\n"),
        "setPanicHook hook",
      ],
    ];
    for (const [source, text] of refusals) {
      const result = compileProject(source, {
        path: "/proj/src/main.rho",
        resolve: resolveStd,
        scopes: STD_SCOPES,
      });
      assert.equal(result.result.ok, false, `expected a refusal in: ${source}`);
      assert.ok(
        result.result.diagnostics.some((d) => d.severity === "error" && d.message.includes(text)),
        `expected '${text}' in: ${JSON.stringify(result.result.diagnostics.map((d) => d.message))}`,
      );
    }
    const typeArgs = compileProject("fn h(t: TrapInfo[i32]) { let _ = t; }\nfn main() -> i32 { 0 }\n", {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
    });
    assert.equal(typeArgs.result.ok, false, "TrapInfo takes no type arguments");
    assert.ok(
      typeArgs.result.diagnostics.some((d) => d.message.includes("TrapInfo' takes no type arguments")),
      JSON.stringify(typeArgs.result.diagnostics.map((d) => d.message)),
    );
    // The composite-only law: a single-file compile carries no core route,
    // so the registration refuses there naming the move.
    const singleFile = compile(
      [
        "fn hook(t: TrapInfo) {",
        "  let _ = t.kind;",
        "}",
        "fn main() -> i32 {",
        "  setPanicHook(hook);",
        "  0",
        "}",
      ].join("\n"),
      { path: "/proj/src/main.rho" },
    );
    assert.equal(singleFile.ok, false, "a single-file registration refuses");
    assert.ok(
      singleFile.diagnostics.some((d) => d.code === "E0319" && d.message.includes("project")),
      JSON.stringify(singleFile.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
  });

  it("the section records the hook path, and the reader reads it back", () => {
    const withHook = compileProject(
      [
        "fn hook(trap: TrapInfo) {",
        "  let _ = trap.kind;",
        "}",
        "fn main() -> i32 {",
        "  setPanicHook(hook);",
        "  0",
        "}",
      ].join("\n"),
      { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES },
    );
    const withoutHook = compileProject("fn main() -> i32 { 0 }\n", {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
    });
    assert.equal(withHook.result.ok, true, JSON.stringify(withHook.result.diagnostics));
    assert.equal(withoutHook.result.ok, true, JSON.stringify(withoutHook.result.diagnostics));
    assert.deepEqual(
      readRhoAbi(withHook.result.wasm!)?.abiVersion,
      readRhoAbi(withoutHook.result.wasm!)?.abiVersion,
      "one format version",
    );
    // The full section read (the conformance test walks the field in depth);
    // here the two builds differ in exactly the flag, read through the
    // compiler's own reader.
    const hooked = readRhoAbi(withHook.result.wasm!);
    const plain = readRhoAbi(withoutHook.result.wasm!);
    assert.equal(hooked?.hookPath, true, "a registering build records the hook byte");
    assert.equal(plain?.hookPath, false, "a hook-less build records the zero byte");
  });

  it("two builds of one hook-less source stay byte-identical", () => {
    const source = [
      "fn main() -> i32 {",
      "  let xs = Array.new[i32]();",
      "  let mut s = 0;",
      "  for v in xs { s = s + v; }",
      "  s",
      "}",
    ].join("\n");
    const a = compile(source, { path: "/proj/src/main.rho" });
    const b = compile(source, { path: "/proj/src/main.rho" });
    assert.equal(a.ok, true, JSON.stringify(a.diagnostics));
    assert.equal(b.ok, true, JSON.stringify(b.diagnostics));
    assert.deepEqual([...a.wasm!], [...b.wasm!], "two builds of one source are byte-identical");
  });

  it("re-registering displaces the armed hook and keeps the clean exit leak-silent", async () => {
    // The armed closure is the runtime's own state (the program gave up its
    // last reference), so it leaves the live-objects count — and a displaced
    // registration re-enters the count before its ordinary drop, so the
    // counter never drifts however many times the slot is re-armed. The last
    // registration is the one a trap fires.
    const { stdout, exit, trap } = await run(
      [
        "fn hookA(trap: TrapInfo) {",
        '  println("a");',
        "}",
        "",
        "fn hookB(trap: TrapInfo) {",
        '  println("b");',
        "}",
        "",
        "fn main() -> i32 {",
        "  setPanicHook(hookA);",
        "  setPanicHook(hookB);",
        "  let xs = Array.new[i32]();",
        "  let _ = xs[2];",
        "  return 0;",
        "}",
      ].join("\n"),
    );
    assert.equal(stdout, "b\n", "the last registration is the one a trap fires");
    assert.equal(exit, undefined, "no hook exit: the trap ends the run itself");
    assert.equal(trap?.kind, TRAP_KIND_INDEX_OOB, "the record names the bounds trap");

    // The same shape ending clean: the counter sits at zero through the two
    // compensations and the one displaced drop.
    const clean = await run(
      [
        "fn hook(trap: TrapInfo) {",
        '  println("never");',
        "}",
        "",
        "fn main() -> i32 {",
        "  setPanicHook(hook);",
        "  setPanicHook(hook);",
        "  4",
        "}",
      ].join("\n"),
    );
    assert.equal(clean.exit, undefined, "a clean run raises nothing");
    assert.equal(clean.trap, undefined, "a clean run never traps");
    assert.equal(clean.stdout, "", "a clean armed run prints nothing");
    assert.equal(clean.live, 0, "the armed hook leaves the live-objects count");
  });
});
