import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, parse } from "../src/index.js";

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

  it("700 nested block statements report the depth overflow once (edge: deeply nested)", () => {
    const source = `fn main() -> i32 { ${"{".repeat(700)} return 1; ${"}".repeat(700)} }`;
    const result = check(source);
    const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("700-deep Array[Array[i32]] type nesting reports the depth overflow once (edge: deeply nested)", () => {
    // The type-expression entry is guarded like the expression entries: the
    // element type nests by direct recursion (`Array[Array[i32]]`), and the
    // overflow lands as the one depth diagnostic on an otherwise clean parse.
    const source = `fn main() -> i32 { let x: ${"Array[".repeat(700)}i32${"]".repeat(700)} = Array.new(); return 0; }`;
    const result = check(source);
    const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("700-deep nested tuple patterns report the depth overflow once (edge: deeply nested)", () => {
    // The match arm's pattern rides the guarded pattern entry: each nesting
    // level is one guarded recursion step, so the overflow reports once and
    // the recovery consumes its way out — never a crash.
    let pat = "a";
    for (let i = 0; i < 700; i++) pat = `(${pat}, _)`;
    const source = `fn main() -> i32 { match t { ${pat} => 1, _ => 0 } }`;
    const result = check(source);
    const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
    assert.equal(hits.length, 1, `exactly one depth diagnostic: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hits[0]!.code, "E0100");
  });

  it("700-deep destructuring lets report the depth overflow once, and far deeper never crashes", () => {
    // The `let (a, (b, (c, _)))` destructuring spelling recursed without the
    // depth guard: the parse walked until the JS stack ran out and died with
    // a bare RangeError — no diagnostics, just the crash. The guard turns
    // every depth into the once-per-parse report; the pin runs at 700 (just
    // past the limit) and far past the old crash depth.
    for (const depth of [700, 50000, 200000]) {
      let pat = "a";
      for (let i = 0; i < depth; i++) pat = `(${pat}, _)`;
      const source = `fn main() -> i32 { let ${pat} = t; return 0; }`;
      const result = check(source);
      const hits = result.diagnostics.filter((d) => d.message === DEPTH_MESSAGE);
      assert.equal(hits.length, 1, `exactly one depth diagnostic at depth ${depth}: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
      assert.equal(hits[0]!.code, "E0100");
    }
  });

  it("more than 100 diagnostics end with the truncation note (negative)", () => {
    // One invalid character per line; '@' lexes as the at-binding's token
    // now, so the flood comes from '#'.
    const source = Array.from({ length: 120 }, () => "#").join("\n");
    const result = check(source);
    assert.ok(result.diagnostics.length > 100, "the parse hit the diagnostic cap");
    const last = result.diagnostics[result.diagnostics.length - 1]!;
    assert.equal(last.code, "E0008");
    assert.equal(last.message, "too many diagnostics; stopped reporting after 100");
  });

  it("the truncation note fires at the exact boundary: 100 reports ride bare, the 101st earns the note", () => {
    // One unknown identifier per line, one diagnostic each, no recovery
    // noise — so the diagnostic count IS the unknown count. Exactly at the
    // cap every report lands and no note exists; one more unknown and the
    // note rides at span [0,0) with the list held at 100 + note.
    const sourceWith = (n: number): string =>
      `fn main() -> i32 {\n${Array.from({ length: n }, (_, i) => `  let u${i} = zz${i};`).join("\n")}\n  return 0;\n}\n`;
    const atCap = check(sourceWith(100));
    assert.equal(atCap.diagnostics.length, 100, JSON.stringify(atCap.diagnostics.length));
    assert.ok(!atCap.diagnostics.some((d) => d.code === "E0008"), "exactly at the cap nothing truncates");
    const onePast = check(sourceWith(101).replace("return 0;", "return zzExtra;"));
    assert.equal(onePast.diagnostics.length, 101, "the cap holds the list at 100 + the note");
    const note = onePast.diagnostics[onePast.diagnostics.length - 1]!;
    assert.equal(note.code, "E0008");
    assert.equal(note.message, "too many diagnostics; stopped reporting after 100");
    assert.deepEqual([note.start, note.end], [0, 0]);
  });

  it("the empty program parses and checks clean (edge: empty)", () => {
    const result = check("");
    assert.deepEqual(result.diagnostics, [], "an empty file is a valid module");
    assert.equal(result.module.items.length, 0);
  });

  it("the empty and comment-only programs ship a valid module through the full pipeline", async () => {
    // check() passing is the parser's view; the emitter's own edge is that
    // a module with zero items still emits: a real (trivial) wasm, an RC
    // balance that verifies, and no functions to fail.
    for (const src of ["", "// only comment\n", "   \n\t\n"]) {
      const result = compile(src);
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      assert.ok(result.wasm !== undefined && result.wasm.length > 0, "the empty module still emits bytes");
      assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
      assert.equal(result.ir!.funcs.length, 0);
    }
  });

  it("a lone closing brace at top level refuses with the item diagnostic (negative)", () => {
    const result = check("}");
    const hit = result.diagnostics.find((d) => d.message.includes("expected top-level item"));
    assert.ok(hit !== undefined, `got: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
    assert.equal(hit.code, "E0100");
    assert.deepEqual([hit.start, hit.end], [0, 1], "the span is the offending brace");
  });

  it("a '#' inside an interpolation is one pointed error whose span sits inside the string (negative)", () => {
    // 31 characters precede the '#' inside the interpolation: the shifted
    // span must address the character in the whole file, not the sub-lexer.
    const source = 'fn main() -> i32 { let s = "${#}"; return 0; }';
    const result = check(source);
    assert.ok(result.diagnostics.length === 1, `got: ${JSON.stringify(result.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`);
    const hit = result.diagnostics[0]!;
    assert.equal(hit.code, "E0100");
    assert.equal(hit.message, "a '#' inside a string interpolation starts no expression — attributes ride above items, interpolation bodies carry expressions");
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

  it("a 4,000-character identifier and a 50-element tuple destructure compile, run and stay leak-free (edge)", async () => {
    // The width boundaries AS IT IS: no rho diagnostic names an identifier's
    // length or a tuple's width, and the lowering behind them (name
    // mangling, tuple flattening) must stay linear at the widths measured
    // healthy. One program carries all three 4,000-character names — the
    // tuple's binding, a helper's parameter, a struct's field — and the
    // 50-element destructure folds every element into the pinned sum, so a
    // dropped or re-ordered element cannot hide; the run ends leak-free.
    const stem = "i".repeat(3999);
    const binding = `b${stem}`;
    const param = `p${stem}`;
    const field = `f${stem}`;
    const elems = Array.from({ length: 50 }, (_, i) => i + 1);
    const names = elems.map((_, i) => `x${i}`);
    const source = [
      `struct S { ${field}: i32 }`,
      `fn double(${param}: i32) -> i32 { return ${param} * 2; }`,
      "fn main() -> i32 {",
      `  let ${binding} = (${elems.join(", ")});`,
      `  let (${names.join(", ")}) = ${binding};`,
      `  let s = S { ${field}: 7 };`,
      `  return double(s.${field}) + ${names.join(" + ")};`,
      "}",
    ].join("\n");
    const compiled = compile(source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
    assert.ok(compiled.rcVerify?.ok, "RC balance must hold");
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    // 7 * 2 + (1 + 2 + ... + 50) = 14 + 1275.
    assert.equal((instance.exports["main"] as () => number)(), 1289);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});

/**
 * The fuzz campaign's malformed-source seeds, pinned end to end. Each seed's
 * two lines are rejected cleanly apart; combined, the parser's recovery
 * assembles a struct whose field names its own struct (`Vec2 { b: Vec2 }`,
 * `V { r: V }`) — and a bare RangeError from the boundary walk on that
 * self-referential type would crash `rho check`
 * without printing a single diagnostic. Both layers are pinned here: the
 * parser's recovery must terminate with E0100s (every recovery step consumes
 * input, so no recovery shape can recurse without progress), and the
 * checker's boundary machinery never recurses forever on the recovered
 * self-referential type — the export law itself stays silent here (the
 * recovered fn's name is the parser's placeholder, and no user-facing
 * message ever quotes it).
 */
describe("malformed-source recovery lands in diagnostics, never a crash", () => {
  it("fuzz seed 'struct Vec2 b Vec2 / pub fn(a Vec2' reports diagnostics, not a crash", () => {
    const source = "struct Vec2 b Vec2\npub fn(a Vec2";
    const parsed = parse(source);
    const parseHits = parsed.diagnostics.filter((d) => d.code === "E0100");
    assert.ok(parseHits.length >= 6, `recovery reported each broken token: ${JSON.stringify(parsed.diagnostics.map((d) => d.code))}`);
    assert.equal(parseHits[0]!.message, "expected '{', found 'b'");
    assert.deepEqual([parseHits[0]!.start, parseHits[0]!.end], [12, 13]);
    const result = check(source);
    const first = result.diagnostics[0]!;
    assert.equal(first.code, "E0100");
    assert.equal(first.message, "expected '{', found 'b'");
    assert.deepEqual([first.start, first.end], [12, 13]);
    // The export law stays silent on the recovery placeholder (no
    // user-facing message ever quotes '<error>' — the parser's own
    // diagnostics already named every broken spot), and the walk over the
    // recovered self-referential struct never runs to a crash.
    const quoted = result.diagnostics.filter((d) => d.message.includes("<error>"));
    assert.deepEqual(quoted, [], `the placeholder never speaks: ${JSON.stringify(quoted.map((d) => d.message))}`);
  });

  it("fuzz seed 'struct V{r V / pub fn,b V' reports diagnostics, not a crash", () => {
    const source = "struct V{r V\npub fn,b V";
    const parsed = parse(source);
    const parseHits = parsed.diagnostics.filter((d) => d.code === "E0100");
    assert.ok(parseHits.length >= 6, `recovery reported each broken token: ${JSON.stringify(parsed.diagnostics.map((d) => d.code))}`);
    assert.equal(parseHits[0]!.message, "expected ':' after field name, found 'V'");
    assert.deepEqual([parseHits[0]!.start, parseHits[0]!.end], [11, 12]);
    const result = check(source);
    const first = result.diagnostics[0]!;
    assert.equal(first.code, "E0100");
    assert.equal(first.message, "expected ':' after field name, found 'V'");
    assert.deepEqual([first.start, first.end], [11, 12]);
    // The same placeholder law: the export boundary never speaks through the
    // recovery name, and the check terminates cleanly.
    const quoted = result.diagnostics.filter((d) => d.message.includes("<error>"));
    assert.deepEqual(quoted, [], `the placeholder never speaks: ${JSON.stringify(quoted.map((d) => d.message))}`);
  });

  it("each seed line alone is still rejected cleanly (the minimal recovery shapes)", () => {
    for (const source of ["struct Vec2 b Vec2", "pub fn(a Vec2", "struct V{r V", "pub fn,b V"]) {
      const parsed = parse(source);
      assert.ok(parsed.diagnostics.length >= 3, `'${source}' reports its broken tokens`);
      assert.ok(
        parsed.diagnostics.every((d) => d.code === "E0100"),
        `a lone malformed line stays in the parse-error family: ${JSON.stringify(parsed.diagnostics.map((d) => d.code))}`,
      );
    }
  });

  it("near miss: a valid field before the malformed tail recovers without a boundary hit", () => {
    // `V` recovers to `struct V { ok: i32 }` — not self-referential — so the
    // recovered `pub fn(z V)` stays inside the boundary set and only the
    // parse's own E0100s report.
    const source = "struct V { ok: i32\n    r V\n}\npub fn(z V) -> i32 { 0 }";
    const result = check(source);
    assert.equal(result.diagnostics.length, 5, JSON.stringify(result.diagnostics.map((d) => d.message)));
    assert.ok(result.diagnostics.every((d) => d.code === "E0100"), JSON.stringify(result.diagnostics.map((d) => d.code)));
    const first = result.diagnostics[0]!;
    assert.equal(first.message, "expected ',' or '}', found 'r'");
    assert.deepEqual([first.start, first.end], [23, 24]);
  });

  it("a deeper recovery shape (the seed tail repeated 20 times) still lands in diagnostics", () => {
    const source = "struct Vec2 b Vec2\n" + Array.from({ length: 20 }, () => "pub fn(a Vec2").join("\n");
    const result = check(source);
    assert.ok(result.diagnostics.length >= 100, "the repeat saturates the diagnostic list");
    const last = result.diagnostics[result.diagnostics.length - 1]!;
    assert.equal(last.code, "E0008");
    assert.equal(last.message, "too many diagnostics; stopped reporting after 100");
    const parsed = parse(source);
    assert.ok(parsed.diagnostics.length > 0, "parse alone terminates with its diagnostics");
    assert.ok(parsed.diagnostics.every((d) => d.code === "E0100"), "parse alone stays in the parse-error family");
  });
});

/** Instantiate a compiled module, asserting compilation and RC balance first. */
async function instantiate(result: ReturnType<typeof compile>): Promise<WebAssembly.Instance> {
  assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "));
  assert.ok(result.rcVerify?.ok, "RC balance must hold");
  return instantiateRho(result.wasm!.slice(), () => {});
}
