import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatResult, parse, scanComments } from "../src/index.js";

/**
 * A systematic corpus for the printer's edge cases, built by insertion
 * sweeps plus the single shapes the sweeps cannot isolate:
 *
 * - A block comment (and a line comment) inserted at every byte offset of
 *   base programs rich in statements, declarations, types, attributes,
 *   escapes and CRLF endings. Every insertion must hold the two formatter
 *   invariants: either the comment survives in the placed output (which
 *   re-parses and is already in formatted form), or the source comes back
 *   byte-exact untouched with the comment reported unplaced (or the source
 *   is invalid, which leaves it untouched with diagnostics).
 * - The no-break-point forms of the width law (a long closure header, a
 *   block value nested so deep its columns run past the width): their flat
 *   text keeps the comments its own render placed, even where the text
 *   overflows.
 * - Hard positions as single shapes with exact expectations: empty
 *   containers, comment-only files, EOF without a trailing newline, tab and
 *   CR line-ending mixes, astral text at placement boundaries, long string
 *   literals past the width.
 */

/** Sorted multiset of comment texts — the survival oracle. */
function commentTexts(source: string): string[] {
  return scanComments(source).map((c) => c.text.trimEnd()).sort();
}

/**
 * The contract every formatted source holds, whatever a comment insertion
 * did to it: placed output keeps every comment and is idempotent; an
 * unplaceable comment or a parse error leaves the source byte-exact.
 */
function assertCommentInvariants(source: string): void {
  const result = formatResult(source);
  if (result.diagnostics.length > 0) {
    assert.equal(result.changed, false, "invalid source must come back untouched");
    assert.equal(result.text, source);
  } else if (result.unplacedComments > 0) {
    assert.equal(result.changed, false, "unplaced comments must come back untouched");
    assert.equal(result.text, source);
  } else {
    assert.deepEqual(
      commentTexts(result.text),
      commentTexts(source),
      `every comment must survive verbatim:\n${result.text}`,
    );
    assert.deepEqual(
      parse(result.text).diagnostics,
      [],
      "the placed output must re-parse cleanly",
    );
    const second = formatResult(result.text);
    assert.equal(second.text, result.text, "fmt∘fmt must be idempotent");
    assert.equal(second.unplacedComments, 0);
    assert.deepEqual(second.diagnostics, []);
  }
}

/**
 * Inserts `comment` at every byte offset of `base` (including before the
 * first byte and past the last) and judges each shape. Returns the number of
 * insertions, so the caller can assert the sweep was not vacuous.
 */
function sweepOffsets(base: string, comment: string): number {
  assert.deepEqual(
    formatResult(base).diagnostics,
    [],
    "the base program itself must parse cleanly",
  );
  for (let at = 0; at <= base.length; at++) {
    assertCommentInvariants(base.slice(0, at) + comment + base.slice(at));
  }
  return base.length + 1;
}

/** The sweep must walk every insertion point of the base, never fewer. */
function assertFullSweep(base: string, comment: string): void {
  assert.ok(sweepOffsets(base, comment) >= base.length, "the sweep must reach every offset");
}

