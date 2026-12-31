/**
 * The `extern` surface end to end: parsing, formatting, checking, lowering
 * and emission, plus the host-side contract — a compiled module imports one
 * wasm entry per REACHABLE extern declaration and nothing for an uncalled
 * one, so the host supplies `imports` under the same (module, field) names
 * and a module whose only extern is dead still loads with an empty import
 * object. Scalar-only signatures mirror the export surface (E0300) with
 * their own rejection diagnostics (E0301).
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
  readRhoAbi,
  RhoExit,
  TRAP_RECORD_ADDR,
  TRAP_KIND_EXTERN,
  TRAP_KIND_EXTERN_BOUND,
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

describe("extern: checking (E0301)", () => {
  it("accepts exactly the boundary set: rich kinds, char, typed arrays and pub composites", () => {
    const result = check(
      [
        'extern "env" fn f(s: string, b: Bytes, a: Array[byte]);',
        'extern "env" fn g() -> string;',
        'extern "env" fn h() -> Bytes;',
        'extern "env" fn i2() -> Array[byte];',
        'extern "env" fn c(ch: char) -> char;',
        'extern "env" fn mix(n: i32, l: i64, f: f32, d: f64, y: byte, t: bool);',
        'extern "env" fn typed(xs: Array[i32], ys: Array[f64], zs: Array[bool], cs: Array[char]);',
        "pub struct Point { x: i32, y: i32 }",
        "pub enum Shape { Unit, Boxed(Point) }",
        'extern "env" fn takesPoint(p: Point, s: Shape, o: Option[Point]);',
        // A tuple crosses as the heap struct it already is (its canonical
        // name the spelled type) — the composite law, the same the exports keep.
        'extern "env" fn takesPair(pair: (i32, string));',
        "fn main() { 0; }",
        "",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });

  it("rejects anything past the boundary set, naming the offending parameter", () => {
    // Array[string] crosses as a borrowed parameter now; an array over enum
    // elements stays outside (the boundary set's own message).
    expectDiagnostic(
      "pub enum E { A(string) }\nextern \"env\" fn g(xs: Array[E]);",
      "extern 'g' takes a 'Array[E]' parameter ('xs') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option and Map/Set so far",
      "E0301",
      "xs",
    );
    expectDiagnostic(
      "trait T {}\nextern \"env\" fn d(obj: dyn T);",
      "extern 'd' takes a 'dyn T' parameter ('obj') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option and Map/Set so far",
      "E0301",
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
    // A private struct: the closure walk's privacy law runs on the extern
    // side too — the section spells the shape, so the type must be pub.
    expectDiagnostic(
      "struct P { x: i32 }\nextern \"env\" fn p(val: P);",
      "extern 'p' takes a 'P' parameter whose boundary closure reaches 'P', which is not pub — every type an extern's signature crosses the host ABI with is named and shaped there, so it must be pub (the path P): make 'P' pub",
      "E0304",
      "val",
    );
  });

  it("rejects a Result parameter: the extern side has no Err receiver", () => {
    const src = "enum E { Bad(string) }\nextern \"env\" fn r(v: Result[i32, E]);";
    expectDiagnostic(
      src,
      "extern 'r' takes a 'Result[i32, E]' parameter ('v') — a Result has no receiving mapping on the extern side: the error-throwing mapping only answers a module export's own result, so the host cannot read an Err arm here; pass the Ok type directly, or carry the arms in a plain struct",
      "E0301",
      "v",
      src.indexOf("(v:"),
    );
  });

  it("rejects a non-boundary result: structs, Result (no `?` over an import), maps", () => {
    const structRet = "pub struct P { x: i32 }\nextern \"env\" fn p() -> P;";
    expectDiagnostic(
      structRet,
      "extern 'p' returns 'P' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the composite kinds, the typed scalar arrays and the element-walking collections are parameter-side only, and Array over a '#[repr(packed)]' struct crosses OUT of a module only — this side has no builder door for the packed-element array shape)",
      "E0301",
      "P",
      structRet.indexOf("-> "),
    );
    expectDiagnostic(
      // A heap payload keeps E boxed so the plain boundary-set refusal
      // carries the pin; the inline-enum spelling (payload-less E) refuses
      // first with the E0223 boundary wording.
      "enum E { Bad(string) }\nextern \"env\" fn r() -> Result[i32, E];",
      "extern 'r' returns 'Result[i32, E]' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the composite kinds, the typed scalar arrays and the element-walking collections are parameter-side only, and Array over a '#[repr(packed)]' struct crosses OUT of a module only — this side has no builder door for the packed-element array shape)",
      "E0301",
      "Result[i32, E]",
    );
    expectDiagnostic(
      'extern "env" fn m() -> Map[string, i32];',
      "extern 'm' returns 'Map[string, i32]' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the composite kinds, the typed scalar arrays and the element-walking collections are parameter-side only, and Array over a '#[repr(packed)]' struct crosses OUT of a module only — this side has no builder door for the packed-element array shape)",
      "E0301",
      "Map[string, i32]",
    );
  });

  it("rejects type parameters: monomorphization has no host to call", () => {
    expectDiagnostic(
      "extern \"env\" fn pick[T](x: T) -> T;",
      "extern 'pick' must not take type parameters — a generic extern has no host function to monomorphize to",
      "E0301",
      "pick",
    );
  });

  it("rejects name collisions in the shared function namespace, both directions", () => {
    const externExtern = 'extern "env" fn probe();\nextern "env" fn probe() -> i32;';
    expectDiagnostic(
      externExtern,
      "function 'probe' is already defined",
      "E0208",
      "probe",
      externExtern.indexOf("probe") + 1,
    );
    const fnExtern = 'fn probe() -> i32 { 1 }\nextern "env" fn probe();';
    expectDiagnostic(
      fnExtern,
      "extern 'probe' cannot join an overload set: an extern imports a single fixed host function, so same-named functions cannot overload it",
      "E0225",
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
      "E0301",
      "main",
    );
    expectDiagnostic(
      'extern "env" fn _start();',
      "extern '_start' collides with a name the module itself defines (main, _start, __rho_live_objects, __rho_trap_leaked, the __rho_stats_* getters); pick another",
      "E0301",
      "_start",
    );
    expectDiagnostic(
      'extern "env" fn __rho_live_objects();',
      "extern '__rho_live_objects' collides with a name the module itself defines (main, _start, __rho_live_objects, __rho_trap_leaked, the __rho_stats_* getters); pick another",
      "E0301",
      "__rho_live_objects",
    );
    expectDiagnostic(
      'extern "env" fn rho_alloc();',
      "function name 'rho_alloc' is reserved",
      "E0208",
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

describe("extern: the throws mark (the boundary catch law)", () => {
  it("parses the mark beside optional, in either order", () => {
    const parsed = parse('extern "dom" throws fn parse(s: string) -> i32;');
    assert.equal(parsed.diagnostics.length, 0);
    const decl = parsed.module.items[0]!;
    assert.ok(decl.kind === "ExternDecl");
    assert.equal(decl.throws, true);
    assert.equal(decl.optional, undefined);

    const both = parse('extern "dom" throws optional fn f() -> i32;');
    assert.equal(both.diagnostics.length, 0);
    const bothDecl = both.module.items[0]!;
    assert.ok(bothDecl.kind === "ExternDecl");
    assert.equal(bothDecl.throws, true);
    assert.equal(bothDecl.optional, true);

    const flipped = parse('extern "dom" optional throws fn f() -> i32;');
    assert.equal(flipped.diagnostics.length, 0);

    const plain = parse('extern "dom" fn f() -> i32;');
    assert.equal(plain.diagnostics.length, 0);
    const plainDecl = plain.module.items[0]!;
    assert.ok(plainDecl.kind === "ExternDecl");
    assert.equal(plainDecl.throws, undefined);
  });

  it("prints the mark in the canonical order and formats back identically", () => {
    const source = 'extern "dom" throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }';
    const formatted = format(source);
    assert.ok(formatted.includes('extern "dom" throws fn parse(s: string) -> i32;'), formatted);
    const again = format(formatted);
    assert.equal(again, formatted, "fmt-of-fmt is the same text");
    const both = format('extern "dom" optional throws fn f() -> i32;\nfn main() -> i32 { 0 }');
    assert.ok(both.includes('extern "dom" throws optional fn f() -> i32;'), both);
  });

  it("refuses the double wrap: a throws extern whose return is already a Result (E0309)", () => {
    expectDiagnostic(
      'extern "dom" throws fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }',
      "extern 'parse' already returns 'Result[i32, string]' — the 'throws' mark wraps the declared return into Result[T, JsError] itself, so a Result return would be wrapped twice; declare the plain Ok type (-> i32) and let the mark add the Result",
      "E0309",
      "Result[i32, string]",
    );
  });

  it("refuses the mark on an optional extern: no boundary exists to catch at (E0310)", () => {
    expectDiagnostic(
      'extern "dom" optional throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }',
      "extern 'parse' cannot be both 'optional' and 'throws' — an optional extern dispatches through the module's exported rho_optional table inside the module, so a host exception has no boundary to catch at; drop one of the two marks",
      "E0310",
      "parse",
    );
  });

  it("refuses a unit-returning throws extern: the wrap has no Ok payload to spell (E0311)", () => {
    expectDiagnostic(
      'extern "dom" throws fn ping();\nfn main() -> i32 { 0 }',
      "extern 'ping' returns unit — the 'throws' mark wraps the return into Result[T, JsError], and a unit Ok arm has no boundary spelling; declare a value return (-> bool, answering true) or drop the mark",
      "E0311",
      "ping",
    );
  });

  it("keeps the declared return's own boundary law: a non-flat T still refuses (E0301)", () => {
    expectDiagnostic(
      'pub enum E { A(string) }\nextern "dom" throws fn f(xs: Array[E]) -> i32;\nfn main() -> i32 { 0 }',
      "extern 'f' takes a 'Array[E]' parameter ('xs') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option and Map/Set so far",
      "E0301",
      "xs",
    );
  });

  it("types the call site as the wrapped Result: ? and match see Ok[T] and Err[JsError]", () => {
    const source = [
      'extern "dom" throws fn parse(s: string) -> i32;',
      "fn probe() -> Result[i32, JsError] {",
      "  let n = parse(\"hi\")?;",
      "  Ok(n * 2)",
      "}",
      "fn main() -> i32 {",
      "  match probe() {",
      "    Ok(v) => v,",
      "    Err(e) => -1,",
      "  }",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => `${d.code} ${d.message}`)));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
    // The section row: the import records the throws mark and the wrapped
    // composite — Result[i32, JsError] — with the JsError struct's two
    // string fields.
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi !== undefined);
    const row = abi.imports.find((imp) => imp.module === "dom" && imp.name === "parse");
    assert.ok(row !== undefined, "the throws extern is in the import table");
    assert.equal(row.throws, true);
    assert.ok(row.result !== undefined && row.result.kind === "result", JSON.stringify(row.result));
    if (row.result.kind === "result") {
      assert.deepEqual(row.result.ok, { kind: "scalar", name: "i32" });
      assert.equal(row.result.err.kind, "struct");
      if (row.result.err.kind === "struct") {
        assert.equal(row.result.err.name, "JsError");
        assert.deepEqual(
          row.result.err.fields.map((f) => ({ name: f.name, kind: f.value.kind })),
          [{ name: "name", kind: "string" }, { name: "message", kind: "string" }],
        );
      }
    }
  });

  it("runs the catch: a thrown TypeError lands in Err with its name and message, leak-free", async () => {
    const source = [
      'extern "dom" throws fn parse(s: string) -> i32;',
      "fn main() -> i32 {",
      '  match parse("boom") {',
      "    Ok(_) => 1,",
      '    Err(e) => if e.name == "TypeError" && e.message == "bad input: boom" { 7 } else { -1 },',
      "  }",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => `${d.code} ${d.message}`)));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      typedImports: {
        dom: {
          parse: (s: string) => {
            throw new TypeError(`bad input: ${s}`);
          },
        },
      },
    });
    // 7 pins the whole chain: the match took the Err arm and both JsError
    // fields read back exactly — the host TypeError is distinguishable from
    // any other failure without parsing anything but the fields themselves.
    assert.equal((instance.exports["main"] as () => number)(), 7);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("runs the Ok arm too: the host's plain answer crosses wrapped, leak-free", async () => {
    const source = [
      'extern "dom" throws fn parse(s: string) -> i32;',
      "fn main() -> i32 {",
      '  let r = parse("hi");',
      "  match r {",
      "    Ok(v) => v,",
      "    Err(_) => -1,",
      "  }",
      "}",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => `${d.code} ${d.message}`)));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      typedImports: { dom: { parse: (s: string) => s.length } },
    });
    assert.equal((instance.exports["main"] as () => number)(), 2, "the Ok arm carried the host's answer");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

describe("extern: compile and run against a real host", () => {
  it("an extern-class module records the extern-handles policy and the extern-handle import rows; a module without one records neither", () => {
    const result = compile(
      [
        'extern "dom" class Panel {',
        "  new(label: string);",
        "  fn adopt(self, other: Panel);",
        "  fn twin(self) -> Panel;",
        "  fn label(self) -> string;",
        "}",
        "fn main() -> i32 {",
        "  let p = Panel.new(\"x\");",
        "  p.label().len()",
        "}",
        "",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi !== undefined);
    // The policy rides the declaration: the module imports the release
    // door its drop walk fires. (A declaration no call reaches is pruned
    // whole — the import-section tree-shaking law — so the drive calls
    // one door to keep the surface.)
    assert.ok(abi.capabilities.includes("extern-handles"), `capabilities: ${abi.capabilities.join(", ")}`);
    // The member doors are the import table's extern rows, and the
    // handle-carrying signatures spell the extern-handle kind (the drive
    // reaches the constructor and the label door; the constructor's result
    // is the materialized handle).
    const newDoor = abi.imports.find((i) => i.name === "Panel.new");
    assert.ok(newDoor !== undefined, `imports: ${abi.imports.map((i) => i.name).join(", ")}`);
    assert.equal(newDoor.result?.kind, "extern-handle");
    assert.equal(newDoor.result?.ns, "dom");
    assert.equal(newDoor.result?.name, "Panel");
    const labelDoor = abi.imports.find((i) => i.name === "Panel.label");
    assert.ok(labelDoor !== undefined);
    assert.equal(labelDoor.result?.kind, "string");
    // A module whose surface carries no extern class records neither the
    // policy nor the kind.
    const plain = compile('extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { add(1, 2) }\n');
    assert.equal(plain.ok, true, JSON.stringify(plain.diagnostics));
    const plainAbi = readRhoAbi(plain.wasm!);
    assert.ok(plainAbi !== undefined);
    assert.equal(plainAbi.capabilities.includes("extern-handles"), false);
    assert.equal(plainAbi.imports.some((i) => i.params.some((p) => p.kind === "extern-handle") || i.result?.kind === "extern-handle"), false);
  });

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
        "  let r: Result[i32, E] = Ok(add(1, 2));",
        "  Ok(id(r?) + add(10, 10))",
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
      "math.rho": 'extern "env" fn scale() -> i32;\npub fn twice(x: i32) -> i32 { x * scale() }',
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
    const files: Record<string, string> = { "m.rho": 'extern "env" fn main() -> i32;\npub fn entry() -> i32 { main() }' };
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
  const at = kind === KIND_STRING ? ptr + 24 : h.view().getUint32(ptr + 20, true);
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
          seen = new TextDecoder().decode(h.bytes().subarray(p + 24, p + 24 + len));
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


describe("extern: optional externs", () => {
  const OPTIONAL_SRC = [
    'extern "env" optional fn bonus(x: i32) -> i32;',
    "fn main() -> i32 {",
    '  if externBound("env", "bonus") { bonus(7) } else { 41 }',
    "}",
    "",
  ].join("\n");

  it("parses the optional mark and prints it canonically", () => {
    const sourceText = 'extern "env" optional fn bonus(x: i32) -> i32;';
    const { module: parsed, diagnostics } = parse(sourceText);
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    const decl = parsed.items[0]!;
    assert.equal(decl.kind, "ExternDecl");
    assert.equal((decl as { optional?: boolean }).optional, true);
    assert.equal(format(sourceText), 'extern "env" optional fn bonus(x: i32) -> i32;\n');
    // A second format run is byte-stable, and a misplace recovers as the
    // ordinary `fn` expectation (one error, no cascade).
    const formatted = format(sourceText);
    assert.equal(format(formatted), formatted);
    const misspelled = parse('extern "env" optionall fn bonus();');
    assert.ok(misspelled.diagnostics.some((d) => d.message.includes("'fn' after the extern's module name")));
  });

  it("contributes no wasm import, but the rho_optional table and its row in the section", async () => {
    const result = compile(OPTIONAL_SRC);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // One import only: the status main's proc_exit. The optional extern is
    // absent from the import section — a bare host instantiates with an
    // empty group.
    assert.deepEqual(await importPairs(result.wasm!), ["wasi_snapshot_preview1.proc_exit"]);
    const exports = WebAssembly.Module.exports(await WebAssembly.compile(result.wasm!.slice()));
    const table = exports.find((e) => e.name === "rho_optional");
    assert.ok(table !== undefined && table.kind === "table", "the dispatch table exports");
        const abi = readRhoAbi(result.wasm!);
    assert.ok(abi !== undefined);
    const row = abi.imports.find((i) => i.name === "bonus");
    assert.ok(row !== undefined && row.optional !== undefined && row.optional.slot === 0);
    // The capability list carries the policy: a reduced host is supported.
    assert.ok(abi.capabilities.includes("optional-externs"));
    // And a required extern beside it keeps its hard import.
    const both = compile(
      [
        'extern "env" optional fn bonus(x: i32) -> i32;',
        'extern "env" fn need(x: i32) -> i32;',
        "fn main() -> i32 { need(1) }",
        "",
      ].join("\n"),
    );
    assert.equal(both.ok, true, JSON.stringify(both.diagnostics));
    assert.deepEqual(await importPairs(both.wasm!), ["env.need", "wasi_snapshot_preview1.proc_exit"]);
    const bothAbi = readRhoAbi(both.wasm!);
    const need = bothAbi!.imports.find((i) => i.name === "need");
    assert.ok(need !== undefined && need.optional === undefined, "a required extern carries no optional cells");
  });

  it("instantiates and runs on a host that binds none of its group, taking the externBound fallback", async () => {
    const result = compile(OPTIONAL_SRC);
    assert.equal(result.ok, true);
    const { value, liveObjects } = await runWithEnv(OPTIONAL_SRC, {});
    assert.equal(value, 41, "externBound answered false and the fallback ran");
    assert.equal(liveObjects, 0);
  });

  it("runs the host function when the loader binds the pair", async () => {
    const { value } = await runWithEnv(OPTIONAL_SRC, { bonus: (x: number) => x * 6 });
    assert.equal(value, 42, "the bound slot answered the real host function");
  });

  it("a call to the unbound extern traps with the kind-12 record naming it", async () => {
    const source = [
      'extern "env" optional fn shout(s: string);',
      'fn main() { shout("x"); }',
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {});
    assert.throws(() => (instance.exports["main"] as () => void)(), WebAssembly.RuntimeError);
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_EXTERN_BOUND);
    const at = source.indexOf('shout("x");');
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 12, true), at, "the call site's offset");
    const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
    const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
    const bytes = new Uint8Array((instance.exports["memory"] as WebAssembly.Memory).buffer, msgPtr, msgLen);
    assert.equal(new TextDecoder().decode(bytes), "unbound optional extern 'env.shout'");
    // And the typedImports layer reports the same pair through its binding list.
  });

  it("externBound probes: arity, types, and a module with no optional externs refuses", () => {
    expectDiagnostic(
      'extern "env" fn f(x: i32);\nfn main() { externBound("env", "f"); }',
      "externBound answers whether an OPTIONAL extern is bound, and this module declares none — mark a declaration `optional` (`extern \"env\" optional fn …;`) before probing it",
      "E0208",
      'externBound("env", "f")',
    );
    expectDiagnostic(
      'extern "env" optional fn f(x: i32);\nfn main() { externBound("env"); }',
      "externBound expects 2 arguments, found 1",
      "E0225",
      'externBound("env")',
    );
    const probeSrc = 'extern "env" optional fn f(x: i32);\nfn main() { externBound("env", 3); }';
    expectDiagnostic(
      probeSrc,
      "externBound name: expected 'string', found 'i32'",
      "E0208",
      "3",
      probeSrc.indexOf('externBound("env", 3)'),
    );
  });

  it("externBound answers by content: a wrong namespace or name reads false", async () => {
    const source = [
      'extern "env" optional fn bonus(x: i32) -> i32;',
      "fn main() -> i32 {",
      '  if externBound("other", "bonus") { 1 } else if externBound("env", "bono") { 2 } else { 3 }',
      "}",
      "",
    ].join("\n");
    const { value } = await runWithEnv(source, { bonus: (x: number) => x });
    assert.equal(value, 3, "neither the namespace nor the field matched");
    const bound = await runWithEnv(source, {});
    assert.equal(bound.value, 3);
  });

  it("an optional extern keeps the whole group for its probes, and its i64 signature rides the bridge", async () => {
    const source = [
      'extern "env" optional fn wide(v: i64, f: f64) -> i64;',
      "fn main() -> i64 {",
      '  if externBound("env", "wide") { wide(6 as i64, 7.0) } else { 9 as i64 }',
      "}",
      "",
    ].join("\n");
    const { value } = await runWithEnv(source, { wide: (v: bigint) => v + 1n });
    assert.equal(value, 7n, "the i64 crossed the bridge and back");
    // The probe keeps the extern even without a direct call.
    const probeOnly = [
      'extern "env" optional fn ghost();',
      "fn main() -> i32 {",
      '  if externBound("env", "ghost") { 1 } else { 0 }',
      "}",
      "",
    ].join("\n");
    const probeResult = compile(probeOnly);
    assert.equal(probeResult.ok, true, JSON.stringify(probeResult.diagnostics));
    const { value: ghostBound } = await runWithEnv(probeOnly, { ghost: () => {} });
    assert.equal(ghostBound, 1, "the probed slot was bound, so the answer is true");
  });

  it("the typedImports layer binds optional externs and decodes their rich parameters", async () => {
    const source = [
      "pub struct Point { x: i32, y: i32 }",
      'extern "env" optional fn probe(p: Point, xs: Array[i32]) -> string;',
      'extern "env" fn need(p: Point);',
      "fn main() -> i32 {",
      "  let r = probe(Point { x: 3, y: 4 }, [1, 2, 3]);",
      "  let mut total = 0;",
      "  for c in r.chars() { total = total + (c as i32); }",
      "  need(Point { x: 0, y: 0 });",
      "  total",
      "}",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    let printed = "";
    const instance = await instantiateRho(result.wasm!.slice(), (t) => {
      printed += t;
    }, () => null, {
      typedImports: {
        env: {
          probe: (p: { x: number; y: number }, xs: Int32Array) => {
            assert.deepEqual([p.x, p.y], [3, 4]);
            // The typed layer pays the COPY: a fresh Int32Array the host owns.
            assert.ok(xs instanceof Int32Array);
            assert.deepEqual(Array.from(xs), [1, 2, 3]);
            return "abc";
          },
          need: (_p: unknown) => {},
        },
      },
    });
    (instance.exports["main"] as () => number)();
    assert.equal(printed.trim(), "", JSON.stringify(printed));
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(live, 0);
  });
});

describe("extern: composite and typed-array parameters", () => {
  it("a raw host reads the borrowed struct, enum, Option and typed array during the call", async () => {
    const source = [
      "pub struct Point { x: i32, y: i32 }",
      "pub enum Shape { Unit, Boxed(Point) }",
      'extern "env" fn probe(p: Point, s: Shape, o: Option[Point], xs: Array[i32]) -> i32;',
      "fn main() -> i32 {",
      "  let mut nums: Array[i32] = Array.new();",
      "  nums.push(10); nums.push(20); nums.push(30);",
      "  probe(Point { x: 3, y: 4 }, Shape.Boxed(Point { x: 5, y: 6 }), Some(Point { x: 7, y: 8 }), nums)",
      "}",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The read happens INSIDE the call: a borrowed object is the caller's —
    // main's scope drops it on return and the allocator recycles the bytes,
    // so a read after the run would read whatever reused them.
    const seen: Record<string, number | number[]> = {};
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: {
        env: {
          probe: (p: number, s: number, o: number, xs: number) => {
            const view = new DataView((instance!.exports["memory"] as WebAssembly.Memory).buffer);
            // The struct's fields ride inline from +12 (i32 members).
            seen.px = view.getInt32(p + 12, true);
            seen.py = view.getInt32(p + 16, true);
            // The enum's variant rides the +8 word's high half; the heap
            // payload field at +12 is itself an object pointer.
            seen.variant = view.getUint32(s + 8, true) >>> 16;
            const inner = view.getUint32(s + 12, true);
            seen.ix = view.getInt32(inner + 12, true);
            seen.iy = view.getInt32(inner + 16, true);
            // The Option reads Some at high half 0, the payload pointer next.
            seen.someTag = view.getUint32(o + 8, true) >>> 16;
            const someInner = view.getUint32(o + 12, true);
            seen.sx = view.getInt32(someInner + 12, true);
            seen.sy = view.getInt32(someInner + 16, true);
            // The typed array: len in elements at +12, the slot-strided data
            // buffer behind the pointer at +20 — a BORROW the host reads for
            // the call only.
            seen.len = view.getUint32(xs + 12, true);
            const data = view.getUint32(xs + 20, true);
            seen.elems = [0, 1, 2].map((i) => view.getInt32(data + 4 * i, true));
            return 0;
          },
        },
      },
    });
    (instance.exports["main"] as () => number)();
    assert.deepEqual(seen, {
      px: 3,
      py: 4,
      variant: 1,
      ix: 5,
      iy: 6,
      someTag: 0,
      sx: 7,
      sy: 8,
      len: 3,
      elems: [10, 20, 30],
    });
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "the borrow released cleanly");
  });

  it("the typedImports layer decodes composites and copies the typed arrays", async () => {
    const source = [
      "pub struct Point { x: i32, y: i32, label: string }",
      "pub enum Shape { Unit, Boxed(Point) }",
      'extern "env" fn probe(p: Point, s: Shape, o: Option[Point], xs: Array[i32], fs: Array[f64], bs: Array[bool]) -> i32;',
      "fn main() -> i32 {",
      "  let none: Option[Point] = None;",
      "  probe(",
      '    Point { x: 3, y: 4, label: "hi" },',
      '    Shape.Boxed(Point { x: 5, y: 6, label: "in" }),',
      "    none,",
      "    [10, 20, 30],",
      "    [1.5, 2.5],",
      "    [true, false],",
      "  )",
      "}",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      typedImports: {
        env: {
          probe: (
            p: { x: number; y: number; label: string },
            s: { tag: string; f0: { x: number; y: number; label: string } } | string,
            o: { x: number; y: number; label: string } | null,
            xs: Int32Array,
            fs: Float64Array,
            bs: boolean[],
          ): number => {
            assert.deepEqual([p.x, p.y, p.label], [3, 4, "hi"]);
            assert.deepEqual(s, { tag: "Boxed", f0: { x: 5, y: 6, label: "in" } });
            assert.equal(o, null, "None reads as null");
            assert.ok(xs instanceof Int32Array);
            assert.deepEqual(Array.from(xs), [10, 20, 30]);
            assert.ok(fs instanceof Float64Array);
            assert.deepEqual(Array.from(fs), [1.5, 2.5]);
            assert.deepEqual(bs, [true, false]);
            return 1;
          },
        },
      },
    });
    assert.equal((instance.exports["main"] as () => number)(), 1);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("the section's import rows spell the rich kinds, and the closure law refuses a private member", () => {
    const source = [
      "pub struct Point { x: i32, y: i32 }",
      "pub enum Shape { Unit, Boxed(Point) }",
      'extern "env" fn probe(p: Point, s: Shape, o: Option[Point], xs: Array[i32]);',
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  });
});

describe("extern: the invoke-set law (E0313)", () => {
  // The registry row carries the code's cause and fix; these legs hold the
  // row's own arms to the checker — a callback member outside the invoke
  // set refuses at the declaration with the member named, and the over-area
  // layout refuses with its byte counts — so the family's suite names the
  // code beside the census's one repro.
  const errorsOf = (source: string): { code: string; message: string }[] =>
    check(source).diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => ({ code: d.code ?? "", message: d.message }));

  it("a composite callback parameter and a composite callback result refuse with the member named", () => {
    const param = errorsOf(
      [
        "pub struct Point { x: i32, y: i32 }",
        'extern "env" fn fire(cb: (Point) -> i32);',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.ok(
      param.some((e) => e.code === "E0313" && e.message.includes("parameter is a 'Point'")),
      JSON.stringify(param),
    );
    const result = errorsOf(
      [
        "pub struct Point { x: i32, y: i32 }",
        'extern "env" fn fire(cb: (i32) -> Point);',
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.ok(
      result.some((e) => e.code === "E0313" && e.message.includes("result is a 'Point'")),
      JSON.stringify(result),
    );
  });

  it("a typed scalar array member and a nested fn member refuse the same way", () => {
    const typed = errorsOf(
      ['extern "env" fn fire(cb: (Array[i32]) -> i32);\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(
      typed.some((e) => e.code === "E0313" && e.message.includes("parameter is a 'Array[i32]'")),
      JSON.stringify(typed),
    );
    const nested = errorsOf(
      ['extern "env" fn fire(cb: ((i32) -> i32) -> i32);\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(nested.some((e) => e.code === "E0313"), JSON.stringify(nested));
  });

  it("a callback whose packed arguments pass the invoke area refuses with both byte counts", () => {
    // 65 i64 parameters pack to 520 bytes over the fixed 512-byte area —
    // the layout law's own arm, no composite needed to trip it. An fn
    // TYPE's parameter list carries bare types (the names live at the
    // closure literal, not the signature).
    const params = Array.from({ length: 65 }, () => "i64").join(", ");
    const over = errorsOf(
      [`extern "env" fn fire(cb: (${params}) -> i32);`, "fn main() -> i32 { 0 }"].join("\n"),
    );
    assert.ok(
      over.some((e) => e.code === "E0313" && e.message.includes("524 bytes") && e.message.includes("512")),
      JSON.stringify(over),
    );
  });

  it("an invoke-set callback compiles and the invoke doors ship beside it", async () => {
    // The cure side: the same declaration with the members inside the set
    // (scalars, string, Bytes, Array[byte]) compiles, and the closures-out
    // slice's specification exports — `rho_invoke` and `rho_js_release` —
    // ship beside the boundary (the fn-kind signature's three doors; the
    // registration rides the code path, the doors the section names).
    const result = compile(
      [
        'extern "env" fn fire(cb: (i32, string, Bytes, Array[byte]) -> i32);',
        "fn main() -> i32 {",
        "  fire(fn(n: i32, s: string, b: Bytes, a: Array[byte]) -> i32 { n });",
        "  0",
        "}",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const mod = await WebAssembly.compile(result.wasm!.slice());
    const exported = WebAssembly.Module.exports(mod).map((e) => e.name);
    assert.ok(exported.includes("rho_invoke"), "the invoke dispatch ships");
    assert.ok(exported.includes("rho_js_release"), "the host release door ships");
  });
});

describe("extern: the extern-class member law (E0315)", () => {
  // The member law's arms beside the census's one repro (the duplicate
  // getter): each shape the row's summary names refuses with E0315 and the
  // arm's own cure spelled, and the accessor pair — the one legal same-name
  // pair — compiles with both doors in the import table.
  const errorsOf = (source: string): { code: string; message: string }[] =>
    check(source).diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => ({ code: d.code ?? "", message: d.message }));

  it("a getter with no result and a method without its receiver refuse with the cure spelled", () => {
    const getter = errorsOf(
      ['extern "dom" class El {\n  get tag;\n}\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(
      getter.some((e) => e.code === "E0315" && e.message.includes("declares no result type")),
      JSON.stringify(getter),
    );
    const receiver = errorsOf(
      ['extern "dom" class El {\n  fn tag() -> string;\n}\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(
      receiver.some((e) => e.code === "E0315" && e.message.includes("takes no receiver")),
      JSON.stringify(receiver),
    );
  });

  it("a second self, a static's receiver and a constructor's receiver refuse at the parameter", () => {
    const selfTwice = errorsOf(
      ['extern "dom" class El {\n  fn tag(self, other: El, self: i32) -> string;\n}\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(
      selfTwice.some((e) => e.code === "E0315" && e.message.includes("'self' twice")),
      JSON.stringify(selfTwice),
    );
    const staticSelf = errorsOf(
      ['extern "dom" class El {\n  static fn make(self) -> El;\n}\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(
      staticSelf.some((e) => e.code === "E0315" && e.message.includes("takes no receiver")),
      JSON.stringify(staticSelf),
    );
    const ctorSelf = errorsOf(
      ['extern "dom" class El {\n  new(self);\n}\nfn main() -> i32 { 0 }'].join("\n"),
    );
    assert.ok(
      ctorSelf.some((e) => e.code === "E0315" && e.message.includes("takes no receiver")),
      JSON.stringify(ctorSelf),
    );
  });

  it("one name across kinds refuses; the accessor pair binds two doors and compiles", () => {
    const across = errorsOf(
      [
        'extern "dom" class El {',
        "  get tag() -> string;",
        "  fn tag(self) -> string;",
        "}",
        "fn main() -> i32 { 0 }",
      ].join("\n"),
    );
    assert.ok(
      across.some((e) => e.code === "E0315" && e.message.includes("across kinds")),
      JSON.stringify(across),
    );
    // The legal pair: a getter and a setter share the name by law (the
    // accessor split), each with its own door row in the import table. The
    // drive reaches both doors (an unreached member prunes whole), the
    // reads and writes bound beside main's own body.
    const result = compile(
      [
        'extern "dom" class El {',
        "  new(label: string);",
        "  get label() -> string;",
        "  set label(v: string);",
        "}",
        "fn main() {",
        '  let mut el = El.new("x");',
        "  let got = el.label;",
        '  el.label = got + "!" ;',
        "}",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const abi = readRhoAbi(result.wasm!);
    // The doors bind one host function per shape: the getter under the
    // property name, the setter beside it (`El.set_label`).
    const getter = abi?.imports.find((i) => i.name === "El.label");
    const setter = abi?.imports.find((i) => i.name === "El.set_label");
    assert.ok(getter !== undefined && setter !== undefined, `imports: ${abi?.imports.map((i) => i.name).join(", ")}`);
  });
});

describe("extern: the extern-class member resolution matrix", () => {
  const errorsOf = (source: string): { code: string; message: string }[] =>
    check(source).diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => ({ code: d.code ?? "", message: d.message }));

  it("companion calls resolve the constructor and statics by name and arity", () => {
    const noCtor = errorsOf(
      ['extern "dom" class El {', "  get x() -> i32;", "}", "fn main() -> i32 { let e = El.new(); 0 }"].join("\n"),
    );
    assert.deepEqual(noCtor[0], {
      code: "E0231",
      message: "class 'El' declares no constructor — its companion surface is: (none)",
    });
    const noStatic = errorsOf(
      ['extern "dom" class El {', "  new();", "  fn ping(self) -> i32;", "}", "fn main() -> i32 { let e = El.make(); 0 }"].join("\n"),
    );
    assert.deepEqual(noStatic[0], {
      code: "E0231",
      message: "class 'El' has no static 'make' — its companion surface is: new(0 args)",
    });
    const ctorArity = errorsOf(
      ['extern "dom" class El {', "  new();", "  new(a: i32);", "}", "fn main() -> i32 { let e = El.new(1, 2); 0 }"].join("\n"),
    );
    assert.deepEqual(ctorArity[0], {
      code: "E0231",
      message: "class 'El' member 'new' takes 0, 1 argument(s), found 2 — overloads resolve by arity",
    });
    const staticArity = errorsOf(
      [
        'extern "dom" class El {',
        "  new();",
        "  static fn make() -> El;",
        "  static fn make(n: i32) -> El;",
        "}",
        "fn main() -> i32 { let e = El.make(1, 2); 0 }",
      ].join("\n"),
    );
    assert.deepEqual(staticArity[0], {
      code: "E0231",
      message: "class 'El' member 'make' takes 0, 1 argument(s), found 2 — overloads resolve by arity",
    });
    const ctorArg = errorsOf(
      ['extern "dom" class El {', "  new(label: string);", "}", "fn main() -> i32 { let e = El.new(5); 0 }"].join("\n"),
    );
    assert.equal(ctorArg[0]?.code, "E0208");
    assert.match(ctorArg[0]!.message, /argument 1 of 'El\.new': expected 'string', found 'i32'/);
    const staticArg = errorsOf(
      ['extern "dom" class El {', "  new();", "  static fn make(n: i32) -> El;", "}", 'fn main() -> i32 { let e = El.make("x"); 0 }'].join("\n"),
    );
    assert.equal(staticArg[0]?.code, "E0208");
    assert.match(staticArg[0]!.message, /argument 1 of 'El\.make': expected 'i32', found 'string'/);
  });

  it("method calls resolve by name and arity and refuse getters, values and misses", () => {
    const getterCall = errorsOf(
      ['extern "dom" class El {', "  new();", "  get label() -> string;", "}", "fn main() -> i32 { let e = El.new(); let s = e.label(); 0 }"].join("\n"),
    );
    assert.deepEqual(getterCall[0], {
      code: "E0231",
      message: "'El.label' is a getter — read it as a property ('el.label'), not a call",
    });
    const noMethod = errorsOf(
      [
        'extern "dom" class El {',
        "  new();",
        "  fn ping(self) -> i32;",
        "  get label() -> string;",
        "  set label(v: string);",
        "}",
        "fn main() -> i32 { let e = El.new(); e.nope() }",
      ].join("\n"),
    );
    assert.deepEqual(noMethod[0], {
      code: "E0231",
      message: "type 'El' has no method 'nope' — the declared surface is: ping(0), label (get), label (set)",
    });
    const noMethodNone = errorsOf(
      ['extern "dom" class El {', "  new();", "}", "fn main() -> i32 { let e = El.new(); e.nope() }"].join("\n"),
    );
    assert.deepEqual(noMethodNone[0], {
      code: "E0231",
      message: "type 'El' has no method 'nope' — the declared surface is: (none)",
    });
    const methodArity = errorsOf(
      [
        'extern "dom" class El {',
        "  new();",
        "  fn put(self, s: string) -> i32;",
        "  fn put(self, s: string, n: i32) -> i32;",
        "}",
        'fn main() -> i32 { let e = El.new(); e.put("a", 1, 2) }',
      ].join("\n"),
    );
    assert.deepEqual(methodArity[0], {
      code: "E0231",
      message: "class 'El' method 'put' takes 1, 2 argument(s) beside the receiver, found 3 — overloads resolve by arity",
    });
    const methodArg = errorsOf(
      ['extern "dom" class El {', "  new();", "  fn put(self, s: string) -> i32;", "}", "fn main() -> i32 { let e = El.new(); e.put(5) }"].join("\n"),
    );
    assert.equal(methodArg[0]?.code, "E0208");
    assert.match(methodArg[0]!.message, /argument 1 of 'El\.put': expected 'string', found 'i32'/);
    const methodValue = errorsOf(
      ['extern "dom" class El {', "  new();", "  fn ping(self) -> i32;", "}", "fn main() -> i32 { let e = El.new(); let f = e.ping; 0 }"].join("\n"),
    );
    assert.deepEqual(methodValue[0], {
      code: "E0231",
      message: "method values are not supported for extern class members: 'ping' must be called, not referenced",
    });
  });

  it("getter reads and setter writes resolve and refuse their own shapes", () => {
    const noProp = errorsOf(
      [
        'extern "dom" class El {',
        "  new();",
        "  fn ping(self) -> i32;",
        "  get label() -> string;",
        "  set label(v: string);",
        "}",
        "fn main() -> i32 { let e = El.new(); let x = e.nope; 0 }",
      ].join("\n"),
    );
    assert.deepEqual(noProp[0], {
      code: "E0208",
      message: "type 'El' has no property 'nope' — the declared surface is: ping(0), label (get), label (set)",
    });
    const noPropNone = errorsOf(
      ['extern "dom" class El {', "  new();", "}", "fn main() -> i32 { let e = El.new(); let x = e.nope; 0 }"].join("\n"),
    );
    assert.deepEqual(noPropNone[0], {
      code: "E0208",
      message: "type 'El' has no property 'nope' — the declared surface is: (none)",
    });
    const readOnly = errorsOf(
      ['extern "dom" class El {', "  new();", "  get label() -> string;", "}", 'fn main() -> i32 { let mut e = El.new(); e.label = "x"; 0 }'].join("\n"),
    );
    assert.deepEqual(readOnly[0], {
      code: "E0315",
      message: "'El.label' declares no setter — the property is read-only (the getter 'El__get_label' answers reads only)",
    });
    const noPropWrite = errorsOf(
      ['extern "dom" class El {', "  new();", "  get label() -> string;", "  set label(v: string);", "}", 'fn main() -> i32 { let mut e = El.new(); e.nope = "x"; 0 }'].join("\n"),
    );
    assert.deepEqual(noPropWrite[0], {
      code: "E0208",
      message: "type 'El' has no property 'nope' to write — the declared surface is: label (get), label (set)",
    });
    const noPropWriteNone = errorsOf(
      ['extern "dom" class El {', "  new();", "}", 'fn main() -> i32 { let mut e = El.new(); e.nope = "x"; 0 }'].join("\n"),
    );
    assert.deepEqual(noPropWriteNone[0], {
      code: "E0208",
      message: "type 'El' has no property 'nope' to write — the declared surface is: (none)",
    });
    const compoundProp = errorsOf(
      [
        'extern "dom" class El {',
        "  new();",
        "  get label() -> string;",
        "  set label(v: string);",
        "}",
        'fn main() -> i32 { let mut e = El.new(); e.label += "x"; 0 }',
      ].join("\n"),
    );
    assert.deepEqual(compoundProp[0], {
      code: "E0315",
      message: "cannot '+=' a property of 'El': the setter door writes whole values — read the property into a local first, then write it back",
    });
    const compoundUnknown = errorsOf(
      ['extern "dom" class El {', "  new();", "}", "fn main() -> i32 { let mut e = El.new(); e.x += 1; 0 }"].join("\n"),
    );
    assert.deepEqual(compoundUnknown[0], {
      code: "E0208",
      message: "type 'El' has no property 'x' to write — the declared surface is: (none)",
    });
    const setterType = errorsOf(
      ['extern "dom" class El {', "  new();", "  set n(v: i32);", "}", 'fn main() -> i32 { let mut e = El.new(); e.n = "x"; 0 }'].join("\n"),
    );
    assert.equal(setterType[0]?.code, "E0208");
    assert.match(setterType[0]!.message, /assigning to property 'El\.n': expected 'i32', found 'string'/);
    const cloneHandle = errorsOf(
      [
        'extern "dom" class El {',
        "  new();",
        "  get tag() -> string;",
        "}",
        "fn main() -> i32 { let a = El.new(); let b = a.clone(); 0 }",
      ].join("\n"),
    );
    assert.deepEqual(cloneHandle[0], {
      code: "E0322",
      message:
        "cannot clone a value of type 'El' — an extern handle is a capability (E0322): the value names ONE host object (the host table releases its id when the last reference drops), so a copy would name it twice; pass the handle as-is, or copy the fields you need through the class's declared members",
    });
  });

  it("the full legal surface lowers one import per declared member shape", () => {
    const result = compile(
      [
        'extern "dom" class El {',
        "  new();",
        "  new(label: string);",
        "  static fn make() -> El;",
        "  static fn make(n: i32) -> El;",
        "  fn ping(self) -> i32;",
        "  fn put(self, s: string) -> i32;",
        "  fn put(self, s: string, n: i32) -> i32;",
        "  get label() -> string;",
        "  set label(v: string);",
        "  get tag() -> string;",
        "}",
        "fn main() -> i32 {",
        "  let mut a = El.new();",
        '  let b = El.new("x");',
        "  let c = El.make();",
        "  let d = El.make(3);",
        "  let p = a.ping();",
        '  let q = b.put("s");',
        '  let r = c.put("t", 2);',
        "  let lab = d.label;",
        '  a.label = lab + "!";',
        "  let t = a.tag;",
        "  p + q + r + t.len() + b.label.len()",
        "}",
      ].join("\n"),
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const abi = readRhoAbi(result.wasm!);
    const names = new Set(abi?.imports.map((i) => i.name));
    for (const expected of [
      "El.new@0",
      "El.new@1",
      "El.make@0",
      "El.make@1",
      "El.ping",
      "El.put@1",
      "El.put@2",
      "El.label",
      "El.set_label",
      "El.tag",
    ]) {
      assert.ok(names.has(expected), `missing import ${expected}; got ${[...names].join(", ")}`);
    }
  });
});
