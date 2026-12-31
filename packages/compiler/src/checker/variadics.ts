// The type checker, variadic functions — the trailing rest parameter's
// registration helpers, the call-site law (fixed prefix + gathered tail, the
// spread form, inference of the element parameter), and the zero-alloc
// refinement (a callee that never stores `rest` rides a borrowing view).
// Checker members live on their own mixin like every other phase fragment.

import { BlockExpr, CallExpr, Expr, FnDecl, Param, Stmt, TypeExpr } from "../ast.js";
import { Span } from "../span.js";
import { RhoType, VariadicSig, typeName } from "../types.js";
import type { CheckerCtor } from "./core.js";
import type { VariadicCallInfo } from "./records.js";

/** A written type expression's element-name spell, for diagnostics. */
function typeExprSpell(te: TypeExpr): string {
  return te.kind === "NamedType" ? te.name : "T";
}

/** Whether the written type expression mentions the named parameter. */
function typeExprMentions(te: TypeExpr, name: string): boolean {
  if (te.kind === "NamedType") {
    if (te.name === name && te.typeArgs.length === 0) return true;
    return te.typeArgs.some((a) => typeExprMentions(a, name));
  }
  if (te.kind === "FnTypeExpr") {
    return te.params.some((p) => typeExprMentions(p, name)) || typeExprMentions(te.ret, name);
  }
  if (te.kind === "TupleTypeExpr") return te.elems.some((el) => typeExprMentions(el, name));
  if (te.kind === "ArrayTypeExpr") return typeExprMentions(te.elem, name);
  return false;
}

/**
 * A written type expression's mention of the rest parameter's bare name —
 * the closure-carrier probe reads a closure parameter's type for a type
 * position naming `rest` (a type can never name a value binding, so this is
 * conservatively a banned mention).
 */
function typeExprNamesRest(te: TypeExpr, name: string): boolean {
  return typeExprMentions(te, name);
}

/** Every direct sub-expression of `e`, in source order. */
function childExprs(e: Expr): Expr[] {
  switch (e.kind) {
    case "UnaryExpr":
      return [e.operand];
    case "BinaryExpr":
      return [e.left, e.right];
    case "CallExpr":
      return [e.callee, ...e.args];
    case "FieldExpr":
      return [e.object];
    case "IndexExpr":
      return [e.object, ...e.indices];
    case "SliceExpr":
      return [e.object, ...[e.start, e.end].filter((x) => x !== undefined)];
    case "RangeExpr":
      return [...[e.start, e.end].filter((x) => x !== undefined)];
    case "TryExpr":
    case "AwaitExpr":
    case "CastExpr":
      return [e.expr];
    case "StructLitExpr":
      return [...e.fields.map((f) => f.value), ...(e.base !== undefined ? [e.base] : [])];
    case "TupleExpr":
      return [...e.elems];
    case "ArrayLitExpr":
      return [...e.elems];
    case "MapLitExpr":
      return e.entries.flatMap((entry) => [entry.key, entry.value]);
    case "SetLitExpr":
      return [...e.elems];
    case "IfExpr":
      return [e.cond, e.thenBranch, ...(e.elseBranch !== undefined ? [e.elseBranch] : [])];
    case "MatchExpr":
      return [e.scrutinee, ...e.arms.flatMap((arm) => [...(arm.guard !== undefined ? [arm.guard] : []), arm.body])];
    case "LoopExpr":
      return [e.body];
    case "InterpStringExpr":
      return e.parts.flatMap((part) => (part.kind === "expr" ? [part.expr] : []));
    case "SpreadExpr":
      return [e.expr];
    default:
      return [];
  }
}

