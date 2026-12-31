/**
 * The language server's own lint warnings: the camelCase, discarded-result,
 * float-equality and cycle-assignment checks behind `withLints` and the
 * `W00xx` codes the diagnostics page documents.
 */

import type { AssignStmt, BinaryExpr, BlockExpr, CallExpr, DestructurePattern, Diagnostic, Expr, ExprStmt, FnDecl, IdentExpr, Param, Pattern, RhoType, Span, Stmt, StructDef, Token } from "./compiler-types.js";
import { formatRhoType, type AnalysisDoc } from "./doc.js";
import { lintCode, lintSeverity } from "@play-rho/compiler/lint-rules";
import { validateRenameName } from "./rename.js";

// ---------------------------------------------------------------------------
// The camelCase lint (W0014, the language server's naming voice)
// ---------------------------------------------------------------------------

/**
 * The camelCase lint (W0014): the language server's WARNING for a declared
 * function, method, parameter or local binding whose name does not start
 * lowercase — `fn Double(...)`, `let Total = ...` — the camelCase half of
 * spec/style.md's naming laws that no checker diagnostic names. The checker's
 * naming lint (W0002) owns the underscore shapes (`text_sub`) and the
 * non-PascalCase type names (`csvPlan`); a name that merely starts uppercase
 * trips neither, so this lint is the missing voice. It is LSP-side analysis
 * over the same parsed AST every query walks — deliberately not a checker
 * diagnostic (naming stays convention in 0.1.x; the checker's error surface
 * stays fixed for the tools that enumerate it) — and every message ends with
 * the checker-shaped trailing `(write '...')` clause carrying the style-guide
 * spelling, so the rename quick fix keys on the message exactly as it does
 * for W0002.
 *
 * Reported once per declaration span, never on uses. The walk mirrors the
 * checker's local-coverage law: function, method and trait-method names,
 * every parameter (`self` excepted), `let` bindings and their destructured
 * names, `for` loop and index variables, closure parameters, and every
 * match-pattern binding (an `IdentPat`, a struct pattern's shorthand and
 * renamed fields, nested tuple and variant fields).
 *
 * Not linted here, each for the reason another owner states: type, trait and
 * enum-member names (W0002's PascalCase law), names carrying an underscore
 * anywhere (W0002's own warning — reporting the same span twice would
 * double-squiggle one declaration), `extern` names (they mirror the host
 * ABI's own spellings, WASI's included), file and module names (the project
 * driver owns module names under E0200), and type parameters (`T`, `K` —
 * PascalCase is their own convention, and they are not values).
 *
 * The allowlist, documented in spec/style.md beside the law it serves:
 * single-letter names of either case (`x`, `i`, `T` as a value — the shape
 * generic parameters train readers to accept), and `self` with the wildcard
 * `_` (the language writes both). Everything else that starts uppercase
 * warns.
 */
export const CAMELCASE_LINT_CODE = lintCode("camelcase-law");

/** True for a name the camelCase law accepts: it starts lowercase. */
function isCamelCaseName(name: string): boolean {
  const first = name.charCodeAt(0);
  return first >= 97 && first <= 122;
}

/**
 * The style-guide spelling of a name that broke the camelCase law, the same
 * shape the checker's camelCaseSuggestion spells for its underscore warning:
 * shouting acronym members fold (`CSVParser` -> `csvParser` through
 * `CsvParser`), the first character lowercases (`Total` -> `total`). The
 * underscore word-splitting never applies — the lint skips underscore names,
 * which are W0002's to report.
 */
function camelCaseSpelling(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name[i]!;
    const prev = name[i - 1];
    const next = name[i + 1];
    const upper = ch >= "A" && ch <= "Z";
    const prevUpper = prev !== undefined && prev >= "A" && prev <= "Z";
    const nextLower = next !== undefined && next >= "a" && next <= "z";
    // The first character always lowercases; every other uppercase folds
    // only when it shouts (follows an uppercase with no lowercase after).
    out += i === 0 || (upper && prevUpper && !nextLower) ? ch.toLowerCase() : ch;
  }
  return out;
}

/** One declaration the lint walks past: the bare name, its span and its law. */
interface LintBinding {
  name: string;
  nameSpan: Span;
  kind: "function" | "local";
}

