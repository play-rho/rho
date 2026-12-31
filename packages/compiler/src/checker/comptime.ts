// The opt-in compile-time evaluation: `const NAME: T = comptime f(args);`.
//
// The constant registers like any other (mono.ts's collection queues the
// shape here), and this fragment drains the queue once every function body
// has checked: a tree-walking evaluator runs the wrapped call over the
// checked state the body pass recorded (`typeOf`, the call-resolution
// tables, the pattern table), under the build's stated budgets (steps and
// call depth). The laws it enforces, each refused by name with E0211:
//
// - PURITY. A comptime callee is a function whose body the compiler holds,
//   and everything it reaches stays inside that world: no extern (the
//   binary-package law — an extern's body lives in another module), no I/O,
//   no clocks, no allocation side. The evaluator carries a whitelist of
//   pure data builtins (the Array constructors and accessors, the float
//   math and classification instructions, the bit intrinsics, the checked
//   arithmetic, the float bit reinterprets, the Option/Result data methods,
//   the assertions) and refuses everything else by name.
// - BUDGET. One evaluation spends at most `maxSteps` evaluator steps and
//   `maxDepth` call frames (defaults stated below, overridable per build
//   through `EmitOptions.comptime` / `[build.comptime]`); exceeding either
//   refuses, naming the budget. The depth default is a real ceiling, not a
//   nominal one: one rho call frame costs about ten host frames to evaluate
//   (callFrame, runBody, and the body's statement and expression walk), and
//   a default Node/V8 stack dies around 220 such frames in a cold process —
//   128 refuses with margin, so the budget refusal names its number instead
//   of the host dying first. Where a
//   program multiplies the costs the budgets bound separately (deep
//   recursion whose frames carry deep expression nesting: the live cost is
//   depth x nesting, and no pair of independent budgets bounds a product),
//   the host stack can still run out first; the queue drain converts that
//   RangeError into the same E0211 refusal, so the crash never escapes the
//   compiler.
// - DETERMINISM. Integer arithmetic wraps at the type's width (the same
//   law const-fold follows, shared helper), float arithmetic runs in IEEE
//   doubles (f32 rounds after every op — the wasm semantics), and every
//   trap-shaped failure the runtime would trap on (a division by zero, an
//   out-of-range index, a failed assert) refuses at compile time: a
//   constant has no runtime to trap in.
//
// The result lands in the def's `value` slot — the exact shapes the
// aggregate-constant family already serves — so the mention path, the
// static pool and the tree-shaking are the aggregate family's, byte for
// byte. Nothing here runs for a program that writes no `comptime`: the
// drain is one queue-length check.

import {
  ArrayLitExpr,
  AssignStmt,
  BinaryExpr,
  BlockExpr,
  BoolLitExpr,
  BreakStmt,
  BytesLitExpr,
  CallExpr,
  CastExpr,
  CharLitExpr,
  ContinueStmt,
  Expr,
  ExprStmt,
  FieldExpr,
  FloatLitExpr,
  ForStmt,
  FnDecl,
  IdentExpr,
  IfExpr,
  IndexExpr,
  IntLitExpr,
  LetStmt,
  MatchExpr,
  PathExpr,
  Pattern,
  ReturnStmt,
  Stmt,
  StringLitExpr,
  StructLitExpr,
  TupleExpr,
  UnaryExpr,
  UnitLitExpr,
  WhileStmt,
} from "../ast.js";
import { Span } from "../span.js";
import {
  ArrayType,
  BytesType,
  EnumType,
  FnSignature,
  PrimType,
  RhoType,
  StructType,
  isHeap,
  isInlineEnum,
  isValueStruct,
  structFieldIndex,
  typeName,
  typesEqual,
  wasmOf,
} from "../types.js";
import type { Diagnostic } from "../span.js";
import type {
  BuiltinCallInfo,
  ConstDef,
  ConstValue,
  EnumCtorInfo,
  FnCallInfo,
  PatternInfo,
  VariadicCallInfo,
} from "./records.js";
import { CheckerCtor } from "./core.js";
import { constFloatLeaf, constFoldCast, constIntLeaf, constScalarInitValue, foldConstInit } from "./const-fold.js";
import type { ConstFoldCtx } from "./const-fold.js";

/** The comptime family's diagnostic code: every refusal the evaluation law makes. */
export const COMPTIME_CODE = "E0211";

/**
 * The default step budget: the evaluator steps one compile-time evaluation
 * may spend (one statement or one expression is a step). The std range
 * tables build in the tens of thousands of steps; the default leaves three
 * orders of magnitude of headroom while still bounding a runaway loop to
 * well under a second of compile time.
 */
const COMPTIME_DEFAULT_MAX_STEPS = 4_000_000;

/**
 * The default call-depth budget: the deepest call chain one evaluation may
 * build. Recursion is legal in a comptime callee; the bound keeps a
 * non-terminating recursion a fast refusal instead of a host stack
 * overflow.
 *
 * The number is a real ceiling, not a nominal one. One rho call frame
 * costs about ten host frames to evaluate (callFrame, runBody, and the
 * body's statement and expression walk), and a default Node/V8 stack dies
 * between 226 and 230 such frames in a cold process. 128 keeps a wide
 * margin under that crash point for the leaner dispatch shapes too
 * (generic and method calls cost no more per frame), so the walk a budget
 * allows is a walk the host carries.
 */
export const COMPTIME_DEFAULT_MAX_DEPTH = 128;

/**
 * The evaluator's value domain: the ConstValue shapes the aggregate-constant
 * family already carries, plus the internal `unit` the statement world
 * produces (an expression statement, a unit return). A unit never becomes a
 * constant's value — a comptime constant answers a value, and the final
 * adaptation refuses the unit shape by name.
 */
type CVal = ConstValue | { k: "unit" };

/** One binding: the value and the one-mutability law's mark. */
interface Slot {
  value: CVal;
  mutable: boolean;
  /** A deferred declaration (`let x: T;`) before its initializing assignment. */
  unset?: boolean;
}

/** A block of bindings; lookup walks outward. */
interface Env {
  vars: Map<string, Slot>;
  parent?: Env;
}

/** The control-flow signals, as exceptions the loop and call frames catch. */
class BreakSignal {
  constructor(readonly label: string | undefined) {}
}
class ContinueSignal {
  constructor(readonly label: string | undefined) {}
}
class ReturnSignal {
  constructor(readonly value: CVal) {}
}

/** The refusal signal: one reason clause, reported once at the queue drain. */
class ComptimeAbort extends Error {
  constructor(readonly reason: string, readonly span: Span) {
    super(reason);
  }
}

/**
 * The checker surface the evaluator reads: the checked state the body pass
 * recorded, plus the diagnostic sink. The composed checker satisfies this
 * structurally; the fragment hands `this` over at the drain.
 */
interface ComptimeChecker {
  readonly typeOf: Map<Expr, RhoType>;
  readonly consts: Map<string, ConstDef>;
  readonly constUses: Map<IdentExpr, ConstDef>;
  readonly enumCtors: Map<Expr, EnumCtorInfo>;
  readonly builtinCalls: Map<CallExpr, BuiltinCallInfo>;
  readonly viewCreations: Map<CallExpr, RhoType>;
  readonly methodCalls: Map<CallExpr, string>;
  readonly genericCalls: Map<CallExpr, string>;
  readonly overloadCalls: Map<CallExpr, string>;
  readonly operatorCalls: Map<Expr, string>;
  readonly indexSites: Map<IndexExpr, BuiltinCallInfo>;
  readonly mutMethodCalls: Set<CallExpr>;
  readonly localTypes: Map<LetStmt, RhoType>;
  readonly forVarTypes: Map<ForStmt, RhoType>;
  readonly variadicCalls: Map<CallExpr, VariadicCallInfo>;
  readonly fnCalls: Map<CallExpr, FnCallInfo>;
  readonly functions: Map<string, FnSignature>;
  readonly fnDecls: Map<string, FnDecl>;
  readonly patternInfo: Map<Pattern, PatternInfo>;
  error(message: string, span: Span, code?: string): Diagnostic | undefined;
}

export function WithComptime<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Drain the comptime queue, in constant-declaration order. Every body has
   * checked by now (checkModule calls this after the body pass and the
   * instance drain), so each wrapped call's callee — and everything it
   * reaches — carries its checked types and resolution records. A refused
   * evaluation reports its one E0211 and leaves the def value-less: the
   * compile fails on the error, and the def's mentions never lower.
   */
  runComptimeEvals(): void {
    if (this.comptimeQueue.length === 0) return;
    const maxSteps = this.comptimeBudgets?.maxSteps ?? COMPTIME_DEFAULT_MAX_STEPS;
    const maxDepth = this.comptimeBudgets?.maxDepth ?? COMPTIME_DEFAULT_MAX_DEPTH;
    for (const entry of this.comptimeQueue) {
      const def = this.consts.get(entry.name);
      if (def === undefined) continue; // a name collision already refused the declaration
      const engine = new ComptimeEngine(this as unknown as ComptimeChecker, entry.name, maxSteps, maxDepth);
      try {
        def.value = engine.evaluate(entry.call, entry.type);
      } catch (e) {
        if (e instanceof ComptimeAbort) {
          this.error(
            `comptime evaluation of '${entry.name}' ${e.reason} (E0211); a comptime callee is a function this compile holds the source of, and its evaluation stays pure and inside the budgets`,
            e.span,
            COMPTIME_CODE,
          );
        } else if (e instanceof RangeError) {
          // The host's evaluation stack ran out before any configured budget
          // fired. Reachable only where the source multiplies the costs the
          // budgets bound separately — deep recursion whose frames carry
          // deep expression nesting, or an operator-raised depth budget past
          // what the host carries. The crash becomes the standard refusal:
          // the same program on the same host always lands here, and the
          // compile fails by name instead of escaping as an internal crash.
          this.error(
            `comptime evaluation of '${entry.name}' exceeded the comptime evaluation depth budget — the evaluation's call frames and nested expressions outgrew the host's evaluation stack before a configured budget fired (lower [build.comptime] max-depth, or make the computation iterative) (E0211); a comptime callee is a function this compile holds the source of, and its evaluation stays pure and inside the budgets`,
            entry.call.span,
            COMPTIME_CODE,
          );
        } else {
          throw e;
        }
      }
    }
  }
};
}

/** The engine over one comptime constant's evaluation. */
class ComptimeEngine {
  /** Steps spent so far (one statement or expression is a step). */
  private steps = 0;
  /** Call frames in flight. */
  private depth = 0;
  /** The enclosing loop labels, innermost last (labeled break/continue). */
  private loopStack: (string | undefined)[] = [];
  /** The constant-read context the scalar fallback folds through. */
  private readonly foldCtx: ConstFoldCtx;

  constructor(
    private readonly c: ComptimeChecker,
    private readonly rootName: string,
    private readonly maxSteps: number,
    private readonly maxDepth: number,
  ) {
    void rootName;
    this.foldCtx = {
      typeOf: c.typeOf,
      consts: c.consts,
      enumCtors: c.enumCtors,
      // The fold's refusals are not reported here: the shapes it accepts are
      // the carry set, and a refusal answers through the evaluator's own
      // diagnostic (the caller of the fold names the reason).
      error: () => undefined,
    };
  }

  /** The budget check every statement and expression evaluation passes. */
  private tick(span: Span): void {
    if (++this.steps > this.maxSteps) {
      throw new ComptimeAbort(
        `exceeded the step budget (${this.maxSteps} steps — raise [build.comptime] max-steps or simplify the computation)`,
        span,
      );
    }
  }

  // ------------------------------------------------------------ entry --

