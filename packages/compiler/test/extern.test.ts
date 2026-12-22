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
  TRAP_RECORD_ADDR,
  TRAP_KIND_EXTERN,
} from "../src/index.js";

/**
 * The instance the currently-running env closures serve: `runWithEnv`
 * builds the imports BEFORE instantiation, so a host function that needs
 * the allocator reads it through this indirection, assigned between
 * instantiation and the first call into `main`.
 */
let currentInstance: WebAssembly.Instance | undefined;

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
  // The env closures may need the instance's own exports (rho_abi_alloc for
  // rich results, memory for reading borrowed bytes); the assignment lands
  // before main is called, which is the first possible re-entry.
  currentInstance = instance;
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
  it("accepts exactly the boundary set the exports take: rich kinds and char included", () => {
    const result = check(
      [
        'extern "env" fn f(s: string, b: Bytes, a: Array[byte]);',
        'extern "env" fn g() -> string;',
        'extern "env" fn h() -> Bytes;',
        'extern "env" fn i2() -> Array[byte];',
        'extern "env" fn c(ch: char) -> char;',
        'extern "env" fn mix(n: i32, l: i64, f: f32, d: f64, y: byte, t: bool);',
        "fn main() { 0; }",
        "",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("rejects anything past the boundary set, naming the offending parameter", () => {
    expectDiagnostic(
      "extern \"env\" fn g(xs: Array[i32]);",
      "extern 'g' takes a 'Array[i32]' parameter ('xs') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "xs",
    );
    expectDiagnostic(
      "extern \"env\" fn h(pair: (i32, i32));",
      "extern 'h' takes a '(i32, i32)' parameter ('pair') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "pair",
    );
    expectDiagnostic(
      "trait T {}\nextern \"env\" fn d(obj: dyn T);",
      "extern 'd' takes a 'dyn T' parameter ('obj') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "obj",
    );
    // A closure / fn-typed parameter never reaches the checker: the grammar
    // itself writes fn types only where a function VALUE is spelled, so an
    // extern param list rejects the spelling at parse level (a host import
    // has no closure object to receive anyway).
    const fnParam = parse('extern "env" fn cb(f: fn(i32) -> i32);');
    assert.ok(
      fnParam.diagnostics.some((d) => d.message.startsWith("expected type, found 'fn'")),
      JSON.stringify(fnParam.diagnostics.map((d) => d.message)),
    );
    // A struct parameter and a unit parameter (unit is a result, never a value).
    expectDiagnostic(
      "struct P { x: i32 }\nextern \"env\" fn p(val: P);",
      "extern 'p' takes a 'P' parameter ('val') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "val",
    );
  });

  it("rejects a non-boundary result: structs, Result (no `?` over an import), maps", () => {
    const structRet = "struct P { x: i32 }\nextern \"env\" fn p() -> P;";
    expectDiagnostic(
      structRet,
      "extern 'p' returns 'P' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "P",
      structRet.indexOf("-> "),
    );
    expectDiagnostic(
      // A heap payload keeps E boxed so the plain boundary-set refusal
      // carries the pin; the inline-enum spelling (payload-less E) refuses
      // first with the E0223 boundary wording.
      "enum E { Bad(string) }\nextern \"env\" fn r() -> Result[i32, E];",
      "extern 'r' returns 'Result[i32, E]' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "Result[i32, E]",
    );
    expectDiagnostic(
      'extern "env" fn m() -> Map[string, i32];',
      "extern 'm' returns 'Map[string, i32]' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)",
      "E0202",
      "Map[string, i32]",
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
      "extern 'probe' cannot join an overload set: an extern imports a single fixed host function, so same-named functions cannot overload it",
      "E0205",
      "probe",
      fnExtern.indexOf("probe") + 1,
    );
    // A local binding shadows the extern like any top-level function; the
    // collision above is only about the module scope.
    const shadowed = check('extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { let add = 3; add }');
    assert.equal(shadowed.ok, true, JSON.stringify(shadowed.diagnostics));
  });

  it("rejects the module's own reserved function names and the rho_ prefix", () => {
    // The collision list enumerates the module's fixed surface: main, the
    // _start wrapper, the leak counter, and — riding the trap law — the
    // leak answer `__rho_trap_leaked` beside it.
    expectDiagnostic(
      'extern "env" fn main();',
      "extern 'main' collides with a name the module itself defines (main, _start, __rho_live_objects, __rho_trap_leaked, the __rho_stats_* getters); pick another",
      "E0202",
      "main",
    );
    expectDiagnostic(
      'extern "env" fn _start();',
      "extern '_start' collides with a name the module itself defines (main, _start, __rho_live_objects, __rho_trap_leaked, the __rho_stats_* getters); pick another",
      "E0202",
      "_start",
    );
    expectDiagnostic(
      'extern "env" fn __rho_live_objects();',
      "extern '__rho_live_objects' collides with a name the module itself defines (main, _start, __rho_live_objects, __rho_trap_leaked, the __rho_stats_* getters); pick another",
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
        "  let r: Result[i32, E] = Result.Ok(add(1, 2));",
        "  Result.Ok(id(r?) + add(10, 10))",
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
    const root = 'import "math";\nfn main() -> i32 { math.twice(5) }';
    const files: Record<string, string> = {
      "math.rho": 'extern "env" fn scale() -> i32;\nfn twice(x: i32) -> i32 { x * scale() }',
    };
    const project = compileProject(root, { resolve: (path) => files[path] ?? null });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    // The wasm field is the module-qualified name, so two modules declaring
    // the same extern name bind two distinct imports. The status main adds
    // its proc_exit import next to it.
    assert.deepEqual(await importPairs(project.result.wasm!), [
      "env.math.scale",
      "wasi_snapshot_preview1.proc_exit",
    ]);
    const instance = await instantiateRho(project.result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { "math.scale": () => 3 } },
    });
    assert.equal((instance.exports["main"] as () => number)(), 15);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("rejects a ROOT extern named main, binds a module's under the qualified name", () => {
    // The root file owns the entry point and the module's own names: an
    // unqualified `main` extern there is rejected.
    const rootCheck = check('extern "env" fn main();\nfn main() -> i32 { 0 }');
    assert.equal(rootCheck.ok, false);
    // In an imported module the flattener qualifies the name, and `m.main`
    // is an ordinary import field — distinct from the program's `main`.
    const root = 'import "m";\nfn main() -> i32 { m.entry() }';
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
        "  let mut keep: Array[i32] = Array.new();",
        "  let mut i = 0;",
        "  while i < 400000 {",
        "    keep.push( i);",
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
    const source = 'extern "env" fn n() -> i32;\nfn main() { let mut a: Array[i32] = Array.new(); a.push( n()); }';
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

// ===========================================================================
// The rich extern boundary (see wasm/abiwrappers.ts): a rich parameter is a
// BORROW — the module owns the object, the host reads it for the call only,
// and the caller's own RC machinery releases it afterwards; a rich result is
// a pointer the HOST allocated through the module's exported rho_abi_alloc,
// owned by the module from the call on (strong RC 1, released like anything
// else); 0 is the allocation-failure report and the call site traps with the
// kind-6 record. Every test here pins a law, not just a value.
// ===========================================================================

/** The kind codes rho_abi_alloc's second parameter takes (abi.ts). */
const KIND_STRING = 1;
const KIND_BYTES = 2;
const KIND_ARRAY_BYTE = 3;

/**
 * A host context over one instance: the exports, plus the views over linear
 * memory kept refreshed across growths (the same law the generated glue's
 * caches follow — an allocation may grow the memory under any pointer the
 * host held).
 */
function hostOf(instance: WebAssembly.Instance): {
  ex: Record<string, (...args: unknown[]) => unknown> & { memory: WebAssembly.Memory };
  view: () => DataView;
  bytes: () => Uint8Array;
} {
  const ex = instance.exports as unknown as Record<string, (...args: unknown[]) => unknown> & {
    memory: WebAssembly.Memory;
  };
  let buf: ArrayBuffer | null = null;
  let dv: DataView | null = null;
  let ua: Uint8Array | null = null;
  const refresh = (): void => {
    if (ex.memory.buffer !== buf) {
      buf = ex.memory.buffer;
      dv = new DataView(buf);
      ua = new Uint8Array(buf);
    }
  };
  return {
    ex,
    view: () => {
      refresh();
      return dv!;
    },
    bytes: () => {
      refresh();
      return ua!;
    },
  };
}

/** The host side of the alloc+fill protocol, per kind (mirrors interop.test.ts). */
function fill(
  h: ReturnType<typeof hostOf>,
  ptr: number,
  payload: Uint8Array,
  kind: number,
): number {
  const at = kind === KIND_STRING ? ptr + 20 : h.view().getUint32(ptr + 20, true);
  h.bytes().set(payload, at);
  return ptr;
}

describe("extern: rich parameters are borrowed, not consumed", () => {
  it("the host reads the string bytes; the module keeps ownership and reuses the object", async () => {
    let seen = "";
    const run = await runWithEnv(
      [
        'extern "env" fn shout(s: string) -> i32;',
        "fn main() -> i32 {",
        '  let s = "héllo" + "!";',
        "  let n = shout(s);",
        '  if s != "héllo!" { return -1; }', // the object is alive and intact after the borrow
        "  let m = shout(s);", // the same object borrows twice
        "  n + m + s.len()",
        "}",
      ].join("\n"),
      {
        shout: (p: number) => {
          const inst = currentInstance!;
          const h = hostOf(inst);
          const len = h.view().getUint32(p + 12, true);
          seen = new TextDecoder().decode(h.bytes().subarray(p + 20, p + 20 + len));
          return len;
        },
      },
    );
    assert.equal(seen, "héllo!", "the host saw the header-typed pointer's inline bytes");
    // Each shout returns the byte length (héllo! is 7 UTF-8 bytes); 7*3.
    assert.equal(run.value, 21);
    assert.equal(run.liveObjects, 0, "the borrowed parameter released exactly once, after the calls");
  });

  it("Bytes and Array[byte] parameters borrow through the indirect data pointer", async () => {
    const seen: number[][] = [];
    const run = await runWithEnv(
      [
        'extern "env" fn take(b: Bytes, a: Array[byte]) -> i32;',
        "fn main() -> i32 {",
        "  let mut b = Bytes.new();",
        "  b.push(250);",
        "  b.push(9);",
        "  let mut a: Array[byte] = Array.new();",
        "  a.push(7);",
        "  a.push(8);",
        "  a.push(9);",
        "  let r = take(b, a);",
        "  if b.len() != 2 { return -1; }", // both objects alive after the call
        "  if a.get(2) != 9 { return -2; }",
        "  r",
        "}",
      ].join("\n"),
      {
        take: (bp: number, ap: number) => {
          const h = hostOf(currentInstance!);
          const v = h.view();
          const blen = v.getUint32(bp + 12, true);
          const bdata = v.getUint32(bp + 20, true);
          seen.push([...h.bytes().subarray(bdata, bdata + blen)]);
          const alen = v.getUint32(ap + 12, true);
          const adata = v.getUint32(ap + 20, true);
          seen.push([...h.bytes().subarray(adata, adata + alen)]);
          return blen * 10 + alen;
        },
      },
    );
    assert.deepEqual(seen, [[250, 9], [7, 8, 9]], "byte-packed payloads behind the +20 data pointer");
    assert.equal(run.value, 23);
    assert.equal(run.liveObjects, 0);
  });

  it("a discarded rich result still gets an owner: released, and 0 still traps", async () => {
    const run = await runWithEnv(
      [
        'extern "env" fn make() -> Bytes;',
        "fn main() {",
        "  make();", // the result is discarded: the object still must be released
        "}",
      ].join("\n"),
      {
        make: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          return ex.rho_abi_alloc(4, KIND_BYTES);
        },
      },
    );
    assert.equal(run.liveObjects, 0, "the discarded result's object was dropped, not leaked");
  });
});

describe("extern: rich results are host-allocated, module-owned", () => {
  it("a host Bytes result crosses by pointer, reads back, and releases exactly once", async () => {
    const run = await runWithEnv(
      [
        'extern "env" fn fetch(b: Bytes) -> Bytes;',
        "fn main() -> i32 {",
        "  let got = fetch(Bytes.new());",
        "  let mut total = 0;",
        "  let mut i = 0;",
        "  while i < got.len() {",
        "    total += got.get(i) as i32;",
        "    i += 1;",
        "  }",
        "  total",
        "}",
      ].join("\n"),
      {
        fetch: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          const h = hostOf(currentInstance!);
          const ptr = ex.rho_abi_alloc(3, KIND_BYTES);
          return fill(h, ptr, new Uint8Array([9, 8, 7]), KIND_BYTES);
        },
      },
    );
    assert.equal(run.value, 24);
    assert.equal(run.liveObjects, 0, "the host-allocated object released exactly once (twice would corrupt; zero would leak)");
  });

  it("an Array[byte] result keeps the array law: element reads, push growth, drop", async () => {
    const run = await runWithEnv(
      [
        'extern "env" fn rows() -> Array[byte];',
        "fn main() -> i32 {",
        "  let mut a = rows();",
        "  a.push(100);",
        "  let mut total = a.get(2) as i32;",
        "  let mut i = 0;",
        "  while i < a.len() {",
        "    total += a.get(i) as i32;",
        "    i += 1;",
        "  }",
        "  total",
        "}",
      ].join("\n"),
      {
        rows: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          const h = hostOf(currentInstance!);
          const ptr = ex.rho_abi_alloc(2, KIND_ARRAY_BYTE);
          return fill(h, ptr, new Uint8Array([5, 6]), KIND_ARRAY_BYTE);
        },
      },
    );
    // get(2)=100 seeded total; the loop walks len()=3 elements: 100+5+6+100.
    assert.equal(run.value, 211);
    assert.equal(run.liveObjects, 0);
  });

  it("a string result trusts the header length, joins concat, and releases", async () => {
    const run = await runWithEnv(
      [
        'extern "env" fn greet() -> string;',
        "fn main() -> i32 {",
        '  let s = greet() + "!";',
        '  if s != "rho!" { return -1; }',
        "  s.len()",
        "}",
      ].join("\n"),
      {
        greet: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          const h = hostOf(currentInstance!);
          const ptr = ex.rho_abi_alloc(3, KIND_STRING);
          return fill(h, ptr, new TextEncoder().encode("rho"), KIND_STRING);
        },
      },
    );
    assert.equal(run.value, 4);
    assert.equal(run.liveObjects, 0);
  });

  it("a rich extern used inside a pub fn export drives the same protocol from an export call", async () => {
    const result = compile(
      [
        'extern "env" fn fetch(b: Bytes) -> Bytes;',
        "pub fn round(b: Bytes) -> i32 { fetch(b).len() }",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: {
        env: {
          fetch: () => {
            const ex = instance.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
            return ex.rho_abi_alloc(6, KIND_BYTES);
          },
        },
      },
    });
    // Drive the raw export protocol: a Bytes parameter in, the fetched result's
    // length as the answer (read through the host views like interop.test.ts).
    const ex = instance.exports as unknown as {
      memory: WebAssembly.Memory;
      rho_abi_alloc: (n: number, k: number) => number;
      round: (p: number) => number;
      __rho_live_objects: () => number;
    };
    const h = hostOf(instance);
    const ptr = ex.rho_abi_alloc(2, KIND_BYTES);
    fill(h, ptr, new Uint8Array([1, 2]), KIND_BYTES);
    assert.equal(ex.round(ptr), 6);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("two rich results alive at once keep distinct objects through interleaved calls", async () => {
    // The one shared boundary-value table must give every call site its own
    // slot: two results fetched into locals stay both readable afterwards,
    // and both release exactly once.
    const run = await runWithEnv(
      [
        'extern "env" fn fetch(tag: i32) -> Bytes;',
        'extern "env" fn take(b: Bytes) -> i32;',
        "fn main() -> i32 {",
        "  let a = fetch(1);",
        "  let b = fetch(2);",
        "  let mut total = take(a) + take(b);", // interleave: both alive across the second call
        "  total += a.get(0) as i32 + b.get(0) as i32;",
        "  total",
        "}",
      ].join("\n"),
      {
        fetch: (tag: number) => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          const h = hostOf(currentInstance!);
          const ptr = ex.rho_abi_alloc(1, KIND_BYTES);
          return fill(h, ptr, new Uint8Array([tag]), KIND_BYTES);
        },
        take: (p: number) => {
          const h = hostOf(currentInstance!);
          const data = h.view().getUint32(p + 20, true);
          return h.bytes()[data]!; // the first element: each object kept its own payload
        },
      },
    );
    // Each take reads back the element it stored (1 then 2), and the two
    // element reads through the locals repeat them: 1+2+1+2.
    assert.equal(run.value, 6);
    assert.equal(run.liveObjects, 0, "both results released exactly once");
  });

  it("a rich result flows straight into a rich parameter: ownership moves through the call", async () => {
    let saw = "";
    const run = await runWithEnv(
      [
        'extern "env" fn make() -> Bytes;',
        'extern "env" fn shout(b: Bytes) -> i32;',
        "fn main() -> i32 {",
        "  shout(make())", // no local ever holds the result
        "}",
      ].join("\n"),
      {
        make: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          const h = hostOf(currentInstance!);
          const ptr = ex.rho_abi_alloc(3, KIND_BYTES);
          return fill(h, ptr, new Uint8Array([7, 8, 9]), KIND_BYTES);
        },
        shout: (p: number) => {
          const h = hostOf(currentInstance!);
          const len = h.view().getUint32(p + 12, true);
          const data = h.view().getUint32(p + 20, true);
          saw = [...h.bytes().subarray(data, data + len)].join(",");
          return len;
        },
      },
    );
    assert.equal(saw, "7,8,9", "the borrowed parameter still carries the result's bytes");
    assert.equal(run.value, 3);
    assert.equal(run.liveObjects, 0, "the moved-through object released exactly once");
  });

  it("empty rich results cross and behave: an empty string, an empty Bytes, a grown Array[byte]", async () => {
    const run = await runWithEnv(
      [
        'extern "env" fn s() -> string;',
        'extern "env" fn b() -> Bytes;',
        'extern "env" fn a() -> Array[byte];',
        "fn main() -> i32 {",
        '  if s() != "" { return -1; }',
        "  if b().len() != 0 { return -2; }",
        "  let mut arr = a();",
        "  arr.push(200);",
        "  arr.get(0) as i32",
        "}",
      ].join("\n"),
      {
        s: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          return ex.rho_abi_alloc(0, KIND_STRING);
        },
        b: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          return ex.rho_abi_alloc(0, KIND_BYTES);
        },
        a: () => {
          const ex = currentInstance!.exports as unknown as { rho_abi_alloc: (n: number, k: number) => number };
          return ex.rho_abi_alloc(0, KIND_ARRAY_BYTE);
        },
      },
    );
    assert.equal(run.value, 200);
    assert.equal(run.liveObjects, 0);
  });
});

describe("extern: the failure law (host returns 0)", () => {
  it("a 0 rich result traps with the kind-6 record naming the call site", async () => {
    const source = [
      'extern "env" fn boom(n: i32) -> Bytes;',
      "fn main() {",
      "  let b = boom(3);",
      "  println(b.len());",
      "}",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { boom: () => 0 } },
    });
    assert.throws(() => (instance.exports["main"] as () => void)(), WebAssembly.RuntimeError);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_EXTERN, "trap kind 6 (extern result allocation failed)");
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 0, "no operands");
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 8, true), 0);
    const at = source.indexOf("boom(3)");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 12, true), at, "the record names the call site's offset");
  });

  it("a scalar result of 0 is an ordinary value and never traps", async () => {
    const run = await runWithEnv(
      'extern "env" fn zero() -> i32;\nfn main() -> i32 { zero() + zero() }',
      { zero: () => 0 },
    );
    assert.equal(run.value, 0);
    assert.equal(run.liveObjects, 0);
  });

  it("a 0 rich result traps even when the value is discarded", async () => {
    // The null check happens before any ownership question: discarding the
    // result must not swallow the allocation-failure report.
    const source = [
      'extern "env" fn boom() -> Bytes;',
      "fn main() {",
      "  boom();",
      "}",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { env: { boom: () => 0 } },
    });
    assert.throws(() => (instance.exports["main"] as () => void)(), WebAssembly.RuntimeError);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_EXTERN);
    const at = source.indexOf("boom();");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 12, true), at, "the discarded call site's offset");
  });
});

