/**
 * The prose guard for completion requests: a request whose offset sits inside
 * a line comment, a block comment or a string literal's text completes to
 * NOTHING — `completionsAt`'s walk-back over identifier characters would pick
 * up the prose and pop the whole keyword and identifier list. A string's
 * `${...}` interpolation parts are code, not prose: the token stream folds the
 * whole literal into one StringLit token, so the parts are found by splitting
 * the token's text, and a request inside a part (its `${` and `}` edges
 * included) passes through to the normal completion paths. An extern
 * declaration's module string is the one other exception: its content is the
 * wasm import module — a name the document's externs enumerate, which
 * `completionsAt` completes natively — not prose.
 *
 * This lives beside the protocol handlers rather than inside analysis.ts so
 * the playground's bundle — which ships analysis.ts — pays not a byte for it;
 * the server layer already has the compiler's splitter in scope, and only the
 * LSP server (not the playground's editor source) routes its completion
 * requests through here.
 */
import { splitInterpolation } from "@play-rho/compiler";
import {
  externModulePrefixAt,
  findTokenAtOffset,
  importPathPrefixAt,
  positionToOffset,
  type AnalysisDoc,
  type LspPosition,
} from "./analysis/index.js";

export function completionRequestInProse(
  doc: AnalysisDoc,
  position: LspPosition,
): boolean {
  const offset = positionToOffset(doc.text, position);
  // Strictly inside a comment; typing in a comment keeps extending it, so the
  // end boundary counts too (the keystroke-by-keystroke case lands there).
  for (const comment of doc.comments) {
    if (offset > comment.start && offset <= comment.end) {
      return true;
    }
  }
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token === undefined || token.kind !== "StringLit") {
    return false;
  }
  // An extern header's module string: a name position, not prose.
  if (externModulePrefixAt(doc, offset) !== undefined) {
    return false;
  }
  // An import declaration's path string: the same kind of name position,
  // completed with the std units and the sibling files the build resolves.
  if (importPathPrefixAt(doc, offset) !== undefined) {
    return false;
  }
  for (const piece of splitInterpolation(token.text)) {
    const start = token.span.start + piece.start;
    if (piece.kind === "expr" && offset >= start && offset <= start + piece.text.length) {
      return false; // inside an interpolation part: code, complete normally
    }
  }
  return true; // in the string's literal text
}
