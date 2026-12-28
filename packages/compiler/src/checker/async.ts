// The type checker's async piece: the `async fn` futures, the `await`
// position law, the async extern's completion-form call, and the frame plan
// the lowerer reads. One law holds the design together: an `async fn` is a
// state machine whose call answers a FUTURE — a compiler-provided heap frame
// object the awaiting site registers its delivery closure into — and an
// `await` suspends the enclosing function's step by returning from it, to
// resume when the delivery closure fires. The future is the language's
// ordinary RC ownership: storable, passable, dropped like any heap value.

import {
  AwaitExpr,
  BlockExpr,
  CallExpr,
  Expr,
  FnDecl,
  ForIterable,
  ForStmt,
  IdentExpr,
  IfExpr,
  LetStmt,
  MatchExpr,
  PathExpr,
  Stmt,
  TryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import { RhoType, StructDef, StructType, fieldAt, layoutStructFields, typeName } from "../types.js";
import type { CheckerCtor } from "./core.js";

/** One await site of an async fn, in walk order (site k = index k-1). */
export interface AwaitSitePlan {
  expr: AwaitExpr;
  /** "future": the operand is an async fn call or a future value. "extern": an async extern call. */
  kind: "future" | "extern";
  /** The type the await answers (the delivered value's type). */
  delivered: RhoType;
  /**
   * For a future await: the child frame's struct type — the delivery
   * closure's second capture (the reference keeping the pending child alive
   * to its completion). Undefined for an extern delivery (the closure
   * captures the awaiting frame alone).
   */
  childFrameType?: RhoType;
}

/** The lowerer's plan for one async fn's state machine frame. */
export interface AsyncFramePlan {
  fnName: string;
  /** The fn's declared return type — the value completion delivers. */
  resultType: RhoType;
  /** The `Future$<name>` struct the call sites see (its def carries every field). */
  valueStruct: StructType;
  /** The await sites, walk order. */
  awaits: AwaitSitePlan[];
  /**
   * Every binding whose value must survive a suspension, in walk order:
   * the parameters first, then each `let` binding and `for` variable. The
   * frame carries one field per entry; the suspension saves the in-scope
   * entries and the resume loads them back.
   */
  /**
   * Every binding whose value must survive a suspension, in walk order: the
   * parameters first, then each `let` binding and `for` variable. The frame
   * carries one field per entry; the suspension saves the in-scope entries
   * and the resume loads them back. `field` is the frame field's unique
   * name; `name` is the source binding the lowerer's scopes bind.
   */
  spills: { name: string; field: string; type: RhoType }[];
  /** One i32 frame field per await-carrying `if` (its dispatch memo). */
  condFields: { node: IfExpr; field: string }[];
  /** One frame field per await-carrying `match` (its scrutinee memo). */
  scrutFields: { node: MatchExpr; field: string; type: RhoType }[];
  /**
   * One aux triple per await-carrying `for` loop: the fields the loop's
   * header keeps across suspensions — the cursor (the loop's own counter or
   * index), aux0 (an array/Bytes source: the sequence object; a range: the
   * end value) and aux1 (an array/Bytes source: the cached length; a range:
   * unused). The other iterable shapes refuse awaits outright.
   */
  loopFields: {
    node: ForStmt;
    cursor: string;
    aux0: string;
    aux0Type: RhoType;
    aux1: string;
  }[];
  /**
   * The `let` nodes whose bindings this body MOVED (a closure capture or an
   * await consumption): the suspension's save skips their slots — the slot
   * is dead, and storing it again would consume twice.
   */
  movedSpillNodes: Set<LetStmt>;
  /**
   * The moved-by-AWAIT slice of that census: a future binding a later
   * `await f` consumes. The lowerer marks the skip at the await's own site
   * (the move's program position) rather than at the declaration — a future
   * held across an EARLIER suspension is alive at that suspension and its
   * slot must save, or the resumed pass reads an uninitialized slot and the
   * later await strands the machine. A capture or an argument move has no
   * position the await walker visits, so those keep the declaration-time
   * skip.
   */
  awaitMovedSpillNodes: Set<LetStmt>;
}

/** What one await resolves from, recorded for the lowerer. */
export interface AwaitInfo {
  kind: "future" | "extern";
  delivered: RhoType;
}

// ----------------------------------------------------------------------
// AST helpers: the await walk and the spill census
// ----------------------------------------------------------------------

/**
 * Visit every `AwaitExpr` in a statement/expression subtree in source walk
 * order (closures are separate functions and skipped). Returning `true` from
 * the visitor stops the walk.
 */
export function walkSubtree(node: Stmt | Expr, visit: (e: AwaitExpr) => void | boolean): void {
  let stopped = false;
  const hit = (expr: Expr): void => {
    if (!stopped) visitExpr(expr);
  };
  const visitTarget = (target: import("../ast.js").AssignTarget): void => {
    if (target.kind === "FieldTarget") hit(target.object);
    else if (target.kind === "IndexTarget") {
      hit(target.object);
      for (const idx of target.indices) hit(idx);
    }
  };
  const visitForIterable = (it: ForIterable): void => {
    if (stopped) return;
    if (it.kind === "expr") hit(it.expr);
    else {
      if (it.start !== undefined) hit(it.start);
      if (it.end !== undefined) hit(it.end);
    }
  };
  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail !== undefined) hit(block.tail);
  };
  const visitStmt = (stmt: Stmt): void => {
    if (stopped) return;
    switch (stmt.kind) {
      case "LetStmt":
        hit(stmt.init);
        if (stmt.elseBlock !== undefined) walkBlock(stmt.elseBlock);
        break;
      case "AssignStmt":
        visitTarget(stmt.target);
        hit(stmt.value);
        break;
      case "ExprStmt":
        hit(stmt.expr);
        break;
      case "ReturnStmt":
        if (stmt.value !== undefined) hit(stmt.value);
        break;
      case "WhileStmt":
        hit(stmt.cond);
        walkBlock(stmt.body);
        break;
      case "ForStmt":
        visitForIterable(stmt.iterable);
        if (stmt.second !== undefined) visitForIterable(stmt.second.iterable);
        walkBlock(stmt.body);
        break;
      case "BreakStmt":
        if (stmt.value !== undefined) hit(stmt.value);
        break;
      default:
        break;
    }
  };
  const visitExpr = (expr: Expr): void => {
    if (stopped) return;
    switch (expr.kind) {
      case "AwaitExpr": {
        if (visit(expr) === true) stopped = true;
        break;
      }
      case "TryExpr":
        hit(expr.expr);
        break;
      case "BlockExpr":
        walkBlock(expr);
        break;
      case "IfExpr":
        hit(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "BlockExpr") walkBlock(expr.elseBranch);
          else hit(expr.elseBranch);
        }
        break;
      case "MatchExpr":
        hit(expr.scrutinee);
        for (const arm of expr.arms) {
          if (arm.guard !== undefined) hit(arm.guard);
          if (arm.body.kind === "BlockExpr") walkBlock(arm.body);
          else hit(arm.body);
        }
        break;
      case "LoopExpr":
        walkBlock(expr.body);
        break;
      case "CallExpr":
        hit(expr.callee);
        for (const arg of expr.args) hit(arg);
        break;
      case "UnaryExpr":
        hit(expr.operand);
        break;
      case "BinaryExpr":
        hit(expr.left);
        hit(expr.right);
        break;
      case "FieldExpr":
        hit(expr.object);
        break;
      case "IndexExpr":
        hit(expr.object);
        for (const idx of expr.indices) hit(idx);
        break;
      case "SliceExpr":
        // lowerSliceExpr evaluates the bounds before the source view.
        if (expr.start !== undefined) hit(expr.start);
        if (expr.end !== undefined) hit(expr.end);
        hit(expr.object);
        break;
      case "RangeExpr":
        if (expr.start !== undefined) hit(expr.start);
        if (expr.end !== undefined) hit(expr.end);
        break;
      case "CastExpr":
        hit(expr.expr);
        break;
      case "StructLitExpr":
        for (const field of expr.fields) hit(field.value);
        if (expr.base !== undefined) hit(expr.base);
        break;
      case "TupleExpr":
        for (const elem of expr.elems) hit(elem);
        break;
      case "ArrayLitExpr":
        for (const elem of expr.elems) hit(elem);
        break;
      case "MapLitExpr":
        for (const entry of expr.entries) {
          hit(entry.key);
          hit(entry.value);
        }
        break;
      case "SetLitExpr":
        for (const elem of expr.elems) hit(elem);
        break;
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind === "expr") hit(part.expr);
        }
        break;
      case "SpreadExpr":
        hit(expr.expr);
        break;
      case "ClosureExpr":
        // A closure body is another function: its awaits never join this fn.
        break;
      default:
        break;
    }
  };
  if (STMT_KINDS.has(node.kind)) {
    visitStmt(node as Stmt);
  } else {
    visitExpr(node as Expr);
  }
}

