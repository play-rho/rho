/**
 * Inlay hints: the let-binding type hints and the call-site parameter-name
 * hints (`inlayHintsOf`).
 */

import type { BlockExpr, CallExpr, Expr, ExternDecl, LetStmt, Module, Stmt } from "./compiler-types.js";
import { formatRhoType, spanToRange, type AnalysisDoc, type LspPosition, type LspRange } from "./doc.js";

// ---------------------------------------------------------------------------
// Inlay Hints
// ---------------------------------------------------------------------------

/** LSP InlayHintKind: the Type kind (a `: T` label after a binding's name). */
export const INLAY_HINT_KIND_TYPE = 1;

/** LSP InlayHintKind: the Parameter kind (a `name:` label before an argument). */
export const INLAY_HINT_KIND_PARAMETER = 2;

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
 * The hint on the wire (LSP's InlayHint): the position nested, the label
 * beside it. `InlayHint` above is the computation's own flat shape — the
 * walkers produce it, the range filter and the sort read it — and
 * `inlayHintToWire` is the one place the two meet, so the editor's answer
 * is exactly the spec's.
 */
export interface WireInlayHint {
  position: LspPosition;
  label: string;
  kind: number;
  paddingLeft?: boolean;
  paddingRight?: boolean;
}

export function inlayHintToWire(hint: InlayHint): WireInlayHint {
  return {
    position: { line: hint.line, character: hint.character },
    label: hint.label,
    kind: hint.kind,
    paddingLeft: hint.paddingLeft,
    paddingRight: hint.paddingRight,
  };
}

/**
 * The document's inlay hints: the let-binding type hints (every plain
 * `let x = init;` without a written annotation gets `: T` printed after the
 * binding's name) and the parameter-name hints at call sites (`name:` before
 * each argument the roadmap's rule admits). The type is the checker's own
 * `typeOf`/`localTypes` answer, never a guess; the parameter names are the
 * resolved callee's own declared rows. Annotated lets, deferred declarations
 * and destructurings already carry their shape in the source; error-typed
 * initializers (a broken program) stay silent — hints never lie over a
 * program the checker could not resolve. Textedit-free: the hint is a
 * decoration, the source keeps every byte of it.
 */
export function inlayHintsOf(doc: AnalysisDoc, params?: InlayHintParams): InlayHint[] {
  const analysis = doc.analysis;
  if (analysis === undefined) return [];
  const hints: InlayHint[] = [];
  collectInlayHints(doc.module, doc, hints);
  collectCallHints(doc.module, doc, hints);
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
        if (stmt.iterable.start !== undefined) hintExprAll(stmt.iterable.start, doc, out);
        if (stmt.iterable.end !== undefined) hintExprAll(stmt.iterable.end, doc, out);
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

// ---------------------------------------------------------------------------
// Parameter-name hints at call sites
// ---------------------------------------------------------------------------

/**
 * The parameter-name hints over every resolved call site in the file, the
 * roadmap's rule: `name:` printed before each argument, firing only where
 * the callee's resolution is CERTAIN — the checker's own per-call records
 * (method, generic, overload, variadic) or a plain callee whose name has no
 * overload set to second-guess — and quiet on single-argument calls, where
 * one argument leaves nothing to disambiguate. A builtin call, a fn-typed
 * dispatch and a variant constructor name no user-declared parameter rows,
 * so they stay quiet the same way; a broken program (no checker tables)
 * hints nothing at all. Imported call sites answer too: the merged tables
 * key the imported callee under its qualified spelling, and the hints inside
 * an imported declaration fall outside this file's own lines and drop.
 */
function collectCallHints(module: Module, doc: AnalysisDoc, out: InlayHint[]): void {
  for (const item of module.items) {
    switch (item.kind) {
      case "FnDecl":
        hintCallsInBlock(item.body, doc, out);
        break;
      case "ImplDecl":
        for (const method of item.methods) hintCallsInBlock(method.body, doc, out);
        break;
      default:
        break;
    }
  }
}

function hintCallsInBlock(block: BlockExpr, doc: AnalysisDoc, out: InlayHint[]): void {
  for (const stmt of block.stmts) hintCallsInStmt(stmt, doc, out);
  if (block.tail !== undefined) hintCallsInExpr(block.tail, doc, out);
}

function hintCallsInStmt(stmt: Stmt, doc: AnalysisDoc, out: InlayHint[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      hintCallsInExpr(stmt.init, doc, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind !== "VarTarget") hintCallsInExpr(stmt.target.object, doc, out);
      if (stmt.target.kind === "IndexTarget") {
        for (const idx of stmt.target.indices) hintCallsInExpr(idx, doc, out);
      }
      hintCallsInExpr(stmt.value, doc, out);
      return;
    case "DeferStmt":
      hintCallsInStmt(stmt.stmt, doc, out);
      return;
    case "ExprStmt":
      hintCallsInExpr(stmt.expr, doc, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) hintCallsInExpr(stmt.value, doc, out);
      return;
    case "WhileStmt":
      hintCallsInExpr(stmt.cond, doc, out);
      hintCallsInBlock(stmt.body, doc, out);
      return;
    case "ForStmt":
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) hintCallsInExpr(stmt.iterable.start, doc, out);
        if (stmt.iterable.end !== undefined) hintCallsInExpr(stmt.iterable.end, doc, out);
      } else {
        hintCallsInExpr(stmt.iterable.expr, doc, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        hintCallsInExpr(stmt.second.iterable.expr, doc, out);
      }
      hintCallsInBlock(stmt.body, doc, out);
      return;
    default:
      return;
  }
}

/** The call-bearing walk over one expression — closures included, so a hint
 * inside a closure body answers like the same call written inline. */
function hintCallsInExpr(expr: Expr, doc: AnalysisDoc, out: InlayHint[]): void {
  switch (expr.kind) {
    case "CallExpr":
      hintCallArgs(expr, doc, out);
      hintCallsInExpr(expr.callee, doc, out);
      for (const arg of expr.args) hintCallsInExpr(arg, doc, out);
      return;
    case "UnaryExpr":
      hintCallsInExpr(expr.operand, doc, out);
      return;
    case "BinaryExpr":
      hintCallsInExpr(expr.left, doc, out);
      hintCallsInExpr(expr.right, doc, out);
      return;
    case "FieldExpr":
      hintCallsInExpr(expr.object, doc, out);
      return;
    case "IndexExpr":
      hintCallsInExpr(expr.object, doc, out);
      for (const idx of expr.indices) hintCallsInExpr(idx, doc, out);
      return;
    case "SliceExpr":
      hintCallsInExpr(expr.object, doc, out);
      if (expr.start !== undefined) hintCallsInExpr(expr.start, doc, out);
      if (expr.end !== undefined) hintCallsInExpr(expr.end, doc, out);
      return;
    case "RangeExpr":
      if (expr.start !== undefined) hintCallsInExpr(expr.start, doc, out);
      if (expr.end !== undefined) hintCallsInExpr(expr.end, doc, out);
      return;
    case "TryExpr":
    case "CastExpr":
      hintCallsInExpr(expr.expr, doc, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") hintCallsInExpr(part.expr, doc, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) hintCallsInExpr(field.value, doc, out);
      if (expr.base !== undefined) hintCallsInExpr(expr.base, doc, out);
      return;
    case "TupleExpr":
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const elem of expr.elems) hintCallsInExpr(elem, doc, out);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        hintCallsInExpr(entry.key, doc, out);
        hintCallsInExpr(entry.value, doc, out);
      }
      return;
    case "BlockExpr":
      hintCallsInBlock(expr, doc, out);
      return;
    case "ClosureExpr":
      hintCallsInBlock(expr.body, doc, out);
      return;
    case "LoopExpr":
      hintCallsInBlock(expr.body, doc, out);
      return;
    case "IfExpr":
      hintCallsInExpr(expr.cond, doc, out);
      hintCallsInBlock(expr.thenBranch, doc, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "BlockExpr") hintCallsInBlock(expr.elseBranch, doc, out);
        else hintCallsInExpr(expr.elseBranch, doc, out);
      }
      return;
    case "MatchExpr":
      hintCallsInExpr(expr.scrutinee, doc, out);
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) hintCallsInExpr(arm.guard, doc, out);
        hintCallsInExpr(arm.body, doc, out);
      }
      return;
    default:
      return;
  }
}

