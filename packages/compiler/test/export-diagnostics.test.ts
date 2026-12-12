/**
 * The `pub fn` export contract's rejection diagnostics (E0201) and the
 * closure-move assign errors, pinned by exact message, code and span.
 *
 * These five export restrictions are the boundary that keeps a compiled
 * module callable: a user export must not collide with the names the module
 * itself exports (`memory`, `_start`, `__rho_live_objects`), must stay inside
 * the boundary scalar set on both sides of the signature, and must not be
 * generic — an export has no call site to monomorphize at. A refactor that
 * silently drops any of these checks would otherwise leave CI green while a
 * module ships an export no host can call.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";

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

  it("rejects a non-scalar parameter, spanning the parameter name", () => {
    expectExportError(
      'pub fn f(s: string) -> i32 { 0 }',
      "exported function 'f' takes a 'string' parameter — exported parameters support i32, i64, f32, f64, byte and bool so far",
      9,
      10,
    );
    expectExportError(
      "pub fn g(xs: Array[i32]) -> i32 { 0 }",
      "exported function 'g' takes a 'Array[i32]' parameter — exported parameters support i32, i64, f32, f64, byte and bool so far",
      9,
      11,
    );
  });

  it("rejects a non-scalar result, spanning the function name", () => {
    expectExportError(
      'pub fn f() -> string { "" }',
      "exported function 'f' returns 'string' — exported results support i32, i64, f32, f64, byte, bool and unit so far",
      7,
      8,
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
