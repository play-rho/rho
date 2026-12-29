// The await position law's value-expression hoister.
//
// spec/reference/async.md holds `await` to a statement shape inside an
// `async fn`: a `let` initializer, an assignment right side or an expression
// statement. The check is on the await node's own syntactic position — a
// `let a = await f();` inside an `if` branch's block is a legal statement
// shape wherever that `if` expression is embedded. The async lowering's
// state machine splits the step at statement boundaries only, so before the
// checker runs this pass turns every legal await nested inside a value
// expression (a call argument, an arithmetic operand, a collection literal,
// an index, a return value, a match scrutinee, a loop header, ...) into an
// ordinary `let` statement in the enclosing block, in source evaluation
// order. The rewritten program uses only the statement shapes the checker
// and the async walker already carry.
//
// Illegal direct awaits (`f(await g())`, `if await g() { ... }`, ...) are
// never moved: the hoister only lifts await-bearing `if`/`block` value
// expressions (whose own awaits sit at statement positions inside their
// blocks). A direct await in value position stays where it was written, so
// the checker's E0252 position-law refusal still fires unchanged.
//
// No AST node that already occupies a supported statement shape is moved:
// the pass is a no-op for the async programs the walker carries today, and
// only rewrites the nested value positions the walker previously evaluated
// as ordinary expressions.

import {
  ArrayLitExpr,
  AssignStmt,
  AwaitExpr,
  BinaryExpr,
  BlockExpr,
  BoolLitExpr,
  BreakStmt,
  CallExpr,
  CastExpr,
  Expr,
  ExprStmt,
  FieldExpr,
  ForIterable,
  ForStmt,
  IfExpr,
  IndexExpr,
  InterpStringExpr,
  LetStmt,
  MatchExpr,
  Module,
  RangeExpr,
  ReturnStmt,
  SetLitExpr,
  SliceExpr,
  SpreadExpr,
  Stmt,
  StructLitExpr,
  TryExpr,
  TupleExpr,
  UnaryExpr,
  WhileStmt,
} from "./ast.js";
import { Span } from "./span.js";

/** Hoist every async fn body's nested await-bearing value expressions. */
export function hoistAsyncAwaits(module: Module): void {
  // The name universe (the reflective walk over every AST node) feeds only
  // freshName — reachable solely from a hoister run inside an async fn's
  // body. A module without one async fn hoists nothing, so the walk (the
  // pass's cost on every plain program: Object.entries over each node, a
  // Set add per identifier) is skipped whole.
  let anyAsync = false;
  for (const item of module.items) {
    if (item.kind === "FnDecl" && item.async === true) {
      anyAsync = true;
      break;
    }
  }
  if (!anyAsync) return;
  const names = new Set<string>();
  collectNames(module, names);
  for (const item of module.items) {
    if (item.kind !== "FnDecl" || item.async !== true) continue;
    const hoister = new AwaitHoister(names);
    hoister.normalizeBlock(item.body);
  }
}

