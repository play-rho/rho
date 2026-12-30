import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, parse, scanComments, tokenize, unescapeCharLiteral, unescapeStringLiteral } from "../src/index.js";

/** The offset of `needle` inside `haystack` (the spans are source offsets). */
function srcIndexOf(haystack: string, needle: string): number {
  const at = haystack.indexOf(needle);
  assert.ok(at >= 0, `${needle} must be in the fixture`);
  return at;
}

/** The literal node of `return LIT;` in a parsed one-function program. */
function returnLiteral(src: string): {
  raw: string;
  value: bigint | number;
  suffix?: string;
  span: { start: number; end: number };
} {
  const { module, diagnostics } = parse(src);
  assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
  const fn = module.items[0] as unknown as { body: { stmts: { value?: ReturnType<typeof Object> }[] } };
  const stmt = fn.body.stmts[0] as unknown as { value: ReturnType<typeof Object> };
  return stmt.value as unknown as {
    raw: string;
    value: bigint | number;
    suffix?: string;
    span: { start: number; end: number };
  };
}

describe("lexer: empty and comment-only files", () => {
  it("an empty file is one Eof token at offset 0 and parses to an empty module", () => {
    const { tokens, diagnostics } = tokenize("");
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens, [{ kind: "Eof", text: "", span: { start: 0, end: 0 } }]);
    const parsed = parse("");
    assert.deepEqual(parsed.diagnostics, []);
    assert.deepEqual(parsed.module.items, []);
  });

  it("a whitespace-only file is one Eof token at the end", () => {
    const src = " \n\t\r\n ";
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens.map((t) => t.kind), ["Eof"]);
    assert.deepEqual(tokens[0]!.span, { start: src.length, end: src.length });
  });

  it("a comment-only file lexes clean and parses to an empty module", () => {
    const src = "// leading\n/* block, still nothing */\n";
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens.map((t) => t.kind), ["Eof"]);
    assert.deepEqual(tokens[0]!.span, { start: src.length, end: src.length });
    const parsed = parse(src);
    assert.deepEqual(parsed.diagnostics, []);
    assert.deepEqual(parsed.module.items, []);
  });
});

describe("lexer: comments", () => {
  it("a line comment may run to end of file with no newline after it", () => {
    const src = "let x = 1; // tail";
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens.map((t) => t.kind), ["Let", "Ident", "Eq", "IntLit", "Semi", "Eof"]);
    assert.deepEqual(scanComments(src), [{ text: "// tail", start: 11, end: 18 }]);
  });

  it("scanComments returns the verbatim source slice of every comment, nesting included", () => {
    const src = "/* outer /* inner */ tail */ 1 /* second */";
    assert.deepEqual(scanComments(src), [
      { text: "/* outer /* inner */ tail */", start: 0, end: 28 },
      { text: "/* second */", start: 31, end: 43 },
    ]);
  });

  it("a nested opener extends the comment past the first close", () => {
    // The inner `/*` deepens the count, so the first `*/` closes the inner
    // comment only and everything after stays inside the outer one — even the
    // later `/* c */`'s close only evens the score, and the outer comment runs
    // to end of file unterminated.
    const src = "/* a /* b */ still /* c */ 1";
    assert.deepEqual(scanComments(src), [{ text: src, start: 0, end: src.length }]);
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0001");
    assert.equal(diagnostics[0]!.message, "unterminated block comment");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, src.length]);
    assert.deepEqual(tokens.map((t) => t.kind), ["Eof"]);
  });

  it("comment-looking text inside a string or char literal is not a comment", () => {
    assert.deepEqual(scanComments('let s = "// not"; // real'), [{ text: "// real", start: 18, end: 25 }]);
    assert.deepEqual(scanComments("let c = '/';"), []);
  });

  it("an unterminated block comment is E0001 with the span covering exactly the comment text", () => {
    const src = "let a = /* unclosed";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0001");
    assert.equal(diagnostics[0]!.message, "unterminated block comment");
    const at = srcIndexOf(src, "/*");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [at, src.length]);
    // The token stream survives: the tokens before the comment are whole.
    assert.deepEqual(tokens.map((t) => t.kind), ["Let", "Ident", "Eq", "Eof"]);
    // The unterminated comment still rides the comment stream (the formatter
    // reads it to keep the text).
    assert.deepEqual(scanComments(src), [{ text: "/* unclosed", start: at, end: src.length }]);
  });

  it("an unterminated block comment that spans lines reports once, over the whole comment", () => {
    const src = "/* a\nb\nc";
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0001");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, src.length]);
  });

  it("a nested unterminated block comment is one report over the whole file", () => {
    // The inner `/*` deepens the count, so the lone `*/` closes the inner
    // comment only: the outer one never ends.
    const src = "/* a /* b */";
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0001");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, src.length]);
  });

  it("a CRLF-terminated line comment keeps the CR in its verbatim text", () => {
    const src = "// c\r\nlet x = 1;";
    assert.deepEqual(scanComments(src), [{ text: "// c\r", start: 0, end: 5 }]);
    const { diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
  });
});

