// Pattern coverage analysis: unreachable arms, exhaustiveness and the joint matrix decision procedure.

import { BoolLitExpr } from "../ast.js";
import { EnumDef, RhoType, StructDef, typesEqual } from "../types.js";
import { PatternInfo } from "./records.js";

// ----------------------------------------------------------------------
// Pattern coverage analysis (unreachable arms + exhaustiveness)
// ----------------------------------------------------------------------

/**
 * Incremental state for the one-pass unreachable-arm warning in
 * `checkMatchExpr`. Each field mirrors a question the pairwise
 * `patternCovers`/`coveredByAny` form could ask about the earlier arms, so a
 * single forward pass answers every check the pairwise form could without
 * re-walking the arm prefix per arm:
 *
 *  - `sawTopTotal`: an earlier top-level `_`/binding arm exists. Every later
 *    unguarded arm gets the dedicated "already matches everything" wording;
 *    it outranks the plain unreachable check. Only
 *    top-level arms count — an or-pattern arm has kind `or` even when an
 *    alternative is a `_`.
 *  - `sawAltTotal`: an earlier or-pattern arm has a `_`/binding alternative
 *    (through nested ors). Such a coverer reaches its wildcard alternative
 *    for every target shape, so it takes every value of any column and every
 *    later unguarded arm is unreachable.
 *  - `sawColumnTotal`: an earlier top-level arm satisfies `fieldFullyCovers`
 *    against the scrutinee type — a jointly-total or-pattern (`Some(_) |
 *    None`, `true | false`), a full single-variant enum pattern, a full
 *    struct pattern. Only `_`/binding targets consult whole-column coverage,
 *    which is exactly where `patternCovers` calls `fieldFullyCovers`.
 *  - `seenLit` / `seenRange`: keys of earlier literal/range arms and of
 *    or-alternatives (recursively); a literal target is covered iff its key
 *    was seen, ranges likewise, since `patternCovers` answers plain key
 *    equality for those shapes. Keys are identity strings (`"i32:5"`), so
 *    Set membership is the same `===` comparison the pairwise form used.
 *  - `variantBuckets` / `structBuckets`: earlier coverer patterns of the same
 *    top-level shape, keyed by def identity — the same identity comparison
 *    `patternCovers` performs — with or-alternatives decomposed into them. A
 *    variant/struct target falls back to pairwise `patternCovers` inside its
 *    bucket: structural cover checks are inherently pairwise within one
 *    shape and distinct-variant arms are the rare case, while the hot
 *    literal-dispatch shape never enters them. An or-target needs no bucket:
 *    every non-wildcard coverer shape answers false against an or target, so
 *    only the total flags above can cover it, as in the pairwise form.
 */
export interface UnreachableState {
  sawTopTotal: boolean;
  sawAltTotal: boolean;
  sawColumnTotal: boolean;
  seenLit: Set<string>;
  seenRange: Set<string>;
  variantBuckets: Map<EnumDef, PatternInfo[][]>;
  structBuckets: Map<StructDef, PatternInfo[]>;
}

/** The bucket of earlier variant coverers for `def`'s `variantIndex` slot. */
function variantBucket(st: UnreachableState, def: EnumDef, variantIndex: number): PatternInfo[] {
  let perVariant = st.variantBuckets.get(def);
  if (perVariant === undefined) {
    perVariant = def.variants.map(() => []);
    st.variantBuckets.set(def, perVariant);
  }
  return perVariant[variantIndex]!;
}

/**
 * Fold one unguarded coverer pattern into `st` so later arms can ask whether
 * it takes them. `type` is the column type the pattern matches against (the
 * scrutinee type at top level; payload/field types never reach a top-level
 * fold) — only the `fieldFullyCovers` probe reads it. Or-alternatives
 * decompose recursively: `patternCovers` answers an or coverer by scanning
 * its alternatives, so recording each alternative where its own shape belongs
 * reproduces those answers exactly. An arm that was already warned still
 * folds, because the pairwise form kept it in the earlier set.
 */
