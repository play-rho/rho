/**
 * Lexical analyzer for rho.
 * Produces a flat token stream with exact source spans and collects diagnostics on invalid input.
 */

import { Diagnostic, Span, MAX_DIAGNOSTICS, diagnosticLimitNote, makeError, makeSpan, visibleText } from "./span.js";

export type TokenKind =
  // Keywords
  | "Fn"
  | "Let"
  | "Mut"
  | "Struct"
  | "Enum"
  | "Match"
  | "If"
  | "Else"
  | "While"
  | "Loop"
  | "Return"
  | "Break"
  | "Continue"
  | "True"
  | "False"
  | "Pub"
  | "Import"
  | "Const"
  | "Trait"
  | "Impl"
  | "For"
  | "As"
  | "Dyn"
  | "Extern"
  | "Defer"
  | "Comptime"
  // Reserved for the roadmap's unwired constructs: keywords of the lexer,
  // refused in every position an identifier is expected (the parser names
  // each word's pin).
  | "Derive"
  | "Async"
  | "Await"
  // Identifiers & literals
  | "Ident"
  | "IntLit"
  | "FloatLit"
  | "StringLit"
  | "RawStringLit"
  | "BytesLit"
  | "CharLit"
  // Operators
  | "Plus"
  | "Minus"
  | "Star"
  | "StarEq"
  | "Slash"
  | "SlashEq"
  | "Percent"
  | "PercentEq"
  | "EqEq"
  | "BangEq"
  | "Lt"
  | "LtEq"
  | "Gt"
  | "GtEq"
  | "AmpAmp"
  | "PipePipe"
  | "Amp"
  | "Pipe"
  | "At"
  | "Caret"
  | "Shl"
  | "Shr"
  | "AmpEq"
  | "PipeEq"
  | "CaretEq"
  | "ShlEq"
  | "ShrEq"
  | "Bang"
  | "Eq"
  | "PlusEq"
  | "MinusEq"
  | "Arrow"
  | "FatArrow"
  // Punctuation
  | "Dot"
  | "DotDot"
  | "DotDotEq"
  | "Ellipsis"
  | "Comma"
  | "Colon"
  | "Semi"
  | "LParen"
  | "RParen"
  | "LBrace"
  | "RBrace"
  | "LBracket"
  | "RBracket"
  | "Question"
  | "Hash"
  // Special
  | "Eof"
  | "Invalid";

export interface Token {
  kind: TokenKind;
  text: string;
  span: Span;
}

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

/** A comment skipped by the lexer. `text` is the verbatim source slice. */
export interface CommentToken {
  text: string;
  start: number;
  end: number;
}

// The table sits on a null prototype: identifier source text is the lookup
// key, and on a plain object every Object.prototype member name (`toString`,
// `constructor`, ...) would answer an inherited value and misclassify a
// legal identifier as a keyword. Only the literal keys below may answer.
export const KEYWORDS: Readonly<Record<string, TokenKind>> = Object.assign(
  Object.create(null) as Record<string, TokenKind>,
  {
    fn: "Fn",
    let: "Let",
    mut: "Mut",
    struct: "Struct",
    enum: "Enum",
    match: "Match",
    if: "If",
    else: "Else",
    while: "While",
    loop: "Loop",
    return: "Return",
    break: "Break",
    continue: "Continue",
    true: "True",
    false: "False",
    pub: "Pub",
    import: "Import",
    const: "Const",
    trait: "Trait",
    impl: "Impl",
    for: "For",
    as: "As",
    dyn: "Dyn",
    extern: "Extern",
    defer: "Defer",
    comptime: "Comptime",
    // Reserved words: each names a construct the grammar does not spell; the
    // lexer holds the word so it cannot drift into use as an identifier —
    // the parser refuses every other position with the reserved-word message
    // naming the pin. `derive` is the `#[derive]` attribute's word (the
    // spelling that pins a synthesized impl — `Eq`, `Cmp`, `Show`, the
    // json pair — to its type); `async` and `await` the asynchronous-call
    // forms. `ext` is not here: the extension block's word is wired, and it
    // spells as a CONTEXTUAL keyword — the parser reads it at item position
    // only (`ext[T] List[T] { ... }`, exactly how `value struct` reads), and
    // the word stays an ordinary identifier everywhere else.
    derive: "Derive",
    async: "Async",
    await: "Await",
  },
);

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57; // '0'..'9'
}

function isHexDigit(ch: number): boolean {
  return (
    (ch >= 48 && ch <= 57) ||
    (ch >= 65 && ch <= 70) ||
    (ch >= 97 && ch <= 102)
  );
}

/** The value of one hex digit character code, or -1 when it is not hex. */
function hexDigitValue(ch: number): number {
  if (ch >= 48 && ch <= 57) return ch - 48;
  if (ch >= 65 && ch <= 70) return ch - 55;
  if (ch >= 97 && ch <= 102) return ch - 87;
  return -1;
}

function isIdentStart(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) || // 'A'..'Z'
    (ch >= 97 && ch <= 122) || // 'a'..'z'
    ch === 95 // '_'
  );
}

function isIdentContinue(ch: number): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

/** Every numeric literal suffix of the language; none is a prefix of another. */
const NUMERIC_SUFFIXES: readonly string[] = ["byte", "f32", "f64", "i32", "i64", "u32", "u64", "u16", "i8", "i16"];

/**
 * The numeric suffix (`byte`, `f32`, `f64`, `i32`, `i64`, `u32`) beginning at
 * `pos` as a whole word, or null. "Whole word": the character after the
 * suffix is not an identifier-continue character, so `byte` matches in
 * `0xFFbyte` but not in `0xFFbytes` or `0xFFbyte2`.
 */
function numericSuffixAt(text: string, pos: number): string | null {
  for (const suffix of NUMERIC_SUFFIXES) {
    if (!text.startsWith(suffix, pos)) continue;
    if (!isIdentContinue(text.charCodeAt(pos + suffix.length))) return suffix;
  }
  return null;
}

/**
 * Index just past the closing quote of the string literal whose opening quote
 * is at `open`, or -1 when the literal never ends.
 */
function stringEnd(text: string, open: number): number {
  const len = text.length;
  let pos = open + 1;
  while (pos < len) {
    const ch = text.charCodeAt(pos);
    if (ch === 34) return pos + 1;
    if (ch === 92) {
      pos += 2; // the escaped character, whatever it is
      continue;
    }
    if (ch === 36 && text.charCodeAt(pos + 1) === 123) {
      pos = interpolationEnd(text, pos + 2);
      if (pos < 0) return -1;
      continue;
    }
    if (ch === 10) return -1;
    pos++;
  }
  return -1;
}

