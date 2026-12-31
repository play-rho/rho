import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { format, formatResult } from "../src/index.js";
import type { FormatResult } from "../src/format.js";

/**
 * Printer corners no other format test reaches: the field-assignment target
 * spelling, string literals with nested braces inside an interpolation, the
 * interpolation's verbatim-interior law, and the never-lose-a-comment
 * fallback when a comment cannot be placed.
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
  it("the empty source formats to itself, and every blank-only spelling collapses to it idempotently", () => {
    // The one input every module can arrive as: no items at all. The
    // printer answers the empty string with no diagnostics and nothing
    // unplaced, and fmt-of-fmt is the identity — including for the
    // blank-only spellings a editor can leave behind, which all fold to
    // the same empty module rather than growing a line.
    assertWellFormatted("", "");
    assertWellFormatted("\n", "");
    assertWellFormatted("\n\n", "");
    assertWellFormatted("   \n\n  ", "");
  });

  it("keeps the explicit empty-payload variant spelling it was given", () => {
    // `Some()` (empty paren list) and `Some` (bare) are different AST nodes —
    // the paren spelling parses as a VariantPat with no fields, the bare name
    // as an IdentPat the checker resolves to the variant — and the qualified
    // bare-vs-parens pair is carried by the pattern's hasParens flag. The
    // formatter prints the shape that was written: dropping the parens
    // changed the AST on re-parse, which the semantics oracle rightly
    // flagged (fuzz mutation seed 1945).
    assertWellFormatted(
      "enum Opt {\n  Some(),\n  None\n}\nfn f(o: Opt) -> i32 {\n  match o {\n    Some() => 1,\n    Opt.None => 0\n  }\n}\n",
      "enum Opt {\n  Some(),\n  None,\n}\n\nfn f(o: Opt) -> i32 {\n  match o {\n    Some() => 1,\n    Opt.None => 0,\n  }\n}\n",
    );
    assertWellFormatted(
      "enum Opt {\n  Some,\n  None\n}\nfn f(o: Opt) -> i32 {\n  match o {\n    Opt.Some => 1,\n    Opt.None => 0\n  }\n}\n",
      "enum Opt {\n  Some,\n  None,\n}\n\nfn f(o: Opt) -> i32 {\n  match o {\n    Opt.Some => 1,\n    Opt.None => 0,\n  }\n}\n",
    );
    // The qualified empty-paren spelling keeps its parens; the bare one
    // gains none.
    assertWellFormatted(
      "enum Opt {\n  Some(),\n  None\n}\nfn f(o: Opt) -> i32 {\n  match o {\n    Opt.Some() => 1,\n    Opt.None => 0\n  }\n}\n",
      "enum Opt {\n  Some(),\n  None,\n}\n\nfn f(o: Opt) -> i32 {\n  match o {\n    Opt.Some() => 1,\n    Opt.None => 0,\n  }\n}\n",
    );
  });

  it("formats a field-assignment target as `object.field = value`", () => {
    assertWellFormatted(
      "struct P { x: i32 }\nfn main() -> i32 {\n  let mut p = P { x: 1 };\n  p.x=2;\n  p.x\n}\n",
      "struct P {\n  x: i32,\n}\n\nfn main() -> i32 {\n  let mut p = P { x: 1 };\n  p.x = 2;\n  p.x\n}\n",
    );
  });

  it("keeps `mut` on a destructuring let: the mutability rides the binding", () => {
    // Dropping the keyword here changed the AST on re-parse — the elements
    // became immutable and the following writes stopped compiling — the same
    // shape of failure the semantics oracle flags for any printer loss.
    assertWellFormatted(
      "fn main() -> i32 {\n  let mut (a, b) = (1, 2);\n  a+=10;\n  let mut (c, (d, _)) = (1, (2, 3));\n  d*=5;\n  a+b+c+d\n}\n",
      "fn main() -> i32 {\n  let mut (a, b) = (1, 2);\n  a += 10;\n  let mut (c, (d, _)) = (1, (2, 3));\n  d *= 5;\n  a + b + c + d\n}\n",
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

  it("prints an interpolation's interior verbatim while the file around it canonicalizes", () => {
    // The interpolation is one token to the printer: its interior is never
    // re-spelled, messy or not. The token is printed in place rather than
    // taking the untouched fallback, so the statements around it still
    // canonicalize — and the second pass reproduces the same text, so the
    // verbatim interior is fmt∘fmt stable.
    assertWellFormatted(
      'fn main() -> i32 {\n  let s = "${x  }";\n  let x=5;\n  print(s+x);\n  0\n}\n',
      'fn main() -> i32 {\n  let s = "${x  }";\n  let x = 5;\n  print(s + x);\n  0\n}\n',
    );
    assertWellFormatted(
      'fn main() -> i32 {\n  let x=5;\n  println("${x+1  }");\n  0\n}\n',
      'fn main() -> i32 {\n  let x = 5;\n  println("${x+1  }");\n  0\n}\n',
    );
    // A body holding a string literal rides the same law: the interior
    // stays as written and the rest of the file still formats.
    assertWellFormatted(
      'fn main() -> i32 {\n  let s = "${"ab".len( )+1}";\n  let x=5;\n  print(s+x);\n  0\n}\n',
      'fn main() -> i32 {\n  let s = "${"ab".len( )+1}";\n  let x = 5;\n  print(s + x);\n  0\n}\n',
    );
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

  it("canonicalizes messy index chains, index writes and compound writes", () => {
    assertWellFormatted(
      "fn main() -> i32 {\n  let mut a: Array[Array[i32]] = Array.new();\n  let v = a [ 0 ] [ 1 ] ;\n  a [0]  =  5;\n  a[0]  +=  2 ;\n  v\n}\n",
      "fn main() -> i32 {\n  let mut a: Array[Array[i32]] = Array.new();\n  let v = a[0][1];\n  a[0] = 5;\n  a[0] += 2;\n  v\n}\n",
    );
  });

  it("canonicalizes labels, labeled jumps and the for-index forms", () => {
    assertWellFormatted(
      "fn main() -> i32 {\n  outer : while true {\n    inner:for i,v in Array.new() {\n      if i==1 { continue  outer ; }\n      break   inner;\n    }\n    for  i , (k , v)  in  Map.new() { let _ = k; }\n    break outer;\n  }\n  again : for c in \"ab\" { let _ = c; }\n  0\n}\n",
      // The single-line `if` was written on one line and fits, so the
      // single-line preservation law keeps it on one line.
      "fn main() -> i32 {\n  outer: while true {\n    inner: for i, v in Array.new() {\n      if i == 1 { continue outer; }\n      break inner;\n    }\n    for i, (k, v) in Map.new() {\n      let _ = k;\n    }\n    break outer;\n  }\n  again: for c in \"ab\" {\n    let _ = c;\n  }\n  0\n}\n",
    );
  });

  it("never loses a comment riding inside the index brackets: untouched with unplacedComments", () => {
    // Both unplaceable positions the indexing grammar adds: between the
    // receiver and the bracket, and inside the brackets before the index.
    for (const src of [
      "fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let v = a /* elem */ [0];\n  v\n}\n",
      "fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let v = a[ /* why */ 0];\n  v\n}\n",
    ]) {
      const result: FormatResult = formatResult(src);
      assert.deepEqual(result.diagnostics, []);
      assert.equal(result.unplacedComments, 1, src);
      assert.equal(result.changed, false, src);
      assert.equal(result.text, src, src);
      assert.equal(format(result.text), result.text, "idempotent");
    }
  });

  it("keeps the parentheses around a negative literal before a postfix suffix", () => {
    // The parser folds `-` into a bare int literal only when no postfix
    // suffix follows (the prefix site's own fold law), so `(-26).abs()`
    // and `-26.abs()` are different programs. Printing the folded
    // negative literal bare before a `.field`/`[index]`/`as` suffix
    // changed that program on re-parse (fuzz gen seeds 1613, 2215, 2416:
    // the stripped spelling refused to compile — the V128 chain answering
    // "cannot negate value of type 'V128'" — or answered a different
    // value).
    assertWellFormatted(
      "fn main() -> i32 {\n  let x = (-26).i32x4Splat();\n  let y = (-26)[0];\n  let z = (-26) as i64;\n  0\n}\n",
      "fn main() -> i32 {\n  let x = (-26).i32x4Splat();\n  let y = (-26)[0];\n  let z = (-26) as i64;\n  0\n}\n",
    );
  });

  it("keeps the parentheses around a cast before a field or index suffix", () => {
    // The cast's target type rides the dotted-path grammar with one
    // recovery valve (a chain followed directly by `(` backs off), so a
    // cast under a method CALL re-parses identically bare, but under a
    // FIELD suffix the chain is consumed into the target and under an
    // index suffix the bracket list is consumed as type arguments —
    // `("z" as Seed).n` printed bare re-reads as a cast to the type
    // `Seed.n`, a different program (fuzz gen seed 500336: the formatted
    // source refused to compile with "unknown type 'Seed.n'", the
    // AST-equality oracle red beside it).
    assertWellFormatted(
      "fn main() -> i32 {\n  let a = (\"z\" as Seed).n;\n  let b = (\"z\" as? Seed).n;\n  let c = (\"z\" as Seed)[0];\n  0\n}\n",
      "fn main() -> i32 {\n  let a = (\"z\" as Seed).n;\n  let b = (\"z\" as? Seed).n;\n  let c = (\"z\" as Seed)[0];\n  0\n}\n",
    );
    // The call suffix rides the valve: the printed chain `Seed.len(` backs
    // off to the bare head, so the bare spelling is the same program and
    // keeps the no-parens layout (the char-as-string law's own pin).
    assertWellFormatted(
      "fn main() -> i32 {\n  let n = (\"z\" as Seed).len();\n  0\n}\n",
      "fn main() -> i32 {\n  let n = \"z\" as Seed.len();\n  0\n}\n",
    );
  });

  it("composes a binary operator onto a multiline block operand's closing line, stably", () => {
    // An if header whose condition compares a one-line-written if against a
    // call overflows the width, and the nested if's own flat form overflows
    // at the condition's column too — so the breaking path renders the
    // operand multiline. Breaking at the operator against that shape is not
    // a decision the next format reproduces: the flat re-measure sees the
    // operand's early newline, fits, and collapses the break, and
    // fmt∘fmt diverges (fuzz fmtgen seed 1663242). The composed layout —
    // the operator riding the operand's closing brace line — is what both
    // paths produce, so the printer composes it and holds it.
    const source =
      'fn main() -> i32 {\n  if ((if "${255:x} ${255:X} ${255:o} ${255:b}" { "${7:08}" } else { "${255:x} ${255:X} ${255:o} ${255:b}" }) < s1.len()) {\n  }\n}\n';
    assertWellFormatted(
      source,
      'fn main() -> i32 {\n  if if "${255:x} ${255:X} ${255:o} ${255:b}" {\n    "${7:08}"\n  } else {\n    "${255:x} ${255:X} ${255:o} ${255:b}"\n  } < s1.len() {}\n}\n',
    );
    // The composed line's own boundary: at exactly the print width it
    // composes, one past it the operator break stands — and holds, because
    // the flat re-measure of the broken form re-derives the same break (the
    // collapsed line it would print is itself over the width, so the flat
    // path refuses it too).
    assertWellFormatted(
      'fn main() -> i32 {\n  if if "aa" {\n    "bb"\n  } else {\n    "cc"\n  } < vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv {\n    let _ = 1;\n  }\n  return 0;\n}\n',
      'fn main() -> i32 {\n  if if "aa" {\n    "bb"\n  } else {\n    "cc"\n  } < vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv {\n    let _ = 1;\n  }\n  return 0;\n}\n',
    );
    assertWellFormatted(
      'fn main() -> i32 {\n  if if "aa" {\n    "bb"\n  } else {\n    "cc"\n  } < vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv {\n    let _ = 1;\n  }\n  return 0;\n}\n',
      'fn main() -> i32 {\n  if if "aa" {\n    "bb"\n  } else {\n    "cc"\n  } <\n    vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv {\n    let _ = 1;\n  }\n  return 0;\n}\n',
    );
  });
});