describe("formatter: a comment at every offset", () => {
  it("holds both invariants at every offset of a statement-rich program", () => {
    const base = [
      "fn f(x: i32, o: Option[i32]) -> i32 {",
      "  let mut acc = 0;",
      "  let (a, b) = (1, 2);",
      "  let arr: Array[i32] = [1, 2, 3];",
      "  let m = { \"k\": 1, \"j\": 2 };",
      "  let s = { 1, 2 };",
      "  let t = (1, (2, 3));",
      "  match o {",
      "    Some(v) if v > 0 => v,",
      "    None => 0,",
      "  }",
      "  if x > 0 {",
      "    acc += x;",
      "  } else {",
      "    acc += b;",
      "  }",
      "  for i in 0..3 {",
      "    acc += i;",
      "  }",
      "  while acc < 100 {",
      "    acc += 1;",
      "  }",
      "  let cl = fn(v: i32) -> i32 { v * 2 };",
      "  let lc = fn(v) => v + 1;",
      "  acc += cl(2) + lc(0) + arr[1] + m[\"k\"] + t.0;",
      "  let q = x?;",
      "  return acc + q;",
      "}",
      "",
    ].join("\n");
    assertFullSweep(base, "/*c*/");
    assert.ok(sweepOffsets(base, "// c\n") > 400);
  });

  it("holds both invariants at every offset of a declaration-rich program", () => {
    const base = [
      "// lead",
      "struct P {",
      "  x: i32,",
      "  y: i32,",
      "}",
      "",
      "enum Opt {",
      "  Some(i32),",
      "  None,",
      "}",
      "",
      "trait D {",
      "  fn draw(self) -> i32;",
      "}",
      "",
      "impl D for P {",
      "  fn draw(self) -> i32 {",
      "    self.x",
      "  }",
      "}",
      "",
      "ext[i32] i32ext {",
      "  fn twice(self) -> i32 {",
      "    self * 2",
      "  }",
      "}",
      "",
      "const CAP: i32 = 8;",
      "",
      "extern \"env\" fn host(n: i32) -> i32;",
      "",
      "extern \"env\" class Dom {",
      "  new();",
      "  static fn make() -> Dom;",
      "  fn size() -> i32;",
      "  get len() -> i32;",
      "  set len(v: i32);",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n");
    assertFullSweep(base, "/*c*/");
  });

  it("holds both invariants at every offset of a generics-and-types program", () => {
    const base = [
      "struct Box[T] {",
      "  v: T,",
      "}",
      "",
      "const N: i32 = 4;",
      "",
      "struct Mat {",
      "  cells: [f32; 4],",
      "}",
      "",
      "enum Res[T, E] {",
      "  Ok(T),",
      "  Err(E),",
      "}",
      "",
      "trait Draw {",
      "  type Item;",
      "  const CAP: i32;",
      "  fn draw(self) -> Item;",
      "}",
      "",
      "impl Draw for Box[T] {",
      "  type Item = T;",
      "  const CAP: i32 = 8;",
      "  fn draw(self) -> T {",
      "    self.v",
      "  }",
      "}",
      "",
      "fn pick[T](xs: Array[T], i: i32) -> T {",
      "  xs[i]",
      "}",
      "",
      "fn make() -> [[f64; 2]; 3] {",
      "  [[0.0; 2]; 3]",
      "}",
      "",
      "fn handler() -> (i32) -> i32 {",
      "  fn(x: i32) -> i32 { x }",
      "}",
      "",
      "extern \"env\" class Win {",
      "  new();",
      "  fn width() -> i32;",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
    ].join("\n");
    assertFullSweep(base, "/*c*/");
  });

  it("holds both invariants at every offset of an attributed program", () => {
    const base = [
      "#![requires(simd)]",
      "//! module doc line",
      "",
      "#[export]",
      "fn main() -> i32 {",
      "  0",
      "}",
      "",
      "#[cfg(threads)]",
      "#[export(\"renamed\", worker)]",
      "fn workerFn() -> i32 {",
      "  0",
      "}",
      "",
      "#[real_time]",
      "fn audioCb() -> i32 {",
      "  0",
      "}",
      "",
      "#[export]",
      "struct S {",
      "  a: i32,",
      "}",
      "",
      "impl S {",
      "  #[export]",
      "  fn m(self) -> i32 {",
      "    self.a",
      "  }",
      "}",
      "",
    ].join("\n");
    assertFullSweep(base, "/*c*/");
  });

  it("holds both invariants at every offset of an escape-heavy program", () => {
    const base = [
      "fn main() -> i32 {",
      "  let a = \"tab\\there\";",
      "  let b = \"nl\\nhere\";",
      "  let c = \"quote\\\"here\";",
      "  let d = \"back\\\\slash\";",
      "  let e = \"\\u{1}ctl\";",
      "  let f = 'x';",
      "  let g = '\\n';",
      "  let h = '\\'';",
      "  let i = \"brace \\${ }end\";",
      "  let j = \"dollar \\$ notinterp\";",
      "  a.len() + b.len() + c.len() + d.len() + e.len() + f.len() + g.len() + h.len() + i.len() + j.len()",
      "}",
      "",
    ].join("\n");
    assertFullSweep(base, "/*c*/");
  });

  it("holds both invariants at every offset of a CRLF program", () => {
    const base = [
      "// lead",
      "fn main() -> i32 {",
      "  let x = 1; // trailing",
      "  // own line",
      "  x",
      "}",
      "",
    ].join("\r\n");
    assertFullSweep(base, "/*c*/");
  });
});

describe("formatter: no-break-point forms keep their flat comment placements", () => {
  it("a long closure header whose block body holds a comment stays placed", () => {
    // The closure header overflows the width but has no break point: the flat
    // text — body comment already on its canonical line — is the printed
    // form. Reusing that text with the comment cursor rewound to the form's
    // entry reported the comment unplaced and failed an already-formatted
    // file (a `rho fmt --check` red on a file that needed no change).
    const src = [
      "fn main() -> i32 {",
      "  let f = fn(aaaaaaaaaa: i32, bbbbbbbbbb: i32, cccccccccc: i32, dddddddddd: i32, eeeeeeeeee: i32) -> i32 {",
      "    // note",
      "    aaaaaaaaaa",
      "  };",
      "  f(1)",
      "}",
      "",
    ].join("\n");
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.changed, false, "the file is already in formatted form");
    assert.equal(result.text, src);
  });

  it("a long closure header with an inline body comment breaks onto the canonical lines", () => {
    const src = [
      "fn main() -> i32 {",
      "  let f = fn(aaaaaaaaaa: i32, bbbbbbbbbb: i32, cccccccccc: i32, dddddddddd: i32, eeeeeeeeee: i32) -> i32 { /* note */ aaaaaaaaaa };",
      "  f(1)",
      "}",
      "",
    ].join("\n");
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.changed, true);
    assert.deepEqual(commentTexts(result.text), ["/* note */"]);
    assert.deepEqual(
      parse(result.text).diagnostics,
      [],
      "the placed output must re-parse cleanly",
    );
    assert.equal(formatResult(result.text).text, result.text, "fmt∘fmt must be idempotent");
  });

  it("a block value nested past the width keeps the comment its innermost block places", () => {
    // The innermost block's flat form overflows once its column reaches the
    // width (depth 50 here); the block has no break point, so the flat text
    // stands with the comment its render placed. One unit shallower the same
    // shape fits and is already formatted.
    const build = (depth: number): string => {
      let inner = "1";
      for (let i = 0; i < depth; i++) inner = `{ ${inner} }`;
      return `fn main() -> i32 {\n  let x = ${inner.replace("1", "/* deep */ 1")};\n  x\n}\n`;
    };
    for (const depth of [49, 50]) {
      const result = formatResult(build(depth));
      assert.deepEqual(result.diagnostics, [], `depth ${depth}`);
      assert.equal(result.unplacedComments, 0, `depth ${depth}`);
      assert.deepEqual(commentTexts(result.text), ["/* deep */"], `depth ${depth}`);
      // The comment sits inside the innermost block: the let's init block is
      // the statement's own level, so the comment prints one indent unit
      // deeper than the innermost block's brace, at depth + 1 units.
      const commentLine = result.text.split("\n").find((line) => line.includes("/* deep */"));
      assert.equal(commentLine, `${"  ".repeat(depth + 1)}/* deep */`, `depth ${depth}`);
      const second = formatResult(result.text);
      assert.equal(second.text, result.text, `fmt∘fmt must be idempotent at depth ${depth}`);
      assert.equal(second.unplacedComments, 0);
    }
  });
});

