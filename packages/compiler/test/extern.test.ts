/**
 * The `extern` surface end to end: parsing, formatting, checking, lowering
 * and emission, plus the host-side contract — a compiled module imports one
 * wasm entry per REACHABLE extern declaration and nothing for an uncalled
 * one, so the host supplies `imports` under the same (module, field) names
 * and a module whose only extern is dead still loads with an empty import
 * object. Scalar-only signatures mirror the export surface (E0201) with
 * their own rejection diagnostics (E0202).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  compileProject,
  format,
  formatResult,
  parse,
  instantiateRho,
  RhoExit,
} from "../src/index.js";

/** Compile and run `main`, asserting `env` answers every extern call. */
async function runWithEnv(
  source: string,
  env: Record<string, (...args: never[]) => unknown>,
  opts?: { oomHook?: boolean },
): Promise<{ value: unknown; printed: string; liveObjects: number }> {
  const build = opts?.oomHook === true ? { oom: "hook" as const } : undefined;
  const result = compile(source, build === undefined ? undefined : { build });
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  let printed = "";
  const instance = await instantiateRho(
    result.wasm!.slice(),
    (text, fd) => {
      if (fd === 1) printed += text;
    },
    () => null,
    { imports: { env }, ...(opts?.oomHook ? { oomHook: true } : {}) },
  );
  let value: unknown;
  try {
    value = (instance.exports["main"] as () => unknown)();
  } catch (err) {
    // A status main's generated `_start` is not called here, so an escape
    // means the program itself ended the run — rethrow for the test to see.
    throw err;
  }
  return {
    value,
    printed,
    liveObjects: (instance.exports["__rho_live_objects"] as () => number)(),
  };
}

/** The (module, field) pairs the compiled module's import section declares. */
async function importPairs(wasm: Uint8Array): Promise<string[]> {
  const module = await WebAssembly.compile(wasm.slice());
  return WebAssembly.Module.imports(module)
    .filter((imp) => imp.kind === "function")
    .map((imp) => `${imp.module}.${imp.name}`)
    .sort();
}

/**
 * Assert `source` produces exactly `message` with code `code`, spanning
 * `text` — the occurrence of `text` at or after `from`, so a pin can pick
 * the second of two like spellings.
 */
function expectDiagnostic(
  source: string,
  message: string,
  code: string,
  text: string,
  from = 0,
): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, code, `unexpected code for '${message}'`);
  const at = source.indexOf(text, from);
  assert.ok(at !== -1, `pin text '${text}' not found in source after ${from}`);
  assert.equal(hit.start, at, `span start for '${message}'`);
  assert.equal(hit.end, at + text.length, `span end for '${message}'`);
}

describe("extern: parsing", () => {
  it("parses the header shape, dotted module names included", () => {
    const parsed = parse('extern "env" fn now_ms() -> f64;');
    assert.equal(parsed.diagnostics.length, 0);
    const decl = parsed.module.items[0]!;
    assert.equal(decl.kind, "ExternDecl");
    if (decl.kind !== "ExternDecl") return;
    assert.equal(decl.module, "env");
    assert.equal(decl.name, "now_ms");
    assert.equal(decl.params.length, 0);
    assert.equal(decl.returnType?.kind, "NamedType");

    const dotted = parse('extern "wasi_snapshot_preview1" fn fd_write(x: i32, y: f64);');
    assert.equal(dotted.diagnostics.length, 0);
    const dottedDecl = dotted.module.items[0]!;
    assert.ok(dottedDecl.kind === "ExternDecl");
    assert.equal(dottedDecl.module, "wasi_snapshot_preview1");
    assert.equal(dottedDecl.params.length, 2);
    assert.equal(dottedDecl.returnType, undefined);
  });

  it("rejects `pub extern` at the parse level: an extern is an import, never an export", () => {
    const parsed = parse('pub extern "env" fn f() -> i32;');
    const hit = parsed.diagnostics.find((d) =>
      d.message.startsWith("an extern cannot be 'pub'"),
    );
    assert.ok(hit !== undefined, `expected the pub-extern error in: ${JSON.stringify(parsed.diagnostics.map((d) => d.message))}`);
    assert.equal(
      hit!.message,
      "an extern cannot be 'pub' — an extern imports a host function; 'pub' exports this module's own functions",
    );
    // The span names the `pub` keyword, and the declaration still parses so
    // the one error stands without a cascade.
    assert.equal(hit!.start, 0);
    assert.equal(hit!.end, 3);
    assert.equal(parsed.module.items[0]!.kind, "ExternDecl");
  });

  it("requires a module string and a terminating ';', recovering a miswritten body", () => {
    const noModule = parse("extern env fn f();");
    assert.ok(
      noModule.diagnostics.some((d) =>
        d.message.startsWith("expected the extern's module name as a string literal"),
      ),
    );
    const body = parse('extern "env" fn f() -> i32 { 1 }');
    assert.ok(
      body.diagnostics.some((d) => d.message.startsWith("expected ';' after extern declaration")),
      `expected the missing-';' error in: ${JSON.stringify(body.diagnostics.map((d) => d.message))}`,
    );
    // Recovery is bounded: the stray `{ 1 }` is skipped once, and a following
    // item still parses.
    const recovered = parse('extern "env" fn f() -> i32 { 1 }\nfn main() -> i32 { 0 }');
    assert.equal(recovered.module.items.length, 2);
    assert.equal(recovered.module.items[1]!.kind, "FnDecl");
  });
});

