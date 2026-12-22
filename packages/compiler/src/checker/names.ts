// Name-resolution prose: suggestion clauses, not-a-type diagnostics and reserved-name restrictions — moved verbatim from checker.ts.

import { TraitDecl } from "../ast.js";
import { Span, closestName } from "../span.js";
import { canBeTraitObject } from "./trait-decls.js";

/** The `— did you mean 'x'?` clause over a candidate pool, or the empty string. */
export function suggestionClause(name: string, candidates?: Iterable<string>): string {
  if (candidates === undefined) return "";
  const suggestion = closestName(name, candidates);
  return suggestion !== undefined ? ` — did you mean '${suggestion}'?` : "";
}

/**
 * The did-you-mean clause over one module's qualified names (`vec.Color`,
 * `vec.Item`). The written tail carries the typo — the `${head}.` prefix
 * was spelled right, which is exactly how the diagnostic knows the module is
 * real — so the distance runs on the tails and the answer spells the full
 * path the user can paste: `— did you mean 'vec.Item'?`. No near tail, or a
 * tie between two, keeps the plain message.
 */
export function moduleSuggestionClause(head: string, tail: string, qualified: readonly string[]): string {
  const byTail = new Map<string, string>();
  for (const name of qualified) {
    if (!byTail.has(name.slice(head.length + 1))) byTail.set(name.slice(head.length + 1), name);
  }
  const suggestion = closestName(tail, byTail.keys());
  return suggestion !== undefined ? ` — did you mean '${byTail.get(suggestion)}'?` : "";
}

/**
 * The diagnostic for a name that stands where a type is written and names no
 * type. A trait is never a type of its own: a value of any type implementing
 * it is `dyn Trait`, and the trait's name bounds a type parameter. A trait
 * with no trait-object form (`canBeTraitObject`) leaves only the bound to
 * suggest. `place` names the declaration the type sits in (` in field 'x' of
 * struct 'S'`), or is empty.
 */
export function notATypeName(
  traits: Map<string, TraitDecl>,
  name: string,
  place: string,
  typeCandidates?: Iterable<string>,
): string {
  const trait = traits.get(name);
  if (trait === undefined) {
    // A typo one edit from a declared type earns the did-you-mean clause; the
    // pool holds type names only, so a typo'd trait name stays unsuggested
    // (the exact-name trait answer above is the guidance a trait wants).
    return `unknown type '${name}'${place}${suggestionClause(name, typeCandidates)}`;
  }
  const bound = `bound a type parameter with '[T: ${name}]'`;
  const object = canBeTraitObject(trait)
    ? `write 'dyn ${name}' to take any value implementing it, or `
    : "";
  return `'${name}' is a trait, not a type${place}: ${object}${bound}`;
}

/**
 * Type-shaped names, for the explicit-type-argument hint on a rejected index:
 * every primitive type's spelling, plus any capitalized identifier (rho
 * declares types capitalized, so a variable named like that is rare enough
 * that the hint beats the confusion it prevents).
 */
export const PRIMITIVE_TYPE_SPELLINGS: ReadonlySet<string> = new Set([
  "i32",
  "i64",
  "f32",
  "f64",
  "byte",
  "u32",
  "u64",
  "u16",
  "i8",
  "i16",
  "bool",
  "char",
  "string",
  "unit",
]);

export function looksLikeTypeName(name: string): boolean {
  return PRIMITIVE_TYPE_SPELLINGS.has(name) || /^[A-Z]/.test(name);
}

/**
 * The span of a path's leading segments: the head segment (`sort` in
 * `sort.byCmp`, or `mod.Enum` in `mod.Enum.Variant`) begins at the path's
 * own span start, and rho identifiers are ASCII, so the segments' source text
 * is exactly the first `name.length` columns. Diagnostics whose message names
 * the head point here, not at the whole path.
 */
export function headSegmentSpan(span: Span, name: string): Span {
  return { start: span.start, end: span.start + name.length };
}

/** Names the compiled module itself exports; a user function cannot shadow them. */
export const RESERVED_EXPORT_NAMES: ReadonlySet<string> = new Set([
  "memory",
  "__rho_live_objects",
  "__rho_trap_leaked",
  // The trap record's read side — the specification export every module
  // carries beside the leak counter's twin (see FN_RHO_ABI_TRAP_READ).
  "rho_trap",
  // The memory statistics' specification exports — the getters every module
  // carries beside the leak counter (see STATS_BASE_ADDR in ir.ts).
  "__rho_stats_allocs",
  "__rho_stats_frees",
  "__rho_stats_live_bytes",
  "__rho_stats_high_water",
  "__rho_stats_pages",
  "__rho_stats_hist",
  "_start",
]);

/**
 * Names the compiled module itself defines or exports: `main` and the
 * `_start` wrapper are its entry points, `__rho_live_objects` /
 * `__rho_trap_leaked` its leak helpers, `rho_trap` the record's read side
 * and the `__rho_stats_*` getters its
 * memory statistics, and the emitter keys its function-index table by name —
 * an extern sharing one of these names would hijack the wrong index. A
 * `rho_` prefix is reserved separately (the runtime helpers' namespace).
 */
export const RESERVED_FUNCTION_NAMES: ReadonlySet<string> = new Set([...RESERVED_EXPORT_NAMES, "main"]);

/** The prefix of every "this export shape is not supported yet" diagnostic. */
export function exportRestriction(name: string, what: string): string {
  return `exported function '${name}' ${what}`;
}

/**
 * The pub-overload boundary, as one shared message: a `pub fn` never joins an
 * overload set, because an export is one un-mangled name in the module ABI.
 * The checker reports it at collection time (so no module with a pub set is
 * ever emitted), and `rho doc` — which renders the pub surface from the AST
 * without running the checker — reuses the exact text to refuse the same
 * files a compile would refuse.
 */
export function pubOverloadMessage(name: string): string {
  return exportRestriction(
    name,
    "cannot join an overload set: an export is one name in the module ABI — the rho_abi section, the generated .d.ts and rho doc each carry one signature per export — so pub fn names must stay unique; overload private helpers instead",
  );
}

/** The prefix of every "this extern shape is not supported yet" diagnostic. */
export function externRestriction(name: string, what: string): string {
  return `extern '${name}' ${what}`;
}