export function foldCoverer(info: PatternInfo, type: RhoType, st: UnreachableState, topLevel: boolean): void {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      // A top-level `_`/binding triggers the dedicated wording for every
      // later arm; the same shape nested in an or merely covers everything.
      if (topLevel) st.sawTopTotal = true;
      else st.sawAltTotal = true;
      return;
    case "lit":
      st.seenLit.add(info.key);
      return;
    case "range":
      st.seenRange.add(info.key);
      return;
    case "variant":
      variantBucket(st, info.def, info.variantIndex).push(info);
      // `sawColumnTotal` only mirrors `fieldFullyCovers` calls on top-level
      // arms — the only shapes the pairwise form ever passed to it as
      // coverers (nested alternatives act through `patternCovers` recursion
      // instead, i.e. through the buckets).
      if (topLevel && fieldFullyCovers(info, type)) st.sawColumnTotal = true;
      return;
    case "struct": {
      let bucket = st.structBuckets.get(info.def);
      if (bucket === undefined) {
        bucket = [];
        st.structBuckets.set(info.def, bucket);
      }
      bucket.push(info);
      if (topLevel && fieldFullyCovers(info, type)) st.sawColumnTotal = true;
      return;
    }
    case "or":
      if (topLevel && fieldFullyCovers(info, type)) st.sawColumnTotal = true;
      for (const alt of info.alts) foldCoverer(alt, type, st, false);
      return;
    case "typedBind":
      // A downcast arm constrains to one concrete type and never folds:
      // impls outside the written set always exist, so the arm covers part
      // of the domain only (the same law a literal arm folds under).
      return;
    case "at":
      // The binding never constrains: the at-pattern covers exactly what its
      // sub-pattern covers, so the fold rides the inner shape (a top-level
      // `x @ _` is the total coverer its inner wildcard is).
      foldCoverer(info.inner, type, st, topLevel);
      return;
    case "slice":
      // A slice pattern never folds: over the dynamic shapes its length is a
      // run-time question, and the fixed-array case stays conservative (no
      // two slice arms are ever compared pairwise).
      return;
    case "guarded":
      // Guarded arms never fold: they are skipped before this call, and no
      // nested pattern is ever guarded.
      return;
  }
}

/**
 * Whether the unguarded arm `info` is entirely taken by the earlier unguarded
 * arms recorded in `st` — the one-pass equivalent of the pairwise
 * `coveredByAny(info, earlier)` for a non-top-total earlier set (the
 * "previous arm matches everything" case is `sawTopTotal`, checked by the
 * caller first). Literal/range targets answer from the key sets, `_`/binding
 * targets from `sawColumnTotal`, or-targets from the total flags alone, and
 * variant/struct targets from pairwise `patternCovers` within their bucket —
 * every check the pairwise form could answer true is still performed, and
 * the checks skipped are exactly those `patternCovers` answers false on by
 * shape mismatch.
 */
export function unreachableByEarlier(info: PatternInfo, type: RhoType, st: UnreachableState): boolean {
  // An earlier or-pattern with a `_`/binding alternative takes every value of
  // any column, whatever shape this target has (for `_`/binding targets that
  // is `fieldFullyCovers` answering true, for every other shape it is the
  // wildcard alternative answering true in `patternCovers`).
  if (st.sawAltTotal) return true;
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return st.sawColumnTotal;
    case "lit":
      return st.seenLit.has(info.key);
    case "range":
      return st.seenRange.has(info.key);
    case "variant": {
      const bucket = st.variantBuckets.get(info.def)?.[info.variantIndex];
      return bucket !== undefined && bucket.some((c) => patternCovers(c, info, type));
    }
    case "struct": {
      const bucket = st.structBuckets.get(info.def);
      return bucket !== undefined && bucket.some((c) => patternCovers(c, info, type));
    }
    case "or":
      // Only a wildcard coverer can take an or-target, and wildcards are
      // exactly `sawTopTotal`/`sawAltTotal`, checked before this point.
      return false;
    case "typedBind":
      // A downcast target is taken only by an earlier arm over the SAME
      // concrete type; the fold never records typed arms (they constrain),
      // so the conservative answer stands.
      return false;
    case "at":
      // The at-target matches what its sub-pattern matches, so the earlier
      // arms answer the inner shape's question (a literal after `x @ 5`).
      return unreachableByEarlier(info.inner, type, st);
    case "slice":
      return false; // conservative: no two slice arms are ever compared
    case "guarded":
      return false; // unreachable: guarded arms are skipped as targets
  }
}