  /**
   * Evaluate the wrapped call and adapt the result to the constant's
   * declared type. The call's arguments fold through the constant-expression
   * family (literals, constants declared before it, the arithmetic over
   * them); the callee resolves through the same tables the lowerer reads.
   */
  evaluate(call: CallExpr, declared: RhoType): ConstValue {
    const env: Env = { vars: new Map() };
    const args: CVal[] = [];
    for (const arg of call.args) {
      args.push(this.foldArg(arg));
    }
    const raw = this.evalCall(call, args, env);
    return this.adaptResult(raw, call, declared);
  }

  /**
   * One call argument, through the constant-expression family: the literals
   * and the operators over constants of scalar type (the fold carries them),
   * plus a bare constant name of any shape (the fold refuses aggregates in
   * expressions, but a comptime ARGUMENT may pass a whole constant — the
   * callee binds it like any value).
   */
  private foldArg(arg: Expr): CVal {
    this.tick(arg.span);
    if (arg.kind === "IdentExpr") {
      const direct = this.constValueByName(arg);
      if (direct !== undefined) return direct;
    }
    const folded = foldConstInit(this.foldCtx, arg, this.typeOf(arg) ?? ({ kind: "error" } as RhoType));
    if (folded.ok) return folded.value;
    throw new ComptimeAbort(
      "passed an argument that is not a compile-time value — a comptime call's arguments are literals, constants declared before it, or the constant expressions over them",
      arg.span,
    );
  }

  /** The constant registry read the evaluator's way, by a bare name. */
  private constValueByName(expr: IdentExpr): CVal | undefined {
    const def = this.c.constUses.get(expr);
    if (def === undefined) return undefined;
    return this.constValue(def, expr.span);
  }

  /** One constant's compile-time value, whichever family it declared with. */
  private constValue(def: ConstDef, span: Span): CVal {
    if (def.value !== undefined) return def.value;
    // The source-inlining family: extract the literal's leaf. A comptime
    // constant still in the queue (declared later) has no value yet — the
    // declaration-order law refuses it here with the pointed reason.
    if (def.comptime === true) {
      throw new ComptimeAbort(
        `read the constant '${def.name}', whose compile-time value is not available — comptime constants evaluate in declaration order, so a comptime callee reads only constants declared before its own comptime constant`,
        span,
      );
    }
    const scalar = constScalarInitValue(this.foldCtx, def.init, def.type);
    if (scalar !== undefined) return scalar;
    throw new ComptimeAbort(
      `read the constant '${def.name}', whose value is not a compile-time value in this evaluator's carry set`,
      span,
    );
  }

  private typeOf(expr: Expr): RhoType | undefined {
    return this.c.typeOf.get(expr);
  }

  // --------------------------------------------------------- control --

  private execBlock(block: BlockExpr, env: Env): void {
    const inner: Env = { vars: new Map(), parent: env };
    for (const stmt of block.stmts) this.execStmt(stmt, inner);
    if (block.tail !== undefined) this.evalExpr(block.tail, inner);
  }

  private execStmt(stmt: Stmt, env: Env): void {
    this.tick(stmt.span);
    switch (stmt.kind) {
      case "LetStmt": {
        const s = stmt as LetStmt;
        if (s.deferred === true) {
          env.vars.set(s.name, { value: { k: "unit" }, mutable: true, unset: true });
          return;
        }
        if (s.pattern !== undefined) {
          throw new ComptimeAbort(
            "reached a `let ... else` binding, which the compile-time evaluator does not carry — unwrap with a `match`, or compute the value directly",
            s.span,
          );
        }
        const init = this.evalExpr(s.init, env);
        if (s.destructure !== undefined) {
          const elems = this.tupleElemsOf(init, s.init.span);
          this.bindDestructure(s.destructure.elems, elems, env);
          return;
        }
        env.vars.set(s.name, { value: this.owned(init), mutable: s.isMut });
        return;
      }
      case "AssignStmt": {
        this.execAssign(stmt as AssignStmt, env);
        return;
      }
      case "WhileStmt": {
        const s = stmt as WhileStmt;
        if (s.letPattern !== undefined) {
          throw new ComptimeAbort(
            "reached a `while let` loop, which the compile-time evaluator does not carry — spell the loop as `while` over a bool, or a `match`",
            s.span,
          );
        }
        this.loopStack.push(s.label);
        try {
          while (true) {
            const cond = this.evalExpr(s.cond, env);
            if (!this.boolOf(cond, s.cond.span)) break;
            try {
              this.execBlock(s.body, env);
            } catch (e) {
              if (e instanceof BreakSignal && e.label === s.label) break;
              if (e instanceof ContinueSignal && e.label === s.label) continue;
              throw e;
            }
          }
        } finally {
          this.loopStack.pop();
        }
        return;
      }
      case "ForStmt": {
        this.execFor(stmt as ForStmt, env);
        return;
      }
      case "ReturnStmt": {
        const s = stmt as ReturnStmt;
        throw new ReturnSignal(s.value === undefined ? { k: "unit" } : this.evalExpr(s.value, env));
      }
      case "BreakStmt": {
        const s = stmt as BreakStmt;
        if (s.value !== undefined) {
          throw new ComptimeAbort(
            "reached a `break` with a value, which only a `loop` expression carries and the compile-time evaluator does not carry",
            s.span,
          );
        }
        throw new BreakSignal(s.label);
      }
      case "ContinueStmt": {
        throw new ContinueSignal((stmt as ContinueStmt).label);
      }
      case "ExprStmt": {
        this.evalExpr((stmt as ExprStmt).expr, env);
        return;
      }
      case "DeferStmt": {
        throw new ComptimeAbort(
          "reached a `defer`, which the compile-time evaluator does not carry — a comptime callee spells its cleanup where it happens",
          stmt.span,
        );
      }
    }
  }