/**
 * The parameter-name hints for one call site, when the roadmap's rule
 * admits it: a resolved callee with declared parameter rows, more than one
 * argument, and every argument inside this file's own text.
 */
function hintCallArgs(call: CallExpr, doc: AnalysisDoc, out: InlayHint[]): void {
  // A call inside an imported declaration carries composite spans past this
  // file's text (the AnalysisDoc contract); its first argument's span start
  // is at or past the text's end. Converting one would clamp onto the last
  // line and lie, exactly the guard the let-type hints keep.
  if (call.args.length === 0) return;
  if (call.args[0]!.span.start >= doc.text.length) return;
  if (call.args.length === 1) return; // single-argument calls stay quiet
  const names = parameterNamesForCall(doc, call);
  if (names === undefined) return;
  for (let i = 0; i < Math.min(names.length, call.args.length); i++) {
    const name = names[i];
    if (name === undefined || name === "self") continue;
    const at = spanToRange(doc.text, { start: call.args[i]!.span.start, end: call.args[i]!.span.start });
    out.push({
      line: at.start.line,
      character: at.start.character,
      label: `${name}:`,
      kind: INLAY_HINT_KIND_PARAMETER,
      paddingLeft: true,
      paddingRight: false,
    });
  }
}

/**
 * The declared parameter names one call's arguments align with, or undefined
 * when the roadmap's rule keeps the call quiet. The answer comes only from
 * the checker's own records — a call whose resolution the checker pinned
 * (method, generic, overload, variadic) or a plain callee whose name has no
 * overload set to second-guess; a name shared by an overload set with no
 * per-call record is uncertain (the plain spelling alone cannot say which
 * member the call picked) and stays quiet.
 */
