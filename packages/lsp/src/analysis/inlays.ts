/**
 * Inlay hints: the let-binding type hints (`inlayHintsOf`).
 */

import type { AssignStmt, BlockExpr, Expr, ExprStmt, FnDecl, ForStmt, IfExpr, ImplDecl, LetStmt, Module } from "./compiler-types.js";
import { formatRhoType, spanToRange, type AnalysisDoc, type LspRange } from "./doc.js";

// ---------------------------------------------------------------------------
// Inlay Hints
// ---------------------------------------------------------------------------

/** LSP InlayHintKind: the Type kind (a `: T` label after a binding's name). */
export const INLAY_HINT_KIND_TYPE = 1;

/** One editor hint printed into the source's gaps: a position, a label, a kind. */
export interface InlayHint {
  /** 0-based line. */
  line: number;
  /** 0-based UTF-16 column. */
  character: number;
  /** The hint's text, spelled the way the source would write it (`: i32`). */
  label: string;
  /** Index per LSP's InlayHintKind (1 = Type). */
  kind: number;
  /** Whether a space goes before the label (true for the parameter-name shape `name:`). */
  paddingLeft: boolean;
  /** Whether a space goes after the label. */
  paddingRight: boolean;
}

/** LSP InlayHintParams: the document and the range the editor asks about. */
export interface InlayHintParams {
  textDocument: { uri: string };
  range?: LspRange;
}

/**
 * The inferred-type hints over the document's `let` bindings: every plain
 * `let x = init;` without a written annotation gets `: T` printed after the
 * binding's name — the type the checker's own `typeOf`/`localTypes` tables
 * resolved, never a guess. Annotated lets, deferred declarations and
 * destructurings already carry their shape in the source; error-typed
 * initializers (a broken program) stay silent — hints never lie over a
 * program the checker could not resolve. Textedit-free: the hint is a
 * decoration, the source keeps every byte of it.
 */
export function inlayHintsOf(doc: AnalysisDoc, params?: InlayHintParams): InlayHint[] {
  const analysis = doc.analysis;
  if (analysis === undefined) return [];
  const hints: InlayHint[] = [];
  collectInlayHints(doc.module, doc, hints);
  // A resolved analysis's merged module walks imported declarations too;
  // their positions are composite offsets past this file's last line. The
  // hints this file's editor shows are the ones inside its own text.
  const lastLine = doc.text.split("\n").length - 1;
  const visible = hints.filter((hint) => hint.line <= lastLine);
  visible.sort((a, b) => a.line - b.line || a.character - b.character);
  if (params?.range === undefined) return visible;
  const range = params.range;
  const inRange = (hint: InlayHint): boolean => {
    const startLine = range.start.line;
    const endLine = range.end.line;
    if (startLine === endLine) {
      return (
        hint.line === startLine &&
        hint.character >= range.start.character &&
        hint.character <= range.end.character
      );
    }
    if (hint.line === startLine) return hint.character >= range.start.character;
    if (hint.line === endLine) return hint.character <= range.end.character;
    return hint.line > startLine && hint.line < endLine;
  };
  return visible.filter(inRange);
}

/** Walk one module's declarations, collecting let-type hints in source order. */
function collectInlayHints(module: Module, doc: AnalysisDoc, out: InlayHint[]): void {
  for (const item of module.items) {
    switch (item.kind) {
      case "FnDecl":
        hintBlockLets(item.body, doc, out);
        break;
      case "ImplDecl":
        for (const method of item.methods) hintBlockLets(method.body, doc, out);
        break;
      default:
        break;
    }
  }
}

function hintBlockLets(block: BlockExpr, doc: AnalysisDoc, out: InlayHint[]): void {
  for (const stmt of block.stmts) {
    if (stmt.kind === "LetStmt") {
      hintLet(stmt, doc, out);
      hintExprAll(stmt.init, doc, out);
    } else if (stmt.kind === "ExprStmt") {
      hintExprAll(stmt.expr, doc, out);
    } else if (stmt.kind === "AssignStmt") {
      hintExprAll(stmt.value, doc, out);
    } else if (stmt.kind === "WhileStmt") {
      hintExprAll(stmt.cond, doc, out);
      hintBlockLets(stmt.body, doc, out);
    } else if (stmt.kind === "ForStmt") {
      if (stmt.iterable.kind === "range") {
        hintExprAll(stmt.iterable.start, doc, out);
        hintExprAll(stmt.iterable.end, doc, out);
      } else {
        hintExprAll(stmt.iterable.expr, doc, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        hintExprAll(stmt.second.iterable.expr, doc, out);
      }
      hintBlockLets(stmt.body, doc, out);
    } else if (stmt.kind === "ReturnStmt" && stmt.value !== undefined) {
      hintExprAll(stmt.value, doc, out);
    }
  }
  if (block.tail !== undefined) hintExprAll(block.tail, doc, out);
}

/** The let-type hint for one binding, when it infers a nameable type. */
function hintLet(stmt: LetStmt, doc: AnalysisDoc, out: InlayHint[]): void {
  if (stmt.destructure !== undefined || stmt.type !== undefined || stmt.deferred === true) return;
  // The merged module walks imported declarations too, whose composite
  // spans start past this file's text (the AnalysisDoc contract) — a span
  // at or past the text's end is an imported binding, never this file's,
  // and converting it would clamp onto the last line and lie.
  if (stmt.span.start >= doc.text.length) return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  // The checker's own declared type for the binding — the same answer the
  // checker recorded when it resolved the initializer.
  const type = analysis.localTypes.get(stmt);
  if (type === undefined || type.kind === "error") return;
  // A zero-width range at the name's end: 0-based coordinates like every
  // other LSP surface here (lineColAt is the playground's 1-based twin).
  const at = spanToRange(doc.text, { start: stmt.nameSpan.end, end: stmt.nameSpan.end });
  out.push({
    line: at.start.line,
    character: at.start.character,
    label: `: ${formatRhoType(type)}`,
    kind: INLAY_HINT_KIND_TYPE,
    paddingLeft: false,
    paddingRight: false,
  });
}

/** Hints under every expression of a tree — the sub-expressions a let can hide in. */
function hintExprAll(expr: Expr, doc: AnalysisDoc, out: InlayHint[]): void {
  if (expr.kind === "BlockExpr") {
    hintBlockLets(expr, doc, out);
    return;
  }
  if (expr.kind === "ClosureExpr") {
    hintBlockLets(expr.body, doc, out);
    return;
  }
  if (expr.kind === "IfExpr") {
    hintExprAll(expr.cond, doc, out);
    hintBlockLets(expr.thenBranch, doc, out);
    if (expr.elseBranch !== undefined) {
      if (expr.elseBranch.kind === "IfExpr") hintExprAll(expr.elseBranch, doc, out);
      else hintBlockLets(expr.elseBranch, doc, out);
    }
    return;
  }
  if (expr.kind === "MatchExpr") {
    hintExprAll(expr.scrutinee, doc, out);
    for (const arm of expr.arms) {
      if (arm.guard !== undefined) hintExprAll(arm.guard, doc, out);
      hintExprAll(arm.body, doc, out);
    }
    return;
  }
  // Leaf and intermediate expressions cannot hold a `let`; the walk stops here.
}