/**
 * Index just past the closing `"""` of the raw string whose opening
 * delimiter is at `open`, or -1 when the literal never ends. The terminator
 * is the first run of three consecutive quotes whose first quote is not
 * immediately preceded by a backslash: a `\"""` (backslash directly before
 * three quotes) is the one escape a raw string carries — the quote stands
 * alone and never closes — so the scanner steps over the backslash and its
 * quote and lets the run's remaining quotes speak for themselves.
 */
function rawStringEnd(text: string, open: number): number {
  const len = text.length;
  let pos = open + 3;
  while (pos < len) {
    const ch = text.charCodeAt(pos);
    if (ch === 92 && text.startsWith('"""', pos + 1)) {
      pos += 2; // the guard: its quote stays content, the run's rest re-scans
      continue;
    }
    if (ch === 34 && text.startsWith('"""', pos)) return pos + 3;
    pos++;
  }
  return -1;
}

/** True when every character of `line` is whitespace (a raw string's blank line). */
function isBlankLine(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const ch = line.charCodeAt(i);
    if (ch !== 32 && ch !== 9 && ch !== 13 && ch !== 11 && ch !== 12) return false;
  }
  return true;
}

/** One layout offense the raw-string value walk found, at an offset into the token text. */
export interface RawStringLayoutError {
  message: string;
  start: number;
  end: number;
}

/**
 * The parts of a lexed raw string token (`"""…"""`, delimiters included):
 * its decoded value and the layout offenses a well-formed literal must not
 * carry, each with its span inside the token text.
 *
 * The value law is the C#/Kotlin one. Every character between the delimiters
 * is taken verbatim — backslashes, `$`, every escape spelling, every line
 * terminator — except the one guard above (`\"""` for a `"""` inside, and the
 * same shape spelled before the closing delimiter so the value can end next
 * to a quote). A literal that spans lines (its content carries a newline)
 * starts on the line after the opening quotes: that first line must be blank
 * and is not part of the value. The closing `"""` sits on its own line, and
 * the whitespace it carries there is the indentation whitespace: stripped
 * from the start of every content line, required as a prefix of every line
 * that holds content, and matched against blank lines either way — a blank
 * line keeps whatever whitespace it carries beyond the indentation
 * whitespace and becomes empty when it carries only part of it. A literal
 * with no newline in its content is the single-line form: the exact
 * characters between the delimiters, with no indentation processing.
 */
export function rawStringParts(raw: string): { value: string; errors: RawStringLayoutError[] } {
  const errors: RawStringLayoutError[] = [];
  const limit = raw.length - 3; // the closing delimiter begins here
  // The guard-aware content walk. It mirrors `rawStringEnd`'s scan over the
  // token text, so a guard may read the closing delimiter's own quotes (the
  // value can end next to a quote: `"""abc\""""` is `abc"`).
  let decoded = "";
  let pos = 3;
  while (pos < limit) {
    const ch = raw.charCodeAt(pos);
    if (ch === 92 && raw.startsWith('"""', pos + 1)) {
      decoded += '"';
      pos += 2;
      continue;
    }
    if (ch === 34 && raw.startsWith('"""', pos)) break; // unreachable for a terminated token
    decoded += raw[pos]!;
    pos++;
  }
  // Source lines and their offsets (the decode only ever removes a guard's
  // backslash, so source and decoded content split into the same lines).
  const sourceContent = raw.slice(3, limit);
  const srcLines = sourceContent.split("\n");
  if (srcLines.length === 1) {
    return { value: decoded, errors }; // single-line form: no indentation processing
  }
  const srcOffsets: number[] = [];
  let offset = 3;
  for (const line of srcLines) {
    srcOffsets.push(offset);
    offset += line.length + 1;
  }
  const last = srcLines.length - 1;
  if (!isBlankLine(srcLines[0]!)) {
    errors.push({
      message:
        "a raw string that spans lines starts on the line after the opening '\"\"\"' — the opening line itself must be blank (whitespace alone); the text before its newline is not content",
      start: srcOffsets[0]!,
      end: srcOffsets[0]! + srcLines[0]!.length,
    });
  }
  const indent = srcLines[last]!;
  const decLines = decoded.split("\n");
  if (!isBlankLine(indent)) {
    errors.push({
      message:
        "the closing '\"\"\"' of a multi-line raw string sits on its own line — close on a fresh line (whitespace before it is allowed; that whitespace is the indentation stripped from every content line)",
      start: srcOffsets[last]!,
      end: srcOffsets[last]! + indent.length,
    });
    // Inert recovery: the closing line's text stays content, nothing is stripped.
    return { value: decLines.slice(1).join("\n"), errors };
  }
  // Every content line starts with the indentation whitespace; blank lines
  // may fall short of it but then must be a prefix of it (no mixed kinds).
  const valueLines: string[] = [];
  for (let i = 1; i < last; i++) {
    const line = decLines[i]!;
    if (line.startsWith(indent)) {
      valueLines.push(line.slice(indent.length));
      continue;
    }
    if (isBlankLine(line) && indent.startsWith(line)) {
      valueLines.push("");
      continue;
    }
    const at = srcOffsets[i]!;
    if (isBlankLine(line)) {
      errors.push({
        message:
          "a raw string blank line's whitespace fits neither inside nor around the closing line's indentation — indent it within the closing line's whitespace (keeping any excess), or leave it empty",
        start: at,
        end: at + srcLines[i]!.length,
      });
    } else {
      let diverge = 0;
      while (
        diverge < line.length &&
        diverge < indent.length &&
        line.charCodeAt(diverge) === indent.charCodeAt(diverge)
      ) {
        diverge++;
      }
      errors.push({
        message:
          "a raw string content line carries less indentation than the closing '\"\"\"' — every content line starts with the whitespace the closing line carries",
        start: at + diverge,
        end: at + Math.min(diverge + 1, srcLines[i]!.length),
      });
    }
    valueLines.push(line); // inert recovery: the line stays as written
  }
  return { value: valueLines.join("\n"), errors };
}

/**
 * The decoded value of a lexed raw string token (delimiters included): the
 * verbatim content under the C#/Kotlin indentation law, with the `\"""`
 * guard decoded. The lexer has already diagnosed every layout offense, so
 * this only has to recover inertly on broken input.
 */
export function rawStringLiteralValue(raw: string): string {
  return rawStringParts(raw).value;
}

