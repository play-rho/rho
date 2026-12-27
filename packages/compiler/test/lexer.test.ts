import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  churnReading,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";
import { check, rawStringLiteralValue, splitInterpolation, tokenize, unescapeBytesLiteral, unescapeCharLiteral, unescapeStringLiteral } from "../src/index.js";

/** The offset of `needle` inside `haystack` (the spans are source offsets). */
function srcIndexOf(haystack: string, needle: string): number {
  const at = haystack.indexOf(needle);
  assert.ok(at >= 0, `${needle} must be in the fixture`);
  return at;
}

describe("lexer", () => {
  it("tokenizes all keywords with accurate spans", () => {
    const src =
      "fn let mut struct enum match if else while return break continue true false pub import as";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      [
        "Fn",
        "Let",
        "Mut",
        "Struct",
        "Enum",
        "Match",
        "If",
        "Else",
        "While",
        "Return",
        "Break",
        "Continue",
        "True",
        "False",
        "Pub",
        "Import",
        "As",
        "Eof",
      ],
    );
    for (const tok of tokens) {
      if (tok.kind === "Eof") continue;
      assert.equal(src.slice(tok.span.start, tok.span.end), tok.text);
    }
  });

  it("tokenizes operators and punctuation", () => {
    const src = "+ - * / % == != < <= > >= && || ! = += -= -> => . , : ; ( ) { } [ ]";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      [
        "Plus",
        "Minus",
        "Star",
        "Slash",
        "Percent",
        "EqEq",
        "BangEq",
        "Lt",
        "LtEq",
        "Gt",
        "GtEq",
        "AmpAmp",
        "PipePipe",
        "Bang",
        "Eq",
        "PlusEq",
        "MinusEq",
        "Arrow",
        "FatArrow",
        "Dot",
        "Comma",
        "Colon",
        "Semi",
        "LParen",
        "RParen",
        "LBrace",
        "RBrace",
        "LBracket",
        "RBracket",
        "Eof",
      ],
    );
  });

  it("rejects the double-colon path separator with the pointed E0010 naming the dot fix", () => {
    // The pin's input must spell the old separator — the pair is what the
    // lexer refuses, so the codemod's source-level rewrite stays away.
    const src = "let x = a" + ":" + ":b;";
    const { tokens, diagnostics } = tokenize(src);
    const hits = diagnostics.filter((d) => d.code === "E0010");
    assert.equal(hits.length, 1, JSON.stringify(diagnostics));
    assert.match(hits[0]!.message, /write '\.' instead/);
    // The diagnostic points at exactly the two-colon pair.
    assert.deepEqual([hits[0]!.start, hits[0]!.end], [srcIndexOf(src, "::"), srcIndexOf(src, "::") + 2]);
    // The pair rides one Invalid token so parsing resumes after it.
    assert.ok(tokens.some((t) => t.kind === "Invalid" && t.text === "::"));
  });

  it("tokenizes numeric, string, and char literals", () => {
    const src = `42 1_000i64 0xff 0b1010 3.14 2.5f32 1e-3 "hello\\nworld" 'a' '\\t'`;
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      [
        "IntLit",
        "IntLit",
        "IntLit",
        "IntLit",
        "FloatLit",
        "FloatLit",
        "FloatLit",
        "StringLit",
        "CharLit",
        "CharLit",
        "Eof",
      ],
    );
    assert.equal(unescapeStringLiteral(tokens[7]!.text), "hello\nworld");
    assert.equal(unescapeCharLiteral(tokens[8]!.text), 97);
    assert.equal(unescapeCharLiteral(tokens[9]!.text), 9);
  });

  it("lexes a byte suffix on zero instead of a broken binary prefix", () => {
    // `0byte` is the literal zero with the byte suffix: the `0b` prefix only
    // applies when real binary digits follow.
    const src = "0byte 0b1010 0x1F 255byte";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.text),
      ["0byte", "0b1010", "0x1F", "255byte", ""],
    );
  });

  it("rejects a bare binary prefix with the radix voice, not a suffix complaint", () => {
    // `0b;` has no binary digits: the truth is the missing digits, so E0002's
    // radix voice reports — the suffix one would name a suffix (`b`) the user
    // never wrote.
    const src = "0b;";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(tokens[0]!.kind, "IntLit");
    assert.ok(
      diagnostics.some((d) => d.message.includes("expected binary digits after '0b'")),
      JSON.stringify(diagnostics),
    );
  });

  it("attaches every numeric suffix to a hex literal at the suffix boundary", () => {
    // Maximal munch at suffix boundaries: once the hex run holds a digit, a
    // whole-word suffix ends the run, so each of these is 0xFF plus a suffix.
    const src = "0xFFbyte 0xFFf32 0xFFf64 0xFFi32 0xFFi64";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => [t.kind, t.text]),
      [
        ["IntLit", "0xFFbyte"],
        ["FloatLit", "0xFFf32"],
        ["FloatLit", "0xFFf64"],
        ["IntLit", "0xFFi32"],
        ["IntLit", "0xFFi64"],
        ["Eof", ""],
      ],
    );
  });

  it("keeps hex-digit runs that merely start like a suffix as plain hex", () => {
    // A suffix must match whole: `0xFFb`, `0xFFb8` and `0xffbeef` have no
    // suffix boundary, and `0xf64` cuts nowhere because the run has no digit
    // before `f`. Uppercase `0xBADF64` never matches the lowercase keywords.
    const src = "0xffbeef 0xFFb8 0xFFb 0xf64 0xf32 0xBADF64";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      ["IntLit", "IntLit", "IntLit", "IntLit", "IntLit", "IntLit", "Eof"],
    );
    assert.deepEqual(
      tokens.slice(0, 6).map((t) => t.text),
      ["0xffbeef", "0xFFb8", "0xFFb", "0xf64", "0xf32", "0xBADF64"],
    );
  });

  it("lexes a suffix after `_` separators inside a hex literal", () => {
    // Separators are transparent to the suffix law: `0x_F_F_byte` is 0xFF
    // with the byte suffix, not a broken run.
    const src = "0x_F_F_byte 0xFF_byte";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => [t.kind, t.text]),
      [
        ["IntLit", "0x_F_F_byte"],
        ["IntLit", "0xFF_byte"],
        ["Eof", ""],
      ],
    );
  });

  it("keeps suffixes on binary and decimal literals working next to hex", () => {
    const src = "0b1010byte 255byte 0x100byte";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => [t.kind, t.text]),
      [
        ["IntLit", "0b1010byte"],
        ["IntLit", "255byte"],
        ["IntLit", "0x100byte"],
        ["Eof", ""],
      ],
    );
  });

  it("reports an identifier run swallowed by a hex literal, not a fake suffix", () => {
    // `byte` followed by `X` is not a whole-word suffix, so the `b` stays a
    // hex digit and the leftover run is reported as the suffix it looks like.
    const src = "0xFFbyteX";
    const { diagnostics } = tokenize(src);
    assert.ok(diagnostics.some((d) => d.message.includes("unknown numeric literal suffix 'yteX'")));
  });

  it("tokenizes bitwise, shift, and their compound assignment tokens", () => {
    const src = "& | ^ << >> &= |= ^= <<= >>= *= /= %=";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      [
        "Amp",
        "Pipe",
        "Caret",
        "Shl",
        "Shr",
        "AmpEq",
        "PipeEq",
        "CaretEq",
        "ShlEq",
        "ShrEq",
        "StarEq",
        "SlashEq",
        "PercentEq",
        "Eof",
      ],
    );
    for (const tok of tokens) {
      if (tok.kind === "Eof") continue;
      assert.equal(src.slice(tok.span.start, tok.span.end), tok.text);
    }
  });

  it("lexes bitwise operators with maximal munch", () => {
    // '&&' stays one token; '&' and '|=' are single tokens; 'a<<=2' is one
    // shift-assign token, 'a << b' two tokens; '<' still lexes alone.
    const src = "a && b & c | d |= e <<= f >>= g < h <= i >> j >= k";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      [
        "Ident",
        "AmpAmp",
        "Ident",
        "Amp",
        "Ident",
        "Pipe",
        "Ident",
        "PipeEq",
        "Ident",
        "ShlEq",
        "Ident",
        "ShrEq",
        "Ident",
        "Lt",
        "Ident",
        "LtEq",
        "Ident",
        "Shr",
        "Ident",
        "GtEq",
        "Ident",
        "Eof",
      ],
    );
    const shlEq = tokens.find((t) => t.kind === "ShlEq");
    assert.equal(shlEq?.text, "<<=");
  });

  it("tokenizes range operators with maximal munch next to number literals", () => {
    const src = "0..10 0..=10 1.5..2.5 arr.len()..5";
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      [
        "IntLit",
        "DotDot",
        "IntLit",
        "IntLit",
        "DotDotEq",
        "IntLit",
        "FloatLit",
        "DotDot",
        "FloatLit",
        "Ident",
        "Dot",
        "Ident",
        "LParen",
        "RParen",
        "DotDot",
        "IntLit",
        "Eof",
      ],
    );
    assert.equal(tokens[0]!.text, "0");
    assert.equal(tokens[1]!.text, "..");
    assert.equal(tokens[4]!.text, "..=");
    assert.equal(tokens[5]!.text, "10");
    assert.equal(tokens[6]!.text, "1.5");
  });

  it("skips line comments and nested block comments", () => {
    const src = `
      // line comment
      let /* outer /* nested */ still comment */ x = 1; // trailing
    `;
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      ["Let", "Ident", "Eq", "IntLit", "Semi", "Eof"],
    );
  });

  it("collects diagnostics for lexical errors without aborting", () => {
    // '@' lexes as the at-binding's token and '#' as the attribute token,
    // so the invalid-character slot is the backtick — a character no rho
    // token can start with.
    const src = "let a = `;\nlet b = \"unterminated\nlet c = /* unclosed";
    const { tokens, diagnostics } = tokenize(src);
    assert.ok(diagnostics.length >= 3, `expected >= 3 diagnostics, got ${diagnostics.length}`);
    assert.ok(tokens.some((t) => t.kind === "Ident" && t.text === "b"));
    assert.ok(tokens.some((t) => t.kind === "Ident" && t.text === "c"));
  });

  it("lexes interpolations with brace-delimited bodies as one string token", () => {
    // The body's braces nest: only the `}` at depth 1 closes `${`, so block,
    // `if`, `match` and struct-literal bodies stay inside the token.
    const src = [
      `"x=\${ {5} }"`,
      `"\${ { let q = 7; q } }"`,
      `"\${ if true { 1 } else { 2 } }"`,
      `"\${ match o { _ => 5 } }"`,
      `"v=\${ P { x: 9 }.x }"`,
    ].join(" ");
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      ["StringLit", "StringLit", "StringLit", "StringLit", "StringLit", "Eof"],
    );
    assert.deepEqual(
      tokens.slice(0, 5).map((t) => t.text),
      [
        `"x=\${ {5} }"`,
        `"\${ { let q = 7; q } }"`,
        `"\${ if true { 1 } else { 2 } }"`,
        `"\${ match o { _ => 5 } }"`,
        `"v=\${ P { x: 9 }.x }"`,
      ],
    );
  });

  it("keeps braces inside nested strings, chars, and comments out of the count", () => {
    const src = [
      `"a=\${ "}" }b"`, // a `}` inside a nested string literal
      `"\${ '}' }"`, // a `}` inside a character literal
      `"\${ /* } { */ 1 }"`, // braces inside a block comment
      `"\${ 1 // }\n }"`, // a `}` hidden by a line comment; the closer sits on the next line
    ].join(" ");
    const { tokens, diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      ["StringLit", "StringLit", "StringLit", "StringLit", "Eof"],
    );
  });

  it("splits interpolation pieces with literal braces around them", () => {
    const raw = `"pre { \${1} mid } \${2} post"`;
    const { tokens, diagnostics } = tokenize(raw);
    assert.equal(diagnostics.length, 0);
    assert.deepEqual(tokens.map((t) => t.kind), ["StringLit", "Eof"]);
    const pieces = splitInterpolation(tokens[0]!.text);
    assert.deepEqual(
      pieces.map((p) => [p.kind, p.text]),
      [
        ["text", "pre { "],
        ["expr", "1"],
        ["text", " mid } "],
        ["expr", "2"],
        ["text", " post"],
      ],
    );
  });

  it("reports an unterminated interpolation body as an unterminated string", () => {
    const src = '"${ {5} "';
    const { tokens, diagnostics } = tokenize(src);
    assert.ok(diagnostics.some((d) => d.message.includes("unterminated string literal")));
    assert.ok(!tokens.some((t) => t.kind === "StringLit" && t.text.length > 2));
  });

  it("lets raw NUL and other control bytes through string literals and comments", () => {
    // Only `\n` terminates a string and only `*/` closes a comment; a raw NUL
    // or 0x01 byte is an ordinary character to both.
    const nul = String.fromCharCode(0);
    const odd = String.fromCharCode(1);
    const { tokens, diagnostics } = tokenize(`"a${nul}b" // c${odd}c\n/* ${nul} */ 1`);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(
      tokens.map((t) => t.kind),
      ["StringLit", "IntLit", "Eof"],
    );
    assert.equal(unescapeStringLiteral(tokens[0]!.text), `a${nul}b`);
  });

  it("keeps the \\x00 escape working end to end as a real NUL byte", () => {
    const { tokens, diagnostics } = tokenize('"a\\x00b"');
    assert.deepEqual(diagnostics, []);
    assert.equal(unescapeStringLiteral(tokens[0]!.text), "a\0b");
  });

  it("rejects unicode identifiers but keeps unicode in strings and char literals", () => {
    const bad = tokenize("let héllo = 1;");
    assert.ok(bad.diagnostics.some((d) => d.message.includes("unexpected character 'é'")));

    const str = tokenize('let s = "héllo";');
    assert.deepEqual(str.diagnostics, []);
    assert.equal(unescapeStringLiteral(str.tokens[3]!.text), "héllo");

    const ch = tokenize("let c = 'é';");
    assert.deepEqual(ch.diagnostics, []);
    assert.equal(unescapeCharLiteral(ch.tokens[3]!.text), 233);
  });

  it("validates the char-literal escape set exactly like string literals", () => {
    const known = tokenize("'\\0' '\\x41' '\\'' '\\\\' '\\$' '\\n' '\\r' '\\t'");
    assert.deepEqual(known.diagnostics, [], JSON.stringify(known.diagnostics));
    assert.deepEqual(
      known.tokens.filter((t) => t.kind === "CharLit").map((t) => unescapeCharLiteral(t.text)),
      [0, 65, 39, 92, 36, 10, 13, 9],
    );

    const unknown = tokenize("'\\q'");
    assert.ok(unknown.diagnostics.some((d) => d.message.includes("unknown escape sequence '\\q'")));

    const badHex = tokenize("'\\xZZ'");
    assert.ok(
      badHex.diagnostics.some((d) => d.message.includes("invalid hex escape sequence in character literal")),
    );
  });

  it("treats `_` separators permissively: doubled, trailing, leading-in-hex all lex", () => {
    // The separator law is permissive on purpose: `1__2`, `1_` and `0x_FF`
    // are single integer tokens (with values 12, 1 and 255 — pinned in the
    // claim-check suite), while `_1` is an identifier.
    const { tokens, diagnostics } = tokenize("1__2 1_ 0x_FF 1_000 _1");
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(
      tokens.map((t) => [t.kind, t.text]),
      [
        ["IntLit", "1__2"],
        ["IntLit", "1_"],
        ["IntLit", "0x_FF"],
        ["IntLit", "1_000"],
        ["Ident", "_1"],
        ["Eof", ""],
      ],
    );
  });

  it("reports `0x` with no digits as the radix voice, like a bare `0b`", () => {
    for (const src of ["0x", "0X"]) {
      const { diagnostics } = tokenize(src);
      assert.ok(
        diagnostics.some((d) => d.message.includes("expected hexadecimal digits after '0x'")),
        `${src}: ${JSON.stringify(diagnostics)}`,
      );
    }
  });

  it("accepts uppercase radix prefixes and hex digits, and a separator after the prefix", () => {
    for (const [src, value] of [
      ["0xFF", 255],
      ["0Xff", 255],
      ["0b101", 5],
      ["0B101", 5],
      ["0x_FF", 255],
    ] as const) {
      const { diagnostics } = tokenize(`let x = ${src};`);
      assert.deepEqual(diagnostics, [], `${src}: ${JSON.stringify(diagnostics)}`);
      assert.equal(parseIntLiteralValue(src), value, `${src} must read back as ${value}`);
    }
  });
});

