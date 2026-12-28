/**
 * Call hierarchy and trait implementations: prepare/incoming/outgoing over
 * the rename target resolution, and `implementationsOf`.
 */

import type { AnalysisCompiler, BlockExpr, CallExpr, Expr, ExternDecl, FnDecl, Span, Stmt } from "./compiler-types.js";
import {
  formatTypeExpr,
  positionToOffset,
  SymbolKind,
  type AnalysisDoc,
  type LspPosition,
  type LspRange,
} from "./doc.js";
import { findExternDecl, findFnDecl, findTraitDecl } from "./locals.js";
import { findEnclosingFn, visibleLocalAt } from "./visibility-index.js";
import {
  collectProjectReferences,
  implMethodMangledName,
  importedItemTarget,
  moduleBaseOf,
  moduleIndexForSpan,
  plainPathSegments,
  resolveRenameTargetAt,
  traitMethodTarget,
  type RenameTarget,
} from "./rename.js";

// --- Call hierarchy ---------------------------------------------------------

/** LSP 3.17 `CallHierarchyItem`: the server fills `uri` and the ranges. */
export interface CallHierarchyItem {
  name: string;
  kind: number;
  uri: string;
  /** The whole declaration, in the item's file. */
  range: LspRange;
  /** The name token, in the item's file. */
  selectionRange: LspRange;
  detail?: string;
}

export interface CallHierarchyIncomingCall {
  from: CallHierarchyItem;
  /** Every call site of the target inside `from`, in `from`'s file. */
  fromRanges: LspRange[];
}

export interface CallHierarchyOutgoingCall {
  to: CallHierarchyItem;
  /** Every call site of `to` inside the target fn, in the target's file. */
  toRanges: LspRange[];
}

/**
 * One callable the call-hierarchy queries name, in file coordinates: the
 * declaring module's index (0 = the analyzed document), the declaration's
 * spans in that module file's own text, and the resolved target the
 * incoming/outgoing walks re-use. The server turns a symbol into an item by
 * mapping `moduleIndex` to a URI and the spans through that file's text.
 */
export interface CallHierarchySymbol {
  name: string;
  kind: number;
  moduleIndex: number;
  /** The whole declaration, in the declaring file's own coordinates. */
  declSpan: Span;
  /** The name token, in the declaring file's own coordinates. */
  nameSpan: Span;
  /** The resolution the call-graph walks share with rename and references. */
  target: RenameTarget;
}

/** The FnDecl (or ExternDecl) node a resolved fn target names, with its module placement. */
interface FnNodeForTarget {
  decl: FnLikeDecl;
  moduleIndex: number;
  base: number;
  /** True when the declaration is an impl method (the checker mangles it). */
  isMethod: boolean;
}

/**
 * The merged-AST declaration node a fn/method target names. The target's
 * `nameSpan` addresses the declaring file; the merged module's node carries
 * the same span in composite coordinates, so the scan matches on
 * `nameSpan + base` across top-level fns, externs and impl methods.
 */
function fnNodeForTarget(doc: AnalysisDoc, target: RenameTarget): FnNodeForTarget | undefined {
  const moduleIndex = target.moduleIndex ?? 0;
  const base = moduleBaseOf(doc, moduleIndex);
  const merged: Span = {
    start: target.nameSpan.start + base,
    end: target.nameSpan.end + base,
  };
  for (const item of doc.module.items) {
    if (item.kind === "FnDecl" || item.kind === "ExternDecl") {
      if (item.nameSpan.start === merged.start && item.nameSpan.end === merged.end) {
        return { decl: item, moduleIndex, base, isMethod: false };
      }
    } else if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (method.nameSpan.start === merged.start && method.nameSpan.end === merged.end) {
          return { decl: method, moduleIndex, base, isMethod: true };
        }
      }
    }
  }
  return undefined;
}

/** The plain display name of a merged fn name (`vec.make` -> `make`). */
function plainFnName(name: string): string {
  const cut = name.lastIndexOf(".");
  return cut === -1 ? name : name.slice(cut + 1);
}