/**
 * Index just past the `}` that closes an interpolation whose body starts at
 * `pos`, or -1 when it never closes. The body's own `{` is already consumed,
 * so the scan starts at depth 1: a `{` deepens the count, a `}` at depth 1
 * closes the interpolation and any deeper `}` belongs to the braces inside —
 * block, `if`, `match` and struct-literal bodies interpolate whole. String
 * and character literals and comments inside are skipped whole, so a brace
 * inside them never counts.
 */
function interpolationEnd(text: string, pos: number): number {
  const len = text.length;
  let depth = 1;
  while (pos < len) {
    const ch = text.charCodeAt(pos);
    if (ch === 125) {
      depth--;
      if (depth === 0) return pos + 1;
      pos++;
      continue;
    }
    if (ch === 123) {
      depth++;
      pos++;
      continue;
    }
    if (ch === 34) {
      // A `"""` here opens a raw string: skipped whole, so its braces and
      // quotes never count (the interpolation body may hold one as an
      // ordinary expression).
      if (text.startsWith('"""', pos)) {
        pos = rawStringEnd(text, pos);
        if (pos < 0) return -1;
        continue;
      }
      pos = stringEnd(text, pos);
      if (pos < 0) return -1;
      continue;
    }
    if (ch === 39) {
      pos++;
      while (pos < len && text.charCodeAt(pos) !== 39 && text.charCodeAt(pos) !== 10) {
        pos += text.charCodeAt(pos) === 92 ? 2 : 1;
      }
      if (pos >= len) return -1;
      pos++;
      continue;
    }
    if (ch === 47 && text.charCodeAt(pos + 1) === 47) {
      while (pos < len && text.charCodeAt(pos) !== 10) pos++;
      continue;
    }
    if (ch === 47 && text.charCodeAt(pos + 1) === 42) {
      pos += 2;
      while (pos < len && !(text.charCodeAt(pos) === 42 && text.charCodeAt(pos + 1) === 47)) pos++;
      if (pos >= len) return -1;
      pos += 2;
      continue;
    }
    pos++;
  }
  return -1;
}

/** One piece of a string token: literal text, or the source of an embedded expression. */
export interface InterpPiece {
  kind: "text" | "expr";
  /** Without the quotes, and without `${` and `}`. */
  text: string;
  /** Offset of `text` inside the token's text. */
  start: number;
}

/**
 * The `:` that starts a format spec inside an interpolation body, or -1 when
 * the body carries no spec. The scan mirrors `interpolationEnd`'s skipping:
 * nested braces deepen the count (a struct literal's `x: 1` sits inside its
 * own braces), and so do parentheses (a typed closure literal's parameter
 * colon — `fn(x: i32) -> i32 { x }` — sits inside its own parens), while
 * string and character literals and comments are skipped whole, so a colon
 * inside them never starts a spec. The FIRST colon at depth 0 is the spec
 * start — the expression grammar has no other top-level colon (`.` is the
 * path separator, so `json.parse(s).len():08` reads the spec where it
 * belongs), so every earlier spelling keeps working. The stray `.` pairs
 * the lexer refuses (E0010) never start a spec either.
 */
function specColon(text: string): number {
  const len = text.length;
  let depth = 0;
  let pos = 0;
  while (pos < len) {
    const ch = text.charCodeAt(pos);
    if (ch === 58 && depth === 0 && text.charCodeAt(pos + 1) !== 58 && (pos === 0 || text.charCodeAt(pos - 1) !== 58)) {
      return pos;
    }
    if (ch === 123 || ch === 40) {
      depth++;
      pos++;
      continue;
    }
    if (ch === 125 || ch === 41) {
      if (depth > 0) depth--;
      pos++;
      continue;
    }
    if (ch === 34) {
      if (text.startsWith('"""', pos)) {
        pos = rawStringEnd(text, pos);
        if (pos < 0) return -1;
        continue;
      }
      pos = stringEnd(text, pos);
      if (pos < 0) return -1;
      continue;
    }
    if (ch === 39) {
      pos++;
      while (pos < len && text.charCodeAt(pos) !== 39 && text.charCodeAt(pos) !== 10) {
        pos += text.charCodeAt(pos) === 92 ? 2 : 1;
      }
      if (pos >= len) return -1;
      pos++;
      continue;
    }
    if (ch === 47 && text.charCodeAt(pos + 1) === 47) {
      while (pos < len && text.charCodeAt(pos) !== 10) pos++;
      continue;
    }
    if (ch === 47 && text.charCodeAt(pos + 1) === 42) {
      pos += 2;
      while (pos < len && !(text.charCodeAt(pos) === 42 && text.charCodeAt(pos + 1) === 47)) pos++;
      if (pos >= len) return -1;
      pos += 2;
      continue;
    }
    pos++;
  }
  return -1;
}

/**
 * Split an interpolation body into its expression text and, when the body
 * carries one, its format spec: the text after the first top-level `:`.
 * Offsets are relative to the body's own start.
 */
export function splitInterpBody(
  text: string,
): { expr: string; spec: string | undefined; specStart: number } {
  const colon = specColon(text);
  if (colon < 0) return { expr: text, spec: undefined, specStart: -1 };
  return {
    expr: text.slice(0, colon),
    spec: text.slice(colon + 1),
    specStart: colon + 1,
  };
}

/**
 * Split the text of a string token (quotes included) into its literal text and
 * embedded expressions.
 */
export function splitInterpolation(raw: string): InterpPiece[] {
  const pieces: InterpPiece[] = [];
  const end = raw.length - 1; // the closing quote
  let textStart = 1;
  let pos = 1;
  while (pos < end) {
    const ch = raw.charCodeAt(pos);
    if (ch === 92) {
      pos += 2;
      continue;
    }
    if (ch === 36 && raw.charCodeAt(pos + 1) === 123) {
      if (pos > textStart) {
        pieces.push({ kind: "text", text: raw.slice(textStart, pos), start: textStart });
      }
      const bodyStart = pos + 2;
      const bodyEnd = interpolationEnd(raw, bodyStart);
      const close = bodyEnd < 0 ? end : bodyEnd - 1;
      pieces.push({ kind: "expr", text: raw.slice(bodyStart, close), start: bodyStart });
      pos = close + 1;
      textStart = pos;
      continue;
    }
    pos++;
  }
  if (textStart < end) {
    pieces.push({ kind: "text", text: raw.slice(textStart, end), start: textStart });
  }
  return pieces;
}