function lintParams(params: Param[], out: LintBinding[]): void {
  for (const param of params) {
    if (param.isSelf) continue;
    out.push({ name: param.name, nameSpan: param.nameSpan, kind: "local" });
  }
}

function lintFnDecl(fn: FnDecl, out: LintBinding[]): void {
  out.push({ name: fn.name, nameSpan: fn.nameSpan, kind: "function" });
  lintParams(fn.params, out);
  lintBindingsInBlock(fn.body, out);
}

function lintDestructure(pattern: DestructurePattern, out: LintBinding[]): void {
  for (const elem of pattern.elems) {
    if (elem.kind === "name") {
      if (!elem.wildcard) out.push({ name: elem.name, nameSpan: elem.nameSpan, kind: "local" });
    } else {
      lintDestructure(elem.pattern, out);
    }
  }
}

function lintBindingsInPattern(pattern: Pattern, out: LintBinding[]): void {
  switch (pattern.kind) {
    case "IdentPat":
      out.push({ name: pattern.name, nameSpan: pattern.span, kind: "local" });
      return;
    case "TypedBindPat":
      out.push({ name: pattern.name, nameSpan: pattern.nameSpan, kind: "local" });
      return;
    case "TuplePat":
      for (const elem of pattern.elems) lintBindingsInPattern(elem, out);
      return;
    case "VariantPat":
      for (const field of pattern.fields) lintBindingsInPattern(field, out);
      return;
    case "StructPat":
      // The field names name the struct's own fields (uses); the sub-patterns
      // carry the bindings — a shorthand `Point { x, y }` parses to IdentPats.
      for (const field of pattern.fields) lintBindingsInPattern(field.pattern, out);
      return;
    case "OrPat":
      for (const alt of pattern.alts) lintBindingsInPattern(alt, out);
      return;
    case "AtPat":
      out.push({ name: pattern.name, nameSpan: pattern.nameSpan, kind: "local" });
      lintBindingsInPattern(pattern.pattern, out);
      return;
    case "SlicePat":
      for (const elem of pattern.prefix) lintBindingsInPattern(elem, out);
      if (pattern.rest?.name !== undefined && pattern.rest.nameSpan !== undefined) {
        out.push({ name: pattern.rest.name, nameSpan: pattern.rest.nameSpan, kind: "local" });
      }
      return;
    default:
      return; // wildcards, literals, ranges and error patterns bind nothing
  }
}

function lintBindingsInBlock(block: BlockExpr, out: LintBinding[]): void {
  for (const stmt of block.stmts) lintBindingsInStmt(stmt, out);
  if (block.tail !== undefined) lintBindingsInExpr(block.tail, out);
}

function lintBindingsInStmt(stmt: Stmt, out: LintBinding[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      // With a destructuring pattern, `name`/`nameSpan` are the parser's
      // placeholders — the element list is the binding list.
      if (stmt.destructure === undefined) {
        out.push({ name: stmt.name, nameSpan: stmt.nameSpan, kind: "local" });
      } else {
        lintDestructure(stmt.destructure, out);
      }
      lintBindingsInExpr(stmt.init, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") lintBindingsInExpr(stmt.target.object, out);
      else if (stmt.target.kind === "IndexTarget") {
        for (const idx of stmt.target.indices) lintBindingsInExpr(idx, out);
      }
      lintBindingsInExpr(stmt.value, out);
      return;
    case "WhileStmt":
      if (stmt.letPattern !== undefined) lintBindingsInPattern(stmt.letPattern, out);
      lintBindingsInExpr(stmt.cond, out);
      lintBindingsInBlock(stmt.body, out);
      return;
    case "ForStmt":
      if (stmt.destructure === undefined) {
        out.push({ name: stmt.name, nameSpan: stmt.nameSpan, kind: "local" });
      } else {
        lintDestructure(stmt.destructure, out);
      }
      if (stmt.indexName !== undefined && stmt.indexNameSpan !== undefined) {
        out.push({ name: stmt.indexName, nameSpan: stmt.indexNameSpan, kind: "local" });
      }
      if (stmt.second !== undefined) {
        out.push({ name: stmt.second.name, nameSpan: stmt.second.nameSpan, kind: "local" });
      }
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) lintBindingsInExpr(stmt.iterable.start, out);
        if (stmt.iterable.end !== undefined) lintBindingsInExpr(stmt.iterable.end, out);
      } else {
        lintBindingsInExpr(stmt.iterable.expr, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        lintBindingsInExpr(stmt.second.iterable.expr, out);
      }
      lintBindingsInBlock(stmt.body, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) lintBindingsInExpr(stmt.value, out);
      return;
    case "DeferStmt":
      lintBindingsInStmt(stmt.stmt, out);
      return;
    case "ExprStmt":
      lintBindingsInExpr(stmt.expr, out);
      return;
    default:
      return; // break/continue bind nothing
  }
}

