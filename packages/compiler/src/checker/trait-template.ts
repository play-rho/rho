// The generic trait-impl template lookup the checker's two materializers
// share: `instantiateGenericTraitMethod` is spelled in both
// checker/genmethods.ts (the inherent-side mixin) and checker/mono.ts (the
// monomorphization mixin — the composed checker's mixin order in checker.ts
// wraps WithGenMethods inside WithMono, so the monomorphization spelling's
// member is the one that answers). The shared lookup — the impl walk, the
// guards, the mangled-key reuse check and the requirement resolution —
// lives here once so the two spellings cannot drift; each caller keeps its
// own materialization (the const-parameter binding split, the
// associated-member context, the bounds activation).

import { EnumDecl, FnDecl, ImplDecl, StructDecl, TraitMethodSig } from "../ast.js";
import { EnumType, FnSignature, RhoType, StructType, displayTypeName, typesEqual } from "../types.js";
import type { Checker } from "./core.js";
import { overloadMangledName } from "./overload-types.js";
import { isBinaryOperatorTrait } from "./trait-decls.js";

/** The template one lookup answers: the impl, the trait and method
 * spellings, the generic base's declaration, the type bindings each
 * caller fills with its own const-parameter split, and — on the binary
 * operator traits — the binding the impl's header makes, with whether this
 * template owns the dot-call methods-table row (the `Self`-binding impl is
 * the canonical row; an explicit-Rhs template takes the row only when no
 * un-named entry registered before it). */
interface TraitMethodTemplate {
  base: string;
  impl: ImplDecl;
  traitName: string;
  method: FnDecl;
  genericDecl: StructDecl | EnumDecl;
  bindings: Map<string, RhoType>;
  /** The resolved `Rhs` binding (the instance itself for the un-named spelling). */
  rhs: RhoType;
  /** True when the header spelled the binding (the mangled key suffixes it). */
  rhsExplicit: boolean;
  /** Whether this template's materialization records the methods-table row. */
  recordsMethodRow: boolean;
}

/**
 * The lookup half of `instantiateGenericTraitMethod`: find the trait impl
 * template that declares `methodName` on `instance`'s generic base (when
 * `wantTrait` names one, only that trait's impl answers; when `wantRhs`
 * names a type — the binary operator traits' pair resolution — the template
 * whose `Rhs` binding instantiates to it answers, an exact explicit binding
 * beating the un-named `Self` one), guard it over a collected generic base,
 * and open the type bindings the caller fills. Without `wantRhs` the
 * `Self`-binding template answers when one exists, else the first entry
 * declaring the method — the dot-call surface's deterministic reading.
 */