/** A declaration with a callable's surface: a fn, an extern, or an impl method. */
type FnLikeDecl = FnDecl | ExternDecl;

/** The rename target a fn (or extern, or impl method) declaration node names. */
function targetForFnDecl(doc: AnalysisDoc, decl: FnLikeDecl): RenameTarget {
  const moduleIndex = moduleIndexForSpan(doc, decl.nameSpan);
  const base = moduleBaseOf(doc, moduleIndex);
  const nameSpan: Span = {
    start: decl.nameSpan.start - base,
    end: decl.nameSpan.end - base,
  };
  const mangled = decl.kind === "FnDecl" ? implMethodMangledName(doc, decl) : undefined;
  if (mangled !== undefined) {
    return { kind: "method", name: decl.name, nameSpan, qualifiedName: mangled, moduleIndex };
  }
  if (moduleIndex > 0) {
    return {
      kind: "fn",
      name: plainFnName(decl.name),
      nameSpan,
      qualifiedName: decl.name,
      moduleIndex,
    };
  }
  return { kind: "fn", name: decl.name, nameSpan };
}

function symbolForFnDecl(doc: AnalysisDoc, decl: FnLikeDecl, target: RenameTarget): CallHierarchySymbol {
  const moduleIndex = moduleIndexForSpan(doc, decl.nameSpan);
  const base = moduleBaseOf(doc, moduleIndex);
  const isMethod = decl.kind === "FnDecl" && implMethodMangledName(doc, decl) !== undefined;
  return {
    name: plainFnName(decl.name),
    kind: isMethod ? SymbolKind.Method : SymbolKind.Function,
    moduleIndex,
    declSpan: { start: decl.span.start - base, end: decl.span.end - base },
    nameSpan: { start: decl.nameSpan.start - base, end: decl.nameSpan.end - base },
    target,
  };
}

/**
 * The callable the position resolves to, as a call-hierarchy anchor. Free
 * functions, externs and impl methods anchor; the item is always the
 * declaration — preparing from any use site of the fn names the same
 * declaration, exactly as rename does. Null when the position resolves to
 * nothing callable (a local, a struct, a field).
 */
export function prepareCallHierarchyAt(doc: AnalysisDoc, position: LspPosition): CallHierarchySymbol | null {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null || target === undefined) return null;
  if (target.kind !== "fn" && target.kind !== "method") return null;
  const node = fnNodeForTarget(doc, target);
  if (node === undefined) return null;
  return symbolForFnDecl(doc, node.decl, target);
}

export interface CallHierarchyCallGroup {
  /** The caller (incoming) or callee (outgoing) the sites sit inside. */
  symbol: CallHierarchySymbol;
  /** Every call site, in that symbol's declaring file's own coordinates. */
  sites: Span[];
}

/**
 * The callers of `symbol` across the analyzed document's import closure —
 * the forward half of the incoming-calls answer, collected through the same
 * project reference walk rename uses (identity by declaration span, so a
 * same-named local never joins). Each use site is folded into its enclosing
 * fn through the sorted interval index (the walk is the no-index fallback;
 * per use site it would rescan every item); sites outside any fn (there are
 * none in a checked program) drop. The server adds the reverse half: the
 * files that import the declaring unit, whose call sites never appear in the
 * forward closure.
 */
