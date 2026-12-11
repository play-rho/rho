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

/** A lowercase identifier directly before one of these is a call. */
const CALL_FOLLOWS: ReadonlySet<string> = new Set(["LParen"]);

/**
 * CSS class of a token. `undefined` leaves the text in the default color.
 * The classes are styled by the `tok-*` rules of the website stylesheet.
 */
function classOf(kind: string, text: string, nextKind: string | undefined): string | undefined {
  if (kind === "IntLit" || kind === "FloatLit") return "n";
  if (kind === "StringLit" || kind === "CharLit") return "s";
  if (kind === "True" || kind === "False") return "b";
  if (kind === "Ident") {
    if (BUILTIN_TYPES.has(text)) return "t";
    if (text === "self") return "k";
    if (/^[A-Z]/.test(text)) return "t";
    if (nextKind !== undefined && CALL_FOLLOWS.has(nextKind)) return "f";
    return undefined;
  }
  if (DECLARATION_KEYWORDS.has(kind)) return "k";
  if (CONTROL_KEYWORDS.has(kind)) return "c";
  return undefined;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (ch) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : "&gt;",
  );
}

/**
 * Wrap every token and comment of `source` in a syntax-highlighting span.
 * The text itself is reproduced exactly (HTML-escaped), so stripping the
 * tags gives back the source. Uses the compiler's own lexer, so the coloring
 * can never disagree with the language.
 */
export function highlightToHtml(api: CompilerApi, source: string): string {
  interface Piece {
    start: number;
    end: number;
    cls?: string;
  }

  const tokens = api.tokenize(source).tokens;
  const pieces: Piece[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    // `Eof` and `Invalid` cover no source of their own: the gap text keeps them.
    if (token.kind === "Eof" || token.kind === "Invalid") continue;
    const cls = classOf(token.kind, token.text, tokens[i + 1]?.kind);
    pieces.push(
      cls === undefined
        ? { start: token.span.start, end: token.span.end }
        : { start: token.span.start, end: token.span.end, cls },
    );
  }
  for (const comment of api.scanComments(source)) {
    pieces.push({ start: comment.start, end: comment.end, cls: "m" });
  }
  pieces.sort((a, b) => a.start - b.start);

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