function lintBindingsInExpr(expr: Expr, out: LintBinding[]): void {
  switch (expr.kind) {
    case "LoopExpr":
      lintBindingsInBlock(expr.body, out);
      return;
    case "UnaryExpr":
      lintBindingsInExpr(expr.operand, out);
      return;
    case "BinaryExpr":
      lintBindingsInExpr(expr.left, out);
      lintBindingsInExpr(expr.right, out);
      return;
    case "CallExpr":
      lintBindingsInExpr(expr.callee, out);
      for (const arg of expr.args) lintBindingsInExpr(arg, out);
      return;
    case "FieldExpr":
      lintBindingsInExpr(expr.object, out);
      return;
    case "IndexExpr":
      lintBindingsInExpr(expr.object, out);
      for (const idx of expr.indices) lintBindingsInExpr(idx, out);
      return;
    case "TryExpr":
    case "CastExpr":
      lintBindingsInExpr(expr.expr, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") lintBindingsInExpr(part.expr, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) lintBindingsInExpr(field.value, out);
      return;
    case "BlockExpr":
      lintBindingsInBlock(expr, out);
      return;
    case "IfExpr":
      if (expr.letPattern !== undefined) lintBindingsInPattern(expr.letPattern, out);
      lintBindingsInExpr(expr.cond, out);
      lintBindingsInBlock(expr.thenBranch, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") lintBindingsInExpr(expr.elseBranch, out);
        else lintBindingsInBlock(expr.elseBranch, out);
      }
      return;
    case "MatchExpr":
      lintBindingsInExpr(expr.scrutinee, out);
      for (const arm of expr.arms) {
        lintBindingsInPattern(arm.pattern, out);
        if (arm.guard !== undefined) lintBindingsInExpr(arm.guard, out);
        lintBindingsInExpr(arm.body, out);
      }
      return;
    case "ClosureExpr":
      lintParams(expr.params, out);
      lintBindingsInBlock(expr.body, out);
      return;
    default:
      return; // literals, identifiers, paths and the collection literals bind nothing
  }
}

/**
 * The camelCase lint's warnings over the document's own declarations: one
 * WARNING per function, method, parameter or local binding whose name starts
 * uppercase (with the allowlist and the W0002 boundary applied), in source
 * order — ready to append to the checker's own diagnostics.
 */
export function camelCaseLint(doc: AnalysisDoc): Diagnostic[] {
  const bindings: LintBinding[] = [];
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
        lintFnDecl(item, bindings);
        break;
      case "TraitDecl":
        for (const method of item.methods) {
          bindings.push({ name: method.name, nameSpan: method.nameSpan, kind: "function" });
          lintParams(method.params, bindings);
        }
        break;
      case "ImplDecl":
        for (const method of item.methods) lintFnDecl(method, bindings);
        break;
      default:
        break;
    }
  }

  const seen = new Set<number>();
  const diagnostics: Diagnostic[] = [];
  for (const binding of bindings) {
    const bare = binding.name.includes(".")
      ? binding.name.slice(binding.name.lastIndexOf(".") + 1)
      : binding.name;
    if (bare === "<error>" || bare === "self" || bare === "_") continue;
    // An underscore anywhere is W0002's declaration, not this lint's.
    if (bare.includes("_")) continue;
    // The allowlist: single-letter names of either case.
    if (bare.length === 1) continue;
    if (isCamelCaseName(bare)) continue;
    if (seen.has(binding.nameSpan.start)) continue;
    seen.add(binding.nameSpan.start);
    const what = binding.kind === "function" ? "functions and methods" : "locals";
    const suggestion = camelCaseSpelling(bare);
    const renameable = validateRenameName(suggestion) === undefined;
    const write = renameable ? ` (write '${suggestion}')` : "";
    diagnostics.push({
      severity: lintSeverity(CAMELCASE_LINT_CODE),
      message: `'${bare}' is not camelCase — ${what} are camelCase per spec/style.md's naming laws${write}`,
      start: binding.nameSpan.start,
      end: binding.nameSpan.end,
      code: CAMELCASE_LINT_CODE,
      // The rename-to-the-suggested-spelling quick fix reads this instead of
      // parsing the `(write '...')` clause out of the message.
      ...(renameable && suggestion !== bare
        ? { data: { fix: "rename-style", name: bare, suggested: suggestion } }
        : {}),
    });
  }
  diagnostics.sort((a, b) => a.start - b.start);
  return diagnostics;
}