  private execFor(stmt: ForStmt, env: Env): void {
    if (stmt.second !== undefined || stmt.destructure !== undefined) {
      throw new ComptimeAbort(
        "reached a `for` over two sequences or a destructured loop variable, which the compile-time evaluator does not carry",
        stmt.span,
      );
    }
    this.loopStack.push(stmt.label);
    try {
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start === undefined || stmt.iterable.end === undefined) {
          // The open form never reaches the evaluator (the check refused
          // it); the comptime walk answers no iterations for recovery.
          return;
        }
        const lo = this.intOf(this.evalExpr(stmt.iterable.start, env), stmt.iterable.start.span);
        const hi = this.intOf(this.evalExpr(stmt.iterable.end, env), stmt.iterable.end.span);
        const end = stmt.iterable.inclusive ? hi + 1n : hi;
        const varType = this.c.forVarTypes.get(stmt) ?? I32;
        for (let i = lo; i < end; i++) {
          const inner: Env = { vars: new Map(), parent: env };
          inner.vars.set(stmt.name, { value: this.normTo(varType, i), mutable: stmt.mutVars === true });
          try {
            this.execBlock(stmt.body, inner);
          } catch (e) {
            if (e instanceof BreakSignal && e.label === stmt.label) break;
            if (e instanceof ContinueSignal && e.label === stmt.label) continue;
            throw e;
          }
        }
        return;
      }
      // A range-method header rides here as an expr iterable: the header
      // spelled `(a..b).rev()`, `(a..=b).step(k)`, a chain of the two, or a
      // parenthesized plain range. The runtime lowers these through the
      // Range walk (checker/range.ts's Range__next carries the walk law);
      // the evaluator peels the method layers, reads the bounds, and
      // iterates the walk's exact visit order instead of aborting on the
      // RangeExpr the header carries. A chain whose base is not a range
      // literal peels to `undefined` and iterates as a sequence below —
      // nothing evaluated unless the base is the range.
      const header = this.rangeHeaderOf(stmt.iterable.expr);
      if (header !== undefined) {
        this.execRangeHeader(stmt, header, env);
        return;
      }
      const seq = this.evalExpr(stmt.iterable.expr, env);
      const elems = this.sequenceElemsOf(seq, stmt.iterable.expr.span);
      for (let i = 0; i < elems.length; i++) {
        const inner: Env = { vars: new Map(), parent: env };
        if (stmt.indexName !== undefined) {
          inner.vars.set(stmt.indexName, { value: { k: "int", type: I32, value: i }, mutable: false });
        }
        inner.vars.set(stmt.name, { value: this.owned(elems[i]!), mutable: stmt.mutVars === true });
        try {
          this.execBlock(stmt.body, inner);
        } catch (e) {
          if (e instanceof BreakSignal && e.label === stmt.label) break;
          if (e instanceof ContinueSignal && e.label === stmt.label) continue;
          throw e;
        }
      }
    } finally {
      this.loopStack.pop();
    }
  }

  /**
   * One range-method header, peeled: the base range's bounds as written, the
   * inclusive flag, and the method layers in written order (outermost
   * first). `undefined` when the shape is not a range-literal header — a
   * receiver that is not a `RangeExpr` after peeling `rev()`/`step(k)`
   * layers, an argument count the methods never take, or any other method
   * name. The peel evaluates nothing: the step arguments stay expressions
   * until the walk reads them, in the runtime's own evaluation order (the
   * bounds first, then each layer's argument as the layer applies).
   */
  private rangeHeaderOf(
    expr: Expr,
  ): { start: Expr; end: Expr; inclusive: boolean; layers: ({ kind: "rev" } | { kind: "step"; arg: Expr })[] } | undefined {
    const layers: ({ kind: "rev" } | { kind: "step"; arg: Expr })[] = [];
    let cur = expr;
    for (;;) {
      if (cur.kind !== "CallExpr") break;
      const callee = cur.callee;
      if (callee.kind !== "FieldExpr") return undefined;
      if (callee.field === "rev") {
        if (cur.args.length !== 0) return undefined;
        layers.push({ kind: "rev" });
        cur = callee.object;
        continue;
      }
      if (callee.field === "step") {
        if (cur.args.length !== 1) return undefined;
        layers.push({ kind: "step", arg: cur.args[0]! });
        cur = callee.object;
        continue;
      }
      return undefined;
    }
    if (cur.kind !== "RangeExpr") return undefined;
    if (cur.start === undefined || cur.end === undefined) return undefined;
    return { start: cur.start, end: cur.end, inclusive: cur.inclusive, layers };
  }

  /**
   * The walk itself, mirroring checker/range.ts's Range__next exactly: an
   * ascending walk visits `start + k·s` for every `k` staying in bounds; a
   * descending walk visits exactly the indices the ascending twin
   * `step(-s)` visits, in descending order, floored at the original start
   * (always visited). The composition law is the runtime's: `step(n)` sets
   * the step to `n`, `rev()` negates it, in written order. The literal
   * `step(0)`/`step(i32-min)` spellings already refused at the method
   * call's check; a computed one reaches the walk, where the runtime
   * raises the walk's invariant trap — the compile-time walk refuses
   * naming the same law instead.
   */
  private execRangeHeader(
    stmt: ForStmt,
    header: { start: Expr; end: Expr; inclusive: boolean; layers: ({ kind: "rev" } | { kind: "step"; arg: Expr })[] },
    env: Env,
  ): void {
    const lo = this.intOf(this.evalExpr(header.start, env), header.start.span);
    const hi = this.intOf(this.evalExpr(header.end, env), header.end.span);
    // The layers applied in EVALUATION order — the peel collected them
    // outermost first, and the receiver chain evaluates innermost first, so
    // the composition walks the list reversed: `(0..8).step(3).rev()` sets
    // the step then negates it (descending), `.rev().step(3)` negates the
    // step-1 range then sets the step (ascending).
    let step = 1n;
    for (let i = header.layers.length - 1; i >= 0; i--) {
      const layer = header.layers[i]!;
      if (layer.kind === "rev") {
        step = -step;
        continue;
      }
      const n = this.intOf(this.evalExpr(layer.arg, env), layer.arg.span);
      if (n === 0n) {
        throw new ComptimeAbort(
          "a computed step of zero in a range header — the walk would never move (the design record's step law): the runtime raises the walk's invariant trap, and the compile-time walk refuses instead",
          layer.arg.span,
        );
      }
      if (n === -2147483648n) {
        throw new ComptimeAbort(
          "a computed step of -2147483648 in a range header — its negation would overflow the reversed walk (the design record's step law): the runtime raises the walk's invariant trap, and the compile-time walk refuses instead",
          layer.arg.span,
        );
      }
      step = n;
    }
    const varType = this.c.forVarTypes.get(stmt) ?? I32;
    // One body turn: false when the body broke this loop, true to keep
    // walking (a `continue` rides the same answer); every other signal
    // propagates to its own loop.
    const runBody = (v: bigint): boolean => {
      const inner: Env = { vars: new Map(), parent: env };
      inner.vars.set(stmt.name, { value: this.normTo(varType, v), mutable: stmt.mutVars === true });
      try {
        this.execBlock(stmt.body, inner);
      } catch (e) {
        if (e instanceof BreakSignal && e.label === stmt.label) return false;
        if (e instanceof ContinueSignal && e.label === stmt.label) return true;
        throw e;
      }
      return true;
    };
    if (step > 0n) {
      for (let v = lo; header.inclusive ? v <= hi : v < hi; v += step) {
        if (!runBody(v)) return;
      }
      return;
    }
    // Descending: the twin `step(-s)` visits lo + k·t while in bounds; the
    // descent starts at the last such index and floors at lo. The twin's
    // empty law is the runtime's: exclusive walks answer nothing from
    // lo >= hi, inclusive walks from lo > hi.
    const t = -step;
    if (header.inclusive ? lo > hi : lo >= hi) return;
    const span = hi - lo;
    const k = header.inclusive ? span / t : (span - 1n) / t;
    for (let v = lo + k * t; v >= lo; v -= t) {
      if (!runBody(v)) return;
    }
  }

  private execAssign(stmt: AssignStmt, env: Env): void {
    const target = stmt.target;
    if (target.kind === "VarTarget") {
      const slot = this.lookup(env, target.name, stmt.span);
      if (!slot.mutable) {
        throw new ComptimeAbort(`wrote the immutable binding '${target.name}' — the one-mutability law holds at compile time too`, stmt.span);
      }
      slot.value = this.assignValue(slot.value, stmt, env, undefined);
      delete slot.unset; // the initializing assignment lands
      return;
    }
    if (target.kind === "FieldTarget") {
      const parent = this.evalExpr(target.object, env);
      const place = this.fieldPlace(parent, target.field, target.fieldSpan);
      place.write(this.assignValue(place.read(), stmt, env, undefined));
      return;
    }
    // IndexTarget: `a[i] = v` — the element write over an array value. The
    // same one-component law the read keeps (guarded honestly).
    if (target.indices.length !== 1) {
      throw new ComptimeAbort("an index list is not a constant expression", target.span);
    }
    const seq = this.evalExpr(target.object, env);
    const indexExpr = target.indices[0]!;
    const idx = this.intOf(this.evalExpr(indexExpr, env), indexExpr.span);
    const arr = this.arrayValueOf(seq, target.object.span);
    const i = this.indexInRange(arr, idx, target.span);
    arr.elems[i] = asConst(this.assignValue(arr.elems[i]!, stmt, env, undefined));
  }

  /** The read-modify-write of one compound assignment (`x += v`). */
  private assignValue(current: CVal, stmt: AssignStmt, env: Env, wrapType: PrimType | undefined): CVal {
    if (stmt.op === "=") return this.owned(this.evalExpr(stmt.value, env));
    const rhs = this.evalExpr(stmt.value, env);
    const binOp = stmt.op.slice(0, -1) as BinaryExpr["op"];
    return this.binaryValue(binOp, current, rhs, stmt.span, wrapType);
  }

  // ------------------------------------------------------- expressions --

  private evalExpr(expr: Expr, env: Env): CVal {
    this.tick(expr.span);
    switch (expr.kind) {
      case "IntLitExpr": {
        const type = this.primOf(expr, "an integer literal");
        // An unsuffixed integer literal adapted to a float context carries a
        // float leaf, exactly like the constant initializer fold's leaf.
        if (type.name === "f32" || type.name === "f64") return constFloatLeaf(type, Number((expr as IntLitExpr).value));
        return constIntLeaf(type, (expr as IntLitExpr).value);
      }
      case "FloatLitExpr": {
        const type = this.primOf(expr, "a float literal");
        return constFloatLeaf(type, (expr as FloatLitExpr).value);
      }
      case "BoolLitExpr":
        return { k: "bool", type: BOOL, value: (expr as BoolLitExpr).value };
      case "CharLitExpr":
        return { k: "char", type: CHAR, value: (expr as CharLitExpr).value };
      case "StringLitExpr":
        return { k: "string", type: STRING, value: (expr as StringLitExpr).value };
      case "BytesLitExpr":
        // A bytes literal IS a Bytes value: its content bytes ride verbatim
        // (the parser already decoded the escapes into 0..255 words).
        return { k: "bytes", type: BYTES, bytes: (expr as BytesLitExpr).bytes.slice() };
      case "UnitLitExpr":
        return { k: "unit" };
      case "IdentExpr": {
        const name = (expr as IdentExpr).name;
        const slot = this.lookupQuiet(env, name);
        if (slot !== undefined) {
          if (slot.unset === true) {
            throw new ComptimeAbort(`read the deferred binding '${name}' before its initializing assignment`, expr.span);
          }
          return slot.value;
        }
        const cnst = this.constValueByName(expr as IdentExpr);
        if (cnst !== undefined) return cnst;
        // The bare builtin `None` value: the checker resolved the ident as
        // the zero-payload variant and recorded the constructor on the node,
        // the same record a qualified `Option.None` path carries — the
        // canonical bare spelling evaluates exactly like the qualified one.
        const noneCtor = this.c.enumCtors.get(expr as unknown as Expr);
        if (noneCtor !== undefined) {
          const variant = noneCtor.def.variants[noneCtor.variantIndex]!;
          if (variant.payloads.length === 0) {
            return enumValue({ kind: "enum", def: noneCtor.def }, noneCtor.variantIndex, []);
          }
        }
        throw new ComptimeAbort(
          `read the name '${name}', which is neither a local of the evaluated body nor a constant — a comptime evaluation sees compile-time values only`,
          expr.span,
        );
      }
      case "PathExpr": {
        const ctor = this.c.enumCtors.get(expr);
        if (ctor !== undefined) {
          const variant = ctor.def.variants[ctor.variantIndex]!;
          if (variant.payloads.length !== 0) {
            throw new ComptimeAbort(
              `built the variant '${ctor.def.name}.${variant.name}' without its payload — the checked form is a call`,
              expr.span,
            );
          }
          return enumValue({ kind: "enum", def: ctor.def }, ctor.variantIndex, []);
        }
        throw new ComptimeAbort(
          "reached a path value that is not an enum constructor — a function named as a value has no compile-time call to evaluate",
          expr.span,
        );
      }
      case "UnaryExpr": {
        const s = expr as UnaryExpr;
        const operand = this.evalExpr(s.operand, env);
        if (s.op === "!") return { k: "bool", type: BOOL, value: !this.boolOf(operand, s.operand.span) };
        if (operand.k === "int") return constIntLeaf(operand.type, negate(operand.value));
        if (operand.k === "float") return constFloatLeaf(operand.type, -operand.value);
        throw new ComptimeAbort("applied unary '-' to a value that is not a number", s.span);
      }
      case "BinaryExpr": {
        const s = expr as BinaryExpr;
        if (s.op === "&&" || s.op === "||") {
          const left = this.boolOf(this.evalExpr(s.left, env), s.left.span);
          if (s.op === "&&" && !left) return { k: "bool", type: BOOL, value: false };
          if (s.op === "||" && left) return { k: "bool", type: BOOL, value: true };
          return { k: "bool", type: BOOL, value: this.boolOf(this.evalExpr(s.right, env), s.right.span) };
        }
        const operatorTarget = this.c.operatorCalls.get(expr);
        if (operatorTarget !== undefined) {
          return this.callMangled(operatorTarget, [this.evalExpr(s.left, env), this.evalExpr(s.right, env)], s.span);
        }
        const left = this.evalExpr(s.left, env);
        const right = this.evalExpr(s.right, env);
        const wrap = this.primOfType(this.typeOf(expr));
        return this.binaryValue(s.op, left, right, s.span, wrap);
      }
      case "CastExpr": {
        const s = expr as CastExpr;
        const operand = this.evalExpr(s.expr, env);
        const to = this.primOf(expr, "a cast");
        if (operand.k !== "int" && operand.k !== "char" && operand.k !== "float") {
          throw new ComptimeAbort("cast a value that is not a number or char", s.span);
        }
        const cast = constFoldCast(operand, to);
        if (cast === undefined) {
          throw new ComptimeAbort("cast between types the compile-time evaluator does not carry", s.span);
        }
        return cast;
      }
      case "CallExpr": {
        const call = expr as CallExpr;
        const args: CVal[] = [];
        for (const arg of call.args) args.push(this.evalExpr(arg, env));
        return this.evalCall(call, args, env);
      }
      case "FieldExpr": {
        const s = expr as FieldExpr;
        // A packed-struct view's field read rides runtime memory (the
        // borrowed region): the comptime walk aborts rather than answer a
        // constant the region never held.
        const objType = this.c.typeOf.get(s.object);
        if (objType !== undefined && objType.kind === "struct" && objType.def.view !== undefined) {
          throw new ComptimeAbort(
            "reached a field read through a packed-struct view — the view reads the borrowed Bytes region at runtime, which the compile-time evaluator does not carry",
            s.span,
          );
        }
        const object = this.evalExpr(s.object, env);
        return this.fieldPlace(object, s.field, s.fieldSpan).read();
      }
      case "IndexExpr": {
        const s = expr as IndexExpr;
        // The builtin collections' index read is a ONE-component surface
        // (a bracket list is the impl-Index overload surface, and a user
        // overload call is not a constant); the checker refuses the list on
        // a builtin before this evaluator sees it — guarded honestly.
        if (s.indices.length !== 1) {
          throw new ComptimeAbort("an index list is not a constant expression", s.span);
        }
        const seq = this.evalExpr(s.object, env);
        const indexExpr = s.indices[0]!;
        const idx = this.intOf(this.evalExpr(indexExpr, env), indexExpr.span);
        // A Bytes index read (`b[i]`) answers the ONE byte at the offset —
        // the same checked read `b.get(i)` lowers to (the checker records
        // both sites as bytes_get).
        if (seq.k === "bytes") {
          const i = this.byteIndexInRange(seq.bytes.length, idx, s.span);
          return { k: "int", type: BYTE, value: seq.bytes[i]! };
        }
        const arr = this.arrayValueOf(seq, s.object.span);
        return this.owned(this.arrGet(arr, idx, s.span));
      }
      case "StructLitExpr": {
        const s = expr as StructLitExpr;
        const type = this.structTypeOf(expr);
        const baseFields = s.base !== undefined ? this.structFieldsOf(this.evalExpr(s.base, env), s.base.span) : undefined;
        const byName = new Map<string, CVal>();
        if (baseFields !== undefined) {
          for (let i = 0; i < type.def.fields.length; i++) {
            byName.set(type.def.fields[i]!.name, baseFields[i]!);
          }
        }
        for (const field of s.fields) {
          byName.set(field.name, this.owned(this.evalExpr(field.value, env)));
        }
        const fields: CVal[] = [];
        for (const defField of type.def.fields) {
          const written = byName.get(defField.name);
          if (written === undefined) {
            throw new ComptimeAbort(`built '${s.name}' without the field '${defField.name}'`, s.span);
          }
          fields.push(written);
        }
        return structValue(type, fields);
      }
      case "TupleExpr": {
        const s = expr as TupleExpr;
        const type = this.structTypeOf(expr);
        const fields = s.elems.map((e) => this.owned(this.evalExpr(e, env)));
        return structValue(type, fields);
      }
      case "ArrayLitExpr": {
        const s = expr as ArrayLitExpr;
        const type = this.typeOf(expr);
        if (type !== undefined && type.kind === "array") {
          // The heap `Array[T]` literal.
          const elems = s.elems.map((e) => this.owned(this.evalExpr(e, env)));
          return arrayValue(type, elems);
        }
        if (type !== undefined && type.kind === "struct" && type.def.fixArray !== undefined) {
          const elemType = type.def.fixArray.elem;
          const n = type.def.fixArray.n;
          const elems: CVal[] = [];
          if (s.repeat !== undefined) {
            const v = this.owned(this.evalExpr(s.elems[0]!, env));
            for (let i = 0; i < n; i++) elems.push(v);
          } else {
            if (s.elems.length !== n) {
              throw new ComptimeAbort(`built a fixed array of ${n} elements with ${s.elems.length} literals`, s.span);
            }
            for (const e of s.elems) elems.push(this.owned(this.evalExpr(e, env)));
          }
          // The value carries the checker's own fixed-array type (the
          // anonymous struct def whose `fixArray` marks it) — the mark
          // `owned` reads to copy the array member-wise, the runtime's
          // value law for this family. A heap array keeps the plain array
          // type and shares, exactly what its reference semantics make it.
          return arrayValue(type as unknown as ArrayType, elems);
        }
        throw new ComptimeAbort("built an array literal whose type the evaluator cannot read", s.span);
      }
      case "BlockExpr":
        return this.evalBlockValue(expr as BlockExpr, env);
      case "IfExpr": {
        const s = expr as IfExpr;
        let bindings: Env | undefined;
        let taken: boolean;
        if (s.letPattern !== undefined) {
          const matched = this.evalExpr(s.cond, env);
          bindings = { vars: new Map(), parent: env };
          taken = this.matchPattern(this.patternInfo(s.letPattern, s.span), matched, bindings, s.cond.span);
        } else {
          taken = this.boolOf(this.evalExpr(s.cond, env), s.cond.span);
        }
        if (taken) {
          return this.evalBlockValue(s.thenBranch, bindings ?? env);
        }
        if (s.elseBranch === undefined) return { k: "unit" };
        return this.evalExpr(s.elseBranch, bindings ?? env);
      }
      case "MatchExpr": {
        const s = expr as MatchExpr;
        const scrutinee = this.evalExpr(s.scrutinee, env);
        for (const arm of s.arms) {
          const info = this.c.patternInfo.get(arm.pattern);
          if (info === undefined) continue;
          const bindings: Env = { vars: new Map(), parent: env };
          if (!this.matchPattern(info, scrutinee, bindings, arm.span)) continue;
          if (arm.guard !== undefined && !this.boolOf(this.evalExpr(arm.guard, bindings), arm.guard.span)) continue;
          return this.evalExpr(arm.body, bindings);
        }
        throw new ComptimeAbort("matched no arm — the match was not exhaustive (the checker refuses that shape; this evaluator saw a recovery pattern)", s.span);
      }
      case "ComptimeExpr":
        throw new ComptimeAbort(
          "reached a nested comptime prefix — comptime names a whole constant initializer, and one evaluation never re-enters the form",
          expr.span,
        );
      default:
        throw new ComptimeAbort(
          `reached a construct the compile-time evaluator does not carry (${CONSTRUCT_NAMES[expr.kind] ?? expr.kind}) — a comptime callee computes over the language's pure data and control flow: locals, arithmetic, calls, arrays, structs, tuples, enums, if/match/while/for`,
          expr.span,
        );
    }
  }

  /** A block in value position: the tail's value, or unit. */
  private evalBlockValue(block: BlockExpr, env: Env): CVal {
    const inner: Env = { vars: new Map(), parent: env };
    for (const stmt of block.stmts) this.execStmt(stmt, inner);
    if (block.tail !== undefined) return this.evalExpr(block.tail, inner);
    return { k: "unit" };
  }

  // ------------------------------------------------------------- calls --

  private evalCall(call: CallExpr, args: CVal[], env: Env): CVal {
    // The resolution order is the lowerer's: variadic, builtin, method,
    // enum constructor, generic instance, function value, overload, plain.
    if (this.c.variadicCalls.has(call)) {
      throw new ComptimeAbort(
        "reached a variadic call — the gather is a runtime form the compile-time evaluator does not carry",
        call.span,
      );
    }
    const builtin = this.c.builtinCalls.get(call);
    if (builtin !== undefined) {
      // A method-shaped builtin carries the receiver as its first argument
      // (the same shape the lowering's evalArgs reads): prepend the
      // evaluated receiver when the call spelled one.
      const full =
        builtin.isMethod && call.callee.kind === "FieldExpr"
          ? [this.evalExpr((call.callee as FieldExpr).object, env), ...args]
          : args;
      return this.evalBuiltin(call, builtin, full);
    }
    const methodTarget = this.c.methodCalls.get(call);
    if (methodTarget !== undefined && call.callee.kind === "FieldExpr") {
      return this.evalMethodCall(call, methodTarget, args, env);
    }
    const ctor = this.c.enumCtors.get(call);
    if (ctor !== undefined) {
      const variant = ctor.def.variants[ctor.variantIndex]!;
      if (args.length !== variant.payloads.length) {
        throw new ComptimeAbort(`built '${ctor.def.name}.${variant.name}' with ${args.length} payloads, the variant carries ${variant.payloads.length}`, call.span);
      }
      return enumValue({ kind: "enum", def: ctor.def }, ctor.variantIndex, args);
    }
    const genericTarget = this.c.genericCalls.get(call);
    if (genericTarget !== undefined) return this.callMangled(genericTarget, args, call.span);
    if (this.c.fnCalls.has(call)) {
      throw new ComptimeAbort(
        "reached a call through a function-typed value — a fn value has no compile-time target; a comptime callee calls functions by name",
        call.span,
      );
    }
    // A packed-struct view creation aborts the comptime walk: the view's
    // words are runtime addresses over a Bytes region — the compile-time
    // evaluator carries no borrowed windows, and a wrong constant here
    // would poison every field read through the view.
    if (this.c.viewCreations.has(call)) {
      throw new ComptimeAbort(
        "reached a packed-struct view creation — the view's words are runtime addresses over a Bytes region, which the compile-time evaluator does not carry",
        call.span,
      );
    }
    const overloadTarget = this.c.overloadCalls.get(call);
    if (overloadTarget !== undefined) return this.callMangled(overloadTarget, args, call.span);
    const plain = this.plainCalleeName(call.callee);
    if (plain !== undefined) {
      const sig = this.c.functions.get(plain);
      if (sig !== undefined) {
        if (this.c.fnDecls.has(plain)) return this.callMangled(plain, args, call.span);
        // A signature the body pass never gave a body: an extern declaration
        // — the binary-package law. The body lives in another module; the
        // compiler holds no source to evaluate, and the call refuses by name.
        throw new ComptimeAbort(
          `called '${plain}', whose body the compiler does not hold — an extern (or binary-package) function imports its body from another module, and comptime evaluates source this compile carries only`,
          call.span,
        );
      }
    }
    throw new ComptimeAbort(
      "reached a call the evaluator cannot resolve to a function body — a comptime callee is a plain function or method this compile holds the source of",
      call.span,
    );
  }

  private evalMethodCall(call: CallExpr, mangled: string, args: CVal[], env: Env): CVal {
    const recvExpr = (call.callee as FieldExpr).object;
    const recvType = this.typeOf(recvExpr);
    const sig = this.c.functions.get(mangled);
    if (sig === undefined) {
      throw new ComptimeAbort("reached a method call whose signature is missing — an internal resolution gap", call.span);
    }
    const isMut = this.c.mutMethodCalls.has(call);
    if (isMut && recvType !== undefined && copiesAsValue(recvType)) {
      // A mut method over a VALUE receiver: the ABI hands the members in and
      // takes them back, so the evaluator copies, calls, and writes the
      // mutated copy back through the receiver place — a plain binding, the
      // one place this evaluator writes back.
      const copy = this.owned(this.evalExpr(recvExpr, env));
      const outcome = this.callFrame(mangled, sig, [copy, ...args], call.span, sig.params[0]?.name);
      if (!this.writeBackPlace(recvExpr, outcome.mutatedReceiver ?? copy, env)) {
        throw new ComptimeAbort(
          "called a mut method whose receiver place is not a plain binding — a comptime mut call writes the value receiver back through a named binding",
          call.span,
        );
      }
      return outcome.ret;
    }
    const recv = this.evalExpr(recvExpr, env);
    const outcome = this.callFrame(mangled, sig, [recv, ...args], call.span, undefined);
    return outcome.ret;
  }

  private callMangled(mangled: string, args: CVal[], span: Span): CVal {
    const sig = this.c.functions.get(mangled);
    if (sig === undefined) {
      throw new ComptimeAbort(`resolved the call to '${mangled}', whose signature is missing — an internal resolution gap`, span);
    }
    if (!this.c.fnDecls.has(mangled)) {
      // The binary-package law, reached through a method or overload
      // resolution: the callee's body is not this compile's source.
      throw new ComptimeAbort(
        `called '${mangled}', whose body the compiler does not hold — an extern (or binary-package) function imports its body from another module, and comptime evaluates source this compile carries only`,
        span,
      );
    }
    return this.callFrame(mangled, sig, args, span, undefined).ret;
  }

  private callFrame(
    mangled: string,
    sig: FnSignature,
    args: CVal[],
    span: Span,
    mutatedParam: string | undefined,
  ): { ret: CVal; mutatedReceiver?: CVal } {
    if (args.length !== sig.params.length) {
      throw new ComptimeAbort(
        `called '${sig.name}' with ${args.length} argument(s), the signature carries ${sig.params.length} — a comptime call writes every argument (a defaulted fill is not a compile-time form)`,
        span,
      );
    }
    if (this.depth + 1 > this.maxDepth) {
      throw new ComptimeAbort(
        `exceeded the call-depth budget (${this.maxDepth} frames — raise [build.comptime] max-depth or make the computation iterative)`,
        span,
      );
    }
    const decl = this.c.fnDecls.get(mangled)!;
    if (decl.body === undefined) {
      throw new ComptimeAbort(`called '${sig.name}', whose declaration carries no body to evaluate`, span);
    }
    const frame: Env = { vars: new Map() };
    for (let i = 0; i < sig.params.length; i++) {
      const param = sig.params[i]!;
      frame.vars.set(param.name, { value: this.owned(args[i]!), mutable: param.mutBinding === true });
    }
    this.depth++;
    let ret: CVal;
    try {
      ret = this.runBody(decl.body, frame);
    } finally {
      this.depth--;
    }
    const out: { ret: CVal; mutatedReceiver?: CVal } = { ret };
    // The mutated receiver slot, read after the frame unwound (a mut method
    // over a value receiver writes the copy the ABI hands back).
    if (mutatedParam !== undefined) {
      const slot = frame.vars.get(mutatedParam);
      if (slot !== undefined) out.mutatedReceiver = slot.value;
    }
    return out;
  }

  /**
   * One body run: the return signal's value, or the body block's own tail —
   * a function's value is its block's tail exactly as the lowering reads it
   * — or unit when the tail is absent.
   */
  private runBody(body: BlockExpr, frame: Env): CVal {
    try {
      return this.evalBlockValue(body, frame);
    } catch (e) {
      if (e instanceof ReturnSignal) return e.value;
      throw e;
    }
  }

  // ---------------------------------------------------------- builtins --

  private evalBuiltin(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    switch (info.kind) {
      case "array_new": {
        const elem = this.arrayElemOf(call);
        return arrayValue({ kind: "array", elem }, []);
      }
      case "array_new_cap": {
        const elem = this.arrayElemOf(call);
        if (isHeap(elem)) {
          throw new ComptimeAbort(
            "built Array.new(n) over a heap element type — the compile-time form fills no pointer slots; build with push",
            call.span,
          );
        }
        const n = this.intOf(args[0]!, call.span);
        const elems: CVal[] = [];
        const zero = this.zeroOf(call, elem);
        for (let i = 0; i < n; i++) elems.push(zero);
        return arrayValue({ kind: "array", elem }, elems);
      }
      case "array_new_fill": {
        const elem = this.arrayElemOf(call);
        const n = this.intOf(args[0]!, call.span);
        const v = this.owned(args[1]!);
        const elems: CVal[] = [];
        for (let i = 0; i < n; i++) elems.push(v);
        return arrayValue({ kind: "array", elem }, elems);
      }
      case "array_push": {
        const arr = this.selfArrayOf(call, args);
        arr.elems.push(asConst(this.owned(args[1]!)));
        return { k: "unit" };
      }
      case "array_pop": {
        const arr = this.selfArrayOf(call, args);
        const elem = arr.elems.pop();
        if (elem === undefined) {
          throw new ComptimeAbort("popped an empty array — the computation has no runtime to trap in", call.span);
        }
        return elem;
      }
      case "array_len": {
        const arr = this.selfArrayOf(call, args);
        return { k: "int", type: I32, value: arr.elems.length };
      }
      case "array_get": {
        const arr = this.selfArrayOf(call, args);
        const i = this.intOf(args[1]!, call.span);
        return this.owned(this.arrGet(arr, i, call.span));
      }
      case "array_get_unchecked": {
        const arr = this.selfArrayOf(call, args);
        const i = this.intOf(args[1]!, call.span);
        const elem = arr.elems[Number(i)];
        if (elem === undefined) {
          throw new ComptimeAbort("read an element the array does not carry (the unchecked form still names a slot)", call.span);
        }
        return this.owned(elem);
      }
      case "array_set": {
        const arr = this.selfArrayOf(call, args);
        const i = this.intOf(args[1]!, call.span);
        arr.elems[Number(this.indexInRange(arr, i, call.span))] = asConst(this.owned(args[2]!));
        return { k: "unit" };
      }
      case "array_set_unchecked": {
        const arr = this.selfArrayOf(call, args);
        const i = this.intOf(args[1]!, call.span);
        const at = Number(i);
        if (arr.elems[at] === undefined) {
          throw new ComptimeAbort("wrote an element the array does not carry (the unchecked form still names a slot)", call.span);
        }
        arr.elems[at] = asConst(this.owned(args[2]!));
        return { k: "unit" };
      }
      case "array_contains": {
        const arr = this.selfArrayOf(call, args);
        const v = args[1]!;
        for (const elem of arr.elems) {
          if (this.valuesEqual(elem, v)) return { k: "bool", type: BOOL, value: true };
        }
        return { k: "bool", type: BOOL, value: false };
      }
      case "array_indexOf": {
        const arr = this.selfArrayOf(call, args);
        const v = args[1]!;
        for (let i = 0; i < arr.elems.length; i++) {
          if (this.valuesEqual(arr.elems[i]!, v)) return { k: "int", type: I32, value: i };
        }
        return { k: "int", type: I32, value: -1 };
      }
      // -- the string family: every op reads the value's own content, the
      //    same answer the runtime helpers compute over the pooled bytes --
      case "str_len": {
        // len()/byteLen() share the kind: the BYTE length (the byte surface's
        // own bound).
        return { k: "int", type: I32, value: utf8Encode(this.stringOf(args[0]!, call.span)).length };
      }
      case "str_chars": {
        const out: CVal[] = [];
        for (const cp of scalarsOf(this.stringOf(args[0]!, call.span))) {
          out.push({ k: "char", type: CHAR, value: cp });
        }
        return arrayValue({ kind: "array", elem: CHAR }, out);
      }
      case "str_chars_count":
        return { k: "int", type: I32, value: scalarsOf(this.stringOf(args[0]!, call.span)).length };
      case "str_char_at": {
        // charAt(i) is the total read: a negative index or one past the last
        // character answers None, never a trap.
        const cps = scalarsOf(this.stringOf(args[0]!, call.span));
        const i = Number(this.intOf(args[1]!, call.span));
        if (i < 0 || i >= cps.length) return this.noneOf(info);
        return enumValue(info.optionType!, 0, [{ k: "char", type: CHAR, value: cps[i]! }]);
      }
      case "str_byte_at": {
        // byteAt(i) is the checked read the runtime traps on: out of range
        // (unsigned — a negative index is out of range the same way) refuses
        // here, naming the bounds.
        const s = this.stringOf(args[0]!, call.span);
        const bytes = utf8Encode(s);
        const i = Number(this.intOf(args[1]!, call.span));
        return { k: "int", type: BYTE, value: bytes[this.byteIndexInRange(bytes.length, i, call.span)]! };
      }
      case "str_into_bytes": {
        // The string's UTF-8 bytes move into a fresh exact-length Bytes
        // buffer — the bytes were always well-formed UTF-8 (a string value
        // only ever holds well-formed content in this evaluator: literals
        // and strict decodes), so the move is the whole story, exactly the
        // runtime's law.
        return { k: "bytes", type: BYTES, bytes: utf8Encode(this.stringOf(args[0]!, call.span)) };
      }
      case "str_from_bytes": {
        // The two decodes share the kind (the lowerer reads strict from the
        // Option shape's presence): the lossy spelling refuses by name, the
        // strict decode is total both sides — well-formed RFC 3629 UTF-8
        // answers Some of the text (no overlong forms, no surrogate halves,
        // nothing above U+10FFFF, no truncated sequence), anything else
        // answers None — the exact answer the runtime's Option carries, so a
        // comptime decode equals the same call's runtime answer bit for bit.
        if (info.optionType === undefined) {
          throw new ComptimeAbort(
            "reached the builtin 'string.fromBytesLossy(b)', which the compile-time evaluator does not carry — a comptime evaluation stays inside pure data computation (no I/O, no clocks, no externs, no allocation side)",
            call.span,
          );
        }
        const bytes = this.bytesContentOf(args[0]!, call.span);
        const text = utf8DecodeStrict(bytes);
        if (text === undefined) return this.noneOf(info);
        return enumValue(info.optionType, 0, [{ k: "string", type: STRING, value: text }]);
      }
      // -- the Bytes family: the buffer builds byte by byte, the same
      //    content law the runtime's growth carries --
      case "bytes_new":
      case "bytes_new_cap":
        // The capacity form answers the same empty buffer: capacity is a
        // growth hint the runtime clamps and no rho read observes, so the
        // compile-time form has nothing to carry for it.
        return { k: "bytes", type: BYTES, bytes: [] };
      case "bytes_new_fill": {
        // The fill form is a LENGTH: a negative count traps at runtime, so
        // it refuses here; each byte takes the value's low eight bits (the
        // push law).
        const n = Number(this.intOf(args[0]!, call.span));
        if (n < 0) {
          throw new ComptimeAbort("filled Bytes.new(n, v) with a negative count — the computation has no runtime to trap in", call.span);
        }
        const fill = Number(this.intOf(args[1]!, call.span)) & 255;
        return { k: "bytes", type: BYTES, bytes: new Array<number>(n).fill(fill) };
      }
      case "bytes_push": {
        const b = this.bytesValueOf(args[0]!, call);
        b.bytes.push(Number(this.intOf(args[1]!, call.span)) & 255);
        return { k: "unit" };
      }
      case "bytes_get": {
        const b = this.bytesValueOf(args[0]!, call);
        const i = Number(this.intOf(args[1]!, call.span));
        return { k: "int", type: BYTE, value: b.bytes[this.byteIndexInRange(b.bytes.length, i, call.span)]! };
      }
      case "bytes_get_unchecked": {
        // The unchecked family still names a slot at compile time: an
        // out-of-range index has no byte to answer (the array family's own
        // unchecked law).
        const b = this.bytesValueOf(args[0]!, call);
        const i = Number(this.intOf(args[1]!, call.span));
        const at = this.byteIndexInRange(b.bytes.length, i, call.span);
        return { k: "int", type: BYTE, value: b.bytes[at]! };
      }
      case "bytes_set":
      case "bytes_set_unchecked": {
        const b = this.bytesValueOf(args[0]!, call);
        const i = Number(this.intOf(args[1]!, call.span));
        const at = this.byteIndexInRange(b.bytes.length, i, call.span);
        b.bytes[at] = Number(this.intOf(args[2]!, call.span)) & 255;
        return { k: "unit" };
      }
      case "bytes_len": {
        const b = this.bytesValueOf(args[0]!, call);
        return { k: "int", type: I32, value: b.bytes.length };
      }
      case "float_math":
        return this.floatMath(call, info, args);
      case "float_class":
        return this.floatClass(call, info, args);
      case "float_to_bits":
      case "float_from_bits":
        return this.floatBits(call, info, args);
      case "int_bits":
        return this.intBits(call, info, args);
      case "checked_arith":
        return this.checkedArith(call, info, args);
      case "enum_method":
        return this.enumMethod(call, info, args);
      case "assert":
      case "debug_assert": {
        if (!this.boolOf(args[0]!, call.span)) {
          const what = info.msg !== undefined ? `the assertion '${info.msg}'` : "an assertion";
          throw new ComptimeAbort(`${what} failed at compile time — the value must be computable without trapping`, call.span);
        }
        return { k: "unit" };
      }
      case "unreachable":
        throw new ComptimeAbort(
          info.msg !== undefined ? `reached unreachable('${info.msg}')` : "reached unreachable() — the computation has no runtime to trap in",
          call.span,
        );
      default:
        throw new ComptimeAbort(
          `reached the builtin '${BUILTIN_NAMES[info.kind] ?? info.kind}', which the compile-time evaluator does not carry — a comptime evaluation stays inside pure data computation (no I/O, no clocks, no externs, no allocation side)`,
          call.span,
        );
    }
  }

  /** The Option/Result data methods: the tag reads and the payload copies. */
  private enumMethod(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    const recv = args[0]!;
    if (recv.k !== "enum") throw new ComptimeAbort("called an enum method on a value that is not an enum", call.span);
    const carried = recv.variantIndex === 0;
    switch (info.enumMethod) {
      case "isPresent":
        return { k: "bool", type: BOOL, value: carried };
      case "isAbsent":
        return { k: "bool", type: BOOL, value: !carried };
      case "unwrap":
        if (!carried) {
          throw new ComptimeAbort("unwrapped the absent variant — the compile-time value must be present to unwrap", call.span);
        }
        return recv.payloads[0] ?? { k: "unit" };
      case "unwrapOr":
        return carried ? recv.payloads[0] ?? { k: "unit" } : this.owned(args[1]!);
      case "okOr": {
        // The Option-to-Result bridge: Ok(v) on the carrying arm, Err(err)
        // on the absent one — the answer rides `enumResultType`, the
        // Result[T, F] the checker built with the argument's own type.
        const res = info.enumResultType;
        if (res === undefined) {
          throw new ComptimeAbort("reached okOr with no answer enum — an internal gap", call.span);
        }
        if (carried) {
          return enumValue(res, 0, recv.payloads[0] !== undefined ? [recv.payloads[0]] : []);
        }
        return enumValue(res, 1, [this.owned(args[1]!)]);
      }
      default:
        throw new ComptimeAbort(
          "reached an enum method that takes a function value (map/mapErr/andThen) — the compile-time evaluator calls functions by name, not through values",
          call.span,
        );
    }
  }

  private checkedArith(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    const type = (info.argType ?? I32) as PrimType;
    const a = args[0]!;
    const b = args[1]!;
    if (a.k !== "int" || b.k !== "int") throw new ComptimeAbort("checked arithmetic over a value that is not an integer", call.span);
    const av = BigInt(a.value);
    const bv = BigInt(b.value);
    let v: bigint;
    switch (info.arithOp) {
      case "add": v = av + bv; break;
      case "sub": v = av - bv; break;
      case "mul": v = av * bv; break;
      case "div":
        if (bv === 0n) return this.noneOf(info);
        v = av / bv;
        break;
      case "rem":
        if (bv === 0n) return this.noneOf(info);
        v = av % bv;
        break;
      default:
        throw new ComptimeAbort("reached a checked-arithmetic op the evaluator does not carry", call.span);
    }
    const wrapped = constIntLeaf(type, v);
    // The mathematical result must fit the width (the checked method's
    // contract); MIN / -1 is the one division case whose quotient fits the
    // wrap but whose mathematical shape the width refuses.
    if (!this.intFits(type, asNumber(wrapped.value), av, bv, info.arithOp!)) return this.noneOf(info);
    const opt = info.optionType!;
    return enumValue(opt, 0, [wrapped]);
  }

  private intFits(type: PrimType, wrapped: number | bigint, a: bigint, b: bigint, op: string): boolean {
    if (op === "div" || op === "rem") return !(a === -(2n ** 63n) && b === -1n && type.name === "i64");
    const width = INT_WIDTHS[type.name];
    if (width === undefined) return true;
    const signed = type.name === "i8" || type.name === "i16" || type.name === "i32" || type.name === "i64";
    const big = BigInt(wrapped);
    if (signed) {
      const half = 2n ** BigInt(width - 1);
      return big >= -half && big < half;
    }
    const full = 2n ** BigInt(width);
    return big >= 0n && big < full;
  }

  private noneOf(info: BuiltinCallInfo): CVal {
    const opt = info.optionType!;
    return enumValue(opt, 1, []);
  }

  private floatMath(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    const recv = args[0]!;
    if (recv.k !== "float") throw new ComptimeAbort("called a float method on a value that is not a float", call.span);
    const fround = recv.type.name === "f32" ? Math.fround : (v: number) => v;
    const a = recv.value;
    switch (info.floatOp) {
      case "sqrt": return { k: "float", type: recv.type, value: fround(Math.sqrt(a)) };
      case "abs": return { k: "float", type: recv.type, value: Math.abs(a) };
      case "floor": return { k: "float", type: recv.type, value: Math.floor(a) };
      case "ceil": return { k: "float", type: recv.type, value: Math.ceil(a) };
      case "trunc": return { k: "float", type: recv.type, value: Math.trunc(a) };
      // wasm nearest: ties to EVEN (Math.round is ties to +inf).
      case "nearest": {
        const r = Math.round(a);
        const nearest = Math.abs(a) % 1 === 0.5 && r % 2 !== 0 ? r - Math.sign(a) : r;
        return { k: "float", type: recv.type, value: fround(nearest) };
      }
      case "min": {
        const b = this.floatOf(args[1]!, call.span);
        if (Number.isNaN(a) || Number.isNaN(b)) return { k: "float", type: recv.type, value: NaN };
        if (a === 0 && b === 0) return { k: "float", type: recv.type, value: !Object.is(a, -0) && !Object.is(b, -0) ? 0 : -0 };
        return { k: "float", type: recv.type, value: fround(Math.min(a, b)) };
      }
      case "max": {
        const b = this.floatOf(args[1]!, call.span);
        if (Number.isNaN(a) || Number.isNaN(b)) return { k: "float", type: recv.type, value: NaN };
        if (a === 0 && b === 0) return { k: "float", type: recv.type, value: Object.is(a, -0) && Object.is(b, -0) ? -0 : 0 };
        return { k: "float", type: recv.type, value: fround(Math.max(a, b)) };
      }
      case "copysign": {
        const b = this.floatOf(args[1]!, call.span);
        const negative = Object.is(b, -0) || b < 0;
        const magnitude = Object.is(a, -0) || a < 0 ? -Math.abs(a) : Math.abs(a);
        return { k: "float", type: recv.type, value: fround(negative ? -Math.abs(magnitude) : Math.abs(magnitude)) };
      }
      default:
        throw new ComptimeAbort("reached a float op the evaluator does not carry", call.span);
    }
  }

  private floatClass(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    const recv = args[0]!;
    if (recv.k !== "float") throw new ComptimeAbort("called a float classification on a value that is not a float", call.span);
    const a = recv.value;
    const v =
      info.floatOp === "isNaN" ? Number.isNaN(a)
      : info.floatOp === "isInfinite" ? !Number.isNaN(a) && !Number.isFinite(a)
      : info.floatOp === "is_finite" ? Number.isFinite(a)
      : !Number.isNaN(a) && !Number.isFinite(a) && a !== 0; // is_normal
    return { k: "bool", type: BOOL, value: v };
  }

  private floatBits(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    const dv = BIT_VIEW;
    if (info.kind === "float_to_bits") {
      const recv = args[0]!;
      if (recv.k !== "float") throw new ComptimeAbort("reinterpreted a value that is not a float", call.span);
      if (recv.type.name === "f32") {
        dv.setFloat32(0, recv.value, true);
        return { k: "int", type: U32, value: dv.getUint32(0, true) };
      }
      dv.setFloat64(0, recv.value, true);
      return { k: "int", type: U64, value: dv.getBigUint64(0, true) };
    }
    const v = args[0]!;
    if (v.k !== "int") throw new ComptimeAbort("reinterpreted a value that is not an integer bit pattern", call.span);
    const resultType = this.primOf(call, "a bit reinterpret");
    if (resultType.name === "f32") {
      dv.setUint32(0, Number(BigInt.asUintN(32, BigInt(v.value))), true);
      return { k: "float", type: resultType, value: dv.getFloat32(0, true) };
    }
    dv.setBigUint64(0, BigInt.asUintN(64, BigInt(v.value)), true);
    return { k: "float", type: resultType, value: dv.getFloat64(0, true) };
  }

  private intBits(call: CallExpr, info: BuiltinCallInfo, args: CVal[]): CVal {
    const recv = args[0]!;
    if (recv.k !== "int") throw new ComptimeAbort("applied a bit intrinsic to a value that is not an integer", call.span);
    const raw = BigInt(recv.value);
    const width = INT_WIDTHS[recv.type.name] ?? 32;
    const resultType = this.primOfType(this.typeOf(call)) ?? recv.type;
    const countOf = () => {
      const arg = args.length > 1 ? args[1] : undefined;
      return arg !== undefined ? this.intOf(arg, call.span) & BigInt(width - 1) : 0n;
    };
    switch (info.intOp) {
      case "clz": {
        let bits = BigInt.asUintN(width, raw);
        let n = BigInt(width);
        while (bits !== 0n) { bits >>= 1n; n -= 1n; }
        return { k: "int", type: resultType, value: asNumber(constIntLeaf(resultType, n).value) };
      }
      case "ctz": {
        const bits = BigInt.asUintN(width, raw);
        let n = BigInt(width);
        if (bits !== 0n) { let b = bits; n = 0n; while ((b & 1n) === 0n) { b >>= 1n; n += 1n; } }
        return { k: "int", type: resultType, value: asNumber(constIntLeaf(resultType, n).value) };
      }
      case "popcount": {
        let bits = BigInt.asUintN(width, raw);
        let n = 0n;
        while (bits !== 0n) { n += bits & 1n; bits >>= 1n; }
        return { k: "int", type: resultType, value: asNumber(constIntLeaf(resultType, n).value) };
      }
      case "rotl": {
        const by = countOf();
        const bits = BigInt.asUintN(width, raw);
        const out = (bits << by) | (bits >> (BigInt(width) - by));
        return { k: "int", type: recv.type, value: asNumber(constIntLeaf(recv.type, BigInt.asUintN(width, out)).value) };
      }
      case "rotr": {
        const by = countOf();
        const bits = BigInt.asUintN(width, raw);
        const out = (bits >> by) | (bits << (BigInt(width) - by));
        return { k: "int", type: recv.type, value: asNumber(constIntLeaf(recv.type, BigInt.asUintN(width, out)).value) };
      }
      case "byteswap": {
        let bits = BigInt.asUintN(width, raw);
        let out = 0n;
        for (let i = 0; i < width / 8; i++) {
          out = (out << 8n) | (bits & 0xffn);
          bits >>= 8n;
        }
        return { k: "int", type: recv.type, value: asNumber(constIntLeaf(recv.type, out).value) };
      }
      default:
        throw new ComptimeAbort("reached a bit intrinsic the evaluator does not carry", call.span);
    }
  }

  // ---------------------------------------------------------- patterns --

  private patternInfo(pattern: Pattern, span: Span): PatternInfo {
    const info = this.c.patternInfo.get(pattern);
    if (info === undefined) {
      throw new ComptimeAbort("matched a pattern the checker recorded no resolution for — an internal gap", span);
    }
    return info;
  }

  private matchPattern(info: PatternInfo, value: CVal, bindings: Env, span: Span): boolean {
    switch (info.kind) {
      case "wildcard":
        return true;
      case "bind":
        bindings.vars.set(info.name, { value, mutable: false });
        return true;
      case "lit": {
        const lit = info.lit;
        const litType = info.type;
        if (lit.kind === "IntLitExpr") {
          const type = litType.kind === "prim" ? litType : I32;
          if (type.name === "f32" || type.name === "f64") {
            return this.valuesEqual(value, constFloatLeaf(type, Number(lit.value)));
          }
          return this.valuesEqual(value, constIntLeaf(type, lit.value));
        }
        if (lit.kind === "FloatLitExpr") return this.valuesEqual(value, constFloatLeaf(litType.kind === "prim" ? litType : F64, lit.value));
        if (lit.kind === "BoolLitExpr") return this.valuesEqual(value, { k: "bool", type: BOOL, value: lit.value });
        if (lit.kind === "CharLitExpr") return this.valuesEqual(value, { k: "char", type: CHAR, value: lit.value });
        return this.valuesEqual(value, { k: "string", type: STRING, value: (lit as StringLitExpr).value });
      }
      case "range": {
        if (value.k !== "int") return false;
        const v = BigInt(value.value);
        return v >= BigInt(info.lo) && (info.inclusive ? v <= BigInt(info.hi) : v < BigInt(info.hi));
      }
      case "typedBind":
        // The downcast binding (`c: Circle` over a dyn scrutinee) matches a
        // trait object's vtable slot — a heap shape the compile-time world
        // has no runtime for (an upcast allocates), so the evaluation
        // refuses here exactly like the slice pattern does.
        throw new ComptimeAbort(
          "matched a downcast binding, which the compile-time evaluator does not carry — a trait object is a heap shape the compile-time world has no runtime for",
          span,
        );
      case "variant": {
        if (value.k !== "enum") return false;
        if (value.variantIndex !== info.variantIndex) return false;
        if (value.type.def !== info.def && !typesEqual(value.type, { kind: "enum", def: info.def })) return false;
        for (let i = 0; i < info.fields.length; i++) {
          if (!this.matchPattern(info.fields[i]!, value.payloads[i] ?? { k: "unit" }, bindings, span)) return false;
        }
        return true;
      }
      case "struct": {
        if (value.k !== "struct") return false;
        for (let i = 0; i < info.fields.length; i++) {
          if (!this.matchPattern(info.fields[i]!, value.fields[i] ?? { k: "unit" }, bindings, span)) return false;
        }
        return true;
      }
      case "or":
        return info.alts.some((alt) => this.matchPattern(alt, value, bindings, span));
      case "at":
        bindings.vars.set(info.name, { value, mutable: false });
        return this.matchPattern(info.inner, value, bindings, span);
      case "slice":
        throw new ComptimeAbort(
          "matched a slice pattern, which the compile-time evaluator does not carry — a comptime callee matches fixed shapes, variants and literals",
          span,
        );
      case "guarded":
        return this.matchPattern(info.inner, value, bindings, span);
    }
  }

  // ------------------------------------------------------------ helpers --

  private binaryValue(op: BinaryExpr["op"], left: CVal, right: CVal, span: Span, wrapType: PrimType | undefined): CVal {
    if (op === "+" && left.k === "string" && right.k === "string") {
      // String concatenation: the runtime's rho_str_concat over the same two
      // contents — pure, so the compile-time form answers the joined string.
      return { k: "string", type: STRING, value: left.value + right.value };
    }
    if (op === "==" || op === "!=") {
      const eq = this.valuesEqual(left, right);
      return { k: "bool", type: BOOL, value: op === "==" ? eq : !eq };
    }
    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      if (left.k === "string" && right.k === "string") {
        throw new ComptimeAbort("compared two strings with an ordering operator — the compile-time evaluator carries the equality pair only", span);
      }
      if (left.k === "bytes" && right.k === "bytes") {
        // Bytes ordering: lexicographic by unsigned byte, the shorter
        // operand ordering first on a prefix tie — the checker's own
        // collection-compare law, read off the same two buffers.
        return { k: "bool", type: BOOL, value: compareBytes(left.bytes, right.bytes, op) };
      }
      if (left.k === "float" && right.k === "float") {
        return { k: "bool", type: BOOL, value: compareOrder(left.value, right.value, op) };
      }
      if (left.k === "char" && right.k === "char") {
        // Chars order by scalar value — the runtime's primitive law
        // (char-value-edges.test.ts pins the ladder), read off the same two
        // scalars. The intOf fallback below would refuse them as non-integers.
        return { k: "bool", type: BOOL, value: compareOrder(left.value, right.value, op) };
      }
      const a = this.intOf(left, span);
      const b = this.intOf(right, span);
      return { k: "bool", type: BOOL, value: compareOrder(a, b, op) };
    }
    if (left.k === "float" && right.k === "float") {
      const type = wrapType !== undefined && wrapType.name === "f32" ? wrapType : left.type;
      const fround = type.name === "f32" ? Math.fround : (v: number) => v;
      const a = left.value;
      const b = right.value;
      switch (op) {
        case "+": return { k: "float", type, value: fround(a + b) };
        case "-": return { k: "float", type, value: fround(a - b) };
        case "*": return { k: "float", type, value: fround(a * b) };
        case "/": return { k: "float", type, value: fround(a / b) };
        case "%": return { k: "float", type, value: fround(a % b) };
        default:
          throw new ComptimeAbort(`applied '${op}' to two floats — the operator is not an arithmetic form`, span);
      }
    }
    if (left.k === "int" && right.k === "int") {
      const av = BigInt(left.value);
      const bv = BigInt(right.value);
      let v: bigint;
      switch (op) {
        case "+": v = av + bv; break;
        case "-": v = av - bv; break;
        case "*": v = av * bv; break;
        case "/":
          if (bv === 0n) throw new ComptimeAbort("divided by zero — the computation has no runtime to trap in", span);
          if (bv === -1n) {
            // The one overflow corner division has: MIN / -1 reads the type's
            // maximum + 1, and the runtime faults on it before the raw
            // instruction answers (traps.test.ts pins the fault record). The
            // evaluator computes in unbounded integers, so it must refuse the
            // same corner by name instead of wrapping it silently. The narrow
            // widths promote to i32 at the runtime and stay clean, so only the
            // i32/i64 operator types fault here.
            const name = (wrapType ?? left.type).name;
            const min = name === "i32" ? -(2n ** 31n) : name === "i64" ? -(2n ** 63n) : undefined;
            if (av === min) {
              throw new ComptimeAbort(`divided the ${name} minimum by -1 — the overflow the runtime faults on, with no runtime to trap in`, span);
            }
          }
          v = av / bv;
          break;
        case "%":
          if (bv === 0n) throw new ComptimeAbort("took a remainder by zero — the computation has no runtime to trap in", span);
          v = av % bv;
          break;
        case "<<": v = av << (bv & 63n); break;
        case ">>": v = av >> (bv & 63n); break;
        case "&": v = av & bv; break;
        case "|": v = av | bv; break;
        case "^": v = av ^ bv; break;
        default:
          throw new ComptimeAbort(`applied '${op}' to two integers — the operator is not an arithmetic form`, span);
      }
      // The operator's own type decides the wrap width (the checker adapted
      // both operands to one width); the left leaf's family is the carrier
      // when the operator's recorded type is not a prim (an operator-trait
      // dispatch never reaches here — the operatorCalls path answers first).
      return constIntLeaf(wrapType ?? left.type, v);
    }
    throw new ComptimeAbort(`applied '${op}' to a pair the compile-time evaluator does not carry as operands`, span);
  }

  private valuesEqual(a: CVal, b: CVal): boolean {
    if (a.k === "unit" || b.k === "unit") return a.k === b.k;
    if (a.k !== b.k) return false;
    switch (a.k) {
      case "int":
        return BigInt((b as ConstValue & { k: "int" }).value) === BigInt(a.value);
      case "float":
        return (b as ConstValue & { k: "float" }).value === a.value;
      case "bool":
        return (b as ConstValue & { k: "bool" }).value === a.value;
      case "char":
        return (b as ConstValue & { k: "char" }).value === a.value;
      case "string":
        return (b as ConstValue & { k: "string" }).value === a.value;
      case "bytes": {
        const other = b as ConstValue & { k: "bytes" };
        if (other.bytes.length !== a.bytes.length) return false;
        return a.bytes.every((byte, i) => byte === other.bytes[i]);
      }
      case "array": {
        const other = b as ConstValue & { k: "array" };
        if (other.elems.length !== a.elems.length) return false;
        return a.elems.every((elem, i) => this.valuesEqual(elem, other.elems[i] ?? { k: "unit" }));
      }
      case "struct": {
        const other = b as ConstValue & { k: "struct" };
        if (other.fields.length !== a.fields.length) return false;
        return a.fields.every((field, i) => this.valuesEqual(field ?? { k: "unit" }, other.fields[i] ?? { k: "unit" }));
      }
      case "enum": {
        const other = b as ConstValue & { k: "enum" };
        if (other.variantIndex !== a.variantIndex) return false;
        return a.payloads.every((payload, i) => this.valuesEqual(payload, other.payloads[i]!));
      }
    }
  }

  private lookup(env: Env, name: string, span: Span): Slot {
    for (let e: Env | undefined = env; e !== undefined; e = e.parent) {
      const slot = e.vars.get(name);
      if (slot !== undefined) return slot;
    }
    throw new ComptimeAbort(`wrote the name '${name}', which the evaluated body does not bind here — an internal resolution gap`, span);
  }

  private lookupQuiet(env: Env, name: string): Slot | undefined {
    for (let e: Env | undefined = env; e !== undefined; e = e.parent) {
      const slot = e.vars.get(name);
      if (slot !== undefined) return slot;
    }
    return undefined;
  }

  /**
   * The evaluator's ownership seam: the values the runtime copies member-wise
   * (value structs, inline enums, fixed arrays) copy here; the reference
   * types (heap structs, boxed enums, Array) pass through shared, exactly
   * what the runtime's dup/drop law makes them.
   */
  private owned(v: CVal): CVal {
    if (v.k === "struct") {
      const def = v.type.def;
      if (def.value === true || def.fixArray !== undefined || def.isTuple === true) return cloneValue(v);
      return v;
    }
    // A FIXED array copies member-wise at every binding (the runtime's
    // value law); its value carries the checker's struct type as the mark.
    // A heap array keeps sharing — its type is the plain array type.
    if (v.k === "array" && (v.type as RhoType).kind === "struct") return cloneValue(v);
    if (v.k === "enum" && v.type.def.inline === true) return cloneValue(v);
    return v;
  }

  private boolOf(v: CVal, span: Span): boolean {
    if (v.k === "bool") return v.value;
    throw new ComptimeAbort("read a condition that is not a bool — an internal type gap", span);
  }

  private floatOf(v: CVal, span: Span): number {
    if (v.k === "float") return v.value;
    throw new ComptimeAbort("read a float operand that is not a float — an internal type gap", span);
  }

  private intOf(v: CVal, span: Span): bigint {
    if (v.k === "int") return BigInt(v.value);
    throw new ComptimeAbort("read an integer operand that is not an integer — an internal type gap", span);
  }

  /** Normalize an integer to the loop variable's own type. */
  private normTo(type: RhoType, v: bigint): CVal {
    if (type.kind === "prim") return constIntLeaf(type, v);
    return { k: "int", type: I32, value: Number(v) };
  }

  private tupleElemsOf(v: CVal, span: Span): CVal[] {
    if (v.k === "struct") return v.fields.map((f) => this.owned(f ?? { k: "unit" }));
    throw new ComptimeAbort("destructured a value that is not a tuple", span);
  }

  private bindDestructure(elems: NonNullable<LetStmt["destructure"]>["elems"], values: CVal[], env: Env): void {
    for (let i = 0; i < elems.length; i++) {
      const elem = elems[i]!;
      const value = values[i] ?? { k: "unit" };
      if (elem.kind === "name") {
        if (!elem.wildcard) env.vars.set(elem.name, { value: this.owned(value), mutable: false });
      } else {
        this.bindDestructure(elem.pattern.elems, this.tupleElemsOf(value, elem.pattern.span), env);
      }
    }
  }

  private structTypeOf(expr: Expr): StructType {
    const type = this.typeOf(expr);
    if (type !== undefined && type.kind === "struct") return type;
    throw new ComptimeAbort("built a struct or tuple whose type the evaluator cannot read", expr.span);
  }

  private fieldPlace(value: CVal, field: string, span: Span): { read(): CVal; write(v: CVal): void } {
    if (value.k === "struct") {
      const idx = structFieldIndex(value.type.def, field);
      if (idx === -1) {
        // The numeric tuple spelling (`t.0`).
        const num = Number(field);
        if (Number.isInteger(num) && num >= 0 && num < value.fields.length) {
          return {
            read: () => value.fields[num]!,
            write: (v) => {
              value.fields[num] = asConst(v);
            },
          };
        }
        throw new ComptimeAbort(`read the field '${field}', which the value does not carry — an internal type gap`, span);
      }
      return {
        read: () => value.fields[idx]!,
        write: (v) => {
          value.fields[idx] = asConst(v);
        },
      };
    }
    if (value.k === "enum") {
      throw new ComptimeAbort(
        "read through an enum payload field path — the compile-time evaluator reads payloads through match",
        span,
      );
    }
    throw new ComptimeAbort(`read the field '${field}' of a value that has no fields — an internal type gap`, span);
  }

  private structFieldsOf(v: CVal, span: Span): CVal[] {
    if (v.k === "struct") return v.fields.map((f) => f ?? { k: "unit" });
    throw new ComptimeAbort("updated a struct from a base that is not a struct", span);
  }

  private arrayValueOf(v: CVal, span: Span): Extract<ConstValue, { k: "array" }> {
    if (v.k === "array") return v;
    throw new ComptimeAbort("indexed a value that is not an array — the compile-time evaluator carries the array families only", span);
  }

  /** The string content of a string-typed operand (an internal type gap otherwise). */
  private stringOf(v: CVal, span: Span): string {
    if (v.k === "string") return v.value;
    throw new ComptimeAbort("read a string operand that is not a string — an internal type gap", span);
  }

  /** The Bytes value of a Bytes-typed operand (an internal type gap otherwise). */
  private bytesValueOf(v: CVal, call: CallExpr): Extract<ConstValue, { k: "bytes" }> {
    if (v.k === "bytes") return v;
    throw new ComptimeAbort("called a Bytes method on a value that is not Bytes — an internal type gap", call.span);
  }

  /** The raw content bytes of a Bytes-typed operand. */
  private bytesContentOf(v: CVal, span: Span): number[] {
    if (v.k === "bytes") return v.bytes;
    throw new ComptimeAbort("read Bytes content that is not Bytes — an internal type gap", span);
  }

  /** The checked byte-offset law byteAt/get/index share: unsigned bounds. */
  private byteIndexInRange(len: number, idx: number | bigint, span: Span): number {
    if (idx < 0n || idx >= BigInt(len)) {
      throw new ComptimeAbort(
        `indexed out of bounds (index ${idx}, length ${len}) — the computation has no runtime to trap in`,
        span,
      );
    }
    return Number(idx);
  }

  private selfArrayOf(call: CallExpr, args: CVal[]): Extract<ConstValue, { k: "array" }> {
    return this.arrayValueOf(args[0]!, call.span);
  }

  private arrGet(arr: Extract<ConstValue, { k: "array" }>, idx: bigint, span: Span): ConstValue {
    const i = this.indexInRange(arr, idx, span);
    return arr.elems[i]!;
  }

  private indexInRange(arr: Extract<ConstValue, { k: "array" }>, idx: bigint, span: Span): number {
    if (idx < 0n || idx >= BigInt(arr.elems.length)) {
      throw new ComptimeAbort(
        `indexed out of bounds (index ${idx}, length ${arr.elems.length}) — the computation has no runtime to trap in`,
        span,
      );
    }
    return Number(idx);
  }

  private sequenceElemsOf(v: CVal, span: Span): CVal[] {
    if (v.k === "array") return v.elems;
    // `for c in s` decodes the string's Unicode scalar values (the char
    // law); `for b in bytes` binds each byte. Both are the runtime's own
    // element answers, materialized once here.
    if (v.k === "string") {
      const out: CVal[] = [];
      for (const cp of scalarsOf(v.value)) out.push({ k: "char", type: CHAR, value: cp });
      return out;
    }
    if (v.k === "bytes") {
      const out: CVal[] = [];
      for (const b of v.bytes) out.push({ k: "int", type: BYTE, value: b });
      return out;
    }
    throw new ComptimeAbort(
      "iterated a value that is not an array, string or Bytes — the compile-time evaluator carries the array, string, Bytes and integer-range iterations",
      span,
    );
  }

  private arrayElemOf(call: CallExpr): RhoType {
    const type = this.typeOf(call);
    if (type !== undefined && type.kind === "array") return type.elem;
    throw new ComptimeAbort("built an array whose element type the evaluator cannot read", call.span);
  }

  private zeroOf(call: CallExpr, elem: RhoType): CVal {
    if (elem.kind === "prim") {
      switch (elem.name) {
        case "f32":
        case "f64":
          return { k: "float", type: elem, value: 0 };
        case "bool":
          return { k: "bool", type: BOOL, value: false };
        case "char":
          return { k: "char", type: CHAR, value: 0 };
        default:
          return constIntLeaf(elem, 0);
      }
    }
    throw new ComptimeAbort(
      "filled Array.new(n) over a composite or string element type — the compile-time form fills no pointer or composite slots; build with push of whole values",
      call.span,
    );
  }

  /** The write-back of a mut method's value receiver, through a plain binding. */
  private writeBackPlace(recvExpr: Expr, value: CVal, env: Env): boolean {
    if (recvExpr.kind !== "IdentExpr") return false;
    const slot = this.lookupQuiet(env, (recvExpr as IdentExpr).name);
    if (slot === undefined) return false;
    slot.value = value;
    return true;
  }

  private plainCalleeName(callee: Expr): string | undefined {
    if (callee.kind === "IdentExpr") return (callee as IdentExpr).name;
    if (callee.kind === "PathExpr") return (callee as PathExpr).segments.join(".");
    if (callee.kind === "FieldExpr") {
      const head = this.plainCalleeName((callee as FieldExpr).object);
      return head !== undefined ? `${head}.${(callee as FieldExpr).field}` : undefined;
    }
    return undefined;
  }

  private primOf(expr: Expr, what: string): PrimType {
    const type = this.typeOf(expr);
    if (type !== undefined && type.kind === "prim") return type;
    throw new ComptimeAbort(`evaluated ${what} whose type the evaluator cannot read — an internal type gap`, expr.span);
  }

  private primOfType(type: RhoType | undefined): PrimType | undefined {
    return type !== undefined && type.kind === "prim" ? type : undefined;
  }

  /**
   * Adapt the call's result to the constant's declared type. Scalars adapt
   * (the widening the unify recorded is value-preserving — the leaf law
   * re-reads the declared width); aggregates keep the shape the callee
   * built (the unify refused a mismatched family at the site).
   */
  private adaptResult(raw: CVal, call: CallExpr, declared: RhoType): ConstValue {
    if (raw.k === "unit") {
      throw new ComptimeAbort("answered unit — a comptime constant carries a value, and the unit type has none", call.span);
    }
    const value: ConstValue = raw;
    if (declared.kind === "bytes" && raw.k !== "bytes") {
      throw new ComptimeAbort(
        `answered a value whose family does not fit the declared type 'Bytes' — the call's own check unified the shapes, so this is an internal gap`,
        call.span,
      );
    }
    if (declared.kind === "prim") {
      if (raw.k === "int" || raw.k === "char") {
        if (raw.k === "int" && (declared.name === "f32" || declared.name === "f64")) {
          return constFloatLeaf(declared, Number(raw.value));
        }
        return constIntLeaf(declared, raw.value);
      }
      if (raw.k === "float") return constFloatLeaf(declared, raw.value);
      if (raw.k === "bool" && declared.name === "bool") return value;
      if (raw.k === "string" && declared.name === "string") return value;
      throw new ComptimeAbort(
        `answered a value whose family does not fit the declared type '${typeName(declared)}' — the call's own check unified the shapes, so this is an internal gap`,
        call.span,
      );
    }
    return value;
  }
}