export function incomingCallGroups(
  tokenize: AnalysisCompiler["tokenize"],
  doc: AnalysisDoc,
  symbol: CallHierarchySymbol,
): CallHierarchyCallGroup[] {
  const uses = collectProjectReferences(tokenize, doc, symbol.target, false);
  const groups = new Map<string, CallHierarchyCallGroup>();
  for (const use of uses) {
    const base = moduleBaseOf(doc, use.moduleIndex);
    const fn = findEnclosingFn(doc.module, use.span.start + base);
    if (fn === undefined) continue;
    const key = `${use.moduleIndex}:${fn.nameSpan.start}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { symbol: symbolForFnDecl(doc, fn, targetForFnDecl(doc, fn)), sites: [] };
      groups.set(key, group);
    }
    group.sites.push(use.span);
  }
  const out = [...groups.values()];
  for (const group of out) group.sites.sort((a, b) => a.start - b.start);
  out.sort((a, b) => a.symbol.moduleIndex - b.symbol.moduleIndex || a.symbol.declSpan.start - b.symbol.declSpan.start);
  return out;
}

/** The call sites of `calls`, in the caller symbol's file coordinates. */
function callSiteSpans(doc: AnalysisDoc, caller: CallHierarchySymbol, calls: CallExpr[]): Span[] {
  const base = moduleBaseOf(doc, caller.moduleIndex);
  const sites: Span[] = [];
  for (const call of calls) {
    const callee = call.callee as { kind?: string; fieldSpan?: Span; span: Span };
    const span = callee.kind === "FieldExpr" && callee.fieldSpan !== undefined ? callee.fieldSpan : callee.span;
    sites.push({ start: span.start - base, end: span.end - base });
  }
  sites.sort((a, b) => a.start - b.start);
  return sites;
}

/**
 * Every call the target fn's body makes, grouped by callee — the outgoing
 * half of the answer. Callees resolve through the checker's own tables (the
 * same records rename and go-to-definition read): plain names through the
 * module's declarations, qualified heads through the merged spelling, method
 * calls through `methodCalls`, generic and overload sites through their
 * mangled records, and a `dyn` dispatch site names the trait method it
 * dispatches to. Variant constructors, builtin calls and unresolved callees
 * (a call through a fn-typed value) have no declaration to name and drop.
 */
export function outgoingCallGroups(doc: AnalysisDoc, symbol: CallHierarchySymbol): CallHierarchyCallGroup[] {
  const node = fnNodeForTarget(doc, symbol.target);
  if (node === undefined || node.decl.kind === "ExternDecl") return [];
  const calls: CallExpr[] = [];
  collectCallsInBlock(node.decl.body, calls);
  const groups = new Map<string, { symbol: CallHierarchySymbol; calls: CallExpr[] }>();
  for (const call of calls) {
    const calleeSymbol = calleeSymbolForCall(doc, call);
    if (calleeSymbol === undefined) continue;
    const key = `${calleeSymbol.moduleIndex}:${calleeSymbol.nameSpan.start}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { symbol: calleeSymbol, calls: [call] });
    } else {
      group.calls.push(call);
    }
  }
  const out: CallHierarchyCallGroup[] = [];
  for (const group of groups.values()) {
    out.push({ symbol: group.symbol, sites: callSiteSpans(doc, symbol, group.calls) });
  }
  out.sort((a, b) => a.symbol.moduleIndex - b.symbol.moduleIndex || a.symbol.nameSpan.start - b.symbol.nameSpan.start);
  return out;
}

/**
 * The callee one call site names, as a call-hierarchy symbol — the same
 * resolution go-to-definition answers through. Undefined for the callees
 * with no declaration of their own (variants, builtins, dynamic dispatch on
 * a fn value).
 */