describe("lexer: whitespace and line endings", () => {
  it("CRLF and lone CR between tokens are whitespace", () => {
    for (const sep of ["\r\n", "\r", "\t"]) {
      const { tokens, diagnostics } = tokenize(`let${sep}x${sep}=${sep}1;`);
      assert.deepEqual(diagnostics, [], JSON.stringify(sep));
      assert.deepEqual(tokens.map((t) => t.kind), ["Let", "Ident", "Eq", "IntLit", "Semi", "Eof"]);
    }
  });

  it("a CR inside a string literal is content: only LF terminates the literal", () => {
    const src = '"a\rb"';
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    assert.equal(tokens[0]!.kind, "StringLit");
    assert.equal(unescapeStringLiteral(tokens[0]!.text), "a\rb");
  });

  it("a raw LF inside a string literal ends it: E0006's span covers exactly the open run", () => {
    const src = '"abc\nlet x = 1;';
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0006");
    assert.equal(diagnostics[0]!.message, "unterminated string literal");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, 4]);
  });

  it("a CR inside a character literal is content, so the literal holds two characters", () => {
    const { diagnostics } = tokenize("'a\rb'");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0007");
    assert.equal(diagnostics[0]!.message, "character literal may only contain a single character");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, 5]);
  });
});

describe("lexer: tokens at end-of-file boundaries", () => {
  it("identifiers, numbers and operators ride alone into the Eof token", () => {
    for (const src of ["let x", "1", "a +"]) {
      const { tokens, diagnostics } = tokenize(src);
      assert.deepEqual(diagnostics, [], JSON.stringify(src));
      assert.equal(tokens.at(-1)!.kind, "Eof");
      assert.equal(tokens.at(-1)!.text, "");
      assert.deepEqual(tokens.at(-1)!.span, { start: src.length, end: src.length });
    }
  });
});

describe("lexer: astral characters keep byte-offset spans exact", () => {
  const ASTRAL = "\u{1D54A}"; // MATHEMATICAL DOUBLE-STRUCK CAPITAL S

  it("a char literal holds one astral scalar, its span covering both UTF-16 units", () => {
    const src = `'${ASTRAL}'`;
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    assert.equal(tokens[0]!.kind, "CharLit");
    assert.deepEqual(tokens[0]!.span, { start: 0, end: 4 });
    assert.equal(unescapeCharLiteral(tokens[0]!.text), 0x1d54a);
  });

  it("every token's span slices back to its own text in an astral-bearing file", () => {
    const src = `let s = "a${ASTRAL}b"; // ${ASTRAL} tail\nlet t = '${ASTRAL}';`;
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    for (const tok of tokens) {
      assert.equal(src.slice(tok.span.start, tok.span.end), tok.text, JSON.stringify(tok));
    }
    const str = tokens.find((t) => t.kind === "StringLit")!;
    assert.equal(unescapeStringLiteral(str.text), `a${ASTRAL}b`);
  });

  it("an astral character that starts no token reports once, naming the whole character", () => {
    const { tokens, diagnostics } = tokenize(ASTRAL);
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.equal(diagnostics[0]!.code, "E0009");
    assert.equal(diagnostics[0]!.message, `unexpected character '${ASTRAL}'`);
    // The span covers both UTF-16 units: one character, one pointed report.
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, 2]);
    assert.deepEqual(tokens.map((t) => t.kind), ["Invalid", "Eof"]);
    assert.equal(tokens[0]!.text, ASTRAL);
  });

  it("a raw string's astral content stays verbatim", () => {
    const src = `"""a${ASTRAL}b"""`;
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    assert.equal(tokens[0]!.kind, "RawStringLit");
    assert.equal(tokens[0]!.text, src);
  });
});