// ---------------------------------------------------------------------------
// Style lints: discarded results (W0015), float equality (W0016) and the
// direct reference cycle (W0017)
// ---------------------------------------------------------------------------

/**
 * The discarded-result lint (W0015): an expression statement that computes a
 * value of a kept type and drops it on the floor — `1 + 2;`, `n;`,
 * `point.name;` — a value no call could hand back later. A statement whose
 * expression is a call (or a `?` unwrap of one) stays silent: acting through
 * side effects and ignoring the return is rho's own idiom (`a.pop();` in a
 * shrink loop), and the analysis cannot know a call's intent. The checker
 * already warns on the `if`-without-else shape (W0001); this lint continues
 * that voice over the other statement shapes, answered from the checker's
 * own `typeOf` table. `error`-typed and unresolved expressions stay silent —
 * a broken program is the checker's voice, not the lint's.
 */
export const DISCARDED_RESULT_LINT_CODE = lintCode("discarded-result");

/**
 * The float-equality lint (W0016): `==` / `!=` between two computed
 * `f32`/`f64` operands — two values rounding built on the way to each other,
 * where exact equality almost never holds. rho's exact comparisons that ARE
 * deliberate stay quiet: a written constant anchors one side (`x == 0.0`,
 * `v == 1.0 / 0.0` — exact by construction), and a self-comparison
 * (`x != x`) is the NaN probe. The warning names an epsilon comparison and
 * offers no quick fix — the right epsilon (or the deliberate exact spelling)
 * is the program's own decision, not the editor's.
 */
export const FLOAT_EQUALITY_LINT_CODE = lintCode("float-equality");

/**
 * The reference-cycle lint (W0017): an assignment or push that stores an
 * object into a slot of itself — `a.next = Some(a);`,
 * `a.kids.push(a);` — the one self-reference the language can check at the
 * write. Reference counting cannot free a cycle (no cycle collector; the
 * shape is pinned leaking through the real pipeline: the objects stay
 * counted live forever), so the write is a defect every time. rho's
 * legitimate shapes stay quiet, each for a stated reason: a chain step
 * (`a.next = Some(b)`) stores another object and frees normally; a
 * field write-back (`r.acc = r.acc | bit`) only reads the receiver; the
 * weak spelling (`a.next = Some(Weak.new(a))`) observes without
 * keeping alive; and a self-referential TYPE definition (a `Tree` enum with
 * `Fork(Tree[T], Tree[T])`, a `Json.Arr(Array[Json])` payload) cannot tie
 * a knot without one of these mutating stores, so the type shape itself is
 * nobody's defect — the corpus's recursive types are exactly such value
 * trees. A call to a plain function or method stays silent too: it could
 * transform its argument, and a lint that guesses would cry wolf. The
 * two-step mutual cycle (`a.next = Some(b); b.next = Some(a);`) needs
 * cross-statement flow the lint does not attempt — the host's exit-time
 * leak check remains its detector. The warning names `Weak.new`/`.upgrade()`
 * cross-statement flow the lint does not attempt — README's exit-time leak
 * check remains its detector. The warning names `Weak.new`/`.upgrade()`
 * because breaking the cycle with a weak reference is the documented
 * remedy, and offers no quick fix — which side turns weak is the
 * program's own decision.
 */
export const CYCLE_LINT_CODE = lintCode("reference-cycle");

/**
 * The lint codes the language server allocates, in order. The compiler's
 * checker-side warning rows end at W0002 — the deprecation lint that held
 * W0014 left with the bare constructors it warned on, and the block
 * renumbered — so the server's lint voice starts at W0014 and continues
 * append-only: no gap, no re-use (spec/internals/diagnostics.md's
 * allocation law; pinned by the lsp test suites).
 */
