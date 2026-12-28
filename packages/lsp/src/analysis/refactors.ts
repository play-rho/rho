/**
 * The refactoring actions: extract variable, inline variable and extract
 * function, each answering its edit or its refusal.
 */

import type * as Compiler from "@play-rho/compiler";
import type { BlockExpr, CallExpr, Expr, FnDecl, FnSignature, IfExpr, LetStmt, Module, Pattern, Span, Stmt } from "./compiler-types.js";
import {
  formatRhoType,
  positionToOffset,
  spanContainsInclusive,
  spanToRange,
  type AnalysisDoc,
  type LspPosition,
  type LspRange,
  type LspTextEdit,
} from "./doc.js";
import {
  findConstDecl,
  findEnumDecl,
  findExternDecl,
  findFnDecl,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
} from "./locals.js";
import { findEnclosingFn, innermostAstNode, visibleLocalAt } from "./visibility-index.js";
import { collectIdentSpansInExpr, collectReferences, resolveIdent, sameSpan } from "./rename.js";
import {
  importBindingName,
  importDeclsOf,
  isBlankRange,
  lineEndOf,
  lineStartOf,
} from "./imports.js";
import { collectCallsInExpr, collectCallsInStmt } from "./calls.js";

// --- Extract variable -------------------------------------------------------

/**
 * The extract-variable action: the binding's name and its edits — the
 * inserted `let` above the expression's statement and the expression
 * replaced by the name.
 */
export interface ExtractVariableEdit {
  name: string;
  edits: LspTextEdit[];
}

/** The expression kinds a `let` initializer can spell (the compiler's Expr union). */
const EXPR_KINDS = new Set([
  "IntLitExpr",
  "FloatLitExpr",
  "BoolLitExpr",
  "CharLitExpr",
  "StringLitExpr",
  "BytesLitExpr",
  "InterpStringExpr",
  "UnitLitExpr",
  "IdentExpr",
  "PathExpr",
  "UnaryExpr",
  "BinaryExpr",
  "CallExpr",
  "FieldExpr",
  "IndexExpr",
  "SliceExpr",
  "TryExpr",
  "CastExpr",
  "StructLitExpr",
  "TupleExpr",
  "ArrayLitExpr",
  "MapLitExpr",
  "SetLitExpr",
  "IfExpr",
  "MatchExpr",
  "ClosureExpr",
]);

/** The statement kinds the innermost-statement walk names. */
const STMT_KINDS = new Set([
  "LetStmt",
  "AssignStmt",
  "WhileStmt",
  "ForStmt",
  "ReturnStmt",
  "BreakStmt",
  "ContinueStmt",
  "DeferStmt",
  "ExprStmt",
]);

/**
 * The innermost expression covering the whole `[start, end]` span — or the
 * one containing the `start` offset when the selection is a caret — with
 * block bodies excluded (a `{...}` is not a variable initializer; the
 * statements inside it are reachable through their own expressions).
 */