describe("lexer: maximal munch on shared prefixes", () => {
  it("three dots win over the range pair, and a range pair over a lone dot", () => {
    const { tokens, diagnostics } = tokenize("1...2 a...b ..=..");
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(
      tokens.map((t) => [t.kind, t.text]),
      [
        ["IntLit", "1"],
        ["Ellipsis", "..."],
        ["IntLit", "2"],
        ["Ident", "a"],
        ["Ellipsis", "..."],
        ["Ident", "b"],
        ["DotDotEq", "..="],
        ["DotDot", ".."],
        ["Eof", ""],
      ],
    );
  });

  it("== followed by > splits as EqEq then Gt: two tokens, never a three-char token", () => {
    const { tokens } = tokenize("==> ");
    assert.deepEqual(tokens.map((t) => [t.kind, t.text]), [["EqEq", "=="], ["Gt", ">"], ["Eof", ""]]);
  });

  it("-> and -= split from -, and <- is not a token", () => {
    const arrow = tokenize("a->b");
    assert.deepEqual(arrow.tokens.map((t) => t.kind), ["Ident", "Arrow", "Ident", "Eof"]);
    const minusEq = tokenize("a-=b");
    assert.deepEqual(minusEq.tokens.map((t) => t.kind), ["Ident", "MinusEq", "Ident", "Eof"]);
    const ltMinus = tokenize("<-");
    assert.deepEqual(ltMinus.tokens.map((t) => t.kind), ["Lt", "Minus", "Eof"]);
  });

  it("!! is two Bangs: no maximal-munch run collapses them", () => {
    const { tokens } = tokenize("!!x");
    assert.deepEqual(tokens.map((t) => t.kind), ["Bang", "Bang", "Ident", "Eof"]);
  });

  it("?, @ and # are single-character tokens with exact spans", () => {
    const src = "opt? v@0 #[flag]";
    const { tokens, diagnostics } = tokenize(src);
    assert.deepEqual(diagnostics, []);
    const question = tokens.find((t) => t.kind === "Question")!;
    const at = tokens.find((t) => t.kind === "At")!;
    const hash = tokens.find((t) => t.kind === "Hash")!;
    assert.equal(src.slice(question.span.start, question.span.end), "?");
    assert.equal(src.slice(at.span.start, at.span.end), "@");
    assert.equal(src.slice(hash.span.start, hash.span.end), "#");
  });
});