/**
 * Whether `coverer` matches every value that `target` can match, both taken
 * against the same column type. `_` and bindings cover everything; a literal
 * only re-covers the identical literal; a range only re-covers the identical
 * range; variant patterns cover per variant with recursive slot comparison;
 * struct patterns cover per struct with recursive field comparison; an
 * or-pattern covers when its alternatives jointly cover; a guarded pattern
 * never covers (its guard may be false).
 */
export function patternCovers(coverer: PatternInfo, target: PatternInfo, type: RhoType): boolean {
  if (coverer.kind === "guarded") return false;
  // A wildcard/bind target matches every value of the column, so the question
  // reduces to whether the coverer covers the whole type (an or-pattern may
  // do so jointly even when no single alternative does).
  if (target.kind === "wildcard" || target.kind === "bind") {
    return fieldFullyCovers(coverer, type);
  }
  // An at-target matches what its sub-pattern matches.
  if (target.kind === "at") return patternCovers(coverer, target.inner, type);
  switch (coverer.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "or":
      return coverer.alts.some((alt) => patternCovers(alt, target, type));
    case "at":
      return patternCovers(coverer.inner, target, type);
    case "slice":
      // Conservative: a slice coverer re-covers no other arm.
      return false;
    case "typedBind":
      // A downcast coverer re-covers only an arm over the same concrete
      // type (the box holds exactly one value; two such arms answer the
      // same question about it).
      return target.kind === "typedBind" && typesEqual(coverer.type, target.type);
    case "lit":
      return target.kind === "lit" && coverer.key === target.key;
    case "range":
      return target.kind === "range" && coverer.key === target.key;
    case "variant": {
      if (target.kind !== "variant") return false;
      if (coverer.def !== target.def || coverer.variantIndex !== target.variantIndex) return false;
      const payloads = coverer.def.variants[coverer.variantIndex]!.payloads;
      for (let i = 0; i < payloads.length; i++) {
        const c = coverer.fields[i] ?? { kind: "wildcard" as const };
        const t = target.fields[i] ?? { kind: "wildcard" as const };
        if (!patternCovers(c, t, payloads[i]!)) return false;
      }
      return true;
    }
    case "struct": {
      if (target.kind !== "struct") return false;
      if (coverer.def !== target.def) return false;
      return coverer.def.fields.every((field, i) =>
        patternCovers(
          coverer.fields[i] ?? { kind: "wildcard" },
          target.fields[i] ?? { kind: "wildcard" },
          field.type,
        ),
      );
    }
  }
}

/**
 * Whether a top-level arm pattern fully covers variant `index` of `def`
 * (matches every possible value of that variant). The per-variant rule stays
 * conservative: nested literals and ranges only partially cover a variant, so
 * a plain pattern (or catch-all) for that variant is still required.
 */
function armCoversVariant(info: PatternInfo, index: number, def: EnumDef): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "or":
      return info.alts.some((alt) => armCoversVariant(alt, index, def));
    case "at":
      return armCoversVariant(info.inner, index, def);
    case "variant":
      if (info.def !== def || info.variantIndex !== index) return false;
      return def.variants[index]!.payloads.every((payload, slot) =>
        fieldFullyCovers(info.fields[slot] ?? { kind: "wildcard" }, payload),
      );
    default:
      // Guarded arms, literals, ranges and struct patterns never cover an
      // enum variant entirely.
      return false;
  }
}

/**
 * Whether a (possibly nested) pattern fully covers every value of `type`:
 * `_`/bindings do; literals, ranges and guarded patterns never; a variant
 * pattern only when the enum has exactly one variant and every slot pattern
 * fully covers its slot type; a struct pattern only when every field pattern
 * fully covers its field type — a `..` rest fills the unlisted slots with
 * wildcards, so the named fields alone decide. An or-pattern covers when its alternatives
 * cover jointly: over an enum, the union of the variants its alternatives
 * fully cover must be every variant; over bool, `true` and `false` must each
 * be matched; elsewhere one alternative must cover alone.
 */