describe("extern: formatting", () => {
  it("prints one canonical line and is fmt-stable", () => {
    const messy = 'extern   "env"    fn  now_ms ( ) -> f64 ;';
    const once = format(messy);
    assert.equal(once, 'extern "env" fn now_ms() -> f64;\n');
    assert.equal(format(once), once, "fmt∘fmt must be idempotent");

    const spaced = 'extern "env" fn add( a : i32 , b : i32 ) -> i32 ;';
    assert.equal(format(spaced), 'extern "env" fn add(a: i32, b: i32) -> i32;\n');

    // Formatting never invents a return type: a unit extern keeps none.
    assert.equal(format('extern "env" fn log(x: i32);'), 'extern "env" fn log(x: i32);\n');
  });

  it("bails on a comment inside the extern header: unchanged source, unplacedComments set", () => {
    const source = 'extern /* x */ "env" fn f() -> i32;\n';
    const result = formatResult(source);
    assert.equal(result.text, source, "the source must come back untouched");
    assert.equal(result.unplacedComments, 1, "the comment must be reported unplaced");
    assert.equal(result.changed, false);

    // Same law for a trailing-line comment position the printer cannot keep
    // without moving it across the canonical line it sits inside.
    const inside = 'extern "env" /* c */ fn f();\n';
    const insideResult = formatResult(inside);
    assert.equal(insideResult.text, inside);
    assert.equal(insideResult.unplacedComments, 1);
  });

  it("places comments around the extern like any top-level item", () => {
    const source = [
      "// The host clock.",
      'extern "env" fn now_ms() -> f64; // milliseconds',
      "",
      "fn main() { let _t = now_ms(); }",
    ].join("\n");
    const result = formatResult(source);
    assert.equal(result.unplacedComments, 0, JSON.stringify(result));
    assert.equal(
      result.text,
      [
        "// The host clock.",
        'extern "env" fn now_ms() -> f64; // milliseconds',
        "",
        "fn main() {",
        "  let _t = now_ms();",
        "}",
        "",
      ].join("\n"),
    );
  });
});

