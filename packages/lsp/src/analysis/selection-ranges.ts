/**
 * Selection ranges: the AST-span chain each cursor position expands
 * through (`selectionRangesAt`).
 */

import type { Span } from "./compiler-types.js";
import {
  positionToOffset,
  spanToRange,
  type AnalysisDoc,
  type LspPosition,
  type LspRange,
} from "./doc.js";
import { findTokenAtOffset } from "./locals.js";

// ---------------------------------------------------------------------------
// Selection Ranges
// ---------------------------------------------------------------------------

/** LSP `SelectionRange`: the range plus the range it sits in. */
export interface SelectionRangeEntry {
  range: LspRange;
  parent?: SelectionRangeEntry;
}

/**
 * Every AST node's span, collected by a structural walk (declarations,
 * statements, expressions, patterns, type expressions — every node carrying
 * `kind` and a `span`). The selection spine is built from these.
 */
function collectNodeSpans(items: unknown, out: Span[]): void {
  if (Array.isArray(items)) {
    for (const item of items) collectNodeSpans(item, out);
    return;
  }
  if (items === null || typeof items !== "object") return;
  const node = items as Record<string, unknown>;
  if (
    typeof node.kind === "string" &&
    typeof node.span === "object" &&
    node.span !== null &&
    typeof (node.span as Span).start === "number" &&
    typeof (node.span as Span).end === "number"
  ) {
    out.push(node.span as Span);
  }
  for (const child of Object.values(node)) collectNodeSpans(child, out);
}

/**
 * One selection range chain per position: the token under it, then every AST
 * node containing it (each strictly containing the last), up to the whole
 * document. Positions answer in order.
 */
export function selectionRangesAt(doc: AnalysisDoc, positions: LspPosition[]): SelectionRangeEntry[] {
  const spans: Span[] = [];
  collectNodeSpans(doc.module.items, spans);
  spans.push({ start: 0, end: doc.text.length });

  return positions.map((position) => {
    const offset = positionToOffset(doc.text, position);
    // Innermost first: the token under the caret, then enclosing nodes.
    const chain: Span[] = [];
    const token = findTokenAtOffset(doc.tokens, doc.text, offset);
    if (token !== undefined && token.kind !== "Eof") chain.push(token.span);
    const containing = spans
      .filter((span) => span.start <= offset && offset <= span.end)
      .sort((a, b) => a.start - b.start || b.end - a.end);
    for (let i = containing.length; i-- > 0; ) {
      const span = containing[i]!;
      const last = chain[chain.length - 1];
      if (
        last === undefined ||
        (span.start <= last.start && span.end >= last.end && (span.start < last.start || span.end > last.end))
      ) {
        chain.push(span);
      }
    }
    // Link outward: walk outermost-inward so the innermost entry the caller
    // receives carries a parent chain to every enclosing range.
    let entry: SelectionRangeEntry | undefined;
    for (let i = chain.length; i-- > 0; ) {
      const span = chain[i]!;
      entry = { range: spanToRange(doc.text, span), ...(entry !== undefined ? { parent: entry } : {}) };
    }
    return entry ?? { range: { start: position, end: position } };
  });
}