export function fieldFullyCovers(info: PatternInfo, type: RhoType): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "at":
      return fieldFullyCovers(info.inner, type);
    case "or":
      if (type.kind === "enum") {
        return type.def.variants.every((_variant, index) =>
          info.alts.some((alt) => armCoversVariant(alt, index, type.def)),
        );
      }
      if (type.kind === "prim" && type.name === "bool") {
        return (
          info.alts.some((alt) => matchesBoolValue(alt, true)) &&
          info.alts.some((alt) => matchesBoolValue(alt, false))
        );
      }
      return info.alts.some((alt) => fieldFullyCovers(alt, type));
    case "variant":
      return (
        type.kind === "enum" &&
        info.def === type.def &&
        type.def.variants.length === 1 &&
        info.variantIndex === 0 &&
        type.def.variants[0]!.payloads.every((payload, slot) =>
          fieldFullyCovers(info.fields[slot] ?? { kind: "wildcard" }, payload),
        )
      );
    case "struct":
      return (
        type.kind === "struct" &&
        info.def === type.def &&
        info.def.fields.every((field, slot) =>
          fieldFullyCovers(info.fields[slot] ?? { kind: "wildcard" }, field.type),
        )
      );
    default:
      return false;
  }
}

/**
 * Whether an arm pattern matches every value of `type`: the top-level
 * coverage test for struct and primitive scrutinees, where coverage does not
 * decompose into variants. Wildcards and bindings cover; struct patterns
 * cover when every field they name does (a `..` rest imposes no constraint);
 * or-patterns when one alternative covers; guards, literals and ranges never.
 */
export function coversWholeType(info: PatternInfo, type: RhoType): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "or":
      return info.alts.some((alt) => coversWholeType(alt, type));
    case "at":
      return coversWholeType(info.inner, type);
    case "struct":
      return fieldFullyCovers(info, type);
    default:
      return false;
  }
}

/**
 * The scrutinee types the match machinery (and `if let` / `while let`)
 * accepts: the enum/struct/primitive shapes every pattern form reads, plus
 * `Array[T]` — the slice patterns' dynamic array shape (a `Slice[T]` or a
 * fixed array IS a struct, already inside the `struct` arm) — and `dyn
 * Trait`, the downcast form's scrutinee (its arms are typed bindings and
 * the catch-all).
 */
export function isMatchableScrutinee(type: RhoType): boolean {
  return (
    type.kind === "enum" ||
    type.kind === "struct" ||
    type.kind === "prim" ||
    type.kind === "array" ||
    type.kind === "dyn"
  );
}

/**
 * The entry-point shapes a `main` may return: a bare status (`i32`, `i64`,
 * `unit`) or a `Result` over one. The Result case returns the
 * `[okType, errType]` pair for the shape checks and the lowerer's epilogue.
 * Everything else is undefined, which is the checker's "main must ..." error.
 */
export function mainStatusShape(
  type: RhoType,
): "i32" | "i64" | "unit" | [RhoType, RhoType] | undefined {
  if (type.kind === "prim" && (type.name === "i32" || type.name === "i64" || type.name === "unit")) {
    return type.name;
  }
  return resultMainShape(type);
}

/** The `Result[T, E]` pair behind a main return type, or undefined. */
export function resultMainShape(type: RhoType): [RhoType, RhoType] | undefined {
  if (
    type.kind === "enum" &&
    type.def.genericBase === "Result" &&
    type.def.typeArgs !== undefined &&
    type.def.typeArgs.length === 2
  ) {
    return [type.def.typeArgs[0]!, type.def.typeArgs[1]!];
  }
  return undefined;
}

/**
 * Whether ONE pattern matches every value of its type — the refutability
 * question `if let` and `while let` ask. This is exactly the match
 * exhaustiveness question with a single arm, so it goes through the same
 * joint-coverage machinery (`matrixCovers`): a wildcard, a binding, an
 * or-pattern with a total alternative, a struct pattern whose every field
 * covers, `true | false` over a bool, and an or-pattern whose alternatives
 * jointly cover an enum's variants are all irrefutable.
 */