/** Every identifier-shaped string in the module, so fresh names cannot collide. */
function collectNames(root: unknown, out: Set<string>): void {
  const seen = new Set<object>();
  const visit = (value: unknown, key: string | undefined): void => {
    if (typeof value === "string") {
      if (
        key === "name" ||
        key === "label" ||
        key === "field" ||
        key === "indexName" ||
        key === "segments" ||
        key === "typeParams"
      ) {
        out.add(value);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    for (const [k, child] of Object.entries(value as Record<string, unknown>)) {
      if (
        k === "span" ||
        k === "nameSpan" ||
        k === "fieldSpan" ||
        k === "labelSpan" ||
        k === "declSpan" ||
        k === "segmentSpans"
      ) {
        continue;
      }
      visit(child, k);
    }
  };
  visit(root, undefined);
}

/** Whether a subtree contains any `AwaitExpr` (closures are separate functions). */
function hasAwait(node: unknown): boolean {
  if (node === null || typeof node !== "object") return false;
  if (Array.isArray(node)) {
    for (const item of node) if (hasAwait(item)) return true;
    return false;
  }
  const n = node as { kind?: string; [k: string]: unknown };
  if (n.kind === "AwaitExpr") return true;
  // A closure is its own function; its awaits belong to (and refuse inside)
  // the closure, never this body's statement walk.
  if (n.kind === "ClosureExpr") return false;
  // A defer inside an async fn is refused whole by the checker; leave it.
  if (n.kind === "DeferStmt") return false;
  if (n.kind === "ComptimeExpr") return false;
  for (const [key, child] of Object.entries(n)) {
    if (
      key === "span" ||
      key === "nameSpan" ||
      key === "fieldSpan" ||
      key === "labelSpan" ||
      key === "declSpan" ||
      key === "segmentSpans"
    ) {
      continue;
    }
    if (hasAwait(child)) return true;
  }
  return false;
}

/** A direct await statement shape: `await e`, `await e?`, or `(await e)?`. */
function isDirectAwaitShape(expr: Expr): boolean {
  if (expr.kind === "AwaitExpr") return true;
  return expr.kind === "TryExpr" && expr.expr.kind === "AwaitExpr";
}

/** The await node of a direct await statement shape (either spelling). */
function awaitNodeOf(expr: Expr): AwaitExpr {
  if (expr.kind === "AwaitExpr") return expr;
  if (expr.kind === "TryExpr" && expr.expr.kind === "AwaitExpr") return expr.expr;
  throw new Error("internal: not an await statement shape");
}

interface Slot {
  get(): Expr;
  set(expr: Expr): void;
}

class AwaitHoister {
  private nameCounter = 0;

  constructor(private readonly names: Set<string>) {}

  private freshName(): string {
    while (true) {
      const candidate = `rhoAwaitTemp${this.nameCounter++}`;
      if (!this.names.has(candidate)) {
        this.names.add(candidate);
        return candidate;
      }
    }
  }

  private ident(name: string, span: Span): Expr {
    return { kind: "IdentExpr", name, span };
  }

  /** Emit `let fresh = init;` into the prelude and answer the fresh name. */
  private emitTemp(init: Expr, span: Span, prelude: Stmt[]): Expr {
    const name = this.freshName();
    const stmt: LetStmt = {
      kind: "LetStmt",
      isMut: false,
      name,
      nameSpan: span,
      init,
      span,
    };
    prelude.push(stmt);
    return this.ident(name, span);
  }

  private hasAwait(expr: unknown): boolean {
    return hasAwait(expr);
  }

  // ------------------------------------------------------------------
  // Blocks and statements
  // ------------------------------------------------------------------

  normalizeBlock(block: BlockExpr): void {
    const out: Stmt[] = [];
    for (const stmt of block.stmts) {
      const prelude: Stmt[] = [];
      this.normalizeStmt(stmt, prelude);
      out.push(...prelude, stmt);
    }
    if (block.tail !== undefined) {
      const prelude: Stmt[] = [];
      block.tail = this.normalizeValue(block.tail, prelude, "if", true);
      out.push(...prelude);
    }
    block.stmts = out;
  }

  private normalizeStmt(stmt: Stmt, prelude: Stmt[]): void {
    switch (stmt.kind) {
      case "LetStmt": {
        if (stmt.deferred === true) return;
        // Refused forms are left untouched so the end-of-body census still
        // sees their awaits and refuses them by name.
        if (stmt.destructure !== undefined || stmt.pattern !== undefined) return;
        if (isDirectAwaitShape(stmt.init)) {
          this.normalizeAwaitOperand(awaitNodeOf(stmt.init), prelude);
          return;
        }
        stmt.init = this.normalizeValue(stmt.init, prelude, "if-block", true);
        return;
      }
      case "AssignStmt":
        this.normalizeAssign(stmt, prelude);
        return;
      case "ExprStmt": {
        const expr = stmt.expr;
        if (isDirectAwaitShape(expr)) {
          this.normalizeAwaitOperand(awaitNodeOf(expr), prelude);
          return;
        }
        if (expr.kind === "IfExpr") {
          stmt.expr = this.normalizeValue(expr, prelude, "if", true);
          return;
        }
        if (expr.kind === "BlockExpr") {
          stmt.expr = this.normalizeValue(expr, prelude, "block", true);
          return;
        }
        stmt.expr = this.normalizeValue(expr, prelude, "none", true);
        return;
      }
      case "ReturnStmt":
        if (stmt.value !== undefined) {
          stmt.value = this.normalizeValue(stmt.value, prelude, "none", true);
        }
        return;
      case "WhileStmt":
        this.normalizeWhile(stmt);
        return;
      case "ForStmt":
        this.normalizeFor(stmt, prelude);
        return;
      case "BreakStmt":
      case "ContinueStmt":
      case "DeferStmt":
      default:
        return;
    }
  }

  private normalizeAssign(stmt: AssignStmt, prelude: Stmt[]): void {
    if (!this.hasAwait(stmt)) return;
    const directValue = isDirectAwaitShape(stmt.value) && stmt.target.kind === "VarTarget";
    if (!directValue) {
      // Target evaluation precedes the value in the lowering's order, so its
      // awaited index/object parts hoist first (keeping place structure).
      if (stmt.target.kind === "IndexTarget") {
        const target = stmt.target;
        target.object = this.normalizePlaceExpression(target.object, prelude);
        target.indices = target.indices.map((idx) => this.materialize(idx, prelude));
      } else if (stmt.target.kind === "FieldTarget") {
        stmt.target.object = this.normalizePlaceExpression(stmt.target.object, prelude);
      }
    }
    if (directValue) {
      this.normalizeAwaitOperand(awaitNodeOf(stmt.value), prelude);
      return;
    }
    const keepRoot = stmt.target.kind === "VarTarget" ? "if" : "none";
    stmt.value = this.normalizeValue(stmt.value, prelude, keepRoot, true);
  }

  private normalizeWhile(stmt: WhileStmt): void {
    // `while let` with awaits is refused by the end-of-body census; leave
    // the statement whole so its subtree still names the await.
    if (stmt.letPattern !== undefined) return;
    this.normalizeBlock(stmt.body);
    if (!this.hasAwait(stmt.cond)) return;
    const condPrelude: Stmt[] = [];
    const cond = this.normalizeValue(stmt.cond, condPrelude, "none", true);
    const elseBlock: BlockExpr = {
      kind: "BlockExpr",
      stmts: [{ kind: "BreakStmt", span: stmt.cond.span }],
      span: stmt.cond.span,
    };
    const ifExpr: IfExpr = {
      kind: "IfExpr",
      cond,
      thenBranch: stmt.body,
      elseBranch: elseBlock,
      span: stmt.cond.span,
    };
    const ifStmt: ExprStmt = {
      kind: "ExprStmt",
      expr: ifExpr,
      hasSemi: false,
      span: stmt.cond.span,
    };
    const newBody: BlockExpr = {
      kind: "BlockExpr",
      stmts: [...condPrelude, ifStmt],
      span: stmt.body.span,
    };
    const trueLit: BoolLitExpr = { kind: "BoolLitExpr", value: true, span: stmt.cond.span };
    stmt.cond = trueLit;
    stmt.body = newBody;
  }

  private normalizeFor(stmt: ForStmt, prelude: Stmt[]): void {
    this.normalizeBlock(stmt.body);
    this.normalizeForIterable(stmt.iterable, prelude);
    if (stmt.second !== undefined) {
      this.normalizeForIterable(stmt.second.iterable, prelude);
    }
  }

  private normalizeForIterable(iterable: ForIterable, prelude: Stmt[]): void {
    if (iterable.kind === "expr") {
      iterable.expr = this.normalizeValue(iterable.expr, prelude, "none", true);
      return;
    }
    if (iterable.start !== undefined) {
      iterable.start = this.normalizeValue(iterable.start, prelude, "none", true);
    }
    if (iterable.end !== undefined) {
      iterable.end = this.normalizeValue(iterable.end, prelude, "none", true);
    }
  }

  /** Normalize an await operand's call arguments (never the operand root). */
  private normalizeAwaitOperand(awaitExpr: AwaitExpr, prelude: Stmt[]): void {
    const operand = awaitExpr.expr;
    if (operand.kind === "CallExpr") {
      if (this.hasAwait(operand)) this.anfStrict(operand, prelude);
      return;
    }
    if (operand.kind === "TryExpr") {
      if (operand.expr.kind === "CallExpr") {
        if (this.hasAwait(operand.expr)) this.anfStrict(operand.expr, prelude);
        return;
      }
      if (operand.expr.kind === "AwaitExpr") {
        this.normalizeAwaitOperand(operand.expr, prelude);
      }
    }
  }

  // ------------------------------------------------------------------
  // Expressions
  // ------------------------------------------------------------------

  /**
   * Normalize an expression evaluated at the current block point. `keepRoot`
   * says which await-bearing root shapes the caller's lowering carries as-is:
   * `"if"` keeps a value `if`, `"if-block"` keeps an `if` or a block,
   * `"block"` keeps a block, `"none"` hoists the root to a `let` temp.
   */
  normalizeValue(
    expr: Expr,
    prelude: Stmt[],
    keepRoot: "none" | "if" | "if-block" | "block",
    canHoistCond: boolean,
  ): Expr {
    if (!this.hasAwait(expr)) return expr;
    switch (expr.kind) {
      case "AwaitExpr":
        // Illegal direct await in value position: leave untouched so the
        // checker's statement-shape refusal fires.
        return expr;
      case "ClosureExpr":
      case "LoopExpr":
      case "ComptimeExpr":
      case "ErrorExpr":
        return expr;
      case "IfExpr":
        return this.normalizeIfExpr(expr, prelude, keepRoot, canHoistCond);
      case "BlockExpr":
        this.normalizeBlock(expr);
        return this.applyRoot(expr, prelude, keepRoot);
      case "MatchExpr":
        return this.normalizeMatchExpr(expr, prelude);
      case "BinaryExpr":
        if ((expr.op === "&&" || expr.op === "||") && this.hasAwait(expr.right)) {
          return this.normalizeShortCircuit(expr, prelude, keepRoot);
        }
        this.anfStrict(expr, prelude);
        return expr;
      default:
        this.anfStrict(expr, prelude);
        return expr;
    }
  }

  /** Hoist a root await-bearing carrier unless the caller carries it. */
  private applyRoot(
    expr: Expr,
    prelude: Stmt[],
    keepRoot: "none" | "if" | "if-block" | "block",
  ): Expr {
    if (!this.hasAwait(expr)) return expr;
    if (expr.kind === "IfExpr" && (keepRoot === "if" || keepRoot === "if-block")) return expr;
    if (expr.kind === "BlockExpr" && (keepRoot === "if-block" || keepRoot === "block")) {
      return expr;
    }
    if (expr.kind === "IfExpr" || expr.kind === "BlockExpr") {
      return this.emitTemp(expr, expr.span, prelude);
    }
    // Illegal direct awaits / refused forms stay in place for the checker.
    return expr;
  }

  private normalizeIfExpr(
    expr: IfExpr,
    prelude: Stmt[],
    keepRoot: "none" | "if" | "if-block" | "block",
    canHoistCond: boolean,
  ): Expr {
    const condPrelude: Stmt[] = [];
    expr.cond = this.normalizeValue(expr.cond, condPrelude, "none", true);
    this.normalizeBlock(expr.thenBranch);
    if (expr.elseBranch !== undefined) {
      if (expr.elseBranch.kind === "BlockExpr") {
        this.normalizeBlock(expr.elseBranch);
      } else {
        expr.elseBranch = this.normalizeElseIf(expr.elseBranch);
      }
    }
    if (condPrelude.length > 0) {
      if (canHoistCond) {
        prelude.push(...condPrelude);
      } else {
        // An else-if's condition runs only when the previous condition was
        // false: its prelude belongs to the else branch, not the outer point.
        const wrapper: BlockExpr = {
          kind: "BlockExpr",
          stmts: condPrelude,
          tail: expr,
          span: expr.span,
        };
        return wrapper;
      }
    }
    return this.applyRoot(expr, prelude, keepRoot);
  }

  /** An `else if` chain branch: its condition's prelude stays conditional. */
  private normalizeElseIf(expr: IfExpr): IfExpr | BlockExpr {
    const condPrelude: Stmt[] = [];
    expr.cond = this.normalizeValue(expr.cond, condPrelude, "none", true);
    this.normalizeBlock(expr.thenBranch);
    if (expr.elseBranch !== undefined) {
      if (expr.elseBranch.kind === "BlockExpr") {
        this.normalizeBlock(expr.elseBranch);
      } else {
        expr.elseBranch = this.normalizeElseIf(expr.elseBranch);
      }
    }
    if (condPrelude.length > 0) {
      const wrapper: BlockExpr = {
        kind: "BlockExpr",
        stmts: condPrelude,
        tail: expr,
        span: expr.span,
      };
      return wrapper;
    }
    return expr;
  }

  private normalizeMatchExpr(expr: MatchExpr, prelude: Stmt[]): Expr {
    if (this.hasAwait(expr.scrutinee)) {
      expr.scrutinee = this.normalizeValue(expr.scrutinee, prelude, "none", true);
    }
    // Match guards and arm bodies are refused for awaits by the end-of-body
    // census; they stay untouched so the refusal sees them.
    return expr;
  }

  private normalizeShortCircuit(
    expr: BinaryExpr,
    prelude: Stmt[],
    keepRoot: "none" | "if" | "if-block" | "block",
  ): Expr {
    const left = this.normalizeValue(expr.left, prelude, "none", true);
    const rightPrelude: Stmt[] = [];
    const right = this.normalizeValue(expr.right, rightPrelude, "if", true);
    const thenBlock: BlockExpr = {
      kind: "BlockExpr",
      stmts: rightPrelude,
      tail: right,
      span: expr.right.span,
    };
    const resultLit: BoolLitExpr = {
      kind: "BoolLitExpr",
      value: expr.op !== "&&",
      span: expr.span,
    };
    const elseBlock: BlockExpr = {
      kind: "BlockExpr",
      stmts: [],
      tail: resultLit,
      span: expr.span,
    };
    const ifExpr: IfExpr = {
      kind: "IfExpr",
      cond: left,
      thenBranch: thenBlock,
      elseBranch: elseBlock,
      span: expr.span,
    };
    return this.applyRoot(ifExpr, prelude, keepRoot);
  }

  // ------------------------------------------------------------------
  // Sequence conversion of strict expressions
  // ------------------------------------------------------------------

  /**
   * Normalize every evaluated operand of a strict (left-to-right) expression
   * into its source evaluation order, snapshotting operands that precede a
   * later awaited operand into `let` temps so the state machine carries them
   * across the suspension (and their side effects run once, before it).
   */
  private anfStrict(expr: Expr, prelude: Stmt[]): void {
    const slots: (Slot & { place?: boolean })[] = [];
    const pushValue = (get: () => Expr, set: (e: Expr) => void): void => {
      slots.push({ get, set });
    };
    switch (expr.kind) {
      case "UnaryExpr": {
        const e = expr as UnaryExpr;
        pushValue(() => e.operand, (v) => (e.operand = v));
        break;
      }
      case "BinaryExpr": {
        const e = expr as BinaryExpr;
        pushValue(() => e.left, (v) => (e.left = v));
        pushValue(() => e.right, (v) => (e.right = v));
        break;
      }
      case "FieldExpr": {
        const e = expr as FieldExpr;
        pushValue(() => e.object, (v) => (e.object = v));
        break;
      }
      case "IndexExpr": {
        const e = expr as IndexExpr;
        pushValue(() => e.object, (v) => (e.object = v));
        for (let i = 0; i < e.indices.length; i++) {
          pushValue(() => e.indices[i]!, (v) => (e.indices[i] = v));
        }
        break;
      }
      case "SliceExpr": {
        const e = expr as SliceExpr;
        // lowerSliceExpr evaluates the bounds, then the source view.
        if (e.start !== undefined) pushValue(() => e.start!, (v) => (e.start = v));
        if (e.end !== undefined) pushValue(() => e.end!, (v) => (e.end = v));
        break;
      }
      case "RangeExpr": {
        const e = expr as RangeExpr;
        if (e.start !== undefined) pushValue(() => e.start!, (v) => (e.start = v));
        if (e.end !== undefined) pushValue(() => e.end!, (v) => (e.end = v));
        break;
      }
      case "TryExpr": {
        const e = expr as TryExpr;
        pushValue(() => e.expr, (v) => (e.expr = v));
        break;
      }
      case "CastExpr": {
        const e = expr as CastExpr;
        pushValue(() => e.expr, (v) => (e.expr = v));
        break;
      }
      case "CallExpr": {
        const e = expr as CallExpr;
        if (e.callee.kind === "FieldExpr") {
          const callee = e.callee as FieldExpr;
          const receiver = callee.object;
          if (this.isPlacePath(receiver)) {
            this.normalizePlaceReceiver(callee, prelude);
            slots.push({
              get: () => callee.object,
              set: (v) => (callee.object = v),
              place: true,
            });
          } else {
            pushValue(() => callee.object, (v) => (callee.object = v));
          }
        } else if (e.callee.kind !== "IdentExpr" && e.callee.kind !== "PathExpr") {
          pushValue(() => e.callee, (v) => (e.callee = v));
        }
        for (let i = 0; i < e.args.length; i++) {
          const arg = e.args[i]!;
          if (arg.kind === "SpreadExpr") {
            // The spread source stays the last argument's own expression:
            // its awaits hoist in place, its value stays inline.
            const spread = arg as SpreadExpr;
            if (this.hasAwait(spread.expr)) {
              spread.expr = this.normalizeValue(spread.expr, prelude, "none", true);
            }
            continue;
          }
          pushValue(() => e.args[i]!, (v) => (e.args[i] = v));
        }
        break;
      }
      case "StructLitExpr": {
        const e = expr as StructLitExpr;
        for (let i = 0; i < e.fields.length; i++) {
          const field = e.fields[i]!;
          pushValue(
            () => field.value,
            (v) => {
              field.value = v;
              delete field.punned;
            },
          );
        }
        if (e.base !== undefined) pushValue(() => e.base!, (v) => (e.base = v));
        break;
      }
      case "TupleExpr": {
        const e = expr as TupleExpr;
        for (let i = 0; i < e.elems.length; i++) {
          pushValue(() => e.elems[i]!, (v) => (e.elems[i] = v));
        }
        break;
      }
      case "ArrayLitExpr": {
        const e = expr as ArrayLitExpr;
        for (let i = 0; i < e.elems.length; i++) {
          pushValue(() => e.elems[i]!, (v) => (e.elems[i] = v));
        }
        break;
      }
      case "MapLitExpr": {
        const e = expr as import("./ast.js").MapLitExpr;
        for (let i = 0; i < e.entries.length; i++) {
          const entry = e.entries[i]!;
          pushValue(() => entry.key, (v) => (entry.key = v));
          pushValue(() => entry.value, (v) => (entry.value = v));
        }
        break;
      }
      case "SetLitExpr": {
        const e = expr as SetLitExpr;
        for (let i = 0; i < e.elems.length; i++) {
          pushValue(() => e.elems[i]!, (v) => (e.elems[i] = v));
        }
        break;
      }
      case "InterpStringExpr": {
        const e = expr as InterpStringExpr;
        for (const part of e.parts) {
          if (part.kind !== "expr") continue;
          pushValue(
            () => part.expr,
            (v) => (part.expr = v),
          );
        }
        break;
      }
      case "SpreadExpr": {
        const e = expr as SpreadExpr;
        pushValue(() => e.expr, (v) => (e.expr = v));
        break;
      }
      default:
        // Remaining kinds have no strict operand slots; leave untouched.
        return;
    }
    const lastAwait = this.lastAwaitSlot(slots);
    if (lastAwait === -1) return;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      const orig = slot.get();
      if (slot.place === true) continue;
      if (i < lastAwait) {
        const norm = this.normalizeValue(orig, prelude, "none", true);
        if (this.hasAwait(norm)) {
          // Illegal direct await / refused form: leave the operand where it
          // was written so the checker refuses it in place.
          slot.set(norm);
          continue;
        }
        slot.set(this.emitTemp(norm, orig.span, prelude));
      } else if (i === lastAwait) {
        slot.set(this.normalizeValue(orig, prelude, "none", true));
      } else if (this.hasAwait(orig)) {
        slot.set(this.normalizeValue(orig, prelude, "none", true));
      }
    }
  }

  private lastAwaitSlot(slots: Slot[]): number {
    let last = -1;
    for (let i = 0; i < slots.length; i++) {
      if (this.hasAwait(slots[i]!.get())) last = i;
    }
    return last;
  }

  /** Normalize a value expression, snapshotting it into a temp binding. */
  private materialize(expr: Expr, prelude: Stmt[]): Expr {
    const norm = this.normalizeValue(expr, prelude, "none", true);
    if (this.hasAwait(norm)) return norm;
    return this.emitTemp(norm, expr.span, prelude);
  }

  /** Whether a receiver expression is a mutable-place path rooted at a name. */
  private isPlacePath(expr: Expr): boolean {
    if (expr.kind === "IdentExpr") return true;
    if (expr.kind === "FieldExpr") return this.isPlacePath(expr.object);
    if (expr.kind === "IndexExpr") return this.isPlacePath(expr.object);
    return false;
  }

  /**
   * Normalize a mut-method call's receiver in place: the place path stays
   * (so the mutation lands in the caller's object), while every index step's
   * expression evaluates in the prelude before the arguments, snapshotted in
   * a temp — its side effects and awaits run once, in source order.
   */
  private normalizePlaceReceiver(callee: FieldExpr, prelude: Stmt[]): void {
    callee.object = this.normalizePlaceExpression(callee.object, prelude);
  }

  private normalizePlaceExpression(expr: Expr, prelude: Stmt[]): Expr {
    if (expr.kind === "IdentExpr") return expr;
    if (expr.kind === "FieldExpr") {
      expr.object = this.normalizePlaceExpression(expr.object, prelude);
      return expr;
    }
    if (expr.kind === "IndexExpr") {
      expr.object = this.normalizePlaceExpression(expr.object, prelude);
      expr.indices = expr.indices.map((idx) => this.materialize(idx, prelude));
      return expr;
    }
    // Not a place path in practice; leave it for the ordinary lowering.
    return expr;
  }
}
