/**
 * The `pub fn` export contract's rejection diagnostics (E0201) and the
 * closure-move assign errors, pinned by exact message, code and span.
 *
 * These five export restrictions are the boundary that keeps a compiled
 * module callable: a user export must not collide with the names the module
 * itself exports (`memory`, `_start`, `__rho_live_objects`), must stay inside
 * the boundary value set on both sides of the signature — the scalars plus
 * the rich kinds (`string`, `Bytes`, `Array[byte]`) that cross as
 * pointer/length pairs — and must not be generic — an export has no call
 * site to monomorphize at. A refactor that silently drops any of these
 * checks would otherwise leave CI green while a module ships an export no
 * host can call.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile } from "../src/index.js";

/** Assert `source` produces exactly `message` with code E0201, spanning [start, end). */
function expectExportError(source: string, message: string, start: number, end: number): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected '${message}' in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.equal(hit.code, "E0201", `unexpected code for '${message}'`);
  assert.equal(hit.start, start, `span start for '${message}'`);
  assert.equal(hit.end, end, `span end for '${message}'`);
}

describe("export restrictions (E0201)", () => {
  it("rejects an export named like the module's own exports", () => {
    expectExportError(
      "pub fn memory() -> i32 { 0 }",
      "exported function 'memory' collides with a name the compiled module exports; pick another",
      7,
      13,
    );
    expectExportError(
      "pub fn _start() -> i32 { 0 }",
      "exported function '_start' collides with a name the compiled module exports; pick another",
      7,
      13,
    );
    expectExportError(
      "pub fn __rho_live_objects() -> i32 { 0 }",
      "exported function '__rho_live_objects' collides with a name the compiled module exports; pick another",
      7,
      25,
    );
  });

  it("accepts every rich boundary parameter and result (the interop layer compiles it)", () => {
    // The rich kinds cross as (ptr, len) pairs over the rho_abi_alloc/
    // rho_abi_free contract; the accepting behavior replaces the old
    // rejections (a string export used to be E0201) and is exercised
    // end-to-end by the interop suite (interop.test.ts). `char` rides the
    // scalar row: a wasm i32 carrying its Unicode scalar value, read back by
    // its own name like `byte` and `bool`.
    const result = compile(
      [
        'pub fn echo(s: string) -> string { s }',
        "pub fn take(b: Bytes) -> i32 { b.len() }",
        "pub fn give() -> Bytes { bytes_new() }",
        "pub fn count(a: Array[byte]) -> i32 { a.len() }",
        "pub fn code(c: char) -> i32 { c as i32 }",
        "pub fn mark(c: char) {}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
    );
    assert.equal(result.ok, true, `rich exports must compile: ${JSON.stringify(result.diagnostics)}`);
  });

  it("accepts every composite boundary parameter and result (rho_abi v1)", () => {
    // The composite kinds cross as the heap objects they already are, shaped
    // by the section's records (rho_abi v1); exercised end to end by the
    // interop-values suite and the generated glue's web-values suite.
    const result = compile(
      [
        "struct P {",
        "  x: f64,",
        "  label: string,",
        "}",
        "enum E {",
        "  A(i32),",
        "  B,",
        "}",
        "pub fn swap(p: P) -> P {",
        "  P { x: p.x, label: p.label }",
        "}",
        "pub fn pick(e: E) -> E {",
        "  match e {",
        "    E::A(n) => E::A(n),",
        "    E::B => E::B,",
        "  }",
        "}",
        "pub fn find(v: i32) -> Option[i32] {",
        "  if v > 0 { Some(v) } else { None }",
        "}",
        "pub fn half(v: i32) -> Result[i32, string] {",
        '  if v % 2 == 0 { Result::Ok(v / 2) } else { Result::Err("odd") }',
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
    );
    assert.equal(result.ok, true, `composite exports must compile: ${JSON.stringify(result.diagnostics)}`);
  });

  it("rejects a parameter outside the boundary value set, spanning the parameter name", () => {
    // `string`, `char`, and the composite kinds are IN the set now; the
    // wider array, the map, a struct with an unsupported field, and the
    // shapes whose JS arms would collide (a nested Result, Option[Option])
    // are not.
    expectExportError(
      "pub fn g(xs: Array[i32]) -> i32 { 0 }",
      "exported function 'g' takes a 'Array[i32]' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      9,
      11,
    );
    expectExportError(
      "struct S { items: Array[i32] }\npub fn h(s: S) -> i32 { s.items.len() }",
      "exported function 'h' takes a 'S' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      40,
      41,
    );
    expectExportError(
      "pub fn m(m0: Map[string, i32]) -> i32 { 0 }",
      "exported function 'm' takes a 'Map[string, i32]' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      9,
      11,
    );
    expectExportError(
      "pub fn o(o0: Option[Option[i32]]) -> i32 { 0 }",
      "exported function 'o' takes a 'Option[Option[i32]]' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      9,
      11,
    );
    expectExportError(
      "pub fn r(r0: Option[Result[i32, string]]) -> i32 { 0 }",
      "exported function 'r' takes a 'Option[Result[i32, string]]' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      9,
      11,
    );
  });

  it("rejects a result outside the boundary value set, spanning the function name", () => {
    expectExportError(
      "pub fn g() -> Array[i32] { array_new() }",
      "exported function 'g' returns 'Array[i32]' — exported results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      7,
      8,
    );
    expectExportError(
      "struct S { items: Array[i32] }\npub fn h() -> S { S { items: array_new() } }",
      "exported function 'h' returns 'S' — exported results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes, Array[byte], structs, enums, Option and Result so far",
      38,
      39,
    );
  });

  it("keeps extern signatures inside the SAME boundary set the exports use (E0202)", () => {
    // The rich kinds cross now (the borrow/alloc law in wasm/abiwrappers.ts);
    // anything past the shared boundary set still names the offending
    // parameter with the extern's own wording.
    const ok = check('extern "env" fn send(s: string) -> i32;\nfn main() -> i32 { 0 }');
    assert.equal(ok.ok, true, JSON.stringify(ok.diagnostics));
    const source = "extern \"env\" fn send(m: Map[string, i32]);\nfn main() -> i32 { 0 }";
    const result = check(source);
    const hit = result.diagnostics.find((d) => d.code === "E0202");
    assert.ok(hit !== undefined, "a Map extern parameter must still be E0202");
    assert.equal(
      hit.message,
      "extern 'send' takes a 'Map[string, i32]' parameter ('m') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far",
    );
  });

  it("rejects a generic export", () => {
    expectExportError(
      "pub fn pick[T](x: T) -> T { x }",
      "exported function 'pick' must not be generic — monomorphization happens per call site, and an export has none",
      7,
      11,
    );
  });

  it("rejects 'pub' on a struct, an enum and a trait", () => {
    expectExportError(
      "pub struct S { x: i32 }",
      "'pub' on a struct is not supported yet — 'pub' currently marks exported top-level functions only",
      11,
      12,
    );
    expectExportError(
      "pub enum E { A }",
      "'pub' on a enum is not supported yet — 'pub' currently marks exported top-level functions only",
      9,
      10,
    );
    expectExportError(
      "pub trait T { fn draw(self); }",
      "'pub' on a trait is not supported yet — 'pub' currently marks exported top-level functions only",
      10,
      11,
    );
  });
});

describe("closure-captured moves rejected on assignment", () => {
  // Struct and enum captures move the value into the closure; strings and
  // arrays capture by reference count and stay assignable. The moved-assign
  // check runs before the immutability check, so a plain (non-mut) binding
  // reports the move, not "immutable variable".

  it("rejects assigning to a struct variable a closure moved", () => {
    const source = `
      struct Box { v: i32 }
      fn main() -> i32 {
        let b = Box { v: 1 };
        let f = fn() -> i32 { println("keep \${b.v}"); 0 };
        b = Box { v: 2 };
        f();
        0
      }
    `;
    const result = check(source);
    const hit = result.diagnostics.find(
      (d) => d.message === "cannot assign to 'b': it was moved into a closure",
    );
    assert.ok(
      hit !== undefined,
      `expected the closure-move assign error in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
    assert.equal(hit.start, source.indexOf("b = Box { v: 2 }"), "span start on the assign target");
    assert.equal(hit.start + 1, hit.end, "span end after the one-character target");
  });

  it("rejects assigning to a field of a struct variable a closure moved", () => {
    const source = `
      struct Box { v: i32 }
      fn main() -> i32 {
        let b = Box { v: 1 };
        let f = fn() -> i32 { println("keep \${b.v}"); 0 };
        b.v = 2;
        f();
        0
      }
    `;
    const result = check(source);
    const hit = result.diagnostics.find(
      (d) => d.message === "cannot assign to a field of 'b': it was moved into a closure",
    );
    assert.ok(
      hit !== undefined,
      `expected the closure-move field assign error in: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
    );
    assert.equal(hit.start, source.indexOf("b.v = 2;"), "span start on the field target");
    assert.equal(hit.end, hit.start + 3, "span end covers 'b.v'");
  });

  it("a string captured by a closure stays assignable (reference capture)", () => {
    const source = `
      fn main() -> i32 {
        let mut s = "a";
        let f = fn() -> i32 { println(s); 0 };
        s = "b";
        f();
        0
      }
    `;
    const result = check(source);
    assert.deepEqual(
      result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
      [],
      "a reference-captured string must not reject a later assign",
    );
  });
});