export function patternIsIrrefutable(info: PatternInfo, type: RhoType): boolean {
  return matrixCovers([[info]], [type], { left: 20000 }) === true;
}

// ---------------------------------------------------------------------------
// Joint exhaustiveness over the pattern matrix.
//
// The single-arm tests above answer "does ONE pattern cover the whole type";
// they cannot see that several arms of one shape jointly cover it
// (`Outer.W(Inner.A)` + `Outer.W(Inner.B)` alongside `Outer.Z`). The decision
// procedure is Maranget's: run the arms as the rows of a matrix over the
// scrutinee's columns, and specialize column by column — a constructor
// column (an enum, bool, struct, tuple or fixed array) splits the rows per
// constructor and recurses on the sub-columns WITH the rest of each row, so
// the cross-column correlations survive; an open column (integer, string,
// float and char literals, ranges, the collection and reference types) has
// no enumerable constructors, so coverage stands only when the
// wildcard-headed rows alone cover the remaining columns — literal, range
// and guarded heads never contribute, the same law the single-arm tests
// apply.
//
// The struct path this replaces expanded each field column independently,
// asking per column "is it jointly covered by some arm?" — which accepted
// matches like `P { a: true, b: false } | P { a: false, b: true }` over
// `struct P { a: bool, b: bool }`: every column jointly covered, yet no
// value covered, because the arm covering `a: true` is not the arm covering
// `b: true`. The matrix form is exact for the enumerable columns, so it
// accepts strictly less: every match it accepts finds an arm for each of
// its values, and every match the per-column form PROVED (a total arm, or
// columns covered by one and the same arm) it still proves.
//
// `budget` bounds the recursion on adversarial shapes (deep nesting over
// wide enums); exhausting it answers "not proven", which is exactly the
// pre-joint behavior for the shapes it protects against.
//
// A refusal carries a WITNESS when the uncovered value's shape is made only
// of enumerable constructors: the failing specialization threads the
// missing vector back up, wrapping each constructor around its
// sub-witness. An open column never names its head — the law gives it no
// finite enumeration, and the wildcard-headed rows were dropped exactly
// where the named value would have to avoid them — so a witness that
// reaches one is dropped and the message falls back to the standard shape.
// An empty matrix names the missing vector with wildcards: no row matches
// anything there, so any values work.
// ---------------------------------------------------------------------------

export interface ExhaustBudget {
  left: number;
}

/** One row of the pattern matrix: one pattern per column, aligned to `types`. */
type MatrixRow = PatternInfo[];

/**
 * The shape one matrix column takes in the uncovered value a refusal names.
 * Built only from enumerable constructors — bool literals, enum variants,
 * struct/tuple/fixed-array products — with wildcards for the columns no
 * surviving row constrains (an empty matrix matches nothing, so any value
 * works there).
 */
type WitnessEntry =
  | { kind: "wildcard" }
  | { kind: "bool"; value: boolean }
  | { kind: "variant"; def: EnumDef; variantIndex: number; payloads: WitnessEntry[] }
  | { kind: "product"; def: StructDef; fields: WitnessEntry[] };

/** `n` unconstrained column entries, the shape a wildcard row expands to. */
export function wildcards(n: number): PatternInfo[] {
  return Array.from({ length: n }, () => ({ kind: "wildcard" }) as PatternInfo);
}

/**
 * Whether some matrix row matches every value vector of `types`: the
 * exhaustiveness question for the arms' rows. Returns `true` when covered,
 * `false` when not proven (the budget ran out, or an open column aborts the
 * witness), or the uncovered value's witness vector — one entry per column
 * of `types` — when the refusal names a shape.
 */
