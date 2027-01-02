// The type checker, the generic-method call path: methods with type
// parameters of their own (an inherent impl's `fn map[V](...)`, the same
// shape in an ext block), the partial inherent impls' most-specific
// resolution, and the ext blocks' per-instantiation materialization. The
// collection laws live in impls.ts; this module answers call sites —
// 

import {
  CallExpr,
  Expr,
  ExtDecl,
  FieldExpr,
  FnDecl,
  TraitMethodSig,
  TypeParamBound,
} from "../ast.js";
import { Span } from "../span.js";
import {
  ConstArgValue,
  constArgText,
  EnumType,
  FnSignature,
  RhoType,
  StructType,
  displayTypeName,
  isInlineEnum,
  isValueStruct,
  typeName,
  typesEqual,
} from "../types.js";
import { Checker, FnContext } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { implMethodShellOf } from "./impl-sig.js";
import { implBlockHeaderSpelling } from "./impls.js";
import { indexNoTrapAnswer, isBinaryOperatorTrait, writtenNoTrapAnswerShape } from "./trait-decls.js";
import { traitMethodSlotOf, traitMethodTemplateOf } from "./trait-template.js";
import { formatConstDefault } from "../format.js";
import { deepCloneAst, typeExprMentionsAny } from "./mono-helpers.js";
import { isTypelessCollectionCtor } from "./mono.js";
import { GenericImplEntry, MethodTemplate } from "./records.js";

