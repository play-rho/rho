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
import { EnumType, FnSignature, RhoType, StructType, displayTypeName } from "../types.js";
import type { Checker } from "./core.js";

/** The template one lookup answers: the impl, the trait and method
 * spellings, the generic base's declaration, and the type bindings each
 * caller fills with its own const-parameter split. */
interface TraitMethodTemplate {
  base: string;
  impl: ImplDecl;
  traitName: string;
  method: FnDecl;
  genericDecl: StructDecl | EnumDecl;
  bindings: Map<string, RhoType>;
}

/**
 * The lookup half of `instantiateGenericTraitMethod`: find the trait impl
 * template that declares `methodName` on `instance`'s generic base (when
 * `wantTrait` names one, only that trait's impl answers), guard it over a
 * collected generic base, and open the type bindings the caller fills.
 */
export function traitMethodTemplateOf(
  chk: Checker,
  instance: StructType | EnumType,
  methodName: string,
  wantTrait?: string,
): TraitMethodTemplate | undefined {
  const base = instance.def.genericBase;
  if (base === undefined) return undefined;
  const byTrait = chk.genericTraitImpls.get(base);
  if (byTrait === undefined) return undefined;
  let impl: ImplDecl | undefined;
  let traitName: string | undefined;
  let method: FnDecl | undefined;
  for (const [trait, candidate] of byTrait) {
    if (wantTrait !== undefined && trait !== wantTrait) continue;
    // The candidate gate: a bounded template's members resolve only where
    // the instance's type argument carries the template's own bounds — a
    // bound-dropped block is no candidate at all (the E0254 voice names the
    // missing bound at the call). Bounds never specialize.
    if (candidate.typeParamBounds !== undefined && candidate.typeParamBounds.length > 0) {
      const params = chk.genericStructs.get(base)?.typeParams ?? chk.genericEnums.get(base)?.typeParams ?? [];
      if (!chk.boundsCarriedByArgs(candidate.typeParamBounds, instance.def.typeArgs ?? [], params)) continue;
    }
    const found = candidate.methods.find((m) => m.name === methodName);
    if (found !== undefined) {
      impl = candidate;
      traitName = trait;
      method = found;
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
  return { base, impl, traitName, method, genericDecl, bindings };
}

/** The materialization slot one lookup answers: `taken` carries the
 * already-materialized signature (the caller returns it as-is), otherwise
 * the requirement signature and the methods table to record into. */
type TraitMethodSlot =
  | { taken: true; mangled: string; existing: FnSignature }
  | { taken: false; mangled: string; req: TraitMethodSig; typeMethods: Map<string, FnSignature> };

/**
 * The slot half of `instantiateGenericTraitMethod`: the mangled-key reuse
 * check (a taken key either returns the existing signature or reports the
 * overload), the trait and requirement guards, and the per-type methods
 * table opened for the new instance.
 */
export function traitMethodSlotOf(
  chk: Checker,
  instance: StructType | EnumType,
  traitName: string,
  methodName: string,
  method: FnDecl,
): TraitMethodSlot | undefined {
  // The methods table keys on the display spelling (its readers answer
  // through typeName, which spells module-qualified names with dots); the
  // mangled method name stays on the raw internal name.
  const key = displayTypeName(instance.def.name);
  const mangled = `${instance.def.name}__${methodName}`;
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
        "E0230",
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
  // (E0233) — and materializing it would dereference a requirement
  // signature that does not exist; fall through instead, and the call
  // site reads the ordinary no-method diagnostic.
  const req = traitDecl.methods.find((m) => m.name === methodName);
  if (req === undefined) return undefined;
  const typeMethods = chk.methods.get(key) ?? new Map<string, FnSignature>();
  chk.methods.set(key, typeMethods);
  return { taken: false, mangled, req, typeMethods };
}
