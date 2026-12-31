// The checker, associated types and consts: a trait's associated members
// (`type Item;`, `const CAP: i32;`), the impl's binding of each (`type Item =
// i32;`, `const CAP: i32 = 64;`), the projection that reads a binding through
// a bounded type parameter or through `Self` (`T.Item`, `Self.Item`), and the
// bound constraint that pins a binding at the use sites (`T:
// Iter[Item = i32]`).

import {
  AssocConstraint,
  AssocTypeDecl,
  ImplDecl,
  PathExpr,
  TraitDecl,
  TypeExpr,
  TypeParamBound,
} from "../ast.js";
import { Span } from "../span.js";
import { EnumType, PrimType, RhoType, StructType, typeName, typesEqual } from "../types.js";
import { ConstScalarValue } from "./records.js";
import type { CheckerCtor } from "./core.js";
import { isBinaryOperatorTrait } from "./trait-decls.js";
import { foldConstInit } from "./const-fold.js";

/** The integral primitive names an associated const may declare. */
const ASSOC_CONST_TYPES: ReadonlySet<string> = new Set([
  "i32", "i64", "byte", "u32", "u64", "u16", "i8", "i16",
]);

export function WithAssoc<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Declarations
  // ------------------------------------------------------------------

  /**
   * Declaration-time validation of a trait's associated members: the names
   * pass the member lint, they are unique across both member families, an
   * associated const declares an integral scalar type (the one family a use
   * site reads — the fixed-array length), and the declared type resolves as
   * an ordinary type expression. The members are REQUIREMENTS: the trait
   * itself binds nothing, so no initializer is accepted anywhere in the
   * trait body (the parser refuses the `=` shapes; nothing reaches here).
   */
  validateTraitAssocMembers(trait: TraitDecl): void {
    const seen = new Set<string>();
    for (const member of trait.assocTypes ?? []) {
      this.lintName(member.name, member.nameSpan, "type");
      if (seen.has(member.name)) {
        this.error(
          `associated member '${member.name}' is already declared in trait '${trait.name}' — one name, one member`,
          member.nameSpan,
          "E0235",
        );
        continue;
      }
      seen.add(member.name);
      // The member's bound list (`type Compute: Numeric;`): every bound
      // names a trait, and the same trait twice is the duplicate voice the
      // type parameter's bound list carries.
      const boundSeen = new Set<string>();
      for (const bound of member.bounds ?? []) {
        if (!this.traits.has(bound.name)) {
          this.error(
            `unknown trait '${bound.name}' in the bound of associated type '${member.name}' of '${trait.name}'`,
            bound.nameSpan,
            "E0231",
          );
          continue;
        }
        if (boundSeen.has(bound.name)) {
          this.error(
            `duplicate trait '${bound.name}' in the bound of associated type '${member.name}' of '${trait.name}'`,
            bound.nameSpan,
            "E0231",
          );
          continue;
        }
        boundSeen.add(bound.name);
      }
    }
    for (const member of trait.assocConsts ?? []) {
      // The const family takes the constant naming convention (the top-level
      // constants' law), which the lint does not police.
      if (seen.has(member.name)) {
        this.error(
          `associated member '${member.name}' is already declared in trait '${trait.name}' — one name, one member`,
          member.nameSpan,
          "E0235",
        );
        continue;
      }
      seen.add(member.name);
      const type = this.resolveTypeExpr(member.type);
      if (type.kind === "error") continue; // the resolver reported
      if (type.kind !== "prim" || !ASSOC_CONST_TYPES.has(type.name)) {
        this.error(
          `associated const '${member.name}' must declare an integer type — i32, i64, byte, u32, u64, u16, i8 or i16: its value inlines into every type position that reads it (a fixed-array length needs an integer), so '${typeName(type)}' has no law to answer`,
          member.type.span,
          "E0235",
        );
      }
    }
  }

  /**
   * Whether `trait` declares an associated member named `member`, and which
   * family it belongs to.
   */
  assocMemberOf(trait: TraitDecl, member: string): "type" | "const" | undefined {
    if ((trait.assocTypes ?? []).some((m) => m.name === member)) return "type";
    if ((trait.assocConsts ?? []).some((m) => m.name === member)) return "const";
    return undefined;
  }

  // ------------------------------------------------------------------
  // Impl bindings
  // ------------------------------------------------------------------

  /**
   * Collect one trait impl's associated bindings. Concrete impls resolve
   * their binding types now and store them in the tables (first impl wins,
   * the same law the trait-impl registry follows); a generic template impl
   * validates its bindings symbolically against the template's own
   * parameters and materializes per instantiation. Both shapes check
   * completeness here: every member the trait declares must be bound exactly
   * once, and no binding may name a member the trait does not declare.
   */
  collectImplAssocBindings(
    decl: ImplDecl,
    traitName: string,
    traitDecl: TraitDecl,
    templateParams: string[] | undefined,
  ): void {
    const bindings = [...(decl.assocTypes ?? []), ...(decl.assocConsts ?? [])];
    const seen = new Set<string>();
    for (const binding of bindings) {
      if (binding.kind === "AssocTypeBinding") this.lintName(binding.name, binding.nameSpan, "type");
      // The binary operator traits' `Rhs` binds in the impl HEADER's type
      // argument (`impl Mul[f64] for V`) — the one spelling the operator
      // resolution and the coherence key read. A body binding is the
      // misspelling: refuse it naming the header spelling, and count it as
      // bound so the refusal is the one report.
      if (
        binding.kind === "AssocTypeBinding" &&
        binding.name === "Rhs" &&
        isBinaryOperatorTrait(traitName)
      ) {
        seen.add(binding.name);
        this.error(
          `'type Rhs = ...;' is not the spelling that binds a binary operator trait's right-hand type — the binding rides the impl header's type argument: write 'impl ${traitName}[<type>] for <the type>' (omitting the argument binds 'Rhs' to 'Self')`,
          binding.nameSpan,
          "E0235",
        );
        continue;
      }
      const member = this.assocMemberOf(traitDecl, binding.name);
      if (member === undefined) {
        this.error(
          `'${binding.name}' is not an associated member of trait '${traitDecl.name}' — the trait declares (${[...(traitDecl.assocTypes ?? []).map((m) => `type ${m.name}`), ...(traitDecl.assocConsts ?? []).map((m) => `const ${m.name}`)].join(", ") || "no associated members"}); an impl binds exactly its trait's members`,
          binding.nameSpan,
          "E0235",
        );
        continue;
      }
      if (seen.has(binding.name)) {
        this.error(
          `associated member '${binding.name}' is already bound in this impl — one binding per member`,
          binding.nameSpan,
          "E0235",
        );
        continue;
      }
      seen.add(binding.name);
      if (member === "type") {
        // A TYPE binding: concrete impls resolve now; templates validate in
        // scope (the binding may name the template's parameters) and
        // materialize at the instances. The member's bounds carry: the
        // concrete binding's type implements each bound trait (the template
        // case re-checks at every materialization, where the answer is
        // concrete).
        const memberDecl = traitDecl.assocTypes?.find((m) => m.name === binding.name);
        if (templateParams === undefined) {
          const bound = this.resolveTypeExpr((decl.assocTypes ?? []).find((b) => b.name === binding.name)!.type);
          if (bound.kind === "error") continue;
          this.checkAssocTypeBindingBounds(memberDecl, bound, binding.name, binding.nameSpan);
          const table = this.assocTypeBindings.get(traitName) ?? new Map();
          this.assocTypeBindings.set(traitName, table);
          const byType = table.get(typeName(this.currentSelfType!)) ?? new Map();
          if (!byType.has(binding.name)) byType.set(binding.name, bound);
          table.set(typeName(this.currentSelfType!), byType);
        } else {
          this.validateTypeExprInScope(
            (decl.assocTypes ?? []).find((b) => b.name === binding.name)!.type,
            templateParams,
            `the binding of associated type '${binding.name}'`,
          );
        }
        continue;
      }
      // A CONST binding: the declared type must be the trait's declared type
      // exactly, and the initializer checks against it now (the fold itself
      // is lazy at the first projection — the top-level constant registry
      // completes only after the impl blocks collect). A template's binding
      // validates its annotation in scope and defers both the resolution and
      // the fold to the instances.
      const declared = (decl.assocConsts ?? []).find((b) => b.name === binding.name)!;
      if (templateParams === undefined) {
        const bindingType = this.resolveTypeExpr(declared.type);
        if (bindingType.kind === "error") continue;
        const traitDeclared = this.resolveTypeExpr(
          traitDecl.assocConsts!.find((m) => m.name === binding.name)!.type,
        );
        if (traitDeclared.kind === "error") continue;
        if (!typesEqual(bindingType, traitDeclared)) {
          this.error(
            `the binding of associated const '${binding.name}' declares '${typeName(bindingType)}', but trait '${traitDecl.name}' declares '${typeName(traitDeclared)}' — the impl must spell the trait's type`,
            declared.type.span,
            "E0235",
          );
          continue;
        }
        const initType = this.checkExpr(declared.init, bindingType);
        if (initType.kind !== "error") {
          this.unify(initType, bindingType, declared.init.span, `associated const '${binding.name}'`);
        }
        const table = this.assocConstBindings.get(traitName) ?? new Map();
        this.assocConstBindings.set(traitName, table);
        const byType = table.get(typeName(this.currentSelfType!)) ?? new Map();
        if (!byType.has(binding.name)) {
          byType.set(binding.name, { type: bindingType, init: declared.init });
        }
        table.set(typeName(this.currentSelfType!), byType);
      } else {
        this.validateTypeExprInScope(declared.type, templateParams, `the binding of associated const '${binding.name}'`);
      }
    }
    // Completeness: every member the trait declares must be bound. This is
    // the unbound-associated-member refusal (E0235) — an impl that omits a
    // binding leaves the trait's requirements unspellable at every use site
    // that reads the projection, so the omission refuses at the impl, naming
    // the missing member and the binding spelling. The binary operator
    // traits' `Rhs` is the one auto-satisfied member: an impl that does not
    // spell the header's type argument binds `Rhs` to `Self` — the law
    // every existing operator impl rides — and a concrete impl stores that
    // binding now so the projections read the tables.
    if (isBinaryOperatorTrait(traitName) && !seen.has("Rhs")) {
      seen.add("Rhs");
      if (templateParams === undefined) {
        const selfType = this.currentSelfType;
        if (selfType !== undefined) {
          const table = this.assocTypeBindings.get(traitName) ?? new Map();
          this.assocTypeBindings.set(traitName, table);
          const byType = table.get(typeName(selfType)) ?? new Map();
          if (!byType.has("Rhs")) byType.set("Rhs", selfType);
          table.set(typeName(selfType), byType);
        }
      }
    }
    for (const member of traitDecl.assocTypes ?? []) {
      if (!seen.has(member.name)) {
        this.error(
          `unbound associated type '${member.name}' in impl '${traitName}' — the trait requires it, so every impl binds it: write 'type ${member.name} = <the type>;' in this impl`,
          decl.traitNameSpan ?? decl.span,
          "E0235",
        );
      }
    }
    for (const member of traitDecl.assocConsts ?? []) {
      if (!seen.has(member.name)) {
        this.error(
          `unbound associated const '${member.name}' in impl '${traitName}' — the trait requires it, so every impl binds it: write 'const ${member.name}: <type> = <value>;' in this impl`,
          decl.traitNameSpan ?? decl.span,
          "E0235",
        );
      }
    }
  }

  /** The refusal for associated members on an impl that declares no trait. */
  refuseAssocOnInherentImpl(decl: ImplDecl): void {
    for (const binding of decl.assocTypes ?? []) {
      this.error(
        `'type ${binding.name} = ...;' binds an associated type, and this impl declares no trait — associated bindings answer a trait's requirements; write 'impl <Trait> for ${decl.targetType.kind === "NamedType" ? decl.targetType.name : "<type>"}'`,
        binding.nameSpan,
        "E0235",
      );
    }
    for (const binding of decl.assocConsts ?? []) {
      this.error(
        `'const ${binding.name} = ...;' binds an associated const, and this impl declares no trait — associated bindings answer a trait's requirements; write 'impl <Trait> for ${decl.targetType.kind === "NamedType" ? decl.targetType.name : "<type>"}'`,
        binding.nameSpan,
        "E0235",
      );
    }
  }

  // ------------------------------------------------------------------
  // Use recording (the editor queries' answer table)
  // ------------------------------------------------------------------

  /**
   * Record one associated-member use: the member segment's own span under the
   * (trait, member) identity. Deduped by span, so a site the per-instantiation
   * re-resolutions visit again stays one entry.
   */
  recordAssocUse(traitName: string, member: string, span: Span): void {
    const key = `${traitName}\u0000${member}\u0000${span.start}`;
    if (this.assocUseSeen.has(key)) return;
    this.assocUseSeen.add(key);
    this.assocUses.push({ traitName, member, span });
  }

  // ------------------------------------------------------------------
  // Requirement resolution
  // ------------------------------------------------------------------

  /**
   * Run `fn` with the associated-member context of `traitName` active: a
   * bare associated name (`Item`) and `Self.Item` inside the trait's own
   * requirement signatures resolve through the trait's members and the impl
   * being checked (the tables hold the concrete impl's bindings; a generic
   * template materializes under the active `typeBindings`).
   */
  withAssocTraitContext<T>(traitName: string, fn: () => T): T {
    const prev = this.assocTraitContext;
    this.assocTraitContext = traitName;
    try {
      return fn();
    } finally {
      this.assocTraitContext = prev;
    }
  }

  // ------------------------------------------------------------------
  // Projections
  // ------------------------------------------------------------------

  /**
   * Resolve `Self.Item` (or a bare `Item` under an active trait context):
   * the trait is the active context when one is set, otherwise the one trait
   * that both declares the member and has an impl for the current `Self`
   * type (two candidates are ambiguous and refuse). The binding is the
   * concrete impl's stored type, or a template's binding materialized for
   * the current instance under the active `typeBindings`.
   */
  resolveSelfAssocProjection(memberPath: string, span: Span): RhoType | undefined {
    if (this.currentSelfType === undefined) return undefined;
    const hops = memberPath.split(".");
    const member = hops[0]!;
    const selfName = typeName(this.currentSelfType);
    const context = this.assocTraitContext;
    let traitName: string | undefined = context;
    // The active trait context reaches its supertraits' members too
    // (`Self.Store` written inside a subtrait's requirement or default over
    // `trait Stamped: Cell`): when the context trait itself does not declare
    // the member, the supertrait closure walk names the declaring trait.
    if (
      traitName !== undefined &&
      this.traits.has(traitName) &&
      this.assocMemberOf(this.traits.get(traitName)!, member) !== "type"
    ) {
      const supers = this.supertraitClosure(traitName).filter(
        (t) => this.traits.has(t) && this.assocMemberOf(this.traits.get(t)!, member) === "type",
      );
      if (supers.length === 1) {
        traitName = supers[0]!;
      } else if (supers.length > 1) {
        this.error(
          `'Self.${member}' is ambiguous: traits ${supers.map((t) => `'${t}'`).join(" and ")} each declare an associated type '${member}' and '${selfName}' implements them all — spell the trait's own signature's member through its context instead`,
          span,
          "E0231",
        );
        return undefined;
      }
    }
    if (traitName === undefined) {
      const candidates: string[] = [];
      for (const [trait, byType] of this.assocTypeBindings) {
        if (byType.has(selfName) && this.assocMemberOf(this.traits.get(trait)!, member) === "type") {
          candidates.push(trait);
        }
      }
      // Template impls register in genericTraitImpls, not the concrete
      // tables; a `Self.Item` inside a generic template impl's own body
      // answers through its base's template.
      if (
        candidates.length === 0 &&
        (this.currentSelfType.kind === "struct" || this.currentSelfType.kind === "enum")
      ) {
        const base = (this.currentSelfType as StructType | EnumType).def.genericBase;
        if (base !== undefined) {
          for (const [trait, impl] of this.genericTraitImpls.get(base) ?? []) {
            if (this.assocMemberOf(this.traits.get(trait)!, member) === "type") candidates.push(trait);
          }
        }
      }
      if (candidates.length === 0) {
        this.error(
          `'Self.${member}' names no associated type of '${selfName}' — the projections resolve through a trait impl of the type that declares the member`,
          span,
          "E0231",
        );
        return undefined;
      }
      if (candidates.length > 1) {
        this.error(
          `'Self.${member}' is ambiguous: traits ${candidates.map((t) => `'${t}'`).join(" and ")} each declare an associated type '${member}' and '${selfName}' implements them all — spell the trait's own signature's member through its context instead`,
          span,
          "E0231",
        );
        return undefined;
      }
      traitName = candidates[0]!;
    }
    const answered = this.materializeAssocType(traitName, member, this.currentSelfType, span);
    if (answered === undefined) return undefined;
    this.recordAssocUse(traitName, member, span);
    return this.continueProjectionChain(traitName, member, answered, hops.slice(1), span);
  }

  /**
   * Walk the remaining hops of a projection chain: each hop names an
   * associated type declared by one of the bounds the PREVIOUS hop's
   * associated-type declaration carries (`type Compute: Numeric;` admits
   * the `.Vec` of `Self.Compute.Vec`). One declaring bound per member, the
   * binding materialized for the previous hop's concrete type; anything
   * else refuses naming the shape.
   */
  continueProjectionChain(
    fromTrait: string,
    fromMember: string,
    current: RhoType,
    rest: string[],
    span: Span,
  ): RhoType | undefined {
    let traitName = fromTrait;
    let member = fromMember;
    let answered = current;
    for (const nextMember of rest) {
      const decl = this.traits.get(traitName)?.assocTypes?.find((m) => m.name === member);
      const boundTraits = (decl?.bounds ?? []).map((b) => b.name);
      // A bound reaches its supertraits' members too: the chain walks every
      // trait the written bounds reach.
      for (const boundName of [...boundTraits]) {
        for (const sup of this.supertraitClosure(boundName)) {
          if (this.traits.has(sup) && !boundTraits.includes(sup)) boundTraits.push(sup);
        }
      }
      const declaring = boundTraits.filter(
        (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, nextMember) === "type",
      );
      if (declaring.length === 0) {
        this.error(
          boundTraits.length === 0
            ? `the projection '${member}.${nextMember}' names no bound: the associated type '${member}' declares no trait bounds, so '${nextMember}' names nothing through it — write the bounds on the declaration ('type ${member}: <Trait>;') and read the members those traits declare`
            : `no bound of associated type '${member}' declares an associated type '${nextMember}' — the projection reads the bounds the declaration carries (${boundTraits.map((t) => `'${t}'`).join(", ")})`,
          span,
          "E0231",
        );
        return undefined;
      }
      if (declaring.length > 1) {
        this.error(
          `the projection '${member}.${nextMember}' is ambiguous: bound traits ${declaring.map((t) => `'${t}'`).join(" and ")} each declare an associated type '${nextMember}'`,
          span,
          "E0231",
        );
        return undefined;
      }
      const nextTrait = declaring[0]!;
      const next = this.materializeAssocType(nextTrait, nextMember, answered, span);
      if (next === undefined) return undefined;
      this.recordAssocUse(nextTrait, nextMember, span);
      traitName = nextTrait;
      member = nextMember;
      answered = next;
    }
    return answered;
  }

  /**
   * The bounds an associated-type declaration carries, checked against the
   * impl's binding: the binding's type implements each bound trait. The
   * member's own bound list is the law (`type Compute: Numeric;` admits a
   * binding only for a type whose Numeric impl exists).
   */
  checkAssocTypeBindingBounds(
    memberDecl: AssocTypeDecl | undefined,
    boundType: RhoType,
    memberName: string,
    span: Span,
  ): void {
    for (const bound of memberDecl?.bounds ?? []) {
      if (this.traits.has(bound.name) && !this.hasTraitImpl(bound.name, boundType)) {
        this.error(
          `the binding of associated type '${memberName}' answers '${typeName(boundType)}', which does not implement '${bound.name}' — the member declares '${bound.name}' as a bound, so every binding carries it`,
          span,
          "E0231",
        );
      }
    }
  }

  /**
   * Resolve the projection `Head.Member` written in a type position. The
   * head is a type parameter of the generic declaration being resolved (its
   * bounds come from `activeBounds`), or `Self` inside an impl; the member
   * names an associated type one of those bounds' traits declares. Answers
   * undefined (with the diagnostic reported) when the spelling names
   * nothing, so the caller falls through to the ordinary named-type paths.
   */
  tryResolveAssocProjection(te: { name: string; span: Span }): RhoType | undefined {
    const dot = te.name.indexOf(".");
    if (dot < 0) return undefined;
    const head = te.name.slice(0, dot);
    const member = te.name.slice(dot + 1);
    if (head === "Self") {
      // Only inside an impl (or under an active trait context); otherwise
      // leave `Self.*` to the ordinary paths, whose diagnostics name the
      // misplaced Self.
      if (this.currentSelfType !== undefined || this.assocTraitContext !== undefined) {
        return this.resolveSelfAssocProjection(member, te.span);
      }
      return undefined;
    }
    // A type-parameter head: the bounds of the declaration being resolved
    // name the traits, and the active `typeBindings` holds the head's
    // concrete argument. The tail may be a chain (`T.Compute.Vec`): the
    // first hop reads the head's bounds, the rest walk the previous hop's
    // own bound list.
    if (this.activeBounds === undefined || this.typeBindings === undefined) return undefined;
    const bound = this.activeBounds.find((b) => b.param === head);
    if (bound === undefined) return undefined;
    const hops = member.split(".");
    const first = hops[0]!;
    // The bound's traits and their supertraits: every trait the bound
    // reaches offers its members (`T.Store` under `[T: Dtype]` reads the
    // Cell supertrait's member).
    const closureTraits = this.boundTraitClosure(head);
    const declaring = closureTraits.filter(
      (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, first) === "type",
    );
    const known = bound.traits.filter((t) => this.traits.has(t.name));
    if (declaring.length === 0) {
      // Not a projection of the language — fall through to the ordinary
      // dotted-name resolution (module-qualified types), whose diagnostics
      // read naturally for a mistyped module path.
      if (known.length === 0) return undefined;
      this.error(
        `no bound of '${head}' declares an associated type '${first}' — the bound traits (${closureTraits.map((t) => `'${t}'`).join(", ")}) declare their associated types on the trait body, and a projection reads one of those`,
        te.span,
        "E0231",
      );
      return { kind: "error" };
    }
    if (declaring.length > 1) {
      this.error(
        `the projection '${te.name}' is ambiguous: bound traits ${declaring.map((t) => `'${t}'`).join(" and ")} each declare an associated type '${first}' — a bound may carry the member on one trait only, or constrain them apart with 'Iter[${first} = ...]'`,
        te.span,
        "E0231",
      );
      return { kind: "error" };
    }
    const concrete = this.typeBindings.get(head);
    if (concrete === undefined) {
      // Unreachable in a healthy compile (projections resolve inside
      // instantiations, where the bindings are set) — guarded honestly.
      this.error(
        `the projection '${te.name}' resolves at an instantiation of the generic declaration; no concrete type is bound to '${head}' here`,
        te.span,
        "E0231",
      );
      return { kind: "error" };
    }
    const answered = this.materializeAssocType(declaring[0]!, first, concrete, te.span);
    if (answered === undefined) return undefined;
    // The member segment of the dotted spelling: the trailing identifier's
    // own characters (the parser's token spans are exact).
    this.recordAssocUse(
      declaring[0]!,
      first,
      { start: te.span.end - first.length, end: te.span.end },
    );
    return this.continueProjectionChain(declaring[0]!, first, answered, hops.slice(1), te.span);
  }

  /**
   * The associated type binding of `member` for `concrete` under `traitName`:
   * the concrete impl's stored answer, or a generic template's binding
   * resolved against the instance's type arguments (and cached under the
   * instance's own key, so the resolution runs once per (trait, type,
   * member)).
   */
  materializeAssocType(
    traitName: string,
    member: string,
    concrete: RhoType,
    span: Span,
  ): RhoType | undefined {
    const key = typeName(concrete);
    const cached = this.assocTypeBindings.get(traitName)?.get(key)?.get(member);
    if (cached !== undefined) return cached;
    if (concrete.kind !== "struct" && concrete.kind !== "enum") {
      this.noImplForProjection(traitName, member, concrete, span);
      return undefined;
    }
    const base = concrete.def.genericBase;
    const templates =
      base !== undefined ? this.genericTraitImpls.get(base)?.get(traitName) : undefined;
    if (templates === undefined || templates.length === 0) {
      this.noImplForProjection(traitName, member, concrete, span);
      return undefined;
    }
    // The binary operator traits' `Rhs`: the header's written type argument
    // is the binding; an impl that does not name it binds `Rhs` to `Self` —
    // the instance itself. The answer caches under the instance's key like
    // every materialized binding.
    if (member === "Rhs" && isBinaryOperatorTrait(traitName)) {
      const withBinding = templates.find((t) => (t.traitTypeArgs?.length ?? 0) > 0);
      if (withBinding === undefined) {
        const table = this.assocTypeBindings.get(traitName) ?? new Map();
        this.assocTypeBindings.set(traitName, table);
        const byType = table.get(key) ?? new Map();
        if (!byType.has(member)) byType.set(member, concrete);
        table.set(key, byType);
        return concrete;
      }
      const genericDecl =
        this.genericStructs.get(base!) ?? this.genericEnums.get(base!) ?? undefined;
      if (genericDecl?.typeParams === undefined || concrete.def.typeArgs === undefined) {
        this.noImplForProjection(traitName, member, concrete, span);
        return undefined;
      }
      const prevBindings = this.typeBindings;
      const bindings = new Map<string, RhoType>();
      genericDecl.typeParams.forEach((param, i) => bindings.set(param, concrete.def.typeArgs![i]!));
      this.typeBindings = bindings;
      try {
        const bound = this.resolveTypeExpr(withBinding.traitTypeArgs![0]!);
        if (bound.kind === "error") return undefined;
        const table = this.assocTypeBindings.get(traitName) ?? new Map();
        this.assocTypeBindings.set(traitName, table);
        const byType = table.get(key) ?? new Map();
        if (!byType.has(member)) byType.set(member, bound);
        table.set(key, byType);
        return bound;
      } finally {
        this.typeBindings = prevBindings;
      }
    }
    const template =
      templates.find((t) => (t.assocTypes ?? []).some((b) => b.name === member)) ?? templates[0]!;
    const binding = (template.assocTypes ?? []).find((b) => b.name === member);
    if (binding === undefined) {
      // The impl exists but omits the binding: E0235 already refused the
      // omission at the impl, so the projection site stays silent (one
      // report per root cause, the poison law).
      return undefined;
    }
    const genericDecl =
      this.genericStructs.get(base!) ?? this.genericEnums.get(base!) ?? undefined;
    if (genericDecl?.typeParams === undefined || concrete.def.typeArgs === undefined) {
      this.noImplForProjection(traitName, member, concrete, span);
      return undefined;
    }
    // The template binding may name the type's own parameters (`type Item =
    // U;`): resolve it under the instance's bindings and cache the answer.
    const prevBindings = this.typeBindings;
    const bindings = new Map<string, RhoType>();
    genericDecl.typeParams.forEach((param, i) => bindings.set(param, concrete.def.typeArgs![i]!));
    this.typeBindings = bindings;
    try {
      const bound = this.resolveTypeExpr(binding.type);
      if (bound.kind === "error") return undefined;
      // The member's bounds carry at the materialization too: the template
      // binding's answer is concrete here, so the bound check answers
      // exactly like the concrete impl's collection does.
      this.checkAssocTypeBindingBounds(
        this.traits.get(traitName)?.assocTypes?.find((m) => m.name === member),
        bound,
        member,
        span,
      );
      const table = this.assocTypeBindings.get(traitName) ?? new Map();
      this.assocTypeBindings.set(traitName, table);
      const byType = table.get(key) ?? new Map();
      if (!byType.has(member)) byType.set(member, bound);
      table.set(key, byType);
      return bound;
    } finally {
      this.typeBindings = prevBindings;
    }
  }

  /** The projection refusal when no impl of the trait answers for the type. */
  noImplForProjection(traitName: string, member: string, concrete: RhoType, span: Span): void {
    // A concrete impl that exists but omits the binding already took the
    // unbound-associated-member refusal (E0235) at the impl; the projection
    // site stays silent — one report per root cause.
    if (this.traitImpls.get(traitName)?.has(typeName(concrete))) return;
    this.error(
      `the projection '${member}' has no answer: no impl of '${traitName}' binds it for '${typeName(concrete)}' — the projection reads the binding the impl of '${traitName}' for '${typeName(concrete)}' makes`,
      span,
      "E0231",
    );
  }

  /**
   * Declaration-time validation of a projection chain written in a generic
   * declaration's type position (`T.Item`, `T.Compute.Vec`): the first hop
   * reads the bound traits of `head` (supertraits included), and each further
   * hop reads the bounds the previous hop's associated-type declaration
   * carries. A hop naming nothing refuses with the declaration voice (E0208);
   * an ambiguous hop is left to the resolution-time ambiguity voice.
   */
  validateProjectionInScope(
    name: string,
    head: string,
    bound: TypeParamBound | undefined,
    span: Span,
  ): void {
    const hops = name.slice(name.indexOf(".") + 1).split(".");
    // The bound's traits and their supertraits: every trait the bound reaches
    // offers its members to the declaration's projections (`T.Store` under
    // `[T: Dtype]` reads Cell's member).
    let closure: string[] = [];
    for (const t of bound?.traits ?? []) {
      if (!this.traits.has(t.name)) continue;
      if (!closure.includes(t.name)) closure.push(t.name);
      for (const sup of this.supertraitClosure(t.name)) {
        if (this.traits.has(sup) && !closure.includes(sup)) closure.push(sup);
      }
    }
    let traitName: string | undefined;
    for (let i = 0; i < hops.length; i++) {
      const hop = hops[i]!;
      const declaring = closure.filter(
        (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, hop) === "type",
      );
      if (declaring.length === 0) {
        this.error(
          i === 0
            ? bound === undefined
              ? `the projection '${name}' needs a bound: type parameter '${head}' names no trait, and a projection reads a bound trait's associated type — add ': <the trait>' to '${head}' on the declaration`
              : `no bound of '${head}' declares an associated type '${hop}' — the bound traits (${closure.map((t) => `'${t}'`).join(", ")}) declare theirs on the trait body, and a projection reads one of those`
            : `no bound of associated type '${hops[i - 1]!}' declares an associated type '${hop}' — the projection reads the bounds the declaration carries (${closure.map((t) => `'${t}'`).join(", ")})`,
          span,
          "E0208",
        );
        return;
      }
      // Two declarations at one hop are the resolution-time ambiguity voice's;
      // the declaration-time walk accepts the spelling and leaves the choice
      // to the concrete resolution.
      if (declaring.length > 1) return;
      traitName = declaring[0]!;
      if (i === hops.length - 1) break;
      // The next hop reads the bounds the associated-type declaration carries,
      // supertraits included — the resolution-time chain walker's law.
      const decl = this.traits.get(traitName)?.assocTypes?.find((m) => m.name === hop);
      const next: string[] = (decl?.bounds ?? []).map((b) => b.name);
      for (const boundName of [...next]) {
        for (const sup of this.supertraitClosure(boundName)) {
          if (this.traits.has(sup) && !next.includes(sup)) next.push(sup);
        }
      }
      closure = next.filter((t) => this.traits.has(t));
      if (closure.length === 0) {
        this.error(
          next.length === 0
            ? `the projection '${hop}.${hops[i + 1]!}' names no bound: the associated type '${hop}' declares no trait bounds, so '${hops[i + 1]!}' names nothing through it — write the bounds on the declaration ('type ${hop}: <Trait>;') and read the members those traits declare`
            : `no bound of associated type '${hop}' declares an associated type '${hops[i + 1]!}' — the projection reads the bounds the declaration carries (${next.map((t) => `'${t}'`).join(", ")})`,
          span,
          "E0208",
        );
        return;
      }
    }
  }

  // ------------------------------------------------------------------
  // Associated consts
  // ------------------------------------------------------------------

  /**
   * The expression-position associated-const read (`T.TAG` written as a
   * value, the tag-dispatch law): a two-segment path headed by a bound type
   * parameter whose second segment names exactly one bound trait's
   * associated const answers the const's folded compile-time value. The
   * read resolves per instantiation — the instance body's check carries the
   * head's concrete binding — and lands the value in `assocConstReads`,
   * the side table the lowerer answers with the constant instruction and
   * the match dispatch reads to select the one arm a literal-scrutinee
   * match keeps.
   *
   * undefined answers "not this shape" (the head is no bound parameter —
   * the enum-constructor probe keeps its resolution). When the head IS a
   * bound parameter the shape owns the refusal: a const the bounds do not
   * provide refuses with the bound voice, and an ambiguity refuses naming
   * both declaring traits.
   */
  tryReadBoundConstPath(expr: PathExpr): RhoType | undefined {
    const head = expr.segments[0]!;
    const hops = expr.segments.slice(1);
    if (hops.length > 2) return undefined;
    // `Self.MEMBER` inside an impl body or a trait default body: the read
    // resolves through the active trait context (or the one trait of the
    // impl target declaring the const). Without that context `Self` names
    // no type here and the ordinary paths speak.
    if (head === "Self") {
      if (this.currentSelfType === undefined && this.assocTraitContext === undefined) return undefined;
      if (hops.length !== 1) return undefined;
      const member = hops[0]!;
      const resolved = this.resolveSelfConstTrait(member, expr.span);
      if (resolved === undefined) return { kind: "error" };
      const value = this.assocConstValueFor(resolved.traitName, resolved.concrete, member, expr.span);
      if (value === undefined) return { kind: "error" };
      const declared = this.traits.get(resolved.traitName)?.assocConsts?.find((m) => m.name === member);
      const readType = declared !== undefined ? this.resolveTypeExpr(declared.type) : undefined;
      if (readType === undefined || readType.kind !== "prim") return { kind: "error" };
      this.assocConstReads.set(expr, { value, typeName: readType.name });
      return readType;
    }
    const bound = this.activeBounds?.find((b) => b.param === head);
    if (bound === undefined) {
      // An unbounded type parameter of the generic instance: `T.TAG` and
      // `T.Compute.LANES` are associated-const reads that lack their bound,
      // so refuse with the bound voice — never the enum-constructor probe's
      // `unknown enum 'T'`.
      if (this.typeBindings?.has(head) === true) {
        if (hops.length === 1) {
          const member = hops[0]!;
          const known = this.assocConstProviderAnywhere(member);
          const hint = known !== undefined ? ` — '${member}' is an associated const of trait '${known}': add ': ${known}' to '${head}'` : "";
          this.error(
            `type parameter '${head}' has no bound providing the associated const '${member}'; a const of a type parameter must come from one of its trait bounds${hint}`,
            expr.span,
            "E0231",
          );
          return { kind: "error" };
        }
        if (hops.length === 2) {
          this.error(
            `the projection '${expr.segments.join(".")}' needs a bound: type parameter '${head}' names no trait, and a projection reads a bound trait's associated const — add ': <the trait>' to '${head}' on the declaration`,
            expr.span,
            "E0231",
          );
          return { kind: "error" };
        }
      }
      return undefined;
    }
    // One hop (`T.TAG`): the const through the head's bounds, supertraits
    // included. Two hops (`T.Compute.LANES`): the first hop names an
    // associated TYPE of the head's bounds, the second a const of the
    // bounds that type's declaration carries — the projection chain's
    // expression-position face.
    if (hops.length === 2) {
      const hopMember = hops[0]!;
      const hopTraits = this.boundTraitClosure(head).filter(
        (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, hopMember) === "type",
      );
      if (hopTraits.length !== 1) return undefined;
      const concrete = this.typeBindings?.get(head);
      if (concrete === undefined) return undefined;
      const hopType = this.materializeAssocType(hopTraits[0]!, hopMember, concrete, expr.span);
      if (hopType === undefined) return { kind: "error" };
      const hopDecl = this.traits.get(hopTraits[0]!)?.assocTypes?.find((m) => m.name === hopMember);
      const chainTraits = [...(hopDecl?.bounds ?? []).map((b) => b.name)];
      for (const t of [...chainTraits]) {
        for (const sup of this.supertraitClosure(t)) {
          if (this.traits.has(sup) && !chainTraits.includes(sup)) chainTraits.push(sup);
        }
      }
      const constMember = hops[1]!;
      const declaring = chainTraits.filter(
        (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, constMember) === "const",
      );
      if (declaring.length === 0) {
        this.error(
          `no bound of '${hopMember}' declares an associated const '${constMember}' — the projection reads the bounds the declaration carries (${chainTraits.map((t) => `'${t}'`).join(", ")})`,
          expr.span,
          "E0231",
        );
        return { kind: "error" };
      }
      if (declaring.length > 1) {
        this.error(
          `the associated const '${constMember}' is ambiguous: bound traits ${declaring.map((t) => `'${t}'`).join(" and ")} each declare one`,
          expr.span,
          "E0231",
        );
        return { kind: "error" };
      }
      const traitName = declaring[0]!;
      const value = this.assocConstValueFor(traitName, hopType, constMember, expr.span);
      if (value === undefined) return { kind: "error" };
      const declared = this.traits.get(traitName)?.assocConsts?.find((m) => m.name === constMember);
      const readType = declared !== undefined ? this.resolveTypeExpr(declared.type) : undefined;
      if (readType === undefined || readType.kind !== "prim") {
        return { kind: "error" };
      }
      this.assocConstReads.set(expr, { value, typeName: readType.name });
      return readType;
    }
    const member = hops[0]!;
    const closureTraits = this.boundTraitClosure(head);
    const declaring = closureTraits.filter(
      (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, member) === "const",
    );
    if (declaring.length === 0) {
      this.error(
        `type parameter '${head}' has no bound providing the associated const '${member}'; a const of a type parameter must come from one of its trait bounds`,
        expr.span,
        "E0231",
      );
      return { kind: "error" };
    }
    if (declaring.length > 1) {
      this.error(
        `the associated const '${member}' is ambiguous: bound traits ${declaring
          .map((t) => `'${t}'`)
          .join(" and ")} each declare one`,
        expr.span,
        "E0231",
      );
      return { kind: "error" };
    }
    const traitName = declaring[0]!;
    // The declaration-time check (no active bindings): the read's TYPE
    // answers here, and the value folds at the instantiation's own body
    // check, where the head carries its row - a decl-time fold would read
    // the unbound valve and refuse the length law's positive answer the
    // real row carries.
    if (this.typeBindings === undefined || this.typeBindings.get(head) === undefined) {
      const declared0 = this.traits.get(traitName)?.assocConsts?.find((m) => m.name === member);
      const rt0 = declared0 !== undefined ? this.resolveTypeExpr(declared0.type) : undefined;
      if (rt0 === undefined || rt0.kind !== "prim") return { kind: "error" };
      return rt0;
    }
    const value = this.assocConstValue(head, member, expr.span);
    if (value === undefined) return { kind: "error" };
    const declared = this.traits.get(traitName)?.assocConsts?.find((m) => m.name === member);
    const readType = declared !== undefined ? this.resolveTypeExpr(declared.type) : undefined;
    if (readType === undefined || readType.kind !== "prim") {
      return { kind: "error" };
    }
    this.assocConstReads.set(expr, { value, typeName: readType.name });
    return readType;
  }

  /**
   * The const-argument spelling of the same read (`pick[T.TAG]`'s slot):
   * undefined answers "not this shape / nothing to report" when the head is
   * no bound parameter or no bound trait declares the const — the caller
   * owns the refusal, exactly as `constArgSpellable`'s law spells. A bound
   * head with a declaring trait resolves through `assocConstValue` (whose
   * own voices cover the failures that remain) and answers the const's
   * declared scalar family with the folded value.
   */
  assocConstConstArg(head: string, member: string, span: Span): { type: PrimType; value: number | bigint } | undefined {
    if (this.activeBounds?.find((b) => b.param === head) === undefined) return undefined;
    const declaring = this.boundTraitClosure(head).filter(
      (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, member) === "const",
    );
    if (declaring.length !== 1) return undefined;
    const declared = this.traits.get(declaring[0]!)?.assocConsts?.find((m) => m.name === member);
    const t = declared !== undefined ? this.resolveTypeExpr(declared.type) : undefined;
    if (t === undefined || t.kind !== "prim") return undefined;
    const value = this.assocConstValue(head, member, span);
    if (value === undefined) return undefined;
    return { type: t, value };
  }

  /**
   * The trait and implementing type a `Self.<member>` associated-const read
   * resolves through: the active trait context when one is set (a
   * supertrait's member included), otherwise the one trait declaring the
   * const that the current `Self` type implements. Reports the refusals
   * itself and answers undefined when the spelling names nothing.
   */
  resolveSelfConstTrait(member: string, span: Span): { traitName: string; concrete: RhoType } | undefined {
    // Inside an impl body: the trait is the active context when one is
    // set, otherwise the one trait declaring the const that the type
    // implements. Outside an impl `Self` names no type, and the spelling
    // refuses with the scope named.
    if (this.currentSelfType === undefined && this.assocTraitContext === undefined) {
      this.error(
        `'Self.${member}' names nothing here — 'Self' resolves inside an impl block, and a plain function's body reads a bound trait's const through its own type parameter: write '[T: Buf]' on the declaration and 'T.${member}' at the site`,
        span,
        "E0231",
      );
      return undefined;
    }
    if (this.currentSelfType === undefined) {
      // Under an active trait context but with no Self type to answer
      // through — unreachable in a healthy compile; guarded honestly.
      this.error(
        `'Self.${member}' names no implementing type here — the projection reads the binding of the impl being checked`,
        span,
        "E0231",
      );
      return undefined;
    }
    const concrete = this.currentSelfType;
    let traitName = this.assocTraitContext;
    // The active trait context reaches its supertraits' members too:
    // `Self.CAP` written in a subtrait's requirement or default over a
    // supertrait declaring the const names that supertrait's binding.
    if (
      traitName !== undefined &&
      this.traits.has(traitName) &&
      this.assocMemberOf(this.traits.get(traitName)!, member) !== "const"
    ) {
      const supers = this.supertraitClosure(traitName).filter(
        (t) => this.traits.has(t) && this.assocMemberOf(this.traits.get(t)!, member) === "const",
      );
      if (supers.length === 1) traitName = supers[0]!;
      else if (supers.length > 1) {
        this.error(
          `'Self.${member}' is ambiguous: traits ${supers.map((t) => `'${t}'`).join(" and ")} each declare an associated const '${member}'`,
          span,
          "E0231",
        );
        return undefined;
      }
    }
    if (traitName === undefined) {
      const selfName = typeName(concrete);
      const candidates: string[] = [];
      for (const [trait, byType] of this.assocConstBindings) {
        if (byType.has(selfName) && this.assocMemberOf(this.traits.get(trait)!, member) === "const") {
          candidates.push(trait);
        }
      }
      if (candidates.length === 1) traitName = candidates[0]!;
      else {
        this.error(
          candidates.length === 0
            ? `'Self.${member}' names no associated const of '${selfName}' — the projections resolve through a trait impl of the type that declares the member`
            : `'Self.${member}' is ambiguous: traits ${candidates.map((t) => `'${t}'`).join(" and ")} each declare an associated const '${member}'`,
          span,
          "E0231",
        );
        return undefined;
      }
    }
    return { traitName, concrete };
  }

  /**
   * The trait whose associated-const declaration owns `member` anywhere in
   * the trait table — the hint the unbound-parameter refusal names. Answers
   * undefined when none or several declare it.
   */
  assocConstProviderAnywhere(member: string): string | undefined {
    const found: string[] = [];
    for (const [traitName, traitDecl] of this.traits) {
      if ((traitDecl.assocConsts ?? []).some((m) => m.name === member)) found.push(traitName);
    }
    return found.length === 1 ? found[0] : undefined;
  }

  /**
   * The compile-time value of the associated const `Head.Member`: the same
   * resolution the type projection follows, folded once per (trait, type,
   * member) and cached in the binding. Only the integral scalar families
   * reach a use site (the fixed-array lengths), so a non-integer value
   * refuses at the site, naming the value's own type.
   */
  assocConstValue(head: string, member: string, span: Span, requireLength = false): number | undefined {
    let traitName: string | undefined;
    let concrete: RhoType | undefined;
    if (head === "Self") {
      const resolved = this.resolveSelfConstTrait(member, span);
      if (resolved === undefined) return undefined;
      traitName = resolved.traitName;
      concrete = resolved.concrete;
    } else {
      // A type-parameter head. Outside a generic instantiation (no active
      // bounds or bindings) — or under a head that is no bound parameter —
      // the spelling names nothing the length law reads, and refuses with
      // the shape named (the length grammar has no other reading, unlike a
      // dotted type's module path).
      const bound =
        this.activeBounds !== undefined
          ? this.activeBounds.find((b) => b.param === head)
          : undefined;
      if (this.typeBindings === undefined || bound === undefined) {
        this.error(
          `'${head}.${member}' reads no associated const here — a fixed-array length takes a plain integer literal, or a bound trait's const through a type parameter of the generic declaration ('T.${member}' with 'T: <the trait>' on the declaration)`,
          span,
          "E0231",
        );
        return undefined;
      }
      const closureTraits = this.boundTraitClosure(head);
      const declaring = closureTraits.filter(
        (t) => this.assocMemberOf(this.traits.get(t) ?? EMPTY_TRAIT, member) === "const",
      );
      if (declaring.length !== 1) {
        this.error(
          declaring.length === 0
            ? `no bound of '${head}' declares an associated const '${member}' — a fixed-array length reads a bound trait's const (a supertrait's included), and none of (${closureTraits.map((t) => `'${t}'`).join(", ")}) declares it`
            : `the length '${head}.${member}' is ambiguous: bound traits ${declaring.map((t) => `'${t}'`).join(" and ")} each declare an associated const '${member}'`,
          span,
          "E0231",
        );
        return undefined;
      }
      traitName = declaring[0]!;
      concrete = this.typeBindings.get(head);
      if (concrete === undefined) {
        this.error(
          `the length '${head}.${member}' resolves at an instantiation of the generic declaration; no concrete type is bound to '${head}' here`,
          span,
          "E0231",
        );
        return undefined;
      }
    }
    return this.assocConstValueFor(traitName!, concrete!, member, span, requireLength);
  }

  /**
   * The bound traits a type parameter's bound reaches: the written traits
   * first, then their transitive supertraits — every trait the bound
   * offers its members to the projection reads, the same closure the
   * receiverless calls walk.
   */
  boundTraitClosure(head: string): string[] {
    const bound = this.activeBounds?.find((b) => b.param === head);
    if (bound === undefined) return [];
    const ordered: string[] = [];
    for (const t of bound.traits) {
      if (!this.traits.has(t.name)) continue; // reported at the declaration
      if (!ordered.includes(t.name)) ordered.push(t.name);
      for (const sup of this.supertraitClosure(t.name)) {
        if (this.traits.has(sup) && !ordered.includes(sup)) ordered.push(sup);
      }
    }
    return ordered;
  }

  /**
   * The compile-time value of associated const `member` read through
   * `traitName`'s impl for `concrete`: the resolution/fold core the
   * head-based spellings share (the bound parameter `T.TAG`, the
   * projection-chain hop `T.Compute.LANES`). Undefined after reporting.
   */
  assocConstValueFor(traitName: string, concrete: RhoType, member: string, span: Span, requireLength = false): number | undefined {
    const key = typeName(concrete);
    const concreteTable = this.assocConstBindings.get(traitName!)?.get(key)?.get(member);
    if (concreteTable !== undefined) {
      const v = this.foldAssocConst(member, concreteTable, span, requireLength);
      if (v !== undefined) this.recordAssocUse(traitName!, member, span);
      return v;
    }
    // A generic template impl: materialize the binding for the instance.
    if (concrete.kind !== "struct" && concrete.kind !== "enum") {
      this.noImplForProjection(traitName!, member, concrete, span);
      return undefined;
    }
    const base = concrete.def.genericBase;
    const templates =
      base !== undefined ? this.genericTraitImpls.get(base)?.get(traitName!) : undefined;
    const template =
      templates?.find((t) => (t.assocConsts ?? []).some((b) => b.name === member)) ?? templates?.[0];
    const binding = template?.assocConsts?.find((b) => b.name === member);
    const genericDecl =
      base !== undefined
        ? this.genericStructs.get(base) ?? this.genericEnums.get(base) ?? undefined
        : undefined;
    if (template === undefined || binding === undefined || genericDecl?.typeParams === undefined || concrete.def.typeArgs === undefined) {
      this.noImplForProjection(traitName!, member, concrete, span);
      return undefined;
    }
    const prevBindings = this.typeBindings;
    const bindings = new Map<string, RhoType>();
    genericDecl.typeParams.forEach((param, i) => bindings.set(param, concrete.def.typeArgs![i]!));
    this.typeBindings = bindings;
    let bindingType: RhoType;
    try {
      bindingType = this.resolveTypeExpr(binding.type);
    } finally {
      this.typeBindings = prevBindings;
    }
    if (bindingType.kind === "error") return undefined;
    // The binding must spell the trait's declared type exactly — the same
    // law the concrete collection enforces at the impl (E0235) — and the
    // initializer must be expression-checked before the fold reads it: the
    // fold's literal arms answer through the checked per-expression types,
    // so an unchecked initializer would refuse every read with the fold's
    // own refusal instead of folding.
    const traitConst = this.traits.get(traitName!)?.assocConsts?.find((m) => m.name === member);
    if (traitConst !== undefined) {
      const traitDeclared = this.resolveTypeExpr(traitConst.type);
      if (traitDeclared.kind !== "error" && !typesEqual(bindingType, traitDeclared)) {
        this.error(
          `the binding of associated const '${member}' declares '${typeName(bindingType)}', but trait '${traitName}' declares '${typeName(traitDeclared)}' — the impl must spell the trait's type`,
          binding.type.span,
          "E0235",
        );
        return undefined;
      }
    }
    const initType = this.checkExpr(binding.init, bindingType);
    if (initType.kind !== "error") {
      this.unify(initType, bindingType, binding.init.span, `associated const '${member}'`);
    }
    const entry = { type: bindingType, init: binding.init };
    const table = this.assocConstBindings.get(traitName!) ?? new Map();
    this.assocConstBindings.set(traitName!, table);
    const byType = table.get(key) ?? new Map();
    if (!byType.has(member)) byType.set(member, entry);
    table.set(key, byType);
    const v = this.foldAssocConst(member, entry, span, requireLength);
    if (v !== undefined) this.recordAssocUse(traitName!, member, span);
    return v;
  }

  /**
   * Fold one associated const binding's initializer to its scalar value (the
   * first read caches it). The initializer was expression-checked at the
   * impl's collection; the fold reads the full constant registry, so a
   * constant-expression initializer over top-level constants answers
   * regardless of the collection order.
   */
  foldAssocConst(
    member: string,
    entry: { type: RhoType; init: import("../ast.js").Expr; value?: ConstScalarValue },
    span: Span,
    requireLength = false,
  ): number | undefined {
    if (entry.value !== undefined) return this.assocIntValue(member, entry.value, span, requireLength);
    const outcome = foldConstInit(this, entry.init, entry.type);
    if (!outcome.ok) {
      if (!outcome.reported) {
        this.error(
          `the binding of associated const '${member}' must fold to a compile-time value — a literal of the declared type, or a constant expression over constants of scalar type`,
          entry.init.span,
          "E0235",
        );
      }
      return undefined;
    }
    if (outcome.value.k === "int" || outcome.value.k === "float" || outcome.value.k === "bool" || outcome.value.k === "char" || outcome.value.k === "string") {
      entry.value = outcome.value;
    } else {
      this.error(
        `the binding of associated const '${member}' must fold to a scalar — its type declares an integer, and every projection reads the value into a type position`,
        entry.init.span,
        "E0235",
      );
      return undefined;
    }
    return this.assocIntValue(member, entry.value, span, requireLength);
  }

  /**
   * The integer reading of a folded associated const: at a length site the
   * value must be a positive integer a fixed array can lay out; an
   * expression-position / const-argument read (`T.TAG`) accepts any integer
   * the declared type carries, zero and negative included.
   */
  assocIntValue(member: string, value: ConstScalarValue, span: Span, requireLength = true): number | undefined {
    if (value.k !== "int") {
      this.error(
        requireLength
          ? `a fixed-array length needs an integer: associated const '${member}' folds to a non-integer value, and the length reads an integer binding`
          : `the associated const '${member}' folds to a non-integer value '${value.k}' — a use reads the declared integer scalar`,
        span,
        "E0235",
      );
      return undefined;
    }
    const n = typeof value.value === "bigint" ? Number(value.value) : value.value;
    if (!Number.isSafeInteger(n) || (requireLength && n <= 0)) {
      this.error(
        requireLength
          ? `the associated const '${member}' answers ${value.value}, which is not a legal fixed-array length — a length is a positive integer the machine's memory can lay out`
          : `the associated const '${member}' answers ${value.value}, which does not fit a machine integer`,
        span,
        "E0235",
      );
      return undefined;
    }
    return n;
  }

  // ------------------------------------------------------------------
  // Bound constraints
  // ------------------------------------------------------------------

  /**
   * Declaration-time validation of a bound's associated-type constraints
   * (`T: Iter[Item = i32]`): every constrained name must be an associated
   * TYPE the trait declares, and the required binding must resolve as a type
   * in the declaring scope.
   */
  validateAssocConstraints(
    bounds: TypeParamBound[] | undefined,
    params: string[],
    declName: string,
  ): void {
    for (const bound of bounds ?? []) {
      for (const trait of bound.traits) {
        if (trait.assoc === undefined) continue;
        const traitDecl = this.traits.get(trait.name);
        if (traitDecl === undefined) continue; // reported at declaration
        for (const constraint of trait.assoc) {
          // The binary operator traits' `Rhs` is the one member a bound's
          // constraint cannot pin: a type may carry several impls binding
          // different right-hand types, so the constraint names one binding
          // of many — the operator resolves by the operand pair instead,
          // and the right-hand-specific algorithm is the generic impl
          // block's to spell.
          if (constraint.name === "Rhs" && isBinaryOperatorTrait(trait.name)) {
            this.error(
              `'Rhs' is not a constraint on a '${trait.name}' bound — a type may carry several impls of the trait binding different right-hand types ('impl ${trait.name}[f64] for T' beside the un-named one), so the constraint names one binding of many; the operator resolves by the operand pair, and a right-hand-specific algorithm bounds nothing — write the impl block over the type`,
              constraint.nameSpan,
              "E0235",
            );
            continue;
          }
          if (this.assocMemberOf(traitDecl, constraint.name) !== "type") {
            this.error(
              `'${constraint.name}' is not an associated type of trait '${trait.name}' — a bound's constraint pins a member the trait declares with 'type ${constraint.name};'`,
              constraint.nameSpan,
              "E0235",
            );
            continue;
          }
          this.validateTypeExprInScope(
            constraint.type,
            params,
            `the constraint '${constraint.name} = ...' on '${bound.param}: ${trait.name}' of '${declName}'`,
          );
          this.recordAssocUse(trait.name, constraint.name, constraint.nameSpan);
        }
      }
    }
  }

  /**
   * Instantiation-time constraint checks, the bound law's projection half:
   * every constraint on a bound's trait must match the impl's binding for
   * the concrete argument exactly (the type equality law). A mismatching
   * binding refuses at the instantiation, naming the trait, the member, the
   * required type and the binding the impl actually makes.
   */
  checkAssocConstraintsSatisfied(
    bounds: TypeParamBound[] | undefined,
    bindings: Map<string, RhoType>,
    span: Span,
    declName: string,
  ): void {
    for (const bound of bounds ?? []) {
      const concrete = bindings.get(bound.param);
      if (concrete === undefined || concrete.kind === "error") continue;
      for (const trait of bound.traits) {
        if (trait.assoc === undefined) continue;
        const traitDecl = this.traits.get(trait.name);
        if (traitDecl === undefined) continue;
        for (const constraint of trait.assoc) {
          if (this.assocMemberOf(traitDecl, constraint.name) !== "type") continue;
          const actual = this.materializeAssocType(trait.name, constraint.name, concrete, span);
          if (actual === undefined) continue; // reported at the projection
          this.recordAssocUse(trait.name, constraint.name, constraint.nameSpan);
          const required = this.resolveTypeExpr(constraint.type);
          if (required.kind === "error") continue;
          if (!typesEqual(actual, required)) {
            this.error(
              `the impl of '${trait.name}' for '${typeName(concrete)}' binds '${constraint.name}' as '${typeName(actual)}', but the bound of '${bound.param}' in '${declName}' requires '${typeName(required)}' — a use site that constrains the associated type only accepts impls binding exactly that type`,
              span,
              "E0231",
            );
          }
        }
      }
    }
  }
};

}

export const EMPTY_TRAIT: TraitDecl = {
  kind: "TraitDecl",
  isPub: true,
  name: "<error>",
  nameSpan: { start: 0, end: 0 },
  methods: [],
  span: { start: 0, end: 0 },
};

