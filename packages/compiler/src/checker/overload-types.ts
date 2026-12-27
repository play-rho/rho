// Overload-set bookkeeping types and their diagnostic spellings.

import { FnDecl } from "../ast.js";
import { FnSignature, RhoType, isFixArray, isInlineEnum, typeName } from "../types.js";

/**
 * One member of an overload set. The FIRST declared member keeps the set's
 * plain name (`mangled === set name`); every later member is registered under
 * `overloadMangledName`.
 */
export interface OverloadMember {
  mangled: string;
  sig: FnSignature;
  decl: FnDecl;
}

/** A group of same-named free functions in one module, resolved per call site. */
export interface OverloadSet {
  /** The registered name every member shares (`f`, or `mod.f`). */
  name: string;
  members: OverloadMember[];
}

/**
 * One imported-unit free function a method call's name can resolve to
 * (`recv.name(args)` where the receiver's own surface has no `name` — see
 * `tryImportedUnitMethodSugar`). The three function tables are disjoint by
 * name, so exactly one arm of each candidate is set.
 */
export interface SugarCandidate {
  /** The mangled unit-level name (`text.contains`). */
  spelling: string;
  /** The non-generic function's resolved signature. */
  plain?: FnSignature;
  /** The generic function's declaration (instantiated per call site). */
  generic?: FnDecl;
  /** The overload set (member choice is the set resolution's own law). */
  set?: OverloadSet;
}

/**
 * The sugar candidates on the importing module's surface (the import
 * visibility law, E0205): a plain unit fn is on it when its declaration is
 * pub, a generic when its declaration is, and an overload set publishes its
 * name whole — the set is one name the module offers, and the export law
 * (E0236) keeps a `pub fn` name unique (an export is one ABI row), so a set
 * can carry no `pub` mark of its own; the repeated name is the
 * registration. `callingPrefix` is the declaring module of the code the
 * sugar is checked in (`modulePrefixOf` of the enclosing signature's key) —
 * a module's own code reads every name it declares, the same clause the
 * qualified head's refusal carries, so a candidate of that module always
 * passes (a library's internal sugar must survive the consumer compile that
 * re-checks it). A name no candidate answers under the law returns
 * undefined: no sugar resolves, and the caller's plain no-method error
 * stands (no hint names a fn the boundary refuses).
 */
export function sugarCandidatesOnSurface(
  candidates: SugarCandidate[],
  callingPrefix: string,
): SugarCandidate[] | undefined {
  const surface = candidates.filter((c) => {
    if (modulePrefixOf(c.spelling) === callingPrefix) return true;
    return c.plain !== undefined
      ? c.plain.pub === true
      : c.set !== undefined
        ? true
        : c.generic!.isPub === true;
  });
  return surface.length === 0 ? undefined : surface;
}

/**
 * The declaring module of a mangled top-level key: the head before the
 * first dot (`nn` of `nn.addImpl`, `nn` of `nn.Matrix__add`), `""` when the
 * key spells no dot — the root file's own names, which sit in no imported
 * module. A module name never contains a dot, so the first dot is always
 * the unit/item seam, and a type spelling inside a mangled suffix
 * (`render$nn.Matrix$i32`) never precedes it.
 */
export function modulePrefixOf(key: string): string {
  const dot = key.indexOf(".");
  return dot <= 0 ? "" : key.slice(0, dot);
}

/** The spelling one sugar candidate takes in an ambiguity diagnostic. */
export function sugarCandidateSpelling(c: SugarCandidate): string {
  if (c.plain !== undefined) return overloadSigSpelling(c.spelling, c.plain);
  if (c.generic !== undefined) {
    return `'${c.spelling}[${(c.generic.typeParams ?? []).join(", ")}]'`;
  }
  return `'${c.spelling}' (an overload set)`;
}

/**
 * The internal name of a non-first overload member: the set's name plus the
 * member's parameter type spellings, `$`-separated. `$` cannot occur in a rho
 * identifier, so the mangled name can never collide with a declared function;
 * parameter type spellings are unique per declared type, so two members with
 * different parameter lists always mangle differently. The name stays
 * human-readable in the wasm `name` section (`render$Array[i32]$i64`).
 */
export function overloadMangledName(base: string, params: { type: RhoType }[]): string {
  return `${base}$${params.map((p) => typeName(p.type)).join("$")}`;
}

/** The `name(params) -> ret` spelling diagnostics use to list overload members. */
export function overloadSigSpelling(name: string, sig: FnSignature): string {
  return `'${name}(${sig.params.map((p) => typeName(p.type)).join(", ")}) -> ${typeName(sig.returnType)}'`;
}

/**
 * The method member's spelling in an overload-set diagnostic: the receiver
 * reads as the method's own receiver (the `name` carries the type), so the
 * parameter list prints the members' arguments without the leading `self`.
 */
export function overloadMethodSigSpelling(name: string, sig: FnSignature): string {
  return `'${name}(${sig.params.slice(1).map((p) => typeName(p.type)).join(", ")}) -> ${typeName(sig.returnType)}'`;
}

/**
 * The inline-group noun a diagnostic uses for `t`: "a fixed array" for
 * `[T; N]`, "a value struct" otherwise. The E0219 family's carriers are
 * shared by both kinds (a fixed array is an anonymous value struct, so
 * every predicate already refuses it); only the wording names the kind the
 * programmer wrote.
 */
export function inlineGroupNoun(t: RhoType): string {
  if (isFixArray(t)) return "a fixed array";
  if (isInlineEnum(t)) return "an inline enum";
  return "a value struct";
}

/**
 * The moved-binding message a later use or assignment of a moved local
 * carries, branched on what moved it: a closure capture consumed the value
 * into an env object (the recorded 0.1 law, E0229's wording), while a slice
 * view only silenced the NAME — the binding keeps its owned reference until
 * scope end, and the re-slice spelling is the way back (the E0207 fallback
 * voice, since no capture happened). These sites are WRITES (reassignment,
 * field assignment through the moved binding), so the read allowance never
 * applies: the slice law's observing reads are the plain uses, not places.
 */
export function bindingMovedMessage(local: { movedKind?: "closure" | "slice" | "await" }, lead: string): string {
  if (local.movedKind === "slice") {
    return `${lead}: it was moved into a slice view — one binding yields one root view, and writes stay refused; re-slice the view ('s[a..b]') instead`;
  }
  if (local.movedKind === "await") {
    return `${lead}: it was consumed by 'await' — one awaiter per future, and the await's delivery closure now owns the resumption; the binding has no value to read here`;
  }
  return `${lead}: it was moved into a closure`;
}