export const LSP_LINT_CODES: readonly string[] = [
  CAMELCASE_LINT_CODE,
  DISCARDED_RESULT_LINT_CODE,
  FLOAT_EQUALITY_LINT_CODE,
  CYCLE_LINT_CODE,
];

/** True for a code the language server's lint voice allocated (not the checker's). */
export function isLintDiagnostic(code: string | undefined): boolean {
  return code !== undefined && (LSP_LINT_CODES as readonly string[]).includes(code);
}

/** True when `t` is the `unit` type: the value an expression statement may drop. */
function isUnitType(t: RhoType): boolean {
  return t.kind === "prim" && t.name === "unit";
}

/** True when `t` is a `f32`/`f64`: the operand shape float equality warns on. */
function isFloatType(t: RhoType): boolean {
  return t.kind === "prim" && (t.name === "f32" || t.name === "f64");
}

/**
 * Every lint warning over the document, source order, ready to append after
 * the checker's diagnostics. The camelCase lint answers on the AST alone;
 * the type-reading lints run only when the checker's tables are present
 * (the parse fallback leaves the doc without `analysis`, and those lints
 * stay silent rather than guess).
 */
export function lintWarnings(doc: AnalysisDoc): Diagnostic[] {
  const diagnostics = camelCaseLint(doc);
  if (doc.analysis !== undefined) {
    diagnostics.push(...styleLints(doc));
  }
  diagnostics.sort((a, b) => a.start - b.start);
  return diagnostics;
}

/**
 * The type-reading lints over the whole module, source order: one combined
 * walk over statements and expressions (the same shape the camelCase
 * binding walk uses), reading types only from the checker's own `typeOf`
 * table — no inference, no guesses, one Map lookup per site.
 */
function styleLints(doc: AnalysisDoc): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
        lintBlock(item.body, doc, diagnostics);
        break;
      case "ImplDecl":
        for (const method of item.methods) lintBlock(method.body, doc, diagnostics);
        break;
      default:
        break; // structs, enums, imports, traits (sigs only) and externs carry no statements
    }
  }
  diagnostics.sort((a, b) => a.start - b.start);
  return diagnostics;
}

/** The statements and tail expression of one block, in walk order. */
function lintBlock(block: BlockExpr, doc: AnalysisDoc, out: Diagnostic[]): void {
  for (const stmt of block.stmts) lintStmt(stmt, doc, out);
  if (block.tail !== undefined) lintExpr(block.tail, doc, out);
}

function lintStmt(stmt: Stmt, doc: AnalysisDoc, out: Diagnostic[]): void {
  switch (stmt.kind) {
    case "LetStmt":
      lintExpr(stmt.init, doc, out);
      return;
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") lintExpr(stmt.target.object, doc, out);
      else if (stmt.target.kind === "IndexTarget") {
        lintExpr(stmt.target.object, doc, out);
        for (const idx of stmt.target.indices) lintExpr(idx, doc, out);
      }
      lintExpr(stmt.value, doc, out);
      lintCycleAssignment(stmt, doc, out);
      return;
    case "WhileStmt":
      lintExpr(stmt.cond, doc, out);
      lintBlock(stmt.body, doc, out);
      return;
    case "ForStmt":
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) lintExpr(stmt.iterable.start, doc, out);
        if (stmt.iterable.end !== undefined) lintExpr(stmt.iterable.end, doc, out);
      } else {
        lintExpr(stmt.iterable.expr, doc, out);
      }
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        lintExpr(stmt.second.iterable.expr, doc, out);
      }
      lintBlock(stmt.body, doc, out);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) lintExpr(stmt.value, doc, out);
      return;
    case "DeferStmt":
      lintStmt(stmt.stmt, doc, out);
      return;
    case "ExprStmt":
      lintExpr(stmt.expr, doc, out);
      lintDiscardedResult(stmt, doc, out);
      return;
    default:
      return; // break/continue carry no expressions
  }
}

