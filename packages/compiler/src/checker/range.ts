// The type checker, the range law: the compiler-provided `Range` value's
// surface — the literal range expression, the step/rev/len methods, and the
// iterator walk `for` rides (the design record's range law, section 2).

import {
  CallExpr,
  Expr,
  FieldExpr,
  FnDecl,
  IntLitExpr,
  Param,
  RangeExpr,
  StructLitExpr,
  TypeExpr,
} from "../ast.js";
import { Span } from "../span.js";
import { FnParamSig, FnSignature, RhoType, StructType, typeName } from "../types.js";
import { CheckerCtor } from "./core.js";
import {
  jBin,
  jBlock,
  jField,
  jIdent,
  jIf,
  jInt,
  jLet,
  jReturn,
  jStmt,
  showZeroSpan,
} from "./synth.js";

/**
 * The `Range` value's flags word, the encoding the design record fixes and
 * the walk's own cursor state extends:
 * - bit 0: the start is set (the spelling wrote a lower bound),
 * - bit 1: the end is set (the spelling wrote an upper bound),
 * - bit 2: the end inclusive (the `..=` spelling),
 * - bit 3: the walk's cursor is seeded (the first `next` pull ran),
 * - bit 4: the walk is exhausted (the successor left the range).
 * A literal closed range carries bits 0, 1 — and 2 when inclusive — and
 * nothing else; the walk bits ride the iterator copy only.
 */
export const RANGE_FLAG_START_SET = 1;
export const RANGE_FLAG_END_SET = 2;
export const RANGE_FLAG_INCLUSIVE = 4;
export const RANGE_FLAG_WALK_STARTED = 8;
export const RANGE_FLAG_WALK_DONE = 16;

/** The step word the reversed walk cannot negate: the invariant trap's row. */
export const RANGE_STEP_MIN = -2147483648;