describe("formatter: hard positions", () => {
  it("places a comment in an empty struct, enum, impl, trait and match body", () => {
    for (const src of [
      "struct S {\n  // c\n}\nfn main() -> i32 { 0 }\n",
      "struct S {\n  /* c */\n}\nfn main() -> i32 { 0 }\n",
      "enum E {\n  // c\n}\nfn main() -> i32 { 0 }\n",
      "struct S { x: i32 }\nimpl S {\n  // c\n}\nfn main() -> i32 { 0 }\n",
      "trait T {\n  // c\n}\nfn main() -> i32 { 0 }\n",
      "fn f(x: i32) -> i32 {\n  match x {\n    // c\n  }\n}\nfn main() -> i32 { 0 }\n",
    ]) {
      const result = formatResult(src);
      assert.deepEqual(result.diagnostics, [], src);
      assert.equal(result.unplacedComments, 0, src);
      assert.ok(result.text.includes("// c") || result.text.includes("/* c */"), src);
      assert.equal(formatResult(result.text).text, result.text, "fmt∘fmt must be idempotent");
    }
  });

  it("a block comment in an empty block body expands to the canonical lines", () => {
    const src = "fn main() -> i32 { /* c */ }\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, "fn main() -> i32 {\n  /* c */\n}\n");
    assert.equal(formatResult(result.text).text, result.text);
  });

  it("files that are only a comment format to themselves plus the final newline", () => {
    for (const [src, out] of [
      ["// only", "// only\n"],
      ["/* only */", "/* only */\n"],
      ["// only\r\n", "// only\n"],
      ["/* block\n   comment */", "/* block\n   comment */\n"],
    ] as [string, string][]) {
      const result = formatResult(src);
      assert.deepEqual(result.diagnostics, [], JSON.stringify(src));
      assert.equal(result.unplacedComments, 0, JSON.stringify(src));
      assert.equal(result.text, out, JSON.stringify(src));
      assert.equal(formatResult(result.text).text, result.text);
    }
  });

  it("an unterminated block comment is a parse error and leaves the file alone", () => {
    const src = "/* never closed\nfn main() -> i32 { 0 }\n";
    const result = formatResult(src);
    assert.ok(result.diagnostics.length > 0);
    assert.equal(result.changed, false);
    assert.equal(result.text, src);
  });

  it("an EOF comment without a trailing newline gains the newline, block form too", () => {
    const src = "fn main() -> i32 {\n  0\n}\n/* end */";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, "fn main() -> i32 {\n  0\n}\n/* end */\n");
    assert.equal(formatResult(result.text).text, result.text);
  });

  it("tab indentation normalizes to spaces and keeps every placement", () => {
    const src = "fn main() -> i32 {\n\tlet x = 1;\n\tx\n}\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, "fn main() -> i32 {\n  let x = 1;\n  x\n}\n");
    assert.equal(formatResult(result.text).text, result.text);
  });

  it("a CR-only file (no LF anywhere) formats to the canonical LF layout", () => {
    const src = "fn main() -> i32 {\r  let x = 1;\r  x\r}\r";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, "fn main() -> i32 {\n  let x = 1;\n  x\n}\n");
    assert.equal(formatResult(result.text).text, result.text);
  });

  it("mixed CRLF and LF endings normalize to LF in one pass", () => {
    const src = "fn main() -> i32 {\r\n  let x = 1;\n  let y = 2;\r\n  x + y\n}\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, "fn main() -> i32 {\n  let x = 1;\n  let y = 2;\n  x + y\n}\n");
    assert.equal(formatResult(result.text).text, result.text);
  });

  it("a long string literal past the width keeps its one-line form", () => {
    const src = `fn main() -> i32 {\n  let s = "${"ab".repeat(60)}";\n  0\n}\n`;
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.changed, false, "no break point can shorten a string literal");
    assert.equal(result.text, src);
  });

  it("astral text at placement boundaries keeps every placement byte-exact", () => {
    // An astral char literal prints as written; an astral string past the
    // width keeps its one-line form; an astral lead comment above a wrapped
    // value stays on its own line.
    const src = "fn main() -> i32 {\n  let c = '𝕏';\n  let s = \"𝕏𝕏𝕏\";\n  // 𝕏 lead\n  let x = c.len() + s.len();\n  x\n}\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 0);
    assert.equal(result.text, src, "the file is already in formatted form");
  });

  it("a comment between an attribute and its item is reported unplaced, untouched", () => {
    // Attributes ride the item's printed text, so a comment written between
    // the attribute line and the item has no slot that keeps it in place;
    // the never-lose-a-comment law leaves the file alone with the count.
    const src = "#[export]\n// the fn\nfn f() -> i32 {\n  0\n}\n";
    const result = formatResult(src);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.unplacedComments, 1);
    assert.equal(result.changed, false);
    assert.equal(result.text, src);
    assert.equal(formatResult(result.text).text, result.text);
  });

  it("a comment inside a declaration header position is reported unplaced, untouched", () => {
    for (const src of [
      "fn f[T /* c */, U]() -> i32 {\n  0\n}\nfn main() -> i32 { 0 }\n",
      "fn f() -> /* c */ i32 {\n  0\n}\nfn main() -> i32 { 0 }\n",
      "fn main() -> i32 {\n  let x: /* c */ i32 = 1;\n  x\n}\n",
      "fn f[T]() -> i32 {\n  0\n}\nfn main() -> i32 { f[ /* c */ i32]() }\n",
    ]) {
      const result = formatResult(src);
      assert.deepEqual(result.diagnostics, [], src);
      assert.equal(result.unplacedComments, 1, src);
      assert.equal(result.changed, false, src);
      assert.equal(result.text, src, src);
    }
  });
});

