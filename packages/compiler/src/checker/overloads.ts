// The type checker, overload resolution over same-named free functions.

import {
  ArrayLitExpr,
  CallExpr,
  FieldExpr,
  ClosureExpr,
  Expr,
  FloatLitExpr,
  IdentExpr,
  IntLitExpr,
  MapLitExpr,
  PathExpr,
  SetLitExpr,
  TupleExpr,
  UnaryExpr,
} from "../ast.js";
import {
  EnumType,
  FnType,
  RhoType,
  typeName,
  typesEqual,
  wideningTarget,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { intFits } from "./int-literals.js";
import { isTypelessCollectionCtor } from "./mono.js";

/** The collection kind a type-less constructor call builds: array, map or set. */
function ctorWantedKind(arg: Expr): "array" | "map" | "set" | undefined {
  if (!isTypelessCollectionCtor(arg)) return undefined;
  const head = (arg as CallExpr).callee;
  if (head.kind !== "FieldExpr" || head.object.kind !== "IdentExpr") return undefined;
  return head.object.name === "Array" ? "array" : head.object.name === "Map" ? "map" : "set";
}

/**
 * Whether a deferred overload argument — a light `=>` closure, an empty
 * collection literal, a type-less constructor — accepts a slot by SHAPE
 * alone: the light closure by its parameter count, the empty literal and the
 * constructor by the collection kind. The element, key, value or payload
 * types are the winning member's to name (they check under the winner), so
 * a shape never ranks against them. Shared by the free-function resolution
 * and the method-overload path, so the two readings cannot drift.
 */
export function overloadDeferredShapeOk(arg: Expr, pType: RhoType): boolean {
  const ctor = isTypelessCollectionCtor(arg);
  return (
    arg.kind === "ClosureExpr"
      ? pType.kind === "fn" && pType.params.length === arg.params.length
      : arg.kind === "ArrayLitExpr"
        ? pType.kind === "array"
        : arg.kind === "MapLitExpr"
          ? pType.kind === "map"
          : ctor
            ? pType.kind === ctorWantedKind(arg)
            : false
  );
}
import { OverloadMember, OverloadSet, overloadSigSpelling } from "./overload-types.js";

export function WithOverloads<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Overload resolution (intra-module free functions)
  // ------------------------------------------------------------------

  /**
   * Resolve a call to an overload set. Every argument expression is checked
   * EXACTLY ONCE here — effects (moves, captures, nested calls) are recorded a
   * single time regardless of how many candidates are considered:
   *
   * - one candidate with the call's arity: check like a plain call, with the
   *   member's parameter types as expectations (literal arguments adapt to
   *   them exactly as they would to a lone function's);
   * - several candidates with that arity: check the arguments context-free
   *   (the type each literal takes by its own defaults), then accept a
   *   candidate when every argument type EQUALS its parameter type, or the
   *   argument is a type-less literal form that can re-infer under the
   *   parameter (see `overloadArgAccepts`). A light `=>` closure argument
   *   is one such form: it defers the context-free check (which could only
   *   fire the closure-inference wall, E0228) and accepts a member whose fn parameter takes
   *   its arity, then checks under the winning member's fn type. Exactly
   *   one accepted candidate wins; none, or more than one, is an error.
   *
   * The winner is recorded in `overloadCalls` (node -> mangled member name) so
   * the lowerer emits a direct call of that one function.
   */
  checkOverloadCall(expr: CallExpr, set: OverloadSet): RhoType {
    const declared = set.members.map((m) => overloadSigSpelling(set.name, m.sig)).join(", ");
    // The candidate law: a FIXED-arity member matches its exact argument
    // count; a VARIADIC member matches every count at or above its required
    // prefix. At an argument count both can serve, the fixed member wins —
    // `f(5)` over `f(i32)` and `f(i32, rest: i32...)` calls the fixed one.
    const fixedMatches = set.members.filter(
      (m) => m.sig.variadic === undefined && m.sig.params.length === expr.args.length,
    );
    const variadicMatches = set.members.filter(
      (m) => m.sig.variadic !== undefined && expr.args.length >= m.sig.params.length - 1,
    );
    const arityMatches = fixedMatches.length > 0 ? fixedMatches : variadicMatches;
    if (arityMatches.length === 0) {
      this.error(
        `no overload of '${set.name}' takes ${expr.args.length} argument(s); declared as ${declared}`,
        expr.span,
        "E0224",
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    if (arityMatches.length === 1) {
      const member = arityMatches[0]!;
      if (member.sig.variadic !== undefined) {
        return this.checkVariadicMemberCall(expr, set, member);
      }
      return this.checkResolvedOverloadCall(expr, set, member);
    }

    // Several candidates share the arity: pre-check the arguments without an
    // expectation. A literal that mixes its own defaults with explicit types
    // reports the mismatch here, exactly as it would as a generic call's
    // argument (`[1, 2i64]` pins its element type from the first element).
    // A LIGHT closure argument defers instead — the same two-pass shape the
    // generic call path uses: checked context-free it could only hit the
    // E0225 wall, and that error type would refuse every candidate outright,
    // even when the other arguments (a suffixed literal, a typed closure)
    // leave exactly one member whose fn parameter takes the closure's arity.
    // The closure accepts such a member on shape alone; its real check runs
    // afterwards, under the winner's full fn type (or, when no member wins,
    // a parameters-only reading of the first arity match — the exactly-once
    // law holds on every path and the shape errors stay pointed).
    const argTypes: (RhoType | undefined)[] = [];
    const deferred: number[] = [];
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      // An empty collection literal — or the type-less constructor sugar
      // call — defers like a light closure: context-free it has no element
      // type to name (E0227 would fire before any member could), so it
      // accepts by collection shape here and the winner's parameter names
      // its element type in the real check below.
      if (
        arg.kind === "ClosureExpr" && arg.light !== undefined ||
        (arg.kind === "ArrayLitExpr" && arg.elems.length === 0) ||
        (arg.kind === "MapLitExpr" && arg.entries.length === 0) ||
        isTypelessCollectionCtor(arg)
      ) {
        deferred.push(i);
        argTypes.push(undefined);
        continue;
      }
      // A spread argument checks its SOURCE context-free (the spread node
      // itself is no value; the ranking reads the source's element).
      if (arg.kind === "SpreadExpr") {
        argTypes.push(this.checkExpr(arg.expr, undefined));
        continue;
      }
      argTypes.push(this.checkExpr(arg, undefined));
    }
    if (argTypes.some((t) => t !== undefined && t.kind === "error")) {
      // Already reported at the argument; the deferred closures still check
      // exactly once, against a real member's shape.
      for (const i of deferred) {
        const slot = this.overloadSlotType(arityMatches[0]!, i);
        if (slot === undefined) continue;
        this.checkDeferredOverloadClosure(expr.args[i]!, slot);
      }
      return { kind: "error" };
    }
    // Every arity match ranks by how its parameters take the arguments:
    // 0 for an exact type or a literal's re-inference, 1 when a slot takes
    // the argument only through the lossless widening. Widening ranks BELOW
    // an exact match, so an exact member beats a widening one; two members
    // both reachable only by widening share the best rank and the ambiguity
    // valve below refuses the call — resolution never widens its way to a
    // silent winner. A variadic member's tail slots take the ELEMENT type:
    // each gathered argument ranks against it, and a trailing spread ranks
    // by its source's own element (exact equality — a spread source carries
    // its types, there is no literal to re-infer).
    const ranked: Array<{ member: OverloadMember; rank: number }> = [];
    for (const m of arityMatches) {
      let rank = 0;
      let fits = true;
      const v = m.sig.variadic;
      const slotCount = v !== undefined ? expr.args.length : m.sig.params.length;
      for (let i = 0; i < slotCount; i++) {
        const arg = expr.args[i]!;
        const slot = this.overloadSlotType(m, i);
        if (slot === undefined) {
          fits = false;
          break;
        }
        const pType = slot;
        if (arg.kind === "SpreadExpr") {
          const src = argTypes[i];
          const srcElem =
            src !== undefined && src.kind === "array"
              ? src.elem
              : src !== undefined && src.kind === "struct" && src.def.slice !== undefined
                ? src.def.slice.elem
                : undefined;
          if (srcElem === undefined || !typesEqual(srcElem, pType)) {
            fits = false;
            break;
          }
          continue;
        }
        if (arg.kind === "ClosureExpr" && arg.light !== undefined) {
          // A shape-only acceptance: the member's fn parameter must take the
          // closure's arity (the body's types decide nothing here — they
          // check under the winner, or the ambiguity valve names the fix).
          if (!(pType.kind === "fn" && pType.params.length === arg.params.length)) {
            fits = false;
            break;
          }
          continue;
        }
        if (argTypes[i] === undefined) {
          // A deferred argument accepts by shape alone: the light closure by
          // its parameter count, the empty literal by the collection kind —
          // the element type is the winner's to name, never a rank input.
          if (v !== undefined && i >= m.sig.params.length - 1) {
            fits = false; // a variadic tail names no shape for a deferred form
            break;
          }
          if (!overloadDeferredShapeOk(arg, pType)) {
            fits = false;
            break;
          }
          continue;
        }
        const r = this.overloadArgRank(arg, argTypes[i]!, pType);
        if (r === undefined) {
          fits = false;
          break;
        }
        if (r > rank) rank = r;
      }
      if (fits) ranked.push({ member: m, rank });
    }
    const bestRank = ranked.length > 0 ? Math.min(...ranked.map((e) => e.rank)) : 0;
    const accepted = ranked.filter((e) => e.rank === bestRank).map((e) => e.member);
    if (accepted.length === 0) {
      this.error(
        `no overload of '${set.name}' matches the argument types (${argTypes
          .map((t) => (t === undefined ? "a '=>' closure" : typeName(t)))
          .join(", ")}); declared as ${declared}`,
        expr.span,
        "E0224",
      );
      for (const i of deferred) {
        const slot = this.overloadSlotType(arityMatches[0]!, i);
        if (slot === undefined) continue;
        this.checkDeferredOverloadClosure(expr.args[i]!, slot);
      }
      return { kind: "error" };
    }
    if (accepted.length > 1) {
      const spellings = accepted.map((m) => overloadSigSpelling(set.name, m.sig)).join(" and ");
      this.error(
        `call to '${set.name}' is ambiguous between ${spellings}; give one argument an explicit type (a suffix, an annotation or a cast) so a single member matches`,
        expr.span,
        "E0224",
      );
      for (const i of deferred) {
        const slot = this.overloadSlotType(accepted[0]!, i);
        if (slot === undefined) continue;
        this.checkDeferredOverloadClosure(expr.args[i]!, slot);
      }
      return { kind: "error" };
    }
    const winner = accepted[0]!;
    if (winner.sig.variadic !== undefined) {
      return this.resolveVariadicOverloadWinner(expr, set, winner, argTypes);
    }
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      const paramType = winner.sig.params[i]!.type;
      if (argTypes[i] === undefined) {
        const argType = this.checkExpr(arg, paramType);
        this.unify(argType, paramType, arg.span, `argument ${i + 1} of '${set.name}'`, arg);
        continue;
      }
      this.adaptOverloadArg(arg, paramType);
      // A widening-accepted argument (the member won on rank 1) records its
      // inserted widening after the literal re-inference had its chance.
      const recorded = this.typeOf.get(arg);
      if (recorded !== undefined && !typesEqual(recorded, paramType)) {
        const up = wideningTarget(recorded, paramType);
        if (up !== undefined) this.recordWidening(arg, recorded, up);
      }
    }
    this.overloadCalls.set(expr, winner.mangled);
    return winner.sig.returnType;
  }

  /**
   * The slot type argument `i` checks against for one overload member: the
   * parameter's type on the fixed prefix, the rest element on a variadic
   * member's tail slots (the argument count is in range by construction —
   * the member only entered ranking through its arity window). Undefined
   * past a fixed member's parameter list (an over-filled call already
   * refused upstream).
   */
  overloadSlotType(member: OverloadMember, i: number): RhoType | undefined {
    const v = member.sig.variadic;
    if (v !== undefined) {
      return i < member.sig.params.length - 1 ? member.sig.params[i]!.type : v.elem;
    }
    return i < member.sig.params.length ? member.sig.params[i]!.type : undefined;
  }

  /**
   * The winner-side work of a variadic member a multi-candidate call picked:
   * the deferred arguments check under their slots (their first check), the
   * literal tail arguments re-record under the winning element, and the call
   * joins the variadic call table the lowerer builds the rest array from.
   * The spread argument checked context-free in the pre-check — its source
   * carries its own types and nothing adapts.
   */
  resolveVariadicOverloadWinner(
    expr: CallExpr,
    set: OverloadSet,
    winner: OverloadMember,
    argTypes: (RhoType | undefined)[],
  ): RhoType {
    const v = winner.sig.variadic!;
    this.requireCapabilities(winner.mangled, set.name, expr.callee.span, winner.sig);
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      if (arg.kind === "SpreadExpr") continue;
      const slot = this.overloadSlotType(winner, i)!;
      if (argTypes[i] === undefined) {
        const argType = this.checkExpr(arg, slot);
        this.unify(argType, slot, arg.span, `argument ${i + 1} of '${set.name}'`, arg);
        continue;
      }
      this.adaptOverloadArg(arg, slot);
      const recorded = this.typeOf.get(arg);
      if (recorded !== undefined && !typesEqual(recorded, slot)) {
        const up = wideningTarget(recorded, slot);
        if (up !== undefined) this.recordWidening(arg, recorded, up);
      }
    }
    const spreadIndex = expr.args.findIndex((a) => a.kind === "SpreadExpr");
    this.variadicCalls.set(expr, {
      target: winner.mangled,
      elem: v.elem,
      fixedCount: winner.sig.params.length - 1,
      ...(spreadIndex >= 0 ? { spreadArg: spreadIndex } : {}),
    });
    return winner.sig.returnType;
  }

  /**
   * The one variadic member a call's arity window resolved to: the shared
   * variadic call law over the member's declaration and signature (the
   * fixed prefix, the gathered tail, the trailing spread, the element's
   * inference or its concrete law).
   */
  checkVariadicMemberCall(expr: CallExpr, set: OverloadSet, member: OverloadMember): RhoType {
    const decl = this.fnDecls.get(member.mangled);
    if (decl === undefined) {
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return member.sig.returnType;
    }
    this.requireCapabilities(member.mangled, set.name, expr.callee.span, member.sig);
    return this.checkVariadicCall(expr, set.name, decl, member.sig);
  }

  /**
   * Check a deferred light closure argument of a multi-candidate overload
   * call that did NOT resolve (another argument reported, or no member / more
   * than one matched). The expectation is one candidate's parameters-only
   * reading of the slot: the pinned parameter list decides the real shape
   * errors (E0229) against a member that actually exists, while the open
   * return never invents a body-type error against a member the call did not
   * choose. Every argument checks exactly once, on every path.
   */
  checkDeferredOverloadClosure(arg: Expr, param: RhoType): void {
    if (arg.kind === "ArrayLitExpr" || arg.kind === "MapLitExpr" || isTypelessCollectionCtor(arg)) {
      // A deferred empty literal or type-less constructor checks against the
      // member's real collection type — the parameter names what the call
      // site did not.
      this.checkExpr(arg, param);
      return;
    }
    this.checkExpr(
      arg,
      param.kind === "fn" ? { kind: "fn", params: param.params, ret: { kind: "error" } } : param,
    );
  }

  /** Check an overload call whose winning member was decided by arity alone. */
  checkResolvedOverloadCall(expr: CallExpr, set: OverloadSet, member: OverloadMember): RhoType {
    const sig = member.sig;
    this.requireCapabilities(member.mangled, set.name, expr.callee.span, sig);
    const count = Math.min(expr.args.length, sig.params.length);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${set.name}'`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    this.overloadCalls.set(expr, member.mangled);
    this.recordSliceCallResult(expr, sig, expr.args);
    return sig.returnType;
  }

  /**
   * Whether one argument accepts a candidate's parameter type under the
   * resolution rules: the context-free argument type equals the parameter
   * type, or the argument is a literal form without its own types written and
   * can re-infer under the parameter. The literal rules mirror the ordinary
   * expectation-driven checks (`checkIntLiteral` and the literal checkers):
   * an unsuffixed integer takes i32/i64/byte/f32/f64 within that target's
   * range — except a negated literal, which takes every target but byte,
   * because byte's domain holds no negative value and re-inference must
   * name what the literal spells (an explicit byte annotation's wrap law
   * is the user's demand, not the literal's name). An unsuffixed float
   * takes f32/f64, collection literals re-infer
   * their element/key/value types from the parameter, a tuple re-infers per
   * position, and `None` takes any `Option[_]`.
   */
  overloadArgAccepts(arg: Expr, recorded: RhoType, param: RhoType): boolean {
    return this.overloadArgRank(arg, recorded, param) !== undefined;
  }

  /**
   * How a parameter slot ranks one argument under overload resolution:
   * 0 for an exact type or a literal's re-inference (the boolean shape law
   * below), 1 when the slot takes the recorded type only through the
   * lossless widening, undefined when it refuses. The literal shapes keep
   * their old acceptance reading verbatim — an unsuffixed literal adapts to
   * any representable target, collection literals re-infer element-wise —
   * so the rank only ADDS the widening answer for the values that already
   * carry their final type.
   */
  overloadArgRank(arg: Expr, recorded: RhoType, param: RhoType): number | undefined {
    if (typesEqual(recorded, param)) return 0;
    if (this.overloadArgShapeAccepts(arg, recorded, param)) return 0;
    return wideningTarget(recorded, param) !== undefined ? 1 : undefined;
  }

  /** The literal-adaptation law an overload argument obeys (see overloadArgRank). */
  overloadArgShapeAccepts(arg: Expr, recorded: RhoType, param: RhoType): boolean {
    switch (arg.kind) {
      case "IntLitExpr":
        if (arg.suffix !== undefined) return false;
        return param.kind === "prim" && this.intLiteralFits(arg.value, param.name);
      case "UnaryExpr":
        if (arg.op !== "-" || arg.operand.kind !== "IntLitExpr" || arg.operand.suffix !== undefined) {
          return false;
        }
        // A negated literal never spells an unsigned type: byte's, u32's,
        // u64's and u16's domains hold no negative value, so the
        // unsigned-only targets refuse the form outright — the operand's
        // magnitude cannot change that. The other integer targets take it
        // within their range; the float targets take any integer spelling.
        return (
          param.kind === "prim" &&
          param.name !== "byte" &&
          param.name !== "u32" &&
          param.name !== "u64" &&
          param.name !== "u16" &&
          (param.name === "f32" || param.name === "f64" || this.intLiteralFits(arg.operand.value, param.name))
        );
      case "FloatLitExpr":
        return arg.suffix === undefined && param.kind === "prim" && (param.name === "f32" || param.name === "f64");
      case "ArrayLitExpr": {
        if (param.kind !== "array") return false;
        return arg.elems.every((e) => {
          const t = this.typeOf.get(e);
          return t !== undefined && this.overloadArgAccepts(e, t, param.elem);
        });
      }
      case "SetLitExpr": {
        if (param.kind !== "set") return false;
        return arg.elems.every((e) => {
          const t = this.typeOf.get(e);
          return t !== undefined && this.overloadArgAccepts(e, t, param.elem);
        });
      }
      case "MapLitExpr": {
        if (param.kind !== "map") return false;
        return arg.entries.every((entry) => {
          const kt = this.typeOf.get(entry.key);
          const vt = this.typeOf.get(entry.value);
          return (
            kt !== undefined &&
            vt !== undefined &&
            this.overloadArgAccepts(entry.key, kt, param.key) &&
            this.overloadArgAccepts(entry.value, vt, param.val)
          );
        });
      }
      case "TupleExpr": {
        if (!(param.kind === "struct" && param.def.isTuple)) return false;
        if (param.def.fields.length !== arg.elems.length) return false;
        return arg.elems.every((e, i) => {
          const t = this.typeOf.get(e);
          return t !== undefined && this.overloadArgAccepts(e, t, param.def.fields[i]!.type);
        });
      }
      case "IdentExpr":
      case "PathExpr": {
        // A bare `None` (or `Option.None`) rides any Option parameter; a user
        // enum variant named None keeps its own type and matches exactly.
        const isNone =
          (arg.kind === "IdentExpr" && arg.name === "None") ||
          (arg.kind === "PathExpr" && arg.segments.length === 2 && arg.segments[0] === "Option" && arg.segments[1] === "None");
        return (
          isNone &&
          recorded.kind === "enum" &&
          recorded.def.genericBase === "Option" &&
          param.kind === "enum" &&
          param.def.genericBase === "Option"
        );
      }
      default:
        return false;
    }
  }

  /** The range law an unsuffixed integer literal obeys under target `name`. */
  intLiteralFits(value: bigint, name: string): boolean {
    return intFits(value, name);
  }

  /**
   * Re-record the types of an argument that a winning member accepts through
   * literal re-inference (its context-free type differed from the member's
   * parameter type). Only the type maps are rewritten — the argument was
   * checked once, so every effect it has stands; the re-recorded types are
   * what the literal checkers would have produced under the winner's
   * parameter expectation.
   */
  adaptOverloadArg(arg: Expr, param: RhoType): void {
    const recorded = this.typeOf.get(arg);
    if (recorded !== undefined && typesEqual(recorded, param)) return;
    switch (arg.kind) {
      case "IntLitExpr":
        this.typeOf.set(arg, param);
        return;
      case "UnaryExpr":
        if (arg.operand.kind === "IntLitExpr") this.typeOf.set(arg.operand, param);
        this.typeOf.set(arg, param);
        return;
      case "FloatLitExpr":
        // The adaptation can move an unsuffixed literal from the f64 the
        // first pass typed to an f32 parameter — the fit law answers at the
        // CHOSEN width, so `f(1e300)` over an `f32` overload refuses exactly
        // like `1e300f32` would.
        if (param.kind === "prim" && (param.name === "f32" || param.name === "f64")) {
          this.refuseFloatLiteralFit(arg, param.name);
        }
        this.typeOf.set(arg, param);
        return;
      case "ArrayLitExpr":
        if (param.kind === "array") {
          for (const e of arg.elems) this.adaptOverloadArg(e, param.elem);
          this.typeOf.set(arg, { kind: "array", elem: param.elem });
        }
        return;
      case "SetLitExpr":
        if (param.kind === "set") {
          for (const e of arg.elems) this.adaptOverloadArg(e, param.elem);
          this.typeOf.set(arg, { kind: "set", elem: param.elem });
        }
        return;
      case "MapLitExpr":
        if (param.kind === "map") {
          for (const entry of arg.entries) {
            this.adaptOverloadArg(entry.key, param.key);
            this.adaptOverloadArg(entry.value, param.val);
          }
          this.typeOf.set(arg, { kind: "map", key: param.key, val: param.val });
        }
        return;
      case "TupleExpr":
        if (param.kind === "struct" && param.def.isTuple && param.def.fields.length === arg.elems.length) {
          const elemTypes: RhoType[] = [];
          for (let i = 0; i < arg.elems.length; i++) {
            this.adaptOverloadArg(arg.elems[i]!, param.def.fields[i]!.type);
            elemTypes.push(this.typeOf.get(arg.elems[i]!) ?? param.def.fields[i]!.type);
          }
          this.typeOf.set(arg, this.ctx.tupleType(elemTypes));
        }
        return;
      case "IdentExpr":
      case "PathExpr": {
        if (param.kind !== "enum" || param.def.genericBase !== "Option") return;
        const inner = param.def.typeArgs?.[0] ?? this.ctx.i32;
        const optType = this.ctx.getOrCreateOption(inner);
        this.enumCtors.set(arg, { def: optType.def, variantIndex: 1, payloadTypes: [] });
        this.typeOf.set(arg, optType);
        return;
      }
      default:
        return;
    }
  }

  /** Check a call whose callee is a value of function type against that type. */
  checkFnValueCall(expr: CallExpr, fnType: FnType): RhoType {
    // Check the callee expression itself so its type is recorded (and any
    // capture it performs is accounted); direct calls skip this, value calls
    // need it because the callee is an ordinary expression.
    const calleeType = this.checkExpr(expr.callee, fnType);
    this.unify(calleeType, fnType, expr.callee.span, "called value");
    if (expr.args.length !== fnType.params.length) {
      this.error(
        `function of type '${typeName(fnType)}' expects ${fnType.params.length} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0224",
      );
    }
    const count = Math.min(expr.args.length, fnType.params.length);
    for (let i = 0; i < count; i++) {
      const paramType = fnType.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, paramType);
      this.unify(argType, paramType, expr.args[i]!.span, `argument ${i + 1} of function call`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    this.fnCalls.set(expr, { paramTypes: fnType.params, retType: fnType.ret });
    return fnType.ret;
  }

  checkBuiltinOptionSome(expr: CallExpr, expected: RhoType | undefined): RhoType {
    if (expr.args.length !== 1) {
      this.error(`Option.Some expects 1 argument, found ${expr.args.length}`, expr.span, "E0224");
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const expectedInner =
      expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Option"
        ? expected.def.typeArgs?.[0]
        : undefined;
    const argType = this.checkExpr(expr.args[0]!, expectedInner);
    if (argType.kind === "error") return argType;
    const inner = expectedInner ?? argType;
    if (expectedInner !== undefined) {
      this.unify(argType, expectedInner, expr.args[0]!.span, "Option.Some payload", expr.args[0]!);
    }
    // The bare `Some(x)` construction infers the payload, so it never walks
    // the spelled-type site's check (`Option[...]` above). The group-aware
    // slot law carries a non-heap group payload either way (inline beside
    // the tag, member-wise in a boxed slot's span); a SLICE still refuses
    // here through its own carrier law (a view cannot ride a payload slot).
    if (!this.refuseValueStructPlacement(inner, expr.args[0]!.span, "enum payload")) {
      return { kind: "error" };
    }
    const optType = this.ctx.getOrCreateOption(inner);
    this.enumCtors.set(expr, { def: optType.def, variantIndex: 0, payloadTypes: [inner] });
    return optType;
  }

  checkBuiltinResultCtor(
    expr: CallExpr,
    variant: "Ok" | "Err",
    expected: RhoType | undefined,
  ): RhoType {
    if (expr.args.length !== 1) {
      this.error(`Result.${variant} expects 1 argument, found ${expr.args.length}`, expr.span, "E0224");
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    let resExpected: EnumType | undefined;
    if (expected !== undefined && expected.kind === "enum" && expected.def.genericBase === "Result") {
      resExpected = expected;
    } else if (
      this.fnCtx !== undefined &&
      this.fnCtx.sig.returnType.kind === "enum" &&
      this.fnCtx.sig.returnType.def.genericBase === "Result"
    ) {
      resExpected = this.fnCtx.sig.returnType;
    }

    const variantIndex = variant === "Ok" ? 0 : 1;
    const expPayload = resExpected?.def.typeArgs?.[variantIndex];
    const argType = this.checkExpr(expr.args[0]!, expPayload);
    if (argType.kind === "error") return argType;

    let okType: RhoType;
    let errType: RhoType;
    if (resExpected !== undefined && resExpected.def.typeArgs?.length === 2) {
      okType = resExpected.def.typeArgs[0]!;
      errType = resExpected.def.typeArgs[1]!;
      this.unify(argType, variant === "Ok" ? okType : errType, expr.args[0]!.span, `Result.${variant} payload`, expr.args[0]!);
    } else if (variant === "Ok") {
      okType = argType;
      errType = this.ctx.i32;
    } else {
      okType = this.ctx.i32;
      errType = argType;
    }

    // The inferred-ctor twin of the Some check above: the placement law runs
    // on the payload the construction settles on, not only on spelled
    // `Result[...]` type arguments.
    if (
      !this.refuseValueStructPlacement(okType, expr.args[0]!.span, "enum payload") ||
      !this.refuseValueStructPlacement(errType, expr.args[0]!.span, "enum payload")
    ) {
      return { kind: "error" };
    }
    const resType = this.ctx.getOrCreateResult(okType, errType);
    this.enumCtors.set(expr, {
      def: resType.def,
      variantIndex,
      payloadTypes: [variant === "Ok" ? okType : errType],
    });
    return resType;
  }

};
}