function innermostInitializerExpr(
  module: Module,
  start: number,
  end: number,
): Expr | undefined {
  let best: { span: Span; node: Expr } | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.kind === "string" && EXPR_KINDS.has(node.kind)) {
      const span = node.span as Span | undefined;
      if (
        span !== undefined &&
        spanContainsInclusive(span, start) &&
        spanContainsInclusive(span, end) &&
        (best === undefined || span.end - span.start <= best.span.end - best.span.start)
      ) {
        best = { span, node: node as unknown as Expr };
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.node;
}

/**
 * The tail's start offset of the innermost block whose tail covers the whole
 * `[start, end]` span — the anchor for an expression no statement wraps (a
 * fn body's tail, a branch's tail, a braced match arm's tail). Undefined
 * when no block tail hosts the span: a bare `pattern => expr` arm body has
 * no statement list a `let` could join.
 */
function innermostTailHost(module: Module, start: number, end: number): number | undefined {
  let best: Span | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "BlockExpr" && node.tail !== undefined) {
      const span = (node.tail as { span?: Span }).span;
      if (
        span !== undefined &&
        spanContainsInclusive(span, start) &&
        spanContainsInclusive(span, end) &&
        (best === undefined || span.end - span.start <= best.end - best.start)
      ) {
        best = span;
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.start;
}

/** The innermost statement whose span contains the whole `[start, end]` span. */
function innermostStmtContaining(module: Module, start: number, end: number): Stmt | undefined {
  let best: { span: Span; node: Stmt } | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.kind === "string" && STMT_KINDS.has(node.kind)) {
      const span = node.span as Span | undefined;
      if (
        span !== undefined &&
        spanContainsInclusive(span, start) &&
        spanContainsInclusive(span, end) &&
        (best === undefined || span.end - span.start <= best.span.end - best.span.start)
      ) {
        best = { span, node: node as unknown as Stmt };
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.node;
}

/**
 * Whether `name` is already taken in the enclosing function or the module:
 * a declaration of any kind, an import binding, a parameter, or a binding
 * any statement of the fn declares. A conservative whole-fn test — the new
 * binding must never shadow or be shadowed anywhere the author can see.
 */
function bindingNameTaken(doc: AnalysisDoc, fn: FnDecl, name: string): boolean {
  if (
    findFnDecl(doc.module, name) !== undefined ||
    findConstDecl(doc.module, name) !== undefined ||
    findStructDecl(doc.module, name) !== undefined ||
    findEnumDecl(doc.module, name) !== undefined ||
    findTraitDecl(doc.module, name) !== undefined
  ) {
    return true;
  }
  if (importDeclsOf(doc).some((decl) => importBindingName(decl) === name)) return true;
  for (const param of fn.params) {
    if (param.name === name) return true;
  }
  let taken = false;
  const visit = (value: unknown): void => {
    if (taken) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "LetStmt" && node.name === name) {
      taken = true;
      return;
    }
    if (node.kind === "ForStmt" && node.name === name) {
      taken = true;
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(fn.body);
  return taken;
}

/**
 * The extract-variable action for the expression the range selects — a
 * whole-expression selection, or a caret whose innermost expression is
 * offered. The expression becomes the initializer of a new `let extracted`
 * inserted above the expression's statement (its line, its indentation), and
 * the expression is replaced by the name. The result compiles because the
 * visibility law holds it: every name the initializer reads must resolve to
 * the same binding at the insertion point as at the read — a name the read
 * site sees but the insertion point does not refuses.
 *
 * Refusals, each a readable message: the selection spans no single
 * expression (two statements, half of one expression); the expression sits
 * outside any function (a top-level initializer has no statement to host the
 * new `let`); the anchor's line is not a statement line of the same fn (a
 * single-line fn body's tail); or the visibility law above. Null when the
 * caret is on no expression at all (whitespace between statements, a
 * keyword).
 */
export function extractVariableAction(doc: AnalysisDoc, range: LspRange): ExtractVariableEdit | string | null {
  const start = positionToOffset(doc.text, range.start);
  const end = positionToOffset(doc.text, range.end);
  const expr = innermostInitializerExpr(doc.module, start, end);
  if (expr === undefined) {
    return start === end
      ? null
      : "the selection spans no single expression — extract variable takes one expression, extract function takes whole statements";
  }

  const fn = findEnclosingFn(doc.module, expr.span.start);
  if (fn === undefined) {
    return "the expression sits outside any function — extract variable works inside a fn body";
  }
  if (expr.span.start >= doc.text.length || expr.span.end > doc.text.length) {
    return "the expression is inside an imported module — extract works within the open file";
  }

  // The insertion anchor: the expression's own statement (its line, its
  // indentation); when no statement wraps it, the enclosing block's tail (the
  // same line law); a bare expression that is neither — a match arm's body
  // without braces — has no statement list to host a `let` and refuses. The
  // `let` line always lands at the anchor's LINE start, so that line start
  // must itself sit inside the same fn — a single-line fn body's tail has no
  // statement line to join and refuses.
  const stmt = innermostStmtContaining(doc.module, expr.span.start, expr.span.end);
  let anchorOffset: number;
  if (stmt !== undefined) {
    anchorOffset = stmt.span.start;
  } else {
    const tail = innermostTailHost(doc.module, expr.span.start, expr.span.end);
    if (tail === undefined) {
      return "the expression sits where no statement list hosts a new binding — extract an expression inside a block or statement";
    }
    anchorOffset = tail;
  }
  const anchorLine = lineStartOf(doc.text, anchorOffset);
  if (findEnclosingFn(doc.module, anchorLine) !== fn) {
    return "the expression sits where no statement line hosts a new binding — extract an expression whose statement starts its own line";
  }
  const resolveOffset = anchorLine;
  const indent = /^ */.exec(doc.text.slice(anchorLine, anchorOffset))![0];

  // The visibility law: each name the initializer reads must resolve to the
  // same binding at the insertion point as at the read, so the moved
  // expression cannot change meaning or read a not-yet-declared binding.
  const identSpans: Span[] = [];
  collectIdentSpansInExpr(expr, doc.text, identSpans);
  for (const span of identSpans) {
    const word = doc.text.slice(span.start, span.end);
    const atRead = resolveIdent(doc, span.start, word);
    const atInsert = resolveIdent(doc, resolveOffset, word);
    const same =
      atRead !== null &&
      atInsert !== null &&
      atRead.kind === atInsert.kind &&
      sameSpan(atRead.nameSpan, atInsert.nameSpan);
    if (!same) {
      return `'${word}' is not visible where the new binding would go — extract an expression whose reads are already declared`;
    }
  }

  // The name: `extracted`, then numbered, until nothing of the fn or the
  // module binds it.
  let name = "extracted";
  for (let n = 2; bindingNameTaken(doc, fn, name); n++) {
    name = `extracted${n}`;
  }

  const exprText = doc.text.slice(expr.span.start, expr.span.end);
  const edits: LspTextEdit[] = [
    {
      range: spanToRange(doc.text, { start: anchorLine, end: anchorLine }),
      newText: `${indent}let ${name} = ${exprText};\n`,
    },
    { range: spanToRange(doc.text, expr.span), newText: name },
  ];
  // Ascending position order, the same law rename's edits follow.
  edits.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
  return { name, edits };
}
// --- Inline variable --------------------------------------------------------

/** The inline-variable action: the binding's name and its edits. */
export interface InlineVariableEdit {
  name: string;
  /** The use-site replacement and the declaration removal, disjoint. */
  edits: LspTextEdit[];
}

/** The let statements of the merged module, innermost first for a position. */
function letStmtsOf(module: Module): LetStmt[] {
  const out: LetStmt[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "LetStmt") {
      out.push(node as unknown as LetStmt);
      return;
    }
    if (typeof node.kind !== "string") {
      for (const child of Object.values(node)) visit(child);
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return out;
}

/**
 * The initializer kinds the inline action refuses outright: a control-flow
 * expression or a closure cannot be spliced into an arbitrary expression
 * position, and a block's assignments would move with it.
 */
const INLINE_REFUSED_INIT_KINDS = new Set(["BlockExpr", "IfExpr", "MatchExpr", "ClosureExpr"]);

/**
 * The print-family builtins the purity law refuses: they write to the host's
 * output, and inlining would move the write to the use site's point in the
 * program's output.
 */
const PRINT_FAMILY_FNS = new Set(["print", "println", "eprint", "eprintln"]);

/** The builtin method names that write through their receiver. */
const MUTATING_METHOD_NAMES = new Set([
  "push",
  "pop",
  "insert",
  "removeAt",
  "remove",
  "set",
  "setUnchecked",
  "clear",
  "truncate",
  "store",
  "storeUnchecked",
]);

/**
 * The inline purity law, stated so a refusal reads as the rule rather than a
 * mood: the initializer must be side-effect-free, judged as
 *
 * - no control-flow expression or closure (they cannot splice into an
 *   arbitrary expression position);
 * - a call is pure only when every callee it resolves to is a user fn whose
 *   own body passes the same law — checked transitively, depth-bounded, with
 *   a seen-set so recursion cannot loop;
 * - an extern fn, a print-family builtin, a builtin method (mutators hide
 *   among the readers and the table cannot tell them apart cheaply), a
 *   `dyn` dispatch, a call through a fn-typed value, and a generic or
 *   overload instance the tables expose no body for all refuse — each one's
 *   purity is exactly what this law cannot prove.
 */
function initializerPurityRefusal(doc: AnalysisDoc, expr: Expr, seen: Set<FnDecl>, depth: number): string | undefined {
  if (INLINE_REFUSED_INIT_KINDS.has(expr.kind)) {
    return "the initializer is a control-flow or closure expression";
  }
  switch (expr.kind) {
    case "CallExpr": {
      const analysis = doc.analysis;
      // A variant constructor is a value; a builtin call's purity is exactly
      // what the law cannot prove (mutators hide among the readers).
      if (analysis?.enumCtors.has(expr) === true) {
        for (const arg of expr.args) {
          const reason = initializerPurityRefusal(doc, arg, seen, depth);
          if (reason !== undefined) return reason;
        }
        return undefined;
      }
      if (analysis?.builtinCalls.has(expr) === true) {
        return "the initializer calls a builtin";
      }
      const mangled =
        analysis?.methodCalls.get(expr) ?? analysis?.genericCalls.get(expr) ?? analysis?.overloadCalls.get(expr);
      if (mangled !== undefined) {
        if (analysis?.mutMethodCalls.has(expr) === true) {
          return "the initializer calls a mutating method";
        }
        const decl = analysis?.fnDecls.get(mangled);
        if (decl === undefined) return "the initializer calls a body the analysis cannot read";
        const nested = callTargetPurity(doc, decl, seen, depth);
        if (nested !== undefined) return nested;
      } else if (analysis?.dynMethodCalls.has(expr) === true) {
        return "the initializer dispatches through a trait object";
      } else if (analysis?.fnCalls.has(expr) === true) {
        return "the initializer calls through a function value";
      } else {
        const callee = expr.callee;
        let name: string | undefined;
        if (callee.kind === "IdentExpr") name = callee.name;
        else if (callee.kind === "PathExpr" && callee.segments.length === 1) name = callee.segments[0];
        if (name !== undefined && PRINT_FAMILY_FNS.has(name)) {
          return "the initializer prints";
        }
        const externDecl = name !== undefined ? findExternDecl(doc.module, name) : undefined;
        if (externDecl !== undefined) {
          return "the initializer calls an extern";
        }
        const decl =
          name !== undefined
            ? ((analysis?.fnDecls.get(name) as FnDecl | undefined) ?? findFnDecl(doc.module, name))
            : undefined;
        if (decl === undefined) return "the initializer calls something the analysis cannot resolve";
        const nested = callTargetPurity(doc, decl, seen, depth);
        if (nested !== undefined) return nested;
      }
      for (const arg of expr.args) {
        const reason = initializerPurityRefusal(doc, arg, seen, depth);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
    default: {
      for (const child of childExprs(expr)) {
        const reason = initializerPurityRefusal(doc, child, seen, depth);
        if (reason !== undefined) return reason;
      }
      return undefined;
    }
  }
}

/** The transitive half of the purity law: one user fn's body. */
function callTargetPurity(doc: AnalysisDoc, decl: FnDecl, seen: Set<FnDecl>, depth: number): string | undefined {
  if (seen.has(decl)) return undefined; // recursion: already being checked
  if (depth > 12) return "the initializer's call chain is too deep to prove pure";
  seen.add(decl);
  const inner = new Set<FnDecl>();
  for (const stmt of decl.body.stmts) {
    const reason = stmtPurityRefusal(doc, stmt, inner, depth + 1);
    if (reason !== undefined) return reason;
  }
  if (decl.body.tail !== undefined) {
    const reason = initializerPurityRefusal(doc, decl.body.tail, inner, depth + 1);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

function stmtPurityRefusal(doc: AnalysisDoc, stmt: Stmt, seen: Set<FnDecl>, depth: number): string | undefined {
  switch (stmt.kind) {
    case "LetStmt":
      return initializerPurityRefusal(doc, stmt.init, seen, depth);
    case "DeferStmt":
      return stmtPurityRefusal(doc, stmt.stmt, seen, depth);
    case "ExprStmt":
      return initializerPurityRefusal(doc, stmt.expr, seen, depth);
    case "ReturnStmt":
      return stmt.value !== undefined ? initializerPurityRefusal(doc, stmt.value, seen, depth) : undefined;
    default:
      // An assignment, a loop, a `for` — a side effect the law refuses.
      return "the initializer's call chain assigns or loops";
  }
}

/** The direct child expressions of one expression (empty for leaves). */
function childExprs(expr: Expr): Expr[] {
  switch (expr.kind) {
    case "UnaryExpr":
      return [expr.operand];
    case "BinaryExpr":
      return [expr.left, expr.right];
    case "FieldExpr":
      return [expr.object];
    case "IndexExpr":
      return [expr.object, ...expr.indices];
    case "SliceExpr":
      return [expr.object, ...[expr.start, expr.end].filter((e) => e !== undefined)];
    case "RangeExpr":
      return [...[expr.start, expr.end].filter((e) => e !== undefined)];
    case "TryExpr":
    case "CastExpr":
      return [expr.expr];
    case "InterpStringExpr":
      return expr.parts.filter((part) => part.kind === "expr").map((part) => (part as { expr: Expr }).expr);
    case "StructLitExpr":
      return [...expr.fields.map((field) => field.value), ...(expr.base !== undefined ? [expr.base] : [])];
    case "TupleExpr":
      return [...expr.elems];
    case "ArrayLitExpr":
    case "SetLitExpr":
      return [...expr.elems];
    case "MapLitExpr":
      return expr.entries.flatMap((entry) => [entry.key, entry.value]);
    default:
      return [];
  }
}

/**
 * The inline-variable action for the `let` binding the position names — on
 * the declaration or on its one use. The single use is replaced with the
 * initializer's written text (parenthesized when the initializer is not an
 * atom, so `a + b` never re-binds inside the use's operators) and the
 * declaration's line is removed.
 *
 * Refusals, each returned as a readable message: the binding is destructured
 * or deferred; it is `let mut` (the use may write through it); it has zero
 * or several uses; the initializer fails the purity law (see
 * `initializerPurityRefusal`); or a name the initializer reads resolves to a
 * different binding at the use site — a shadowing collision that would
 * silently change the meaning. Null when the position is not on a `let`
 * binding or its use at all.
 */
export function inlineVariableAction(doc: AnalysisDoc, position: LspPosition): InlineVariableEdit | string | null {
  const offset = positionToOffset(doc.text, position);
  const allLets = letStmtsOf(doc.module);

  // The binding: the let the position sits on, or the one a use resolves to.
  let target: LetStmt | undefined;
  let best: LetStmt | undefined;
  for (const decl of allLets) {
    if (spanContainsInclusive(decl.span, offset)) {
      if (best === undefined || decl.span.end - decl.span.start <= best.span.end - best.span.start) {
        best = decl;
      }
    }
  }
  const word = wordAt(doc, offset);
  if (best === undefined && word !== undefined) {
    const resolved = resolveIdent(doc, offset, word);
    if (resolved !== null && resolved.kind === "local") {
      target = allLets.find((decl) => sameSpan(decl.nameSpan, resolved.nameSpan));
    }
  } else if (best !== undefined) {
    // A caret on the initializer's own name refers to an outer binding of the
    // same name, not to the binding being declared: resolve the word first.
    const resolved = word !== undefined ? resolveIdent(doc, offset, word) : null;
    if (resolved !== null && resolved.kind === "local" && !sameSpan(resolved.nameSpan, best.nameSpan)) {
      target = allLets.find((decl) => sameSpan(decl.nameSpan, resolved.nameSpan)) ?? best;
    } else {
      target = best;
    }
  }
  if (target === undefined) return null;

  if (target.destructure !== undefined) {
    return "the binding destructures a tuple — inline works on a single-name binding";
  }
  if (target.deferred === true) {
    return "the binding is a deferred declaration with no initializer";
  }
  if (target.isMut) {
    return "'let mut' bindings refuse: the use may write through the binding";
  }

  const uses = collectReferences(doc, { kind: "local", name: target.name, nameSpan: target.nameSpan }, false);
  if (uses.length === 0) return "the binding is never used — delete it instead";
  if (uses.length > 1) return `'${target.name}' has ${uses.length} uses — only a single-use binding inlines`;
  const use = uses[0]!;

  const refusal = initializerPurityRefusal(doc, target.init, new Set(), 0);
  if (refusal !== undefined) return `cannot inline: ${refusal}`;

  // Shadowing law: every name the initializer reads must resolve to the same
  // binding at the use site as at the declaration, or the inlined copy would
  // silently change meaning. Pattern bindings declared inside the
  // initializer fail this naturally (they are not visible at the use site).
  const identSpans: Span[] = [];
  collectIdentSpansInExpr(target.init, doc.text, identSpans);
  for (const span of identSpans) {
    const name = doc.text.slice(span.start, span.end);
    const atInit = resolveIdent(doc, span.start, name);
    const atUse = resolveIdent(doc, use.start, name);
    const same =
      atInit !== null &&
      atUse !== null &&
      atInit.kind === atUse.kind &&
      sameSpan(atInit.nameSpan, atUse.nameSpan);
    if (!same) {
      return `'${name}' does not resolve to the same binding at the use site — the inline would change its meaning`;
    }
  }

  // The use-site replacement: the initializer's written text, parenthesized
  // when it is not an atom (`a + b` at `d * 2` must not re-bind).
  const initText = doc.text.slice(target.init.span.start, target.init.span.end);
  const needsParens = !isAtomExpr(target.init);
  const replacement = needsParens ? `(${initText})` : initText;

  // The declaration removal: a whole-line `let` takes its line (and the
  // newline) with it; one wedged between other code is cut in place.
  const declStart = lineStartOf(doc.text, target.span.start);
  const declEnd = lineEndOf(doc.text, target.span.end);
  const wholeLine =
    isBlankRange(doc.text, declStart, target.span.start) && isBlankRange(doc.text, target.span.end, declEnd);
  let delStart = target.span.start;
  let delEnd = target.span.end;
  if (wholeLine) {
    delStart = declStart;
    delEnd = declEnd < doc.text.length && doc.text[declEnd] === "\n" ? declEnd + 1 : declEnd;
  }

  const edits: LspTextEdit[] = [
    { range: spanToRange(doc.text, { start: delStart, end: delEnd }), newText: "" },
    { range: spanToRange(doc.text, use), newText: replacement },
  ];
  // Ascending position order, the same law rename's edits follow.
  edits.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
  return { name: target.name, edits };
}

/** Whether an expression splices into any operator position without parens. */
function isAtomExpr(expr: Expr): boolean {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "StringLitExpr":
    case "BytesLitExpr":
    case "InterpStringExpr":
    case "UnitLitExpr":
    case "IdentExpr":
    case "PathExpr":
    case "CallExpr":
    case "FieldExpr":
    case "IndexExpr":
    case "StructLitExpr":
    case "TupleExpr":
    case "ArrayLitExpr":
    case "MapLitExpr":
    case "SetLitExpr":
      return true;
    default:
      return false;
  }
}
/** The identifier word at an offset, or undefined when none is there. */
function wordAt(doc: AnalysisDoc, offset: number): string | undefined {
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token !== undefined && token.kind === "Ident") return token.text;
  return undefined;
}

// --- Extract function -------------------------------------------------------

/**
 * The extract-function action for a selection of whole statements inside one
 * block of one function of the analyzed document. The new fn is inserted
 * above the current one; its parameters are the free variables the selection
 * reads (each spelled `mut x: T` when the selection writes through it — the
 * one-mutability law's parameter form); the call site replaces the selection.
 *
 * What comes back:
 * - no value — the selection's last statement is a plain statement and the
 *   call site is `extractedFn(args);`;
 * - the tail's value — when the selection covers the block's tail
 *   expression, the new fn returns it and the call site is the tail
 *   expression `extractedFn(args)`;
 * - one escaped binding — when exactly one binding is left for the rest of
 *   the fn — either one the selection declares and the rest uses, or one
 *   outer binding the selection rebinds (`x = v`, `x += v`) and the rest
 *   reads — the new fn returns it as its tail and the call site re-declares
 *   it (`let name = extractedFn(args);`, `let mut` when the binding is one)
 *   or rebinds it (`name = extractedFn(args);`), so the write is kept; a
 *   rebind nothing reads afterwards stays local. A write through a place
 *   (`xs[i] = v`, `p.n = v`) needs no return: it rides the object the
 *   parameter shares with the caller, spelled `mut`.
 *
 * Refusals, each a readable message: the selection spans a block or match
 * boundary or covers only part of a statement; it carries a `return`, or a
 * `break`/`continue` targeting a loop outside the selection; it reads
 * `self`; several bindings are left for the rest of the fn; a free
 * variable's type cannot be named; or the enclosing fn lives in an imported
 * module (extract edits one file).
 */
export interface ExtractFunctionEdit {
  fnName: string;
  /** The new fn's first line, for the action's title. */
  signature: string;
  /** The insertion above the enclosing fn and the call-site replacement. */
  edits: LspTextEdit[];
}

interface ExtractedRegion {
  block: BlockExpr;
  /** The whole statements the selection covers, in source order. */
  stmts: Stmt[];
  /** The block's tail expression, when the selection covers it. */
  tail?: Expr;
  /** First covered statement's start .. last covered unit's end. */
  region: Span;
}

/**
 * The deepest block containing the whole selection, with the statements it
 * covers. `"no-block"` when no single block holds both ends — the caller
 * names match arms when that is the boundary the selection crossed;
 * `"partial"` when a block holds them but the selection covers only part of
 * a statement (or the tail), which cannot extract.
 */
function extractRegionInBlocks(
  module: Module,
  start: number,
  end: number,
): { ok: true; region: ExtractedRegion } | { ok: false; reason: "no-block" | "partial" } {
  const blocks: BlockExpr[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.kind === "BlockExpr") {
      blocks.push(node as unknown as BlockExpr);
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  let best: BlockExpr | undefined;
  for (const block of blocks) {
    if (spanContainsInclusive(block.span, start) && spanContainsInclusive(block.span, end)) {
      if (best === undefined || block.span.end - block.span.start <= best.span.end - best.span.start) {
        best = block;
      }
    }
  }
  if (best === undefined) return { ok: false, reason: "no-block" };
  const stmts = best.stmts.filter((stmt) => stmt.span.end > start && stmt.span.start < end);
  const tailCovered =
    best.tail !== undefined && best.tail.span.end > start && best.tail.span.start < end;
  for (const stmt of stmts) {
    if (stmt.span.start < start || stmt.span.end > end) return { ok: false, reason: "partial" };
  }
  if (tailCovered && (best.tail!.span.start < start || best.tail!.span.end > end)) {
    return { ok: false, reason: "partial" };
  }
  if (stmts.length === 0 && !tailCovered) return { ok: false, reason: "partial" };
  const lastEnd = tailCovered ? best.tail!.span.end : stmts[stmts.length - 1]!.span.end;
  const firstStart = stmts.length > 0 ? stmts[0]!.span.start : best.tail!.span.start;
  return {
    ok: true,
    region: {
      block: best,
      stmts,
      ...(tailCovered ? { tail: best.tail } : {}),
      region: { start: firstStart, end: lastEnd },
    },
  };
}

/**
 * Every local binding the selection reads but does not declare, with the
 * offsets it is read at — the free variables that become parameters — plus
 * the bindings the selection declares that the rest of the fn uses (the
 * escapees), plus the outer bindings the selection rebinds (`x = v`,
 * `x += v`): the rebind writes the parameter's copy, so the one the rest of
 * the fn uses escapes through the new fn's return (the caller rebinds).
 */
interface FreeReads {
  /** name -> the reads (each with the offset the name resolves from). */
  params: Map<string, { nameSpan: Span; reads: Span[]; isMut: boolean }>;
  /** name -> the escapee's binding, for the return-value spelling. */
  escapees: Map<string, { nameSpan: Span; isMut: boolean }>;
  /** The outer bindings the selection rebinds, deduplicated by binding. */
  writeThroughOuter: Array<{ name: string; nameSpan: Span; isMut: boolean }>;
}

function collectFreeReads(doc: AnalysisDoc, fn: FnDecl, region: ExtractedRegion, fnEnd: number): FreeReads {
  const params = new Map<string, { nameSpan: Span; reads: Span[]; isMut: boolean }>();
  const escapees = new Map<string, { nameSpan: Span; isMut: boolean }>();
  const writeThroughOuter: Array<{ name: string; nameSpan: Span; isMut: boolean }> = [];
  const considerUse = (span: Span, word: string): void => {
    const resolved = resolveIdent(doc, span.start, word);
    if (resolved === null || resolved.kind !== "local") return;
    const inside = resolved.nameSpan.start >= region.region.start && resolved.nameSpan.end <= region.region.end;
    if (inside) {
      // Declared by the selection: an escapee candidate, resolved by the
      // caller's use-after walk. Reads inside stay local to the new fn.
      return;
    }
    const entry = params.get(word);
    if (entry === undefined) {
      params.set(word, { nameSpan: resolved.nameSpan, reads: [span], isMut: false });
    } else if (!sameSpan(entry.nameSpan, resolved.nameSpan)) {
      // The same word names two outer bindings — the later read shadows.
      // Both stay separate parameters keyed by span; the entry keeps the first.
      const shadowKey = `${word}#${resolved.nameSpan.start}`;
      if (!params.has(shadowKey)) {
        params.set(shadowKey, { nameSpan: resolved.nameSpan, reads: [span], isMut: false });
      } else {
        params.get(shadowKey)!.reads.push(span);
      }
    } else {
      entry.reads.push(span);
    }
  };
  const considerDeclared = (nameSpan: Span, name: string, isMut: boolean): void => {
    // A binding the selection declares: an escapee when the rest of the fn
    // uses it after the region.
    if (escapees.has(name)) return;
    const after = collectReferences(doc, { kind: "local", name, nameSpan }, false).filter(
      (span) => span.start >= region.region.end && span.start <= fnEnd,
    );
    if (after.length > 0) escapees.set(name, { nameSpan, isMut });
  };

  const walkPattern = (pattern: Pattern): void => {
    if (pattern.kind === "IdentPat") considerDeclared(pattern.span, pattern.name, false);
    else if (pattern.kind === "VariantPat") for (const field of pattern.fields) walkPattern(field);
    else if (pattern.kind === "StructPat") for (const field of pattern.fields) walkPattern(field.pattern);
    else if (pattern.kind === "OrPat") for (const alt of pattern.alts) walkPattern(alt);
  };
  const walkDestructure = (elems: Compiler.DestructureElem[]): void => {
    for (const elem of elems) {
      if (elem.kind === "name") {
        if (!elem.wildcard) considerDeclared(elem.nameSpan, elem.name, false);
      } else {
        walkDestructure(elem.pattern.elems);
      }
    }
  };
  const walkStmt = (stmt: Stmt): void => {
    switch (stmt.kind) {
      case "LetStmt": {
        if (stmt.destructure !== undefined) {
          walkDestructure(stmt.destructure.elems);
        } else {
          considerDeclared(stmt.nameSpan, stmt.name, stmt.isMut);
        }
        collectIdentSpansInExpr(stmt.init, doc.text, useSpans);
        return;
      }
      case "AssignStmt": {
        // A write through a name: the site is recorded and judged after the
        // parameters exist (see the markMut pass below the walk). A rebind of
        // an OUTER binding (`x = v`, `x += v` — the name's binding lies
        // outside the selection) writes the parameter's copy: the name joins
        // the parameters (spelled mut, the body's text binds it) and the one
        // the rest of the fn uses escapes through the new fn's return — the
        // caller rebinds (`x = extractedFn(...)`), so the write is kept. A
        // write through a place (`xs[i] = v`, `p.n = v`) reads the object the
        // place names first: those idents join the uses (the parameter
        // exists) and the write sites (the parameter spells mut), and the
        // element write lands in the object the caller still references.
        if (stmt.target.kind === "VarTarget") {
          const resolved = resolveIdent(doc, stmt.target.span.start, stmt.target.name);
          const outer =
            resolved !== null &&
            resolved.kind === "local" &&
            !(resolved.nameSpan.start >= region.region.start && resolved.nameSpan.end <= region.region.end);
          if (outer) {
            if (!writeThroughOuter.some((e) => sameSpan(e.nameSpan, resolved!.nameSpan))) {
              writeThroughOuter.push({ name: stmt.target.name, nameSpan: resolved!.nameSpan, isMut: true });
            }
            considerUse(stmt.target.span, stmt.target.name);
            writeSites.push({ span: stmt.target.span, word: stmt.target.name });
          } else {
            writeSites.push({ span: stmt.target.span, word: stmt.target.name });
          }
        } else {
          const objectSpans: Span[] = [];
          collectIdentSpansInExpr(stmt.target.object, doc.text, objectSpans);
          for (const span of objectSpans) {
            const word = doc.text.slice(span.start, span.end);
            considerUse(span, word);
            writeSites.push({ span, word });
          }
          if (stmt.target.kind === "IndexTarget") {
            const indexSpans: Span[] = [];
            for (const idx of stmt.target.indices) collectIdentSpansInExpr(idx, doc.text, indexSpans);
            for (const span of indexSpans) considerUse(span, doc.text.slice(span.start, span.end));
          }
        }
        const valueSpans: Span[] = [];
        collectIdentSpansInExpr(stmt.value, doc.text, valueSpans);
        for (const span of valueSpans) considerUse(span, doc.text.slice(span.start, span.end));
        return;
      }
      case "ExprStmt":
      case "ReturnStmt": {
        const expr = stmt.kind === "ExprStmt" ? stmt.expr : stmt.value;
        if (expr !== undefined) {
          // A statement-position `loop` is an expression now: its body's
          // statements recurse through walkStmt (their declarations and uses
          // answer the way a while body's do), its tail stays the ordinary
          // ident walk.
          if (expr.kind === "LoopExpr") {
            for (const inner of expr.body.stmts) walkStmt(inner);
            if (expr.body.tail !== undefined) collectIdentSpansInExpr(expr.body.tail, doc.text, useSpans);
            return;
          }
          collectIdentSpansInExpr(expr, doc.text, useSpans);
        }
        return;
      }
      case "WhileStmt":
        if (stmt.letPattern !== undefined) walkPattern(stmt.letPattern);
        collectIdentSpansInExpr(stmt.cond, doc.text, useSpans);
        for (const inner of stmt.body.stmts) walkStmt(inner);
        if (stmt.body.tail !== undefined) collectIdentSpansInExpr(stmt.body.tail, doc.text, useSpans);
        return;
      case "ForStmt":
        if (stmt.destructure === undefined) considerDeclared(stmt.nameSpan, stmt.name, stmt.mutVars === true);
        else walkDestructure(stmt.destructure.elems);
        if (stmt.iterable.kind === "range") {
          if (stmt.iterable.start !== undefined) collectIdentSpansInExpr(stmt.iterable.start, doc.text, useSpans);
          if (stmt.iterable.end !== undefined) collectIdentSpansInExpr(stmt.iterable.end, doc.text, useSpans);
        } else {
          collectIdentSpansInExpr(stmt.iterable.expr, doc.text, useSpans);
        }
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          collectIdentSpansInExpr(stmt.second.iterable.expr, doc.text, useSpans);
        }
        for (const inner of stmt.body.stmts) walkStmt(inner);
        if (stmt.body.tail !== undefined) collectIdentSpansInExpr(stmt.body.tail, doc.text, useSpans);
        return;
      default:
        return;
    }
  };
  const useSpans: Span[] = [];
  const writeSites: Array<{ span: Span; word: string }> = [];
  const markMutAt = (span: Span, word: string): void => {
    const resolved = resolveIdent(doc, span.start, word);
    if (resolved === null || resolved.kind !== "local") return;
    if (resolved.nameSpan.start >= region.region.start && resolved.nameSpan.end <= region.region.end) return;
    for (const entry of params.values()) {
      if (sameSpan(entry.nameSpan, resolved.nameSpan)) entry.isMut = true;
    }
  };

  for (const stmt of region.stmts) walkStmt(stmt);
  if (region.tail !== undefined) collectIdentSpansInExpr(region.tail, doc.text, useSpans);
  for (const span of useSpans) considerUse(span, doc.text.slice(span.start, span.end));
  // The write-through marks run now: the parameters they annotate exist.
  for (const site of writeSites) markMutAt(site.span, site.word);

  // Builtin mutator method calls on a free local (`xs.push(v)`) write through
  // it, as does a call to a user fn whose matching parameter spells `mut`.
  const analysis = doc.analysis;
  const calls: CallExpr[] = [];
  for (const stmt of region.stmts) collectCallsInStmt(stmt, calls);
  if (region.tail !== undefined) collectCallsInExpr(region.tail, calls);
  for (const call of calls) {
    const callee = call.callee;
    if (callee.kind !== "FieldExpr") continue;
    const objectSpans: Span[] = [];
    collectIdentSpansInExpr(callee.object, doc.text, objectSpans);
    const mutatesReceiver =
      (analysis?.mutMethodCalls.has(call) === true) ||
      (analysis?.builtinCalls.has(call) === true && MUTATING_METHOD_NAMES.has(callee.field));
    if (!mutatesReceiver) continue;
    for (const span of objectSpans) markMutAt(span, doc.text.slice(span.start, span.end));
  }
  for (const call of calls) {
    const signature = signatureOfPlainCall(doc, call);
    if (signature === undefined) continue;
    const checkArg = (index: number, arg: Expr): void => {
      const param = signature.params[index];
      const receiverMut = index === 0 && signature.mutSelf === true;
      if (param?.mutBinding !== true && !receiverMut) return;
      const spans: Span[] = [];
      collectIdentSpansInExpr(arg, doc.text, spans);
      for (const span of spans) markMutAt(span, doc.text.slice(span.start, span.end));
    };
    if (call.callee.kind === "FieldExpr") {
      // A method call: arg 0 is the receiver.
      checkArg(0, call.callee.object);
      call.args.forEach((arg, i) => checkArg(i + 1, arg));
    } else {
      call.args.forEach((arg, i) => checkArg(i, arg));
    }
  }
  return { params, escapees, writeThroughOuter };
}

/** The checker signature of a call whose callee resolves by plain name. */
function signatureOfPlainCall(doc: AnalysisDoc, call: CallExpr): FnSignature | undefined {
  const analysis = doc.analysis;
  if (analysis === undefined) return undefined;
  const mangled =
    analysis.methodCalls.get(call) ?? analysis.genericCalls.get(call) ?? analysis.overloadCalls.get(call);
  if (mangled !== undefined) return analysis.functions.get(mangled);
  const callee = call.callee;
  if (callee.kind === "IdentExpr") return analysis.functions.get(callee.name);
  if (callee.kind === "PathExpr" && callee.segments.length === 2) {
    return analysis.functions.get(`${callee.segments[0]}.${callee.segments[1]}`);
  }
  return undefined;
}

/**
 * The extract-function action; see `ExtractFunctionEdit` and the doc comment
 * on the refusal law. Null when the selection is empty or outside any
 * function of the analyzed document.
 */
export function extractFunctionAction(doc: AnalysisDoc, range: LspRange): ExtractFunctionEdit | string | null {
  const start = positionToOffset(doc.text, range.start);
  const end = positionToOffset(doc.text, range.end);
  if (start === end) return null;

  const fn = findEnclosingFn(doc.module, start);
  if (fn === undefined || findEnclosingFn(doc.module, end) !== fn) return null;
  if (fn.span.start >= doc.text.length || fn.span.end > doc.text.length) {
    return "the selection is inside an imported module — extract works within the open file";
  }

  const found = extractRegionInBlocks(doc.module, start, end);
  if (!found.ok) {
    if (found.reason === "no-block") {
      // Name the boundary honestly when it is match arms the selection crossed.
      const startMatch = innermostAstNode(doc.module, start, new Set(["MatchExpr"]));
      const endMatch = innermostAstNode(doc.module, end, new Set(["MatchExpr"]));
      if (startMatch !== undefined && endMatch !== undefined && startMatch !== endMatch) {
        return "the selection spans match arms — select whole statements of one block";
      }
      return "the selection spans a block boundary — select whole statements of one block";
    }
    return "the selection must cover whole statements — extend it or shrink it to full lines of one block";
  }
  const region = found.region;

  // `return` inside the selection would leave the new fn mid-body.
  for (const stmt of region.stmts) {
    if (stmtContainsReturn(stmt)) {
      return "the selection contains a `return` — extract a selection without one";
    }
  }
  if (region.tail !== undefined && exprContainsReturn(region.tail)) {
    return "the selection contains a `return` — extract a selection without one";
  }

  // A `break`/`continue` whose target loop is not inside the selection would
  // jump out of the new fn. Loops fully inside the selection own their breaks.
  const loopRefusal = loopExitRefusal(region.stmts, region.tail);
  if (loopRefusal !== undefined) return loopRefusal;

  const freeReads = collectFreeReads(doc, fn, region, fn.span.end);
  if (freeReads.params.has("self")) {
    return "the selection reads `self` — extracting a method's receiver is not supported";
  }
  // A written-through outer binding whose value the rest of the fn reads
  // escapes like a declared escapee: the new fn returns it and the call site
  // rebinds, so the write is kept. A rebind nothing reads afterwards stays
  // local — nothing would observe it.
  const writeEscapes = freeReads.writeThroughOuter.filter((e) => {
    const after = collectReferences(doc, { kind: "local", name: e.name, nameSpan: e.nameSpan }, false).filter(
      (span) => span.start >= region.region.end && span.start <= fn.span.end,
    );
    return after.length > 0;
  });
  const escapeCount = freeReads.escapees.size + writeEscapes.length;
  if (escapeCount > 1) {
    return `the selection leaves ${escapeCount} bindings the rest of the fn uses — extract a smaller selection`;
  }

  // The parameters, in first-use order, each with a nameable type.
  const ordered = [...freeReads.params.entries()].sort(
    (a, b) => Math.min(...a[1].reads.map((s) => s.start)) - Math.min(...b[1].reads.map((s) => s.start)),
  );
  const paramTexts: string[] = [];
  const paramNames: string[] = [];
  for (const [name, entry] of ordered) {
    const binding = visibleLocalAt(fn, entry.reads[0]!.start, name, doc.analysis);
    const type = binding?.typeText !== undefined && binding.typeText !== "unknown"
      ? binding.typeText
      : binding?.resolvedType !== undefined
        ? formatRhoType(binding.resolvedType)
        : undefined;
    if (type === undefined) {
      return `cannot name the type of '${name}' — write the annotation on the binding first`;
    }
    paramNames.push(name);
    paramTexts.push(entry.isMut ? `mut ${name}: ${type}` : `${name}: ${type}`);
  }

  // The name: `extractedFn`, then numbered, until nothing of the file binds it.
  let fnName = "extractedFn";
  for (let n = 2; ; n++) {
    const taken =
      findFnDecl(doc.module, fnName) !== undefined ||
      findConstDecl(doc.module, fnName) !== undefined ||
      findStructDecl(doc.module, fnName) !== undefined ||
      findEnumDecl(doc.module, fnName) !== undefined ||
      findTraitDecl(doc.module, fnName) !== undefined;
    if (!taken) break;
    fnName = `extractedFn${n}`;
  }

  // The return value: the tail's, one escaped binding's, or none. The one
  // escapee is either a binding the selection declares or an outer binding
  // the selection rebinds — both return and both keep the rest of the fn's
  // reads honest, the call site spelling differs (a re-declare vs a rebind).
  const declared = freeReads.escapees.size === 1 ? [...freeReads.escapees.entries()][0]! : undefined;
  const escapee =
    declared !== undefined
      ? { name: declared[0], isMut: declared[1].isMut, writtenThrough: false }
      : writeEscapes.length === 1
        ? { name: writeEscapes[0]!.name, isMut: writeEscapes[0]!.isMut, writtenThrough: true }
        : undefined;
  let returnType: string | undefined;
  if (region.tail !== undefined) {
    const type = doc.analysis?.typeOf.get(region.tail);
    const isUnit = type !== undefined && type.kind === "prim" && type.name === "unit";
    if (type === undefined || (isUnit && escapee === undefined)) {
      returnType = undefined;
    } else {
      returnType = formatRhoType(type);
    }
  } else if (escapee !== undefined) {
    const binding = visibleLocalAt(fn, region.region.end, escapee.name, doc.analysis);
    returnType =
      binding?.typeText !== undefined && binding.typeText !== "unknown"
        ? binding.typeText
        : binding?.resolvedType !== undefined
          ? formatRhoType(binding.resolvedType)
          : undefined;
    if (returnType === undefined) {
      return `cannot name the type of '${escapee.name}' — write the annotation on the binding first`;
    }
  }

  // The body: the covered statements re-indented one level under the new fn,
  // then the returned value as the tail.
  const firstStart = region.region.start;
  const baseIndent = /^ */.exec(doc.text.slice(lineStartOf(doc.text, firstStart), firstStart))![0];
  const bodySlice = doc.text.slice(firstStart, region.region.end);
  const bodyText = bodySlice
    .split("\n")
    .map((line) => {
      if (line.trim().length === 0) return "";
      const stripped = line.startsWith(baseIndent) ? line.slice(baseIndent.length) : line.replace(/^\s+/, "");
      return `  ${stripped}`;
    })
    .join("\n");
  const tailLine =
    // A covered tail is already the body slice's last line; re-appending it
    // would duplicate. Only an escaped binding becomes an added tail.
    region.tail !== undefined
      ? ""
      : escapee !== undefined
        ? `\n  ${escapee.name}`
        : "";
  const paramsPart = paramTexts.length > 0 ? `${paramTexts.join(", ")}` : "";
  const retPart = returnType !== undefined && returnType !== "unit" ? ` -> ${returnType}` : "";
  const newFn = `fn ${fnName}(${paramsPart})${retPart} {\n${bodyText}${tailLine}\n}`;

  // The insertion: above the enclosing fn, but above its doc comment when one
  // runs up to the declaration's line (the comment stays the enclosing fn's).
  const fnLine = lineStartOf(doc.text, fn.span.start);
  let insertAt = fnLine;
  for (;;) {
    const prevLineEnd = insertAt - 1;
    if (prevLineEnd <= 0 || doc.text[prevLineEnd] !== "\n") break;
    const prevStart = lineStartOf(doc.text, prevLineEnd);
    const prevText = doc.text.slice(prevStart, prevLineEnd);
    if (!/^\s*\/\/(.*)$/.test(prevText)) break;
    insertAt = prevStart;
  }

  // The call site: a plain statement, a `let` for the escaped binding (a
  // rebind, no `let`, for a written-through outer binding), or the tail
  // expression without a semicolon.
  const argsPart = paramNames.join(", ");
  let callText: string;
  if (region.tail !== undefined) {
    callText = `${fnName}(${argsPart})`;
  } else if (escapee !== undefined && escapee.writtenThrough) {
    callText = `${escapee.name} = ${fnName}(${argsPart});`;
  } else if (escapee !== undefined) {
    callText = `${escapee.isMut ? "let mut " : "let "}${escapee.name} = ${fnName}(${argsPart});`;
  } else {
    callText = `${fnName}(${argsPart});`;
  }

  const signature = `fn ${fnName}(${paramsPart})${retPart}`;
  return {
    fnName,
    signature,
    edits: [
      {
        range: spanToRange(doc.text, { start: insertAt, end: insertAt }),
        newText: `${newFn}\n\n`,
      },
      { range: spanToRange(doc.text, region.region), newText: callText },
    ],
  };
}

/** Whether a statement (however nested) carries a `return`. */
function stmtContainsReturn(stmt: Stmt): boolean {
  switch (stmt.kind) {
    case "ReturnStmt":
      return true;
    case "LetStmt":
      return exprContainsReturn(stmt.init);
    case "AssignStmt":
      return exprContainsReturn(stmt.value);
    case "ExprStmt":
      return exprContainsReturn(stmt.expr);
    case "WhileStmt":
      return exprContainsReturn(stmt.cond) || blockContainsReturn(stmt.body);
    case "ForStmt":
      return (
        (stmt.iterable.kind === "range"
          ? (stmt.iterable.start !== undefined && exprContainsReturn(stmt.iterable.start)) ||
            (stmt.iterable.end !== undefined && exprContainsReturn(stmt.iterable.end))
          : exprContainsReturn(stmt.iterable.expr)) ||
        (stmt.second !== undefined &&
          stmt.second.iterable.kind === "expr" &&
          exprContainsReturn(stmt.second.iterable.expr)) ||
        blockContainsReturn(stmt.body)
      );
    default:
      return false;
  }
}

function exprContainsReturn(expr: Expr): boolean {
  switch (expr.kind) {
    case "BlockExpr":
      return blockContainsReturn(expr);
    case "LoopExpr":
      return blockContainsReturn(expr.body);
    case "IfExpr":
      return (
        exprContainsReturn(expr.cond) ||
        blockContainsReturn(expr.thenBranch) ||
        (expr.elseBranch !== undefined &&
          (expr.elseBranch.kind === "BlockExpr" ? blockContainsReturn(expr.elseBranch) : exprContainsReturn(expr.elseBranch)))
      );
    case "MatchExpr":
      return (
        exprContainsReturn(expr.scrutinee) ||
        expr.arms.some((arm) => (arm.guard !== undefined && exprContainsReturn(arm.guard)) || exprContainsReturn(arm.body))
      );
    default:
      return childExprs(expr).some(exprContainsReturn);
  }
}

function blockContainsReturn(block: BlockExpr): boolean {
  return block.stmts.some(stmtContainsReturn) || (block.tail !== undefined && exprContainsReturn(block.tail));
}

/**
 * The readable refusal when the selection carries a `break`/`continue` whose
 * target loop is not fully inside the selection. Loops inside the selection
 * own their unlabeled breaks (the jump stays within the extracted body); a
 * labeled jump is legal only when the labeled loop is inside the selection
 * too. The walk descends through nested statements and expressions, so a
 * `break` inside an `if` inside the selection is judged by the same rule.
 */
function loopExitRefusal(stmts: Stmt[], tail: Expr | undefined): string | undefined {
  const jumpRefusal = (label: string | undefined, inSelectionLoops: string[]): string | undefined => {
    if (label !== undefined) {
      return inSelectionLoops.includes(label)
        ? undefined
        : "the selection jumps to a loop outside it — extract a selection without that `break`/`continue`";
    }
    return inSelectionLoops.length > 0
      ? undefined
      : "the selection breaks or continues a loop outside it — extract a selection without that jump";
  };
  const walkExpr = (expr: Expr, loops: string[]): string | undefined => {
    if (expr.kind === "BlockExpr") return walkBlock(expr, loops);
    if (expr.kind === "IfExpr") {
      if (expr.letPattern !== undefined) {
        const refused = walkExpr(expr.cond, loops);
        if (refused !== undefined) return refused;
        return walkBlock(expr.thenBranch, loops) ?? (expr.elseBranch !== undefined ? walkElse(expr.elseBranch, loops) : undefined);
      }
      const refused = walkExpr(expr.cond, loops);
      if (refused !== undefined) return refused;
      const thenRefusal = walkBlock(expr.thenBranch, loops);
      if (thenRefusal !== undefined) return thenRefusal;
      return expr.elseBranch !== undefined ? walkElse(expr.elseBranch, loops) : undefined;
    }
    if (expr.kind === "MatchExpr") {
      const scrutinee = walkExpr(expr.scrutinee, loops);
      if (scrutinee !== undefined) return scrutinee;
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) {
          const guard = walkExpr(arm.guard, loops);
          if (guard !== undefined) return guard;
        }
        const body = walkExpr(arm.body, loops);
        if (body !== undefined) return body;
      }
      return undefined;
    }
    if (expr.kind === "LoopExpr") {
      // The loop expression is a loop of the selection: its label joins the
      // scope its body's jumps resolve against.
      const inner = expr.label !== undefined ? [...loops, expr.label] : loops;
      return walkBlock(expr.body, inner);
    }
    for (const child of childExprs(expr)) {
      const refused = walkExpr(child, loops);
      if (refused !== undefined) return refused;
    }
    return undefined;
  };
  const walkElse = (branch: BlockExpr | IfExpr, loops: string[]): string | undefined =>
    branch.kind === "BlockExpr" ? walkBlock(branch, loops) : walkExpr(branch, loops);
  const walkBlock = (block: BlockExpr, loops: string[]): string | undefined => {
    for (const stmt of block.stmts) {
      const refused = walkStmt(stmt, loops);
      if (refused !== undefined) return refused;
    }
    return block.tail !== undefined ? walkExpr(block.tail, loops) : undefined;
  };
  const walkStmt = (stmt: Stmt, loops: string[]): string | undefined => {
    switch (stmt.kind) {
      case "BreakStmt":
      case "ContinueStmt":
        return jumpRefusal(stmt.label, loops);
      case "WhileStmt":
      case "ForStmt": {
        const inner = stmt.label !== undefined ? [...loops, stmt.label] : loops;
        const cond =
          stmt.kind === "WhileStmt"
            ? walkExpr(stmt.cond, inner)
            : stmt.kind === "ForStmt"
              ? stmt.iterable.kind === "range"
                ? (stmt.iterable.start !== undefined ? walkExpr(stmt.iterable.start, inner) : undefined) ??
                  (stmt.iterable.end !== undefined ? walkExpr(stmt.iterable.end, inner) : undefined)
                : walkExpr(stmt.iterable.expr, inner)
              : undefined;
        if (cond !== undefined) return cond;
        return walkBlock(stmt.body, inner);
      }
      case "LetStmt":
        return walkExpr(stmt.init, loops);
      case "AssignStmt":
        return walkExpr(stmt.value, loops);
      case "ExprStmt":
        return walkExpr(stmt.expr, loops);
      case "ReturnStmt":
        return stmt.value !== undefined ? walkExpr(stmt.value, loops) : undefined;
      default:
        return undefined;
    }
  };
  for (const stmt of stmts) {
    const refused = walkStmt(stmt, []);
    if (refused !== undefined) return refused;
  }
  return tail !== undefined ? walkExpr(tail, []) : undefined;
}