/**
 * Tokenize rho source text into a stream of tokens ending with `Eof`.
 * Comments are not tokens; when `onComment` is given it receives each one
 * in source order.
 *
 * `spanBase` moves every birthed span into the caller's coordinates: the
 * default 0 lexes a file in its own coordinates (every direct caller — the
 * formatter, the doc scanner, the highlighter, the single-file parse), and
 * a multi-module load hands the file's composite offset so a parse's spans
 * are BORN where the loader would otherwise walk them to after the fact
 * (one add per token at birth instead of a post-parse walk over every
 * node). `onComment` stays file-local by contract: its offsets slice THIS
 * source text (the doc-attach scan, the formatter's comment reconstruction),
 * never composite ones.
 */
export function tokenize(
  source: string,
  onComment?: (comment: CommentToken) => void,
  spanBase = 0,
): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  const len = source.length;
  /**
   * The span mint for this lex: both endpoints carry the span base, so the
   * result addresses the caller's coordinate space exactly as a post-parse
   * shift would have left it. Internal cursor arithmetic (`pos`, `start`,
   * the escape-error windows) stays in file-local coordinates — only the
   * mint adds the base.
   */
  const mint = (start: number, end: number): Span =>
    spanBase === 0 ? makeSpan(start, end) : makeSpan(start + spanBase, end + spanBase);
  let pos = 0;
  // A UTF-8 BOM (U+FEFF) at the very start of the file is an encoding mark,
  // not source text: editors add it silently, so it is skipped instead of
  // rejected. Anywhere else it stays an ordinary unexpected character.
  if (source.charCodeAt(0) === 0xfeff) {
    pos = 1;
  }
  /** Push a diagnostic, capping the list at MAX_DIAGNOSTICS. */
  let truncated = false;
  const pushDiag = (diag: Diagnostic): void => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) {
      truncated = true;
      return;
    }
    diagnostics.push(diag);
  };

  const peek = (offset = 0): number => {
    const idx = pos + offset;
    return idx < len ? source.charCodeAt(idx) : -1;
  };

  const skipWhitespaceAndComments = (): void => {
    while (pos < len) {
      // The per-character reads go straight at the source: the whitespace
      // run is the lexer's hottest loop and the closure call per character
      // costs more than the four comparisons it wraps (`charCodeAt` past
      // the end answers NaN, which fails every check below exactly the way
      // `peek`'s -1 sentinel does).
      const ch = source.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        pos++;
        continue;
      }
      // Line comment: // ...
      if (ch === 47 && source.charCodeAt(pos + 1) === 47) {
        const start = pos;
        pos += 2;
        while (pos < len && source.charCodeAt(pos) !== 10) {
          pos++;
        }
        onComment?.({ text: source.slice(start, pos), start, end: pos });
        continue;
      }
      // Nested block comment: /* ... */
      if (ch === 47 && source.charCodeAt(pos + 1) === 42) {
        const start = pos;
        pos += 2;
        let depth = 1;
        while (pos < len && depth > 0) {
          const c = source.charCodeAt(pos);
          if (c === 47 && source.charCodeAt(pos + 1) === 42) {
            depth++;
            pos += 2;
          } else if (c === 42 && source.charCodeAt(pos + 1) === 47) {
            depth--;
            pos += 2;
          } else {
            pos++;
          }
        }
        onComment?.({ text: source.slice(start, pos), start, end: pos });
        if (depth > 0) {
          pushDiag(
            makeError("unterminated block comment", mint(start, pos), "E0001"),
          );
        }
        continue;
      }
      break;
    }
  };

  const lexNumber = (): Token => {
    const start = pos;
    let isFloat = false;

    // `0x` / `0b` are radix prefixes only when real digits follow; `0byte`
    // must lex as `0` with the `byte` suffix, not as a broken binary literal.
    if (
      peek() === 48 &&
      (peek(1) === 120 || peek(1) === 88) &&
      (isHexDigit(peek(2)) || peek(2) === 95)
    ) {
      // Hexadecimal integer: 0x...
      pos += 2;
      let hexDigits = 0;
      while (pos < len) {
        const ch = peek();
        if (ch !== 95 && !isHexDigit(ch)) break;
        // Maximal munch at suffix boundaries: `byte`, `f32` and `f64` begin
        // with hex digits, so once the run holds a digit, a whole-word suffix
        // here ends the run — `0xFFbyte` is 0xFF with a suffix, while
        // `0xFFb`, `0xFFb8` and `0xffbeef` stay plain hex. Before the first
        // digit the run never cuts, so `0xf64` keeps spelling the hex number.
        if (hexDigits > 0 && ch !== 95 && numericSuffixAt(source, pos) !== null) {
          break;
        }
        if (ch !== 95) hexDigits++;
        pos++;
      }
      // A run of separators alone (`0x_`) is not digits: report the literal as
      // malformed instead of accepting a number with no digits.
      if (hexDigits === 0) {
        pushDiag(
          makeError("expected hexadecimal digits after '0x'", mint(start, pos), "E0002"),
        );
      }
    } else if (
      peek() === 48 &&
      (peek(1) === 98 || peek(1) === 66) &&
      (isDigit(peek(2)) || peek(2) === 95)
    ) {
      // Binary integer: 0b...
      pos += 2;
      let binDigits = 0;
      while (pos < len && (peek() === 48 || peek() === 49 || peek() === 95)) {
        if (peek() !== 95) binDigits++;
        pos++;
      }
      // Separator-only runs (`0b_`) are not digits: report the literal as
      // malformed instead of accepting a number with no digits.
      if (binDigits === 0) {
        pushDiag(
          makeError("expected binary digits after '0b'", mint(start, pos), "E0002"),
        );
      } else if (isDigit(peek())) {
        // A decimal digit after the digit run (`0b12`) would otherwise come
        // out as two juxtaposed literals and a confusing syntax error; swallow
        // the whole run and report the bad digit instead. The entry condition
        // still requires a 0/1/_ third character, so `0byte` stays `0` with a
        // suffix.
        const badDigit = source[pos]!;
        while (pos < len && (isDigit(peek()) || peek() === 95)) {
          pos++;
        }
        pushDiag(
          makeError(
            `invalid digit '${badDigit}' in binary literal`,
            mint(start, pos),
            "E0002",
          ),
        );
      }
    } else {
      // Decimal integer or float — the digit-run loops inline their
      // character class (the same hot-loop law the identifier scan spells).
      while (pos < len) {
        const c = source.charCodeAt(pos);
        if ((c >= 48 && c <= 57) || c === 95) {
          pos++;
          continue;
        }
        break;
      }
      // Fractional part: '.' followed by a digit
      if (peek() === 46 && isDigit(peek(1))) {
        isFloat = true;
        pos++; // consume '.'
        while (pos < len) {
          const c = source.charCodeAt(pos);
          if ((c >= 48 && c <= 57) || c === 95) {
            pos++;
            continue;
          }
          break;
        }
      }
      // Exponent part: e/E [+/-] digits
      if (peek() === 101 || peek() === 69) {
        isFloat = true;
        pos++;
        if (peek() === 43 || peek() === 45) {
          pos++;
        }
        let expDigits = 0;
        while (pos < len) {
          const c = source.charCodeAt(pos);
          if (c >= 48 && c <= 57) {
            expDigits++;
            pos++;
            continue;
          }
          if (c === 95) {
            pos++;
            continue;
          }
          break;
        }
        // Separator-only runs (`1e_`) are not digits: report the literal as
        // malformed instead of accepting an exponent with no digits.
        if (expDigits === 0) {
          pushDiag(
            makeError("expected exponent digits in float literal", mint(start, pos), "E0003"),
          );
        }
      }
    }

    // Optional numeric type suffix (e.g., i32, i64, u32, f32, f64, byte)
    if (isIdentStart(peek())) {
      const suffixStart = pos;
      while (pos < len) {
        const c = source.charCodeAt(pos);
        if (
          (c >= 97 && c <= 122) || // 'a'..'z'
          (c >= 48 && c <= 57) || // '0'..'9'
          (c >= 65 && c <= 90) || // 'A'..'Z'
          c === 95 // '_'
        ) {
          pos++;
          continue;
        }
        break;
      }
      const suffix = source.slice(suffixStart, pos);
      if (suffix === "f32" || suffix === "f64") {
        isFloat = true;
      } else if (
        suffix !== "i32" && suffix !== "i64" && suffix !== "u32" &&
        suffix !== "u64" && suffix !== "u16" && suffix !== "i8" &&
        suffix !== "i16" && suffix !== "byte"
      ) {
        // A radix prefix with no digits (`0x;`, `0xg`, `0b;`, either letter
        // case) reaches the suffix scan wearing the prefix letter as a
        // "suffix": the truth is the missing digits, so the radix voice
        // reports instead of naming a suffix the user never wrote. (`0byte`
        // is a real suffix and never enters the branch.)
        const isHexPrefix =
          (suffix[0] === "x" && source.startsWith("0x", start)) ||
          (suffix[0] === "X" && source.startsWith("0X", start));
        const isBinPrefix =
          (suffix[0] === "b" && source.startsWith("0b", start)) ||
          (suffix[0] === "B" && source.startsWith("0B", start));
        if (isHexPrefix) {
          pushDiag(
            makeError("expected hexadecimal digits after '0x'", mint(start, pos), "E0002"),
          );
        } else if (isBinPrefix) {
          pushDiag(
            makeError("expected binary digits after '0b'", mint(start, pos), "E0002"),
          );
        } else {
          pushDiag(
            makeError(
              `unknown numeric literal suffix '${suffix}'; numeric suffixes are i32, i64, u32, u64, u16, i8, i16, f32, f64 and byte`,
              mint(suffixStart, pos),
              "E0004",
            ),
          );
        }
      }
    }

    const span = mint(start, pos);
    return {
      kind: isFloat ? "FloatLit" : "IntLit",
      text: source.slice(start, pos),
      span,
    };
  };

  /**
   * Scan a `\u` escape: `\uXXXX` (exactly four hex digits) or `\u{...}`
   * (one to six hex digits). `pos` sits on the first character after the
   * `u`. Every malformed shape is a diagnostic whose span covers the escape
   * as far as it scanned; scanning recovers by leaving `pos` on the
   * character that broke the escape, so the rest of the literal still lexes.
   * The value law: the escape must name a Unicode SCALAR VALUE — surrogate
   * halves (U+D800..U+DFFF) and anything above U+10FFFF are compile errors,
   * not silent replacements.
   */
  const scanUnicodeEscape = (code: "E0005" | "E0007", literal: string): void => {
    const afterU = pos; // first character after the 'u'
    if (peek() === 123) {
      // \u{...}: one to six hex digits, value at most U+10FFFF.
      pos++;
      let digits = 0;
      let value = 0;
      while (pos < len && isHexDigit(peek())) {
        if (digits < 6) value = value * 16 + hexDigitValue(peek());
        digits++;
        pos++;
      }
      if (digits === 0) {
        pushDiag(
          makeError(
            `invalid unicode escape sequence in ${literal} literal: '\\u{}' has no hex digits`,
            mint(afterU - 2, Math.min(pos + 1, len)),
            code,
          ),
        );
        return;
      }
      if (peek() !== 125) {
        pushDiag(
          makeError(
            `unterminated '\\u{...}' escape in ${literal} literal`,
            mint(afterU - 2, pos),
            code,
          ),
        );
        return;
      }
      pos++; // consume '}'
      if (digits > 6 || value > 0x10ffff) {
        pushDiag(
          makeError(
            "unicode escape value out of range: '\\u{...}' must not exceed U+10FFFF",
            mint(afterU - 2, pos),
            code,
          ),
        );
      } else if (value >= 0xd800 && value <= 0xdfff) {
        pushDiag(
          makeError(
            "unicode escape names a surrogate half (U+D800..U+DFFF): string and character literals hold Unicode scalar values only",
            mint(afterU - 2, pos),
            code,
          ),
        );
      }
      return;
    }
    if (!isHexDigit(peek())) {
      pushDiag(
        makeError(
          `invalid unicode escape sequence in ${literal} literal: expected '\\uXXXX' or '\\u{...}'`,
          mint(afterU - 2, Math.min(pos + 1, len)),
          code,
        ),
      );
      return;
    }
    let seen = 0;
    while (seen < 4 && pos < len && isHexDigit(peek())) {
      seen++;
      pos++;
    }
    if (seen < 4) {
      pushDiag(
        makeError(
          `invalid unicode escape sequence in ${literal} literal: '\\u' needs exactly four hex digits`,
          mint(afterU - 2, Math.min(pos + 1, len)),
          code,
        ),
      );
    }
  };

  const lexString = (): Token => {
    const start = pos;
    pos++; // consume opening '"'
    let terminated = false;

    while (pos < len) {
      const ch = peek();
      if (ch === 34) {
        pos++;
        terminated = true;
        break;
      }
      if (ch === 36 && peek(1) === 123) {
        // Interpolation: only skipped here; the parser lexes its text again.
        const after = interpolationEnd(source, pos + 2);
        if (after < 0) break;
        pos = after;
        continue;
      }
      if (ch === 92) {
        // Escape sequence
        pos++;
        if (pos >= len) break;
        const esc = peek();
        if (
          esc === 110 || // n
          esc === 114 || // r
          esc === 116 || // t
          esc === 92 || // \
          esc === 34 || // "
          esc === 39 || // '
          esc === 48 || // 0
          esc === 36 // $
        ) {
          pos++;
        } else if (esc === 120) {
          // \xNN: exactly two hex digits, and the value is ASCII only
          // (00-7F) — a byte spelling never silently means a code point.
          // The pointed fix names both spellings: '\uNNNN' for the scalar,
          // a bytes literal b"..." for the raw byte.
          pos++;
          if (isHexDigit(peek()) && isHexDigit(peek(1))) {
            const value = hexDigitValue(peek()) * 16 + hexDigitValue(peek(1));
            pos += 2;
            if (value >= 0x80) {
              const digits = source.slice(pos - 2, pos);
              pushDiag(
                makeError(
                  `hex escape '\\x${digits}' is out of range: string escapes are ASCII (00-7F), and '\\x' never spells a code point — write '\\u00${digits}' for U+00${digits.toUpperCase()}, or a bytes literal b"\\x${digits}" for the raw byte`,
                  mint(pos - 4, pos),
                  "E0005",
                ),
              );
            }
          } else {
            pushDiag(
              makeError("invalid hex escape sequence in string literal", mint(pos - 2, Math.min(pos + 2, len)), "E0005"),
            );
          }
        } else if (esc === 117) {
          // \uXXXX or \u{...}
          pos++;
          scanUnicodeEscape("E0005", "string");
        } else {
          pushDiag(
            makeError(`unknown escape sequence '\\${source[pos] ?? ""}'`, mint(pos - 1, pos + 1), "E0005"),
          );
          pos++;
        }
      } else if (ch === 10) {
        break;
      } else {
        pos++;
      }
    }

    if (!terminated) {
      pushDiag(
        makeError("unterminated string literal", mint(start, pos), "E0006"),
      );
    }

    const span = mint(start, pos);
    return { kind: "StringLit", text: source.slice(start, pos), span };
  };

  /**
   * Scan a raw triple-quoted string `"""…"""`: verbatim content, lines kept,
   * no escapes decoded and no interpolation — the C#/Kotlin raw law, with
   * the one exception that a `"""` inside is written `\"""` (so a raw string
   * can end next to a quote). The token's text is the exact source slice;
   * `rawStringParts` computes the value and the layout diagnostics.
   */
  const lexRawString = (): Token => {
    const start = pos;
    pos += 3; // consume the opening '"""'
    let terminated = false;
    while (pos < len) {
      const ch = peek();
      if (ch === 34) {
        if (peek(1) === 34 && peek(2) === 34) {
          pos += 3;
          terminated = true;
          break;
        }
        pos++;
        continue;
      }
      if (ch === 92 && peek(1) === 34 && peek(2) === 34 && peek(3) === 34) {
        pos += 2; // the guard: its quote stays content, the run's rest re-scans
        continue;
      }
      pos++;
    }
    if (!terminated) {
      pushDiag(
        makeError("unterminated raw string literal", mint(start, pos), "E0006"),
      );
    } else {
      const text = source.slice(start, pos);
      for (const layoutError of rawStringParts(text).errors) {
        pushDiag(
          makeError(
            layoutError.message,
            mint(start + layoutError.start, start + layoutError.end),
            "E0011",
          ),
        );
      }
    }
    const span = mint(start, pos);
    return { kind: "RawStringLit", text: source.slice(start, pos), span };
  };

  /**
   * Scan a bytes literal `b"..."`: raw content bytes, never text. The escape
   * set is the string literal's byte-flavored subset — `\xNN` (any byte value
   * 00-FF, the spell that justifies the literal), `\\`, `\"`, `\n`, `\t`,
   * `\r`, `\0` — while `\u` and `${...}` interpolation have no meaning here:
   * bytes are not text, so a bytes literal carries no interpolations and no
   * Unicode escapes. `b` must sit directly against the quote (`b"x"`, not
   * `b "x"` — the spaced form is the identifier `b` beside a string).
   */
  const lexBytes = (): Token => {
    const start = pos;
    pos += 2; // consume 'b' and the opening '"'
    let terminated = false;

    while (pos < len) {
      const ch = peek();
      if (ch === 34) {
        pos++;
        terminated = true;
        break;
      }
      if (ch === 92) {
        pos++;
        if (pos >= len) break;
        const esc = peek();
        if (
          esc === 110 || // n
          esc === 114 || // r
          esc === 116 || // t
          esc === 92 || // \
          esc === 34 || // "
          esc === 48 // 0
        ) {
          pos++;
        } else if (esc === 120) {
          // \xNN: exactly two hex digits, any byte value 00-FF.
          pos++;
          if (isHexDigit(peek()) && isHexDigit(peek(1))) {
            pos += 2;
          } else {
            pushDiag(
              makeError("invalid hex escape sequence in bytes literal", mint(pos - 2, Math.min(pos + 2, len)), "E0005"),
            );
          }
        } else {
          pushDiag(
            makeError(
              `unknown escape sequence '\\${source[pos] ?? ""}' in bytes literal; bytes literals support \\xNN, \\\\, \\", \\n, \\t, \\r and \\0`,
              mint(pos - 1, pos + 1),
              "E0005",
            ),
          );
          pos++;
        }
      } else if (ch === 10) {
        break;
      } else {
        pos++;
      }
    }

    if (!terminated) {
      pushDiag(
        makeError("unterminated bytes literal", mint(start, pos), "E0006"),
      );
    }

    const span = mint(start, pos);
    return { kind: "BytesLit", text: source.slice(start, pos), span };
  };

  const lexChar = (): Token => {
    const start = pos;
    pos++; // consume opening '\''
    let terminated = false;

    if (pos < len && peek() === 92) {
      pos++;
      if (pos < len) {
        const esc = peek();
        if (esc === 120 && isHexDigit(peek(1)) && isHexDigit(peek(2))) {
          pos += 3;
        } else if (esc === 120) {
          // `\x` without two hex digits: same report the string lexer gives.
          pushDiag(
            makeError("invalid hex escape sequence in character literal", mint(pos - 2, Math.min(pos + 2, len)), "E0007"),
          );
          pos++;
        } else if (esc === 117) {
          // \uXXXX or \u{...}: same shapes the string lexer accepts.
          pos++;
          scanUnicodeEscape("E0007", "character");
        } else if (
          esc === 110 || // n
          esc === 114 || // r
          esc === 116 || // t
          esc === 92 || // \
          esc === 34 || // "
          esc === 39 || // '
          esc === 48 || // 0
          esc === 36 // $
        ) {
          pos++;
        } else {
          // Character literals understand the same escape set as strings, so
          // an unknown escape is the same error, and the raw character is
          // kept as the recovery value.
          pushDiag(
            makeError(`unknown escape sequence '\\${source[pos] ?? ""}'`, mint(pos - 1, pos + 1), "E0007"),
          );
          pos++;
        }
      }
    } else if (pos < len && peek() !== 39 && peek() !== 10) {
      // Advance by full Unicode code point
      const cp = source.codePointAt(pos);
      pos += cp !== undefined && cp > 0xffff ? 2 : 1;
    }

    if (pos < len && peek() === 39) {
      pos++;
      terminated = true;
    } else {
      // Consume until closing quote or newline for recovery
      while (pos < len && peek() !== 39 && peek() !== 10) {
        pos++;
      }
      if (pos < len && peek() === 39) {
        pos++;
        pushDiag(
          makeError("character literal may only contain a single character", mint(start, pos), "E0007"),
        );
        terminated = true;
      }
    }

    if (!terminated) {
      pushDiag(
        makeError("unterminated character literal", mint(start, pos), "E0007"),
      );
    } else if (pos - start === 2) {
      pushDiag(
        makeError("empty character literal", mint(start, pos), "E0007"),
      );
    }

    const span = mint(start, pos);
    return { kind: "CharLit", text: source.slice(start, pos), span };
  };

  while (true) {
    skipWhitespaceAndComments();
    if (pos >= len) {
      tokens.push({ kind: "Eof", text: "", span: mint(pos, pos) });
      break;
    }

    const start = pos;
    const ch = peek();

    // Identifiers and keywords — except the `b` that opens a bytes literal,
    // which must sit directly against the opening quote. A `b` against three
    // quotes is not a bytes spelling: bytes literals carry no raw form, so
    // `b"""…"""` lexes as the identifier `b` beside a raw string.
    if (ch === 98 && peek(1) === 34 && !(peek(2) === 34 && peek(3) === 34)) {
      tokens.push(lexBytes());
      continue;
    }
    if (isIdentStart(ch)) {
      pos++;
      // The identifier body is the lexer's per-character hot loop: the
      // character classes are inlined here (`charCodeAt` past the end
      // answers NaN, which fails each range the way `peek`'s -1 does) and
      // the arms sit in the frequency order rho identifiers read at.
      while (pos < len) {
        const c = source.charCodeAt(pos);
        if (
          (c >= 97 && c <= 122) || // 'a'..'z'
          (c >= 48 && c <= 57) || // '0'..'9'
          (c >= 65 && c <= 90) || // 'A'..'Z'
          c === 95 // '_'
        ) {
          pos++;
          continue;
        }
        break;
      }
      const text = source.slice(start, pos);
      const kw = KEYWORDS[text];
      tokens.push({
        kind: kw ?? "Ident",
        text,
        span: mint(start, pos),
      });
      continue;
    }

    // Numeric literals
    if (isDigit(ch)) {
      tokens.push(lexNumber());
      continue;
    }

    // String literal — the triple-quote opening delimiter lexes a raw string
    if (ch === 34) {
      if (peek(1) === 34 && peek(2) === 34) {
        tokens.push(lexRawString());
        continue;
      }
      tokens.push(lexString());
      continue;
    }

    // Char literal
    if (ch === 39) {
      tokens.push(lexChar());
      continue;
    }

    // Operators & punctuation
    const next = peek(1);
    const pushOp = (kind: TokenKind, width: number): void => {
      pos += width;
      tokens.push({
        kind,
        text: source.slice(start, pos),
        span: mint(start, pos),
      });
    };

    switch (ch) {
      case 43: // '+'
        if (next === 61) pushOp("PlusEq", 2);
        else pushOp("Plus", 1);
        break;
      case 45: // '-'
        if (next === 62) pushOp("Arrow", 2);
        else if (next === 61) pushOp("MinusEq", 2);
        else pushOp("Minus", 1);
        break;
      case 42: // '*'
        if (next === 61) pushOp("StarEq", 2);
        else pushOp("Star", 1);
        break;
      case 47: // '/'
        if (next === 61) pushOp("SlashEq", 2);
        else pushOp("Slash", 1);
        break;
      case 37: // '%'
        if (next === 61) pushOp("PercentEq", 2);
        else pushOp("Percent", 1);
        break;
      case 61: // '='
        if (next === 61) pushOp("EqEq", 2);
        else if (next === 62) pushOp("FatArrow", 2);
        else pushOp("Eq", 1);
        break;
      case 33: // '!'
        if (next === 61) pushOp("BangEq", 2);
        else pushOp("Bang", 1);
        break;
      case 60: // '<'
        // Maximal munch: '<<=' wins over '<<' wins over '<=' wins over '<'.
        if (next === 60 && peek(2) === 61) pushOp("ShlEq", 3);
        else if (next === 60) pushOp("Shl", 2);
        else if (next === 61) pushOp("LtEq", 2);
        else pushOp("Lt", 1);
        break;
      case 62: // '>'
        // Maximal munch: '>>=' wins over '>>' wins over '>=' wins over '>'.
        if (next === 62 && peek(2) === 61) pushOp("ShrEq", 3);
        else if (next === 62) pushOp("Shr", 2);
        else if (next === 61) pushOp("GtEq", 2);
        else pushOp("Gt", 1);
        break;
      case 38: // '&'
        // '&&' must win over '&' and '&='.
        if (next === 38) pushOp("AmpAmp", 2);
        else if (next === 61) pushOp("AmpEq", 2);
        else pushOp("Amp", 1);
        break;
      case 124: // '|'
        // '||' must win over '|' and '|='.
        if (next === 124) pushOp("PipePipe", 2);
        else if (next === 61) pushOp("PipeEq", 2);
        else pushOp("Pipe", 1);
        break;
      case 64: // '@' — the at-binding of a pattern (`Some(v @ 1..=9)`).
        pushOp("At", 1);
        break;
      case 94: // '^'
        if (next === 61) pushOp("CaretEq", 2);
        else pushOp("Caret", 1);
        break;
      case 58: // ':'
        // `.` is the one path separator (`json.parse`, `Result.Ok`); a `.`
        // pair names no token — the pointed E0010 names the fix and the pair
        // rides one Invalid token so parsing resumes after it.
        if (next === 58) {
          pushDiag(
            makeError(
              "a double colon is not a rho path separator — write '.' instead (json.parse, Result.Ok, f64.fromBits)",
              mint(start, start + 2),
              "E0010",
            ),
          );
          tokens.push({ kind: "Invalid", text: source.slice(pos, pos + 2), span: mint(start, start + 2) });
          pos += 2;
          break;
        }
        pushOp("Colon", 1);
        break;
      case 46: // '.'
        // '..=' and '..' before '.': maximal munch, so `1..5` lexes as
        // IntLit(1), DotDot, IntLit(5) and never as a float. Three dots are
        // the variadic marker (`rest: T...` on a parameter, `xs...` on a call
        // argument) — the Ellipsis token wins over the range pair.
        if (next === 46) {
          if (peek(2) === 46) pushOp("Ellipsis", 3);
          else if (peek(2) === 61) pushOp("DotDotEq", 3);
          else pushOp("DotDot", 2);
        } else {
          pushOp("Dot", 1);
        }
        break;
      case 44: // ','
        pushOp("Comma", 1);
        break;
      case 63: // '?'
        pushOp("Question", 1);
        break;
      case 35: // '#'
        // The attribute marker: `#[...]` on an item, `#![...]` at the top of
        // a module. The parser reads the form; the lexer only tokenizes.
        pushOp("Hash", 1);
        break;
      case 59: // ';'
        pushOp("Semi", 1);
        break;
      case 40: // '('
        pushOp("LParen", 1);
        break;
      case 41: // ')'
        pushOp("RParen", 1);
        break;
      case 123: // '{'
        pushOp("LBrace", 1);
        break;
      case 125: // '}'
        pushOp("RBrace", 1);
        break;
      case 91: // '['
        pushOp("LBracket", 1);
        break;
      case 93: // ']'
        pushOp("RBracket", 1);
        break;
      default: {
        // One source character is one report: an astral character is a single
        // code point, so it advances both UTF-16 units and the message names
        // the whole character — the same law the character-literal scanner
        // applies above.
        const cp = source.codePointAt(pos)!;
        const badChar = String.fromCodePoint(cp);
        pos += cp > 0xffff ? 2 : 1;
        pushDiag(
          makeError(`unexpected character '${visibleText(badChar)}'`, mint(start, pos), "E0009"),
        );
        tokens.push({ kind: "Invalid", text: badChar, span: mint(start, pos) });
        break;
      }
    }
  }

  if (truncated) {
    // The note's span rides the span base too: a post-parse shift would
    // have moved the (0,0) birth to (base, base), so the born-composite lex
    // mints it there directly.
    const note = diagnosticLimitNote();
    note.start += spanBase;
    note.end += spanBase;
    diagnostics.push(note);
  }
  return { tokens, diagnostics };
}