function parameterNamesForCall(doc: AnalysisDoc, call: CallExpr): string[] | undefined {
  const analysis = doc.analysis;
  if (analysis === undefined) return undefined;
  // Variant constructors, builtin calls and fn-typed dispatches have no
  // user-declared parameter rows to read; the hint stays silent there.
  if (analysis.enumCtors.has(call)) return undefined;
  if (analysis.builtinCalls.has(call)) return undefined;
  if (analysis.fnCalls.has(call)) return undefined;

  const declParamsOf = (mangled: string, selfFirst: boolean): string[] | undefined => {
    const decl = analysis.fnDecls.get(mangled);
    if (decl === undefined) return undefined;
    const params = selfFirst && decl.params.length > 0 && decl.params[0]!.isSelf === true
      ? decl.params.slice(1)
      : decl.params;
    return params.map((param) => param.name);
  };

  // Variadic first: the record carries the fixed-prefix count, and only the
  // arguments before the gathered tail align with declared rows.
  const variadic = analysis.variadicCalls.get(call);
  if (variadic !== undefined) {
    const names = declParamsOf(variadic.target, false);
    if (names === undefined) return undefined;
    return names.slice(0, variadic.fixedCount);
  }

  // The checker-resolved callee kinds — each record names exactly one
  // member, so the resolution is certain. A method call's first declared
  // row is the receiver, which no argument spells.
  const mangled = analysis.methodCalls.get(call);
  if (mangled !== undefined) return declParamsOf(mangled, true);
  const generic = analysis.genericCalls.get(call);
  if (generic !== undefined) return declParamsOf(generic, false);
  const overload = analysis.overloadCalls.get(call);
  if (overload !== undefined) return declParamsOf(overload, false);

  // A plain callee: certain only when no overload set stands behind the
  // name — a set with two or more members leaves the picked member
  // unrecorded (the first member keeps the plain name), so the hint would
  // guess.
  const callee = call.callee;
  if (callee.kind === "IdentExpr") {
    if ((analysis.overloads.get(callee.name)?.length ?? 0) > 1) return undefined;
    return plainCalleeNames(doc, callee.name);
  }
  if (callee.kind === "PathExpr") {
    const segments = callee.segments;
    if (segments.length === 1) {
      if ((analysis.overloads.get(segments[0]!)?.length ?? 0) > 1) return undefined;
      return plainCalleeNames(doc, segments[0]!);
    }
    if (segments.length === 2) {
      const qualified = `${segments[0]!}.${segments[1]!}`;
      const setCount =
        analysis.overloads.get(qualified)?.length ?? doc.project?.overloads.get(qualified)?.length ?? 0;
      if (setCount > 1) return undefined;
      const decl = analysis.fnDecls.get(qualified);
      if (decl !== undefined) return decl.params.map((param) => param.name);
      const sig = analysis.functions.get(qualified) ?? doc.project?.functions.get(qualified);
      if (sig !== undefined) return sig.params.map((param) => param.name);
      return undefined;
    }
  }
  return undefined;
}

/** The parameter names of an unqualified plain callee: the fn, the extern,
 * or the checker's signature — whichever the tables carry. */
function plainCalleeNames(doc: AnalysisDoc, name: string): string[] | undefined {
  const analysis = doc.analysis;
  if (analysis === undefined) return undefined;
  const decl = analysis.fnDecls.get(name);
  if (decl !== undefined) return decl.params.map((param) => param.name);
  const extern = findExternInModule(doc, name);
  if (extern !== undefined) return extern.params.map((param) => param.name);
  const sig = analysis.functions.get(name);
  if (sig !== undefined) return sig.params.map((param) => param.name);
  return undefined;
}

/** The module's ExternDecl of `name`, root-file items only (an imported
 * extern's composite spans are outside this file's queries anyway). */
function findExternInModule(doc: AnalysisDoc, name: string): ExternDecl | undefined {
  for (const item of doc.module.items) {
    if (item.kind === "ExternDecl" && item.name === name) return item;
  }
  return undefined;
}