function lintExpr(expr: Expr, doc: AnalysisDoc, out: Diagnostic[]): void {
  switch (expr.kind) {
    case "UnaryExpr":
      lintExpr(expr.operand, doc, out);
      return;
    case "BinaryExpr":
      lintExpr(expr.left, doc, out);
      lintExpr(expr.right, doc, out);
      lintFloatEquality(expr, doc, out);
      return;
    case "CallExpr":
      lintExpr(expr.callee, doc, out);
      for (const arg of expr.args) lintExpr(arg, doc, out);
      lintCyclePush(expr, doc, out);
      return;
    case "FieldExpr":
      lintExpr(expr.object, doc, out);
      return;
    case "IndexExpr":
      lintExpr(expr.object, doc, out);
      for (const idx of expr.indices) lintExpr(idx, doc, out);
      return;
    case "TryExpr":
    case "CastExpr":
      lintExpr(expr.expr, doc, out);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") lintExpr(part.expr, doc, out);
      }
      return;
    case "StructLitExpr":
      for (const field of expr.fields) lintExpr(field.value, doc, out);
      return;
    case "BlockExpr":
      lintBlock(expr, doc, out);
      return;
    case "IfExpr":
      lintExpr(expr.cond, doc, out);
      lintBlock(expr.thenBranch, doc, out);
      if (expr.elseBranch !== undefined) {
        if (expr.elseBranch.kind === "IfExpr") lintExpr(expr.elseBranch, doc, out);
        else lintBlock(expr.elseBranch, doc, out);
      }
      return;
    case "MatchExpr":
      lintExpr(expr.scrutinee, doc, out);
      for (const arm of expr.arms) {
        if (arm.guard !== undefined) lintExpr(arm.guard, doc, out);
        lintExpr(arm.body, doc, out);
      }
      return;
    case "LoopExpr":
      lintBlock(expr.body, doc, out);
      return;
    case "ClosureExpr":
      lintBlock(expr.body, doc, out);
      return;
    default:
      return; // literals, identifiers, paths and the collection literals hold no subexpressions
  }
}

/**
 * The discarded-result warning for one expression statement, when its value
 * is a kept type and the shape is not a call (or a `?` unwrap of one) —
 * see `DISCARDED_RESULT_LINT_CODE` for the law and its call idiom boundary.
 */
function lintDiscardedResult(stmt: ExprStmt, doc: AnalysisDoc, out: Diagnostic[]): void {
  switch (stmt.expr.kind) {
    case "CallExpr":
    case "TryExpr": // a call's result is the caller's to ignore (the pop idiom)
      return;
    case "IntLitExpr":
    case "FloatLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "StringLitExpr":
    case "UnitLitExpr":
      // A bare constant statement (`0;`) computes nothing and reads nothing:
      // a no-op filler body, not a discarded value.
      return;
    default:
      break;
  }
  const type = doc.analysis?.typeOf.get(stmt.expr);
  if (type === undefined || type.kind === "error" || isUnitType(type)) return;
  const span = stmt.expr.span;
  out.push({
    severity: lintSeverity(DISCARDED_RESULT_LINT_CODE),
    message:
      `this statement's value of type '${formatRhoType(type)}' is discarded — ` +
      "no call produced it, so nothing else can read it (assign it, " +
      "'let _ = ...;', if the discard is deliberate)",
    start: span.start,
    end: span.end,
    code: DISCARDED_RESULT_LINT_CODE,
  });
}

/** The float-equality warning for one binary comparison, when an operand is a float. */
function lintFloatEquality(expr: BinaryExpr, doc: AnalysisDoc, out: Diagnostic[]): void {
  if (expr.op !== "==" && expr.op !== "!=") return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  const left = analysis.typeOf.get(expr.left);
  const right = analysis.typeOf.get(expr.right);
  const isFloat = (t: RhoType | undefined): boolean => t !== undefined && isFloatType(t);
  if (!isFloat(left) && !isFloat(right)) return;
  // The deliberate shapes stay quiet: one side a written constant (exact by
  // construction), or both sides the same name (the NaN probe `x != x`).
  if (isLiteralAnchored(expr.left) || isLiteralAnchored(expr.right)) return;
  if (isSameName(expr.left, expr.right)) return;
  const operand = isFloat(left) ? left! : right!;
  const opSpan = operatorSpan(doc.tokens, expr.left.span.end, expr.right.span.start, expr.op);
  const span = opSpan ?? expr.span;
  out.push({
    severity: lintSeverity(FLOAT_EQUALITY_LINT_CODE),
    message:
      `'${expr.op}' on computed '${formatRhoType(operand)}' operands compares floats exactly — ` +
      "rounding makes it almost never hold; compare with an epsilon " +
      "(e.g. '(a - b).abs() < eps'), or anchor one side to a written " +
      "constant if the exact comparison is intended",
    start: span.start,
    end: span.end,
    code: FLOAT_EQUALITY_LINT_CODE,
  });
}