export function traitMethodTemplateOf(
  chk: Checker,
  instance: StructType | EnumType,
  methodName: string,
  wantTrait?: string,
  wantRhs?: RhoType,
): TraitMethodTemplate | undefined {
  const base = instance.def.genericBase;
  if (base === undefined) return undefined;
  const byTrait = chk.genericTraitImpls.get(base);
  if (byTrait === undefined) return undefined;
  let impl: ImplDecl | undefined;
  let traitName: string | undefined;
  let method: FnDecl | undefined;
  let rhsExplicit = false;
  let recordsMethodRow = false;
  for (const [trait, entries] of byTrait) {
    if (wantTrait !== undefined && trait !== wantTrait) continue;
    const params = chk.genericStructs.get(base)?.typeParams ?? chk.genericEnums.get(base)?.typeParams ?? [];
    // Per entry: the bounds gate first (a bound-dropped block is no
    // candidate at all — the E0237 voice names the missing bound at the
    // call), then the binding match when the caller carries a `wantRhs`.
    const candidates: { entry: ImplDecl; rhs: RhoType; explicit: boolean }[] = [];
    for (const entry of entries) {
      if (entry.typeParamBounds !== undefined && entry.typeParamBounds.length > 0) {
        if (!chk.boundsCarriedByArgs(entry.typeParamBounds, instance.def.typeArgs ?? [], params)) continue;
      }
      const explicit = (entry.traitTypeArgs?.length ?? 0) > 0;
      let rhs: RhoType = instance;
      if (explicit) {
        const prevBindings = chk.typeBindings;
        const bindings = new Map<string, RhoType>();
        (instance.def.typeArgs ?? []).forEach((arg, i) => bindings.set(params[i] ?? `#${i}`, arg));
        chk.typeBindings = bindings;
        try {
          const resolved = chk.resolveTypeExpr(entry.traitTypeArgs![0]!);
          if (resolved.kind === "error") continue;
          rhs = resolved;
        } finally {
          chk.typeBindings = prevBindings;
        }
      }
      candidates.push({ entry, rhs, explicit });
    }
    // The binding match: when the pair resolution carries a right-hand type,
    // an exact explicit binding beats the un-named `Self` one; several
    // matches of the same class are the ambiguity the caller (the operator
    // site) refuses before it ever materializes — pick the first here so
    // every probe answers deterministically. Without `wantRhs` the un-named
    // template answers when one exists, else the first candidate.
    let chosen: { entry: ImplDecl; rhs: RhoType; explicit: boolean } | undefined;
    if (wantRhs !== undefined) {
      const explicitMatch = candidates.filter((c) => c.explicit && typesEqual(c.rhs, wantRhs));
      const selfMatch = candidates.filter((c) => !c.explicit && typesEqual(c.rhs, wantRhs));
      chosen = explicitMatch[0] ?? selfMatch[0];
    } else {
      chosen = candidates.find((c) => !c.explicit) ?? candidates[0];
    }
    if (chosen === undefined) continue;
    const found = chosen.entry.methods.find((m) => m.name === methodName);
    if (found !== undefined) {
      impl = chosen.entry;
      traitName = trait;
      method = found;
      rhsExplicit = chosen.explicit;
      // The dot-call row: the trait's un-named (Self-binding) template is
      // the canonical writer; an explicit-Rhs template writes only when no
      // un-named entry registered before it and it is the first entry.
      const allEntries = entries;
      const defaultExists = allEntries.some((e) => (e.traitTypeArgs?.length ?? 0) === 0);
      recordsMethodRow = !chosen.explicit || (!defaultExists && allEntries[0] === chosen.entry);
      break;
    }
  }
  if (impl === undefined || traitName === undefined || method === undefined) return undefined;
  // A requirement method with its own type parameters materializes per call
  // site through the generic-method probe (`findMethodTemplate`), never
  // through this eager per-instance path — the own bindings come from the
  // call, not the receiver — so the miss sends the caller on (the ext
  // probe) or lands on the call site's ordinary no-method voice.
  if ((method.typeParams?.length ?? 0) > 0) return undefined;

  const genericDecl = chk.genericStructs.get(base) ?? chk.genericEnums.get(base);
  // A template is recorded only over a collected generic base, so the miss
  // is unreachable in a healthy compile — guarded anyway: the checker
  // never throws on user code.
  if (genericDecl === undefined || genericDecl.typeParams === undefined) return undefined;
  if (instance.def.typeArgs === undefined) return undefined;
  const bindings = new Map<string, RhoType>();
  const explicitRhs = (impl.traitTypeArgs?.length ?? 0) > 0;
  const rhs = explicitRhs ? rhsForTemplate(chk, genericDecl.typeParams, instance, impl) : instance;
  return { base, impl, traitName, method, genericDecl, bindings, rhs, rhsExplicit: explicitRhs, recordsMethodRow };
}

/**
 * The written `Rhs` binding of a binary operator trait template, resolved
 * against the instance's type arguments (the caller's `typeBindings` are
 * active at the read sites; this answers for the mangled key, which the
 * slot computes outside that window).
 */
function rhsForTemplate(
  chk: Checker,
  params: string[],
  instance: StructType | EnumType,
  impl: ImplDecl,
): RhoType {
  const arg = impl.traitTypeArgs?.[0];
  if (arg === undefined) return instance;
  const prevBindings = chk.typeBindings;
  const bindings = new Map<string, RhoType>();
  (instance.def.typeArgs ?? []).forEach((a, i) => bindings.set(params[i] ?? `#${i}`, a));
  chk.typeBindings = bindings;
  try {
    const resolved = chk.resolveTypeExpr(arg);
    return resolved.kind === "error" ? instance : resolved;
  } finally {
    chk.typeBindings = prevBindings;
  }
}