export function WithGenMethods<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The equally-specific inherent-impl ambiguities already reported, keyed
   * by (base, method, call-span). One call site resolves through two
   * independent probes — the method-template lookup first, then the eager
   * per-site materialization — and both consult the same impl registry, so
   * both would report the same refusal byte-for-byte at the same span. One
   * diagnostic per root cause is the established law: the first probe
   * reports, the second sees the site's key and stays silent. The key
   * carries the span, so every OTHER call site (its own span) still
   * re-runs, re-reports, and re-points its reader at the pair — the
   * per-site law the template cache's withholding keeps.
   */
  reportedAmbiguousImplCalls = new Set<string>();

  /**
   * The bound-refusal sites already reported (E0237), keyed by (base,
   * method, call-span) — the same dedup law the ambiguity set rides: the
   * resolution probes share the registry, and a call site that walks into
   * the no-method funnel twice must not read the missing bound twice.
   */
  reportedBoundRefusalCalls = new Set<string>();

  /**
   * The inherent impls of `base` whose pattern matches the instance's
   * arguments, most specific first. A match: every free position is free
   * (the pattern leaves that parameter open) and every fixed position
   * typesEqual's the instance's argument. Specificity is the fixed
   * positions: entry A outranks B when A fixes a strict superset of B's
   * fixed positions — every shared fixed position is typesEqual by the
   * match, so the order is total over the matching set's ranks.
   */
  matchingGenericImpls(base: string, args: RhoType[], constArgs?: (ConstArgValue | undefined)[]): GenericImplEntry[] {
    // One filter+sort per distinct (base, arguments): the impl tables freeze
    // after collection, before any body check, and the key spells the same
    // canonical answers the instantiation interned the instance under —
    // `typeName` per type position (equal spellings imply `typesEqual`),
    // `constArgText` per const position — so every call site and instance
    // materialization over the same arguments shares the one match list.
    const cacheKey = `${base}\u0000${args.map(typeName).join(",")}\u0000${
      constArgs?.map((c) => (c === undefined ? "" : constArgText(c))).join(",") ?? ""
    }`;
    const cached = this.genericImplMatchCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const params = this.genericParamsOf(base);
    const matches = (this.genericImpls.get(base) ?? []).filter((entry: GenericImplEntry) => {
      // The candidate gate: a block's own bounds hold only where the
      // instance's type argument carries them — a bound-dropped block is no
      // candidate at all (its methods never dispatch here; the E0237 voice
      // names the missing bound at the call). Bounds never specialize.
      if (entry.bounds !== undefined && !this.boundsCarriedByArgs(entry.bounds, args, params)) return false;
      return entry.free.every((f: boolean, i: number) => {
        if (f) return true;
        // A fixed const position compares by VALUE (`impl Mat[3, 2]`
        // matches only the `Mat[3, 2]` instance); a fixed type position
        // compares by type equality.
        const c = entry.fixedConst?.[i];
        if (c !== undefined) return constArgs?.[i] !== undefined && constArgText(constArgs[i]!) === constArgText(c);
        return typesEqual(entry.fixed[i]!, args[i]!);
      });
    });
    // Stable most-specific-first order: rank by fixed-position count, then
    // the fixed masks (a superset ranks before the subset it contains).
    const maskOf = (entry: GenericImplEntry): string => entry.free.map((f: boolean) => (f ? "0" : "1")).join("");
    const sorted = matches.sort((a, b) => {
      const fa = a.free.filter((f: boolean) => !f).length;
      const fb = b.free.filter((f: boolean) => !f).length;
      if (fa !== fb) return fb - fa; // more fixed positions first
      return maskOf(b).localeCompare(maskOf(a)); // superset masks first
    });
    this.genericImplMatchCache.set(cacheKey, sorted);
    return sorted;
  }

  /**
   * The resolved impl for `methodName`: the most specific MATCHING entry
   * that declares it, when that entry outranks every other declaring one.
   * The order is most-specific-first, so the first declaring entry is the
   * candidate; another declaring entry it does not dominate (an
   * incomparable fixed-set shape) is the equally-specific ambiguity the law
   * refuses — E0208, naming both headers. Entries the candidate dominates
   * never dispatch; entries behind it only declare nothing.
   */
  declaringEntries(entries: GenericImplEntry[], methodName: string, span: Span, base: string): GenericImplEntry[] {
    const declaring = entries.filter((e: GenericImplEntry) =>
      e.decl.methods.some((m: FnDecl) => m.name === methodName),
    );
    if (declaring.length <= 1) return declaring;
    // o dominates e when o fixes every position e fixes (the shared fixed
    // positions are typesEqual by the match).
    const dominates = (o: GenericImplEntry, e: GenericImplEntry): boolean =>
      e.free.every((eFixes: boolean, i: number) => eFixes || !o.free[i]);
    const first = declaring[0]!;
    const rival = declaring.find(
      (e: GenericImplEntry) => e !== first && !dominates(first, e) && !dominates(e, first),
    );
    if (rival !== undefined) {
      // The same call site reaches here through both resolution probes; the
      // first report is the site's one diagnostic, the repeat stays silent.
      const siteKey = `${base}\u0000${methodName}\u0000${span.start}\u0000${span.end}`;
      if (this.reportedAmbiguousImplCalls.has(siteKey)) return [];
      this.reportedAmbiguousImplCalls.add(siteKey);
      const params = this.genericParamsOf(base);
      const spell = (e: GenericImplEntry) => this.implHeaderSpelling(base, e.free, e.fixed, params, e.fixedConst);
      const diag = this.error(
        `the call on this instance matches two equally specific inherent impls of '${base}' that both declare '${methodName}' — '${spell(first)}' and '${spell(rival)}' — and neither outranks the other; fix another subset of the parameters in one of them, or rename one method`,
        span,
        "E0208",
        { data: { fix: "remove-impl" } },
      );
      this.noteOn(diag, rival.decl.span, "the second equally specific impl sits here");
      return [];
    }
    return [first];
  }

  /** The type's own parameter names, for the diagnostics' header spellings. */
  genericParamsOf(base: string): string[] {
    return (this.genericStructs.get(base) ?? this.genericEnums.get(base))?.typeParams ?? [];
  }

  /**
   * The missing-bound refusal (E0237) for a call the resolution dropped:
   * `base`'s impl tables carry a block that DECLARES `methodName`, whose
   * pattern matches the instance's arguments, but whose own bounds the
   * instance's type arguments do not carry. The refusal names the missing
   * bound and the block (the record's law: a bound an impl block adds
   * resolves its members only where the instance's type argument carries
   * it). Answers true when it reported, so the caller keeps the ordinary
   * no-method voice silent at this site. The dedup set rides the same law
   * the ambiguity set does — one diagnostic per (base, method, call site).
   */
  boundDroppedImplVoice(base: string, args: RhoType[], methodName: string, span: Span): boolean {
    const params = this.genericParamsOf(base);
    const findMissing = (
      bounds: TypeParamBound[],
    ): { bound: TypeParamBound; traitName: string; argText: string } | undefined => {
      for (const bound of bounds) {
        const idx = params.indexOf(bound.param);
        const concrete = idx >= 0 ? args[idx] : undefined;
        if (concrete === undefined || concrete.kind === "error") continue;
        for (const trait of bound.traits) {
          if (!this.traits.has(trait.name)) continue;
          if (!this.hasTraitImpl(trait.name, concrete) && !this.builtinBoundHolds(trait.name, concrete)) {
            return { bound, traitName: trait.name, argText: typeName(concrete) };
          }
        }
      }
      return undefined;
    };
    let missing: { bound: TypeParamBound; traitName: string; argText: string } | undefined;
    let blockSpelling: string | undefined;
    // The inherent half: a pattern-matching block whose bounds drop out.
    for (const entry of this.genericImpls.get(base) ?? []) {
      if (entry.bounds === undefined || entry.bounds.length === 0) continue;
      if (!entry.decl.methods.some((m: FnDecl) => m.name === methodName)) continue;
      const patternMatches = entry.free.every((f: boolean, i: number) => {
        if (f) return true;
        return typesEqual(entry.fixed[i]!, args[i]!);
      });
      if (!patternMatches) continue;
      if (this.boundsCarriedByArgs(entry.bounds, args, params)) continue;
      missing = findMissing(entry.bounds);
      blockSpelling = implBlockHeaderSpelling(entry.decl, base);
      break;
    }
    // The trait template half: the first declaring template with uncarried
    // bounds is the answer (the binary operator traits' Rhs-keyed
    // templates share the walk).
    if (missing === undefined) {
      for (const [trait, entries] of this.genericTraitImpls.get(base) ?? []) {
        for (const impl of entries) {
          if (impl.typeParamBounds === undefined || impl.typeParamBounds.length === 0) continue;
          if (!impl.methods.some((m: FnDecl) => m.name === methodName)) continue;
          if (this.boundsCarriedByArgs(impl.typeParamBounds, args, params)) continue;
          missing = findMissing(impl.typeParamBounds);
          blockSpelling = implBlockHeaderSpelling(impl, base);
          break;
        }
        void trait;
        if (missing !== undefined) break;
      }
    }
    if (missing === undefined || blockSpelling === undefined) return false;
    const siteKey = `${base}\u0000${methodName}\u0000${span.start}\u0000${span.end}`;
    if (this.reportedBoundRefusalCalls.has(siteKey)) return true;
    this.reportedBoundRefusalCalls.add(siteKey);
    this.error(
      `the call's instance does not carry the bound the block needs: '${missing.argText}' does not implement '${missing.traitName}', so '${blockSpelling}' — which declares '${methodName}' — is no candidate for this instance (its members resolve only where the type argument carries the block's bound); implement '${missing.traitName}' for '${missing.argText}' beside the block, or call a method of a block whose bound holds`,
      span,
      "E0237",
    );
    return true;
  }

  /**
   * The already-materialized method of an instance, with the collision law
   * the eager paths share: a name taken by a trait impl method of the same
   * instantiation refuses (one body per mangled name), a same-named
   * inherent materialization answers as the cache hit.
   */
  materializedMethod(mangled: string, key: string, methodName: string, nameSpan: Span): FnSignature | undefined {
    const existing = this.functions.get(mangled);
    if (existing === undefined) return undefined;
    if (existing.traitName !== undefined && !existing.isImplMethod) {
      this.error(
        `method '${methodName}' is already defined on '${key}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
        nameSpan,
        "E0231",
      );
    }
    return existing;
  }

  /**
   * The generic method template for `methodName` on `instance`, when the
   * resolved declaration carries type parameters of its own. The resolution
   * is a pure function of the frozen impl/ext tables and the interned
   * instance, so one run per (instance, method) answers every call site
   * through `methodTemplateCache`; an answer that emitted a diagnostic (the
   * equally-specific ambiguity) never stores, and every site re-runs and
   * re-reports it. The eager `methods` table cannot front-run this probe:
   * it caches the LAST materialization of a method name, and a second call
   * binding different own type arguments must resolve a fresh template.
   */
  /**
   * The builtin container an ext block may target, read off a receiver
   * value: the base name the ext registry keys and the instance's type
   * arguments in the target's parameter order. Undefined for every
   * receiver the ext-block law does not serve (a user struct or enum takes
   * its own path; the primitives and string carry no ext surface).
   */
  builtinExtInstanceOf(instance: RhoType): { base: string; args: RhoType[] } | undefined {
    switch (instance.kind) {
      case "array":
        return { base: "Array", args: [instance.elem] };
      case "map":
        return { base: "Map", args: [instance.key, instance.val] };
      case "set":
        return { base: "Set", args: [instance.elem] };
      case "bytes":
        return { base: "Bytes", args: [] };
      default:
        return undefined;
    }
  }

  findMethodTemplate(
    instance: RhoType,
    methodName: string,
    span: Span,
  ): MethodTemplate | undefined {
    const cacheKey = `${typeName(instance)}\u0000${methodName}`;
    const cached = this.methodTemplateCache.get(cacheKey);
    if (cached !== undefined) return cached ?? undefined;
    const before = this.diagnostics.length;
    const template = this.resolveMethodTemplate(instance, methodName, span);
    // The length check is the store law; `truncated` keeps it honest past
    // the diagnostic cap, where a dropped error leaves the length frozen.
    if (this.diagnostics.length === before && !this.truncated) {
      this.methodTemplateCache.set(cacheKey, template ?? null);
    }
    return template;
  }

  /** The uncached template resolution `findMethodTemplate` memoizes. */
  resolveMethodTemplate(
    instance: RhoType,
    methodName: string,
    span: Span,
  ): MethodTemplate | undefined {
    // The builtin containers' ext templates: an ext method with type
    // parameters of its own on a builtin target (`ext[T] Array[T] { fn
    // map[U](self, f: (T) -> U) ... }`) materializes per call site exactly
    // like a user generic's — the receiver's shape carries the instance's
    // arguments, the header law keeps every block parameter free, so the
    // owner bindings are positional. The builtin vocabulary answered
    // before this probe (the caller's dispatch order); the ext surface is
    // the miss that follows it.
    if (instance.kind !== "struct" && instance.kind !== "enum") {
      const inst = this.builtinExtInstanceOf(instance);
      if (inst === undefined) return undefined;
      for (const ext of this.extImpls.get(inst.base) ?? []) {
        const method: FnDecl | undefined = ext.methods.find((m: FnDecl) => m.name === methodName);
        if (method === undefined || !this.isGenericDecl(method.typeParams)) continue;
        const ownerBindings = new Map<string, RhoType>();
        (ext.typeParams ?? []).forEach((param: string, i: number) => ownerBindings.set(param, inst.args[i]!));
        return {
          method,
          ownerParams: ext.typeParams ?? [],
          ownerBindings,
          ownParams: method.typeParams ?? [],
          instanceType: instance,
          // The mangled base carries the receiver's CONCRETE spelling, not
          // the bare container name: one body per distinct instantiation
          // means the owner bindings ride the key, exactly as a generic
          // struct's own methods ride `instance.def.name` (`Array[i32]__map`
          // and `Array[string]__map` are two instances, never one — a bare
          // `Array__map` keyed the second call onto the first's body and
          // type-checked the call site against a signature whose element
          // type belonged to the other instantiation, so the compiled reads
          // strode by the wrong element).
          mangleBase: `${typeName(instance)}__${methodName}`,
          displayKey: typeName(instance),
          originLabel: `ext[${(ext.typeParams ?? []).join(", ")}] ${inst.base}[${(ext.typeParams ?? []).join(", ")}]`,
        };
      }
      return undefined;
    }
    const base = instance.def.genericBase;
    const args = instance.def.typeArgs;
    if (base === undefined || args === undefined) {
      // A concrete type's own-parameter method (an inherent `impl Suite`, a
      // trait impl serving a generic requirement, or an `ext Circle` block):
      // the collection registered the declaration in the per-call-site
      // template table with no owner bindings to fix, so the call infers the
      // method's own parameters from its arguments — exactly the generic
      // impl's shape minus the owner family. The trait-impl entry carries
      // the trait's name onto every materialized signature (the
      // static-dispatch law's table).
      const inherent = this.concreteGenericMethods.get(instance.def.name)?.get(methodName);
      const traitServed = inherent === undefined ? this.traitGenericMethods.get(instance.def.name)?.get(methodName) : undefined;
      const method = inherent ?? traitServed?.decl;
      if (method === undefined) return undefined;
      return {
        method,
        ownerParams: [],
        ownerBindings: new Map(),
        ownParams: method.typeParams ?? [],
        instanceType: instance,
        mangleBase: `${instance.def.name}__${methodName}`,
        displayKey: displayTypeName(instance.def.name),
        originLabel: `impl ${instance.def.name}`,
        ...(inherent === undefined && traitServed !== undefined ? { traitName: traitServed.traitName } : {}),
      };
    }
    const entries = this.matchingGenericImpls(base, args, instance.def.constArgs);
    const resolved = this.declaringEntries(entries, methodName, span, base);
    if (resolved.length === 1) {
      const entry = resolved[0]!;
      const method = entry.decl.methods.find((m) => m.name === methodName)!;
      if (!this.isGenericDecl(method.typeParams)) return undefined;
      const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
      if (genericDecl === undefined || genericDecl.typeParams === undefined) return undefined;
      const ownerBindings = new Map<string, RhoType>();
      genericDecl.typeParams.forEach((param, i) => ownerBindings.set(param, args[i]!));
      return {
        method,
        ownerParams: genericDecl.typeParams,
        ownerBindings,
        ownParams: method.typeParams ?? [],
        instanceType: instance,
        mangleBase: `${instance.def.name}__${methodName}`,
        displayKey: displayTypeName(instance.def.name),
        originLabel: `impl ${base}[${this.implHeaderSpellingArgs(entry, genericDecl.typeParams)}]`,
      };
    }
    // A concrete-instantiation trait impl (`impl Make for Box[i32]`) registers
    // under the instance's own key: the owner family is already concrete in
    // its header, so the call binds only the method's own parameters.
    const servedInstance = this.traitGenericMethods.get(displayTypeName(instance.def.name))?.get(methodName);
    if (servedInstance !== undefined) {
      return {
        method: servedInstance.decl,
        ownerParams: [],
        ownerBindings: new Map(),
        ownParams: servedInstance.decl.typeParams ?? [],
        instanceType: instance,
        mangleBase: `${instance.def.name}__${methodName}`,
        displayKey: displayTypeName(instance.def.name),
        originLabel: `impl ${displayTypeName(instance.def.name)}`,
        traitName: servedInstance.traitName,
      };
    }
    // The generic trait impl templates (`impl Builder for Box[T]`): one per
    // (trait, base) — coherence — so the template declaring the method with
    // its own parameters answers (the inherent probes above had their
    // chance, and the collection's uniqueness law left one declaring impl
    // per name). The receiver binds the base's parameters; the call binds
    // the method's own; the trait's name rides every materialized signature.
    for (const [traitName, entries] of this.genericTraitImpls.get(base) ?? []) {
      for (const implDecl of entries) {
        // The candidate gate: a bounded template's members resolve only where
        // the instance's type argument carries the template's own bounds.
        if (implDecl.typeParamBounds !== undefined && implDecl.typeParamBounds.length > 0) {
          if (!this.boundsCarriedByArgs(implDecl.typeParamBounds, args, this.genericParamsOf(base))) continue;
        }
        const method: FnDecl | undefined = implDecl.methods.find((m) => m.name === methodName);
        if (method === undefined || !this.isGenericDecl(method.typeParams)) continue;
        const genericDecl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
        if (genericDecl === undefined || genericDecl.typeParams === undefined) continue;
        const ownerBindings = new Map<string, RhoType>();
        genericDecl.typeParams.forEach((param, i) => ownerBindings.set(param, args[i]!));
        return {
          method,
          ownerParams: genericDecl.typeParams,
          ownerBindings,
          ownParams: method.typeParams ?? [],
          instanceType: instance,
          mangleBase: `${instance.def.name}__${methodName}`,
          displayKey: displayTypeName(instance.def.name),
          originLabel: `impl ${traitName} for ${base}[${genericDecl.typeParams.join(", ")}]`,
          traitName,
        };
      }
    }
    // The ext blocks: every ext of the base matches every instantiation
    // (the header law keeps all parameters free), and the collection's
    // uniqueness law leaves one declaring ext per method name.
    for (const ext of this.extImpls.get(base) ?? []) {
      const method: FnDecl | undefined = ext.methods.find((m: FnDecl) => m.name === methodName);
      if (method === undefined || !this.isGenericDecl(method.typeParams)) continue;
      const ownerBindings = new Map<string, RhoType>();
      (ext.typeParams ?? []).forEach((param: string, i: number) => ownerBindings.set(param, args[i]!));
      return {
        method,
        ownerParams: ext.typeParams ?? [],
        ownerBindings,
        ownParams: method.typeParams ?? [],
        instanceType: instance,
        mangleBase: `${instance.def.name}__${methodName}`,
        displayKey: displayTypeName(instance.def.name),
        originLabel: `ext[${(ext.typeParams ?? []).join(", ")}] ${base}[${(ext.typeParams ?? []).join(", ")}]`,
      };
    }
    return undefined;
  }

  /** The pattern's argument spellings, for a diagnostic header. */
  implHeaderSpellingArgs(entry: GenericImplEntry, params: string[]): string {
    return entry.free
      .map((f: boolean, i: number) => {
        if (f) return params[i]!;
        const c = entry.fixedConst?.[i];
        return c !== undefined ? constArgText(c) : typeName(entry.fixed[i]!);
      })
      .join(", ");
  }

  /** The header spelling of a pattern, delegating to the impl collector's. */
  implHeaderSpelling(
    base: string,
    free: boolean[],
    fixed: (RhoType | undefined)[],
    params: string[],
    fixedConst?: (ConstArgValue | undefined)[],
  ): string {
    const args = free.map((f, i) => {
      if (f) return params[i]!;
      const c = fixedConst?.[i];
      return c !== undefined ? constArgText(c) : typeName(fixed[i]!);
    });
    return `impl ${base}[${args.join(", ")}]`;
  }

  /**
   * The call-site law for a method with type parameters of its own: the
   * receiver binds the owner's parameters (the instance's arguments), the
   * call's explicit type arguments pin the method's own parameters (a
   * prefix — the unpinned tail keeps inferring), and every further
   * parameter infers structurally from its argument, exactly a generic
   * function call's two-pass law (the light closures and the type-less
   * collection arguments defer until the parameters they need are bound).
   * A parameter nothing binds refuses naming the valve and the explicit
   * spelling. The bounds re-check runs per call; then the instance
   * materializes under the union of the owner's and the method's bindings,
   * mangled with the own bindings' spellings
   * (`Lazy[i32, string]__map__f64`).
   */
  materializeGenericMethodCall(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: RhoType,
    template: MethodTemplate,
    _expected: RhoType | undefined,
  ): RhoType {
    const { method, ownerParams, ownerBindings, ownParams, instanceType, mangleBase, displayKey, traitName } = template;
    const bindings = new Map<string, RhoType | undefined>(ownParams.map((p) => [p, undefined]));
    for (const [k, v] of ownerBindings) bindings.set(k, v);

    // Explicit type arguments pin their parameters up front, positionally
    // over the method's OWN list (`xs.map[V](...)`), possibly a prefix. A
    // longer list than the declaration takes refuses (E0227), naming both
    // counts.
    let pinned: Set<string> | undefined;
    if (expr.typeArgs !== undefined) {
      if (expr.typeArgs.length > ownParams.length) {
        this.error(
          `method '${displayKey}.${method.name}' declares ${ownParams.length} type parameter(s), found ${expr.typeArgs.length} explicit type argument(s)`,
          this.typeArgsSpan(expr),
          "E0227",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      const resolved: RhoType[] = [];
      let resolvedAll = true;
      for (const te of expr.typeArgs) {
        const t = this.resolveTypeExpr(te);
        if (t.kind === "error") resolvedAll = false;
        else resolved.push(t);
      }
      if (!resolvedAll) {
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      pinned = new Set<string>();
      ownParams.forEach((p, i) => {
        if (i < resolved.length) {
          bindings.set(p, resolved[i]!);
          pinned!.add(p);
        }
      });
    }

    // Trailing defaults fill at the call site (the same law a plain method
    // call lives by); a default never mentions a type parameter, but its
    // PARAMETER's type may — the clones sit after the written arguments.
    const methodParams = method.params;
    const expectedArgCount = Math.max(0, methodParams.length - 1);
    const methodRequired = Math.max(0, Checker.requiredArgCount(methodParams) - 1);
    if (expr.args.length < methodRequired || expr.args.length > expectedArgCount) {
      const firstDefault = methodParams.findIndex((p) => p.defaultValue !== undefined);
      this.error(
        firstDefault > 0
          ? `method '${displayKey}.${method.name}' expects between ${firstDefault - 1} and ${expectedArgCount} argument(s), found ${expr.args.length} — the trailing parameters with '= expr' defaults may be omitted`
          : `method '${displayKey}.${method.name}' expects ${expectedArgCount} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0231",
      );
    }
    const selfOffset = 1; // params[0] is `self`
    const argDecls = methodParams.slice(selfOffset);
    const written = expr.args;
    let genericFills: Expr[] | undefined;
    const fillsNeeded = argDecls.length - written.length;
    if (fillsNeeded > 0 && written.length >= methodRequired) {
      genericFills = Checker.trailingDefaultFills(argDecls, written.length);
      if (genericFills !== undefined) this.defaultArgs.set(expr, genericFills);
    }
    const allArgs = genericFills !== undefined ? [...written, ...genericFills] : written;

    const unpinnedNames = ownParams.filter((p) => !pinned?.has(p));
    const deferred: number[] = [];
    const binders = new Map<string, { expr: Expr; type: RhoType }>();
    for (let i = 0; i < allArgs.length; i++) {
      const arg = allArgs[i]!;
      const paramDecl = argDecls[i];
      const te = paramDecl?.type;
      const mentions = te !== undefined && typeExprMentionsAny(te, ownParams);
      const typelessCollection =
        (arg.kind === "ArrayLitExpr" && arg.elems.length === 0) ||
        (arg.kind === "MapLitExpr" && arg.entries.length === 0) ||
        isTypelessCollectionCtor(arg);
      if (mentions && ((arg.kind === "ClosureExpr" && arg.light !== undefined) || typelessCollection)) {
        deferred.push(i);
        continue;
      }
      let expectation: RhoType | undefined;
      if (te !== undefined && !typeExprMentionsAny(te, unpinnedNames)) {
        const prevBindings = this.typeBindings;
        this.typeBindings = bindings as Map<string, RhoType>;
        try {
          expectation = this.resolveTypeExpr(te);
        } finally {
          this.typeBindings = prevBindings;
        }
      }
      const argType = this.checkExpr(arg, expectation);
      if (te !== undefined) {
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${method.name}'`, pinned, arg, binders);
        // The concrete parameter's fixed-array width is the plain call's own
        // law (calls.ts's unify): a resolved expectation names an exact
        // length, and there is no widening between fixed-array widths, so a
        // mismatched argument refuses exactly as a plain call's argument
        // refuses. inferFromArg skips the length comparison when the
        // parameter spells it as a const expression (a const slot never
        // infers), so the pinned call's own comparison lives here — without
        // it a width-mismatched fixed array accepted at a generic-method
        // call lowers to invalid wasm (the group layouts disagree).
        if (
          expectation !== undefined &&
          expectation.kind === "struct" &&
          expectation.def.fixArray !== undefined &&
          argType.kind === "struct" &&
          argType.def.fixArray !== undefined &&
          argType.def.fixArray.n !== expectation.def.fixArray.n
        ) {
          this.unify(argType, expectation, arg.span, `argument ${i + 1} of '${method.name}'`, arg);
        }
      } else {
        this.checkExpr(arg, undefined);
      }
    }
    for (const i of deferred) {
      const arg = allArgs[i]!;
      const te = argDecls[i]!.type!;
      if (arg.kind !== "ClosureExpr") {
        const argType = this.checkExpr(arg, this.resolveTypeExprPartial(te, bindings));
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${method.name}'`, undefined, arg, binders);
        continue;
      }
      const argType = this.checkExpr(arg, this.partialFnExpected(te, bindings));
      this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${method.name}'`, undefined, arg, binders);
    }

    for (const name of ownParams) {
      if (bindings.get(name) === undefined) {
        this.error(
          `cannot infer type parameter '${name}' at this call; pass it explicitly — write '${this.fieldPathSpelling(callee)}[${ownParams.join(", ")}](...)' — or annotate the arguments`,
          expr.span,
          "E0226",
        );
        bindings.set(name, this.ctx.i32);
      }
    }

    // The method's own bounds re-check per call (`fn map[V: Show](...)`),
    // the same law a generic call lives by.
    const beforeBounds = this.diagnostics.length;
    this.checkBoundsSatisfied(method.typeParamBounds, bindings as Map<string, RhoType>, expr.span, method.name);
    if (this.diagnostics.length > beforeBounds) {
      return { kind: "error" };
    }

    const concrete = new Map<string, RhoType>(ownerBindings);
    for (const name of ownParams) concrete.set(name, bindings.get(name)!);
    const mangledOwn = ownParams.map((p) => typeName(concrete.get(p)!));
    // The instance key claims through the ownership law (`claimFnKey`): a
    // plain method's NAME can spell this very join (`A.f[i32]` and a plain
    // `A.f__i32` both spell `A__f__i32`), and the naming lints make neither
    // illegal — the identities differ, so the second arrival mints and both
    // bodies register and dispatch on their own keys.
    const mangled = this.claimFnKey(
      `${mangleBase}\u0000${method.name}\u0000own:${mangledOwn.join(",")}`,
      `${mangleBase}__${mangledOwn.join("__")}`,
    );
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) {
      this.error(
        `generic instantiation is runaway: the instance name of '${method.name}' exceeds ${Checker.MAX_MANGLED_NAME_LENGTH} characters, so a generic method recurses without converging`,
        expr.span,
        "E0228",
      );
      return { kind: "error" };
    }
    const existing = this.materializedMethod(mangled, displayKey, method.name, method.nameSpan);
    let sig = existing;
    if (sig === undefined) {
      const typeMethods = this.methods.get(displayKey) ?? new Map<string, FnSignature>();
      this.methods.set(displayKey, typeMethods);
      const prevSelf = this.currentSelfType;
      const prevBindings = this.typeBindings;
      const prevBounds = this.activeBounds;
      this.currentSelfType = instanceType;
      this.typeBindings = concrete;
      // The owner's bounds activate around the signature's resolution: the
      // template's parameter spellings may name the owner's associated
      // types (`s: Array[T.Store]`), and inside the block the parameter
      // carries every bound — the declaration's and the block's.
      this.activeBounds = this.ownerBoundsOf(template).length > 0 ? this.ownerBoundsOf(template) : undefined;
      let clone: FnDecl;
      try {
        const params: FnSignature["params"] = method.params.map((param) => ({
          name: param.name,
          type: param.isSelf ? instanceType : this.resolveTypeExpr(param.type),
          nameSpan: param.nameSpan,
          ...(param.mutBinding === true ? { mutBinding: true } : {}),
          ...(param.defaultValue !== undefined ? { defaultText: formatConstDefault(param.defaultValue) } : {}),
        }));
        const returnType = method.returnType ? this.resolveTypeExpr(method.returnType) : this.ctx.unit;
        sig = {
          name: mangled,
          nameSpan: method.nameSpan,
          params,
          returnType,
          declSpan: method.span,
          isImplMethod: true,
        };
        if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
        // A template found in a trait impl stamps the trait's name on every
        // materialized signature, so a call through a bound reads the
        // static-dispatch law unchanged (the bound must name the trait).
        if (traitName !== undefined) sig.traitName = traitName;
        clone = deepCloneAst(method);
      } finally {
        this.currentSelfType = prevSelf;
        this.typeBindings = prevBindings;
        this.activeBounds = prevBounds;
      }
      this.functions.set(mangled, sig);
      this.fnDecls.set(mangled, clone);
      this.fnOrder.push(mangled);
      typeMethods.set(method.name, sig);
      // The bounds the instance's body sees: the owner's bounds (a bare
      // owner parameter keeps the owner's bound) joined with the method's
      // own (a bare own parameter keeps its declared bound). The owner's
      // merged set (the declaration's and the block's) rides the instance
      // whole, so the drain's active bounds cover a projection spelled
      // outside any bare parameter.
      const ownerMerged = this.ownerBoundsOf(template);
      const mergedBounds = [
        ...ownerMerged,
        ...(method.typeParamBounds ?? []),
      ];
      this.pendingInstances.push({
        mangled,
        decl: clone,
        bindings: concrete,
        selfType: instanceType,
        paramBounds: this.bareParamBounds(method.params, [...ownerParams, ...ownParams], mergedBounds),
        ...(ownerMerged.length > 0 ? { ownerBounds: ownerMerged } : {}),
        depth: this.instanceDepth + 1,
      });
    }

    // The stated #[requires] contract on the resolved method (E0318).
    this.requireCapabilities(sig.name, `${displayKey}.${method.name}`, callee.fieldSpan, sig);
    // The mut call's place law, the same one a plain mut method call lives
    // by (the receiver must be a mutable place the write lands in).
    if (sig.mutSelf === true) {
      const placeError = isValueStruct(recvType) || isInlineEnum(recvType)
        ? this.mutValueReceiverPlaceError(callee.object, method.name)
        : this.mutReceiverPlaceError(callee.object, method.name);
      if (placeError !== undefined) {
        this.error(placeError.message, placeError.span ?? callee.fieldSpan, "E0217");
        return sig.returnType;
      }
      this.mutMethodCalls.add(expr);
    }
    this.methodCalls.set(expr, sig.name);
    this.recordSliceCallResult(expr, sig, [callee.object, ...allArgs], method.name);
    return sig.returnType;
  }

  /**
   * Materialize and check a receiverless member call through a bounded type
   * parameter (`T.zero()`, `T.load(buffer, i)`): the member is the impl's
   * plain function of the concrete bound type, and the call site records the
   * generic-call surface — the record whose lowering evaluates the written
   * arguments directly against the callee's params, so a receiverless member
   * call monomorphizes to one direct call with no receiver argument.
   *
   * `method` is the impl-side declaration (a template's member, resolved
   * under `ownerBindings`; a concrete impl's member answers from its
   * registered signature before this runs). `req` is the trait's requirement
   * signature: a concrete requirement's return agreement re-checks here with
   * the instance's bindings (the same per-instantiation law the receiver
   * members' materializers run), while a requirement with type parameters of
   * its own keeps the shape law's declaration-time verdict. A member with
   * own parameters infers them from the arguments two-pass — exactly a
   * generic method call's law minus the receiver.
   */
  materializeReceiverlessMemberCall(
    expr: CallExpr,
    head: string,
    concrete: RhoType,
    traitName: string,
    method: FnDecl,
    req: TraitMethodSig,
    ownerParams: string[],
    ownerBindings: Map<string, RhoType>,
    ownerMergedBounds: TypeParamBound[],
    originLabel: string,
  ): RhoType {
    const key = typeName(concrete);
    const ownParams = method.typeParams ?? [];
    const bindings = new Map<string, RhoType | undefined>(ownParams.map((p) => [p, undefined]));
    for (const [k, v] of ownerBindings) bindings.set(k, v);

    // Explicit type arguments pin their parameters up front, positionally
    // over the member's own list — the same valve a generic method call
    // carries.
    let pinned: Set<string> | undefined;
    if (expr.typeArgs !== undefined) {
      if (expr.typeArgs.length > ownParams.length) {
        this.error(
          `the member '${key}.${method.name}' declares ${ownParams.length} type parameter(s), found ${expr.typeArgs.length} explicit type argument(s)`,
          this.typeArgsSpan(expr),
          "E0227",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      const resolved: RhoType[] = [];
      let resolvedAll = true;
      for (const te of expr.typeArgs) {
        const t = this.resolveTypeExpr(te);
        if (t.kind === "error") resolvedAll = false;
        else resolved.push(t);
      }
      if (!resolvedAll) {
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      pinned = new Set<string>();
      ownParams.forEach((p, i) => {
        if (i < resolved.length) {
          bindings.set(p, resolved[i]!);
          pinned!.add(p);
        }
      });
    }

    // A receiverless member spells its parameters whole: no receiver, no
    // trailing defaults (a trait requirement refuses them), so the call's
    // argument count is exact.
    if (expr.args.length !== method.params.length) {
      this.error(
        `member '${traitName}.${method.name}' takes ${method.params.length} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0231",
      );
    }
    const unpinnedNames = ownParams.filter((p) => !pinned?.has(p));
    const deferred: number[] = [];
    const binders = new Map<string, { expr: Expr; type: RhoType }>();
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      const paramDecl = method.params[i];
      const te = paramDecl?.type;
      const mentions = te !== undefined && typeExprMentionsAny(te, ownParams);
      const typelessCollection =
        (arg.kind === "ArrayLitExpr" && arg.elems.length === 0) ||
        (arg.kind === "MapLitExpr" && arg.entries.length === 0) ||
        isTypelessCollectionCtor(arg);
      if (mentions && ((arg.kind === "ClosureExpr" && arg.light !== undefined) || typelessCollection)) {
        deferred.push(i);
        continue;
      }
      let expectation: RhoType | undefined;
      if (te !== undefined && !typeExprMentionsAny(te, unpinnedNames)) {
        const prevBindings = this.typeBindings;
        this.typeBindings = bindings as Map<string, RhoType>;
        try {
          expectation = this.resolveTypeExpr(te);
        } finally {
          this.typeBindings = prevBindings;
        }
      }
      const argType = this.checkExpr(arg, expectation);
      if (te !== undefined) {
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${method.name}'`, pinned, arg, binders);
        // The concrete parameter's fixed-array width is the plain call's own
        // law (calls.ts's unify): a resolved expectation names an exact
        // length, and there is no widening between fixed-array widths, so a
        // mismatched argument refuses exactly as a plain call's argument
        // refuses. inferFromArg skips the length comparison when the
        // parameter spells it as a const expression (a const slot never
        // infers), so the pinned call's own comparison lives here — without
        // it a width-mismatched fixed array accepted at a generic-method
        // call lowers to invalid wasm (the group layouts disagree).
        if (
          expectation !== undefined &&
          expectation.kind === "struct" &&
          expectation.def.fixArray !== undefined &&
          argType.kind === "struct" &&
          argType.def.fixArray !== undefined &&
          argType.def.fixArray.n !== expectation.def.fixArray.n
        ) {
          this.unify(argType, expectation, arg.span, `argument ${i + 1} of '${method.name}'`, arg);
        }
      } else {
        this.checkExpr(arg, undefined);
      }
    }
    for (const i of deferred) {
      const arg = expr.args[i]!;
      const te = method.params[i]!.type!;
      if (arg.kind !== "ClosureExpr") {
        const argType = this.checkExpr(arg, this.resolveTypeExprPartial(te, bindings));
        this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${method.name}'`, undefined, arg, binders);
        continue;
      }
      const argType = this.checkExpr(arg, this.partialFnExpected(te, bindings));
      this.inferFromArg(te, argType, bindings, arg.span, `argument ${i + 1} of '${method.name}'`, undefined, arg, binders);
    }

    for (const name of ownParams) {
      if (bindings.get(name) === undefined) {
        this.error(
          `cannot infer type parameter '${name}' at this call; pass it explicitly — write '${head}.${method.name}[${ownParams.join(", ")}](...)' — or annotate the arguments`,
          expr.span,
          "E0226",
        );
        bindings.set(name, this.ctx.i32);
      }
    }

    // The member's own bounds re-check per call (`fn make[T: Show](...)`),
    // the same law a generic call lives by.
    const beforeBounds = this.diagnostics.length;
    this.checkBoundsSatisfied(method.typeParamBounds, bindings as Map<string, RhoType>, expr.span, method.name);
    if (this.diagnostics.length > beforeBounds) {
      return { kind: "error" };
    }

    const concreteBindings = new Map<string, RhoType>(ownerBindings);
    for (const name of ownParams) concreteBindings.set(name, bindings.get(name)!);
    const mangledOwn = ownParams.map((p) => typeName(concreteBindings.get(p)!));
    // The same ownership law as the inherent template's join above: the
    // natural spelling of a member instance can collide with a plain
    // method's own name, and the second identity mints.
    const mangled = this.claimFnKey(
      `${key}\u0000${method.name}\u0000own:${mangledOwn.join(",")}`,
      `${key}__${method.name}${mangledOwn.length > 0 ? `__${mangledOwn.join("__")}` : ""}`,
    );
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) {
      this.error(
        `generic instantiation is runaway: the instance name of '${method.name}' exceeds ${Checker.MAX_MANGLED_NAME_LENGTH} characters, so a generic type or function recurses without converging`,
        expr.span,
        "E0228",
      );
      return { kind: "error" };
    }
    const existing = this.materializedMethod(mangled, key, method.name, method.nameSpan);
    let sig = existing;
    if (sig === undefined) {
      const prevSelf = this.currentSelfType;
      const prevBindings = this.typeBindings;
      const prevBounds = this.activeBounds;
      this.currentSelfType = concrete;
      this.typeBindings = concreteBindings;
      // The owner's merged bounds activate around the signature's
      // resolution: inside a bounded template's block the parameter carries
      // every bound — the declaration's and the block's — so a projection
      // spelled on the member's signature resolves per instance.
      this.activeBounds = ownerMergedBounds.length > 0 ? ownerMergedBounds : undefined;
      let clone: FnDecl;
      try {
        const params: FnSignature["params"] = method.params.map((param) => ({
          name: param.name,
          type: this.resolveTypeExpr(param.type),
          nameSpan: param.nameSpan,
          ...(param.mutBinding === true ? { mutBinding: true } : {}),
        }));
        const returnType = method.returnType ? this.resolveTypeExpr(method.returnType) : this.ctx.unit;
        sig = {
          name: mangled,
          nameSpan: method.nameSpan,
          params,
          returnType,
          declSpan: method.span,
          isImplMethod: true,
          traitName,
        };
        clone = deepCloneAst(method);
        // A concrete requirement's return agreement re-checks here: the
        // requirement resolves under the instance's bindings and the
        // trait's associated-member context, exactly the receiver members'
        // per-instantiation law. A requirement with its own parameters keeps
        // the shape law's declaration-time verdict.
        if ((req.typeParams?.length ?? 0) === 0) {
          const reqRet = this.withAssocTraitContext(traitName, () =>
            req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit,
          );
          this.refuseSliceReturnType(reqRet, req.returnType?.span ?? method.nameSpan, traitName);
          if (!typesEqual(sig.returnType, reqRet)) {
            this.error(
              `member '${method.name}' of the impl '${originLabel}' returns '${typeName(sig.returnType)}', but trait '${traitName}' expects '${typeName(reqRet)}'`,
              method.nameSpan,
              "E0231",
            );
          }
        }
        this.refuseSliceReturnType(sig.returnType, method.returnType?.span ?? method.nameSpan, traitName);
      } finally {
        this.currentSelfType = prevSelf;
        this.typeBindings = prevBindings;
        this.activeBounds = prevBounds;
      }
      this.functions.set(mangled, sig);
      this.fnDecls.set(mangled, clone);
      this.fnOrder.push(mangled);
      // The instance body's bounds: the owner's merged set joined with the
      // member's own (a bare own parameter keeps its declared bound).
      const mergedBounds = [...ownerMergedBounds, ...(method.typeParamBounds ?? [])];
      this.pendingInstances.push({
        mangled,
        decl: clone,
        bindings: concreteBindings,
        selfType: concrete,
        paramBounds: this.bareParamBounds(method.params, [...ownerParams, ...ownParams], mergedBounds),
        ...(ownerMergedBounds.length > 0 ? { ownerBounds: ownerMergedBounds } : {}),
        depth: this.instanceDepth + 1,
      });
    }
    // The stated #[requires] contract on the resolved member (E0318, the
    // same law a direct call lives by), then the generic-call record — the
    // lowerer evaluates the written arguments directly against the member's
    // params, so no receiver argument exists anywhere past this point.
    this.requireCapabilities(sig.name, `${key}.${method.name}`, method.nameSpan, sig);
    this.genericCalls.set(expr, sig.name);
    this.recordSliceCallResult(expr, sig, expr.args, method.name);
    return sig.returnType;
  }

  /** The owning declaration's bounds, for the instance's merged bound set. */
  ownerBoundsOf(template: MethodTemplate): { param: string; traits: { name: string; nameSpan: Span }[] }[] {
    // A generic impl's bounds live on the type's declaration; an ext
    // block's on the block. Read both tables by the owner's parameter list.
    const t = template.instanceType;
    if (t.kind !== "struct" && t.kind !== "enum") return [];
    const base = t.def.genericBase;
    if (base !== undefined) {
      const decl = this.genericStructs.get(base) ?? this.genericEnums.get(base);
      if (decl !== undefined && decl.typeParams !== undefined && decl.typeParams.length === template.ownerParams.length) {
        // The impl block's own bounds join: a bounded trait impl's
        // parameter carries the declaration's and the block's, so the
        // template's body resolves its projections and its operators per
        // instance (the binary operator traits' Rhs-keyed templates share
        // the walk — the entry that declares the method is the one whose
        // bounds answer).
        if (template.traitName !== undefined) {
          const blocks = this.genericTraitImpls.get(base)?.get(template.traitName) ?? [];
          const block =
            blocks.find((b) => b.methods.some((m) => m.name === template.method.name)) ?? blocks[0];
          return [...(decl.typeParamBounds ?? []), ...(block?.typeParamBounds ?? [])];
        }
        return decl.typeParamBounds ?? [];
      }
      for (const ext of this.extImpls.get(base) ?? []) {
        if ((ext.typeParams ?? []).length === template.ownerParams.length) {
          return ext.typeParamBounds ?? [];
        }
      }
    }
    return [];
  }

  /**
   * Materialize an ext block's non-generic method for the concrete
   * `instance`, when a registered ext of the instance's base declares it.
   * The ext header's parameters bind positionally to the instance's
   * arguments (the header law keeps them all free), so the method body sees
   * the ext's parameter names as the concrete types. Runs after the
   * inherent surface missed — the type's own methods win the lookup.
   */
  instantiateExtMethod(instance: StructType | EnumType, methodName: string, span: Span): FnSignature | undefined {
    const base = instance.def.genericBase;
    if (base === undefined) return undefined;
    const args = instance.def.typeArgs;
    if (args === undefined) return undefined;
    let found: { ext: ExtDecl; method: FnDecl } | undefined;
    for (const ext of this.extImpls.get(base) ?? []) {
      const method: FnDecl | undefined = ext.methods.find((m: FnDecl) => m.name === methodName);
      if (method === undefined || this.isGenericDecl(method.typeParams)) continue;
      if (found !== undefined) {
        // Two exts of the same name were refused at collection; a hit here
        // means one of the two blocks cfg'd into this build after the other
        // registered. The ambiguity voice names both headers.
        const diag = this.error(
          `two ext blocks add '${methodName}' to '${base}' and both match this instance — the call cannot pick (equally specific); rename one method`,
          span,
          "E0208",
          { data: { fix: "remove-impl" } },
        );
        this.noteOn(diag, found.ext.span, "the other ext block sits here");
        return undefined;
      }
      found = { ext, method };
    }
    if (found === undefined) return undefined;
    const { ext, method } = found;
    const bindings = new Map<string, RhoType>();
    const extConstBindings = new Map<string, ConstArgValue>();
    (ext.typeParams ?? []).forEach((param, i) => {
      const c = instance.def.constArgs?.[i];
      if (c !== undefined) {
        extConstBindings.set(param, c);
        return;
      }
      bindings.set(param, args[i]!);
    });

    const key = displayTypeName(instance.def.name);
    // The key claims through the ownership law (the ext twin of the
    // inherent materialization's claim): a plain method and an ext member
    // of one (type, name) share the identity and the key; a foreign
    // spelling mints its own.
    const mangled = this.claimFnKey(
      `${instance.def.name}\u0000${methodName}`,
      `${instance.def.name}__${methodName}`,
    );
    const existing = this.materializedMethod(mangled, key, methodName, method.nameSpan);
    if (existing !== undefined) return existing;

    const typeMethods = this.methods.get(key) ?? new Map<string, FnSignature>();
    this.methods.set(key, typeMethods);

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    this.constBindings = extConstBindings.size > 0 ? extConstBindings : undefined;
    let clone: FnDecl;
    let sig: FnSignature;
    try {
      const shell = implMethodShellOf(this, instance, method, mangled);
      sig = shell.sig;
      if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
      clone = shell.clone;
      this.prependConstParamLets(clone, extConstBindings, ext.constParams);
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
      this.constBindings = prevConstBindings;
    }

    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    this.fnOrder.push(mangled);
    typeMethods.set(methodName, sig);
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      ...(extConstBindings.size > 0 ? { constBindings: extConstBindings } : {}),
      selfType: instance,
      paramBounds: this.bareParamBounds(method.params, ext.typeParams ?? [], ext.typeParamBounds),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * Materialize a builtin target's NON-generic ext method for the concrete
   * receiver (`ext[T] Array[T] { fn second(self) -> T }` at an `Array[i32]`
   * call): the ext twin of the inherent templates' per-instantiation walk.
   * The receiver's shape carries the instance's arguments; the header law
   * keeps every block parameter free, so the bindings are positional. The
   * mangled key and the methods-table row read the receiver's spelled type
   * (`Array[i32]__second` under `Array[i32]`), exactly the per-instance
   * surface the generic methods cache under.
   */
  instantiateBuiltinExtMethod(instance: RhoType, methodName: string, span: Span): FnSignature | undefined {
    if (instance.kind === "struct" || instance.kind === "enum") return undefined;
    const inst = this.builtinExtInstanceOf(instance);
    if (inst === undefined) return undefined;
    const base = inst.base;
    let found: { ext: ExtDecl; method: FnDecl } | undefined;
    for (const ext of this.extImpls.get(base) ?? []) {
      const method: FnDecl | undefined = ext.methods.find((m: FnDecl) => m.name === methodName);
      if (method === undefined || this.isGenericDecl(method.typeParams)) continue;
      if (found !== undefined) {
        // Two exts of the same name were refused at collection; a hit here
        // means one of the two blocks cfg'd into this build after the other
        // registered. The ambiguity voice names both headers.
        const diag = this.error(
          `two ext blocks add '${methodName}' to '${base}' and both match this instance — the call cannot pick (equally specific); rename one method`,
          span,
          "E0208",
          { data: { fix: "remove-impl" } },
        );
        this.noteOn(diag, found.ext.span, "the other ext block sits here");
        return undefined;
      }
      found = { ext, method };
    }
    if (found === undefined) return undefined;
    const { ext, method } = found;
    const bindings = new Map<string, RhoType>();
    const extConstBindings = new Map<string, ConstArgValue>();
    (ext.typeParams ?? []).forEach((param, i) => {
      bindings.set(param, inst.args[i]!);
    });

    const key = typeName(instance);
    // The mangled name rides the receiver's CONCRETE spelling, exactly as
    // the generic materialization's does: `Array[i32]__second` and
    // `Array[string]__second` are two bodies — a bare `Array__second`
    // returned the first instantiation's signature to the second call site
    // and the reads ran under the wrong element type.
    const mangled = `${key}__${methodName}`;
    const existing = this.materializedMethod(mangled, key, methodName, method.nameSpan);
    if (existing !== undefined) return existing;

    const typeMethods = this.methods.get(key) ?? new Map<string, FnSignature>();
    this.methods.set(key, typeMethods);

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    const prevConstBindings = this.constBindings;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    this.constBindings = extConstBindings.size > 0 ? extConstBindings : undefined;
    let clone: FnDecl;
    let sig: FnSignature;
    try {
      const shell = implMethodShellOf(this, instance, method, mangled);
      sig = shell.sig;
      if (method.params[0]?.mutSelf === true) sig.mutSelf = true;
      clone = shell.clone;
      this.prependConstParamLets(clone, extConstBindings, ext.constParams);
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
      this.constBindings = prevConstBindings;
    }

    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    this.fnOrder.push(mangled);
    typeMethods.set(methodName, sig);
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      ...(extConstBindings.size > 0 ? { constBindings: extConstBindings } : {}),
      selfType: instance,
      paramBounds: this.bareParamBounds(method.params, ext.typeParams ?? [], ext.typeParamBounds),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * Materialize the method `methodName` of a generic trait impl template
   * (`impl Shape for Box[T]`) for the concrete `instance`, when the template
   * declares it. Runs after `instantiateGenericMethod` found no inherent
   * method, so a trait impl method of the base materializes under the same
   * per-instantiation mangled key (`Box[i32]__area`).
   */
  instantiateGenericTraitMethod(
    instance: StructType | EnumType,
    methodName: string,
    span: Span,
    wantTrait?: string,
    wantRhs?: RhoType,
  ): FnSignature | undefined {
    const template = traitMethodTemplateOf(this, instance, methodName, wantTrait, wantRhs);
    if (template === undefined) return undefined;
    const { base, traitName, method, genericDecl, bindings } = template;
    genericDecl.typeParams!.forEach((param, i) => bindings.set(param, instance.def.typeArgs![i]!));

    const slot = traitMethodSlotOf(this, instance, traitName, methodName, method, template.rhs, template.rhsExplicit);
    if (slot === undefined) return undefined;
    if (slot.taken) return slot.existing; // already materialized for this instance
    const { mangled, req, typeMethods } = slot;

    const prevSelf = this.currentSelfType;
    const prevBindings = this.typeBindings;
    this.currentSelfType = instance;
    this.typeBindings = bindings;
    let clone: FnDecl;
    let sig: FnSignature;
    let reqRet: RhoType;
    try {
      const shell = implMethodShellOf(this, instance, method, mangled);
      this.refuseSliceReturnType(shell.returnType, method.returnType?.span ?? method.nameSpan, traitName);
      sig = shell.sig;
      sig.traitName = traitName;
      // This eager path answers the CONCRETE requirements only (a method
      // with its own parameters materializes per call site through the
      // generic-method probe, `traitMethodTemplateOf`'s guard), so the
      // requirement's signature resolves against this instance and must
      // agree with the impl's concrete signature.
      reqRet = req.returnType ? this.resolveTypeExpr(req.returnType) : this.ctx.unit;
      this.refuseSliceReturnType(reqRet, req.returnType?.span ?? method.nameSpan, traitName);
      clone = shell.clone;
    } finally {
      this.currentSelfType = prevSelf;
      this.typeBindings = prevBindings;
    }
    // The index law's one refusal, at the required pair's materialization:
    // a `get`/`set` whose resolved return answers Result or Option never
    // registers (the declaration refuses the written shapes; a template
    // parameter's instantiation names the answer here — `impl Index for
    // Wrap[T] { type Item = T; fn get(...) -> T }` at `Wrap[Option[i32]]`).
    if (
      traitName === "Index" &&
      (methodName === "get" || methodName === "set") &&
      (method.returnType === undefined || writtenNoTrapAnswerShape(method.returnType) === undefined)
    ) {
      const trapAnswer = indexNoTrapAnswer(sig.returnType);
      if (trapAnswer !== undefined) {
        this.error(
          `an Index impl's '${methodName}' cannot answer '${typeName(sig.returnType)}': no overload of an index form answers ${trapAnswer} — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')`,
          method.returnType?.span ?? method.nameSpan,
          "E0238",
        );
        return undefined;
      }
    }
    if (!typesEqual(sig.returnType, reqRet)) {
      this.error(
        `method '${methodName}' of the generic impl '${traitName} for ${base}[${genericDecl.typeParams!.join(", ")}]' returns '${typeName(sig.returnType)}', but trait '${traitName}' expects '${typeName(reqRet)}'`,
        span,
        "E0231",
      );
    }
    // The binary operator traits' conformance, per instance: the same law
    // the monomorphization spelling judges (the two windows share
    // trait-template.ts's lookup; this copy stays in lockstep even though
    // the mixin order shadows it).
    if (isBinaryOperatorTrait(traitName) && sig.params[1] !== undefined) {
      if (!typesEqual(sig.params[1]!.type, template.rhs)) {
        this.error(
          template.rhsExplicit
            ? `method '${methodName}' takes its right operand by '${typeName(sig.params[1]!.type)}', but the impl's header binds 'Rhs' to '${typeName(template.rhs)}' — the impl of a binary operator trait takes the right operand by the binding its header spells`
            : `method '${methodName}' takes its right operand by '${typeName(sig.params[1]!.type)}', but this impl binds 'Rhs' to 'Self' ('${typeName(template.rhs)}') — an impl that names no right-hand type in its header takes the right operand by the implementing type`,
          method.nameSpan,
          "E0231",
        );
      }
    }

    // The iterator adoption carve (traitMethodSlotOf's): a mangled slot
    // taken by an inherent `next` keeps its fnOrder position — the trait's
    // member replaces the body in place, never a second push (one mangled
    // name lowers once). A fresh key pushes as always.
    const overwrite = this.functions.has(mangled);
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, clone);
    if (!overwrite) {
      this.fnOrder.push(mangled);
    }
    if (template.recordsMethodRow) {
      typeMethods.set(methodName, sig);
    }
    this.pendingInstances.push({
      mangled,
      decl: clone,
      bindings,
      selfType: instance,
      paramBounds: this.bareParamBounds(method.params, genericDecl.typeParams!, genericDecl.typeParamBounds),
      depth: this.instanceDepth + 1,
    });
    return sig;
  }


};
}