/**
 * True when the expression is a written constant: every leaf is a numeric
 * literal (`0.0`, `1.0 / 0.0`, `0.0 - 0.5`, `-1.0`) — exact by construction,
 * the spelling rho's exactness code uses to state intent. Anything that
 * reads a value (a name, a field, an index, a call) is computed.
 */
function isLiteralAnchored(expr: Expr): boolean {
  switch (expr.kind) {
    case "FloatLitExpr":
    case "IntLitExpr":
      return true;
    case "UnaryExpr":
      return isLiteralAnchored(expr.operand);
    case "BinaryExpr":
      return isLiteralAnchored(expr.left) && isLiteralAnchored(expr.right);
    default:
      return false;
  }
}

/** True when both sides are the same plain name: `x != x`, the NaN probe. */
function isSameName(left: Expr, right: Expr): boolean {
  return left.kind === "IdentExpr" && right.kind === "IdentExpr" && left.name === right.name;
}

/**
 * The root identifier of a place expression: `a`, `a.next` and `a.kids[i]`
 * all root to `a`. Null when the chain starts anywhere but a plain name
 * (`f(x).kids`) — the lint answers only on traceable local receivers, since
 * a name written at one site is one binding and therefore one object.
 */
function rootIdent(expr: Expr): IdentExpr | null {
  switch (expr.kind) {
    case "IdentExpr":
      return expr;
    case "FieldExpr":
    case "IndexExpr":
      return rootIdent(expr.object);
    default:
      return null;
  }
}

/**
 * True when `t`'s shape can hold a reference to a value of struct `def`:
 * the struct itself, or an aggregate wrapping it (an enum payload, an array
 * element, a map key or value, a set element, a fn capture). A `weak` slot
 * breaks the chain — it observes without keeping alive — so `Weak[...]`
 * contains nothing, and the plain primitives, `Bytes` and `dyn` never do.
 *
 * The walk's `seen` set holds the type objects already being walked above:
 * the checker interns every type, so a recursive shape revisits the very
 * same object (`Json.Arr(Array[Json])`, `Tree[i32]`'s `Fork(Tree[i32], …)`)
 * and bottoms out there, while a genuinely deeper nesting
 * (`Option[Option[Node]]`) is a different object each level and walks on.
 */
function typeContainsStructDef(t: RhoType | undefined, def: StructDef, seen: Set<RhoType>): boolean {
  if (t === undefined || seen.has(t)) return false;
  switch (t.kind) {
    case "struct":
      if (t.def === def) return true;
      seen.add(t);
      return t.def.fields.some((f) => typeContainsStructDef(f.type, def, seen));
    case "enum":
      seen.add(t);
      return t.def.variants.some((v) => v.slots.some((s) => typeContainsStructDef(s.type, def, seen)));
    case "array":
      seen.add(t);
      return typeContainsStructDef(t.elem, def, seen);
    case "map":
      seen.add(t);
      return typeContainsStructDef(t.key, def, seen) || typeContainsStructDef(t.val, def, seen);
    case "set":
      seen.add(t);
      return typeContainsStructDef(t.elem, def, seen);
    case "fn":
      seen.add(t);
      return t.params.some((p) => typeContainsStructDef(p, def, seen)) || typeContainsStructDef(t.ret, def, seen);
    case "weak":
    case "dyn":
    case "prim":
    case "bytes":
    case "error":
    case "handle":
      return false;
  }
}

/**
 * True when `value` hands the object `name` over unchanged: the name
 * itself, or wrapped in a constructor or literal that stores its parts as
 * they are (`Some(a)`, `Pair { first: a }`, `[a]`, `(a, b)`). A
 * call to a plain function or method transforms its argument, so nothing
 * else counts — the lint stays silent rather than guess (a missed cycle is
 * the leak check's business; a wrong one is the lint's own failure).
 */