describe("formatter: the extern class body places its comments", () => {
  /** The full contract for an extern-body shape: placed, kept, idempotent. */
  function assertPlaced(source: string, out: string): void {
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, [], source);
    assert.equal(result.unplacedComments, 0, source);
    assert.equal(result.text, out, source);
    assert.equal(formatResult(out).text, out, "fmt∘fmt must be idempotent");
  }

  /** The untouched law for a shape the body walk has no slot for. */
  function assertUnplacedUntouched(source: string): void {
    const result = formatResult(source);
    assert.deepEqual(result.diagnostics, [], source);
    assert.equal(result.unplacedComments, 1, source);
    assert.equal(result.changed, false, source);
    assert.equal(result.text, source, source);
  }

  it("every member kind rides its lead comment, in the canonical placements", () => {
    // The messy spellings — comments at odd indents, params spaced — come
    // out byte-exact: each comment directly above the member it describes,
    // the tail comment above the closing brace.
    assertPlaced(
      [
        'extern "env" class Dom {',
        "      // the constructor",
        "   new( w: i32 );",
        "  // the static",
        "    static fn make() -> Dom;",
        "   fn size( self ) -> i32;",
        "      // the read",
        "      get len() -> i32;",
        "   set len( v: i32 );",
        "         // the tail note",
        "}",
      ].join("\n"),
      [
        'extern "env" class Dom {',
        "  // the constructor",
        "  new(w: i32);",
        "  // the static",
        "  static fn make() -> Dom;",
        "  fn size(self) -> i32;",
        "  // the read",
        "  get len() -> i32;",
        "  set len(v: i32);",
        "  // the tail note",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("the already-canonical placements come back unchanged", () => {
    for (const src of [
      'extern "ns" class W {\n  // c\n  new(w: i32);\n}\n',
      'extern "ns" class W {\n  new(w: i32);\n  // between\n  fn size() -> i32;\n}\n',
      'extern "ns" class W {\n  new(w: i32);\n  // tail\n}\n',
      'extern "ns" class W {\n  new(w: i32); // trailing\n}\n',
      'extern "ns" class W {\n  // only\n}\n',
      'extern "ns" class W {\n  /// doc\n  new();\n}\n',
      'extern "ns" class W {}\n',
    ]) {
      const result = formatResult(src);
      assert.deepEqual(result.diagnostics, [], src);
      assert.equal(result.unplacedComments, 0, src);
      assert.equal(result.changed, false, `${JSON.stringify(src)} is canonical`);
      assert.equal(result.text, src, src);
    }
  });

  it("a comment group between members keeps its internal blank line and the member's trailing comment", () => {
    assertPlaced(
      [
        'extern "ns" class W {',
        "  new();",
        "  // a",
        "",
        "      // b",
        "  fn size(self) -> i32; // trailing",
        "}",
      ].join("\n"),
      [
        'extern "ns" class W {',
        "  new();",
        "  // a",
        "",
        "  // b",
        "  fn size(self) -> i32; // trailing",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("a one-line body expands to the canonical lines, comment included", () => {
    assertPlaced(
      'extern "ns" class W { /* c */ new(w: i32); }\n',
      'extern "ns" class W {\n  /* c */\n  new(w: i32);\n}\n',
    );
    assertPlaced(
      'extern "ns" class W { new(); fn size() -> i32; }\n',
      'extern "ns" class W {\n  new();\n  fn size() -> i32;\n}\n',
    );
  });

  it("an empty body prints inline like every other empty braced body", () => {
    assertPlaced('extern "ns" class W {\n}\n', 'extern "ns" class W {}\n');
  });

  it("the author's blank lines between members are kept, at most one", () => {
    assertPlaced(
      'extern "ns" class W {\n  new();\n\n  fn size() -> i32;\n}\n',
      'extern "ns" class W {\n  new();\n\n  fn size() -> i32;\n}\n',
    );
    assertPlaced(
      'extern "ns" class W {\n  new();\n\n\n\n  fn size() -> i32;\n}\n',
      'extern "ns" class W {\n  new();\n\n  fn size() -> i32;\n}\n',
    );
  });

  it("a comment before the namespace string places above the declaration", () => {
    // The declaration's span starts at the namespace string (the `extern`
    // keyword is consumed by the module walk's item boundary), so a comment
    // between the two reads as the unit's lead group and prints above it —
    // a placement, never a loss.
    assertPlaced(
      'extern /* ns */ "ns" class W {\n  new();\n}\nfn main() -> i32 { 0 }\n',
      '/* ns */\nextern "ns" class W {\n  new();\n}\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("the extern fn and bare extern type place their around-comments too", () => {
    assertPlaced(
      '// the handle\nextern "ns" type W;\nfn main() -> i32 { 0 }\n',
      '// the handle\nextern "ns" type W;\n\nfn main() -> i32 {\n  0\n}\n',
    );
    assertPlaced(
      'extern "ns" type W; // c\nfn main() -> i32 { 0 }\n',
      'extern "ns" type W; // c\n\nfn main() -> i32 {\n  0\n}\n',
    );
    assertPlaced(
      'extern "env" fn host(n: i32) -> i32; // c\nfn main() -> i32 { 0 }\n',
      'extern "env" fn host(n: i32) -> i32; // c\n\nfn main() -> i32 {\n  0\n}\n',
    );
  });

  it("a comment the body walk has no slot for is reported unplaced, untouched", () => {
    // Inside a member's parameter list, between the class name and the
    // brace, inside the bare extern type's header, inside the extern fn's
    // header: no unit offers these a line, so the never-lose-a-comment law
    // leaves the file byte-exact with the count — the same verdict every
    // other declaration header's interior comment gets.
    for (const src of [
      'extern "ns" class W {\n  new(w /* c */: i32);\n}\n',
      'extern "ns" class W /* c */ {\n  new();\n}\n',
      'extern "ns" type /* c */ W;\n',
      'extern "ns" /* c */ fn f();\n',
    ]) {
      assertUnplacedUntouched(src);
    }
  });

  it("holds both invariants at every offset of an extern-body-only program", () => {
    const base = [
      'extern "env" class Dom {',
      "  new();",
      "  static fn make() -> Dom;",
      "  fn size(self) -> i32;",
      "  get len() -> i32;",
      "  set len(v: i32);",
      "}",
      "",
      'extern "ns" type W;',
      "",
      'extern "env" fn host(n: i32) -> i32;',
      "",
    ].join("\n");
    assertFullSweep(base, "/*c*/");
    assertFullSweep(base, "// c\n");
  });
});