describe("formatter: let-else and defer shapes", () => {
  it("formats the single-line let-else form intact at statement level", () => {
    assertWellFormatted(
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v)=o else{return 1;};\n  v\n}\n",
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v) = o else { return 1; };\n  v\n}\n",
    );
    assertWellFormatted(
      "fn f(o: Option[i32]) -> i32 {\n  let mut Some(v)=o else{return 1;};\n  v+=1;\n  v\n}\n",
      "fn f(o: Option[i32]) -> i32 {\n  let mut Some(v) = o else { return 1; };\n  v += 1;\n  v\n}\n",
    );
  });

  it("keeps a let-else flat inside a one-line if block, and breaks when the else block cannot fold", () => {
    assertWellFormatted(
      "fn f(o: Option[i32], c: bool) -> i32 {\n  if c{let Some(v)=o else{return 1;};v}else{0}\n}\n",
      "fn f(o: Option[i32], c: bool) -> i32 {\n  if c { let Some(v) = o else { return 1; }; v } else { 0 }\n}\n",
    );
    assertWellFormatted(
      "fn f(o: Option[i32], c: bool) -> i32 {\n  if c{let Some(v)=o else{match o{Some(x)=>{return x;}None=>{return 0;}}};v}else{0}\n}\n",
      "fn f(o: Option[i32], c: bool) -> i32 {\n  if c {\n    let Some(v) = o else {\n      match o {\n        Some(x) => {\n          return x;\n        },\n        None => {\n          return 0;\n        },\n      }\n    };\n    v\n  } else {\n    0\n  }\n}\n",
    );
  });

  it("keeps a multi-line let-else broken and places a comment inside its else block", () => {
    assertWellFormatted(
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v)=o else{\n    return 1;\n  };\n  v\n}\n",
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v) = o else {\n    return 1;\n  };\n  v\n}\n",
    );
    assertWellFormatted(
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v)=o else{/* why */ return 1;};\n  v\n}\n",
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v) = o else {\n    /* why */\n    return 1;\n  };\n  v\n}\n",
    );
  });

  it("formats defer call and assignment statements, flat inside one-line blocks too", () => {
    assertWellFormatted(
      "fn g() -> i32 { return 1; }\nfn main() -> i32 {\n  let mut x=0;\n  defer g();\n  defer x=5;\n  if x==0{defer g();}else{defer x=1;}\n  x\n}\n",
      "fn g() -> i32 {\n  return 1;\n}\n\nfn main() -> i32 {\n  let mut x = 0;\n  defer g();\n  defer x = 5;\n  if x == 0 { defer g(); } else { defer x = 1; }\n  x\n}\n",
    );
  });

  it("preserves comments around defer statements and stays idempotent", () => {
    for (const src of [
      "fn g() -> i32 {\n  return 1;\n}\nfn main() -> i32 {\n  defer g(); /* why */\n  0\n}\n",
      "fn main() -> i32 {\n  let mut x = 0;\n  if x == 0 { defer g(); /* guard */ } else { defer x = 1; }\n  x\n}\nfn g() -> i32 { 1 }\n",
    ]) {
      const result = formatResult(src);
      assert.deepEqual(result.diagnostics, []);
      assert.equal(result.unplacedComments, 0);
      assert.ok(result.text.includes("/* why */") || result.text.includes("/* guard */"));
      assert.equal(format(result.text), result.text, "idempotent");
    }
  });

  it("reads a nested block comment as one comment: the inner closer does not close it", () => {
    // `/* outer /* inner */ still outer */` is ONE comment — rho's block
    // comments nest — so `still outer` is comment text, not code, and the
    // file after the comment formats as usual. Losing the nesting would
    // surface `still outer */` as a parse error here.
    assertWellFormatted(
      "/* outer /* inner */ still outer */\nfn main() -> i32 {\n  0\n}\n",
      "/* outer /* inner */ still outer */\nfn main() -> i32 {\n  0\n}\n",
    );
  });

  it("keeps a comment wedged inside an interpolation, verbatim and placeable", () => {
    // The interpolation is one token to the printer: a comment inside it
    // has a slot (the token's own spelling), so the file formats in place
    // — never the untouched fallback the expression-interior comments take.
    assertWellFormatted(
      'fn main() -> i32 {\n  let x = 5;\n  println("${x /* here */}");\n  0\n}\n',
      'fn main() -> i32 {\n  let x = 5;\n  println("${x /* here */}");\n  0\n}\n',
    );
  });

  it("returns the source untouched with unplacedComments for the token-adjacent slots no other table names", () => {
    // The same never-lose fallback the adversarial table in format.test.ts
    // pins, at the three positions it does not name: a struct literal's
    // trailing gap, a fn parameter's trailing slot, and a `?` chain's
    // interior. Each must come back byte-exact with the count reported —
    // the formatter has no slot for the comment, so the WHOLE file is
    // left alone rather than losing it.
    const unplaceable: [string, string][] = [
      [
        "trailing after a struct literal's last field",
        "struct P { x: i32 }\nfn f(p: P) -> i32 {\n  let q = P { x: p.x, /* gap */ };\n  q.x\n}\n",
      ],
      [
        "trailing after a fn parameter's type",
        "fn f(a: i32 /* the left */, b: i32) -> i32 {\n  a + b\n}\n",
      ],
      [
        "between a `?` and the next one",
        "fn f(r: Result[i32, string]) -> Result[i32, string] {\n  let v = r? /* mid */?;\n  Ok(v)\n}\n",
      ],
    ];
    for (const [name, source] of unplaceable) {
      const result = formatResult(source);
      assert.equal(result.text, source, `${name}: the file must come back untouched`);
      assert.equal(result.unplacedComments, 1, `${name}: the unplaceable comment must be reported`);
      assert.equal(format(result.text), result.text, `${name}: the untouched source is idempotent`);
    }
  });
});
