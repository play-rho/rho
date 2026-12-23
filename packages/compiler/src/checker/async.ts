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
import { RhoType, StructDef, StructType, layoutStructFields, typeName } from "../types.js";
import type { CheckerCtor } from "./core.js";

/** One await site of an async fn, in walk order (site k = index k-1). */
export interface AwaitSitePlan {
  expr: AwaitExpr;
  /** "future": the operand is an async fn call or a future value. "extern": an async extern call. */
  kind: "future" | "extern";
  /** The type the await answers (the delivered value's type). */
  delivered: RhoType;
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
  spills: { name: string; type: RhoType }[];
  /** One i32 frame field per await-carrying `for` loop (its hidden cursor). */
  cursorFields: { node: ForStmt; field: string }[];
  /** One i32 frame field per await-carrying `if` (its dispatch memo). */
  condFields: { node: IfExpr; field: string }[];
  /** One frame field per await-carrying `match` (its scrutinee memo). */
  scrutFields: { node: MatchExpr; field: string; type: RhoType }[];
}

/** What one await resolves from, recorded for the lowerer. */
export interface AwaitInfo {
  kind: "future" | "extern";
  delivered: RhoType;
}

// ----------------------------------------------------------------------
// AST helpers: the await walk and the spill census
// ----------------------------------------------------------------------

/** Whether the statement or expression's subtree names a legal await. */
export function subtreeHasAwait(node: Stmt | Expr, legal: Set<AwaitExpr>): boolean {
  let found = false;
  const visitForIterable = (it: ForIterable): void => {
    if (found) return;
    if (it.kind === "expr") visitExpr(it.expr);
  };
  const visitStmt = (stmt: Stmt): void => {
    if (found) return;
    switch (stmt.kind) {
      case "LetStmt":
        visitExpr(stmt.init);
        break;
      case "AssignStmt":
        visitExpr(stmt.value);
        break;
      case "ExprStmt":
        visitExpr(stmt.expr);
        break;
      case "ReturnStmt":
        if (stmt.value !== undefined) visitExpr(stmt.value);
        break;
      case "WhileStmt":
        visitExpr(stmt.cond);
        walkBlock(stmt.body);
        break;
      case "ForStmt":
        visitForIterable(stmt.iterable);
        walkBlock(stmt.body);
        break;
      case "DeferStmt":
        break;
    }
  };
  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail !== undefined) visitExpr(block.tail);
  };
  const visitExpr = (expr: Expr): void => {
    if (found) return;
    switch (expr.kind) {
      case "AwaitExpr":
        if (legal.has(expr)) found = true;
        break;
      case "TryExpr":
        visitExpr(expr.expr);
        break;
      case "BlockExpr":
        walkBlock(expr);
        break;
      case "IfExpr":
        visitExpr(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "BlockExpr") walkBlock(expr.elseBranch);
          else visitExpr(expr.elseBranch);
        }
        break;
      case "MatchExpr":
        visitExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          if (arm.guard !== undefined) visitExpr(arm.guard);
          if (arm.body.kind === "BlockExpr") walkBlock(arm.body);
          else visitExpr(arm.body);
        }
        break;
      case "LoopExpr":
        walkBlock(expr.body);
        break;
      case "CallExpr":
        visitExpr(expr.callee);
        for (const arg of expr.args) visitExpr(arg);
        break;
      case "UnaryExpr":
        visitExpr(expr.operand);
        break;
      case "BinaryExpr":
        visitExpr(expr.left);
        visitExpr(expr.right);
        break;
      case "FieldExpr":
        visitExpr(expr.object);
        break;
      case "IndexExpr":
        visitExpr(expr.object);
        visitExpr(expr.index);
        break;
      // A closure body is another function: its awaits never join this fn.
      case "ClosureExpr":
        break;
      default:
        break;
    }
  };
  if (node.kind === "LetStmt" || node.kind === "AssignStmt" || node.kind === "ExprStmt") {
    visitStmt(node);
  } else {
    visitExpr(node as Expr);
  }
  return found;
}

