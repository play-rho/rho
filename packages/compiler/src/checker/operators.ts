// The type checker, arithmetic/compare operand laws, compound assignment and unary/binary operator checking.

import {
  AssignOp,
  AssignStmt,
  BinaryExpr,
  BinaryOp,
  Expr,
  UnaryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import {
  EnumType,
  FnSignature,
  RhoType,
  StructType,
  isIntLike,
  isNumeric,
  isSlice,
  isV128,
  isVecValue,
  simdFamilyOf,
  typeName,
  typesEqual,
  wideningTarget,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import {
  firstUnsupportedEqElem,
  firstUnsupportedTupleElem,
  intFloatMixHint,
} from "./int-literals.js";
import { BINARY_OPERATOR_TRAITS, COMPOUND_BINARY_OP, OPERATOR_TRAIT_SPECS, isBinaryOperatorTrait } from "./trait-decls.js";
import { SIMD_FAMILY_OPERATORS } from "./surfaces.js";
import type { OperatorImplCandidate } from "./records.js";

export function WithOperators<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {

  /**
   * The typed SIMD surface's operand law, shared by the binary operators
   * and their compound `op=` forms over a family receiver. The receiver's
   * TYPE carries the family, so the law is: both operands one family (the
   * mixing refusal names both — the raw surface's silent reinterpret is
   * here the ordinary type error), the shift count an i32 operand (the
   * instruction wraps it modulo the lane width), and the operator one the
   * family's builtin set carries (SIMD_FAMILY_OPERATORS — `%` and an
   * integer `/` are refusals naming the cure, the masks are methods). The
   * LOWERING derives the same family op from (operator, receiver family) —
   * no checker record rides the node, and the emitted instructions are the
   * method spelling's.
   */
  checkSimdArithOperands(
    op: BinaryOp,
    lanes: import("../types.js").SimdLanes,
    rightType: RhoType,
    span: Span,
    context: string,
  ): boolean {
    const famType = this.ctx.simd(lanes);
    const famName = typeName(famType);
    // The build's SIMD feature gate is the operator paths' law too: a build
    // whose features omit 'simd' refuses the operator spelling at its site
    // (E0300, the same voice the method spellings answer) — an operator
    // lowering to a 0xFD instruction must never survive a simd-off build.
    if (this.simdDisabled) {
      this.error(
        `SIMD operator '${op}' on '${famName}' is disabled by this build (the 'simd' feature is off) — a build whose [build] 'features' list omits 'simd' rejects every SIMD builtin call; drop the call, or add 'simd' to the build's features`,
        span,
        "E0300",
        {
          help: "the [build].features list lives in rho.toml ([build] features = [\"simd\"]), a profile's features key, or the host's EmitOptions",
        },
      );
      return false;
    }
    const familyOp = SIMD_FAMILY_OPERATORS.get(lanes)?.get(op);
    if (familyOp === undefined) {
      if (op === "%" || op === "/") {
        this.error(
          `operator '${op}' is not defined for '${famName}': the wasm SIMD set has no lane ${op === "%" ? "remainder" : "division"} — extract the lanes, divide as scalars, and re-pack with withLane, or work in a wider family`,
          span,
          "E0230",
        );
      } else if (op === "&" || op === "|" || op === "^") {
        this.error(
          `operator '${op}' is not defined for '${famName}': the lane-blind bit instructions are the wide integer families' spellings (i32x4/i64x2) — work in I32x4, or blend lane values with 'a.select(b, mask)'`,
          span,
          "E0230",
        );
      } else {
        this.error(
          `operator '${op}' is not defined for '${famName}': the float families carry '+ - * /' and the integer families '+ - *' with '<< >>' on every family and '& | ^' on the wide ones`,
          span,
          "E0230",
        );
      }
      return false;
    }
    if (op === "<<" || op === ">>") {
      // The count is an i32 operand: a byte literal coerces up, an i64
      // count refuses — the vector shifts keep the scalar count's own
      // width law, only the wrapping is the lane width's. unify reports
      // its own diagnostic on the mismatch.
      this.unify(rightType, this.ctx.i32, span, `${context}count of '${op}' on '${famName}'`);
      return true;
    }
    if (!typesEqual(rightType, famType)) {
      this.error(
        `mismatched operand types for '${op}': '${famName}' and '${typeName(rightType)}' — a SIMD operator's operands are one family (the receiver's); splat or convert the other side first`,
        span,
      );
      return false;
    }
    return true;
  }
  /**
   * Shared operand rule of a binary operator and its compound `op=` form:
   * validates the operand types and returns the result type. `& | ^` require
   * two int-like operands of the same type (bitwise needs one representation,
   * so widening never applies); `<< >>` widen their LEFT operand up the
   * lossless lattice when the count's type is wider (a count itself never
   * widens — any int type converts to the operand's width); the remaining
   * arithmetic operators follow the numeric rules (`%` is integer-only) with
   * the implicit lossless widening deciding mixed widths (byte+i32 -> i32,
   * i32+i64 -> i64, byte+i64 -> i64, f32+f64 -> f64; int with float never
   * mixes). The plain form's result is the widened common type; the compound
   * form (`compound`) never widens its place — only the value may widen up
   * INTO the place's type, so `b += i32v` stays a refusal and `i64v += i32v`
   * widens the value.
   */
  checkArithOperands(
    op: BinaryOp,
    leftType: RhoType,
    rightType: RhoType,
    span: Span,
    leftExpr?: Expr,
    rightExpr?: Expr,
    compound = false,
  ): RhoType {
    if (leftType.kind === "error") return leftType;
    if (rightType.kind === "error") return rightType;

    if (op === "&" || op === "|" || op === "^") {
      if (!isIntLike(leftType) || !isIntLike(rightType)) {
        this.error(
          `operator '${op}' requires integer operands (i32, i64 or byte), found '${typeName(leftType)}' and '${typeName(rightType)}'`,
          span,
        );
        return { kind: "error" };
      }
      if (!typesEqual(leftType, rightType)) {
        this.error(
          `mismatched operand types for '${op}': '${typeName(leftType)}' and '${typeName(rightType)}' — bitwise operators need one representation; widen explicitly with 'as' first`,
          span,
        );
        return { kind: "error" };
      }
      return leftType;
    }

    if (op === "<<" || op === ">>") {
      if (!isIntLike(leftType)) {
        this.error(
          `left operand of '${op}' must be an integer (i32, i64 or byte), found '${typeName(leftType)}'`,
          span,
        );
        return { kind: "error" };
      }
      if (!isIntLike(rightType)) {
        this.error(
          `shift count of '${op}' must be an integer (i32, i64 or byte), found '${typeName(rightType)}'`,
          span,
        );
        return { kind: "error" };
      }
      // The plain form widens the LEFT operand when the count's type is
      // wider (`byte << i32` is an i32 shift, `i32 << i64` an i64 shift);
      // the count itself never widens. The compound form shifts in the
      // place's own width — the count converts, the place stays.
      if (!compound && leftExpr !== undefined) {
        const up = wideningTarget(leftType, rightType);
        if (up !== undefined) {
          this.noteRedundantWideningCast(leftExpr, up);
          this.recordWidening(leftExpr, leftType, up);
          return up;
        }
      }
      this.noteBinaryOperandCasts(op, leftExpr, rightExpr, leftType, rightType);
      return leftType;
    }

    if (op === "%") {
      if (!isIntLike(leftType) || !isIntLike(rightType)) {
        this.error(
          `operator '%' requires integer operands (i32, i64 or byte), found '${typeName(leftType)}' and '${typeName(rightType)}'`,
          span,
        );
        return { kind: "error" };
      }
    } else if (op === "+" && leftType.kind === "bytes") {
      // Bytes concatenation is refused by design, not unimplemented: a
      // `+` result would be a fresh buffer per call, while the blessed
      // spelling appends into a buffer the caller owns. The diagnostic
      // names it (pinned in the checker suite) and the compound form
      // shares it — `b += s` asks the same question.
      if (rightType.kind === "bytes") {
        this.error(
          "cannot concatenate two 'Bytes' values with '+'; append into one buffer with std/bytesio's extendFrom instead",
          span,
        );
      } else {
        this.error(
          `cannot use '+' on 'Bytes' and '${typeName(rightType)}'; extend a buffer with std/bytesio's extendFrom, append one byte with push`,
          span,
        );
      }
      return leftType;
    } else if (!isNumeric(leftType) || !isNumeric(rightType)) {
      this.error(
        `operator '${op}' requires numeric operands, found '${typeName(leftType)}' and '${typeName(rightType)}'`,
        span,
      );
      return { kind: "error" };
    }

    if (!typesEqual(leftType, rightType)) {
      // The lossless widening decides mixed widths: the narrower operand
      // converts (byte→i32→i64, byte→i64, f32→f64), the result is the wider
      // type. Int with float never mixes — no lattice edge exists, so the
      // refusal keeps the explicit-`as` law. The compound form never widens
      // its place: only the value may widen up into it.
      if (compound) {
        const up = rightExpr !== undefined ? wideningTarget(rightType, leftType) : undefined;
        if (up !== undefined) {
          this.noteRedundantWideningCast(rightExpr!, leftType);
          this.recordWidening(rightExpr!, rightType, up);
          return leftType;
        }
      } else {
        const upLeft = wideningTarget(leftType, rightType);
        if (upLeft !== undefined) {
          if (leftExpr !== undefined) {
            this.noteRedundantWideningCast(leftExpr, upLeft);
            this.recordWidening(leftExpr, leftType, upLeft);
          }
          return upLeft;
        }
        const upRight = wideningTarget(rightType, leftType);
        if (upRight !== undefined) {
          if (rightExpr !== undefined) {
            this.noteRedundantWideningCast(rightExpr, upRight);
            this.recordWidening(rightExpr, rightType, upRight);
          }
          return upRight;
        }
      }
      this.error(
        `mismatched operand types for '${op}': '${typeName(leftType)}' and '${typeName(rightType)}'${intFloatMixHint(leftType, rightType)}`,
        span,
      );
      return { kind: "error" };
    }
    this.noteBinaryOperandCasts(op, leftExpr, rightExpr, leftType, rightType);
    return leftType;
  }

  /**
   * Type rule for a compound assignment `place op= value`: the operands must be
   * compatible exactly as the corresponding binary operator requires. Numbers
   * accept every compound operator, strings accept only `+=`, and a user
   * struct/enum with the matching operator-trait impl lowers the statement to
   * that impl call (the result is assigned back to the place, mirroring
   * `x = x op y`). The compound form resolves by BOTH operands like the
   * binary form — `x *= 2.0` rides the scalar-`Rhs` impl when one is
   * registered — and the resolved impl answers the place's type (the trait
   * law pins every operator method's return to `Self`), so the write-back is
   * the place's own type whatever binding served the value.
   */
  checkCompoundAssign(stmt: AssignStmt, op: AssignOp, placeType: RhoType, valueType: RhoType, span: Span): void {
    if (op === "=" || placeType.kind === "error" || valueType.kind === "error") return;
    // A user struct/enum dispatches the compound form to the same operator
    // trait as the binary form: `x += y` needs `impl Add for T` and lowers to
    // the impl call with the result stored back.
    if (
      (placeType.kind === "struct" || placeType.kind === "enum" || isV128(placeType)) &&
      COMPOUND_BINARY_OP[op] !== undefined
    ) {
      const binaryOp = COMPOUND_BINARY_OP[op]!;
      const dispatch = BINARY_OPERATOR_TRAITS[binaryOp]!;
      const tName = typeName(placeType);
      const candidates = this.operatorImplCandidates(placeType, dispatch.trait);
      let sig: FnSignature | undefined;
      if (candidates.length <= 1) {
        // The one-impl law, unchanged: the impl's parameter type is the
        // value's law, the value unifies against it.
        sig = candidates.length === 1
          ? candidates[0]!.materialize(stmt.span) ?? this.resolveOperatorImpl(placeType, binaryOp, stmt.span)
          : this.resolveOperatorImpl(placeType, binaryOp, stmt.span);
        if (sig === undefined) {
          this.error(
            `type '${tName}' has no impl of '${dispatch.trait}'; 'x ${op} y' needs one`,
            stmt.span,
            "E0230",
          );
          return;
        }
        const rhsParam = sig.params[1];
        if (rhsParam !== undefined) {
          this.unify(valueType, rhsParam.type, span, `right operand of '${op}'`);
        }
        this.compoundAssignCalls.set(stmt, sig.name);
        return;
      }
      // The pair law: the value's type picks the impl — an exact explicit
      // binding beats the un-named `Self` binding — and the resolved impl
      // answers the place's type (every operator trait's method returns
      // `Self`), which is what the write-back needs.
      const explicitMatches = candidates.filter((c) => c.explicit && typesEqual(c.rhs, valueType));
      const selfMatches = candidates.filter((c) => !c.explicit && typesEqual(c.rhs, valueType));
      const matches = explicitMatches.length > 0 ? explicitMatches : selfMatches;
      if (matches.length === 0) {
        this.error(
          this.operatorPairRefusal(binaryOp, dispatch.trait, tName, valueType, candidates),
          stmt.span,
          "E0230",
        );
        return;
      }
      if (matches.length > 1) {
        const diag = this.error(
          `the operand pair ('${tName}', '${typeName(valueType)}') matches two impls of '${dispatch.trait}' for '${tName}' — '${matches[0]!.header}' and '${matches[1]!.header}' both bind 'Rhs' to '${typeName(valueType)}' for this instance, and the call cannot pick (equally specific) — give one a different right-hand type or remove one`,
          stmt.span,
          "E0207",
          { data: { fix: "remove-impl" } },
        );
        this.noteOn(diag, matches[1]!.span, "the second impl of the same binding sits here");
        return;
      }
      const chosen = matches[0]!;
      sig = chosen.materialize(stmt.span);
      if (sig === undefined || sig.traitName !== dispatch.trait) {
        return;
      }
      this.compoundAssignCalls.set(stmt, sig.name);
      return;
    }
    // The typed SIMD surface's compound form: `v += w` over a family place
    // is the binary operator's law with the place's own family — the value
    // must be the same family (shifts keep the i32 count), and the result
    // stores back into the place. Never widens: families have no lattice.
    const placeLanes = simdFamilyOf(placeType);
    if (placeLanes !== undefined) {
      const familyOp = COMPOUND_BINARY_OP[op];
      if (familyOp === undefined) return;
      this.checkSimdArithOperands(familyOp, placeLanes, valueType, span, "");
      return;
    }
    if (op === "+=" && placeType.kind === "prim" && placeType.name === "string") {
      // `+=` on a string place is a concatenation allocation; the real-time
      // proof reads this record at the statement site.
      this.stringConcatAssigns.add(stmt);
      // A char appends directly (the interpolation's scalar-append helper
      // takes it); a string rides the plain concat; anything else points at
      // the two spellings that work.
      const charRhs = valueType.kind === "prim" && valueType.name === "char";
      if (!typesEqual(valueType, placeType) && !charRhs) {
        this.error(
          `cannot concatenate 'string' and '${typeName(valueType)}' with '+='; embed the value in a string with "\${...}"`,
          span,
        );
      }
      return;
    }
    const binaryOp = COMPOUND_BINARY_OP[op];
    if (binaryOp === undefined) return;
    // The compound form never widens its place: only the value may widen up
    // into the place's own type (`i64v += i32v` widens the value; `b += i32v`
    // stays a refusal — the store back into the byte place would narrow).
    this.checkArithOperands(binaryOp, placeType, valueType, span, undefined, stmt.value, true);
  }

  /**
   * Resolve the operator-trait impl method providing `binaryOp` on `recv`
   * (a user struct/enum), or undefined when there is none. The lookup mirrors
   * `checkMethodCallExpr`: concrete impls through the method table, generic
   * impls materialized per instantiation. The method must belong to the
   * operator's trait — an inherent method of the same name does not satisfy
   * the operator, because the operator contract is the trait.
   */
  resolveOperatorImpl(recv: RhoType, binaryOp: BinaryOp, span: Span): FnSignature | undefined {
    const dispatch = BINARY_OPERATOR_TRAITS[binaryOp]!;
    const tName = typeName(recv);
    let sig = this.methods.get(tName)?.get(dispatch.method);
    if (sig === undefined && (recv.kind === "struct" || recv.kind === "enum")) {
      // The generic instantiation path is a no-op for concrete types; the
      // raw V128's impls register concretely and answered above.
      const r = recv as StructType | EnumType;
      sig = this.instantiateGenericMethod(r, dispatch.method, span);
      if (sig === undefined) {
        sig = this.instantiateGenericTraitMethod(r, dispatch.method, span, dispatch.trait);
      }
    }
    if (sig === undefined || sig.traitName !== dispatch.trait) return undefined;
    return sig;
  }

  /**
   * The binary operator trait's impls for `recv`, one candidate per `Rhs`
   * binding, resolved at the receiver's type. The enumeration never
   * materializes: a concrete entry answers from the registry, a template
   * entry resolves its written binding under the instance's bindings. The
   * pair match (`a op b` resolves by left and right) reads the candidates;
   * a single-candidate site keeps the expected-type pass byte-identical to
   * the one-impl law every existing program rides.
   */
  operatorImplCandidates(recv: RhoType, traitName: string): OperatorImplCandidate[] {
    if (!isBinaryOperatorTrait(traitName)) return [];
    // The registry reads a user struct/enum, or the raw V128 — the record's
    // widening (the vector has no builtin operators for an impl to shadow,
    // and its impls register concretely, keyed `V128` like a struct's). The
    // template leg below stays struct/enum: a raw vector has no generic
    // base, so the cast path never reads it.
    if (recv.kind !== "struct" && recv.kind !== "enum" && !isV128(recv)) return [];
    const tName = typeName(recv);
    const methodName = OPERATOR_TRAIT_SPECS.find((s) => s.trait === traitName)?.method ?? "";
    const out: OperatorImplCandidate[] = [];
    // The concrete impls: the registry's rows carry the resolved binding and
    // the registered key.
    const concrete = this.operatorRhsEntries.get(traitName)?.get(tName) ?? [];
    for (const entry of concrete) {
      if (entry.rhs === undefined) continue;
      const sig = entry.mangled !== undefined ? this.functions.get(entry.mangled) : undefined;
      out.push({
        rhs: entry.rhs,
        explicit: entry.explicit,
        ...(sig !== undefined ? { sig } : {}),
        ...(entry.mangled !== undefined ? { mangled: entry.mangled } : {}),
        header: entry.header,
        span: entry.span,
        materialize: () => (entry.mangled !== undefined ? this.functions.get(entry.mangled) : undefined),
      });
    }
    // The generic templates: the registry's rows keyed by the base name;
    // the written binding resolves at this instance.
    const base = recv.kind === "struct" || recv.kind === "enum" ? (recv as StructType | EnumType).def.genericBase : undefined;
    if (base !== undefined) {
      const templates = this.operatorRhsEntries.get(traitName)?.get(base) ?? [];
      for (const entry of templates) {
        const r = recv as StructType | EnumType;
        let rhs: RhoType = recv;
        if (entry.rhsExpr !== undefined) {
          const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
          const params = genericDecl?.typeParams ?? [];
          const prev = this.typeBindings;
          const bindings = new Map<string, RhoType>();
          (r.def.typeArgs ?? []).forEach((arg, i) => bindings.set(params[i] ?? `#${i}`, arg));
          this.typeBindings = bindings;
          try {
            const resolved = this.resolveTypeExpr(entry.rhsExpr);
            if (resolved.kind !== "error") rhs = resolved;
          } finally {
            this.typeBindings = prev;
          }
        }
        out.push({
          rhs,
          explicit: entry.explicit,
          header: entry.header,
          span: entry.span,
          materialize: (span: Span) => {
            // The template's binding, resolved at this instance (an un-named
            // template binds `Rhs` to the instance itself) — the `wantRhs`
            // the shared template lookup matches against.
            let wantRhs: RhoType = r;
            if (entry.rhsExpr !== undefined) {
              const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
              const params = genericDecl?.typeParams ?? [];
              const prev = this.typeBindings;
              const bindings = new Map<string, RhoType>();
              (r.def.typeArgs ?? []).forEach((arg, i) => bindings.set(params[i] ?? `#${i}`, arg));
              this.typeBindings = bindings;
              try {
                const resolved = this.resolveTypeExpr(entry.rhsExpr);
                if (resolved.kind === "error") return undefined;
                wantRhs = resolved;
              } finally {
                this.typeBindings = prev;
              }
            }
            return this.instantiateGenericTraitMethod(r, methodName, span, traitName, wantRhs);
          },
        });
      }
    }
    return out;
  }

  /**
   * The refusal when no impl of the trait accepts the operand pair: the
   * candidates' bindings are the pair's honest menu, each spelled the way
   * the impl header spells it.
   */
  operatorPairRefusal(
    op: BinaryOp,
    traitName: string,
    tName: string,
    rightType: RhoType,
    candidates: OperatorImplCandidate[],
  ): string {
    const bindings = candidates
      .map((c) => (c.explicit ? `'${typeName(c.rhs)}'` : `'Self' ('${typeName(c.rhs)}')`))
      .join(" and ");
    return `no impl of '${traitName}' for '${tName}' accepts the operand pair ('${tName}', '${typeName(rightType)}') — the operator resolves by both operand types, and the trait's impls for this type bind 'Rhs' to ${bindings}: make the right operand one of those types, or write 'impl ${traitName}[${typeName(rightType)}] for ${tName}' beside them`;
  }

  /**
   * The expected type a compound assignment's VALUE checks against, before
   * `checkCompoundAssign` resolves the impl: the place's `Rhs`-binding impl
   * spells it. A single impl answers its binding (the `Self`-binding impls
   * answer the place's own type — today's law unchanged); several impls
   * leave the value unchecked (the pair resolves by the value's own type);
   * no impl keeps the place's type so the refusal teaches unchanged.
   */
  compoundValueExpected(placeType: RhoType, op: AssignOp): RhoType | undefined {
    if (op === "<<=" || op === ">>=") return undefined;
    if (op === "=") return placeType;
    const binaryOp = COMPOUND_BINARY_OP[op];
    if (binaryOp === undefined) return placeType;
    if (placeType.kind !== "struct" && placeType.kind !== "enum" && !isV128(placeType)) return placeType;
    const dispatch = BINARY_OPERATOR_TRAITS[binaryOp]!;
    const candidates = this.operatorImplCandidates(placeType, dispatch.trait);
    if (candidates.length === 1) return candidates[0]!.rhs;
    if (candidates.length === 0) return placeType;
    return undefined;
  }

  /**
   * Dispatch a binary operator whose left operand is a user struct/enum (or
   * a tuple, for the structural walks) to the operator trait impl (`impl Add
   * for Vec2` for `+`, `impl Cmp for T` for the ordering operators). When no
   * user impl resolves for `Eq`/`Cmp` and the type's members all carry the
   * law, the compiler-provided structural walk is the impl, synthesized on
   * demand exactly as a Show printer is — a user impl declared anywhere in
   * the module registered before any body check, so it always wins.
   *
   * The pair law: `a op b` resolves by the left operand's type AND the right
   * operand's type — an exact `Rhs` binding beats the un-named `Self`
   * binding, and no accepting impl refuses naming the bindings the type's
   * impls make. A single-candidate site keeps the expected-type pass
   * (the right operand checks against the impl's parameter, literals and
   * struct literals infer exactly as they always have).
   */
  checkOperatorBinary(
    expr: BinaryExpr,
    leftType: RhoType,
    op: BinaryOp,
    _expected: RhoType | undefined,
  ): RhoType {
    const dispatch = BINARY_OPERATOR_TRAITS[op]!;
    const tName = typeName(leftType);
    const candidates = this.operatorImplCandidates(leftType, dispatch.trait);
    let sig: FnSignature | undefined;
    if (candidates.length === 0) {
      sig = this.resolveOperatorImpl(leftType, op, expr.span);
    } else if (candidates.length === 1) {
      sig = candidates[0]!.materialize(expr.span) ?? this.resolveOperatorImpl(leftType, op, expr.span);
    }
    if (
      sig === undefined &&
      candidates.length === 0 &&
      (leftType.kind === "struct" || leftType.kind === "enum") &&
      (dispatch.trait === "Eq" || dispatch.trait === "Cmp")
    ) {
      const r = leftType as StructType | EnumType;
      sig = dispatch.trait === "Eq" ? this.ensureEqDefault(r, expr.span) : this.ensureCmpDefault(r, expr.span);
    }
    if (sig === undefined && candidates.length <= 1) {
      this.error(this.operatorRefusal(op, dispatch.trait, tName, leftType, expr.span), expr.span, "E0230");
      this.checkExpr(expr.right, undefined);
      return { kind: "error" };
    }
    if (candidates.length <= 1) {
      // The one-impl law, unchanged: the right operand checks against the
      // impl's parameter type and unifies.
      const rhsParam = sig!.params[1];
      const rightType = this.checkExpr(expr.right, rhsParam?.type);
      if (rhsParam !== undefined) {
        this.unify(rightType, rhsParam.type, expr.right.span, `right operand of '${op}'`);
      }
      this.operatorCalls.set(expr, sig!.name);
      return sig!.returnType;
    }
    // The pair law: the right operand's type picks the impl — an exact
    // explicit binding beats the un-named `Self` binding.
    const rightType = this.checkExpr(expr.right, undefined);
    if (rightType.kind === "error") return { kind: "error" };
    const explicitMatches = candidates.filter((c) => c.explicit && typesEqual(c.rhs, rightType));
    const selfMatches = candidates.filter((c) => !c.explicit && typesEqual(c.rhs, rightType));
    const matches = explicitMatches.length > 0 ? explicitMatches : selfMatches;
    if (matches.length === 0) {
      this.error(
        this.operatorPairRefusal(op, dispatch.trait, tName, rightType, candidates),
        expr.span,
        "E0230",
      );
      return { kind: "error" };
    }
    if (matches.length > 1) {
      // Two impls whose bindings coincide for this pair (a written-vs-
      // instantiated coincidence the declaration-time structural compare
      // cannot see): the call cannot pick, and the coherence voice names
      // both headers.
      const diag = this.error(
        `the operand pair ('${tName}', '${typeName(rightType)}') matches two impls of '${dispatch.trait}' for '${tName}' — '${matches[0]!.header}' and '${matches[1]!.header}' both bind 'Rhs' to '${typeName(rightType)}' for this instance, and the call cannot pick (equally specific) — give one a different right-hand type or remove one`,
        expr.span,
        "E0207",
        { data: { fix: "remove-impl" } },
      );
      this.noteOn(diag, matches[1]!.span, "the second impl of the same binding sits here");
      return { kind: "error" };
    }
    const chosen = matches[0]!;
    sig = chosen.materialize(expr.span);
    if (sig === undefined || sig.traitName !== dispatch.trait) {
      return { kind: "error" };
    }
    this.operatorCalls.set(expr, sig.name);
    return sig.returnType;
  }

  /**
   * The refusal when neither a user impl nor a synthesized structural walk
   * carries the operator: the generic "write the impl" wording, or — when
   * the walk failed on a named member — the member the fix names. The
   * member refusal is the wording the item's law spells: a field (or enum
   * payload) of a type with no `Eq`/`Cmp` is why the owner's `==`/`<`
   * refuses, and the message says so with the member and its type. A user
   * impl remains the fix in every case: the impl defines the comparison and
   * may compare whatever it likes.
   */
  operatorRefusal(
    op: BinaryOp,
    trait: string,
    tName: string,
    leftType: RhoType,
    _span: Span,
  ): string {
    if (
      (trait !== "Eq" && trait !== "Cmp") ||
      (leftType.kind !== "struct" && leftType.kind !== "enum")
    ) {
      return `operator '${op}' is not defined for '${tName}'; write 'impl ${trait} for ${tName}'`;
    }
    // A packed-struct view carries neither == nor < — its own two words are
    // the borrowed window's address and offset, and comparing those is not
    // a value compare. The fields are the surface; say so.
    if ((leftType as StructType).kind === "struct" && (leftType as StructType).def.view !== undefined) {
      const viewName = (leftType as StructType).def.name;
      const elemName = ((leftType as StructType).def.view!.elem as { def?: { name?: string } }).def?.name ?? "the struct";
      return `operator '${op}' is not defined for a view: '${viewName}' is a borrowing window over bytes — its own words are an address and an offset, not a value; compare the fields you mean ('a.seq == b.seq') or copy them out of the window first (the '${elemName}' fields read and write in place)`;
    }
    const r = leftType as StructType | EnumType;
    const refusal = trait === "Eq" ? this.firstEqRefusal(r) : this.firstCmpRefusal(r);
    if (refusal === undefined) {
      return `operator '${op}' is not defined for '${tName}'; write 'impl ${trait} for ${tName}'`;
    }
    const law = trait === "Eq" ? "equality" : "ordering";
    const memberDesc = refusal.variant
      ? `the payload of variant '${refusal.member}' of type '${typeName(refusal.memberType)}'`
      : `field '${refusal.member}' of type '${typeName(refusal.memberType)}'`;
    const stringHint =
      trait === "Cmp" && refusal.memberType.kind === "prim" && refusal.memberType.name === "string"
        ? ` — strings order with 'text.compare(a, b)' (import "std/text")`
        : "";
    return `operator '${op}' is not defined for '${tName}': ${memberDesc} does not support ${law}, so no '${trait}' is synthesized — write 'impl ${trait} for ${tName}' to define the comparison${stringHint}`;
  }

  checkUnaryExpr(expr: UnaryExpr, expected: RhoType | undefined): RhoType {
    if (expr.op === "-") {
      const operandType = this.checkExpr(expr.operand, expected);
      if (operandType.kind === "error") return operandType;
      // Unary minus on a user type dispatches to `impl Neg for T`. The raw
      // V128 joins it (the record's widening): no builtin vector neg
      // exists — the family prims' neg law answers below at its own path.
      if (isV128(operandType)) {
        const tName = typeName(operandType);
        const sig = this.methods.get(tName)?.get("neg");
        if (sig === undefined || sig.traitName !== "Neg") {
          this.error(
            `cannot negate '${tName}'; write 'impl Neg for ${tName}' to use unary '-'`,
            expr.span,
            "E0230",
          );
          return { kind: "error" };
        }
        this.operatorCalls.set(expr, sig.name);
        return sig.returnType;
      }
      if (operandType.kind === "struct" || operandType.kind === "enum") {
        const tName = typeName(operandType);
        let sig = this.methods.get(tName)?.get("neg");
        if (sig === undefined) {
          sig = this.instantiateGenericMethod(operandType, "neg", expr.span);
          if (sig === undefined) {
            sig = this.instantiateGenericTraitMethod(operandType, "neg", expr.span);
          }
        }
        if (sig === undefined || sig.traitName !== "Neg") {
          this.error(
            `cannot negate '${tName}'; write 'impl Neg for ${tName}' to use unary '-'`,
            expr.span,
            "E0230",
          );
          return { kind: "error" };
        }
        this.operatorCalls.set(expr, sig.name);
        return sig.returnType;
      }
      // The float families carry the per-lane neg (one 0xFD instruction,
      // the scalar law per lane); the integer families have no lane neg
      // instruction (the wasm set has none) — the refusal names the
      // splat-and-subtract spelling. The feature gate reads the family
      // first: a simd-off build refuses the operator spelling (E0300)
      // before any per-family shape question.
      const negLanes = simdFamilyOf(operandType);
      if (negLanes !== undefined) {
        if (this.simdDisabled) {
          this.error(
            `SIMD operator '-' on '${typeName(operandType)}' is disabled by this build (the 'simd' feature is off) — a build whose [build] 'features' list omits 'simd' rejects every SIMD builtin call; drop the call, or add 'simd' to the build's features`,
            expr.span,
            "E0300",
            {
              help: "the [build].features list lives in rho.toml ([build] features = [\"simd\"]), a profile's features key, or the host's EmitOptions",
            },
          );
          return { kind: "error" };
        }
        if (negLanes !== "f32x4" && negLanes !== "f64x2") {
          const surface = negLanes === "i32x4" ? "I32x4" : negLanes === "i64x2" ? "I64x2" : negLanes === "i16x8" ? "I16x8" : "I8x16";
          this.error(
            `cannot negate '${typeName(operandType)}': the wasm SIMD set has no integer lane neg — spell '${surface}.splat(0).sub(v)'`,
            expr.span,
            "E0230",
          );
          return { kind: "error" };
        }
        return operandType;
      }
      if (!isNumeric(operandType)) {
        this.error(
          `cannot negate value of type '${typeName(operandType)}'`,
          expr.span,
        );
        return { kind: "error" };
      }
      return operandType;
    }
    // '!'
    const operandType = this.checkExpr(expr.operand, this.ctx.bool);
    if (operandType.kind === "error") return operandType;
    return this.unify(operandType, this.ctx.bool, expr.operand.span, "operand of '!'");
  }

  checkBinaryExpr(expr: BinaryExpr, expected: RhoType | undefined): RhoType {
    const op = expr.op;
    const resultSpan = expr.span;

    if (op === "&&" || op === "||") {
      const leftType = this.checkExpr(expr.left, this.ctx.bool);
      const rightType = this.checkExpr(expr.right, this.ctx.bool);
      this.unify(leftType, this.ctx.bool, expr.left.span, `left operand of '${op}'`);
      this.unify(rightType, this.ctx.bool, expr.right.span, `right operand of '${op}'`);
      return this.ctx.bool;
    }

    if (op === "==" || op === "!=") {
      const leftType = this.checkExpr(expr.left, undefined);
      const rightType = this.checkExpr(expr.right, leftType);
      if (leftType.kind === "error" || rightType.kind === "error") {
        return this.ctx.bool;
      }
      // The SIMD vectors' compare MASKS stay methods: rho's `==` answers
      // `bool`, and the compare instructions answer the family's lane mask
      // (all-ones / all-zeros per lane), which is not one. The refusal
      // names the mask methods — the all-lanes `==` bool (mask +
      // all-true) is a distinct semantic, deferred with its own pin if a
      // use asks for it.
      if (isVecValue(leftType) || isVecValue(rightType)) {
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}': a SIMD compare answers the family's lane mask, not bool — the masks are the methods ('a.eq(b)', 'a.lt(b)', ...), and 'a.select(b, mask)' blends through one`,
          resultSpan,
          "E0230",
        );
        return { kind: "error" };
      }
      if (leftType.kind === "fn" || rightType.kind === "fn") {
        this.error("function values cannot be compared", resultSpan);
        return { kind: "error" };
      }
      // Tuple structural equality: same tuple type, every element type itself
      // supporting == — the builtin element walk (primitives except unit, and
      // nested tuples) when it can answer, the structural impl walk (each
      // struct/enum element dispatching through its own impl, synthesized on
      // demand) when an element carries `Eq` that way. Neither: the element
      // wording names the offender.
      if (leftType.kind === "struct" && leftType.def.isTuple) {
        if (!typesEqual(rightType, leftType)) {
          this.error(
            `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
            resultSpan,
          );
          return { kind: "error" };
        }
        const unsupported = firstUnsupportedTupleElem(leftType.def);
        if (unsupported !== undefined) {
          if (this.ensureEqDefault(leftType, resultSpan) === undefined) {
            this.error(
              `cannot compare '${typeName(leftType)}' with '${op}': element type '${typeName(unsupported)}' does not support equality`,
              resultSpan,
            );
            return { kind: "error" };
          }
          return this.checkOperatorBinary(expr, leftType, op, expected);
        }
        return this.ctx.bool;
      }
      // Builtin collection equality: `Array[T]`, `[T; N]`, `Bytes` and
      // `Slice[T]` compare structurally — element-wise for the arrays and the
      // views (a slice pair compares their WINDOWS: length gate, then the
      // elements each view names), bytewise for Bytes — under the same
      // element law the tuple comparison spells. Same type both sides; an
      // element type that itself does not support `==` refuses with the tuple
      // wording's voice, user impls included (the lowerer reads
      // `collectionEqs` to emit the expansion).
      if (
        leftType.kind === "array" ||
        leftType.kind === "bytes" ||
        isSlice(leftType) ||
        (leftType.kind === "struct" && leftType.def.fixArray !== undefined)
      ) {
        if (!typesEqual(rightType, leftType)) {
          this.error(
            `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
            resultSpan,
          );
          return { kind: "error" };
        }
        const unsupported = firstUnsupportedEqElem(leftType);
        if (unsupported !== undefined) {
          this.error(
            `cannot compare '${typeName(leftType)}' with '${op}': element type '${typeName(unsupported)}' does not support equality`,
            resultSpan,
          );
          return { kind: "error" };
        }
        this.collectionEqs.set(expr, leftType);
        return this.ctx.bool;
      }
      // User-type equality dispatches to `impl Eq for T` like any operator.
      if (leftType.kind === "struct" || leftType.kind === "enum") {
        return this.checkOperatorBinary(expr, leftType, op, expected);
      }
      if (!typesEqual(leftType, rightType)) {
        // Mixed numeric widths compare through the lossless widening: the
        // narrower side converts (byte+i32 -> i32, i32+i64 -> i64,
        // byte+i64 -> i64, f32+f64 -> f64). No other mismatch compares —
        // int with float never mixes implicitly.
        const upLeft = isNumeric(leftType) && isNumeric(rightType) ? wideningTarget(leftType, rightType) : undefined;
        if (upLeft !== undefined) {
          this.noteRedundantWideningCast(expr.left, upLeft);
          this.recordWidening(expr.left, leftType, upLeft);
          return this.ctx.bool;
        }
        const upRight = isNumeric(leftType) && isNumeric(rightType) ? wideningTarget(rightType, leftType) : undefined;
        if (upRight !== undefined) {
          this.noteRedundantWideningCast(expr.right, upRight);
          this.recordWidening(expr.right, rightType, upRight);
          return this.ctx.bool;
        }
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
          resultSpan,
        );
        return { kind: "error" };
      }
      this.noteBinaryOperandCasts(op, expr.left, expr.right, leftType, rightType);
      if (!(isNumeric(leftType) || leftType.kind === "prim")) {
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
          resultSpan,
        );
        return { kind: "error" };
      }
      if (leftType.kind === "prim" && leftType.name === "unit") {
        this.error("cannot compare unit values", resultSpan);
        return { kind: "error" };
      }
      return this.ctx.bool;
    }

    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      const leftType = this.checkExpr(expr.left, undefined);
      const rightType = this.checkExpr(expr.right, leftType);
      if (leftType.kind === "error" || rightType.kind === "error") {
        return this.ctx.bool;
      }
      // The SIMD vectors order through their mask methods too: the lane
      // mask is not bool, and the signed/unsigned pair the integer
      // families carry (ltS/ltU) is a method choice, not an operator one.
      if (isVecValue(leftType) || isVecValue(rightType)) {
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}': a SIMD compare answers the family's lane mask, not bool — the ordering masks are the methods ('a.ltS(b)'/'a.ltU(b)' on the integer families, 'a.lt(b)' on the floats)`,
          resultSpan,
          "E0230",
        );
        return { kind: "error" };
      }
      // User-type ordering dispatches to `impl Cmp for T`: `a < b` compares
      // `a.cmp(b)` against zero. A tuple with no user impl orders through the
      // synthesized structural walk (elements pairwise, lexicographic) when
      // every element carries `Cmp`; otherwise it falls through to the plain
      // rejection below.
      if (
        leftType.kind === "enum" ||
        (leftType.kind === "struct" && !leftType.def.isTuple) ||
        (leftType.kind === "struct" &&
          leftType.def.isTuple &&
          (this.methods.get(typeName(leftType))?.get("cmp") !== undefined ||
            this.canCmp(leftType, new Set())))
      ) {
        const res = this.checkOperatorBinary(expr, leftType, op, expected);
        // The Cmp trait's method returns i32; the ordering operators read
        // only its sign, and the expression's type is bool.
        return res.kind === "error" ? { kind: "error" } : this.ctx.bool;
      }
      // Builtin Bytes ordering: lexicographic by unsigned byte, the shorter
      // operand ordering first on a prefix tie — the standard byte-string
      // order, the content law `==` spells bytewise extended to a total
      // order. Same type both sides; the lowerer reads `collectionCmps` to
      // emit the three-way compare and read its sign. Arrays and tuples
      // stay equality-only: they fall through to the plain rejection.
      if (leftType.kind === "bytes") {
        if (!typesEqual(rightType, leftType)) {
          this.error(
            `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'`,
            resultSpan,
          );
          return { kind: "error" };
        }
        this.collectionCmps.set(expr, leftType);
        return this.ctx.bool;
      }
      const comparable =
        (isNumeric(leftType) && isNumeric(rightType)) ||
        (leftType.kind === "prim" &&
          rightType.kind === "prim" &&
          leftType.name === "char" &&
          rightType.name === "char");
      if (!comparable || !typesEqual(leftType, rightType)) {
        // Mixed numeric widths order through the lossless widening: the
        // narrower side converts, the comparison runs at the wider width.
        // No other mismatch orders — int with float never mixes implicitly.
        const upLeft =
          comparable && !typesEqual(leftType, rightType)
            ? wideningTarget(leftType, rightType)
            : undefined;
        if (upLeft !== undefined) {
          this.noteRedundantWideningCast(expr.left, upLeft);
          this.recordWidening(expr.left, leftType, upLeft);
          return this.ctx.bool;
        }
        const upRight =
          comparable && !typesEqual(leftType, rightType)
            ? wideningTarget(rightType, leftType)
            : undefined;
        if (upRight !== undefined) {
          this.noteRedundantWideningCast(expr.right, upRight);
          this.recordWidening(expr.right, rightType, upRight);
          return this.ctx.bool;
        }
        // The Rust reflex `name < name` is refused (Rust's law too), so the
        // string-string refusal names the std answer instead of leaving the
        // newcomer at `text.compare`'s door unhinted — the survey's W-7
        // wording, appended only where the hint is true.
        const stringHint =
          leftType.kind === "prim" &&
          leftType.name === "string" &&
          rightType.kind === "prim" &&
          rightType.name === "string"
            ? " — use 'text.compare(a, b)' (import \"std/text\") for string ordering"
            : "";
        this.error(
          `cannot compare values of type '${typeName(leftType)}' and '${typeName(rightType)}' with '${op}'${stringHint}`,
          resultSpan,
        );
        return { kind: "error" };
      }
      this.noteBinaryOperandCasts(op, expr.left, expr.right, leftType, rightType);
      return this.ctx.bool;
    }

    // Arithmetic and bitwise: + - * / % & | ^ << >>
    const passExpected = expected !== undefined && isNumeric(expected) ? expected : undefined;
    const leftType = this.checkExpr(expr.left, passExpected);
    // A user struct/enum receiver dispatches the operator to its impl at
    // compile time (monomorphized, exactly like a trait-method call). The
    // raw V128 joins the same dispatch — its impls ARE the operator surface
    // (no builtin vector arithmetic exists to shadow; the family-typed
    // primitives answered above at their own builtin paths).
    if (leftType.kind === "struct" || leftType.kind === "enum" || isV128(leftType)) {
      return this.checkOperatorBinary(expr, leftType, op, expected);
    }
    if (op === "+" && leftType.kind === "prim" && leftType.name === "string") {
      // Concatenation
      const rightType = this.checkExpr(expr.right, this.ctx.string);
      if (rightType.kind !== "error" && !typesEqual(rightType, this.ctx.string)) {
        this.error(
          rightType.kind === "prim" && rightType.name === "char"
            ? `cannot concatenate 'string' and 'char' with '+'; append with 's += c' or embed the value in a string with "\${...}"`
            : `cannot concatenate 'string' and '${typeName(rightType)}' with '+'; embed the value in a string with "\${...}"`,
          expr.right.span,
        );
      }
      return this.ctx.string;
    }
    // The typed SIMD surface: the receiver's family carries the builtin
    // operators (SIMD_FAMILY_OPERATORS). Both operands one family, the
    // shift count an i32 operand, the result the family's own type; the
    // lowering derives the same family op from (operator, family), so the
    // emitted instructions are the method spelling's.
    const leftLanes = simdFamilyOf(leftType);
    if (leftLanes !== undefined) {
      const simdRight =
        op === "<<" || op === ">>"
          ? this.checkExpr(expr.right, this.ctx.i32)
          : this.checkExpr(expr.right, leftType);
      if (simdRight.kind === "error") return { kind: "error" };
      this.checkSimdArithOperands(op, leftLanes, simdRight, resultSpan, "");
      return this.ctx.simd(leftLanes);
    }

    // A shift count is not coerced to the left operand's type: any int type is
    // accepted, so integer literals stay i32 even next to an i64 left operand.
    const rightType =
      op === "<<" || op === ">>"
        ? this.checkExpr(expr.right, this.ctx.i32)
        : this.checkExpr(expr.right, leftType);
    if (leftType.kind === "error" || rightType.kind === "error") {
      return leftType.kind === "error" ? leftType : rightType;
    }

    return this.checkArithOperands(op, leftType, rightType, resultSpan, expr.left, expr.right);
  }

};
}
