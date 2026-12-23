/**
 * Document highlights: `documentHighlightsAt` and the occurrence-kind walk
 * that classifies each hit (read, write, declaration...).
 */

import type { AssignStmt, BinaryExpr, BlockExpr, CallExpr, EnumDecl, Expr, ExprStmt, FnDecl, ForStmt, IfExpr, ImplDecl, LetStmt, Pattern, Stmt, StructDecl, TraitDecl, VariantPat } from "./compiler-types.js";
import { spanToRange, type AnalysisDoc, type LspPosition, type LspRange } from "./doc.js";
import { collectReferences, resolveRenameTargetAt } from "./rename.js";

// ---------------------------------------------------------------------------
// Document Highlights
// ---------------------------------------------------------------------------

/** LSP `DocumentHighlightKind` values, as the protocol numbers them
 * (1-based; the editor's own enum starts at 0 and the client library
 * converts). */
export const DocumentHighlightKind = {
  Text: 1,
  Read: 2,
  Write: 3,
} as const;

/** One occurrence of the symbol under the cursor, with its access kind. */
export interface DocumentHighlight {
  range: LspRange;
  kind?: number;
}

/**
 * Where a name is provably written or introduced, keyed by span start (name
 * spans never share one). Writes are assignment targets (`x = ` and the whole
 * `+=` family) and `let` declarations' initial bindings. Every other binding
 * introduction — parameters, loop variables, pattern bindings, closure
 * parameters — plus declaration names are neither reads nor writes.
 */
interface OccurrenceKinds {
  writes: Set<number>;
  plainBindings: Set<number>;
  declNames: Set<number>;
}

function collectKindsInPattern(pattern: Pattern, kinds: OccurrenceKinds): void {
  switch (pattern.kind) {
    case "IdentPat":
      kinds.plainBindings.add(pattern.span.start);
      return;
    case "VariantPat":
      for (const field of pattern.fields) collectKindsInPattern(field, kinds);
      return;
    case "StructPat":
      for (const field of pattern.fields) collectKindsInPattern(field.pattern, kinds);
      return;
    case "OrPat":
      for (const alt of pattern.alts) collectKindsInPattern(alt, kinds);
      return;
    case "AtPat":
      kinds.plainBindings.add(pattern.nameSpan.start);
      collectKindsInPattern(pattern.pattern, kinds);
      return;
    case "SlicePat":
      for (const elem of pattern.prefix) collectKindsInPattern(elem, kinds);
      if (pattern.rest?.nameSpan !== undefined) kinds.plainBindings.add(pattern.rest.nameSpan.start);
      return;
    default:
      return;
  }
}

function collectKindsInExpr(expr: Expr, kinds: OccurrenceKinds): void {
  switch (expr.kind) {
    case "UnaryExpr":
      collectKindsInExpr(expr.operand, kinds);
      return;
    case "BinaryExpr":
      collectKindsInExpr(expr.left, kinds);
      collectKindsInExpr(expr.right, kinds);
      return;
    case "CallExpr":
      collectKindsInExpr(expr.callee, kinds);
      for (const arg of expr.args) collectKindsInExpr(arg, kinds);
      return;
    case "FieldExpr":
      collectKindsInExpr(expr.object, kinds);
      return;
    case "TryExpr":
    case "CastExpr":
      collectKindsInExpr(expr.expr, kinds);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") collectKindsInExpr(part.expr, kinds);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) collectKindsInExpr(field.value, kinds);
      if (expr.base !== undefined) collectKindsInExpr(expr.base, kinds);
      return;
    case "BlockExpr":
      collectKindsInBlock(expr, kinds);
      return;
    case "LoopExpr":
      collectKindsInBlock(expr.body, kinds);
      return;
    case "IfExpr":
      if (expr.letPattern !== undefined) collectKindsInPattern(expr.letPattern, kinds);
      collectKindsInExpr(expr.cond, kinds);
      collectKindsInBlock(expr.thenBranch, kinds);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") collectKindsInExpr(expr.elseBranch, kinds);
        else collectKindsInBlock(expr.elseBranch, kinds);
      }
      return;
    case "MatchExpr":
      collectKindsInExpr(expr.scrutinee, kinds);
      for (const arm of expr.arms) {
        collectKindsInPattern(arm.pattern, kinds);
        if (arm.guard !== undefined) collectKindsInExpr(arm.guard, kinds);
        collectKindsInExpr(arm.body, kinds);
      }
      return;
    case "ClosureExpr":
      for (const param of expr.params) kinds.plainBindings.add(param.nameSpan.start);
      collectKindsInBlock(expr.body, kinds);
      return;
    default:
      return;
  }
}

