import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { format, formatResult, FORMAT_WIDTH } from "../src/format.js";

/**
 * The single-line preservation law for BLOCKS, per statement kind. A block
 * in expression position — an if/else branch, a while header — written on
 * one line keeps each statement's flat spelling (`formatStmtFlat`) when the
 * whole line fits the width budget; any piece that must break answers
 * `undefined` and the block falls back to the multi-line law. A function
 * BODY has no one-line form: it always breaks onto its own lines, and the
 * law is about the blocks nested inside it. Pinned here for every statement
 * arm the flat printer spells (let, assignment, return, break, continue,
 * expression, while, for), both directions: written-flat-and-fitting stays
 * flat, and written-flat-but-too-wide (or comment-bearing) breaks without
 * losing a comment. fmt∘fmt is idempotent on every shape.
 */

/** The properties every formatted source must satisfy, pinned to `expected`. */
function assertWellFormatted(source: string, expected: string): void {
  const result = formatResult(source);
  assert.deepEqual(
    result.diagnostics,
    [],
    `unexpected parse diagnostics: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.equal(result.unplacedComments, 0, "every comment should be placeable");
  assert.equal(result.text, expected);
  assert.equal(format(result.text), result.text, "formatting must be idempotent");
}

describe("formatter: one-line blocks keep each statement kind flat", () => {
  it("keeps a let with a block tail flat (the binding shape)", () => {
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { let y = 1; y } else { 0 } }\n",
      "fn f(c: bool) -> i32 {\n  if c { let y = 1; y } else { 0 }\n}\n",
    );
  });

  it("keeps a typed let flat, annotation included", () => {
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { let y: i32 = 1; y } else { 0 } }\n",
      "fn f(c: bool) -> i32 {\n  if c { let y: i32 = 1; y } else { 0 }\n}\n",
    );
  });

  it("keeps several lets and a tail flat when the line fits", () => {
    // The flat printer spells EVERY statement, joined with spaces — not
    // only the single-statement block.
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { let y = 1; let z = 2; y + z } else { 0 } }\n",
      "fn f(c: bool) -> i32 {\n  if c { let y = 1; let z = 2; y + z } else { 0 }\n}\n",
    );
  });

  it("keeps an assignment flat", () => {
    assertWellFormatted(
      "fn f(c: bool) -> i32 { let mut x = 1; if c { x += 2; } x }\n",
      "fn f(c: bool) -> i32 {\n  let mut x = 1;\n  if c { x += 2; }\n  x\n}\n",
    );
  });

  it("keeps a return with a value flat, and a bare return flat", () => {
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { return 1; } 0 }\n",
      "fn f(c: bool) -> i32 {\n  if c { return 1; }\n  0\n}\n",
    );
    assertWellFormatted(
      "fn u(c: bool) { if c { return; } }\n",
      "fn u(c: bool) {\n  if c { return; }\n}\n",
    );
  });

  it("keeps break and continue flat, labeled and bare", () => {
    assertWellFormatted(
      "fn f(c: bool) -> i32 { let mut i = 0; loop { if c { break; } i += 1; if i > 3 { break; } } i }\n",
      "fn f(c: bool) -> i32 {\n  let mut i = 0;\n  loop {\n    if c { break; }\n    i += 1;\n    if i > 3 { break; }\n  }\n  i\n}\n",
    );
    assertWellFormatted(
      "fn f(c: bool) -> i32 { let mut i = 0; outer: loop { if c { break outer; } i += 1; if i > 3 { break outer; } } i }\n",
      "fn f(c: bool) -> i32 {\n  let mut i = 0;\n  outer: loop {\n    if c { break outer; }\n    i += 1;\n    if i > 3 { break outer; }\n  }\n  i\n}\n",
    );
    assertWellFormatted(
      "fn f(xs: Array[i32]) -> i32 { let mut t = 0; outer: for v in xs { if v == 0 { continue outer; } t += v; } t }\n",
      "fn f(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  outer: for v in xs {\n    if v == 0 { continue outer; }\n    t += v;\n  }\n  t\n}\n",
    );
  });

  it("keeps an expression statement flat", () => {
    assertWellFormatted(
      "fn g() -> i32 { 7 }\nfn f(c: bool) -> i32 { if c { g(); } 0 }\n",
      "fn g() -> i32 {\n  7\n}\n\nfn f(c: bool) -> i32 {\n  if c { g(); }\n  0\n}\n",
    );
  });

  it("keeps a while header flat inside a one-line block", () => {
    // The while statement rides formatStmtFlat's WhileStmt arm: the header
    // and its one-line body stay on the if's line.
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { while c { return 1; } } 0 }\n",
      "fn f(c: bool) -> i32 {\n  if c { while c { return 1; } }\n  0\n}\n",
    );
  });

  it("keeps a for header flat inside a one-line block", () => {
    assertWellFormatted(
      "fn f(xs: Array[i32], c: bool) -> i32 { let mut t = 0; if c { for v in xs { t += v; } } t }\n",
      "fn f(xs: Array[i32], c: bool) -> i32 {\n  let mut t = 0;\n  if c { for v in xs { t += v; } }\n  t\n}\n",
    );
  });

  it("keeps a range-for header flat inside the if's one-line block, bounds included", () => {
    // The flat ForStmt arm spells the `..`/`..=` bounds inline. The if's
    // one-line block keeps the whole loop flat; the enclosing fn body — a
    // statement-level for has no one-line form — breaks around it, and the
    // break must not ripple INTO the if.
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { for i in 0..4 { t += i; } } 0 }\n",
      "fn f(c: bool) -> i32 {\n  if c { for i in 0..4 { t += i; } }\n  0\n}\n",
    );
    assertWellFormatted(
      "fn f(c: bool) -> i32 { if c { for i in 0..=4 { t += i; } } 0 }\n",
      "fn f(c: bool) -> i32 {\n  if c { for i in 0..=4 { t += i; } }\n  0\n}\n",
    );
  });
});

describe("formatter: one-line blocks that must break", () => {
  it("breaks a too-wide let block at the wide expression, never truncating", () => {
    // The whole logical line misses the width budget, so the preservation
    // law hands the block to the multi-line law: the wide binding breaks at
    // its binary operand and the tail gets its own line.
    const wide = "someVeryLongIdentifierName____________________";
    const expr = `${wide} + ${wide}2 + ${wide}3 + ${wide}4`;
    const src = `fn f(c: bool) -> i32 { if c { let y = ${expr}; y } else { 0 } }\n`;
    assert.ok(src.trimEnd().length > FORMAT_WIDTH, "the test line must miss the width");
    assertWellFormatted(
      src,
      `fn f(c: bool) -> i32 {\n  if c {\n    let y = ${wide} +\n      ${wide}2 +\n      ${wide}3 +\n      ${wide}4;\n    y\n  } else {\n    0\n  }\n}\n`,
    );
  });

  it("breaks a too-wide while body onto its own lines", () => {
    const wide = "someVeryLongIdentifierName____________________";
    const expr = `${wide} + ${wide}2 + ${wide}3 + ${wide}4`;
    const src = `fn f(c: bool) -> i32 { let mut i = 0; while c { ${expr}; i += 1; } i }\n`;
    assertWellFormatted(
      src,
      `fn f(c: bool) -> i32 {\n  let mut i = 0;\n  while c {\n    ${wide} +\n      ${wide}2 +\n      ${wide}3 +\n      ${wide}4;\n    i += 1;\n  }\n  i\n}\n`,
    );
  });

  it("a comment inside a written one-line block forces the break and is placed, not lost", () => {
    // The flat printer only runs on comment-free ranges: the comment must
    // keep (here on the statement's own line), and the block must not ride
    // the one-line form that would swallow it.
    const src = "fn f(c: bool) -> i32 { if c { let y = 1; /* why */ y } else { 0 } }\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0, "the comment must be placeable");
    assert.ok(result.text.includes("/* why */"), "the comment must survive");
    assert.ok(!result.text.includes("{ let y = 1;"), "the one-line form must not swallow the block");
    assert.equal(format(result.text), result.text, "fmt∘fmt idempotent");
  });
});