// ------------------------------------------------------------- helpers --


/** One enum value over the internal domain (unit never rides a payload slot). */
function enumValue(type: EnumType, variantIndex: number, payloads: CVal[]): ConstValue {
  return { k: "enum", type, variantIndex, payloads: payloads as ConstValue[] };
}

/** One struct or tuple value over the internal domain. */
function structValue(type: StructType, fields: CVal[]): ConstValue {
  return { k: "struct", type, fields: fields as ConstValue[] };
}

/** One array value over the internal domain. */
function arrayValue(type: ArrayType, elems: CVal[]): ConstValue {
  return { k: "array", type, elems: elems as ConstValue[] };
}

/**
 * The one-sided narrowing for slots that cannot hold the internal unit (an
 * array element, an int leaf's value): the checker refuses unit there, so
 * the evaluation can never produce one.
 */
function asConst(v: CVal): ConstValue {
  return v as ConstValue;
}

/** The numeric reading of a scalar leaf's value (never the string shape). */
function asNumber(v: number | bigint | string | boolean): number | bigint {
  return v as number | bigint;
}

/** The deep copy the value shapes take where the runtime copies member-wise. */
function cloneValue(v: ConstValue): ConstValue {
  if (v.k === "struct") {
    return { k: "struct", type: v.type, fields: v.fields.map((f) => (f === undefined ? undefined : cloneValue(f))) };
  }
  if (v.k === "enum") {
    return { k: "enum", type: v.type, variantIndex: v.variantIndex, payloads: v.payloads.map(cloneValue) };
  }
  if (v.k === "array") {
    // A fixed array's elements are value types by the element law, so the
    // member-wise copy recurses through the whole nest.
    return { k: "array", type: v.type, elems: v.elems.map(cloneValue) };
  }
  return v;
}