export function matrixCovers(
  rows: MatrixRow[],
  types: RhoType[],
  budget: ExhaustBudget,
): boolean | WitnessEntry[] {
  // A row of nothing but wildcards matches every value vector.
  if (
    rows.some((row) =>
      row.every((p) => p === undefined || p.kind === "wildcard" || p.kind === "bind"),
    )
  ) {
    return true;
  }
  // No rows at all: no arm matches anything, so the missing vector is free.
  if (rows.length === 0) {
    return types.map(() => ({ kind: "wildcard" }) as WitnessEntry);
  }
  if (budget.left <= 0) return false;
  budget.left -= 1;
  const head = types[0]!;
  const rest = types.slice(1);
  if (head.kind === "enum") {
    const def = head.def;
    for (let index = 0; index < def.variants.length; index++) {
      const variant = def.variants[index]!;
      const spec = rows.flatMap((row) => specializeVariant(row[0], index, def, row.slice(1)));
      const sub = matrixCovers(spec, [...variant.payloads, ...rest], budget);
      if (sub !== true) {
        if (Array.isArray(sub)) {
          return [
            {
              kind: "variant",
              def,
              variantIndex: index,
              payloads: sub.slice(0, variant.payloads.length),
            },
            ...sub.slice(variant.payloads.length),
          ];
        }
        return false;
      }
    }
    return true;
  }
  if (head.kind === "prim" && head.name === "bool") {
    for (const v of [true, false]) {
      const spec = rows.flatMap((row) => specializeBool(row[0], v, row.slice(1)));
      const sub = matrixCovers(spec, rest, budget);
      if (sub !== true) {
        if (Array.isArray(sub)) return [{ kind: "bool", value: v }, ...sub];
        return false;
      }
    }
    return true;
  }
  if (head.kind === "struct") {
    // A struct, a tuple and a fixed array are one single-constructor product:
    // the specialization expands the column into its field columns.
    const def = head.def;
    const fieldTypes = def.fields.map((field) => field.type);
    const spec = rows.flatMap((row) => specializeProduct(row[0], def, row.slice(1)));
    const sub = matrixCovers(spec, [...fieldTypes, ...rest], budget);
    if (sub !== true) {
      if (Array.isArray(sub)) {
        return [
          { kind: "product", def, fields: sub.slice(0, fieldTypes.length) },
          ...sub.slice(fieldTypes.length),
        ];
      }
      return false;
    }
    return true;
  }
  // An open column: the default matrix keeps the wildcard-headed rows alone.
  // Its failure names no head value (see the section comment), so no witness
  // survives this case.
  const spec = rows.flatMap((row) => specializeDefault(row[0], row.slice(1)));
  return matrixCovers(spec, rest, budget) === true;
}

/**
 * The rows a head pattern contributes when the column is an enum and the
 * specialization targets variant `index`: a wildcard row expands to
 * wildcards over the payload columns, a matching variant row hands its
 * payload patterns down, an or row expands per alternative, an at row rides
 * its inner shape, and every other head matches no value of this variant
 * and contributes none (a guarded arm may fall through; a literal, a struct
 * or a slice cannot match an enum value). `tail` is the rest of the row —
 * the columns after this one — carried through unchanged, which is what
 * keeps the cross-column correlations alive.
 */
function specializeVariant(
  head: PatternInfo | undefined,
  index: number,
  def: EnumDef,
  tail: PatternInfo[],
): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") {
    return [wildcards(def.variants[index]!.payloads.length).concat(tail)];
  }
  switch (head.kind) {
    case "at":
      return specializeVariant(head.inner, index, def, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeVariant(alt, index, def, tail));
    case "variant":
      if (head.def !== def || head.variantIndex !== index) return [];
      return [
        def.variants[index]!.payloads
          .map((_payload, slot) => head.fields[slot] ?? ({ kind: "wildcard" }) as PatternInfo)
          .concat(tail),
      ];
    default:
      return [];
  }
}

/**
 * The rows a head pattern contributes when the column is bool and the
 * specialization targets value `v`: a wildcard row rides through, a bool
 * literal matches or not, ors expand per alternative, ats ride their inner
 * shape, and every other head matches no bool and contributes none.
 */
function specializeBool(
  head: PatternInfo | undefined,
  v: boolean,
  tail: PatternInfo[],
): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") return [tail];
  switch (head.kind) {
    case "at":
      return specializeBool(head.inner, v, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeBool(alt, v, tail));
    case "lit":
      return head.lit.kind === "BoolLitExpr" && head.lit.value === v ? [tail] : [];
    default:
      return [];
  }
}