describe("lexer: number literal edges", () => {
  it("leading zeros lex as one integer", () => {
    const { tokens, diagnostics } = tokenize("007");
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens.map((t) => [t.kind, t.text]), [["IntLit", "007"], ["Eof", ""]]);
    const lit = returnLiteral("fn main() -> i32 { return 007; }");
    assert.equal(lit.raw, "007");
    assert.equal(lit.value, 7n);
  });

  it("every exponent spelling lexes as one float token", () => {
    const { tokens, diagnostics } = tokenize("1e+5 1E5 0e0 1.5e_5 1e400 0.0");
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.deepEqual(tokens.slice(0, 6).map((t) => t.kind), [
      "FloatLit",
      "FloatLit",
      "FloatLit",
      "FloatLit",
      "FloatLit",
      "FloatLit",
    ]);
    assert.deepEqual(tokens.slice(0, 6).map((t) => t.text), [
      "1e+5",
      "1E5",
      "0e0",
      "1.5e_5",
      "1e400",
      "0.0",
    ]);
  });

  it("separators ride in the fraction, the exponent and after a hex run", () => {
    assert.deepEqual(tokenize("1_000.000_5e1_0").diagnostics, []);
    assert.deepEqual(tokenize("0xFF_").diagnostics, []);
    const lit = returnLiteral("fn main() -> f64 { return 1.5e1_0; }");
    assert.equal(lit.value, 15000000000);
  });

  it("a suffix may follow a separator inside the literal, and rides to the AST", () => {
    const { tokens, diagnostics } = tokenize("1_i32");
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens.map((t) => [t.kind, t.text]), [["IntLit", "1_i32"], ["Eof", ""]]);
    const lit = returnLiteral("fn main() -> i32 { return 1_i32; }");
    assert.equal(lit.raw, "1_i32");
    assert.equal(lit.value, 1n);
    assert.equal(lit.suffix, "i32");
  });

  it("E0002's span covers the malformed literal the lexer scanned", () => {
    for (const [src, at, end] of [
      ["0x_", 0, 3],
      ["0b;", 0, 2],
      ["0b12", 0, 4],
    ] as const) {
      const { diagnostics } = tokenize(src);
      assert.equal(diagnostics.length, 1, src);
      assert.equal(diagnostics[0]!.code, "E0002");
      assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [at, end], src);
    }
  });

  it("E0003's span covers the float literal up to the missing digits", () => {
    for (const [src, at, end] of [
      ["1e", 0, 2],
      ["1.5e+", 0, 5],
    ] as const) {
      const { diagnostics } = tokenize(src);
      assert.equal(diagnostics.length, 1, src);
      assert.equal(diagnostics[0]!.code, "E0003");
      assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [at, end], src);
    }
  });

  it("E0004 names the whole suffix and points at exactly its letters", () => {
    const full =
      "unknown numeric literal suffix 'x'; numeric suffixes are i32, i64, u32, u64, u16, i8, i16, f32, f64 and byte";
    const { diagnostics } = tokenize("123x");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0004");
    assert.equal(diagnostics[0]!.message, full);
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [3, 4]);

    const multi = tokenize("1xyz");
    assert.equal(multi.diagnostics.length, 1);
    assert.equal(multi.diagnostics[0]!.code, "E0004");
    assert.match(multi.diagnostics[0]!.message, /unknown numeric literal suffix 'xyz'/);
    assert.deepEqual([multi.diagnostics[0]!.start, multi.diagnostics[0]!.end], [1, 4]);
  });

  it("an out-of-range exponent parses clean: the literal rides to the checker untouched", () => {
    const over = returnLiteral("fn main() -> f64 { return 1e400; }");
    assert.equal(over.raw, "1e400");
    assert.equal(over.value, Number.POSITIVE_INFINITY);
    const under = returnLiteral("fn main() -> f64 { return 1e-400; }");
    assert.equal(under.raw, "1e-400");
    assert.equal(under.value, 0);
  });

  it("a signed i64 boundary literal keeps its exact value through parse", () => {
    const lit = returnLiteral("fn main() -> i64 { return 9223372036854775807; }");
    assert.equal(lit.raw, "9223372036854775807");
    assert.equal(lit.value, 9223372036854775807n);
  });

  it("a hex literal with an f64 suffix parses its mantissa radix-16", () => {
    const lit = returnLiteral("fn main() -> f64 { return 0xFFf64; }");
    assert.equal(lit.raw, "0xFFf64");
    assert.equal(lit.value, 255);
    assert.equal(lit.suffix, "f64");
  });
});

describe("lexer: E0009 names the offending character", () => {
  it("a backtick is one report whose span covers exactly the character", () => {
    const { tokens, diagnostics } = tokenize("`");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0009");
    assert.equal(diagnostics[0]!.message, "unexpected character '`'");
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [0, 1]);
    assert.deepEqual(tokens.map((t) => [t.kind, t.text]), [["Invalid", "`"], ["Eof", ""]]);
  });
});