/** Whether a type's values copy when bound (the runtime's value semantics). */
function copiesAsValue(type: RhoType): boolean {
  if (type.kind === "struct") {
    return type.def.value === true || type.def.fixArray !== undefined || type.def.isTuple === true;
  }
  if (type.kind === "enum") return type.def.inline === true;
  return false;
}

function negate(v: number | bigint): number | bigint {
  return typeof v === "bigint" ? -v : -v;
}

function compareOrder(a: number | bigint, b: number | bigint, op: string): boolean {
  switch (op) {
    case "<": return a < b;
    case "<=": return a <= b;
    case ">": return a > b;
    default: return a >= b;
  }
}

/** Bytes ordering: lexicographic by unsigned byte, shorter first on a prefix tie. */
function compareBytes(a: number[], b: number[], op: string): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return compareOrder(a[i]!, b[i]!, op);
  }
  return compareOrder(a.length, b.length, op);
}

/**
 * The string value's Unicode scalar values, in order: one code point per
 * entry, a surrogate pair riding as the scalar it encodes (the char law —
 * what the runtime's UTF-8 decode answers, and what a literal spelled).
 */
function scalarsOf(s: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < s.length) {
    const cp = s.codePointAt(i)!;
    out.push(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return out;
}

const UTF8_ENCODER = new TextEncoder();

/**
 * The UTF-8 encoding of a string value's scalar sequence — the same bytes
 * the lowering writes into the static string pool for the same content.
 */
function utf8Encode(s: string): number[] {
  return Array.from(UTF8_ENCODER.encode(s));
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The strict RFC 3629 decode the runtime's `string.fromBytes` carries:
 * well-formed input answers the text (a leading U+FEFF rides as content —
 * the ignoreBOM law), anything ill-formed (an overlong form, a surrogate
 * half, a scalar above U+10FFFF, a truncated sequence) answers undefined,
 * which the caller reports as None exactly as the runtime's Option does.
 */
function utf8DecodeStrict(bytes: number[]): string | undefined {
  try {
    return UTF8_DECODER.decode(new Uint8Array(bytes));
  } catch {
    return undefined;
  }
}

const INT_WIDTHS: Partial<Record<string, number>> = {
  i8: 8, byte: 8, i16: 16, u16: 16, i32: 32, u32: 32, char: 32, i64: 64, u64: 64,
};

const BOOL: PrimType = { kind: "prim", name: "bool", wasm: "i32", heap: false };
const CHAR: PrimType = { kind: "prim", name: "char", wasm: "i32", heap: false };
const STRING: PrimType = { kind: "prim", name: "string", wasm: "i32", heap: true };
const BYTE: PrimType = { kind: "prim", name: "byte", wasm: "i32", heap: false };
const BYTES: BytesType = { kind: "bytes" };
const I32: PrimType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
const F64: PrimType = { kind: "prim", name: "f64", wasm: "f64", heap: false };
const U32: PrimType = { kind: "prim", name: "u32", wasm: "i32", heap: false };
const U64: PrimType = { kind: "prim", name: "u64", wasm: "i64", heap: false };

const BIT_VIEW = new DataView(new ArrayBuffer(8));

/**
 * The construct words the unsupported-shape refusal names, keyed by AST
 * kind: the message reads as prose, not as a class name.
 */
const CONSTRUCT_NAMES: Partial<Record<Expr["kind"], string>> = {
  InterpStringExpr: "a string template",
  SliceExpr: "a slice view",
  TryExpr: "the '?' operator",
  MapLitExpr: "a map literal",
  SetLitExpr: "a set literal",
  LoopExpr: "a loop expression",
  ClosureExpr: "a closure",
  SpreadExpr: "a spread argument",
  ErrorExpr: "an expression the checker already refused",
};

/**
 * The builtin words the purity refusal names, keyed by info kind: the
 * message names the builtin as the source wrote it, not as a tag.
 */
const BUILTIN_NAMES: Partial<Record<BuiltinCallInfo["kind"], string>> = {
  print: "print",
  read_line: "readLine",
  set_panic_hook: "setPanicHook",
  raw_trap: "raw.trap",
  raw_mem_grow: "raw.memGrow",
  rho_alloc: "rho.alloc",
  atomic_region_base: "an atomic primitive",
  mem_stats_live_objects: "a memory-stats primitive",
  map_new: "Map.new",
  set_new: "Set.new",
  str_slice_bytes: "s.sliceBytes(a, b)",
  str_char_index_at: "s.charIndexAt(b)",
  simd: "a SIMD intrinsic",
  extern_bound: "an extern-bound primitive",
};