describe("extern: checking (E0202)", () => {
  it("rejects a non-scalar parameter, naming the offending parameter", () => {
    expectDiagnostic(
      'extern "env" fn f(s: string);',
      "extern 'f' takes a 'string' parameter ('s') — extern parameters support i32, i64, f32, f64, byte and bool",
      "E0202",
      "s",
    );
    expectDiagnostic(
      "extern \"env\" fn g(xs: Array[i32]);",
      "extern 'g' takes a 'Array[i32]' parameter ('xs') — extern parameters support i32, i64, f32, f64, byte and bool",
      "E0202",
      "xs",
    );
    expectDiagnostic(
      "extern \"env\" fn h(pair: (i32, i32));",
      "extern 'h' takes a '(i32, i32)' parameter ('pair') — extern parameters support i32, i64, f32, f64, byte and bool",
      "E0202",
      "pair",
    );
    expectDiagnostic(
      "trait T {}\nextern \"env\" fn d(obj: dyn T);",
      "extern 'd' takes a 'dyn T' parameter ('obj') — extern parameters support i32, i64, f32, f64, byte and bool",
      "E0202",
      "obj",
    );
    expectDiagnostic(
      "extern \"env\" fn c(ch: char);",
      "extern 'c' takes a 'char' parameter ('ch') — extern parameters support i32, i64, f32, f64, byte and bool",
      "E0202",
      "ch",
    );
  });

  it("rejects a non-scalar result: strings, structs, Result (no `?` over an import)", () => {
    expectDiagnostic(
      'extern "env" fn f() -> string;',
      "extern 'f' returns 'string' — extern results support i32, i64, f32, f64, byte, bool and unit",
      "E0202",
      "string",
    );
    const structRet = "struct P { x: i32 }\nextern \"env\" fn p() -> P;";
    expectDiagnostic(
      structRet,
      "extern 'p' returns 'P' — extern results support i32, i64, f32, f64, byte, bool and unit",
      "E0202",
      "P",
      structRet.indexOf("-> "),
    );
    expectDiagnostic(
      "enum E { Bad }\nextern \"env\" fn r() -> Result[i32, E];",
      "extern 'r' returns 'Result[i32, E]' — extern results support i32, i64, f32, f64, byte, bool and unit",
      "E0202",
      "Result[i32, E]",
    );
  });

  it("rejects type parameters: monomorphization has no host to call", () => {
    expectDiagnostic(
      "extern \"env\" fn pick[T](x: T) -> T;",
      "extern 'pick' must not take type parameters — a generic extern has no host function to monomorphize to",
      "E0202",
      "pick",
    );
  });

  it("rejects name collisions in the shared function namespace, both directions", () => {
    const externExtern = 'extern "env" fn probe();\nextern "env" fn probe() -> i32;';
    expectDiagnostic(
      externExtern,
      "function 'probe' is already defined",
      "E0200",
      "probe",
      externExtern.indexOf("probe") + 1,
    );
    const fnExtern = 'fn probe() -> i32 { 1 }\nextern "env" fn probe();';
    expectDiagnostic(
      fnExtern,
      "function 'probe' is already defined",
      "E0200",
      "probe",
      fnExtern.indexOf("probe") + 1,
    );
    // A local binding shadows the extern like any top-level function; the
    // collision above is only about the module scope.
    const shadowed = check('extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { let add = 3; add }');
    assert.equal(shadowed.ok, true, JSON.stringify(shadowed.diagnostics));
  });

  it("rejects the module's own reserved function names and the rho_ prefix", () => {
    expectDiagnostic(
      'extern "env" fn main();',
      "extern 'main' collides with a name the module itself defines (main, _start, __rho_live_objects); pick another",
      "E0202",
      "main",
    );
    expectDiagnostic(
      'extern "env" fn _start();',
      "extern '_start' collides with a name the module itself defines (main, _start, __rho_live_objects); pick another",
      "E0202",
      "_start",
    );
    expectDiagnostic(
      'extern "env" fn __rho_live_objects();',
      "extern '__rho_live_objects' collides with a name the module itself defines (main, _start, __rho_live_objects); pick another",
      "E0202",
      "__rho_live_objects",
    );
    expectDiagnostic(
      'extern "env" fn rho_alloc();',
      "function name 'rho_alloc' is reserved",
      "E0200",
      "rho_alloc",
    );
  });

  it("rejects duplicate parameter names like any signature", () => {
    const result = check('extern "env" fn f(a: i32, a: i32);');
    assert.ok(
      result.diagnostics.some((d) => d.message === "duplicate parameter name 'a'"),
      JSON.stringify(result.diagnostics.map((d) => d.message)),
    );
  });
});