/** Whether the statement or expression's subtree names a legal await. */
export function subtreeHasAwait(node: Stmt | Expr, legal: Set<AwaitExpr>): boolean {
  let found = false;
  walkSubtree(node, (expr) => {
    if (legal.has(expr)) {
      found = true;
      return true;
    }
    return false;
  });
  return found;
}

/** The AST's statement kinds — the visitStmt dispatch's root test. */
const STMT_KINDS: ReadonlySet<string> = new Set([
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

/** The statement/expr subtrees' legal await sites, walk order, closures excluded. */
function awaitSitesOfBody(block: BlockExpr, legal: Set<AwaitExpr>): AwaitExpr[] {
  const out: AwaitExpr[] = [];
  walkSubtree(block, (expr) => {
    if (legal.has(expr)) out.push(expr);
  });
  return out;
}

/**
 * The call's callee name the plain-call table keys: a bare identifier, or an
 * imported unit's dotted path (`unit.fetch`). Undefined for any other callee
 * shape (a method call, a fn value).
 */
export function plainCalleeName(expr: CallExpr): string | undefined {
  if (expr.callee.kind === "IdentExpr") return (expr.callee as IdentExpr).name;
  if (expr.callee.kind === "PathExpr") {
    const path = expr.callee as PathExpr;
    return path.segments.join(".");
  }
  return undefined;
}

export function WithAsync<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The `Future$<name>` struct each async fn's call sites see, minted at
   * registration (before any body checks — an async body may call another
   * async fn whose body has not run yet). The frame plan at body end swaps
   * the def for the full field list; the type object (and its typeId) never
   * changes.
   */
  readonly futureStructs = new Map<string, StructType>();
  /** The lowerer's frame plans, keyed by the async fn's signature name. */
  readonly asyncFrames = new Map<string, AsyncFramePlan>();
  /** The await sites the statement walk pre-approved (the position law). */
  readonly legalAwaits = new Set<AwaitExpr>();
  /** Per-await resolution for the lowerer. */
  readonly awaitInfos = new Map<AwaitExpr, AwaitInfo>();
  /**
   * The calls an await's operand spells under a `?` (`await f()?` — the
   * parser nests the `?` inside the await's operand). The plain-call check
   * routes these to the await-sugar typing: the call answers the DELIVERED
   * type (the Result the `?` unwraps), not the callback form's unit.
   */
  readonly awaitSugarCalls = new Set<CallExpr>();
  /** The future-typed bindings this async fn's body declared, in order. */
  futureBindings: { id: number; name: string; span: Span }[] = [];
  /** The future binding ids an await consumed. */
  awaitedBindingIds = new Set<number>();
  /** Binding id -> the LocalVar, so the census can see which slots moved. */
  movedBindingsById = new Map<number, { moved: boolean }>();
  /** Binding id -> its `let` node, per body (cleared at the body end). */
  letBindingsById = new Map<number, LetStmt>();
  /** `let` node -> its binding id, recorded at declare time (the census reads it after the scopes pop). */
  letIdsByNode = new Map<LetStmt, number>();

  /** Whether the type names one of the async fn futures (the def marker's law). */
  isFutureType(t: RhoType | undefined): boolean {
    if (t === undefined || t.kind !== "struct") return false;
    return t.def.future !== undefined;
  }

  /**
   * The await expression: the enclosing function must be `async`, the
   * position must be a statement's own expression, and the operand must be
   * a future value (an async fn call or a future-typed binding read) or an
   * async extern call (the completion is the state machine's). The await
   * answers the delivered value's type.
   */
  checkAwait(expr: AwaitExpr, _expected: RhoType | undefined): RhoType {
    const sig = this.fnCtx?.sig;
    if (sig === undefined || sig.async !== true) {
      const where = sig !== undefined ? `'${sig.name}'` : "this function";
      this.error(
        `'await' outside an async fn — 'await' suspends the enclosing function's state machine, and ${where} is not async; mark the enclosing function 'async fn' (a closure inside an async fn is still its own function: the await belongs in the async fn's own body), or keep the callback form the extern's call spells`,
        expr.span,
        "E0252",
      );
      return this.ctx.unit;
    }
    if (!this.legalAwaits.has(expr)) {
      this.error(
        `'await' fills a statement — it is legal as a whole 'let' initializer ('let x = await f();'), a whole expression statement ('await f();'), or a whole assignment right side ('x = await f();'), each optionally under '?' ('await f()?'); spell it there instead of inside a larger expression`,
        expr.span,
        "E0252",
      );
      return this.ctx.unit;
    }

    const operand = expr.expr;
    // `await f()?` — the parser nests the `?` inside the await's operand
    // (Await(Try(call))). The call types as the await sugar (its answer is
    // the delivered Result), and the `?` unwraps it: the await's answer is
    // the Ok type, the Err arm completing the fn. The try law (the fn's own
    // Result matching the delivered error) is checkTryExpr's ordinary law.
    if (operand.kind === "TryExpr" && operand.expr.kind === "CallExpr") {
      const call = operand.expr as CallExpr;
      const name = plainCalleeName(call);
      const calleeSig = name !== undefined ? this.functions.get(name) : undefined;
      if (calleeSig?.extern?.async === true || calleeSig?.async === true) {
        this.awaitSugarCalls.add(call);
        const delivered = this.typeAsyncSugarCall(call, name!, calleeSig, expr);
        const answer = this.checkTryExpr(operand);
        if (answer.kind === "error") {
          this.typeOf.set(expr, delivered);
          return delivered;
        }
        this.typeOf.set(expr, answer);
        return answer;
      }
    }
    // An async extern call: the completion is synthesized — the await's own
    // machinery registers the resumption, so the call checks against its
    // declared parameters only and delivers the boundary's Result.
    if (operand.kind === "CallExpr") {
      const call = operand as CallExpr;
      const name = plainCalleeName(call);
      const calleeSig = name !== undefined ? this.functions.get(name) : undefined;
      if (calleeSig?.extern?.async === true) {
        return this.typeAsyncExternAwait(call, name!, calleeSig, expr);
      }
      if (calleeSig?.async === true) {
        return this.typeAsyncFnAwait(call, name!, calleeSig, expr);
      }
    }
    // A future value: the state machine frame of some async fn call.
    const operandType = this.checkExpr(operand, undefined);
    if (this.isFutureType(operandType)) {
      // The delivery law: one awaiter per future. A binding read MOVES the
      // future into the await (the binding is consumed; every later use
      // refuses), which is what makes the single-delivery law checkable.
      if (operand.kind === "IdentExpr") {
        const name = (operand as IdentExpr).name;
        const binding = this.lookupLocal(name);
        if (binding !== undefined) {
          binding.moved = true;
          binding.movedKind = "await";
          this.awaitedBindingIds.add(binding.id);
        }
      } else {
        this.error(
          `this await's operand shape cannot prove single delivery — a future read out of a field, an index or a call result may have copies elsewhere, and a second delivery would silently drop the first awaiter; await a binding ('let f = fetch(); await f;'), an async fn call ('await fetch(u)'), or an async extern call ('await fetch(u)')`,
          operand.span,
          "E0252",
        );
        return this.ctx.unit;
      }
      const delivered = this.futureDeliveredType(operandType);
      this.awaitInfos.set(expr, { kind: "future", delivered });
      this.typeOf.set(expr, delivered);
      return delivered;
    }
    if (operandType.kind !== "error") {
      this.error(
        `'await' needs a future — the operand must answer an async fn's future (the call itself: 'await fetch(u)') or an async extern's completion (an async-marked extern call), found '${typeName(
          operandType,
        )}'`,
        operand.span,
        "E0252",
      );
    }
    return this.ctx.unit;
  }

  /** The delivered type of a future operand: the frame's result field. */
  futureDeliveredType(frameType: RhoType): RhoType {
    const def = (frameType as StructType).def;
    const field = fieldAt(def, "__result");
    return field !== undefined ? field.type : this.ctx.unit;
  }

  /**
   * The `await f()?` sugar's call typing: the arguments check against the
   * declared parameters, the call node answers the DELIVERED type (the Result
   * the `?` unwraps — the callback form's unit would refuse the `?`), and the
   * await's resolution records under the await node. Returns the delivered
   * type.
   */
  typeAsyncSugarCall(call: CallExpr, name: string, calleeSig: import("../types.js").FnSignature, expr: AwaitExpr): RhoType {
    if (call.args.length !== calleeSig.params.length) {
      this.error(
        `'${name}' expects ${calleeSig.params.length} argument${calleeSig.params.length === 1 ? "" : "s"} in its await form (the completion is the awaiting frame's own resumption), found ${call.args.length}`,
        call.span,
        "E0224",
      );
      for (const arg of call.args) this.checkExpr(arg, undefined);
      return this.ctx.unit;
    }
    for (let i = 0; i < call.args.length; i++) {
      const param = calleeSig.params[i]!;
      const argType = this.checkExpr(call.args[i]!, param.type);
      this.unify(argType, param.type, call.args[i]!.span, `argument ${i + 1} of '${name}'`, call.args[i]!);
    }
    const delivered =
      calleeSig.extern?.async === true
        ? this.ctx.getOrCreateResult(calleeSig.returnType, this.ctx.getOrCreateJsError())
        : calleeSig.returnType;
    if (calleeSig.extern?.async !== true) {
      this.awaitInfos.set(expr, { kind: "future", delivered });
    } else {
      this.awaitInfos.set(expr, { kind: "extern", delivered });
    }
    this.typeOf.set(call, delivered);
    return delivered;
  }

  /**
   * `await someAsyncFn(args)` — the call's arguments check against the
   * declared parameters (the ordinary law), the call answers the fn's
   * future, and the future is consumed by THIS await: the call node records
   * the entry shape the lowerer lowers.
   */
  typeAsyncFnAwait(call: CallExpr, name: string, calleeSig: import("../types.js").FnSignature, expr: AwaitExpr): RhoType {
    if (call.args.length !== calleeSig.params.length) {
      this.error(
        `'${name}' expects ${calleeSig.params.length} argument${calleeSig.params.length === 1 ? "" : "s"}, found ${call.args.length}`,
        call.span,
        "E0224",
      );
      for (const arg of call.args) this.checkExpr(arg, undefined);
      return this.ctx.unit;
    }
    for (let i = 0; i < call.args.length; i++) {
      const param = calleeSig.params[i]!;
      const argType = this.checkExpr(call.args[i]!, param.type);
      this.unify(argType, param.type, call.args[i]!.span, `argument ${i + 1} of '${name}'`, call.args[i]!);
    }
    const frame = this.futureStructs.get(name);
    const delivered = calleeSig.returnType;
    this.awaitInfos.set(expr, { kind: "future", delivered });
    this.typeOf.set(call, frame ?? this.ctx.unit);
    this.typeOf.set(expr, delivered);
    return delivered;
  }

  /**
   * `await someAsyncExtern(args)` — the async extern's await-sugar form: the
   * completion closure is the state machine's own resumption, so the call
   * checks only its declared parameters and the await answers the boundary's
   * `Result[T, JsError]` (the Ok arm the host resolves, the Err arm the
   * rejection's JsError facts — the same wrap the `throws` mark spells).
   */
  typeAsyncExternAwait(call: CallExpr, name: string, calleeSig: import("../types.js").FnSignature, expr: AwaitExpr): RhoType {
    if (call.args.length !== calleeSig.params.length) {
      this.error(
        `'${name}' expects ${calleeSig.params.length} argument${calleeSig.params.length === 1 ? "" : "s"} in its await form (the completion is the awaiting frame's own resumption), found ${call.args.length}`,
        call.span,
        "E0224",
      );
      for (const arg of call.args) this.checkExpr(arg, undefined);
      return this.ctx.unit;
    }
    for (let i = 0; i < call.args.length; i++) {
      const param = calleeSig.params[i]!;
      const argType = this.checkExpr(call.args[i]!, param.type);
      this.unify(argType, param.type, call.args[i]!.span, `argument ${i + 1} of '${name}'`, call.args[i]!);
    }
    const delivered = this.ctx.getOrCreateResult(calleeSig.returnType, this.ctx.getOrCreateJsError());
    this.awaitInfos.set(expr, { kind: "extern", delivered });
    this.typeOf.set(call, this.ctx.unit);
    this.typeOf.set(expr, delivered);
    return delivered;
  }

  /**
   * The async extern's explicit-completion call (`fetch(url, fn(r) { ... })`
   * outside any await): the call answers unit at once; the last argument is
   * the completion closure `fn(Result[T, JsError])` the resolve dispatches.
   */
  checkAsyncExternCall(expr: CallExpr, name: string, sig: import("../types.js").FnSignature): RhoType {
    const delivered = this.ctx.getOrCreateResult(sig.returnType, this.ctx.getOrCreateJsError());
    const completionType = this.ctx.internFn([delivered], this.ctx.unit);
    if (expr.args.length !== sig.params.length + 1) {
      this.error(
        `async extern '${name}' expects ${sig.params.length + 1} arguments — its declared ${sig.params.length} and the completion closure (fn(r: ${typeName(delivered)}) the resolve delivers to — found ${expr.args.length}`,
        expr.span,
        "E0224",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return this.ctx.unit;
    }
    for (let i = 0; i < sig.params.length; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${name}'`, expr.args[i]!);
    }
    const completion = expr.args[sig.params.length]!;
    const completionTypeAnswered = this.checkExpr(completion, completionType);
    this.unify(completionTypeAnswered, completionType, completion.span, `the completion of '${name}'`, completion);
    this.typeOf.set(expr, this.ctx.unit);
    return this.ctx.unit;
  }

  /**
   * An async fn's ordinary (non-await) call: the arguments check like a
   * plain call's, and the answer is the fn's future — the frame object the
   * awaiting site consumes.
   */
  checkAsyncFnCall(expr: CallExpr, name: string, sig: import("../types.js").FnSignature): RhoType {
    if (expr.args.length !== sig.params.length) {
      this.error(
        `'${name}' expects ${sig.params.length} argument${sig.params.length === 1 ? "" : "s"}, found ${expr.args.length}`,
        expr.span,
        "E0224",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return this.futureStructs.get(name) ?? this.ctx.unit;
    }
    for (let i = 0; i < sig.params.length; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${name}'`, expr.args[i]!);
    }
    const frame = this.futureStructs.get(name);
    this.typeOf.set(expr, frame ?? this.ctx.unit);
    return frame ?? this.ctx.unit;
  }

  /**
   * The end-of-body pass for one async fn: the frame plan (the spill census,
   * the await sites in walk order, the per-construct memo fields), the
   * position-law refusals the await forms have no machinery for yet (match
   * arms, `loop` bodies, `while let`, the non-indexable iterable shapes, a
   * destructuring `let`, a closure-captured mutable binding), and the W0216
   * scan over the future bindings the body never awaited.
   */
  finishAsyncBody(decl: FnDecl, sig: import("../types.js").FnSignature): void {
    const valueStruct = this.futureStructs.get(sig.name);
    if (valueStruct === undefined) return;
    const legal = this.legalAwaits;
    const awaitExprs = awaitSitesOfBody(decl.body, legal);
    const awaits: AwaitSitePlan[] = [];
    for (const awaitExpr of awaitExprs) {
      const info = this.awaitInfos.get(awaitExpr);
      if (info === undefined) continue;
      let childFrameType: RhoType | undefined;
      if (info.kind === "future") {
        const operand = awaitExpr.expr;
        if (operand.kind === "CallExpr") {
          const callee = operand.callee as { kind: string; name?: string; segments?: string[] };
          const name = callee.kind === "IdentExpr" ? callee.name : callee.segments?.join(".");
          childFrameType = name !== undefined ? this.futureStructs.get(name) : undefined;
        } else {
          const t = this.typeOf.get(operand);
          childFrameType = t !== undefined && t.kind === "struct" ? t : undefined;
        }
      }
      awaits.push({ expr: awaitExpr, kind: info.kind, delivered: info.delivered, ...(childFrameType !== undefined ? { childFrameType } : {}) });
    }

    // The spill census: every named binding and `for` variable, walk order.
    // Conservative — a binding whose value cannot cross an await still gets
    // a field, and the suspension's save/resume pair covers exactly the
    // in-scope entries at each site. Parameters carry their entry values in
    // (the entry stores them into the frame before the step runs).
    const spills: { name: string; field: string; type: RhoType }[] = [];
    const seenFields = new Set<string>();
    const uniqueField = (base: string): string => {
      let field = base;
      let n = 2;
      while (seenFields.has(field)) field = `${base}$${n++}`;
      seenFields.add(field);
      return field;
    };
    // The parameters first, in order: the entry stores them into their frame
    // fields before the step runs, and the step's prologue restores them the
    // same way it restores every later binding.
    for (const param of sig.params) {
      spills.push({ name: param.name, field: uniqueField(`__p_${param.name}`), type: param.type });
    }
    const letBindings: { node: LetStmt; id: number }[] = [];
    const movedSpillNodes = new Set<LetStmt>();
    const awaitMovedSpillNodes = new Set<LetStmt>();
    const forNodes: ForStmt[] = [];
    const ifNodes: IfExpr[] = [];
    const matchNodes: MatchExpr[] = [];
    const refuseForm = (span: import("../span.js").Span, what: string, fix: string): void => {
      this.error(
        `${what} has no form inside an async fn yet — the state machine splits the body at each await, and ${what} splits it in ways the first cut does not lower; ${fix}`,
        span,
        "E0252",
      );
    };
    const walkBlock = (block: BlockExpr, inMatchArm: boolean, inLoopExpr: boolean): void => {
      for (const stmt of block.stmts) walkStmt(stmt, inMatchArm, inLoopExpr);
      if (block.tail !== undefined) walkExpr(block.tail, inMatchArm, inLoopExpr);
    };
    const walkStmt = (stmt: Stmt, inMatchArm: boolean, inLoopExpr: boolean): void => {
      switch (stmt.kind) {
        case "LetStmt": {
          if (stmt.destructure !== undefined) {
            if (subtreeHasAwait(stmt, legal) || inMatchArm || inLoopExpr) {
              refuseForm(
                stmt.span,
                "a destructuring 'let'",
                "bind the tuple to one name and read its elements ('let pair = ...; let a = pair.0;')",
              );
            }
            break;
          }
          // The early-exit binding: an await anywhere in it (the matched
          // expression or the else block) would split the state machine
          // across the dispatch funnel the sugar lowers to.
          if (stmt.pattern !== undefined && subtreeHasAwait(stmt, legal)) {
            refuseForm(
              stmt.span,
              "'let ... else'",
              "bind the awaited value to a plain 'let' first and unwrap it after ('let o = await f(); let Some(x) = o else ...;')",
            );
            break;
          }
          if (this.boxedLocals.has(stmt)) {
            refuseForm(
              stmt.nameSpan,
              "a closure-captured mutable binding",
              "the capture moves the value instead: make the binding immutable ('let x = ...' without 'mut') and let the closure take its value, or drop the capture",
            );
          }
          const t = this.localTypes.get(stmt);
          if (t !== undefined) {
            spills.push({ name: stmt.name, field: uniqueField(`__l_${stmt.name}`), type: t });
            // The binding's id was recorded at declare time; the scope stack
            // has popped by the body end, so the live lookup would miss.
            const bindingId = this.letIdsByNode.get(stmt);
            if (bindingId !== undefined) {
              letBindings.push({ node: stmt, id: bindingId });
              if (this.isFutureType(t)) {
                this.futureBindings.push({ id: bindingId, name: stmt.name, span: stmt.nameSpan });
              }
            }
          }
          walkExpr(stmt.init, inMatchArm, inLoopExpr);
          // The early-exit binding: its else block is real code the walk
          // must see (nested illegal forms, the loop-expression law).
          if (stmt.elseBlock !== undefined) {
            walkBlock(stmt.elseBlock, inMatchArm, inLoopExpr);
          }
          break;
        }
        case "AssignStmt":
          if (stmt.target.kind === "FieldTarget") {
            walkExpr(stmt.target.object, inMatchArm, inLoopExpr);
          } else if (stmt.target.kind === "IndexTarget") {
            walkExpr(stmt.target.object, inMatchArm, inLoopExpr);
            for (const idx of stmt.target.indices) walkExpr(idx, inMatchArm, inLoopExpr);
          }
          walkExpr(stmt.value, inMatchArm, inLoopExpr);
          break;
        case "ExprStmt":
          walkExpr(stmt.expr, inMatchArm, inLoopExpr);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) walkExpr(stmt.value, inMatchArm, inLoopExpr);
          break;
        case "WhileStmt":
          if (stmt.letPattern !== undefined && subtreeHasAwait(stmt, legal)) {
            refuseForm(
              stmt.span,
              "'while let'",
              "spell the loop over an 'Option'/'Result' binding instead ('while i < xs.len() { let o = xs[i]; ... }')",
            );
          }
          walkExpr(stmt.cond, inMatchArm, inLoopExpr);
          walkBlock(stmt.body, inMatchArm, inLoopExpr);
          break;
        case "ForStmt": {
          const t = this.forVarTypes.get(stmt);
          if (t !== undefined) {
            if (stmt.destructure !== undefined && subtreeHasAwait(stmt, legal)) {
              refuseForm(
                stmt.nameSpan,
                "a destructuring 'for' binding",
                "loop the whole element and read its fields inside the body",
              );
            }
            if (stmt.indexName !== undefined && subtreeHasAwait(stmt, legal)) {
              refuseForm(
                stmt.nameSpan,
                "the 'for i, v in' index binding",
                "keep one counter yourself ('let mut i = 0; for v in items { ...; i += 1; }')",
              );
            }
            spills.push({ name: stmt.name, field: uniqueField(`__f_${stmt.name}`), type: t });
          }
          if (stmt.second !== undefined && subtreeHasAwait(stmt, legal)) {
            refuseForm(stmt.span, "the zip 'for' (two sequences)", "loop one sequence and index the other");
          }
          const walkForIterable = (it: ForIterable): void => {
            if (it.kind === "expr") walkExpr(it.expr, inMatchArm, inLoopExpr);
            else {
              if (it.start !== undefined) walkExpr(it.start, inMatchArm, inLoopExpr);
              if (it.end !== undefined) walkExpr(it.end, inMatchArm, inLoopExpr);
            }
          };
          walkForIterable(stmt.iterable);
          if (stmt.second !== undefined) walkForIterable(stmt.second.iterable);
          walkBlock(stmt.body, inMatchArm, inLoopExpr);
          if (subtreeHasAwait(stmt, legal)) {
            const iterable = stmt.iterable;
            if (iterable.kind === "range") {
              forNodes.push(stmt);
            } else {
              const srcType = this.typeOf.get(iterable.expr);
              const shape =
                srcType !== undefined && (srcType.kind === "array" || srcType.kind === "bytes") ? srcType : undefined;
              if (shape === undefined) {
                refuseForm(
                  stmt.span,
                  "this 'for' iterable (a set, map, string, slice or fixed array)",
                  "loop an Array or Bytes source ('for v in items'), or a range ('for i in 0..n')",
                );
              } else {
                forNodes.push(stmt);
              }
            }
          }
          break;
        }
        default:
          break;
      }
    };
    const walkExpr = (expr: Expr, inMatchArm: boolean, inLoopExpr: boolean): void => {
      switch (expr.kind) {
        case "TryExpr":
          walkExpr(expr.expr, inMatchArm, inLoopExpr);
          break;
        case "BlockExpr":
          walkBlock(expr, inMatchArm, inLoopExpr);
          break;
        case "IfExpr":
          if (expr.letPattern !== undefined && subtreeHasAwait(expr, legal)) {
            refuseForm(
              expr.span,
              "an 'await' under an 'if let'",
              "bind the matched value to a plain 'let', spell the dispatch as 'if'/'else' over the tag, and await in the branches",
            );
          }
          walkExpr(expr.cond, inMatchArm, inLoopExpr);
          walkBlock(expr.thenBranch, inMatchArm, inLoopExpr);
          if (expr.elseBranch !== undefined) {
            if (expr.elseBranch.kind === "BlockExpr") walkBlock(expr.elseBranch, inMatchArm, inLoopExpr);
            else walkExpr(expr.elseBranch, inMatchArm, inLoopExpr);
          }
          if (subtreeHasAwaitInBranches(expr, legal)) ifNodes.push(expr);
          break;
        case "MatchExpr": {
          walkExpr(expr.scrutinee, inMatchArm, inLoopExpr);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) {
              if (subtreeHasAwait(arm.guard, legal)) {
                refuseForm(
                  arm.guard.span,
                  "an 'await' in a match guard",
                  "evaluate the awaited expression into a binding before the match and test the binding in the guard",
                );
              } else {
                walkExpr(arm.guard, inMatchArm, inLoopExpr);
              }
            }
            if (arm.body.kind === "BlockExpr") walkBlock(arm.body, true, inLoopExpr);
            else walkExpr(arm.body, true, inLoopExpr);
          }
          if (subtreeHasAwaitInArms(expr, legal)) {
            refuseForm(
              expr.span,
              "an 'await' under a match arm",
              "bind the scrutinee, spell the dispatch as 'if'/'else' over the tag, and await in the branches",
            );
          } else {
            matchNodes.push(expr);
          }
          break;
        }
        case "LoopExpr":
          walkBlock(expr.body, inMatchArm, true);
          if (subtreeHasAwait(expr.body, legal)) {
            refuseForm(
              expr.span,
              "an 'await' under a 'loop' expression",
              "spell the loop as 'while' (the state machine re-enters its condition each resume, and a break-value loop has no resume shape)",
            );
          }
          break;
        case "CallExpr":
          walkExpr(expr.callee, inMatchArm, inLoopExpr);
          for (const arg of expr.args) walkExpr(arg, inMatchArm, inLoopExpr);
          break;
        case "UnaryExpr":
          walkExpr(expr.operand, inMatchArm, inLoopExpr);
          break;
        case "BinaryExpr":
          walkExpr(expr.left, inMatchArm, inLoopExpr);
          walkExpr(expr.right, inMatchArm, inLoopExpr);
          break;
        case "FieldExpr":
          walkExpr(expr.object, inMatchArm, inLoopExpr);
          break;
        case "IndexExpr":
          walkExpr(expr.object, inMatchArm, inLoopExpr);
          for (const idx of expr.indices) walkExpr(idx, inMatchArm, inLoopExpr);
          break;
        case "SliceExpr":
          if (expr.start !== undefined) walkExpr(expr.start, inMatchArm, inLoopExpr);
          if (expr.end !== undefined) walkExpr(expr.end, inMatchArm, inLoopExpr);
          walkExpr(expr.object, inMatchArm, inLoopExpr);
          break;
        case "RangeExpr":
          if (expr.start !== undefined) walkExpr(expr.start, inMatchArm, inLoopExpr);
          if (expr.end !== undefined) walkExpr(expr.end, inMatchArm, inLoopExpr);
          break;
        case "CastExpr":
          walkExpr(expr.expr, inMatchArm, inLoopExpr);
          break;
        case "StructLitExpr":
          for (const field of expr.fields) walkExpr(field.value, inMatchArm, inLoopExpr);
          if (expr.base !== undefined) walkExpr(expr.base, inMatchArm, inLoopExpr);
          break;
        case "TupleExpr":
          for (const elem of expr.elems) walkExpr(elem, inMatchArm, inLoopExpr);
          break;
        case "ArrayLitExpr":
          for (const elem of expr.elems) walkExpr(elem, inMatchArm, inLoopExpr);
          break;
        case "MapLitExpr":
          for (const entry of expr.entries) {
            walkExpr(entry.key, inMatchArm, inLoopExpr);
            walkExpr(entry.value, inMatchArm, inLoopExpr);
          }
          break;
        case "SetLitExpr":
          for (const elem of expr.elems) walkExpr(elem, inMatchArm, inLoopExpr);
          break;
        case "InterpStringExpr":
          for (const part of expr.parts) {
            if (part.kind === "expr") walkExpr(part.expr, inMatchArm, inLoopExpr);
          }
          break;
        case "SpreadExpr":
          walkExpr(expr.expr, inMatchArm, inLoopExpr);
          break;
        case "AwaitExpr":
          walkExpr(expr.expr, inMatchArm, inLoopExpr);
          break;
        case "ClosureExpr":
          break;
        default:
          break;
      }
    };
    walkBlock(decl.body, false, false);

    for (const { node, id } of letBindings) {
      if (this.awaitedBindingIds.has(id)) {
        movedSpillNodes.add(node);
        awaitMovedSpillNodes.add(node);
        continue;
      }
      // A binding a closure captured by MOVE is as dead as an awaited one:
      // the save must skip its slot either way.
      const binding = this.movedBindingsById.get(id);
      if (binding !== undefined && binding.moved === true) movedSpillNodes.add(node);
    }

    const condFields = ifNodes.map((node, i) => ({ node, field: uniqueField(`__cond$${i}`) }));
    const scrutFields = matchNodes.map((node, i) => ({
      node,
      field: uniqueField(`__scrut$${i}`),
      type: this.typeOf.get(node.scrutinee) ?? this.ctx.unit,
    }));
    const loopFields = forNodes.map((node) => {
      const iterable = node.iterable;
      if (iterable.kind === "range") {
        const varType = this.forVarTypes.get(node) ?? this.ctx.i32;
        return {
          node,
          cursor: uniqueField(`__for$ctr`),
          aux0: uniqueField(`__for$end`),
          aux0Type: varType,
          aux1: uniqueField(`__for$len`),
        };
      }
      const srcType = this.typeOf.get(iterable.expr) ?? this.ctx.unit;
      return {
        node,
        cursor: uniqueField(`__for$idx`),
        aux0: uniqueField(`__for$seq`),
        aux0Type: srcType,
        aux1: uniqueField(`__for$len`),
      };
    });

    // The full frame def: the three state fields, the spills, the per-`if`
    // memos, the per-`match` scrutinee memos, the per-`for` header fields,
    // and one delivery field per await site — laid out by the ordinary
    // struct law, so the drop dispatch releases every heap field and the RC
    // pass sees ordinary field stores. The SAME typeId keeps the
    // registration-minted type identity; only the def's field list grows.
    const fieldTypes: { name: string; type: RhoType; nameSpan: import("../span.js").Span }[] = [
      { name: "__state", type: this.ctx.i32, nameSpan: decl.nameSpan },
      {
        name: "__parent",
        type: this.ctx.internFn([sig.returnType], this.ctx.unit),
        nameSpan: decl.nameSpan,
      },
      { name: "__result", type: sig.returnType, nameSpan: decl.nameSpan },
    ];
    for (const spill of spills) fieldTypes.push({ name: spill.field, type: spill.type, nameSpan: decl.nameSpan });
    for (const cond of condFields) {
      fieldTypes.push({ name: cond.field, type: this.ctx.i32, nameSpan: decl.nameSpan });
    }
    for (const scrut of scrutFields) {
      fieldTypes.push({ name: scrut.field, type: scrut.type, nameSpan: decl.nameSpan });
    }
    for (const loop of loopFields) {
      fieldTypes.push({ name: loop.cursor, type: this.ctx.i32, nameSpan: decl.nameSpan });
      fieldTypes.push({ name: loop.aux0, type: loop.aux0Type, nameSpan: decl.nameSpan });
      fieldTypes.push({ name: loop.aux1, type: this.ctx.i32, nameSpan: decl.nameSpan });
    }
    awaits.forEach((site, i) => {
      fieldTypes.push({ name: `__res$${i + 1}`, type: site.delivered, nameSpan: decl.nameSpan });
    });
    const def: StructDef = layoutStructFields(fieldTypes, valueStruct.def.typeId);
    def.name = valueStruct.def.name;
    def.nameSpan = valueStruct.def.nameSpan;
    // The frame's swap keeps the registration def's marker facts: the
    // future marker is identity the display and the field law read (the
    // frame's fields grow here; the type object and its facts stay).
    if (valueStruct.def.future !== undefined) def.future = valueStruct.def.future;
    valueStruct.def = def;

    this.asyncFrames.set(sig.name, {
      fnName: sig.name,
      resultType: sig.returnType,
      valueStruct,
      awaits,
      spills,
      condFields,
      scrutFields,
      loopFields,
      movedSpillNodes,
      awaitMovedSpillNodes,
    });

    // The W0216 scan: a future binding this body never awaited keeps its
    // frame alive to the run's end — the leak check reports it at run time;
    // this warning names it at compile time.
    for (const future of this.futureBindings) {
      if (!this.awaitedBindingIds.has(future.id)) {
        this.warning(
          `future '${future.name}' is never awaited — the state machine frame stays alive to the run's end and the leak check reports it; await the binding, or let the chain complete through the callback form instead`,
          future.span,
          "W0206",
        );
      }
    }
    this.futureBindings = [];
    this.awaitedBindingIds = new Set();
    this.letBindingsById = new Map();
    this.letIdsByNode = new Map();
  }

  /**
   * The `let` statement's post-type bookkeeping for the async surfaces: the
   * position law's pre-approval and the future-binding census. Called from
   * checkLetStmt with the statement's initializer, before the initializer
   * checks.
   */
  noteAwaitStatementShape(expr: Expr): void {
    if (this.fnCtx?.sig?.async !== true) return;
    if (expr.kind === "AwaitExpr") {
      this.legalAwaits.add(expr as AwaitExpr);
    } else if (expr.kind === "TryExpr" && (expr as TryExpr).expr.kind === "AwaitExpr") {
      this.legalAwaits.add((expr as TryExpr).expr as AwaitExpr);
    }
  }

  /** Look a local up in the CURRENT function's scope stack (no closure crossing). */
  lookupLocalInCurrentFn(name: string): import("./core.js").LocalVar | undefined {
    return this.lookupLocal(name);
  }

  /**
   * The per-let census hook (checkLetStmt calls it after the binding
   * declares): the binding's id maps to its node for the moved-slot census.
   */
  noteAsyncLetBinding(stmt: LetStmt, binding: import("./core.js").LocalVar): void {
    if (this.fnCtx?.sig?.async !== true) return;
    this.letBindingsById.set(binding.id, stmt);
    this.movedBindingsById.set(binding.id, binding);
    this.letIdsByNode.set(stmt, binding.id);
  }
};
}