/** The statement/expr subtrees' legal await sites, walk order, closures excluded. */
export function awaitSitesOfBody(block: BlockExpr, legal: Set<AwaitExpr>): AwaitExpr[] {
  const out: AwaitExpr[] = [];
  const visitExpr = (expr: Expr): void => {
    switch (expr.kind) {
      case "AwaitExpr":
        if (legal.has(expr)) out.push(expr);
        break;
      case "TryExpr":
        visitExpr(expr.expr);
        break;
      case "BlockExpr":
        walkBlock(expr);
        break;
      case "IfExpr":
        visitExpr(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "BlockExpr") walkBlock(expr.elseBranch);
          else visitExpr(expr.elseBranch);
        }
        break;
      case "MatchExpr":
        visitExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          if (arm.guard !== undefined) visitExpr(arm.guard);
          if (arm.body.kind === "BlockExpr") walkBlock(arm.body);
          else visitExpr(arm.body);
        }
        break;
      case "LoopExpr":
        walkBlock(expr.body);
        break;
      case "CallExpr":
        visitExpr(expr.callee);
        for (const arg of expr.args) visitExpr(arg);
        break;
      case "UnaryExpr":
        visitExpr(expr.operand);
        break;
      case "BinaryExpr":
        visitExpr(expr.left);
        visitExpr(expr.right);
        break;
      case "FieldExpr":
        visitExpr(expr.object);
        break;
      case "IndexExpr":
        visitExpr(expr.object);
        visitExpr(expr.index);
        break;
      case "ClosureExpr":
        break;
      default:
        break;
    }
  };
  const visitForIterable = (it: ForIterable): void => {
    if (it.kind === "expr") visitExpr(it.expr);
  };
  const walkBlock = (block: BlockExpr): void => {
    const visitStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "LetStmt":
          visitExpr(stmt.init);
          break;
        case "AssignStmt":
          visitExpr(stmt.value);
          break;
        case "ExprStmt":
          visitExpr(stmt.expr);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
        case "WhileStmt":
          visitExpr(stmt.cond);
          walkBlock(stmt.body);
          break;
        case "ForStmt":
          visitForIterable(stmt.iterable);
          walkBlock(stmt.body);
          break;
        default:
          break;
      }
    };
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail !== undefined) visitExpr(block.tail);
  };
  walkBlock(block);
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
  /** The future-typed bindings this async fn's body declared, in order. */
  futureBindings: { id: number; name: string; span: Span }[] = [];
  /** The future binding ids an await consumed. */
  awaitedBindingIds = new Set<number>();

  /** Whether the type names one of the async fn futures. */
  isFutureType(t: RhoType | undefined): boolean {
    if (t === undefined || t.kind !== "struct") return false;
    for (const s of this.futureStructs.values()) {
      if (s.def.typeId === t.def.typeId) return true;
    }
    return false;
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
        "E0249",
      );
      return this.ctx.unit;
    }
    if (!this.legalAwaits.has(expr)) {
      this.error(
        `'await' fills a statement — it is legal as a whole 'let' initializer ('let x = await f();'), a whole expression statement ('await f();'), or a whole assignment right side ('x = await f();'), each optionally under '?' ('await f()?'); spell it there instead of inside a larger expression`,
        expr.span,
        "E0249",
      );
      return this.ctx.unit;
    }

    const operand = expr.expr;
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
          "E0249",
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
        "E0249",
      );
    }
    return this.ctx.unit;
  }

  /** The delivered type of a future operand: the frame's result field. */
  futureDeliveredType(frameType: RhoType): RhoType {
    const def = (frameType as StructType).def;
    const field = def.fields.find((f) => f.name === "__result");
    return field !== undefined ? field.type : this.ctx.unit;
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
        "E0205",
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
        "E0205",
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
        "E0205",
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
        "E0205",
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
   * the await sites in walk order, the per-construct memo fields) and the
   * W0214 scan over the future bindings the body never awaited.
   */
  finishAsyncBody(decl: FnDecl, sig: import("../types.js").FnSignature): void {
    const valueStruct = this.futureStructs.get(sig.name);
    if (valueStruct === undefined) return;
    const legal = this.legalAwaits;
    const awaitExprs = awaitSitesOfBody(decl.body, legal);
    const awaits: AwaitSitePlan[] = [];
    for (const awaitExpr of awaitExprs) {
      const info = this.awaitInfos.get(awaitExpr);
      if (info !== undefined) {
        awaits.push({ expr: awaitExpr, kind: info.kind, delivered: info.delivered });
      }
    }

    // The spill census: every named binding and `for` variable, walk order.
    // Conservative — a binding whose value cannot cross an await still gets
    // a field, and the suspension's save/resume pair covers exactly the
    // in-scope entries at each site. Parameters carry their entry values in
    // (the entry stores them into the frame before the step runs).
    const spills: { name: string; type: RhoType }[] = [];
    const seenNames = new Set<string>();
    const uniqueName = (base: string): string => {
      let name = base;
      let n = 2;
      while (seenNames.has(name)) name = `${base}$${n++}`;
      seenNames.add(name);
      return name;
    };
    for (const param of sig.params) {
      spills.push({ name: uniqueName(`__p_${param.name}`), type: param.type });
    }
    const forNodes: ForStmt[] = [];
    const ifNodes: IfExpr[] = [];
    const matchNodes: MatchExpr[] = [];
    const walkBlock = (block: BlockExpr): void => {
      for (const stmt of block.stmts) walkStmt(stmt);
      if (block.tail !== undefined) walkExpr(block.tail);
    };
    const walkStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "LetStmt": {
          const t = this.localTypes.get(stmt);
          if (t !== undefined) {
            spills.push({ name: uniqueName(`__l_${stmt.name}`), type: t });
            if (this.isFutureType(t)) {
              const binding = this.lookupLocalInCurrentFn(stmt.name);
              if (binding !== undefined) {
                this.futureBindings.push({ id: binding.id, name: stmt.name, span: stmt.nameSpan });
              }
            }
          }
          walkExpr(stmt.init);
          break;
        }
        case "AssignStmt":
          walkExpr(stmt.value);
          break;
        case "ExprStmt":
          walkExpr(stmt.expr);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) walkExpr(stmt.value);
          break;
        case "WhileStmt":
          walkExpr(stmt.cond);
          walkBlock(stmt.body);
          break;
        case "ForStmt": {
          const t = this.forVarTypes.get(stmt);
          if (t !== undefined) spills.push({ name: uniqueName(`__f_${stmt.name}`), type: t });
          walkBlock(stmt.body);
          if (subtreeHasAwait(stmt, legal)) forNodes.push(stmt);
          break;
        }
        default:
          break;
      }
    };
    const walkExpr = (expr: Expr): void => {
      switch (expr.kind) {
        case "TryExpr":
          walkExpr(expr.expr);
          break;
        case "BlockExpr":
          walkBlock(expr);
          break;
        case "IfExpr":
          walkExpr(expr.cond);
          walkBlock(expr.thenBranch);
          if (expr.elseBranch !== undefined) {
            if (expr.elseBranch.kind === "BlockExpr") walkBlock(expr.elseBranch);
            else walkExpr(expr.elseBranch);
          }
          if (subtreeHasAwaitInBranches(expr, legal)) ifNodes.push(expr);
          break;
        case "MatchExpr": {
          walkExpr(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) walkExpr(arm.guard);
            if (arm.body.kind === "BlockExpr") walkBlock(arm.body);
            else walkExpr(arm.body);
          }
          if (subtreeHasAwaitInArms(expr, legal)) matchNodes.push(expr);
          break;
        }
        case "LoopExpr":
          walkBlock(expr.body);
          break;
        case "CallExpr":
          walkExpr(expr.callee);
          for (const arg of expr.args) walkExpr(arg);
          break;
        case "UnaryExpr":
          walkExpr(expr.operand);
          break;
        case "BinaryExpr":
          walkExpr(expr.left);
          walkExpr(expr.right);
          break;
        case "FieldExpr":
          walkExpr(expr.object);
          break;
        case "IndexExpr":
          walkExpr(expr.object);
          walkExpr(expr.index);
          break;
        case "ClosureExpr":
          break;
        default:
          break;
      }
    };
    walkBlock(decl.body);

    const cursorFields = forNodes.map((node, i) => ({ node, field: `__cursor$${i}` }));
    const condFields = ifNodes.map((node, i) => ({ node, field: `__cond$${i}` }));
    const scrutFields = matchNodes.map((node, i) => ({
      node,
      field: `__scrut$${i}`,
      type: this.typeOf.get(node.scrutinee) ?? this.ctx.unit,
    }));

    // The full frame def: the three state fields, the spills, the memo
    // fields, and one delivery field per await site — laid out by the
    // ordinary struct law, so the drop dispatch releases every heap field
    // and the RC pass sees ordinary field stores. The SAME typeId keeps the
    // registration-minted type identity; only the def's field list grows.
    const fieldTypes: { name: string; type: RhoType; nameSpan: Span }[] = [
      { name: "__state", type: this.ctx.i32, nameSpan: decl.nameSpan },
      {
        name: "__parent",
        type: this.ctx.internFn([sig.returnType], this.ctx.unit),
        nameSpan: decl.nameSpan,
      },
      { name: "__result", type: sig.returnType, nameSpan: decl.nameSpan },
    ];
    for (const spill of spills) fieldTypes.push({ name: spill.name, type: spill.type, nameSpan: decl.nameSpan });
    for (const cursor of cursorFields) {
      fieldTypes.push({ name: cursor.field, type: this.ctx.i32, nameSpan: decl.nameSpan });
    }
    for (const cond of condFields) {
      fieldTypes.push({ name: cond.field, type: this.ctx.i32, nameSpan: decl.nameSpan });
    }
    for (const scrut of scrutFields) {
      fieldTypes.push({ name: scrut.field, type: scrut.type, nameSpan: decl.nameSpan });
    }
    awaits.forEach((site, i) => {
      fieldTypes.push({ name: `__res$${i + 1}`, type: site.delivered, nameSpan: decl.nameSpan });
    });
    const def: StructDef = layoutStructFields(fieldTypes, valueStruct.def.typeId);
    def.name = valueStruct.def.name;
    def.nameSpan = valueStruct.def.nameSpan;
    valueStruct.def = def;

    this.asyncFrames.set(sig.name, {
      fnName: sig.name,
      resultType: sig.returnType,
      valueStruct,
      awaits,
      spills,
      cursorFields,
      condFields,
      scrutFields,
    });

    // The W0214 scan: a future binding this body never awaited keeps its
    // frame alive to the run's end — the leak check reports it at run time;
    // this warning names it at compile time.
    for (const future of this.futureBindings) {
      if (!this.awaitedBindingIds.has(future.id)) {
        this.warning(
          `future '${future.name}' is never awaited — the state machine frame stays alive to the run's end and the leak check reports it; await the binding, or let the chain complete through the callback form instead`,
          future.span,
          "W0214",
        );
      }
    }
    this.futureBindings = [];
    this.awaitedBindingIds = new Set();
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