function carriesValue(value: Expr, name: string, typeOf: Map<Expr, RhoType>): boolean {
  switch (value.kind) {
    case "IdentExpr":
      return value.name === name;
    case "CallExpr": {
      // An enum constructor stores its payloads unchanged (`Some(a)`).
      const t = typeOf.get(value);
      return t !== undefined && t.kind === "enum" && value.args.some((a) => carriesValue(a, name, typeOf));
    }
    case "StructLitExpr":
      return value.fields.some((f) => carriesValue(f.value, name, typeOf));
    case "TupleExpr":
    case "ArrayLitExpr":
    case "SetLitExpr":
      return value.elems.some((elem) => carriesValue(elem, name, typeOf));
    case "MapLitExpr":
      return value.entries.some((en) => carriesValue(en.key, name, typeOf) || carriesValue(en.value, name, typeOf));
    default:
      return false;
  }
}

/** The cycle warning's message: the shape, the law, the remedy. */
function cycleMessage(what: string, name: string): string {
  return (
    `this ${what} stores '${name}' inside itself — a reference cycle: ` +
    "reference counting cannot free it, so the objects stay live forever " +
    `(break the cycle: store 'Weak.new(${name})' instead and read it back ` +
    "with '.upgrade()', or remove the self-reference)"
  );
}

/**
 * The reference-cycle warning for one assignment, when the place's root is
 * a struct-typed local and the stored value is that same object (possibly
 * wrapped in a constructor or literal that stores it unchanged) — see
 * `CYCLE_LINT_CODE` for the law and its quiet shapes.
 */
function lintCycleAssignment(stmt: AssignStmt, doc: AnalysisDoc, out: Diagnostic[]): void {
  if (stmt.op !== "=") return; // a compound assignment stores the operator impl's result, not the written value
  if (stmt.target.kind !== "FieldTarget" && stmt.target.kind !== "IndexTarget") return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  const root = rootIdent(stmt.target.object);
  if (root === null) return;
  const rootType = analysis.typeOf.get(root);
  if (rootType === undefined || rootType.kind !== "struct") return;
  if (!typeContainsStructDef(analysis.typeOf.get(stmt.value), rootType.def, new Set<RhoType>())) return;
  if (!carriesValue(stmt.value, root.name, analysis.typeOf)) return;
  out.push({
    severity: lintSeverity(CYCLE_LINT_CODE),
    message: cycleMessage("assignment", root.name),
    start: stmt.span.start,
    end: stmt.span.end,
    code: CYCLE_LINT_CODE,
  });
}

/**
 * The reference-cycle warning for one `push`, when the call is the builtin
 * array/bytes push (the method that stores its argument in the receiver's
 * buffer), the receiver roots to a struct-typed local, and an argument is
 * that same object — `a.kids.push(a)`. A user-defined `push` method could
 * ignore its argument, so only the builtin's store semantics count.
 */
function lintCyclePush(expr: CallExpr, doc: AnalysisDoc, out: Diagnostic[]): void {
  const callee = expr.callee;
  if (callee.kind !== "FieldExpr" || callee.field !== "push") return;
  const analysis = doc.analysis;
  if (analysis === undefined) return;
  const builtin = analysis.builtinCalls.get(expr);
  if (builtin === undefined || (builtin.kind !== "array_push" && builtin.kind !== "bytes_push")) return;
  const root = rootIdent(callee.object);
  if (root === null) return;
  const rootType = analysis.typeOf.get(root);
  if (rootType === undefined || rootType.kind !== "struct") return;
  for (const arg of expr.args) {
    if (!typeContainsStructDef(analysis.typeOf.get(arg), rootType.def, new Set<RhoType>())) continue;
    if (!carriesValue(arg, root.name, analysis.typeOf)) continue;
    out.push({
      severity: lintSeverity(CYCLE_LINT_CODE),
      message: cycleMessage("push", root.name),
      start: expr.span.start,
      end: expr.span.end,
      code: CYCLE_LINT_CODE,
    });
    return; // one warning per call, however many arguments carry the object
  }
}

/**
 * The operator token between two expressions' spans, by a binary search into
 * the token stream and a bounded forward scan — the region between the
 * operands is a handful of tokens. Null when the operator cannot be located
 * (the caller widens to the whole binary expression's span).
 */
function operatorSpan(tokens: Token[], from: number, to: number, op: string): Span | null {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid]!.span.end <= from) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < tokens.length && tokens[i]!.span.start < to; i++) {
    const tok = tokens[i]!;
    if (tok.text === op) return tok.span;
  }
  return null;
}
