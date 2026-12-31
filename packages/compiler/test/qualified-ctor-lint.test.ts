import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, format } from "../src/index.js";

/**
 * The qualified-builtin-constructor style lint (W0008): the checker's warning
 * voice for spec/style.md's constructor law. The bare `Some`/`None`/`Ok`/`Err`
 * spellings are the canonical form; the qualified `Option.Some`/`Result.Ok`
 * (and their kin) are the fallbacks for explicit type arguments,
 * disambiguation under a shadowing name, and constructor-value positions.
 * Each case pins the exact message, the span (the qualified path's text
 * only), and the fix — the mechanical edit deletes the `Base.` head, and
 * applying every fix yields formatter-clean, compiling source with no
 * warning left.
 */

function ctorWarnings(source: string) {
  const result = check(source);
  return {
    result,
    hits: result.diagnostics.filter((d) => d.code === "W0008"),
  };
}

function expectOneWarning(source: string, base: string, variant: string): void {
  const { result, hits } = ctorWarnings(source);
  assert.equal(
    hits.length,
    1,
    `expected exactly one W0008 in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  const hit = hits[0]!;
  assert.equal(
    hit.message,
    `'${base}.${variant}' resolves to the same constructor as the bare form — write '${variant}' ` +
      `(bare constructor spellings resolve by the expected type per spec/style.md's constructor law; ` +
      `the qualified spelling is for explicit type arguments or disambiguation)`,
  );
  // The span names the qualified path's text, never the arguments.
  assert.equal(
    source.slice(hit.start, hit.end),
    `${base}.${variant}`,
    `the warning spans the written path, found ${JSON.stringify(source.slice(hit.start, hit.end))}`,
  );
  // The fix travels as data beside the mechanical edit.
  assert.deepEqual(hit.data, { fix: "bare-ctor", base, variant });
}

function expectSilent(source: string): void {
  const { hits } = ctorWarnings(source);
  assert.equal(
    hits.length,
    0,
    `expected silence, got: ${JSON.stringify(hits.map((d) => d.message))}`,
  );
}

/** Apply every warning's mechanical edit right-to-left and re-check. */
function applyFixes(source: string): string {
  const { hits } = ctorWarnings(source);
  let out = source;
  const edits = hits
    .flatMap((d) => d.fix!.edits)
    .sort((a, b) => b.start - a.start);
  for (const edit of edits) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

describe("qualified-builtin-constructor lint W0008: the warning fires", () => {
  it("a qualified Option.Some call warns", () => {
    expectOneWarning(
      "fn f(n: i32) -> Option[i32] { Option.Some(n) }\nfn main() -> i32 { 0 }",
      "Option",
      "Some",
    );
  });

  it("a qualified Option.None value warns", () => {
    expectOneWarning(
      "fn main() -> i32 { let x: Option[i32] = Option.None; match x { Some(v) => v, None => 0 } }",
      "Option",
      "None",
    );
  });

  it("a qualified Result.Ok call warns", () => {
    expectOneWarning(
      "fn f(n: i32) -> Result[i32, string] { Result.Ok(n) }\nfn main() -> i32 { 0 }",
      "Result",
      "Ok",
    );
  });

  it("a qualified Result.Err call warns", () => {
    expectOneWarning(
      'fn f() -> Result[i32, string] { Result.Err("bad") }\nfn main() -> i32 { 0 }',
      "Result",
      "Err",
    );
  });

  it("qualified patterns warn beside the call sites", () => {
    const source = [
      "fn main() -> i32 {",
      "  let r: Result[i32, i32] = Ok(2);",
      "  match r {",
      "    Result.Ok(v) => v,",
      "    Result.Err(_) => 0,",
      "  }",
      "}",
    ].join("\n");
    const { hits } = ctorWarnings(source);
    assert.equal(hits.length, 2, JSON.stringify(hits.map((d) => d.message)));
    assert.equal(source.slice(hits[0]!.start, hits[0]!.end), "Result.Ok");
    assert.equal(source.slice(hits[1]!.start, hits[1]!.end), "Result.Err");
  });

  it("a qualified constructor under further dots (the split chain) stays silent", () => {
    // `Option.None.unwrapOr(3)` — the qualification is load-bearing here:
    // the bare spelling parses as a two-segment path call, never the
    // constructor, so no mechanical rewrite compiles.
    expectSilent("fn main() -> i32 { Option.None.unwrapOr(3) }");
  });

  it("a generic body warns once, though every instance re-checks it", () => {
    // The body checks once per monomorphized instance (i32 and string
    // below); the keyed law keeps the one written site at one warning.
    const source =
      'fn dup[T](v: T) -> Option[T] { let o: Option[T] = Option.None; o }\nfn main() -> i32 { dup(1); dup("x"); 0 }';
    expectOneWarning(source, "Option", "None");
  });
});

describe("qualified-builtin-constructor lint W0008: the exceptions stay silent", () => {
  it("explicit type arguments keep the qualified spelling quiet", () => {
    expectSilent(
      "fn main() -> i32 { let x: Option[i32] = Option.Some[i32](3); match x { Some(v) => v, None => 0 } }",
    );
  });

  it("a user function named like the variant keeps the qualified call quiet", () => {
    expectSilent(
      "fn Some(n: i32) -> i32 { n }\nfn main() -> i32 { let x: Option[i32] = Option.Some(3); match x { Some(v) => v, None => 0 } }",
    );
  });

  it("a user enum variant named like the built-in keeps the qualified spelling quiet", () => {
    expectSilent(
      "enum Maybe { Some(i32), None }\nfn main() -> i32 { let m = Maybe.Some(3); match m { Maybe.Some(v) => v, Maybe.None => 0 } }",
    );
  });

  it("a user-generic enum's qualified patterns are not the builtin's business", () => {
    expectSilent(
      "enum Tree[T] { Leaf(T), Node(Tree[T], Tree[T]) }\nfn sum(t: Tree[i32]) -> i32 { match t { Tree.Leaf(v) => v, Tree.Node(a, b) => sum(a) + sum(b) } }\nfn main() -> i32 { sum(Tree.Leaf(1)) }",
    );
  });

  it("a constructor used as a first-class value is a load-bearing qualification", () => {
    // `Result.Ok` in value position names the constructor; the bare `Ok`
    // has no value spelling, so the qualification carries the site.
    const source =
      "fn apply(f: (i32) -> Result[i32, i32], n: i32) -> Result[i32, i32] { f(n) }\nfn main() -> i32 { apply(Result.Ok, 1); 0 }";
    expectSilent(source);
    assert.equal(check(source).ok, true);
  });

  it("a qualified builtin beside a user variant of the same name keeps its head", () => {
    // The disambiguation shape: `Maybe` owns a `Some` variant visible in
    // this module, so the bare `Some(4)` spelling would build the USER's
    // constructor — `Option.Some(4)` is the only spelling that selects the
    // built-in, and the lint must not offer a rewrite that changes what the
    // site constructs.
    const source = [
      "enum Maybe { Some(i32), None }",
      "fn main() -> i32 {",
      "  let m = Maybe.Some(3);",
      "  let o: Option[i32] = Option.Some(4);",
      "  match m {",
      "    Maybe.Some(v) => v,",
      "    Maybe.None => 0,",
      "  }",
      "}",
    ].join("\n");
    expectSilent(source);
    assert.equal(check(source).ok, true);
  });

  it("an inferred let's qualification warns — bare resolution needs no expected type", () => {
    // The no-expected-type positions are NOT exceptions in this checker:
    // the bare call infers its payload from the argument (the same checking
    // function both spellings share), so `Some(3)` in an inferred let
    // builds exactly the `Option[i32]` the qualified spelling builds. The
    // proof holds without an expectation, the warning fires, and its fix
    // compiles — the qualification is genuinely redundant there.
    const source =
      "fn main() -> i32 { let x = Option.Some(3); match x { Some(v) => v, None => 0 } }";
    expectOneWarning(source, "Option", "Some");
    const patched = applyFixes(source);
    assert.equal(check(patched).ok, true, JSON.stringify(check(patched).diagnostics));
  });

  it("a generic call argument's qualification warns and its fix compiles", () => {
    // A generic parameter carries no concrete expectation, but the bare
    // constructor still infers `Result[i32, string]` from the payload —
    // the same type the qualified spelling produces — so the warning fires
    // and the rewrite compiles identically.
    const source =
      'fn g[T](v: T) -> T { v }\nfn main() -> i32 { let r = g(Result.Err("x")); match r { Ok(v) => v, Err(e) => e.len() } }';
    expectOneWarning(source, "Result", "Err");
    const patched = applyFixes(source);
    assert.equal(check(patched).ok, true, JSON.stringify(check(patched).diagnostics));
  });

  it("the bare spellings never warn", () => {
    const source = [
      "fn find(n: i32) -> Option[i32] {",
      "  if n > 0 { Some(n) } else { None }",
      "}",
      "fn parse() -> Result[i32, string] { Ok(7) }",
      "fn main() -> i32 {",
      "  match find(2) {",
      "    Some(v) => v,",
      "    None => 0,",
      "  }",
      "}",
    ].join("\n");
    expectSilent(source);
    assert.equal(check(source).ok, true);
  });
});

describe("qualified-builtin-constructor lint W0008: the quick fix", () => {
  it("applying every fix yields formatter-clean, compiling source with no warning left", () => {
    const source = [
      "fn find(n: i32) -> Option[i32] {",
      "  if n > 0 { Option.Some(n) } else { Option.None }",
      "}",
      "",
      "fn main() -> i32 {",
      "  let r: Result[i32, string] = Result.Ok(2);",
      "  match find(2) {",
      "    Option.Some(v) => v,",
      "    Option.None => 0,",
      "  }",
      "}",
    ].join("\n");
    const { hits } = ctorWarnings(source);
    assert.equal(hits.length, 5, JSON.stringify(hits.map((d) => d.message)));
    const patched = applyFixes(source);
    assert.equal(
      format(patched + "\n"),
      patched + "\n",
      "the rewritten source is formatter-clean",
    );
    const after = check(patched);
    assert.equal(after.ok, true, JSON.stringify(after.diagnostics));
    assert.equal(
      after.diagnostics.filter((d) => d.code === "W0008").length,
      0,
      "no warning survives the rewrite",
    );
  });

  it("a Result.Err pattern's fix leaves the payload binding untouched", () => {
    const source = [
      "fn main() -> i32 {",
      '  let r: Result[i32, string] = Err("x");',
      "  match r {",
      "    Result.Ok(v) => v,",
      "    Result.Err(e) => e.len(),",
      "  }",
      "}",
    ].join("\n");
    const patched = applyFixes(source);
    assert.match(patched, /Err\(e\) => e\.len\(\)/, "the payload binding survives");
    assert.ok(!patched.includes("Result."), "no qualified head survives");
    assert.equal(check(patched).ok, true);
  });
});

describe("qualified-builtin-constructor lint W0008: the formatter never rewrites identifiers", () => {
  it("format prints qualified and bare constructor paths exactly as written", () => {
    // The formatter is an AST printer over the written segments — no
    // canonicalizing pass may turn `Option.Some[T](x)` into `Some(x)` or
    // back. Both spellings round-trip verbatim: the qualified one at a
    // load-bearing site (explicit type arguments), the bare one where the
    // quick fix leaves it.
    const qualified = [
      "fn f(n: i32) -> Option[i32] {",
      "  Option.Some[i32](n)",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    assert.equal(format(qualified + "\n"), qualified + "\n");
    const bare = [
      "fn f(n: i32) -> Option[i32] {",
      "  Some(n)",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    assert.equal(format(bare + "\n"), bare + "\n");
  });
});