/**
 * Unescape the text between the quotes of a string literal.
 */
export function unescapeStringText(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      i++;
      const esc = inner[i];
      switch (esc) {
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "\\":
          out += "\\";
          break;
        case '"':
          out += '"';
          break;
        case "'":
          out += "'";
          break;
        case "0":
          out += "\0";
          break;
        case "$":
          out += "$";
          break;
        case "x": {
          const hex = inner.slice(i + 1, i + 3);
          const code = Number.parseInt(hex, 16);
          if (!Number.isNaN(code)) {
            out += String.fromCharCode(code);
            i += 2;
          }
          break;
        }
        case "u": {
          // \uXXXX (four hex digits) or \u{...} (one to six hex digits).
          // The scanner already diagnosed every malformed shape and every
          // value that is not a Unicode scalar value, so this only has to
          // recover inertly: a valid escape expands, anything else passes
          // through verbatim so the raw text stays visible.
          if (inner[i + 1] === "{") {
            const close = inner.indexOf("}", i + 2);
            if (close !== -1) {
              const hex = inner.slice(i + 2, close);
              const cp = /^[0-9a-fA-F]{1,6}$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
              if (!Number.isNaN(cp) && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
                out += String.fromCodePoint(cp);
                i = close;
              }
            }
            break;
          }
          const hex = inner.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            const cp = Number.parseInt(hex, 16);
            out += cp >= 0xd800 && cp <= 0xdfff ? "\u{FFFD}" : String.fromCharCode(cp);
            i += 4;
          }
          break;
        }
        default:
          out += esc ?? "";
          break;
      }
    } else {
      out += ch ?? "";
    }
  }
  return out;
}

