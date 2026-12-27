// The type checker, closure expressions: full and light closures, their bodies and expected signatures.

import {
  BreakStmt,
  ClosureExpr,
  ContinueStmt,
  Expr,
  ReturnStmt,
  Stmt,
} from "../ast.js";
import { Span } from "../span.js";
import { FnSignature, RhoType, typeName, typesEqual } from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { blockDiverges, containsReturn, exprDiverges } from "./diverges.js";

export function WithClosures<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * A closure expression `fn(x: i32) -> i32 { ... }`.
   *
   * Parameter types and the return type are required (matching top-level
   * functions). While the body is checked, a capture recorder sits on the
   * stack: references that resolve past the closure's base scope are recorded
   * as captures by `noteLocalUse`, which also enforces the capture rules
   * (immutable captures by copy/move/share, boxed cells for `let mut`
   * captures, struct/enum captures move). Inside the body, captured names
   * resolve through the enclosing scopes, so shadowing by an inner `let`
   * wins over the capture, exactly as written.
   */
  checkClosureExpr(expr: ClosureExpr, expected?: RhoType): RhoType {
    if (expr.light !== undefined) return this.checkLightClosure(expr, expected);
    // A closure's type is a first-class fn type — a fixed parameter list.
    // The variadic parameter is the direct-call law's, so a closure never
    // carries one.
    this.refuseVariadicCarrier(expr.params, "a closure", expr.span);
    const seenParams = new Set<string>();
    const params: FnSignature["params"] = [];
    for (const param of expr.params) {
      if (seenParams.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}' in closure`, param.nameSpan, "E0229");
        continue;
      }
      seenParams.add(param.name);
      params.push({
        name: param.name,
        type: this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      });
    }
    const returnType = this.resolveTypeExpr(expr.returnType);
    // A closure body is a hoisted wasm function: the multi-value ABI
    // flattens a value-struct return into one wasm result per member (the
    // call_indirect sites collect them), so a closure may answer a value
    // struct or a fixed array. A slice return stays refused (E0221) — a
    // returned view outlives the owner the frame protected. Closure
    // PARAMETERS of value-struct type stay allowed the same way — the
    // body's signature flattens them, like any rho function's.
    this.refuseSliceReturnType(returnType, expr.returnType.span);

    return this.checkClosureBody(expr, params, returnType);
  }

  /**
   * The light closure `fn(a, b) => expr`: parameter types and the return type
   * come from the expected fn type at the site — argument position (a plain
   * fn-typed parameter, a generic callback whose parameter scheme the call's
   * other arguments pinned, an enum method's `map`/`mapErr`/`andThen`), an
   * annotated `let`, a return. Without a known fn type the bare parameters
   * infer from the body: every use of a parameter must agree on one type (a
   * typed operand beside it in a binary or comparison operator, the
   * parameter as a method-call receiver racing the concrete builtin
   * surfaces, the tail's own type pinning the return) — `inferLightClosureParams`
   * holds the law, and a parameter nothing pins keeps the pointed wall with
   * the body unchecked, one diagnostic and no cascade. An expected fn type
   * may pin the parameters while leaving the return open (its return slot is
   * the error type): the closure's body then infers its own type, and the
   * caller binds the still-open type parameter from that — the closure is
   * what decides `iter.map`'s U. A written parameter annotation (parse
   * diagnostics already fired for the spelling) overrides both the expected
   * type and the body's answer so the rest of the closure still checks.
   *
   * The one exception is the open-expectation carrier: when the call carrying
   * this closure has already refused (its frame holds an error — an unknown
   * callee, a refused method, a wrong arity, a failed resolution), no
   * parameter type exists to derive from BECAUSE the callee resolution
   * failed, not because the program failed to witness one. The closure's
   * parameter sites register as open expectations keyed to that primary
   * diagnostic (`refusingCallCovers`) and the wall stays silent — one
   * diagnostic per root cause. On a call whose frame holds no error the wall
   * fires exactly as always.
   */
  checkLightClosure(expr: ClosureExpr, expected: RhoType | undefined): RhoType {
    if (expected === undefined && this.refusingCallCovers(expr.span)) {
      return { kind: "error" };
    }
    if (expected === undefined || expected.kind !== "fn") {
      if (expected === undefined) {
        // The body's own inference: the parameters the body pins check under
        // them, and a parameter nothing pins (or two uses disagreeing on one)
        // refuses with the pointed closure-inference wall — one diagnostic,
        // the body unchecked, the call site and the binding carry the error
        // type silently.
        const inferred = this.inferLightClosureParams(expr);
        if (inferred === undefined) return { kind: "error" };
        return this.checkClosureBody(expr, inferred, undefined);
      }
      this.error(
        `expected '${typeName(expected)}', found a '=>' closure — the expected type is no fn type, so the closure has no parameter types to take; write the typed form 'fn(x: T) -> R { ... }'`,
        expr.span,
        "E0228",
      );
      return { kind: "error" };
    }
    if (expr.params.length !== expected.params.length) {
      this.error(
        expected.ret.kind === "error"
          ? `the '=>' closure takes ${expr.params.length} parameter(s), but the expected fn parameter list takes ${expected.params.length}`
          : `the '=>' closure takes ${expr.params.length} parameter(s), but the expected fn type '${typeName(expected)}' takes ${expected.params.length}`,
        expr.span,
        "E0229",
      );
      return { kind: "error" };
    }
    const seenParams = new Set<string>();
    const params: FnSignature["params"] = [];
    for (let i = 0; i < expr.params.length; i++) {
      const param = expr.params[i]!;
      if (seenParams.has(param.name)) {
        this.error(`duplicate parameter name '${param.name}' in closure`, param.nameSpan, "E0229");
        continue;
      }
      seenParams.add(param.name);
      params.push({
        name: param.name,
        type: param.type.kind === "ErrorType" ? expected.params[i]! : this.resolveTypeExpr(param.type),
        nameSpan: param.nameSpan,
        ...(param.mutBinding === true ? { mutBinding: true } : {}),
      });
    }
    // An expected fn type whose return is the error type pins the parameters
    // only: the body infers its own type (checkClosureBody interns the fn
    // type from it), and the call site binds the open type parameter from the
    // closure's answer.
    return this.checkClosureBody(expr, params, expected.ret.kind === "error" ? undefined : expected.ret);
  }

  /**
   * Whether the call carrying this closure argument has already refused —
   * an error was emitted inside the call's frame before the closure's site.
   * Every refusal arm (unknown callee, refused method, arity, overload and
   * generic resolution failures, enum-ctor and builtin rejections) emits its
   * primary before checking its arguments context-free, so the delta is
   * exactly "the callee resolution is in an error state". When it holds, the
   * closure's parameter sites register as an open expectation keyed to the
   * primary (the first error inside the frame — the diagnostic that owns the
   * root cause) and the caller checks on without the closure wall (E0228): the site
   * answers to that diagnostic, which fixing the primary re-opens on the
   * retry. Warnings never count (a deprecation lint is not a refusal), and a
   * call with no error in its frame returns false — the honest wall path.
   */
  refusingCallCovers(closureSpan: Span): boolean {
    const frame = this.callFrame;
    if (frame === undefined) return false;
    // Non-wall errors in the frame: walls are a closure's own honest answer,
    // never the carrying call's refusal (see `closureWallCount`).
    const realErrors = this.errorCount - this.closureWallCount;
    const realBase = frame.errBase - frame.wallBase;
    if (realErrors <= realBase) return false;
    let rootCause = frame.diagBase;
    while (
      rootCause < this.diagnostics.length &&
      (this.diagnostics[rootCause]!.severity !== "error" || this.closureWallDiagnostics.has(rootCause))
    ) {
      rootCause++;
    }
    this.openExpectations.push({ closureSpan, rootCause });
    return true;
  }

  /**
   * The expected fn type a call site hands a LIGHT closure argument whose
   * parameter types the site knows but whose return the argument itself
   * decides (an enum method's `map`/`mapErr`/`andThen`, a generic callback's
   * still-open return). The parameters are pinned; the return slot carries
   * the error type as the "not yet decided" marker, which `checkLightClosure`
   * reads as "the body infers its own type". Non-closure arguments get
   * `undefined` and keep their ordinary expectation flow — this carrier only
   * ever reaches `checkLightClosure`, so no other path can read the marker.
   */
  lightClosureFnExpected(arg: Expr, paramTypes: RhoType[]): RhoType | undefined {
    if (arg.kind !== "ClosureExpr" || arg.light === undefined) return undefined;
    return { kind: "fn", params: paramTypes, ret: { kind: "error" } };
  }

  /**
   * Shared body check of both closure forms: captures, flow, fall-through.
   * `retExpected` is the fn type's return when the site pinned it; undefined
   * leaves the return to the body's own inference (the light closure at a
   * parameters-only expectation). The closure's fn type is interned here,
   * once the body's answer is in hand.
   */
  checkClosureBody(
    expr: ClosureExpr,
    params: FnSignature["params"],
    retExpected: RhoType | undefined,
  ): RhoType {
    const closureSig: FnSignature = {
      name: "<closure>",
      nameSpan: expr.span,
      params,
      returnType: retExpected ?? this.ctx.unit,
      declSpan: expr.span,
    };

    const prevFnCtx = this.fnCtx;
    // A closure checks in its creating function's module: `<closure>` names
    // no module itself, so the visibility law's exemption reads the
    // creation point's answer.
    this.fnCtx = {
      sig: closureSig,
      loopDepth: 0,
      labels: [],
      loopStack: [],
      modulePrefix: prevFnCtx?.modulePrefix ?? "",
    };
    const prevClosureBody = this.closureBodyChecking;
    this.closureBodyChecking = expr;
    const errorsAtEntry = this.errorCount;
    const recorder: CaptureRecorder = { baseDepth: this.scope.length, captures: [], has: new Set() };
    this.captureRecorders.push(recorder);
    this.pushScope();
    // The closure body checks against the CREATION point's flow state: a
    // capture of a not-yet-assigned deferred binding is exactly the read
    // noteLocalUse rejects (a closure copies values at creation, so an
    // unassigned slot captured here would copy null). The body's own
    // assignments land in a fresh flow set, restored afterwards.
    const outerFlow = this.assignedFlow;
    this.assignedFlow = new Set(outerFlow);
    for (const param of params) {
      // `mut xs` — a closure parameter the body writes through (the one
      // mutability law's binding form for closures).
      this.declareLocal(
        param.name,
        param.type,
        param.mutBinding === true,
        param.nameSpan,
        undefined,
        false,
        true,
      );
    }

    const bodyType = this.checkBlock(expr.body, retExpected, "function body");
    this.assignedFlow = outerFlow;
    this.popScope();
    this.captureRecorders.pop();
    this.closureBodyChecking = prevClosureBody;
    this.fnCtx = prevFnCtx;

    const returnType = retExpected ?? bodyType;
    const fnType = this.ctx.internFn(
      params.map((p) => p.type),
      returnType,
    );

    // Same fall-through rule as top-level functions: a closure whose declared
    // return type is non-unit must produce its result via a tail expression,
    // a return statement, or proven divergence (a `loop` without `break`).
    // `return` inside a nested closure belongs to that closure, not to this
    // one — and so does a `break`: containsBreak skips closure bodies, so an
    // outer loop's divergence decision never reads an inner closure's exits.
    // A light closure's body is always a tail expression, so the rule only
    // ever fires on the typed form.
    if (
      expr.body.tail === undefined &&
      bodyType.kind !== "error" &&
      returnType.kind !== "error" &&
      !typesEqual(this.ctx.unit, returnType) &&
      !containsReturn(expr.body) &&
      !blockDiverges(expr.body)
    ) {
      this.error(
        `closure must return a value of type '${typeName(returnType)}'`,
        expr.body.span,
        "E0229",
      );
    }

    this.closureSites.set(expr, {
      captures: recorder.captures.map((c) => ({ ...c })),
      fnType,
      errorDelta: this.errorCount - errorsAtEntry,
    });
    return fnType;
  }

  /**
   * Check a block against `expected`. `context` names the block's role in the
   * type-mismatch diagnostic ("function body", "then branch", "loop body", or
   * the plain "block value") so the message says whose expectation failed.
   */
  /**
   * Whether the statement just checked always transfers control (return,
   * break, continue, or an expression statement whose value provably does —
   * see exprDiverges). Everything after it in the block is unreachable.
   */
  stmtDiverges(stmt: Stmt): boolean {
    if (
      stmt.kind === "ReturnStmt" ||
      stmt.kind === "BreakStmt" ||
      stmt.kind === "ContinueStmt"
    ) {
      return true;
    }
    // A statement-position `loop` with no `break` anywhere in its body is
    // PROVEN divergence: control can never fall out of the loop, so everything
    // after it in the block is unreachable (the conservative exprDiverges
    // scan — the loop's TYPE answers through the resolved break targets).
    return stmt.kind === "ExprStmt" && exprDiverges(stmt.expr);
  }

};
}