/** The integer a literal token spells, prefix, suffix and separators removed. */
function parseIntLiteralValue(text: string): number {
  const withoutSuffix = text.replace(/(i32|i64|byte|f32|f64)$/, "");
  const cleaned = withoutSuffix.replaceAll("_", "");
  if (/^0[xX]/.test(cleaned)) return Number.parseInt(cleaned.slice(2), 16);
  if (/^0[bB]/.test(cleaned)) return Number.parseInt(cleaned.slice(2), 2);
  return Number.parseInt(cleaned, 10);
}

// Every remaining lexer diagnostic must be reachable and pinned by an exact
// message, so no diagnostic can drift or become dead code silently.
describe("lexer: diagnostic messages are pinned", () => {
  /** Assert the source lexes with exactly one diagnostic, code and message. */
  function expectOneDiag(src: string, code: string, message: string): void {
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1, `${src}: ${JSON.stringify(diagnostics)}`);
    assert.equal(diagnostics[0]!.code, code);
    assert.equal(diagnostics[0]!.message, message);
  }

  it("E0002: `0x_` is a hex literal with no digits, not a number", () => {
    expectOneDiag("0x_", "E0002", "expected hexadecimal digits after '0x'");
  });

  it("E0002: `0b_` is a binary literal with no digits, not a number", () => {
    expectOneDiag("0b_", "E0002", "expected binary digits after '0b'");
  });

  it("E0003: an exponent with no digits is an error, not a float", () => {
    expectOneDiag("1e", "E0003", "expected exponent digits in float literal");
    expectOneDiag("1.5e+", "E0003", "expected exponent digits in float literal");
  });

  it("skips a UTF-8 BOM at the very start of the file", () => {
    // Editors write the BOM silently; the lexer treats it as an encoding mark,
    // not source text, so a BOM'd file tokenizes and parses like the same file
    // without it.
    const withBom = "﻿fn main() -> i32 { return 0; }";
    const { tokens, diagnostics } = tokenize(withBom);
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens[0]!.kind, "Fn", "the first token is the `fn`, not the BOM");
    assert.equal(tokens[0]!.span.start, 1, "spans keep counting from the real offsets");
  });

  it("reports a BOM away from the start as an unexpected character, spelled out", () => {
    // Only a leading BOM is an encoding mark; mid-file it is just data.
    const { diagnostics } = tokenize("fn main() {} ﻿");
    assert.ok(
      diagnostics.some((d) => d.message === "unexpected character '\\u{feff}'"),
      JSON.stringify(diagnostics),
    );
  });

  it("spells control characters out in unexpected-character messages", () => {
    // NUL, vertical tab and form feed are invisible in a terminal; the message
    // must stay readable, so they are written as \u{...} escapes.
    const nul = tokenize("fn main() {} " + String.fromCharCode(0));
    assert.ok(nul.diagnostics.some((d) => d.message === "unexpected character '\\u{0}'"), JSON.stringify(nul.diagnostics));
    const vt = tokenize(String.fromCharCode(0x0b));
    assert.ok(vt.diagnostics.some((d) => d.message === "unexpected character '\\u{b}'"), JSON.stringify(vt.diagnostics));
    const ff = tokenize(String.fromCharCode(0x0c));
    assert.ok(ff.diagnostics.some((d) => d.message === "unexpected character '\\u{c}'"), JSON.stringify(ff.diagnostics));
    // Printable non-ASCII keeps its raw form, as the `é` pin above asserts.
  });

  it("E0002: a decimal digit after a binary literal run is that digit's fault", () => {
    // `0b12` reports the digit itself, not two juxtaposed literals and a cryptic syntax
    // error about `2`.
    expectOneDiag("0b12", "E0002", "invalid digit '2' in binary literal");
    expectOneDiag("0b1_2", "E0002", "invalid digit '2' in binary literal");
  });

  it("E0002: 0b with no binary digit at all reports the missing digits", () => {
    expectOneDiag("0b2", "E0002", "expected binary digits after '0b'");
  });

  it("keeps `0byte` lexing as zero with a byte suffix", () => {
    // The binary branch must not swallow `0byte`: its entry condition requires
    // a 0/1/_ third character, so the suffix reading survives.
    const { tokens, diagnostics } = tokenize("0byte");
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.deepEqual(tokens.map((t) => t.kind), ["IntLit", "Eof"]);
    assert.equal(tokens[0]!.text, "0byte");
  });

  it("E0005: bad hex and unknown escapes in string literals are pinned", () => {
    expectOneDiag('"\\xZZ"', "E0005", "invalid hex escape sequence in string literal");
    expectOneDiag('"\\q"', "E0005", "unknown escape sequence '\\q'");
  });

  it("E0005: \\u escape shapes that do not scan are pinned", () => {
    expectOneDiag('"\\u"', "E0005", "invalid unicode escape sequence in string literal: expected '\\uXXXX' or '\\u{...}'");
    expectOneDiag('"\\uZ"', "E0005", "invalid unicode escape sequence in string literal: expected '\\uXXXX' or '\\u{...}'");
    expectOneDiag('"\\u41"', "E0005", "invalid unicode escape sequence in string literal: '\\u' needs exactly four hex digits");
    expectOneDiag('"\\u41Z"', "E0005", "invalid unicode escape sequence in string literal: '\\u' needs exactly four hex digits");
    expectOneDiag('"\\u{}"', "E0005", "invalid unicode escape sequence in string literal: '\\u{}' has no hex digits");
    expectOneDiag('"\\u{41"', "E0005", "unterminated '\\u{...}' escape in string literal");
    expectOneDiag('"\\u{110000}"', "E0005", "unicode escape value out of range: '\\u{...}' must not exceed U+10FFFF");
    expectOneDiag('"\\u{12345678}"', "E0005", "unicode escape value out of range: '\\u{...}' must not exceed U+10FFFF");
    expectOneDiag('"\\u{D800}"', "E0005", "unicode escape names a surrogate half (U+D800..U+DFFF): string and character literals hold Unicode scalar values only");
    expectOneDiag('"\\u{DFFF}"', "E0005", "unicode escape names a surrogate half (U+D800..U+DFFF): string and character literals hold Unicode scalar values only");
    // Char literals diagnose the same shapes with the E0007 string/char split.
    expectOneDiag("'\\u{D800}'", "E0007", "unicode escape names a surrogate half (U+D800..U+DFFF): string and character literals hold Unicode scalar values only");
    expectOneDiag("'\\u'", "E0007", "invalid unicode escape sequence in character literal: expected '\\uXXXX' or '\\u{...}'");
  });

  it("E0005: the \\u escape span covers the escape as far as it scanned", () => {
    const src = '"x\\u{110000}y"';
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    const d = diagnostics[0]!;
    assert.equal(src.slice(d.start, d.end), "\\u{110000}");
  });

  it("E0007: empty and unterminated character literals are pinned", () => {
    expectOneDiag("''", "E0007", "empty character literal");
    expectOneDiag("'a", "E0007", "unterminated character literal");
  });

  it("separator-only digit runs stay valid where real digits follow", () => {
    assert.deepEqual(tokenize("0x_8 0b_1 1e_5").diagnostics, []);
  });

  it("a file of garbage characters is capped at MAX_DIAGNOSTICS with an E0008 note", (t) => {
    // The termination bound is a wall pin, so it runs under the wall-pin law
    // (test/wall-pins.ts, the shared guard kit): the calibration gate and the
    // saturation re-read open it, the churn probe rides the same garbage
    // tokenize (milliseconds quiet, so five reps are free), the pre-assert
    // re-validation re-reads the machine before the bound may speak, and a
    // breach takes one more round on the re-validated quiet clock and throws
    // only if the minimum across rounds still breaches. The bound itself is
    // untouched: it sits orders of magnitude over the quiet cost, so it
    // still catches exactly what it always caught — a genuine hang.
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    const garbage = Array.from({ length: 5000 }, (_, i) => ["@", "$", "\u00a7", "\u0001", "\u00a3"][i % 5]).join(" ");
    const probeTokenize = (): void => {
      tokenize(garbage);
    };
    probeTokenize(); // warm the probe's costs before the churn reps compare them
    const probe = churnReading(probeTokenize);
    if (skipWallPin(t, probe)) return;
    const t0 = performance.now();
    const { diagnostics } = tokenize(garbage);
    const elapsed = performance.now() - t0;
    assert.ok(diagnostics.length <= 101, `expected a bounded report, got ${diagnostics.length}`);
    const note = diagnostics.at(-1)!;
    assert.equal(note.code, "E0008");
    assert.equal(note.message, "too many diagnostics; stopped reporting after 100");
    if (revalidateWallPin(t, probeTokenize, probe.min)) return;
    if (elapsed < 5000) return;
    const t1 = performance.now();
    tokenize(garbage);
    const again = performance.now() - t1;
    if (skipOnReloadedMachine(t)) return;
    const finalMs = Math.min(elapsed, again);
    assert.ok(finalMs < 5000, `tokenizing took ${finalMs.toFixed(0)}ms (min across rounds) — must terminate quickly`);
  });

  it("the truncation note's boundary: 99 and 100 diagnostics report clean, 101 appends the note", () => {
    // One unknown character per line, the count spelled exactly: the note
    // is the CAP's voice — it fires when a diagnostic was dropped, never
    // when the report fits. At the cap itself (100) nothing was dropped,
    // so no note; one past it, the 101st is dropped and the note speaks.
    const soup = (lines: number): string => "`\n".repeat(lines);
    const at99 = tokenize(soup(99));
    assert.equal(at99.diagnostics.length, 99);
    assert.equal(
      at99.diagnostics.some((d) => d.code === "E0008"),
      false,
      "a 99-diagnostic report is not truncated — no note",
    );
    const at100 = tokenize(soup(100));
    assert.equal(at100.diagnostics.length, 100);
    assert.equal(
      at100.diagnostics.some((d) => d.code === "E0008"),
      false,
      "a report exactly at the cap dropped nothing — no note",
    );
    const at101 = tokenize(soup(101));
    assert.equal(at101.diagnostics.length, 101, "100 reported diagnostics plus the note");
    const note = at101.diagnostics.at(-1)!;
    assert.equal(note.code, "E0008");
    assert.equal(note.message, "too many diagnostics; stopped reporting after 100");
  });
});

