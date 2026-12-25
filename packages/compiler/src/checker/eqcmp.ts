// The type checker, the synthesized structural Eq and Cmp impls — Checker members on the Show precedent.

import {
  BinaryExpr,
  Expr,
  FnDecl,
  MatchArm,
  Param,
  Pattern,
  TypeExpr,
} from "../ast.js";
import { Span } from "../span.js";
import {
  EnumType,
  FnSignature,
  RhoType,
  StructType,
  isNumeric,
  isVecValue,
  typeName,
} from "../types.js";
import { Checker, CheckerCtor } from "./core.js";
import {
  jArm,
  jBlock,
  jField,
  jIdentPat,
  jIf,
  jInt,
  jMatch,
  jVariantPat,
  showZeroSpan,
} from "./synth.js";

export function WithEqCmp<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Whether `type` carries an equality the `==`/`!=` operators can dispatch:
   * a user `impl Eq` (registered, or — for a generic type — declared over
   * the generic base), or — with none — the structural law itself: every
   * member (field, payload, element) equality-carrying in turn. The
   * `visiting` set breaks self-referential shapes (`struct Node { next:
   * Option[Node] }`): a type already being decided counts as carrying the
   * impl, and the body synthesized for it resolves its nested needs by name.
   * The break is safe because a runtime reference cycle needs a weak
   * reference, and `Weak` members refuse the walk outright — so a type this
   * walk accepts can never hold a value whose comparison fails to
   * terminate.
   */
  canEq(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return type.name !== "unit" && !isVecValue(type);
    if (type.kind === "bytes") return true;
    if (type.kind === "array") return this.canEq(type.elem, visiting);
    if (type.kind === "map" || type.kind === "set") return false;
    if (type.kind === "weak" || type.kind === "fn" || type.kind === "dyn" || type.kind === "error") {
      return false;
    }
    if (type.kind !== "struct" && type.kind !== "enum") return false;
    const tName = typeName(type);
    const impl = this.methods.get(tName)?.get("eq");
    if (impl !== undefined && impl.traitName === "Eq" && !this.eqDefaults.has(tName)) return true;
    const base = type.def.genericBase;
    if (base !== undefined && this.genericTraitImpls.get(base)?.has("Eq")) return true;
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      if (type.def.view !== undefined) {
        // A packed-struct view orders and equals NOWHERE: its own two words
        // are an address and an offset, not a value — the honest compare is
        // the fields' compare, which the user spells field by field.
        ok = false;
      } else if (type.def.fixArray !== undefined) {
        ok = this.canEq(type.def.fixArray.elem, visiting);
      } else if (type.def.slice !== undefined) {
        // A slice compares as its window (the builtin `==` walk), under the
        // element law.
        ok = this.canEq(type.def.slice.elem, visiting);
      } else {
        ok = type.def.fields.every((f) => this.canEq(f.type, visiting));
      }
    } else {
      ok = type.def.variants.every((v) => v.payloads.every((p) => this.canEq(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * Whether `type` carries an ordering the `<`-family operators can
   * dispatch: a user `impl Cmp`, or the structural law — every member
   * ordering-carrying in turn. The member law is stricter than `canEq`'s:
   * the collections, fixed arrays, slices and tuples order nowhere (`==`
   * walks them, `<` does not — the statements section spells the boundary),
   * strings order with `text.compare` rather than an operator, and `bool`
   * orders nowhere. A type can carry `Eq` without `Cmp` (`struct Log {
   * lines: Array[string] }`); never the reverse — every ordering leaf is an
   * equality leaf too.
   */
  canCmp(type: RhoType, visiting: Set<string>): boolean {
    if (type.kind === "prim") return isNumeric(type) || type.name === "char";
    if (type.kind === "bytes") return true;
    if (type.kind !== "struct" && type.kind !== "enum") return false;
    if (
      type.kind === "struct" &&
      (type.def.fixArray !== undefined || type.def.slice !== undefined || type.def.view !== undefined)
    ) {
      return false;
    }
    const tName = typeName(type);
    const impl = this.methods.get(tName)?.get("cmp");
    if (impl !== undefined && impl.traitName === "Cmp" && !this.cmpDefaults.has(tName)) return true;
    const base = type.def.genericBase;
    if (base !== undefined && this.genericTraitImpls.get(base)?.has("Cmp")) return true;
    if (visiting.has(tName)) return true; // break the recursion; bodies resolve by name
    visiting.add(tName);
    let ok: boolean;
    if (type.kind === "struct") {
      ok = type.def.fields.every((f) => this.canCmp(f.type, visiting));
    } else {
      ok = type.def.variants.every((v) => v.payloads.every((p) => this.canCmp(p, visiting)));
    }
    visiting.delete(tName);
    return ok;
  }

  /**
   * The first member of `type` (a struct or enum the caller already knows is
   * not equality-carrying) whose type refuses the walk — the member a
   * diagnostic names. `member` is the field's name; for an enum payload it
   * is the owning variant's name (payloads have no names of their own).
   */
  firstEqRefusal(type: StructType | EnumType): { member: string; memberType: RhoType; variant: boolean } | undefined {
    if (type.kind === "struct") {
      // A fixed array or slice is a collection, not a member-named shape:
      // its refusal is the element wording at the compare site (or the
      // generic operator refusal), never a field name.
      if (type.def.fixArray !== undefined || type.def.slice !== undefined) return undefined;
      for (const f of type.def.fields) {
        if (!this.canEq(f.type, new Set())) {
          return { member: f.name, memberType: f.type, variant: false };
        }
      }
      return undefined;
    }
    for (const v of type.def.variants) {
      for (const p of v.payloads) {
        if (!this.canEq(p, new Set())) {
          return { member: v.name, memberType: p, variant: true };
        }
      }
    }
    return undefined;
  }

  /** The `firstEqRefusal` twin over the ordering law. */
  firstCmpRefusal(type: StructType | EnumType): { member: string; memberType: RhoType; variant: boolean } | undefined {
    if (type.kind === "struct") {
      // Fixed arrays, slices and tuples keep the generic operator refusal:
      // they are not member-named shapes, and the statements section spells
      // their ordering boundary as a law of the shape, not of a member.
      if (type.def.fixArray !== undefined || type.def.slice !== undefined || type.def.isTuple) {
        return undefined;
      }
      for (const f of type.def.fields) {
        if (!this.canCmp(f.type, new Set())) {
          return { member: f.name, memberType: f.type, variant: false };
        }
      }
      return undefined;
    }
    for (const v of type.def.variants) {
      for (const p of v.payloads) {
        if (!this.canCmp(p, new Set())) {
          return { member: v.name, memberType: p, variant: true };
        }
      }
    }
    return undefined;
  }

  /**
   * The compiler-provided `Eq` impl for `type`, synthesized on demand: the
   * structural walk exists only once the program compares the type (a
   * `==`/`!=` site), so a module that never compares it pays nothing (the
   * size law, the Show precedent). The synthesized `T__eq` registers exactly
   * where a user impl registers — the method table, the trait-impl registry
   * (so `T: Eq` bounds see it), the function order — and its body is
   * ordinary checked rho, so a user impl declared anywhere in the module
   * simply wins (impls register before any body checks; the synthesis only
   * fills a gap). The synthesized walk spells member-wise `==`, so nested
   * composites dispatch through their own impls (user first, synthesized
   * materialized on demand during this body's check).
   *
   * Returns undefined (no default) past the runaway name guard or when a
   * member refuses the walk — the caller turns the refusal into the
   * member-naming diagnostic.
   */
  ensureEqDefault(type: RhoType, span: Span): FnSignature | undefined {
    if (type.kind !== "struct" && type.kind !== "enum") return undefined;
    const tName = typeName(type);
    const mangled = `${tName}__eq`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canEq(type, new Set())) return undefined;
    const decl = this.buildEqDecl(type, mangled);
    if (decl === undefined) return undefined;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [
        { name: "self", type, nameSpan: decl.nameSpan },
        { name: "other", type, nameSpan: decl.nameSpan },
      ],
      returnType: this.ctx.bool,
      declSpan: decl.span,
    };
    sig.traitName = "Eq";
    // Register everywhere a user impl registers, BEFORE the body is queued:
    // the body's own member compares may need this very impl back (recursion).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("eq", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get("Eq") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set("Eq", byType);
    this.eqDefaults.add(tName);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * The compiler-provided `Cmp` impl for `type`, the `ensureEqDefault` twin
   * over the ordering law: a lexicographic walk in declaration order —
   * fields (or tuple elements) compared pairwise, the first unequal pair
   * deciding; enums by tag (the declaration order) then payload. The
   * synthesized `T__cmp` answers the trait's i32 sign exactly as a user
   * impl must, and registers where a user impl registers.
   */
  ensureCmpDefault(type: RhoType, span: Span): FnSignature | undefined {
    if (type.kind !== "struct" && type.kind !== "enum") return undefined;
    const tName = typeName(type);
    const mangled = `${tName}__cmp`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    if (!this.canCmp(type, new Set())) return undefined;
    const decl = this.buildCmpDecl(type, mangled);
    if (decl === undefined) return undefined;
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params: [
        { name: "self", type, nameSpan: decl.nameSpan },
        { name: "other", type, nameSpan: decl.nameSpan },
      ],
      returnType: this.ctx.i32,
      declSpan: decl.span,
    };
    sig.traitName = "Cmp";
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set("cmp", sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get("Cmp") ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set("Cmp", byType);
    this.cmpDefaults.add(tName);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /** A synthesized walk's parameter expression of `type`. */
  eqWalkParam(type: RhoType, name: string): Param {
    return {
      name,
      nameSpan: showZeroSpan(),
      type: this.eqTypeExprFor(type),
      isSelf: name === "self",
      span: showZeroSpan(),
    };
  }

  /** `fn NAME(self: T, other: T) -> RET { TAIL }` — the walk declaration shell. */
  eqWalkDecl(name: string, type: RhoType, ret: "bool" | "i32", tail: Expr): FnDecl {
    const z = showZeroSpan();
    return {
      kind: "FnDecl",
      isPub: false,
      name,
      nameSpan: z,
      params: [this.eqWalkParam(type, "self"), this.eqWalkParam(type, "other")],
      returnType: { kind: "NamedType", name: ret, typeArgs: [], span: z },
      body: jBlock([], tail),
      span: z,
    };
  }

  /** `A == B` — one member pair's equality. */
  eqBin(a: Expr, b: Expr): Expr {
    const z = showZeroSpan();
    return { kind: "BinaryExpr", op: "==", left: a, right: b, span: z };
  }

  /** `A < B` — one member pair's ordering. */
  ltBin(a: Expr, b: Expr): Expr {
    const z = showZeroSpan();
    return { kind: "BinaryExpr", op: "<", left: a, right: b, span: z };
  }

  /** `A && B` — the equality chain's join. */
  andBin(a: Expr, b: Expr): Expr {
    const z = showZeroSpan();
    return { kind: "BinaryExpr", op: "&&", left: a, right: b, span: z };
  }

  /**
   * One lexicographic step: `if A < B { -1 } else if B < A { 1 } else {
   * REST }` — the sign of the pair, REST carrying the remaining members.
   * The `<` is the ordinary operator: builtin for the ordering leaves
   * (numerics, char, Bytes), the trait dispatch for a composite member —
   * the body checker resolves each exactly as source-written operators do.
   */
  cmpStep(a: Expr, b: Expr, rest: Expr): Expr {
    const z = showZeroSpan();
    const neg1: Expr = { kind: "IntLitExpr", raw: "-1", value: -1n, span: z };
    return jIf(
      this.ltBin(a, b),
      jBlock([], neg1),
      jBlock([], jIf(this.ltBin(b, a), jBlock([], jInt(1)), jBlock([], rest))),
    );
  }

  /** The lexicographic chain over one member list, `0` at the end. */
  cmpChain(members: [Expr, Expr][]): Expr {
    let rest: Expr = jInt(0);
    for (let i = members.length - 1; i >= 0; i--) {
      rest = this.cmpStep(members[i]![0], members[i]![1], rest);
    }
    return rest;
  }

  /** The `==` chain over one member list, `true` for the empty struct. */
  eqChain(pairs: [Expr, Expr][]): Expr {
    if (pairs.length === 0) {
      return { kind: "BoolLitExpr", value: true, span: showZeroSpan() };
    }
    return pairs.map(([a, b]) => this.eqBin(a, b)).reduce((l, r) => this.andBin(l, r));
  }

  /** The synthesized `==` declaration for one struct (tuple included) or enum type. */
  buildEqDecl(type: StructType | EnumType, mangled: string): FnDecl {
    const self = { kind: "IdentExpr" as const, name: "self", span: showZeroSpan() };
    const other = { kind: "IdentExpr" as const, name: "other", span: showZeroSpan() };
    if (type.kind === "struct") {
      const pairs: [Expr, Expr][] = type.def.fields.map((f) => [
        jField(self, f.name),
        jField(other, f.name),
      ]);
      return this.eqWalkDecl(mangled, type, "bool", this.eqChain(pairs));
    }
    return this.eqWalkDecl(mangled, type, "bool", this.enumEqTail(type, self, other));
  }

  /** The synthesized `<`-family declaration for one struct (tuple included) or enum type. */
  buildCmpDecl(type: StructType | EnumType, mangled: string): FnDecl {
    const self = { kind: "IdentExpr" as const, name: "self", span: showZeroSpan() };
    const other = { kind: "IdentExpr" as const, name: "other", span: showZeroSpan() };
    if (type.kind === "struct") {
      const pairs: [Expr, Expr][] = type.def.fields.map((f) => [
        jField(self, f.name),
        jField(other, f.name),
      ]);
      return this.eqWalkDecl(mangled, type, "i32", this.cmpChain(pairs));
    }
    return this.eqWalkDecl(mangled, type, "i32", this.enumCmpTail(type, self, other));
  }

  /**
   * The enum `==` walk's tail: both sides matched variant against variant —
   * equal variants compare payloads pairwise with `==` (each composite
   * payload dispatching through its own impl), differing variants answer
   * false, payload-less arms answer true.
   */
  enumEqTail(type: EnumType, self: Expr, other: Expr): Expr {
    const def = type.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant) => {
      const pattern: Pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const innerArms: MatchArm[] = def.variants.map((inner) => {
        const innerPattern: Pattern = jVariantPat(
          base,
          inner.name,
          inner.payloads.map((_p, pi) => jIdentPat(`b${pi}`)),
        );
        let body: Expr;
        if (inner.name !== variant.name) {
          body = { kind: "BoolLitExpr", value: false, span: showZeroSpan() };
        } else if (variant.payloads.length === 0) {
          body = { kind: "BoolLitExpr", value: true, span: showZeroSpan() };
        } else {
          body = this.eqChain(
            variant.payloads.map((_p, pi): [Expr, Expr] => [
              { kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() },
              { kind: "IdentExpr", name: `b${pi}`, span: showZeroSpan() },
            ]),
          );
        }
        return jArm(innerPattern, body);
      });
      return jArm(pattern, jMatch(other, innerArms));
    });
    return jMatch(self, arms);
  }

  /**
   * The enum `<`-family walk's tail: both sides matched, the tags (the
   * declaration order) deciding first — `self`'s earlier tag answers -1,
   * later 1 — and equal tags comparing payloads lexicographically.
   */
  enumCmpTail(type: EnumType, self: Expr, other: Expr): Expr {
    const def = type.def;
    const base = def.genericBase ?? def.name;
    const arms: MatchArm[] = def.variants.map((variant, vi) => {
      const pattern: Pattern = jVariantPat(
        base,
        variant.name,
        variant.payloads.map((_p, pi) => jIdentPat(`a${pi}`)),
      );
      const innerArms: MatchArm[] = def.variants.map((inner, ii) => {
        const innerPattern: Pattern = jVariantPat(
          base,
          inner.name,
          inner.payloads.map((_p, pi) => jIdentPat(`b${pi}`)),
        );
        let body: Expr;
        if (ii < vi) {
          body = jInt(1); // other's tag is earlier: self orders after
        } else if (ii > vi) {
          const neg1: Expr = { kind: "IntLitExpr", raw: "-1", value: -1n, span: showZeroSpan() };
          body = neg1; // other's tag is later: self orders before
        } else {
          body = this.cmpChain(
            variant.payloads.map((_p, pi): [Expr, Expr] => [
              { kind: "IdentExpr", name: `a${pi}`, span: showZeroSpan() },
              { kind: "IdentExpr", name: `b${pi}`, span: showZeroSpan() },
            ]),
          );
        }
        return jArm(innerPattern, body);
      });
      return jArm(pattern, jMatch(other, innerArms));
    });
    return jMatch(self, arms);
  }

  /**
   * The writable type expression resolving to `type` for a synthesized
   * walk's parameter: `typeExprFor`'s law with the generic-instance
   * extension the key walks spell — a monomorphized struct or enum spells
   * its base name with the concrete arguments (`Pair[i32, string]`), the
   * way the surface writes it, because the instantiation's own `name` is a
   * cache key, not a form a type expression spells.
   */
  eqTypeExprFor(type: RhoType): TypeExpr {
    if ((type.kind === "struct" || type.kind === "enum") && type.def.genericBase !== undefined) {
      return {
        kind: "NamedType",
        name: type.def.genericBase,
        typeArgs: (type.def.typeArgs ?? []).map((a) => this.eqTypeExprFor(a)),
        span: showZeroSpan(),
      };
    }
    return this.typeExprFor(type);
  }
};
}