/**
 * The rows a head pattern contributes when the column is a struct, a tuple
 * or a fixed array — one single-constructor product, so the specialization
 * is unconditional: a wildcard row expands to wildcards over the field
 * columns, a struct-pattern row hands its field patterns down (a `..` rest
 * already filled the unlisted slots with wildcards), a slice row IS the
 * fixed array's constructor spelling (its prefix hands the element patterns
 * down; a `..` rest leaves the absorbed slots unconstrained; without the
 * fixed length — or at a length the checker already refused — it matches no
 * value of this column and contributes none), ors expand per alternative,
 * ats ride their inner shape, and every other head matches no value of this
 * struct and contributes none.
 */
function specializeProduct(
  head: PatternInfo | undefined,
  def: StructDef,
  tail: PatternInfo[],
): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") {
    return [wildcards(def.fields.length).concat(tail)];
  }
  switch (head.kind) {
    case "at":
      return specializeProduct(head.inner, def, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeProduct(alt, def, tail));
    case "struct":
      if (head.def !== def) return [];
      return [
        def.fields
          .map((_field, slot) => head.fields[slot] ?? ({ kind: "wildcard" }) as PatternInfo)
          .concat(tail),
      ];
    case "slice":
      if (head.fix === undefined || head.fix.n !== def.fields.length) return [];
      if (head.rest === undefined && head.prefix.length !== head.fix.n) return [];
      return [
        def.fields
          .map((_field, slot) => head.prefix[slot] ?? ({ kind: "wildcard" }) as PatternInfo)
          .concat(tail),
      ];
    default:
      return [];
  }
}

/**
 * The rows a head pattern contributes when the column is an open type: only
 * the unconstrained heads ride through (wildcards and bindings, ats riding
 * their inner shape, or-expansions included) — a literal, a range or any
 * constrained shape heads a row that covers part of the domain only, and
 * the open column has no enumerable constructors to specialize on, so the
 * row contributes nothing and coverage stands only if what remains covers
 * the rest.
 */
function specializeDefault(head: PatternInfo | undefined, tail: PatternInfo[]): MatrixRow[] {
  if (head === undefined || head.kind === "wildcard" || head.kind === "bind") return [tail];
  switch (head.kind) {
    case "at":
      return specializeDefault(head.inner, tail);
    case "or":
      return head.alts.flatMap((alt) => specializeDefault(alt, tail));
    default:
      return [];
  }
}

/**
 * Whether the enum variant `index` is covered by the column `patterns`
 * jointly: the specialization on that variant (wildcard rows and the
 * variant's own rows, or-expansions included) must cover the payload
 * columns with the rest of each row intact — the same question the match
 * on the variant's payload tuple would ask.
 */
export function variantJointlyCovered(
  patterns: PatternInfo[],
  index: number,
  def: EnumDef,
  budget: ExhaustBudget,
): boolean {
  const spec = patterns.flatMap((p) => specializeVariant(p, index, def, []));
  return matrixCovers(spec, [...def.variants[index]!.payloads], budget) === true;
}

/**
 * The per-variant coverage rows of a match's covering arms: one row list per
 * variant index (already padded to the variant's payload arity — the exact
 * rows `specializeVariant` produces with an empty tail), plus `total` when
 * any covering arm is a `_`/binding — directly or under an `or`/`at` — which
 * covers every variant at once. Built in one walk over the arms, so the
 * exhaustiveness question no longer re-walks and re-allocates every arm for
 * every variant (O(variants * arms) -> O(variants + arms)).
 */
export interface VariantCoverageBuckets {
  total: boolean;
  rows: MatrixRow[][];
}

/** Add the rows one covering pattern contributes to its variant's bucket;
 * answers true when the pattern covers every variant (a `_`/binding, possibly
 * inside an `or`/`at`). */
