import type { CompilerApi } from "./api.js";

/** Built-in type names, highlighted as types wherever they appear. */
const BUILTIN_TYPES: ReadonlySet<string> = new Set([
  "i32",
  "i64",
  "f32",
  "f64",
  "bool",
  "byte",
  "char",
  "string",
  "unit",
  "weak",
  "Option",
  "Result",
  "Array",
  "Map",
  "Set",
  "Bytes",
]);

const DECLARATION_KEYWORDS: ReadonlySet<string> = new Set([
  "Fn",
  "Let",
  "Mut",
  "Struct",
  "Enum",
  "Trait",
  "Impl",
  "Pub",
  "Import",
  "Const",
  "Derive",
]);

const CONTROL_KEYWORDS: ReadonlySet<string> = new Set([
  "Match",
  "If",
  "Else",
  "While",
  "Return",
  "Break",
  "Continue",
  "For",
]);

// The reserved words: lexer keywords whose constructs are not wired yet —
// the editor colors them like keywords, so the page shows the word as taken.
// `ext` is not among them: the extension block's word is wired, and it reads
// as a contextual keyword at item position (`ext Pt { ... }`), an ordinary
// identifier everywhere else — the same law `value struct` spells.
const RESERVED_KEYWORDS: ReadonlySet<string> = new Set([
  "Derive",
  "Defer",
  "Async",
  "Await",
]);

/** A lowercase identifier directly before one of these is a call. */
const CALL_FOLLOWS: ReadonlySet<string> = new Set(["LParen"]);

/**
 * CSS class of a token. `undefined` leaves the text in the default color.
 * The classes are styled by the `tok-*` rules of the website stylesheet.
 */
function classOf(kind: string, text: string, nextKind: string | undefined): string | undefined {
  if (kind === "IntLit" || kind === "FloatLit") return "n";
  if (kind === "StringLit" || kind === "RawStringLit" || kind === "CharLit") return "s";
  if (kind === "True" || kind === "False") return "b";
  if (kind === "Ident") {
    if (BUILTIN_TYPES.has(text)) return "t";
    if (text === "self") return "k";
    // The contextual `type` of an associated member (`type Item;` in a trait
    // body, `type Item = ...;` in an impl): the lexer's identifier, the
    // parser's keyword — the Ident that follows is the member's name.
    if (text === "type" && nextKind === "Ident") return "k";
    if (/^[A-Z]/.test(text)) return "t";
    if (nextKind !== undefined && CALL_FOLLOWS.has(nextKind)) return "f";
    return undefined;
  }
  if (DECLARATION_KEYWORDS.has(kind)) return "k";
  if (CONTROL_KEYWORDS.has(kind)) return "c";
  if (RESERVED_KEYWORDS.has(kind)) return "k";
  return undefined;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (ch) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : "&gt;",
  );
}

/** One colored range of the source: a half-open span with a token class. */
export interface TokenSpan {
  start: number;
  end: number;
  /** A `tok-*` class suffix ("k", "t", "s", …), or undefined for plain text. */
  cls?: string;
}

/**
 * The tokens and comments of `source` as sorted, non-overlapping spans, with
 * the CSS class each one gets. Uses the compiler's own lexer, so the coloring
 * can never disagree with the language. Both the HTML highlighter and the
 * CodeMirror editor's decorations are built on this, so they always agree.
 */
export function tokenSpansOf(api: CompilerApi, source: string): TokenSpan[] {
  const tokens = api.tokenize(source).tokens;
  const spans: TokenSpan[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    // `Eof` and `Invalid` cover no source of their own: the gap text keeps them.
    if (token.kind === "Eof" || token.kind === "Invalid") continue;
    const cls = classOf(token.kind, token.text, tokens[i + 1]?.kind);
    spans.push(
      cls === undefined
        ? { start: token.span.start, end: token.span.end }
        : { start: token.span.start, end: token.span.end, cls },
    );
  }
  for (const comment of api.scanComments(source)) {
    spans.push({ start: comment.start, end: comment.end, cls: "m" });
  }
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

/**
 * Wrap every token and comment of `source` in a syntax-highlighting span.
 * The text itself is reproduced exactly (HTML-escaped), so stripping the
 * tags gives back the source.
 */
export function highlightToHtml(api: CompilerApi, source: string): string {
  const pieces = tokenSpansOf(api, source);
  let html = "";
  let cursor = 0;
  for (const piece of pieces) {
    if (piece.start < cursor) continue; // never happens; keeps overlapping input harmless
    html += escapeHtml(source.slice(cursor, piece.start));
    const text = escapeHtml(source.slice(piece.start, piece.end));
    html += piece.cls === undefined ? text : `<span class="tok-${piece.cls}">${text}</span>`;
    cursor = piece.end;
  }
  return html + escapeHtml(source.slice(cursor));
}