/** Whether an `if`'s BRANCH subtrees (not its condition) carry a legal await. */
function subtreeHasAwaitInBranches(expr: IfExpr, legal: Set<AwaitExpr>): boolean {
  const thenHas = blockOrExprHasAwait(expr.thenBranch, legal);
  const elseHas =
    expr.elseBranch !== undefined
      ? expr.elseBranch.kind === "BlockExpr"
        ? blockOrExprHasAwait(expr.elseBranch, legal)
        : subtreeHasAwait(expr.elseBranch, legal)
      : false;
  return thenHas || elseHas;
}

/** Whether a `match`'s ARM subtrees (not its scrutinee) carry a legal await. */
function subtreeHasAwaitInArms(expr: MatchExpr, legal: Set<AwaitExpr>): boolean {
  for (const arm of expr.arms) {
    if (arm.body.kind === "BlockExpr" ? blockOrExprHasAwait(arm.body, legal) : subtreeHasAwait(arm.body, legal)) {
      return true;
    }
  }
  return false;
}

function blockOrExprHasAwait(block: BlockExpr, legal: Set<AwaitExpr>): boolean {
  for (const stmt of block.stmts) {
    if (stmtHasAwait(stmt, legal)) return true;
  }
  return block.tail !== undefined && subtreeHasAwait(block.tail, legal);
}

function stmtHasAwait(stmt: Stmt, legal: Set<AwaitExpr>): boolean {
  switch (stmt.kind) {
    case "LetStmt":
      return subtreeHasAwait((stmt as LetStmt).init, legal);
    case "AssignStmt":
      return subtreeHasAwait((stmt as import("../ast.js").AssignStmt).value, legal);
    case "ExprStmt":
      return subtreeHasAwait((stmt as import("../ast.js").ExprStmt).expr, legal);
    case "ReturnStmt":
      return (stmt as import("../ast.js").ReturnStmt).value !== undefined
        ? subtreeHasAwait((stmt as import("../ast.js").ReturnStmt).value!, legal)
        : false;
    case "WhileStmt":
      return subtreeHasAwait((stmt as import("../ast.js").WhileStmt).body, legal);
    case "ForStmt":
      return subtreeHasAwait((stmt as ForStmt).body, legal);
    default:
      return false;
  }
}