export function WithRange<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {

  /** Whether the type is THE compiler-provided `Range` (the def identity). A pure lookup: asking never materializes the def (the used-type law — a program that never names `Range` carries no def). */
  isRangeType(type: RhoType): boolean {
    if (type.kind !== "struct") return false;
    const named = this.ctx.lookup("Range");
    return named !== undefined && named.kind === "struct" && named.def === type.def;
  }

  /**
   * The range value's check (the record's range law). Both endpoints check
   * as `i32` — the value struct's four words are `i32` — with the ordinary
   * widening (`byte` meets `i32`; an `i64` endpoint refuses, the for
   * header's specialized form is where i64 bounds live). An open form
   * (`..b`, `a..`, `..`, `..=b`) is a range value whose endpoint is unset:
   * inside a bracket the slice reading consumes it before any value form,
   * and every other position refuses at compile time naming the law —
   * outside a sized context a range with an unset endpoint has no iteration
   * and no length (the record's unset-endpoint law; the iterate refusal's
   * E0207 family).
   */
  checkRangeExpr(expr: RangeExpr): RhoType {
    if (expr.start === undefined || expr.end === undefined) {
      // The endpoints that are present still check (a type error names
      // itself before the law does; recovery evaluates for effect).
      if (expr.start !== undefined) this.checkExpr(expr.start, this.ctx.i32);
      if (expr.end !== undefined) this.checkExpr(expr.end, this.ctx.i32);
      this.error(
        "a range with an unset endpoint has no iteration and no length outside a sized bracket — write both bounds ('a..b' or 'a..=b') as a value, or slice a sized collection with the open form ('xs[a..]')",
        expr.span,
        "E0207",
      );
      return { kind: "error" };
    }
    const startType = this.checkExpr(expr.start, this.ctx.i32);
    if (startType.kind !== "error") {
      this.unify(startType, this.ctx.i32, expr.start.span, "Range endpoint", expr.start);
    }
    const endType = this.checkExpr(expr.end, this.ctx.i32);
    if (endType.kind !== "error") {
      this.unify(endType, this.ctx.i32, expr.end.span, "Range endpoint", expr.end);
    }
    return this.ctx.getOrCreateRange();
  }

  /**
   * The `Range` receiver's builtin method surface (the Option/Result
   * precedent: resolved on the method-call path before any user impl, so
   * the compiler-provided vocabulary cannot be shadowed). `len()` answers
   * the visit count (the record's len law — the walk-entry invariants raise
   * the library invariant trap at the call, the lowering's business).
   * `step(n)` answers the same range with step `n`; a literal `step(0)` or
   * `step(-2147483648)` refuses at compile time naming the law (a computed
   * zero or minimum rides and raises the invariant trap at the walk — the
   * same two voices the record spells). `rev()` answers the range with its
   * step negated (`r.step(-1)` on a step-1 range, the reversal of whatever
   * step the range carries otherwise; twice answers the original walk).
   * Returns undefined for every other name — the user impl surface below
   * the caller continues, then the plain no-method error.
   */
  checkRangeMethodCall(expr: CallExpr, methodName: string, recvType: StructType): RhoType | undefined {
    const fieldSpan = expr.callee.kind === "FieldExpr" ? (expr.callee as FieldExpr).fieldSpan : expr.span;
    const argError = (): { kind: "error" } => {
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    };
    if (methodName === "len") {
      if (expr.args.length !== 0) {
        this.error(
          `method 'len' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0230",
        );
        return argError();
      }
      this.builtinCalls.set(expr, { kind: "range_len", isMethod: true });
      return this.ctx.i32;
    }
    if (methodName === "step") {
      if (expr.args.length !== 1) {
        this.error(
          `method 'step' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0230",
        );
        return argError();
      }
      const arg = expr.args[0]!;
      if (arg.kind === "IntLitExpr") {
        const value = (arg as IntLitExpr).value;
        if (value === 0n) {
          this.error(
            "a step of zero is refused at compile time: the walk would never move (the design record's step law) — spell the step you mean; a computed zero raises the invariant trap at the walk",
            arg.span,
            "E0230",
          );
          return argError();
        }
        if (value === BigInt(RANGE_STEP_MIN)) {
          this.error(
            "a step of -2147483648 is refused at compile time: its negation would overflow the reversed walk (the design record's step law) — a computed minimum raises the invariant trap at the walk",
            arg.span,
            "E0230",
          );
          return argError();
        }
      }
      this.ensureRangeMethods(fieldSpan);
      return undefined;
    }
    if (methodName === "rev") {
      if (expr.args.length !== 0) {
        this.error(
          `method 'rev' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0230",
        );
        return argError();
      }
      this.ensureRangeMethods(fieldSpan);
      return undefined;
    }
    return undefined;
  }

  /**
   * The synthesized method surface on the compiler-provided `Range` value:
   * `Range__step` and `Range__rev` (each a body of one struct literal, the
   * value-struct group ABI in and out — zero allocation, the value struct
   * placements the record's law rides) and `Range__next` (the walk the
   * iterator shape pulls). Registered everywhere a user impl registers —
   * the method table, the function order, the instance queue — so a call
   * lowers as the plain call it is. `next` registers first-wins beside any
   * user `impl Iterator for Range` (the trait impl's member is the one the
   * trait reads, the adoption carve's own law); when the record's Iterator
   * trait is declared anywhere in the build, the impl registry and the
   * associated `Item = i32` binding register with it, so a `T: Iterator`
   * bound admits the range and the trait's own for-gate answers without
   * the compiler branch.
   */
  ensureRangeMethods(span: Span): void {
    const range = this.ctx.getOrCreateRange();
    const tName = typeName(range);
    const z = showZeroSpan();
    const rangeT: TypeExpr = { kind: "NamedType", name: "Range", typeArgs: [], span: z };
    const i32T: TypeExpr = { kind: "NamedType", name: "i32", typeArgs: [], span: z };
    const declSelf = (mut: boolean): Param => ({
      name: "self",
      nameSpan: z,
      type: rangeT,
      isSelf: true,
      ...(mut ? { mutSelf: true } : {}),
      span: z,
    });
    const sigSelf = (mut: boolean): FnParamSig => ({
      name: "self",
      type: range,
      nameSpan: z,
      ...(mut ? { mutSelf: true } : {}),
    });
    const register = (mangled: string, member: string, decl: FnDecl, sig: FnSignature): void => {
      this.functions.set(mangled, sig);
      this.fnDecls.set(mangled, decl);
      this.fnOrder.push(mangled);
      const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
      typeMethods.set(member, sig);
      this.methods.set(tName, typeMethods);
      this.pendingInstances.push({
        mangled,
        decl,
        bindings: new Map<string, RhoType>(),
        selfType: undefined,
        paramBounds: undefined,
        depth: this.instanceDepth + 1,
      });
    };
    if (this.functions.get("Range__step") === undefined) {
      // fn Range__step(self: Range, n: i32) -> Range
      const decl: FnDecl = {
        kind: "FnDecl",
        isPub: false,
        name: "Range__step",
        nameSpan: z,
        params: [
          declSelf(false),
          { name: "n", nameSpan: z, type: i32T, span: z },
        ],
        returnType: rangeT,
        body: jBlock([], rangeLit([
          ["start", jField(jIdent("self"), "start")],
          ["end", jField(jIdent("self"), "end")],
          ["step", jIdent("n")],
          ["flags", jField(jIdent("self"), "flags")],
        ])),
        span: z,
      };
      const sig: FnSignature = {
        name: "Range__step",
        nameSpan: z,
        params: [sigSelf(false), { name: "n", type: this.ctx.i32, nameSpan: z }],
        returnType: range,
        declSpan: z,
      };
      register("Range__step", "step", decl, sig);
    }
    if (this.functions.get("Range__rev") === undefined) {
      // fn Range__rev(self: Range) -> Range — the step word negated (the
      // wrapping negation is the deterministic machine op; a step of the
      // i32 minimum never reaches the walk — the invariant trap's row).
      const decl: FnDecl = {
        kind: "FnDecl",
        isPub: false,
        name: "Range__rev",
        nameSpan: z,
        params: [declSelf(false)],
        returnType: rangeT,
        body: jBlock([], rangeLit([
          ["start", jField(jIdent("self"), "start")],
          ["end", jField(jIdent("self"), "end")],
          ["step", jBin("-", jInt(0), jField(jIdent("self"), "step"))],
          ["flags", jField(jIdent("self"), "flags")],
        ])),
        span: z,
      };
      const sig: FnSignature = {
        name: "Range__rev",
        nameSpan: z,
        params: [sigSelf(false)],
        returnType: range,
        declSpan: z,
      };
      register("Range__rev", "rev", decl, sig);
    }
    this.ensureRangeNext(span);
  }

  /**
   * The walk itself: `fn Range__next(mut self: Range) -> Option[i32]`, the
   * iterator shape's pull. The body is the record's walk law whole:
   *
   * - The first pull seeds the cursor. A positive-step walk starts at
   *   `start`; a negative-step walk starts at the positive twin's LAST
   *   index (the record's negative-step law: the walk visits exactly the
   *   indices the twin `step(-s)` visits, in descending order — so the
   *   descent's floor is the original start, which moves into `end`'s slot
   *   for the iterator's own copy), computed in i64 so no seeding
   *   arithmetic overflows.
   * - Every pull answers the cursor and advances it only when the successor
   *   stays in range; the successor arithmetic runs in i64, so no in-range
   *   iteration ever computes past the end or overflows — `for i in
   *   0..=2147483647` iterates to the last value and stops (the record's
   *   termination pin).
   * - The inclusive-with-step law falls out of the comparisons: the walk
   *   visits `start + k·s` for every `k` with `start + k·s <= end` (or
   *   `< end` exclusive).
   *
   * The walk-entry INVARIANTS (both endpoints set, step not 0 and not the
   * i32 minimum) are the walk entries' law, not this body's: the loop's
   * entry and the direct `next` call each check at their own site (the
   * lowerer emits the check, the trap site is the user's spelling), so the
   * body stays the pure cursor walk and a bad range never walks.
   */
  ensureRangeNext(span: Span): void {
    const range = this.ctx.getOrCreateRange();
    const tName = typeName(range);
    const z = showZeroSpan();
    if (this.functions.get("Range__next") !== undefined) return;
    const optI32 = this.ctx.getOrCreateOption(this.ctx.i32);
    const rangeT: TypeExpr = { kind: "NamedType", name: "Range", typeArgs: [], span: z };
    const i32T: TypeExpr = { kind: "NamedType", name: "i32", typeArgs: [], span: z };
    const field = (name: string): Expr => jField(jIdent("self"), name);
    const notDone = jBin("!=", jBin("&", field("flags"), jInt(RANGE_FLAG_WALK_DONE)), jInt(0));
    const body = jBlock([
      // if (self.flags & 16) != 0 { return None; }
      jStmt(jIf(notDone, jBlock([jReturn(variantNone())]))),
      // let ascending = self.step > 0;
      jLet("ascending", jBin(">", field("step"), jInt(0))),
      // let inclusive = (self.flags & 4) != 0;
      jLet("inclusive", jBin("!=", jBin("&", field("flags"), jInt(RANGE_FLAG_INCLUSIVE)), jInt(0))),
      // if (self.flags & 8) == 0 { self.flags |= 8; if !ascending { ... } }
      jStmt(
        jIf(
          jBin("==", jBin("&", field("flags"), jInt(RANGE_FLAG_WALK_STARTED)), jInt(0)),
          jBlock([
            assignField("self", "flags", jBin("|", field("flags"), jInt(RANGE_FLAG_WALK_STARTED))),
            jStmt(
              jIf(
                { kind: "UnaryExpr", op: "!", operand: jIdent("ascending"), span: z },
                jBlock([
                  jLet("start64", cast(field("start"), "i64")),
                  jLet("span", jBin("-", cast(field("end"), "i64"), jIdent("start64"))),
                  jLet("a", cast(jBin("-", jInt(0), field("step")), "i64")),
                  jLet(
                    "empty",
                    jIf(
                      jIdent("inclusive"),
                      jBlock([], jBin("<", jIdent("span"), jInt(0))),
                      jBlock([], jBin("<=", jIdent("span"), jInt(0))),
                    ),
                  ),
                  jStmt(
                    jIf(
                      jIdent("empty"),
                      jBlock([
                        assignField("self", "flags", jBin("|", field("flags"), jInt(RANGE_FLAG_WALK_DONE))),
                        jReturn(variantNone()),
                      ]),
                    ),
                  ),
                  // let k = if inclusive { span / a } else { (span - 1) / a };
                  jLet(
                    "k",
                    jIf(
                      jIdent("inclusive"),
                      jBlock([], jBin("/", jIdent("span"), jIdent("a"))),
                      jBlock([], jBin("/", jBin("-", jIdent("span"), jInt(1)), jIdent("a"))),
                    ),
                  ),
                  // let first = (start64 + k * a) as i32;
                  jLet("first", cast(jBin("+", jIdent("start64"), jBin("*", jIdent("k"), jIdent("a"))), "i32")),
                  // the descent's floor rides end (the original start, always
                  // visited); the cursor takes the first index.
                  assignField("self", "end", field("start")),
                  assignField("self", "start", jIdent("first")),
                ]),
              ),
            ),
          ]),
        ),
      ),
      // let cur = self.start as i64;
      jLet("cur", cast(field("start"), "i64")),
      // let bound = self.end as i64;
      jLet("bound", cast(field("end"), "i64")),
      // let more = if ascending {
      //   if inclusive { cur <= bound } else { cur < bound }
      // } else { cur >= bound };
      jLet(
        "more",
        jIf(
          jIdent("ascending"),
          jBlock(
            [],
            jIf(
              jIdent("inclusive"),
              jBlock([], jBin("<=", jIdent("cur"), jIdent("bound"))),
              jBlock([], jBin("<", jIdent("cur"), jIdent("bound"))),
            ),
          ),
          jBlock([], jBin(">=", jIdent("cur"), jIdent("bound"))),
        ),
      ),
      jStmt(
        jIf(
          { kind: "UnaryExpr", op: "!", operand: jIdent("more"), span: z },
          jBlock([jReturn(variantNone())]),
        ),
      ),
      // let v = cur as i32;
      jLet("v", cast(jIdent("cur"), "i32")),
      // let next = cur + (self.step as i64);
      jLet("next", jBin("+", jIdent("cur"), cast(field("step"), "i64"))),
      // let hasNext = if ascending {
      //   if inclusive { next <= bound } else { next < bound }
      // } else { next >= bound };
      jLet(
        "hasNext",
        jIf(
          jIdent("ascending"),
          jBlock(
            [],
            jIf(
              jIdent("inclusive"),
              jBlock([], jBin("<=", jIdent("next"), jIdent("bound"))),
              jBlock([], jBin("<", jIdent("next"), jIdent("bound"))),
            ),
          ),
          jBlock([], jBin(">=", jIdent("next"), jIdent("bound"))),
        ),
      ),
      jStmt(
        jIf(
          jIdent("hasNext"),
          jBlock([assignField("self", "start", cast(jIdent("next"), "i32"))]),
          jBlock([assignField("self", "flags", jBin("|", field("flags"), jInt(RANGE_FLAG_WALK_DONE)))]),
        ),
      ),
    ], variantSome("v"));

    const decl: FnDecl = {
      kind: "FnDecl",
      isPub: false,
      name: "Range__next",
      nameSpan: z,
      params: [
        { name: "self", nameSpan: z, type: rangeT, isSelf: true, mutSelf: true, span: z },
      ],
      returnType: { kind: "NamedType", name: "Option", typeArgs: [i32T], span: z },
      body,
      span: z,
    };
    const sig: FnSignature = {
      name: "Range__next",
      nameSpan: z,
      params: [{ name: "self", type: range, nameSpan: z }],
      returnType: optI32,
      declSpan: z,
      mutSelf: true,
    };
    this.functions.set("Range__next", sig);
    this.fnDecls.set("Range__next", decl);
    this.fnOrder.push("Range__next");
    // The walk's lowering pre-checks the walk-entry invariants at every
    // site that pulls (the loop's entry, the direct call) — the set the
    // lowerer reads, so the check rides the user's spelling and the body
    // stays the pure cursor walk.
    this.rangeWalkFns.add("Range__next");
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    if (!typeMethods.has("next")) {
      typeMethods.set("next", sig);
      this.methods.set(tName, typeMethods);
    }
    this.pendingInstances.push({
      mangled: "Range__next",
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    // The record's Iterator impl, where the trait itself is declared: the
    // registry and the `Item = i32` binding register first-wins beside any
    // user `impl Iterator for Range` (the adoption carve's own law).
    const trait = this.iteratorTraitOf();
    if (trait !== undefined) {
      const byType = this.traitImpls.get(trait.name) ?? new Map<string, Span>();
      if (!byType.has(tName)) byType.set(tName, span);
      this.traitImpls.set(trait.name, byType);
      const table = this.assocTypeBindings.get(trait.name) ?? new Map<string, Map<string, RhoType>>();
      this.assocTypeBindings.set(trait.name, table);
      const byTypeBindings = table.get(tName) ?? new Map<string, RhoType>();
      if (!byTypeBindings.has("Item")) byTypeBindings.set("Item", this.ctx.i32);
      table.set(tName, byTypeBindings);
      if (sig.traitName === undefined) sig.traitName = trait.name;
    }
  }

  /**
   * The compiler-provided iterator record for a `Range` iterable: the
   * seventh for shape's own record ({ next, Item, the Option answer })
   * against the synthesized walk. Answered only when the ordinary
   * trait-impl gate found nothing (a user `impl Iterator for Range` wins —
   * the adoption carve's law — and the build that never declares the
   * Iterator trait still iterates its ranges: the type is compiler-provided,
   * the walk with it).
   */
  compilerRangeIterator(span: Span): { nextMangled: string; itemType: RhoType; optionType: RhoType } | undefined {
    const range = this.ctx.getOrCreateRange();
    const trait = this.iteratorTraitOf();
    if (trait !== undefined && this.hasTraitImpl(trait.name, range)) return undefined;
    this.ensureRangeNext(span);
    const sig = this.methods.get(typeName(range))?.get("next");
    if (sig === undefined || sig.name !== "Range__next") return undefined;
    return {
      nextMangled: "Range__next",
      itemType: this.ctx.i32,
      optionType: this.ctx.getOrCreateOption(this.ctx.i32),
    };
  }

};

}

/**
 * `Range { ... }` — the struct literal the step/rev bodies answer (the
 * compiler-provided value struct's own fields, in declaration order).
 */
function rangeLit(fields: [string, Expr][]): Expr {
  const z = showZeroSpan();
  const lit: StructLitExpr = {
    kind: "StructLitExpr",
    name: "Range",
    nameSpan: z,
    fields: fields.map(([fieldName, value]) => ({ name: fieldName, nameSpan: z, value, span: z })),
    span: z,
  };
  return lit;
}

/** `self.field = value;` — the walk's cursor assignment. */
function assignField(owner: string, field: string, value: Expr) {
  const z = showZeroSpan();
  return {
    kind: "AssignStmt" as const,
    target: {
      kind: "FieldTarget" as const,
      object: { kind: "IdentExpr" as const, name: owner, span: z },
      field,
      fieldSpan: z,
      span: z,
    },
    op: "=" as const,
    value,
    span: z,
  };
}

/** `(expr as T)` — the i64/i32 conversions the walk's overflow law rides. */
function cast(expr: Expr, name: string): Expr {
  const z = showZeroSpan();
  return { kind: "CastExpr", expr, targetType: { kind: "NamedType" as const, name, typeArgs: [], span: z }, span: z };
}

/** `None` — the walk's exhausted answer (the bare variant ctor resolves by
 * the expected type, the Option law — the bare name spelling, an IdentExpr,
 * exactly what the parser builds). */
function variantNone(): Expr {
  return { kind: "IdentExpr", name: "None", span: showZeroSpan() };
}

/** `Some(v)` — the pull's carried answer (the bare ctor call). */
function variantSome(payloadName: string): Expr {
  const z = showZeroSpan();
  return {
    kind: "CallExpr",
    callee: { kind: "IdentExpr", name: "Some", span: z },
    args: [{ kind: "IdentExpr", name: payloadName, span: z }],
    span: z,
  };
}