/**
 * Unescape the contents of a lexed StringLit token (including surrounding quotes).
 */
export function unescapeStringLiteral(raw: string): string {
  const inner = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  return unescapeStringText(inner);
}

/**
 * Unescape a lexed CharLit token into its Unicode scalar code point.
 */
export function unescapeCharLiteral(raw: string): number {
  const inner = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : raw;
  return unescapeStringText(inner).codePointAt(0) ?? 0;
}

/**
 * Unescape a lexed BytesLit token (including the `b` prefix and surrounding
 * quotes) into its content bytes. The scanner already diagnosed every
 * malformed escape, so recovery is inert: a valid escape expands to its byte,
 * anything malformed passes through its raw characters' low bytes so the
 * literal's shape stays visible.
 */
export function unescapeBytesLiteral(raw: string): number[] {
  const inner = raw.startsWith('b"') && raw.endsWith('"') ? raw.slice(2, -1) : raw;
  const out: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      i++;
      const esc = inner[i];
      switch (esc) {
        case "n":
          out.push(0x0a);
          break;
        case "r":
          out.push(0x0d);
          break;
        case "t":
          out.push(0x09);
          break;
        case "\\":
          out.push(0x5c);
          break;
        case '"':
          out.push(0x22);
          break;
        case "0":
          out.push(0x00);
          break;
        case "x": {
          const hex = inner.slice(i + 1, i + 3);
          const value = /^[0-9a-fA-F]{2}$/.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
          if (!Number.isNaN(value)) {
            out.push(value & 0xff);
            i += 2;
          }
          break;
        }
        default:
          // Unknown escape: the scanner diagnosed it; keep the raw characters.
          out.push(inner.charCodeAt(i - 1) & 0xff, (esc ?? "").charCodeAt(0) & 0xff);
          break;
      }
    } else {
      // A non-ASCII character in a bytes literal would silently multibyte —
      // but the source text here is whatever sat between the quotes; each
      // UTF-16 code unit rides its low byte and the scanner's own law above
      // keeps well-formed literals to ASCII anyway.
      out.push((ch ?? "").charCodeAt(0) & 0xff);
    }
  }
  return out;
}

/**
 * List every comment in `source` in source order.
 * Comment-looking text inside string and character literals is not a comment.
 */
export function scanComments(source: string): CommentToken[] {
  const comments: CommentToken[] = [];
  tokenize(source, (comment) => {
    comments.push(comment);
  });
  return comments;
}