function calleeSymbolForCall(doc: AnalysisDoc, call: CallExpr): CallHierarchySymbol | undefined {
  const analysis = doc.analysis;
  const asDecl = (decl: FnLikeDecl): CallHierarchySymbol => symbolForFnDecl(doc, decl, targetForFnDecl(doc, decl));
  // A variant constructor (`Color.Red(...)`) is not a call.
  if (analysis?.enumCtors.has(call) === true) return undefined;
  // A builtin call (`s.len()`) has no user declaration to name.
  if (analysis?.builtinCalls.has(call) === true) return undefined;
  // A dispatch through a fn-typed value is dynamic.
  if (analysis?.fnCalls.has(call) === true) return undefined;

  const mangled = analysis?.methodCalls.get(call) ?? analysis?.genericCalls.get(call) ?? analysis?.overloadCalls.get(call);
  if (mangled !== undefined) {
    const decl = analysis?.fnDecls.get(mangled);
    return decl !== undefined ? asDecl(decl) : undefined;
  }
  // A `dyn Trait` receiver's dispatch names the trait method it resolves to.
  const dyn = analysis?.dynMethodCalls.get(call);
  if (dyn !== undefined) {
    const trait = findTraitDecl(doc.module, dyn.traitName);
    const method = trait?.methods[dyn.methodIndex];
    if (trait !== undefined && method !== undefined) {
      const target = traitMethodTarget(doc, method, trait);
      const moduleIndex = target.moduleIndex ?? 0;
      const base = moduleBaseOf(doc, moduleIndex);
      return {
        name: method.name,
        kind: SymbolKind.Method,
        moduleIndex,
        declSpan: { start: method.span.start - base, end: method.span.end - base },
        nameSpan: target.nameSpan,
        target,
      };
    }
    return undefined;
  }

  const callee = call.callee;
  if (callee.kind === "IdentExpr") {
    const decl =
      (analysis?.fnDecls.get(callee.name) as FnLikeDecl | undefined) ??
      findFnDecl(doc.module, callee.name) ??
      findExternDecl(doc.module, callee.name);
    return decl !== undefined ? asDecl(decl) : undefined;
  }
  if (callee.kind === "PathExpr") {
    const segments = plainPathSegments(callee);
    if (segments.length === 2) {
      const target = importedItemTarget(doc, segments[0]!, segments[1]!);
      if (target !== null && target.kind === "fn") {
        const node = fnNodeForTarget(doc, target);
        return node !== undefined ? symbolForFnDecl(doc, node.decl, target) : undefined;
      }
      return undefined;
    }
    if (segments.length === 1) {
      const decl: FnLikeDecl | undefined =
        findFnDecl(doc.module, segments[0]!) ?? findExternDecl(doc.module, segments[0]!);
      return decl !== undefined ? asDecl(decl) : undefined;
    }
  }
  return undefined;
}

/** The `CallExpr` nodes of one expression, callee objects included. */
export function collectCallsInExpr(expr: Expr, out: CallExpr[]): void {
  switch (expr.kind) {
    case "CallExpr":
      out.push(expr);
      collectCallsInExpr(expr.callee, out);
      for (const arg of expr.args) collectCallsInExpr(arg, out);
      return;
    case "UnaryExpr":
      collectCallsInExpr(expr.operand, out);
      return;
    case "BinaryExpr":
      collectCallsInExpr(expr.left, out);
      collectCallsInExpr(expr.right, out);
      return;
    case "FieldExpr":
      collectCallsInExpr(expr.object, out);
      return;
    case "IndexExpr":
      collectCallsInExpr(expr.object, out);
      for (const idx of expr.indices) collectCallsInExpr(idx, out);
      return;
    case "SliceExpr":
      collectCallsInExpr(expr.object, out);
      if (expr.start !== undefined) collectCallsInExpr(expr.start, out);
      if (expr.end !== undefined) collectCallsInExpr(expr.end, out);
      return;
    case "RangeExpr":
      if (expr.start !== undefined) collectCallsInExpr(expr.start, out);
      if (expr.end !== undefined) collectCallsInExpr(expr.end, out);
      return;
    case "TryExpr":
    case "CastExpr":
      collectCallsInExpr(expr.expr, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") collectCallsInExpr(part.expr, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) collectCallsInExpr(field.value, out);
      if (expr.base !== undefined) collectCallsInExpr(expr.base, out);
      return;
    case "TupleExpr":
      for (const elem of expr.elems) collectCallsInExpr(elem, out);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const elem of expr.elems) collectCallsInExpr(elem, out);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        collectCallsInExpr(entry.key, out);
        collectCallsInExpr(entry.value, out);
      }
      return;
    case "BlockExpr":
      collectCallsInBlock(expr, out);
      return;
    case "LoopExpr":
      collectCallsInBlock(expr.body, out);
      return;
    case "IfExpr":
      collectCallsInExpr(expr.cond, out);
      collectCallsInBlock(expr.thenBranch, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "BlockExpr") collectCallsInBlock(expr.elseBranch, out);
        else collectCallsInExpr(expr.elseBranch, out);
      }
      return;
    case "MatchExpr":
      collectCallsInExpr(expr.scrutinee, out);
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) collectCallsInExpr(arm.guard, out);
        collectCallsInExpr(arm.body, out);
      }
      return;
    default:
      return;
  }
}