describe("extern: compile and run against a real host", () => {
  it("calls a JS-provided add and keeps the leak count at zero", async () => {
    const run = await runWithEnv(
      'extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { add(20, 22) }',
      { add: (a: number, b: number) => a + b },
    );
    assert.equal(run.value, 42);
    assert.equal(run.liveObjects, 0);
  });

  it("crosses every scalar type, i64 as BigInt, unit results observable by side effect", async () => {
    const seen: string[] = [];
    const run = await runWithEnv(
      [
        'extern "env" fn take_i64(x: i64) -> i64;',
        'extern "env" fn take_f64(x: f64) -> f64;',
        'extern "env" fn take_pair(b: bool, y: byte) -> bool;',
        'extern "env" fn f32_round(x: f32) -> f32;',
        'extern "env" fn note(x: i32);',
        "fn main() -> i64 {",
        "  note(7);",
        "  if !take_pair(true, 200) { return -1; }",
        "  let f = take_f64(1.5);",
        "  if f < 3.0 { return -2; }",
        "  take_i64(1_000_000_000_000) + (f32_round(2.5) as i64)",
        "}",
      ].join("\n"),
      {
        take_i64: (x: bigint) => x + 1n,
        take_f64: (x: number) => x * 2,
        take_pair: (b: boolean, y: number) => b && y === 200,
        f32_round: (x: number) => Math.fround(x + 0.5),
        note: (x: number) => seen.push(`note ${x}`),
      },
    );
    assert.equal(run.value, 1000000000004n);
    assert.deepEqual(seen, ["note 7"]);
    assert.equal(run.liveObjects, 0);
  });

  it("compiles like any call: `?` around extern results, generic instantiation, fn values, exports", async () => {
    const run = await runWithEnv(
      [
        'extern "env" fn add(a: i32, b: i32) -> i32;',
        "enum E { Bad }",
        "fn id[T](x: T) -> T { x }",
        "fn checked() -> Result[i32, E] {",
        "  let r: Result[i32, E] = Result::Ok(add(1, 2));",
        "  Result::Ok(id(r?) + add(10, 10))",
        "}",
        "pub fn exported() -> i32 { add(100, 1) }",
        "fn main() -> i32 {",
        "  let f = add;",
        "  match checked() {",
        "    Ok(v) => v + f(0, 1),",
        "    Err(_) => -1",
        "  }",
        "}",
      ].join("\n"),
      { add: (a: number, b: number) => a + b },
    );
    // (1+2 opened by `?`, +10+10 through a generic instantiation) + 0+1
    // through the fn-value thunk: 23 + 1.
    assert.equal(run.value, 24);
    assert.equal(run.liveObjects, 0);
    const result = compile(
      [
        'extern "env" fn add(a: i32, b: i32) -> i32;',
        "pub fn exported() -> i32 { add(100, 1) }",
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { add: (a: number, b: number) => a + b } },
    });
    assert.equal((instance.exports["exported"] as () => number)(), 101);
  });

  it("an extern referenced but never called contributes no import", async () => {
    const result = compile('extern "env" fn ghost() -> i32;\nfn main() { 7; }');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // A unit main with no I/O imports nothing at all: the dead extern adds
    // no entry, so an empty import object instantiates.
    const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), {});
    assert.equal(typeof instance.exports["main"], "function");
    assert.deepEqual(await importPairs(result.wasm!), []);
  });
});