describe("extern: rich signatures shape the module, not just the calls", () => {
  it("a rich extern alone exports rho_abi_alloc/rho_abi_free; a scalar one exports neither", async () => {
    const rich = compile('extern "env" fn shout(s: string);\nfn main() { shout("x"); }');
    assert.equal(rich.ok, true, JSON.stringify(rich.diagnostics));
    const richExports = WebAssembly.Module.exports(await WebAssembly.compile(rich.wasm!.slice())).map((e) => e.name);
    assert.ok(richExports.includes("rho_abi_alloc"), "the host needs the allocator to build results");
    assert.ok(richExports.includes("rho_abi_free"), "the boundary pair travels together");
    assert.deepEqual(await importPairs(rich.wasm!), ["env.shout"], "the import stays one flat i32 entry");

    const scalar = compile('extern "env" fn f(x: i32) -> i32;\nfn main() -> i32 { f(1) }');
    assert.equal(scalar.ok, true);
    const scalarExports = WebAssembly.Module.exports(await WebAssembly.compile(scalar.wasm!.slice())).map((e) => e.name);
    assert.ok(!scalarExports.includes("rho_abi_alloc"), "scalar-only modules carry neither helper");
    assert.ok(!scalarExports.includes("rho_abi_free"));
  });

  it("a rich extern nothing calls contributes no import and no helpers", async () => {
    const result = compile('extern "env" fn ghost(s: string) -> Bytes;\nfn main() { 7; }');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(await importPairs(result.wasm!), []);
    const names = WebAssembly.Module.exports(await WebAssembly.compile(result.wasm!.slice())).map((e) => e.name);
    assert.ok(!names.includes("rho_abi_alloc"), "dead rich externs pull nothing in");
    const { instance } = await WebAssembly.instantiate(result.wasm!.slice(), {});
    assert.equal(typeof instance.exports["main"], "function");
  });

  it("compiles byte-identically twice with rich externs", () => {
    const source = [
      'extern "env" fn fetch(b: Bytes) -> Bytes;',
      'extern "env" fn shout(s: string) -> i32;',
      "fn main() -> i32 { shout(\"x\") + fetch(Bytes.new()).len() }",
      "",
    ].join("\n");
    const one = compile(source);
    const two = compile(source);
    assert.equal(one.ok && two.ok, true);
    assert.deepEqual(Array.from(one.wasm!), Array.from(two.wasm!));
  });
});

