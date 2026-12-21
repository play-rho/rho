import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, formatResult, instantiateRho, parse } from "../src/index.js";
import type { FormatResult } from "../src/format.js";

/**
 * Formatter shapes the fuzz grammar cannot generate. tools/fuzz.mjs sprinkles
 * ASCII `//` comments on their own inner lines and builds its soup at small
 * nesting depths, so these two families ride nothing but the hand tests:
 *
 * - deep-but-legal nesting through the PRINTER. The parser's 700-deep
 *   refusals are pinned in nesting-limits.test.ts; the band BELOW the limit
 *   through formatResult was not pinned anywhere — the printer recurses over
 *   the same AST the parser accepts, and its output must re-parse cleanly
 *   and survive a second pass unchanged.
 * - comment text outside the ASCII band: astral scalars, combining marks and
 *   CRLF endings move the scanner's offset math onto surrogate-pair ground,
 *   and the never-lose-a-comment law must hold byte-exact there too — both
 *   where the comment places and where it refuses.
 */

/** The invariants every successful format must hold: clean, complete, stable. */
function assertCleanStable(result: FormatResult): string {
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.unplacedComments, 0);
  const second = formatResult(result.text);
  assert.equal(second.changed, false, "the formatted output must already be formatted");
  assert.equal(second.text, result.text, "fmt∘fmt must be idempotent");
  assert.deepEqual(
    parse(result.text).diagnostics,
    [],
    "the formatted output must re-parse cleanly",
  );
  return result.text;
}

/** Compile the program and run its `f`, so the shape pins its semantics too. */
async function runF(source: string): Promise<number> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  const inst = await instantiateRho(compiled.wasm.slice());
  return (inst.exports.f as () => number)();
}

describe("formatter: deep-but-legal nesting", () => {
  it("formats 300 nested parenthesized folds under the parser's 700 limit, stably", async () => {
    let expr = "1";
    for (let i = 0; i < 300; i++) expr = `(${expr} + 1)`;
    const source = `pub fn f() -> i32 {\n  return ${expr};\n}\nfn main() -> i32 { f() }\n`;
    const result = formatResult(source);
    const text = assertCleanStable(result);
    // The 300 folds are redundant (a left-assoc `+` chain re-parses to the
    // same tree), so the canonical form flattens them into the wrapped chain
    // — and the computation survives the rewrite byte-for-byte in value.
    const returnBody = text.slice(text.indexOf("return"), text.indexOf(";", text.indexOf("return")));
    assert.ok(!returnBody.includes("("), "the redundant folds flatten in the canonical form");
    assert.equal(await runF(source), await runF(text), "the fold's value survives the rewrite");
    // The load-bearing twin keeps its parentheses: `(1 + 2) * 3` re-parses
    // differently without them, so the printer must not flatten it.
    const bearing = formatResult("fn f() -> i32 {\n  return (1 + 2) * 3;\n}\n");
    assertCleanStable(bearing);
    assert.ok(bearing.text.includes("(1 + 2) * 3"), "a load-bearing group stays");
  });

  it("wraps a 200-term binary chain and stays idempotent at the wrapped shape", () => {
    const chain = Array.from({ length: 200 }, (_, i) => `${i + 1}`).join(" + ");
    const result = formatResult(`pub fn f() -> i32 {\n  return ${chain};\n}\nfn main() -> i32 { f() }\n`);
    const text = assertCleanStable(result);
    assert.ok(result.changed, "a 200-term one-line chain is not in formatted form");
    assert.ok(
      text.split("\n").length > 100,
      "the chain wraps instead of printing one overlong line",
    );
  });

  it("formats 60 nested if-else arms stably", () => {
    let body = "0";
    for (let i = 0; i < 60; i++) body = `if x > ${i} { ${i} } else { ${body} }`;
    const result = formatResult(`fn f(x: i32) -> i32 {\n  return ${body};\n}\nfn main() -> i32 { f(1) }\n`);
    const text = assertCleanStable(result);
    assert.ok(result.changed, "the one-line 60-arm chain is not in formatted form");
    assert.ok(text.split("\n").length > 200, "the arms break onto their own lines");
  });
});

describe("formatter: comment text outside the ASCII band", () => {
  it("keeps placed comments byte-exact: astral scalars, combining marks, CJK, trailing", () => {
    const source =
      "fn main() -> i32 {\n  // 𝕏𝔸ström — 日本語 コメント e\u0301\n  let x = 1; // trailing 𝕏\n  x\n}\n";
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, source, "the already-formatted file must come back byte-exact");
  });

  it("refuses an unplaceable astral interior comment: reported, source untouched", () => {
    const source = "fn main() -> i32 {\n  let x = 1 + /* 𝕏 interior */ 2;\n  x\n}\n";
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 1, "the unplaceable comment must be reported");
    assert.equal(result.changed, false);
    assert.equal(result.text, source, "the source must come back byte-exact, astral text included");
  });

  it("carries an astral comment through a CRLF rewrite to LF, and stays idempotent", () => {
    const crlf = "fn main() -> i32 {\r\n  // 𝕏 crlf note\r\n  1\r\n}\r\n";
    const result = formatResult(crlf);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.ok(!result.text.includes("\r"), "the rewrite lands on LF");
    assert.ok(result.text.includes("// 𝕏 crlf note"), "the astral comment survives the rewrite");
    const second = formatResult(result.text);
    assert.equal(second.changed, false, "the LF output is already formatted");
    assert.equal(second.text, result.text);
  });
});