describe("extern: import-section tree-shaking", () => {
  it("emits one import per reachable extern, none for the uncalled one", async () => {
    const source = [
      'extern "env" fn used() -> i32;',
      'extern "other.host" fn dead() -> i32;',
      "fn main() { used(); }",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // A unit main that neither prints nor reads brings no WASI import, so
    // the extern is the module's ONLY import entry.
    assert.deepEqual(await importPairs(result.wasm!), ["env.used"]);
  });

  it("keeps declaration order and both members of a shared module name", async () => {
    const source = [
      'extern "env" fn second() -> i32;',
      'extern "env" fn first() -> i32;',
      "fn main() { let a = first(); let b = second(); }",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const pairs = await importPairs(result.wasm!);
    // Sorted view first (the importPairs order), then the section order the
    // host sees, which is declaration order.
    assert.deepEqual(pairs, ["env.first", "env.second"]);
    const module = await WebAssembly.compile(result.wasm!.slice());
    assert.deepEqual(
      WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`),
      ["env.second", "env.first"],
    );
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { first: () => 1, second: () => 2 } },
    });
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("compiles byte-identically twice (deterministic import section)", () => {
    const source = [
      'extern "env" fn add(a: i32, b: i32) -> i32;',
      'extern "env" fn log(x: i32);',
      "fn main() -> i32 { log(add(1, 2)); add(3, 4) }",
    ].join("\n");
    const one = compile(source);
    const two = compile(source);
    assert.equal(one.ok && two.ok, true);
    assert.deepEqual(
      Array.from(one.wasm!),
      Array.from(two.wasm!),
      "two compiles of the same source must be byte-identical",
    );
  });
});

describe("extern: modules and imports of imported files", () => {
  it("binds a module's extern under the qualified field name", async () => {
    const root = 'import "math.rho";\nfn main() -> i32 { math::twice(5) }';
    const files: Record<string, string> = {
      "math.rho": 'extern "env" fn scale() -> i32;\nfn twice(x: i32) -> i32 { x * scale() }',
    };
    const project = compileProject(root, { resolve: (path) => files[path] ?? null });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    // The wasm field is the module-qualified name, so two modules declaring
    // the same extern name bind two distinct imports. The status main adds
    // its proc_exit import next to it.
    assert.deepEqual(await importPairs(project.result.wasm!), [
      "env.math::scale",
      "wasi_snapshot_preview1.proc_exit",
    ]);
    const instance = await instantiateRho(project.result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { "math::scale": () => 3 } },
    });
    assert.equal((instance.exports["main"] as () => number)(), 15);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("rejects a ROOT extern named main, binds a module's under the qualified name", () => {
    // The root file owns the entry point and the module's own names: an
    // unqualified `main` extern there is rejected.
    const rootCheck = check('extern "env" fn main();\nfn main() -> i32 { 0 }');
    assert.equal(rootCheck.ok, false);
    // In an imported module the flattener qualifies the name, and `m::main`
    // is an ordinary import field — distinct from the program's `main`.
    const root = 'import "m.rho";\nfn main() -> i32 { m::entry() }';
    const files: Record<string, string> = { "m.rho": 'extern "env" fn main() -> i32;\nfn entry() -> i32 { main() }' };
    const project = compileProject(root, { resolve: (path) => files[path] ?? null });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  });
});

describe("extern: out-of-memory interaction", () => {
  it("a default-built extern module still traps with the kind-2 record, importing only its externs", async () => {
    const result = compile(
      [
        'extern "env" fn n() -> i32;',
        "fn main() {",
        "  let mut keep: Array[i32] = array_new();",
        "  let mut i = 0;",
        "  while i < 400000 {",
        "    array_push(keep, i);",
        "    i = i + 1;",
        "  }",
        "  n();",
        "}",
      ].join("\n"),
      { build: { fixedMemory: true } },
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // Fixed memory + a unit main: the extern is the module's only import,
    // and the OOM report rides the trap record, needing no import of its own.
    assert.deepEqual(await importPairs(result.wasm!), ["env.n"]);
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { n: () => 1 } },
    });
    assert.throws(() => (instance.exports["main"] as () => void)(), WebAssembly.RuntimeError);
    // Any host reads the OOM record from the exported memory after the trap.
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(3840, true), 2, "trap kind 2 (out of memory)");
  });

  it("a hook-built extern module binds rho.oom next to its externs (when it allocates)", async () => {
    const source = 'extern "env" fn n() -> i32;\nfn main() { let a: Array[i32] = array_new(); array_push(a, n()); }';
    const run = await runWithEnv(source, { n: () => 5 }, { oomHook: true });
    assert.equal(run.liveObjects, 0);
    const result = compile(source, { build: { oom: "hook" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // Allocation is reachable, so the hook mode adds its one import beside
    // the extern; the WASI set stays empty (unit main, no I/O).
    assert.deepEqual(await importPairs(result.wasm!), ["env.n", "rho.oom"]);
  });
});

describe("extern: the host rejects a module its imports do not cover", () => {
  it("instantiation fails with the engine's missing-import error naming the pair", async () => {
    const result = compile('extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { add(1, 2) }');
    assert.equal(result.ok, true);
    await assert.rejects(
      () =>
        instantiateRho(result.wasm!.slice(), () => {}, () => null, {
          imports: { env: {} },
        }),
      /env/,
    );
  });

  it("a status main keeps its proc_exit import beside the externs", async () => {
    const result = compile('extern "env" fn n() -> i32;\nfn main() -> i32 { n() }');
    assert.deepEqual(await importPairs(result.wasm!), [
      "env.n",
      "wasi_snapshot_preview1.proc_exit",
    ]);
    // The `_start` wrapper relays main's status; the host sees RhoExit.
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { n: () => 5 } },
    });
    assert.throws(
      () => (instance.exports["_start"] as () => void)(),
      (err: unknown) => err instanceof RhoExit && (err as RhoExit).code === 5,
    );
  });
});