function collectCallsInBlock(block: BlockExpr, out: CallExpr[]): void {
  for (const stmt of block.stmts) collectCallsInStmt(stmt, out);
  if (block.tail !== undefined) collectCallsInExpr(block.tail, out);
}

export function collectCallsInStmt(stmt: Stmt, out: CallExpr[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      collectCallsInExpr(stmt.init, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind !== "VarTarget") collectCallsInExpr(stmt.target.object, out);
      if (stmt.target.kind === "IndexTarget") {
        for (const idx of stmt.target.indices) collectCallsInExpr(idx, out);
      }
      collectCallsInExpr(stmt.value, out);
      return;
    case "DeferStmt":
      collectCallsInStmt(stmt.stmt, out);
      return;
    case "ExprStmt":
      collectCallsInExpr(stmt.expr, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) collectCallsInExpr(stmt.value, out);
      return;
    case "WhileStmt":
      collectCallsInExpr(stmt.cond, out);
      collectCallsInBlock(stmt.body, out);
      return;
    case "ForStmt":
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) collectCallsInExpr(stmt.iterable.start, out);
        if (stmt.iterable.end !== undefined) collectCallsInExpr(stmt.iterable.end, out);
      } else {
        collectCallsInExpr(stmt.iterable.expr, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        collectCallsInExpr(stmt.second.iterable.expr, out);
      }
      collectCallsInBlock(stmt.body, out);
      return;
    default:
      return;
  }
}

// --- Implementations --------------------------------------------------------

/** One impl block, in its own file's coordinates. */
export interface TraitImplSite {
  moduleIndex: number;
  /** The impl block's span, in that module file's own coordinates. */
  span: Span;
  /** The impl's target type, as the merged AST spells it (`Point`, `Pair[T]`). */
  targetType: string;
}

/**
 * The impl blocks implementing the trait the position names: the trait's own
 * declaration, any use in a type position (`dyn Trait`, a bound, an impl
 * header) — or a trait-typed binding's use, whose resolved `dyn` type names
 * the trait. The impls come from the merged module, so the answer spans the
 * analyzed document's whole import closure — the project's files as the
 * session knows them; a file no open document imports is outside every
 * query's reach, exactly as for references. Null when the position resolves
 * to nothing trait-shaped; empty when the trait has no impl yet.
 */
export function implementationsOf(doc: AnalysisDoc, position: LspPosition): TraitImplSite[] | null {
  const target = resolveRenameTargetAt(doc, position);
  if (target === null || target === undefined) return null;
  let traitName: string | undefined;
  if (target.kind === "trait") {
    traitName = target.qualifiedName ?? target.name;
  } else if (target.kind === "local") {
    // A trait-typed use: the binding's resolved `dyn` type names the trait.
    const fn = findEnclosingFn(doc.module, positionToOffset(doc.text, position));
    if (fn !== undefined && doc.analysis !== undefined) {
      const binding = visibleLocalAt(fn, positionToOffset(doc.text, position), target.name, doc.analysis);
      const type = binding?.resolvedType;
      if (type !== undefined && type.kind === "dyn") traitName = type.traitName;
    }
  }
  if (traitName === undefined) return null;

  const sites: TraitImplSite[] = [];
  for (const item of doc.module.items) {
    if (item.kind !== "ImplDecl" || item.traitName === undefined || item.traitName === "<error>") {
      continue;
    }
    if (item.traitName !== traitName) continue;
    const moduleIndex = moduleIndexForSpan(doc, item.span);
    const base = moduleBaseOf(doc, moduleIndex);
    sites.push({
      moduleIndex,
      span: { start: item.span.start - base, end: item.span.end - base },
      targetType: formatTypeExpr(item.targetType),
    });
  }
  sites.sort((a, b) => a.moduleIndex - b.moduleIndex || a.span.start - b.span.start);
  return sites;
}