function bucketVariantRows(info: PatternInfo, def: EnumDef, rows: MatrixRow[][]): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "at":
      return bucketVariantRows(info.inner, def, rows);
    case "or":
      for (const alt of info.alts) {
        if (bucketVariantRows(alt, def, rows)) return true;
      }
      return false;
    case "variant": {
      if (info.def !== def) return false;
      const payloads = def.variants[info.variantIndex]!.payloads;
      rows[info.variantIndex]!.push(
        payloads.map((_payload, slot) => info.fields[slot] ?? ({ kind: "wildcard" } as PatternInfo)),
      );
      return false;
    }
    default:
      return false;
  }
}

/**
 * Bucket covering patterns by the variant they match, in arm order:
 * `total` when any pattern (through `or`/`at`) is a wildcard or binding,
 * otherwise `rows[index]` holds the specialized rows for variant `index`.
 */
export function bucketVariantCoverage(patterns: PatternInfo[], def: EnumDef): VariantCoverageBuckets {
  const rows: MatrixRow[][] = def.variants.map(() => []);
  let total = false;
  for (const p of patterns) {
    if (bucketVariantRows(p, def, rows)) {
      total = true;
      break;
    }
  }
  return { total, rows };
}

/**
 * The printed shape of a witness entry: `_`, a bool literal, a variant with
 * its payload shapes, a tuple's parenthesized elements, a fixed array's
 * bracketed elements, or a struct with its field shapes. Names only what
 * the witness law proves (see the section comment): every named position is
 * an enumerable constructor or a column no surviving row constrains.
 */
export function witnessText(entry: WitnessEntry): string {
  switch (entry.kind) {
    case "wildcard":
      return "_";
    case "bool":
      return entry.value ? "true" : "false";
    case "variant": {
      const variant = entry.def.variants[entry.variantIndex]!;
      if (variant.payloads.length === 0) return variant.name;
      return `${variant.name}(${entry.payloads.map(witnessText).join(", ")})`;
    }
    case "product": {
      const texts = entry.fields.map(witnessText);
      if (entry.def.fixArray !== undefined) return `[${texts.join(", ")}]`;
      if (entry.def.isTuple === true) return `(${texts.join(", ")})`;
      return `${entry.def.name} { ${entry.def.fields
        .map((field, slot) => `${field.name}: ${texts[slot]}`)
        .join(", ")} }`;
    }
  }
}

/**
 * Whether a pattern definitely matches the bool value `v` — used for the
 * bool exhaustiveness rule, where covering `true` and `false` separately is
 * enough (and `true | false` in one or-pattern covers both).
 */
export function matchesBoolValue(info: PatternInfo, v: boolean): boolean {
  switch (info.kind) {
    case "wildcard":
    case "bind":
      return true;
    case "at":
      return matchesBoolValue(info.inner, v);
    case "or":
      return info.alts.some((alt) => matchesBoolValue(alt, v));
    case "lit":
      return info.lit.kind === "BoolLitExpr" && info.lit.value === v;
    default:
      return false;
  }
}

/**
 * Collect the bindings of a resolved pattern: name -> type. Or-patterns are
 * transparent (their alternatives' bindings belong to the enclosing or as
 * well), which is sound because the checker enforces equal name sets and
 * types across alternatives.
 */
export function orBindings(info: PatternInfo): Map<string, RhoType> {
  const out = new Map<string, RhoType>();
  collectBindings(info, out);
  return out;
}

function collectBindings(info: PatternInfo, out: Map<string, RhoType>): void {
  switch (info.kind) {
    case "bind":
      out.set(info.name, info.type);
      return;
    case "typedBind":
      out.set(info.name, info.type);
      return;
    case "variant":
    case "struct":
      for (const field of info.fields) collectBindings(field, out);
      return;
    case "or":
      for (const alt of info.alts) collectBindings(alt, out);
      return;
    case "at":
      out.set(info.name, info.type);
      collectBindings(info.inner, out);
      return;
    case "slice":
      for (const elemInfo of info.prefix) collectBindings(elemInfo, out);
      if (info.rest?.name !== undefined && info.rest.type !== undefined) {
        out.set(info.rest.name, info.rest.type);
      }
      return;
    case "guarded":
      collectBindings(info.inner, out);
      return;
    default:
      return;
  }
}

