// Static divergence and return containment walks over bodies.

import {
  BinaryExpr,
  BlockExpr,
  BreakStmt,
  CallExpr,
  ClosureExpr,
  ContinueStmt,
  Expr,
  FieldExpr,
  ForStmt,
  IfExpr,
  LoopExpr,
  MatchExpr,
  ReturnStmt,
  StringLitExpr,
  StructLitExpr,
  UnaryExpr,
  WhileStmt,
} from "../ast.js";

/** Check whether a block unconditionally diverges via return/break/continue. */
/**
 * Whether control can never fall out of `block`: it returns, breaks, or
 * continues on every path. The checker types such blocks as the expected
 * type (their fall-through value is unreachable); the lowerer uses the same
 * predicate to know when a match arm's completed path is provably dead.
 */
export function blockDiverges(block: BlockExpr): boolean {
  for (const stmt of block.stmts) {
    if (
      stmt.kind === "ReturnStmt" ||
      stmt.kind === "BreakStmt" ||
      stmt.kind === "ContinueStmt"
    ) {
      return true;
    }
    if (stmt.kind === "ExprStmt" && exprDiverges(stmt.expr)) {
      return true;
    }
  }
  return block.tail !== undefined && exprDiverges(block.tail);
}

/**
 * Whether any `break` appears in `block` — the predicate that decides a
 * `loop`'s divergence. Closures are EXCLUDED: a break inside a closure
 * targets the closure's own loops (the label law — a closure body starts
 * with an empty label stack), never the loop whose divergence is being
 * decided. Everything else descends: nested loops, if branches, match arms
 * and guard expressions all may name this loop through a label.
 */
export function containsBreak(block: BlockExpr): boolean {
  for (const stmt of block.stmts) {
    if (stmt.kind === "BreakStmt") return true;
    if (stmt.kind === "WhileStmt" && containsBreak(stmt.body)) return true;
    if (stmt.kind === "ForStmt" && containsBreak(stmt.body)) return true;
    if (stmt.kind === "ExprStmt" && exprContainsBreak(stmt.expr)) return true;
  }
  // The block's tail expression is a statement position the same way: a
  // `loop` whose only `break` sits in a trailing `if` (or a chain of them)
  // CAN fall out — the conservative divergence proof must not read it as
  // an infinite loop, or the must-return law stays silent while control
  // walks off the function's end when the break fires.
  return block.tail !== undefined && exprContainsBreak(block.tail);
}

function exprContainsBreak(expr: Expr): boolean {
  switch (expr.kind) {
    case "BlockExpr":
      return containsBreak(expr);
    case "LoopExpr":
      return containsBreak(expr.body);
    case "ClosureExpr":
      // The closure's breaks belong to the closure's own loop scope.
      return false;
    case "IfExpr":
      return (
        exprContainsBreak(expr.cond) ||
        containsBreak(expr.thenBranch) ||
        (expr.elseBranch !== undefined &&
          (expr.elseBranch.kind === "IfExpr"
            ? exprContainsBreak(expr.elseBranch)
            : containsBreak(expr.elseBranch)))
      );
    case "MatchExpr":
      if (exprContainsBreak(expr.scrutinee)) return true;
      return expr.arms.some(
        (arm) =>
          (arm.guard !== undefined && exprContainsBreak(arm.guard)) ||
          exprContainsBreak(arm.body),
      );
    default:
      return false;
  }
}

export function exprDiverges(expr: Expr): boolean {
  if (expr.kind === "BlockExpr") return blockDiverges(expr);
  if (expr.kind === "LoopExpr") {
    // A `loop` whose body carries no `break` anywhere is proven divergence,
    // exactly like the transfer statements (closures excluded — see
    // containsBreak). The conservative scan drives the dead-code and
    // must-return predicates; the loop's own TYPE answers through the
    // resolved break targets in checkLoopExpr.
    return !containsBreak(expr.body);
  }
  if (expr.kind === "IfExpr" && expr.elseBranch !== undefined) {
    const thenDiv = blockDiverges(expr.thenBranch);
    const elseDiv =
      expr.elseBranch.kind === "IfExpr"
        ? exprDiverges(expr.elseBranch)
        : blockDiverges(expr.elseBranch);
    return thenDiv && elseDiv;
  }
  if (expr.kind === "MatchExpr") {
    // A match diverges only when every arm provably does: an unguarded arm
    // whose body diverges. A guarded arm may fall through to the next arm,
    // so its arm never counts, and an arm reached after a guarded arm is
    // reachable only conditionally — conservative, like the arm-completed
    // rule the lowerer uses.
    return expr.arms.every((arm) => arm.guard === undefined && exprDiverges(arm.body));
  }
  return false;
}

/**
 * The plain-literal text of an assertion message, when the message is one: a
 * string literal with no interpolations. (An interpolation always carries at
 * least one embedded expression by construction, so an InterpStringExpr never
 * counts — it takes the template path the assertion-builtin cases of
 * tryCheckBuiltinFn record; any other expression is the E0207 refusal.)
 */
export function staticStringLiteral(expr: Expr): string | undefined {
  return expr.kind === "StringLitExpr" ? expr.value : undefined;
}

/**
 * Approximate termination check: does the block contain any return statement?
 */
export function containsReturn(block: BlockExpr): boolean {
  for (const stmt of block.stmts) {
    if (stmt.kind === "ReturnStmt") return true;
    if (stmt.kind === "WhileStmt" && containsReturn(stmt.body)) return true;
    if (stmt.kind === "ForStmt" && containsReturn(stmt.body)) return true;
    if (stmt.kind === "ExprStmt" && exprContainsReturn(stmt.expr)) return true;
  }
  // The tail expression joins the walk the statements ride: a body whose
  // only returns sit in TRAILING positions — the returning if-without-else
  // that ends a `while true`'s body, the same if that ends a nested for's
  // body — never reach the statement scan (a block's trailing `if` is its
  // tail, not an ExprStmt), so the must-return gate read such a body as
  // return-free and refused E0207 while the hand-while twin, whose return
  // sat mid-body beside a following statement, compiled.
  return block.tail !== undefined && exprContainsReturn(block.tail);
}

export function exprContainsReturn(expr: Expr): boolean {
  switch (expr.kind) {
    case "BlockExpr":
      return containsReturn(expr);
    case "ClosureExpr":
      // A return inside a closure returns from the closure, not from the
      // function whose body is being analyzed here.
      return false;
    case "IfExpr":
      return (
        exprContainsReturn(expr.cond) ||
        containsReturn(expr.thenBranch) ||
        (expr.elseBranch !== undefined &&
          (expr.elseBranch.kind === "IfExpr"
            ? exprContainsReturn(expr.elseBranch)
            : containsReturn(expr.elseBranch)))
      );
    case "MatchExpr": {
      if (exprContainsReturn(expr.scrutinee)) return true;
      return expr.arms.some((arm) => exprContainsReturn(arm.body));
    }
    case "BinaryExpr":
      return exprContainsReturn(expr.left) || exprContainsReturn(expr.right);
    case "UnaryExpr":
      return exprContainsReturn(expr.operand);
    case "CallExpr":
      return expr.args.some((arg) => exprContainsReturn(arg));
    case "FieldExpr":
      return exprContainsReturn(expr.object);
    case "StructLitExpr":
      return (
        expr.fields.some((field) => exprContainsReturn(field.value)) ||
        (expr.base !== undefined && exprContainsReturn(expr.base))
      );
    default:
      return false;
  }
}