describe("lexer: the UTF-8 BOM is an encoding mark at the file's head, source text anywhere else", () => {
  // The lexer's own law (src/lexer.ts, the skip at position 0): editors add
  // a U+FEFF silently, so a BOM at the very start of the file is skipped
  // instead of rejected, and every span after it names the post-BOM offsets
  // — while the same character anywhere else is an ordinary E0009.
  const BOM = "﻿"; // U+FEFF, the UTF-8 byte-order mark
  const bomAt = (src: string): number => src.indexOf(BOM);

  it("a leading BOM lexes and parses clean, and every span shifts by exactly one", () => {
    const { tokens, diagnostics } = tokenize(`${BOM}fn`);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(tokens.map((t) => [t.kind, t.span.start, t.span.end]), [["Fn", 1, 3], ["Eof", 3, 3]]);

    // The same malformed literal with and without the BOM: the refusal's
    // span shifts by exactly the BOM's width and nowhere else.
    const withBom = tokenize(`${BOM}0x`);
    const without = tokenize("0x");
    assert.equal(withBom.diagnostics.length, 1);
    assert.equal(withBom.diagnostics[0]!.code, "E0002");
    assert.deepEqual(
      [withBom.diagnostics[0]!.start, withBom.diagnostics[0]!.end],
      [without.diagnostics[0]!.start + 1, without.diagnostics[0]!.end + 1],
    );

    const parsed = parse(`${BOM}fn main() -> i32 { return 0; }`);
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.module.items.length, 1);
  });

  it("a BOM anywhere else is one E0009 over exactly the character", () => {
    const src = `fn main() -> i32 { return ${BOM}0; }`;
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0009");
    assert.equal(diagnostics[0]!.message, "unexpected character '\\u{feff}'");
    const at = bomAt(src);
    assert.deepEqual([diagnostics[0]!.start, diagnostics[0]!.end], [at, at + 1]);
  });

  it("a BOM-led program checks clean, and its refusals shift by the BOM's width", () => {
    // The whole pipeline sees the post-BOM coordinate space: a type error in
    // a BOM-led file names the same offset the no-BOM file's error names,
    // plus one.
    const body = 'fn main() -> i32 { let x: i32 = "s"; return x; }';
    const clean = check(`${BOM}fn main() -> i32 { let x: i32 = 0; return x; }`);
    assert.equal(clean.ok, true, JSON.stringify(clean.diagnostics));
    const withBom = check(`${BOM}${body}`);
    const without = check(body);
    assert.equal(withBom.ok, false);
    assert.equal(withBom.diagnostics.length, without.diagnostics.length, JSON.stringify(withBom.diagnostics));
    assert.deepEqual(
      [withBom.diagnostics[0]!.start, withBom.diagnostics[0]!.end],
      [without.diagnostics[0]!.start + 1, without.diagnostics[0]!.end + 1],
    );
    assert.equal(withBom.diagnostics[0]!.message, without.diagnostics[0]!.message);
  });
});

describe("lexer: the file's first line is never a shebang", () => {
  it("a shebang line refuses through the attribute voice, naming the forms", () => {
    // `#!` is the module-attribute spelling, so `#!/usr/bin/env rho` reads
    // as an attribute whose `[` is missing — the file is refused, never
    // silently skipped the way a script interpreter would.
    const src = "#!/usr/bin/env rho\nfn main() -> i32 { return 0; }";
    const parsed = parse(src);
    assert.equal(parsed.diagnostics.length, 1, JSON.stringify(parsed.diagnostics));
    assert.equal(parsed.diagnostics[0]!.code, "E0100");
    assert.match(parsed.diagnostics[0]!.message, /expected '\[' — the attribute forms are /);
    assert.match(parsed.diagnostics[0]!.message, /found '\/'/);
    const checked = check(src);
    assert.equal(checked.ok, false);
    assert.ok(checked.diagnostics.some((d) => d.code === "E0100" && d.message.includes("expected '['")));
  });
});
