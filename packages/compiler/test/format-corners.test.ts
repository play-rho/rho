import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { format, formatResult } from "../src/index.js";
import type { FormatResult } from "../src/format.js";

/**
 * Printer corners no other format test reaches: the field-assignment target
 * spelling, string literals with nested braces inside an interpolation, and
 * the never-lose-a-comment fallback when a comment cannot be placed.
 */

function assertWellFormatted(source: string, expected: string): void {
  const result = formatResult(source);
  assert.deepEqual(
    result.diagnostics,
    [],
    `unexpected parse diagnostics: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.equal(result.unplacedComments, 0);
  assert.equal(result.text, expected);
  assert.equal(format(result.text), result.text, "formatting must be idempotent");
}

describe("formatter: printer corners", () => {
  it("formats a field-assignment target as `object.field = value`", () => {
    assertWellFormatted(
      "struct P { x: i32 }\nfn main() -> i32 {\n  let mut p = P { x: 1 };\n  p.x=2;\n  p.x\n}\n",
      "struct P {\n  x: i32,\n}\n\nfn main() -> i32 {\n  let mut p = P { x: 1 };\n  p.x = 2;\n  p.x\n}\n",
    );
  });

  it("keeps a nested string literal's braces and spacing inside an interpolation", () => {
    // The printer cannot yet re-emit an interpolation whose body holds a
    // string literal, so it leaves the statement untouched — which must stay
    // idempotent and never lose the literal.
    const src = 'fn main() -> i32 {\n  let s = "a${  "}"  }b";\n  0\n}\n';
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.text, src, "left untouched");
    assert.equal(format(result.text), result.text, "idempotent");
  });

  it("returns the source untouched with unplacedComments set for an unplaceable comment", () => {
    // A comment inside the `fn` keyword's tokens cannot be printed without
    // moving it; the never-lose-a-comment law returns the input unchanged.
    const src = "fn /* weird */ f() -> i32 { 0 }\n";
    const result: FormatResult = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 1);
    assert.equal(result.changed, false);
    assert.equal(result.text, src);
  });
});
