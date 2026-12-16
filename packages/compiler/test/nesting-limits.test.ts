import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * Edge/negative paths of the parser's limits that no suite walked: the
 * nesting-depth overflow (both the recursive paren form and the iterative
 * binary-fold form), the diagnostic-limit truncation note, the empty program,
 * a stray closing brace at top level, a lexer error inside a string
 * interpolation (its span must land inside the literal), and the collection
 * scan's paren-depth guard (a set literal whose first element carries nested
 * parentheses). The depth diagnostic fires exactly once per parse — the
 * overflow point is recovered from, not cascaded.
 */

const DEPTH_MESSAGE = "expression is nested too deeply (over 600 nesting levels); split it into smaller parts";

describe("parser limits and edges", () => {
  it("700 nested parentheses report the depth overflow once (edge: deeply nested)", () => {
    const source = `fn main() -> i32 { return ${"(".repeat(700)}1${")".repeat(700)}; }`;
    const result = check(source);
    const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("700 chained binary folds report the depth overflow once (edge: deeply nested)", () => {
    const source = `fn main() -> i32 { return ${"1 + ".repeat(700)}1; }`;
    const result = check(source);
    const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("more than 100 diagnostics end with the truncation note (negative)", () => {
    const source = Array.from({ length: 120 }, () => "@").join("\n");
    const result = check(source);
    assert.ok(result.diagnostics.length > 100, "the parse hit the diagnostic cap");
    const last = result.diagnostics[result.diagnostics.length - 1]!;
    assert.equal(last.code, "E0008");
    assert.equal(last.message, "too many diagnostics; stopped reporting after 100");
  });

  it("the empty program parses and checks clean (edge: empty)", () => {
    const result = check("");
    assert.deepEqual(result.diagnostics, [], "an empty file is a valid module");
    assert.equal(result.module.items.length, 0);
  });

  it("a lone closing brace at top level refuses with the item diagnostic (negative)", () => {
    const result = check("}");
    const hit = result.diagnostics.find((d) => d.message.includes("expected top-level item"));
    assert.ok(hit !== undefined, `got: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hit.code, "E0100");
    assert.deepEqual([hit.start, hit.end], [0, 1], "the span is the offending brace");
  });

  it("a lexer error inside an interpolation carries a span inside the string (negative)", () => {
    // 31 characters precede the '#' inside the interpolation: the shifted
    // span must address the character in the whole file, not the sub-lexer.
    const source = 'fn main() -> i32 { let s = "${#}"; return 0; }';
    const result = check(source);
    const hit = result.diagnostics.find((d) => d.code === "E0009");
    assert.ok(hit !== undefined, `got: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    assert.equal(hit.message, "unexpected character '#'");
    const hashAt = source.indexOf("#");
    assert.deepEqual([hit.start, hit.end], [hashAt, hashAt + 1], "the span points into the string literal");
  });

  it("a set literal whose elements carry nested braces compiles and runs (edge)", async () => {
    // The literal scan tracks bracket depth: a `}` that only closes a nested
    // struct literal must not end the scan of the outer set.
    const result = compile(
      "struct P { x: i32 }\nfn main() -> i32 { let s = {P {x: 1}, P {x: 2}}; return s.len() as i32; }",
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiate(result);
    assert.equal((instance.exports["main"] as () => number)(), 2);
  });

  it("a map literal in expression position compiles and runs (edge)", async () => {
    const result = compile(
      "fn main() -> i32 { let m = {1: 2, 3: 4}; let v = match m.get(3) { Some(x) => x, None => 0 }; return v; }",
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const instance = await instantiate(result);
    assert.equal((instance.exports["main"] as () => number)(), 4);
  });
});

/** Instantiate a compiled module, asserting compilation and RC balance first. */
async function instantiate(result: ReturnType<typeof compile>): Promise<WebAssembly.Instance> {
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must hold");
  return instantiateRho(result.wasm!.slice(), () => {});
}