/** The slot one lookup answers: `taken` carries the
 * already-materialized signature (the caller returns it as-is), otherwise
 * the requirement signature and the methods table to record into. */
type TraitMethodSlot =
  | { taken: true; mangled: string; existing: FnSignature }
  | { taken: false; mangled: string; req: TraitMethodSig; typeMethods: Map<string, FnSignature> };

/**
 * The slot half of `instantiateGenericTraitMethod`: the mangled-key reuse
 * check (a taken key either returns the existing signature or reports the
 * overload), the trait and requirement guards, and the per-type methods
 * table opened for the new instance. A binary operator trait template whose
 * header spelled its `Rhs` binding materializes under the binding-suffixed
 * key (`A[f64]__mul$f64`), so two templates of one trait for one base never
 * collide; whether the methods-table row is written is the template
 * lookup's answer (`recordsMethodRow`).
 */
export function traitMethodSlotOf(
  chk: Checker,
  instance: StructType | EnumType,
  traitName: string,
  methodName: string,
  method: FnDecl,
  rhs?: RhoType,
  rhsExplicit?: boolean,
): TraitMethodSlot | undefined {
  // The methods table keys on the display spelling (its readers answer
  // through typeName, which spells module-qualified names with dots); the
  // mangled method name stays on the raw internal name, claimed through the
  // ownership law — the same identity the inherent materialization uses, so
  // an inherent and a trait-slot member of one (instance, name) keep the
  // shared key the adoption carve reads.
  const key = displayTypeName(instance.def.name);
  const primaryMangled = chk.claimFnKey(
    `${instance.def.name}\u0000${methodName}`,
    `${instance.def.name}__${methodName}`,
  );
  const mangled =
    isBinaryOperatorTrait(traitName) && rhsExplicit === true && rhs !== undefined
      ? overloadMangledName(primaryMangled, [{ type: rhs }])
      : primaryMangled;
  if (chk.functions.has(mangled)) {
    const existing = chk.functions.get(mangled)!;
    // The iterator trait's adoption carve (the record's section 12, the
    // concrete path's own): a generic template's `next` materializing while
    // a plain method (traitName unset) took the mangled slot does not
    // refuse — the trait impl's member takes the name, and the
    // materializers overwrite the registration in place (the caller skips
    // the fnOrder push, one mangled name lowers once). The inherent method
    // neither satisfies the trait nor collides with it.
    const iterTrait =
      methodName === "next" && existing.traitName === undefined
        ? chk.iteratorTraitOf()
        : undefined;
    if (iterTrait !== undefined && traitName === iterTrait.name) {
      const traitDecl = chk.traits.get(traitName);
      const req = traitDecl?.methods.find((m) => m.name === methodName);
      if (req !== undefined) {
        const typeMethods = chk.methods.get(key) ?? new Map<string, FnSignature>();
        chk.methods.set(key, typeMethods);
        return { taken: false, mangled, req, typeMethods };
      }
    }
    if (existing.traitName !== traitName) {
      // Taken by an inherent method or by a concrete trait impl of this
      // instantiation; either way the name maps to a different body.
      chk.error(
        `method '${methodName}' is already defined on '${key}'; impl methods are not overloadable — a call dispatches on the receiver's type, so a method name is unique per type`,
        method.nameSpan,
        "E0231",
      );
    }
    return { taken: true, mangled, existing };
  }

  const traitDecl = chk.traits.get(traitName);
  // A template is stored only after its trait resolved, so the miss is
  // unreachable in a healthy compile — but the checker never throws on
  // user code: without the declaration there is no requirement set to
  // conform to, so nothing materializes.
  if (traitDecl === undefined) return undefined;
  // The materializer answers requirement names only. A name the trait
  // does not declare is an extra impl method — refused at the declaration
  // (E0234) — and materializing it would dereference a requirement
  // signature that does not exist; fall through instead, and the call
  // site reads the ordinary no-method diagnostic.
  const req = traitDecl.methods.find((m) => m.name === methodName);
  if (req === undefined) return undefined;
  const typeMethods = chk.methods.get(key) ?? new Map<string, FnSignature>();
  chk.methods.set(key, typeMethods);
  return { taken: false, mangled, req, typeMethods };
}