describe("lexer: string escape corners", () => {
  it("an unknown escape is a pinned E0005 diagnostic naming the sequence", () => {
    const res = check('fn main() -> i32 { let s = "a\\qb"; return s.len(); }\n');
    assert.equal(res.ok, false);
    assert.deepEqual(
      res.diagnostics.map((d) => [d.code, d.message]),
      [["E0005", "unknown escape sequence '\\q'"]],
    );
  });

  it("unescapeStringLiteral expands \\0, keeps unknown escapes verbatim, and honors \\\"", () => {
    assert.equal(unescapeStringLiteral('"a\\0b"'), "a\u0000b");
    assert.equal(unescapeStringLiteral('"a\\qb"'), "aqb");
    assert.equal(unescapeStringLiteral('"a\\"b"'), 'a"b');
  });

  it("an unterminated interpolation keeps the string open; the first error is the string", () => {
    const res = check('fn main() -> i32 { let s = "a${b"; return 0; }\n');
    assert.equal(res.ok, false);
    const first = res.diagnostics[0]!;
    assert.equal(first.code, "E0006");
    assert.equal(first.message, "unterminated string literal");
  });
});

describe("lexer: \\u unicode escapes", () => {
  it("scans \\uXXXX as exactly four hex digits and unescapes the scalar", () => {
    const { tokens, diagnostics } = tokenize('"\\u0041\\u00e9\\u{FFFD}"');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens.length, 2); // StringLit + Eof
    assert.equal(unescapeStringLiteral(tokens[0]!.text), "A\u00e9\u{FFFD}");
  });

  it("scans \\u{...} with one to six digits, uppercase included", () => {
    const { tokens, diagnostics } = tokenize('"\\u{0}\\u{41}\\u{7f}\\u{7FF}\\u{10FFFF}\\u{1F600}"');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    const value = unescapeStringLiteral(tokens[0]!.text);
    assert.deepEqual(
      [...value].map((c) => c.codePointAt(0)),
      [0x0, 0x41, 0x7f, 0x7ff, 0x10ffff, 0x1f600],
    );
  });

  it("accepts both escape forms at the \\u{10FFFF} boundary and rejects one past it", () => {
    assert.deepEqual(tokenize('"\\u{10ffff}"').diagnostics, []);
    assert.ok(tokenize('"\\u{110000}"').diagnostics.length === 1);
  });

  it("reads astral escapes in char literals as one scalar value", () => {
    const { tokens, diagnostics } = tokenize("'\\u{1F600}' '\\u{2764}' '\\u2764'");
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    const chars = tokens.filter((t) => t.kind === "CharLit").map((t) => unescapeCharLiteral(t.text));
    assert.deepEqual(chars, [0x1f600, 0x2764, 0x2764]);
  });

  it("keeps escapes working inside interpolations", () => {
    const { diagnostics } = tokenize('"\\u{41}${1 + 1}\\u{42}"');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
  });

  it("the escape compiles and runs end to end", () => {
    const res = check('fn main() -> i32 {\n  let s = "\\u{1F600}";\n  return s.len() * 10 + s.charsCount();\n}\n');
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
});

describe("lexer: \\x escapes are ASCII only in string literals", () => {
  /** The exact refusal text for one out-of-range hex spelling. */
  function expectXRefusal(digits: string, cp: string): void {
    const { diagnostics } = tokenize(`"\\x${digits}"`);
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.equal(diagnostics[0]!.code, "E0005");
    assert.equal(
      diagnostics[0]!.message,
      `hex escape '\\x${digits}' is out of range: string escapes are ASCII (00-7F), and '\\x' never spells a code point — write '\\u00${digits}' for U+00${cp}, or a bytes literal b"\\x${digits}" for the raw byte`,
    );
  }

  it("E0005: a byte spelling above 0x7F is refused, naming \\uNNNN and b\"…\"", () => {
    expectXRefusal("80", "80");
    expectXRefusal("FF", "FF");
    expectXRefusal("e9", "E9");
  });

  it("the refusal span covers the whole escape", () => {
    const src = '"x\\xFFy"';
    const { diagnostics } = tokenize(src);
    assert.equal(diagnostics.length, 1);
    const d = diagnostics[0]!;
    assert.equal(src.slice(d.start, d.end), "\\xFF");
  });

  it("the 0x7F boundary stays legal, and \\x41 still spells 'A'", () => {
    assert.deepEqual(tokenize('"\\x7f\\x41\\x00"').diagnostics, [], JSON.stringify(tokenize('"\\x7f\\x41\\x00"').diagnostics));
    const res = check('fn main() -> i32 {\n  let s = "\\x41b";\n  return s.len();\n}\n');
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });

  it("a char literal's \\xNN is untouched: it names one scalar value", () => {
    // The ASCII law scopes to string literals, where a byte spelling sits
    // beside text; a char literal has no bytes/text ambiguity to conflate.
    assert.deepEqual(tokenize("'\\xff'").diagnostics, [], JSON.stringify(tokenize("'\\xff'").diagnostics));
    assert.equal(unescapeCharLiteral("'\\xff'"), 0xff);
  });
});

describe("lexer: bytes literals b\"...\"", () => {
  it("scans the token whole, quotes included", () => {
    const { tokens, diagnostics } = tokenize('b"\\xFF\\x00ab\\n"');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.deepEqual(tokens.map((t) => t.kind), ["BytesLit", "Eof"]);
    assert.equal(tokens[0]!.text, 'b"\\xFF\\x00ab\\n"');
  });

  it("decodes the byte-flavored escape set", () => {
    const { tokens } = tokenize('b"a\\n\\r\\t\\\\\\"\\0\\xFF\\x80"');
    assert.equal(tokens[0]!.kind, "BytesLit");
    assert.deepEqual(unescapeBytesLiteral(tokens[0]!.text), [
      0x61, 0x0a, 0x0d, 0x09, 0x5c, 0x22, 0x00, 0xff, 0x80,
    ]);
  });

  it("every two-digit hex byte is legal, 0x00 through 0xFF — the spell that justifies the literal", () => {
    assert.deepEqual(tokenize('b"\\x00\\x7f\\x80\\xff"').diagnostics, []);
  });

  it("the string escape set's text-only members are refused", () => {
    function expectBytesEscapeRefusal(src: string, message: string): void {
      const { diagnostics } = tokenize(src);
      assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
      assert.equal(diagnostics[0]!.code, "E0005");
      assert.equal(diagnostics[0]!.message, message);
    }
    expectBytesEscapeRefusal(
      'b"\\q"',
      "unknown escape sequence '\\q' in bytes literal; bytes literals support \\xNN, \\\\, \\\", \\n, \\t, \\r and \\0",
    );
    expectBytesEscapeRefusal(
      'b"\\u{41}"',
      "unknown escape sequence '\\u' in bytes literal; bytes literals support \\xNN, \\\\, \\\", \\n, \\t, \\r and \\0",
    );
    expectBytesEscapeRefusal('b"\\x1"', "invalid hex escape sequence in bytes literal");
    expectBytesEscapeRefusal('b"\\xZZ"', "invalid hex escape sequence in bytes literal");
  });

  it("an unterminated bytes literal is E0006", () => {
    const { diagnostics } = tokenize('b"abc');
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0006");
    assert.equal(diagnostics[0]!.message, "unterminated bytes literal");
  });

  it("`${` inside is just two bytes: bytes carry no interpolation", () => {
    const { tokens, diagnostics } = tokenize('b"a${x}b"');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens[0]!.kind, "BytesLit");
    assert.deepEqual(unescapeBytesLiteral(tokens[0]!.text), [..."a${x}b"].map((c) => c.charCodeAt(0)));
  });

  it("`b \"x\"` with a space is the identifier b beside a string", () => {
    const { tokens, diagnostics } = tokenize('b "x"');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.deepEqual(tokens.map((t) => t.kind), ["Ident", "StringLit", "Eof"]);
  });

  it("an identifier ending in b before a quote keeps the identifier whole", () => {
    const { tokens } = tokenize('fab "x"');
    assert.deepEqual(tokens.map((t) => t.kind), ["Ident", "StringLit", "Eof"]);
  });
});