function collectKindsInBlock(block: BlockExpr, kinds: OccurrenceKinds): void {
  for (const stmt of block.stmts) collectKindsInStmt(stmt, kinds);
  if (block.tail !== undefined) collectKindsInExpr(block.tail, kinds);
}

function collectKindsInStmt(stmt: Stmt, kinds: OccurrenceKinds): void {
  switch (stmt.kind) {
    case "LetStmt":
      kinds.writes.add(stmt.nameSpan.start);
      collectKindsInExpr(stmt.init, kinds);
      return;
    case "AssignStmt":
      // A `VarTarget`'s span is the variable name itself; a field target
      // writes the field, so its base object is still just read.
      if (stmt.target.kind === "VarTarget") kinds.writes.add(stmt.target.span.start);
      else collectKindsInExpr(stmt.target.object, kinds);
      collectKindsInExpr(stmt.value, kinds);
      return;
    case "WhileStmt":
      if (stmt.letPattern !== undefined) collectKindsInPattern(stmt.letPattern, kinds);
      collectKindsInExpr(stmt.cond, kinds);
      collectKindsInBlock(stmt.body, kinds);
      return;
    case "ForStmt":
      kinds.plainBindings.add(stmt.nameSpan.start);
      if (stmt.second !== undefined) kinds.plainBindings.add(stmt.second.nameSpan.start);
      if (stmt.iterable.kind === "range") {
        collectKindsInExpr(stmt.iterable.start, kinds);
        collectKindsInExpr(stmt.iterable.end, kinds);
      } else {
        collectKindsInExpr(stmt.iterable.expr, kinds);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        collectKindsInExpr(stmt.second.iterable.expr, kinds);
      }
      collectKindsInBlock(stmt.body, kinds);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) collectKindsInExpr(stmt.value, kinds);
      return;
    case "DeferStmt":
      collectKindsInStmt(stmt.stmt, kinds);
      return;
    case "ExprStmt":
      collectKindsInExpr(stmt.expr, kinds);
      return;
    default:
      return;
  }
}

function collectKindsInFn(fn: FnDecl, kinds: OccurrenceKinds): void {
  for (const param of fn.params) kinds.plainBindings.add(param.nameSpan.start);
  collectKindsInBlock(fn.body, kinds);
}

function occurrenceKindsOf(doc: AnalysisDoc): OccurrenceKinds {
  const kinds: OccurrenceKinds = {
    writes: new Set(),
    plainBindings: new Set(),
    declNames: new Set(),
  };
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
        kinds.declNames.add(item.nameSpan.start);
        collectKindsInFn(item, kinds);
        break;
      case "StructDecl":
        kinds.declNames.add(item.nameSpan.start);
        for (const field of item.fields) kinds.declNames.add(field.nameSpan.start);
        break;
      case "EnumDecl":
        kinds.declNames.add(item.nameSpan.start);
        for (const variant of item.variants) kinds.declNames.add(variant.nameSpan.start);
        break;
      case "TraitDecl":
        kinds.declNames.add(item.nameSpan.start);
        for (const method of item.methods) {
          kinds.declNames.add(method.nameSpan.start);
          for (const param of method.params) kinds.plainBindings.add(param.nameSpan.start);
        }
        break;
      case "ImplDecl":
        for (const method of item.methods) {
          kinds.declNames.add(method.nameSpan.start);
          collectKindsInFn(method, kinds);
        }
        break;
      default:
        break;
    }
  }
  return kinds;
}

/**
 * Every occurrence of the symbol under the cursor, with Read/Write where the
 * analysis can tell them apart: assignment targets and `let` bindings' names
 * are writes (kind Write), plain name uses are reads (kind Read), and
 * introductions the list does not provably cover — parameters, loop and
 * pattern bindings, declaration names of functions and types — carry no kind.
 * Returns [] when the position is not on a highlightable symbol (whitespace,
 * a keyword, a string, a field). Pure: reads the analysis tables only.
 */
export function documentHighlightsAt(doc: AnalysisDoc, position: LspPosition): DocumentHighlight[] {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null) return [];
  const spans = collectReferences(doc, target, true);
  if (spans.length === 0) return [];
  const kinds = occurrenceKindsOf(doc);
  return spans.map((span) => {
    const highlight: DocumentHighlight = { range: spanToRange(doc.text, span) };
    let kind: number | undefined;
    if (kinds.writes.has(span.start)) {
      kind = DocumentHighlightKind.Write;
    } else if (!kinds.plainBindings.has(span.start) && !kinds.declNames.has(span.start)) {
      kind = DocumentHighlightKind.Read;
    }
    if (kind !== undefined) highlight.kind = kind;
    return highlight;
  });
}