export function WithVariadics<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /** A declaration's variadic (rest) parameter: the last one, marked `...`. */
  variadicParamOf(params: readonly Param[]): Param | undefined {
    const last = params[params.length - 1];
    return last !== undefined && last.variadic === true ? last : undefined;
  }

  /**
   * A variadic element written as a bare name that names no visible type and
   * no declared type parameter introduces that name as the function's own
   * (implicit) type parameter: `fn sum(rest: T...) -> T` is the decided
   * spelling, and the parameter is what the call sites infer their arguments
   * through. Everything else the element could be — a declared type
   * parameter, a visible type — stays what it is. Runs at fn-signature
   * collection, BEFORE the generic branch reads `decl.typeParams`, so the
   * introduced parameter makes the function register through the ordinary
   * generic machinery (per-call-site instances, bounds, the export refusal).
   * A qualified name, a type argument list, or a name a trait answers never
   * introduces: the ordinary element resolution reports those.
   */
  introduceVariadicTypeParam(decl: FnDecl): void {
    const param = this.variadicParamOf(decl.params);
    if (param === undefined) return;
    const te = param.type;
    if (te.kind !== "NamedType" || te.typeArgs.length !== 0) return;
    if (te.name.includes(".")) return;
    if ((decl.typeParams ?? []).includes(te.name)) return;
    if (this.ctx.lookup(te.name) !== undefined) return;
    if (this.traits.has(te.name)) return;
    if (decl.typeParams === undefined) decl.typeParams = [];
    decl.typeParams.push(te.name);
  }

  /**
   * The variadic marker a resolved parameter list carries: the rest row's
   * wrapped `Array[elem]` type contributes the element. Undefined when the
   * declaration carries no variadic parameter (or its element failed to
   * resolve — the element's own error already reported).
   */
  variadicMarkerOf(declParams: readonly Param[], sigParams: { type: RhoType }[]): VariadicSig | undefined {
    const param = this.variadicParamOf(declParams);
    if (param === undefined) return undefined;
    if (sigParams.length !== declParams.length) return undefined;
    const restType = sigParams[sigParams.length - 1]!.type;
    if (restType.kind !== "array") return undefined;
    return { paramIndex: sigParams.length - 1, elem: restType.elem };
  }

  /**
   * The variadic refusals that ride declaration collection: the carriers a
   * rest parameter never sits on. Each names the carrier and the one shape
   * that exists — a free function's trailing parameter.
   */
  refuseVariadicCarrier(params: readonly Param[], what: string, span: Span, code?: string): void {
    const param = this.variadicParamOf(params);
    if (param === undefined) return;
    this.error(
      `'${param.name}: ${typeExprSpell(param.type)}${"..."}` +
        ` — a variadic parameter is a free function's trailing parameter only; ${what} cannot carry one`,
      span,
      code ?? "E0225",
    );
  }

  /**
   * The zero-alloc refinement: a variadic callee whose body never stores the
   * rest parameter (it only reads its length, reads and writes its elements,
   * and walks it) receives a `Slice[elem]` VIEW over the caller's storage
   * instead of an owned array — the call site that spreads one array passes
   * the view's three words with nothing built at all. Runs after every body
   * (and every queued instance) has checked, so the per-callee fact is
   * complete; the lowering reads the marker. An export never refines: the
   * host packs a real array the callee owns and releases. A slice-typed
   * return refuses at registration, so no result view ever roots at the rest
   * parameter and the refinement cannot dangle one.
   */
  refineVariadicRests(): void {
    for (const sig of this.functions.values()) {
      const v = sig.variadic;
      if (v === undefined || v.refined !== undefined) continue;
      if (sig.isExport === true || sig.extern !== undefined) continue;
      const decl = this.fnDecls.get(sig.name);
      if (decl === undefined) continue;
      if (!this.restNeverStored(decl)) continue;
      v.refined = true;
      sig.params[v.paramIndex] = {
        ...sig.params[v.paramIndex]!,
        type: this.ctx.sliceType(v.elem),
      };
    }
  }

  /**
   * Whether `decl`'s body uses the rest parameter only through the read forms
   * the refined lowering serves: `rest.len()`, an element read or write
   * (`rest[i]`, including the compound-assign forms), and `for x in rest`.
   * Any other mention — passing `rest` on, returning it, storing it in a
   * field or a collection, slicing it, capturing it in a closure, even
   * destructuring the loop variable or binding its index — leaves the
   * ordinary owned-array form in place. This predicate and the lowerer's
   * refined read paths serve the same forms by construction; a form one of
   * them grows must grow in both.
   */
  restNeverStored(decl: FnDecl): boolean {
    const rest = this.variadicParamOf(decl.params);
    if (rest === undefined) return false;
    const isRest = (e: Expr): boolean => e.kind === "IdentExpr" && e.name === rest.name;

    const walkBlock = (block: BlockExpr, inClosure: boolean): boolean => {
      for (const stmt of block.stmts) {
        if (walkStmt(stmt, inClosure)) return true;
      }
      return block.tail !== undefined ? walkExpr(block.tail, inClosure) : false;
    };

    const walkStmt = (stmt: Stmt, inClosure: boolean): boolean => {
      switch (stmt.kind) {
        case "LetStmt":
          // The early-exit block is part of the statement: a rest mention
          // there is a use of the array like any other.
          return (
            walkExpr(stmt.init, inClosure) ||
            (stmt.elseBlock !== undefined && walkBlock(stmt.elseBlock, inClosure))
          );
        case "AssignStmt": {
          // The write-through forms: `rest[i] = v` and the compound assigns.
          if (!inClosure && stmt.target.kind === "IndexTarget" && isRest(stmt.target.object)) {
            return (
              stmt.target.indices.some((idx) => walkExpr(idx, inClosure)) ||
              walkExpr(stmt.value, inClosure)
            );
          }
          // Every other target still evaluates its receiver (and index
          // expressions): a rest mention anywhere in them escapes.
          const targetBanned =
            stmt.target.kind === "FieldTarget"
              ? walkExpr(stmt.target.object, inClosure)
              : stmt.target.kind === "IndexTarget"
                ? walkExpr(stmt.target.object, inClosure) ||
                  stmt.target.indices.some((idx) => walkExpr(idx, inClosure))
                : false;
          return targetBanned || walkExpr(stmt.value, inClosure);
        }
        case "WhileStmt":
          return walkExpr(stmt.cond, inClosure) || walkBlock(stmt.body, inClosure);
        case "ForStmt": {
          // The walk form: `for x in rest` binds the elements; a destructured
          // or index-bound loop keeps the ordinary form (the refined loop
          // serves the single binding only).
          if (
            !inClosure &&
            stmt.iterable.kind === "expr" &&
            isRest(stmt.iterable.expr) &&
            stmt.destructure === undefined &&
            stmt.indexName === undefined
          ) {
            return walkBlock(stmt.body, inClosure);
          }
          const iterBanned =
            stmt.iterable.kind === "expr"
              ? walkExpr(stmt.iterable.expr, inClosure)
              : (stmt.iterable.start !== undefined && walkExpr(stmt.iterable.start, inClosure)) ||
                (stmt.iterable.end !== undefined && walkExpr(stmt.iterable.end, inClosure));
          return iterBanned || walkBlock(stmt.body, inClosure);
        }
        case "ReturnStmt":
          return stmt.value !== undefined ? walkExpr(stmt.value, inClosure) : false;
        case "BreakStmt":
          return stmt.value !== undefined ? walkExpr(stmt.value, inClosure) : false;
        case "ContinueStmt":
          return false;
        case "DeferStmt":
          // The exit-walked body is not among the refined read paths' proven
          // shapes: any defer in a candidate keeps the owned array form (the
          // refinement walks this function's body only).
          return true;
        case "ExprStmt":
          return walkExpr(stmt.expr, inClosure);
      }
    };

    const walkExpr = (e: Expr, inClosure: boolean): boolean => {
      if (e.kind === "IdentExpr") {
        // A bare mention of the rest name outside the shapes below is a use
        // of the array itself — the ordinary (owning) form stays.
        return isRest(e);
      }
      switch (e.kind) {
        case "CallExpr":
          // `rest.len()` — the one method the view serves as-is.
          if (
            !inClosure &&
            e.callee.kind === "FieldExpr" &&
            isRest(e.callee.object) &&
            e.callee.field === "len" &&
            e.args.length === 0
          ) {
            return false;
          }
          return walkExpr(e.callee, inClosure) || e.args.some((a) => walkExpr(a, inClosure));
        case "IndexExpr":
          // `rest[i]` — a read, or the base of a write; the element moves as
          // a copy, the view stays.
          if (!inClosure && isRest(e.object)) {
            return e.indices.some((idx) => walkExpr(idx, inClosure));
          }
          return walkExpr(e.object, inClosure) || e.indices.some((idx) => walkExpr(idx, inClosure));
        case "SliceExpr":
          // `rest[a..b]` builds a second reference to the region the refined
          // form does not hand out.
          if (isRest(e.object)) return true;
          return (
            walkExpr(e.object, inClosure) ||
            (e.start !== undefined && walkExpr(e.start, inClosure)) ||
            (e.end !== undefined && walkExpr(e.end, inClosure))
          );
        case "RangeExpr":
          return (
            (e.start !== undefined && walkExpr(e.start, inClosure)) ||
            (e.end !== undefined && walkExpr(e.end, inClosure))
          );
        case "ClosureExpr":
          // Any rest mention inside a closure captures the binding — the
          // reference would leave the frame. A closure parameter's TYPE may
          // not name `rest` either (a type position can never name a value
          // binding; the conservative refusal keeps the walk exact).
          for (const p of e.params) {
            if (typeExprNamesRest(p.type, rest.name)) return true;
          }
          return walkBlock(e.body, true);
        case "BlockExpr":
          return walkBlock(e, inClosure);
        case "IfExpr":
          // Every branch body is walked: `if let`'s pattern bindings stay
          // conservative (a mention of the same name still counts as escaped),
          // since the owning form is the sound direction.
          return (
            walkExpr(e.cond, inClosure) ||
            walkBlock(e.thenBranch, inClosure) ||
            (e.elseBranch !== undefined && walkExpr(e.elseBranch, inClosure))
          );
        case "LoopExpr":
          return walkBlock(e.body, inClosure);
        case "SpreadExpr":
          return walkExpr(e.expr, inClosure);
        default:
          return childExprs(e).some((child) => walkExpr(child, inClosure));
      }
    };

    return !walkBlock(decl.body, false);
  }

  /**
   * The variadic call's shared check: `f(fixed..., tail...)` against a
   * variadic declaration. The fixed arguments check against their parameter
   * types exactly as a plain call's; the tail arguments gather into the rest
   * parameter's `Array[elem]`, each checked through the element (a literal
   * adapts to it; the element's type parameter binds from the first argument
   * and must agree across the rest). A trailing spread `f(prefix, xs...)`
   * reads the source's elements instead of consuming the source: an
   * `Array[T]` or `Slice[T]` whose element joins the rest's. Zero tail
   * arguments give an empty rest — legal for a concrete element, the
   * cannot-infer valve for an inferred one. `sig` is the resolved signature
   * of a concrete (non-generic) variadic function; the generic template
   * resolves under the call's bindings and instantiates here.
   */
  checkVariadicCall(
    expr: { args: Expr[]; typeArgs?: TypeExpr[] | undefined; span: Span },
    calleeName: string,
    decl: FnDecl,
    sig: { name: string; params: { type: RhoType }[]; returnType: RhoType } | undefined,
  ): RhoType {
    const required = decl.params.length - 1;
    if (expr.args.length < required) {
      this.error(
        `function '${calleeName}' expects at least ${required} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0225",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    const generic = decl.typeParams !== undefined;
    const restDecl = decl.params[decl.params.length - 1]!;
    const elemTe: TypeExpr = restDecl.type;
    const concreteElem =
      !generic && sig !== undefined && sig.params[required] !== undefined && sig.params[required]!.type.kind === "array"
        ? (sig.params[required]!.type as { elem: RhoType }).elem
        : undefined;

    // The element's parameter bindings: explicit type arguments pin up front
    // (`sum[i32](1, 2, 3)`), inference fills the rest from the arguments.
    const bindings = new Map<string, RhoType | undefined>(
      (decl.typeParams ?? []).map((p) => [p, undefined]),
    );
    let pinned: Set<string> | undefined;
    if (expr.typeArgs !== undefined && decl.typeParams !== undefined) {
      if (expr.typeArgs.length > decl.typeParams.length) {
        this.error(
          `function '${calleeName}' expects ${decl.typeParams.length} type argument(s), found ${expr.typeArgs.length}`,
          expr.span,
          "E0227",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      const resolved: RhoType[] = [];
      for (const te of expr.typeArgs) {
        const t = this.resolveTypeExpr(te);
        if (t.kind === "error") {
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        resolved.push(t);
      }
      pinned = new Set<string>();
      decl.typeParams.forEach((p, i) => {
        if (i < resolved.length) {
          bindings.set(p, resolved[i]!);
          pinned!.add(p);
        }
      });
    }

    /** The type a written parameter type resolves to under this call's bindings. */
    const underBindings = (te: TypeExpr): RhoType => {
      if (!generic) return this.resolveTypeExpr(te);
      const prev = this.typeBindings;
      this.typeBindings = bindings as Map<string, RhoType>;
      try {
        return this.resolveTypeExpr(te);
      } finally {
        this.typeBindings = prev;
      }
    };
    /** Whether `te` still mentions an unpinned parameter (inference's job). */
    const mentionsUnpinned = (te: TypeExpr): boolean => {
      if (!generic) return false;
      return (decl.typeParams ?? []).some(
        (p) => (pinned === undefined || !pinned.has(p)) && typeExprMentions(te, p),
      );
    };

    // The fixed prefix, exactly as a plain call's arguments check.
    const binders = new Map<string, { expr: Expr; type: RhoType }>();
    for (let i = 0; i < required; i++) {
      const arg = expr.args[i]!;
      const te = decl.params[i]!.type;
      if (mentionsUnpinned(te)) {
        const argType = this.checkExpr(arg, undefined);
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${calleeName}'`, pinned, arg, binders);
      } else {
        const expectation = concretePrefixType(sig, i) ?? underBindings(te);
        const argType = this.checkExpr(arg, expectation);
        this.unify(argType, expectation, arg.span, `argument ${i + 1} of '${calleeName}'`, arg);
        if (generic) {
          this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${calleeName}'`, pinned, arg, binders);
        }
      }
    }

    // The tail: gather into the rest parameter. A trailing spread reads the
    // source's elements; every other tail argument is one element.
    const tail = expr.args.slice(required);
    const spreadIndex = tail.findIndex((a) => a.kind === "SpreadExpr");
    for (let i = 0; i < tail.length; i++) {
      const arg = tail[i]!;
      const what = `variadic argument ${required + i + 1} of '${calleeName}'`;
      if (i === tail.length - 1 && arg.kind === "SpreadExpr") {
        // The spread source: an Array[T] or Slice[T] whose element joins the
        // rest's. The source is READ, never consumed — its own binding keeps
        // its value.
        const srcType = this.checkExpr(arg.expr, undefined);
        if (srcType.kind === "error") continue;
        const srcElem =
          srcType.kind === "array"
            ? srcType.elem
            : srcType.kind === "struct" && srcType.def.slice !== undefined
              ? srcType.def.slice.elem
              : undefined;
        if (srcElem === undefined) {
          const spelled = generic ? typeExprSpell(elemTe) : concreteElem !== undefined ? typeName(concreteElem) : "T";
          this.error(
            `a spread argument must carry an array or a slice, found '${typeName(srcType)}' — 'xs...' spreads an 'Array[${spelled}]' or a 'Slice[${spelled}]' over the rest parameter of '${calleeName}'`,
            arg.expr.span,
            "E0225",
          );
          continue;
        }
        if (mentionsUnpinned(elemTe)) {
          this.inferFromArg(elemTe, srcElem, bindings, arg.expr.span, `spread argument of '${calleeName}'`, pinned, arg.expr, binders);
        } else {
          const expectation = concreteElem ?? elemOf(underBindings(elemTe));
          this.unify(srcElem, expectation, arg.expr.span, `spread argument of '${calleeName}'`, arg.expr);
          if (generic) {
            this.inferFromArg(elemTe, srcElem, bindings, arg.expr.span, `spread argument of '${calleeName}'`, pinned, arg.expr, binders);
          }
        }
        continue;
      }
      if (mentionsUnpinned(elemTe)) {
        const argType = this.checkExpr(arg, undefined);
        this.inferFromArg(elemTe, argType, bindings, arg.span, what, pinned, arg, binders);
      } else {
        const expectation = concreteElem ?? elemOf(underBindings(elemTe));
        const argType = this.checkExpr(arg, expectation);
        this.unify(argType, expectation, arg.span, what, arg);
        if (generic) {
          this.inferFromArg(elemTe, argType, bindings, arg.span, what, pinned, arg, binders);
        }
      }
    }

    if (generic) {
      for (const [name, bound] of bindings) {
        if (bound === undefined) {
          this.error(
            `cannot infer type parameter '${name}' at this call; pass it explicitly — write '${calleeName}[${(decl.typeParams ?? []).join(", ")}](...)' — or annotate the arguments`,
            expr.span,
            "E0226",
          );
          bindings.set(name, this.ctx.i32);
        }
      }
      const beforeBounds = this.diagnostics.length;
      this.checkBoundsSatisfied(decl.typeParamBounds, bindings as Map<string, RhoType>, expr.span, calleeName);
      if (this.diagnostics.length > beforeBounds) {
        return { kind: "error" };
      }
      const instance = this.instantiateGenericFn(decl, bindings as Map<string, RhoType>, this.instanceDepth + 1);
      this.variadicCalls.set(expr as unknown as CallExpr, {
        target: instance.name,
        elem: elemOf(instance.params[instance.params.length - 1]!.type),
        fixedCount: required,
        ...(spreadIndex >= 0 ? { spreadArg: required + spreadIndex } : {}),
      });
      return instance.returnType;
    }

    this.variadicCalls.set(expr as unknown as CallExpr, {
      target: sig!.name,
      elem: concreteElem ?? { kind: "error" },
      fixedCount: required,
      ...(spreadIndex >= 0 ? { spreadArg: required + spreadIndex } : {}),
    });
    return sig!.returnType;
  }
};

/** The resolved element type of an (Array-typed) rest parameter row. */
function elemOf(type: RhoType): RhoType {
  return type.kind === "array" ? type.elem : { kind: "error" };
}

/** A concrete signature's prefix parameter type, when resolved. */
function concretePrefixType(
  sig: { params: { type: RhoType }[] } | undefined,
  i: number,
): RhoType | undefined {
  return sig !== undefined && i < sig.params.length ? sig.params[i]!.type : undefined;
}
}