describe("lexer: raw triple-quoted strings", () => {
  const valueOf = (source: string): string => {
    const { tokens, diagnostics } = tokenize(source);
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens[0]!.kind, "RawStringLit");
    return tokens[0]!.text;
  };

  it("a single-line raw string is one token: the exact characters between the delimiters", () => {
    const { tokens, diagnostics } = tokenize('let s = """a "b" c""";');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens[3]!.kind, "RawStringLit");
    assert.equal(tokens[3]!.text, '"""a "b" c"""');
  });

  it("an empty raw string is six quotes", () => {
    const { tokens, diagnostics } = tokenize('let s = """""";');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens[3]!.kind, "RawStringLit");
    assert.equal(tokens[3]!.text, '""""""');
  });

  it("a multi-line raw string is one token spanning the lines", () => {
    const { tokens, diagnostics } = tokenize('let s = """\n  a\n  b\n  """;');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.equal(tokens[3]!.kind, "RawStringLit");
    assert.equal(tokens[3]!.span.start, 8);
    assert.equal(tokens[3]!.text, '"""\n  a\n  b\n  """');
  });

  it("no escapes are decoded: a backslash and its letter stay verbatim", () => {
    assert.equal(rawStringValueOf('"""a\\nb"""'), "a\\nb");
    assert.equal(rawStringValueOf('"""a\\\\b"""'), "a\\\\b");
  });

  it("`${` carries no interpolation in a raw string", () => {
    assert.equal(rawStringValueOf('"""a${x}b"""'), "a${x}b");
  });

  it('a `"""` inside is written `\\"""` — the one exception to verbatim', () => {
    assert.equal(rawStringValueOf('"""a\\"""b"""'), 'a"""b');
    // Four quotes in the value: the second one carries the guard, so no
    // three-quote run survives unguarded.
    assert.equal(rawStringValueOf('"""a"\\"""b"""'), 'a""""b');
  });

  it("the guard fires with the closing delimiter's own quotes: a raw string can end next to a quote", () => {
    assert.equal(rawStringValueOf('"""abc\\""""'), 'abc"');
    // Two content quotes next to the delimiter: guard the second.
    assert.equal(rawStringValueOf('"""ab\\""""'), 'ab"');
  });

  it("a lone backslash-quote pair is verbatim: the guard only fires before a three-quote run", () => {
    // JSON escapes survive byte-exact.
    assert.equal(rawStringValueOf('"""{"a": "b\\"c"}"""'), '{"a": "b\\"c"}');
    assert.equal(rawStringValueOf('"""a\\"b"""'), 'a\\"b');
  });

  it("a backslash directly before the delimiter is the guard, not a closer", () => {
    // `\"""` always spells three quotes in the value — the string keeps
    // going past it, so this spelling never closes and reports E0006.
    const { tokens, diagnostics } = tokenize('let s = """a\\""";');
    assert.equal(tokens[3]!.kind, "RawStringLit");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0006");
  });

  it("a trailing backslash is content on a multi-line content line", () => {
    // The single-line form cannot end next to a backslash (it would guard
    // the closing delimiter's own quotes); the multi-line form carries it
    // at the end of a content line, where the newline breaks the adjacency.
    assert.equal(rawStringValueOf('"""\n  C:\\a\\\n  """'), "C:\\a\\");
  });

  it("the opening quotes followed by a newline strip that newline (the C# first-line law)", () => {
    assert.equal(rawStringValueOf('"""\nhello\n"""'), "hello");
    // Whitespace before the first newline is ignored with it.
    assert.equal(rawStringValueOf('"""  \nhello\n"""'), "hello");
  });

  it("the closing line's whitespace is the indentation stripped from every content line", () => {
    assert.equal(rawStringValueOf('"""\n    alpha\n    beta\n    """'), "alpha\nbeta");
    // Deeper-indented content keeps its excess.
    assert.equal(rawStringValueOf('"""\n    alpha\n      deep\n    """'), "alpha\n  deep");
  });

  it("the value ends at the last content line: the closing line's newline is not content", () => {
    assert.equal(rawStringValueOf('"""\n  a\n  """'), "a");
    // An extra blank line spells the trailing newline.
    assert.equal(rawStringValueOf('"""\n  a\n\n  """'), "a\n");
  });

  it("blank lines are empty in the value and keep any excess whitespace", () => {
    assert.equal(rawStringValueOf('"""\n  a\n\n  b\n  """'), "a\n\nb");
    assert.equal(rawStringValueOf('"""\n  a\n      \n  b\n  """'), "a\n    \nb");
    assert.equal(rawStringValueOf('"""\n  a\n  \n  b\n  """'), "a\n\nb");
  });

  it("a content line less indented than the closing delimiter is E0011", () => {
    const source = 'let s = """\n  a\n b\n  """;';
    const { tokens, diagnostics } = tokenize(source);
    assert.equal(tokens[3]!.kind, "RawStringLit");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0011");
    assert.match(diagnostics[0]!.message, /less indentation than the closing/);
    // The span points at the offending line's divergence (the `b`).
    const at = srcIndexOf(source, " b");
    assert.equal(diagnostics[0]!.start, at + 1);
  });

  it("a blank line mixing whitespace kinds with the indentation is E0011", () => {
    const { diagnostics } = tokenize('let s = """\n  a\n \t\n  """;');
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0011");
    assert.match(diagnostics[0]!.message, /blank line's whitespace fits neither/);
  });

  it("a multi-line raw string whose opening line carries content is E0011", () => {
    const { diagnostics } = tokenize('let s = """abc\n  b\n  """;');
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0011");
    assert.match(diagnostics[0]!.message, /starts on the line after the opening/);
  });

  it("a closing delimiter riding a content line is E0011", () => {
    const { diagnostics } = tokenize('let s = """\n  abc""";');
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0011");
    assert.match(diagnostics[0]!.message, /sits on its own line/);
  });

  it("an unterminated raw string is E0006", () => {
    const { tokens, diagnostics } = tokenize('let s = """abc');
    assert.equal(tokens[3]!.kind, "RawStringLit");
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.code, "E0006");
    assert.equal(diagnostics[0]!.message, "unterminated raw string literal");
  });

  it("`b\"\"\"` is the identifier b beside a raw string: bytes have no raw form", () => {
    const { tokens, diagnostics } = tokenize('b"""x"""');
    assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
    assert.deepEqual(tokens.map((t) => t.kind), ["Ident", "RawStringLit", "Eof"]);
    assert.equal(tokens[1]!.text, '"""x"""');
  });

  it("a raw string inside an interpolation body is skipped whole", () => {
    const pieces = splitInterpolation('"a${ """x}y""" }b"');
    assert.deepEqual(pieces.map((p) => p.kind), ["text", "expr", "text"]);
    assert.equal(pieces[1]!.text, ' """x}y""" ');
  });

  it("the value ride compiles and runs: the raw value equals the escaped spelling", async () => {
    const source = [
      "fn main() -> i32 {",
      '  let raw = """',
      "    {",
      '      "a": "b\\"c",',
      '      "re": "^\\d{3}$"',
      "    }",
      '    """;',
      '  let expect = "{\\n  \\"a\\": \\"b\\\\\\"c\\",\\n  \\"re\\": \\"^\\\\d{3}$\\"\\n}";',
      "  if raw != expect { return 1; }",
      "  0",
      "}",
    ].join("\n");
    const result = check(source);
    assert.deepEqual(
      result.diagnostics,
      [],
      result.diagnostics.map((d) => d.message).join("; "),
    );
  });
});

/** The value of the single raw string token `source`'s stream begins with. */
function rawStringValueOf(source: string): string {
  const { tokens, diagnostics } = tokenize(source);
  assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
  assert.equal(tokens[0]!.kind, "RawStringLit");
  return rawStringLiteralValue(tokens[0]!.text);
}
