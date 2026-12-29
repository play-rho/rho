/**
 * Element-wise loop vectorization — the auto-vectorizer for the shapes the
 * language's own laws can prove, riding the std/simd tier's emitter machinery:
 *
 *   let n = a.len();                    (or `for i in 0..a.len()`, whose
 *   let mut i = 0;                       lowering hoists the same len call)
 *   while i < n { c[i] = a[i] + b[i]; i += 1 }
 *     ==>  while i + 4 <= n { 4-wide window load/op/store; i += 4 }
 *          while i < n     { the original scalar body; i += 1 }
 *
 * The rewrite emits exactly the IR a hand-spelled std/simd loop produces —
 * `rho_simd_load_*`/`rho_simd_store_*` calls (the emitter expands each in
 * place: bounds check + one 0xFD window move) and the `wasm: "v128"` lane
 * binops — so every downstream pass (rc-insert's borrowed variants, the loop
 * hoist, address strength reduction, coalescing) sees ordinary std/simd code.
 * No emitter change rides this pass, and the pass runs only where the SIMD
 * tier is on (the caller gates it on `simdSurfaceEnabled`); an off-tier build
 * is untouched, byte for byte.
 *
 * WHY THE FIRING LAW IS THIS NARROW. A checked element access traps with its
 * own span and index when the index leaves range; a 4-wide window at `i`
 * needs `i + 4 <= len`, so a windowed rewrite of a CHECKED loop traps up to
 * three iterations earlier than the scalar's first out-of-range element —
 * with a different record and different pre-trap side effects. Trap parity
 * is a pillar, so the pass fires only where nothing it emits can trap:
 *
 * - The bound `end` must be produced by `rho_array_len`/`rho_bytes_len` on
 *   one receiver X (the counting-loop law's own spelling, the shape the
 *   bounds elision proves): `end == len(X)` at loop entry, the stretch
 *   between the len call and the loop admits nothing that could change a
 *   length, and the body admits nothing but the recognized accesses and pure
 *   lane-mappable computation. The main loop's own condition `i + 4 <= end`
 *   then proves every window it executes in range, and the tail (`i < end`)
 *   is the original body with the original check profile — the proof
 *   transfers because the tail's counter range is a subset of the original's.
 * - Every OTHER receiver Y in the body needs every window the main loop
 *   executes in range for Y. Two proofs, in the order they are taken:
 *   the BUILD law — Y was produced by `rho_array_fill_val`
 *   (Array.new(count, value)) whose count traces — through write-once copies
 *   — to the same constant or the same source local as X's own build's count
 *   (X must be build-proven too: a parameter's length is known only equal to
 *   the bound, never to Y's) — keeps the exact pre-widening rewrite; and the
 *   MIN-BOUND law for everything the build law cannot
 *   prove: the rewrite hoists one `len(Y)` read of its own into a prelude
 *   immediately before the main loop and conjuncts the main condition with
 *   `i + step <= len(Y)`, so every window it executes is in range for Y by
 *   the same argument X's own bound gives. Aliased receivers fire under it
 *   (same-index windows with loads before stores keep aliased receivers'
 *   values equal; the conjunct carries the bounds), and so do two-parameter
 *   bodies. A build-proven receiver never
 *   gains the prelude, so the build-law shapes keep their exact rewrite.
 * - Every access site's index is the counter — exactly, or plus ONE base the
 *   offset law proved loop-invariant (THE OFFSET WINDOWS below); no second
 *   induction, no counter multiple — and every get precedes every set (the
 *   map shape; a body that reads a slot it already wrote this iteration
 *   refuses). The body writes
 *   nothing but the counter's step — and, under the REDUCTION
 *   widening, the one accumulator: a final image whose lanes add onto
 *   the accumulator in the exact scalar order (`total += a[i]`), replacing
 *   the horizontal add the lane vocabulary lacks with lane extracts
 *   chained in the scalar association — four over the 4-byte slots, two
 *   over the 8-byte slots (f64x2/i64x2, the two-lane families) —
 *   bit-identical for IEEE add and
 *   wrapping integer add; Bytes refuses — its lanes are packed 4-byte groups —
 *   and the debug build's overflow-stamped add refuses with the lane ops).
 *
 * THE SCANS. Both the stretch before the loop (every executed prefix down
 * the container chain, the knowledge-walk's regions) and the loop's own body
 * are the elision's exhaustiveness argument, re-derived: plain scalar
 * computation, the length-preserving element accesses (reads, writes, length
 * reads — any receiver: they never change any length), the builds and the
 * negative-count trap guards, the pre-sizing constructors (`rho_array_new*`
 * / `rho_bytes_new*` — a FRESH object is length-neutral for every existing
 * one) and the pre-sized builder's one post-loop length write (presize's
 * storeField at the length word; any other field store refuses) — and
 * nothing else. Pushes, pops, user calls and other field stores refuse: rho
 * has no mutable globals, but the scan refuses anything that could reach a
 * candidate through an alias rather than track aliases. A push-built
 * receiver fires through presize's rewrite (its builder call, unchecked
 * store loop and length write all sit in the scanned stretch, and the
 * min-bound prelude re-reads its final length at the loop); a raw push left
 * in the stretch (a shape presize refuses) still keeps the scalar loop —
 * pinned in the tests. The instrumented debug build's step calls and the
 * overflow-stamped add/sub/mul refuse the same way: their per-statement
 * effects must stay with the statement.
 *
 * THE GUARD ADMISSION. One early-return shape the scan now reads: an `if`
 * whose one arm is a straight-line stretch ending in `return` (the exit
 * path — it never reaches the loop) and whose other arm falls through.
 * What executes on the way to the loop is the condition's own computation
 * and the fall-through arm, so the scan reads those and skips the exit arm
 * — but the `if` is admitted only when the discharge law reads its
 * condition: one side is the loop's bound `end`, the other a candidate
 * receiver's length, and the operator exits unless `len(Y) >= end` holds
 * (`len(Y) < end`, `end > len(Y)`, or `len(Y) != end` — the checked
 * wrapper's BufferTooSmall/LengthMismatch spellings). Then the guard has
 * PROVEN, on the fall-through path the loop executes, exactly what the
 * min-bound prelude would have demanded for Y — `len(Y) >= end` at loop
 * entry — so Y gains no prelude conjunct of its own (the main condition's
 * `i + step <= end` bounds Y's windows through the proven fact and the
 * stretch's length stability), and the remark names how many receivers a
 * plan's guards discharged. A guard-shaped `if` the law cannot read (a
 * data-dependent divisor scan, an `n == 0` empty check, the mirrored
 * `len(Y) > end` polarity, lengths with no end side, nested control in the
 * exit arm) refuses with `guard is not a length proof`; a guard nested
 * under a non-guard `if` may still be admitted for the scan (the length
 * law never needed dominance) but proves nothing there — facts are
 * recorded only on the dominated path, the region prefixes and guard
 * fall-throughs, where the guard runs unconditionally on the way to the
 * loop. Anything else a candidate might write stays refused (`bounds`),
 * the guard's exit arm included.
 *
 * THE OFFSET WINDOWS. An access may index `base + counter` where `base` is
 * loop-invariant on the widened loop: a non-negative i32 constant, or a
 * non-heap i32 local nothing under the loop's subtree writes and neither the
 * counter nor the bound. The window at `base + i` covers
 * `base + i .. base + i + step - 1`, so an offset receiver's range law is
 * its own MIN-BOUND conjunct, widened by the base: the prelude computes
 * `dY = len(Y) - base` and `okY = base >= 0` once before the main loop, and
 * the main condition conjuncts `i + step <= dY` with `okY`. The pair proves
 * every executed window in range for Y in exact i32 arithmetic — when the
 * conjunct passes, the base is non-negative and `i + step <= dY` holds over
 * true values (the counter's own condition keeps `i + step` from wrapping),
 * so `base + i + step <= len(Y)` with no wrap on either side. A negative
 * base, or one past its receiver's length, fails the conjunct at the first
 * iteration and the main loop hands the whole trip to the tail — the
 * scalar's checked accesses, trapping exactly where the scalar traps and
 * leaving the same pre-trap state (the tail replays every element the
 * windows did not cover). A build-proven or guard-discharged length
 * (`len(Y) >= end`) never covers an offset window: an offset receiver
 * always takes the widened conjunct, never the discharge. The bound itself
 * may be any stable scalar local rather than a length read — a parameter
 * (`while j < n`), a hoisted constant or product, an enclosing loop's
 * induction variable (`while t < j`, the bound a sibling counter; its
 * writes all sit outside this loop's subtree, which the subtree write
 * scan refuses to allow inside). No window then leans on
 * `end == len(X)` for its range: every receiver — an exact-index counter
 * (base 0), an offset base, a slice view's own len word — takes its own
 * min-bound conjunct (`i + step <= len(Y)`, the offset law's widened form
 * when a base is present), preluded once and ANDed into the main
 * condition, and the bound is only the trip count (both the main loop's
 * `i + step <= end` and the tail's `i < end` read the same live local;
 * nothing the rewrite emits writes it and the loop subtree may not either —
 * the counter's start stays a non-negative constant either way). A trip a
 * conjunct cuts short hands the rest to the tail, the original loop with
 * its own checks, so a non-length bound traps exactly where the scalar
 * loop would have trapped.
 *
 * THE ALIGNMENT LAW. Loads and stores whose window phases differ — one
 * exact against one offset, or two different bases — can overlap across
 * iterations in a way the scalar's element-at-a-time order never produces
 * (the write window of iteration k against the read window of iteration
 * k - d), so every (write, read) site pair whose bases are not provably
 * the same value takes one runtime conjunct in the main condition:
 * `(baseWrite - baseRead) mod step == 0`, computed once in the prelude.
 * Aligned phases make the windowed chain replay the scalar's element chain
 * exactly — each read window then coincides with one earlier write window
 * lane for lane, aliased receivers included, value-exact by induction over
 * the shared element order — and misaligned phases fail the conjunct, so
 * the main loop leaves the whole trip to the tail. Constant bases fold
 * statically: a provably misaligned pair refuses (`offset alignment`), a
 * provably aligned pair needs no guard. One receiver's sites must share
 * ONE base (`offset mismatch`) — its load and store windows are the
 * in-place read-modify-write shape, exact like today's same-index law,
 * only when the phases coincide. A base the law cannot prove invariant
 * refuses (`offset base is not invariant`); a negative constant base
 * refuses (`negative constant offset` — the scalar would trap from the
 * first iteration, and a guard that can never pass widens nothing).
 *
 * THE STRETCH GUARDS, WIDENED. A guard-shaped `if` whose condition the
 * discharge law cannot read now still admits the scanned stretch when its
 * condition provably cannot touch a fact the loop's proof carries — the
 * condition's computation makes no call but a length read, no operand
 * names the bound of a length-bound loop, and no length read names that
 * bound's own receiver: the wrapper's dimension checks (`m < 0`, `k == 0`)
 * and product-form length checks (`a.len() < m * k`) skip their exit arms
 * and prove nothing — the exit arm never reaches the loop, so the scan's
 * stability argument is unaffected. A condition that names the bound of a
 * length-bound loop must remain a discharge the trip count can use, or
 * refuse (`guard is not a length proof`), and a condition computed from
 * element data (any non-length call — the data-dependent divisor scan)
 * stays refused.
 *
 * THE OPS. Exactly the std/simd vocabulary, mapped 1:1: f32 add/sub/mul/div
 * and the min/max/abs/neg/sqrt method spellings over f32 windows; wrapping
 * i32 add/sub/mul and the lane-blind and/or/xor over i32 windows; and/or/xor
 * ONLY over Bytes windows (a byte add wraps at 8 bits where the lane add
 * wraps at 32 — refuse; xor/and/or are lane-width-agnostic, and a constant
 * operand must be byte-uniform so every lane's byte op equals the scalar's
 * masked byte op). Integer division and remainder refuse (no per-lane trap
 * exists); casts and bit reinterpretations refuse (no convert op in the
 * tier's vocabulary). A binop carrying a narrow-law mask refuses everywhere
 * but the Bytes windows: the word-slot narrow arrays (u16/i16/i8 — the
 * elements ride full 4-byte words) mask every op at production, and a
 * rewrite that kept the unmasked 32-bit lane op would store words the
 * scalar twin never produces (the reads are raw). Loop-invariant scalar
 * operands splat per iteration — the same shape the hand-spelled loop
 * produces.
 *
 * THE WIDENED OPS (the families the loop's own ops name, each exact where it
 * rides): the shifts — scalar `<<` over i32 windows maps onto the
 * i32x4 shifts and over i64 windows onto the i64x2 shifts for ANY loop-
 * invariant count, because both sides take the count modulo the lane width
 * by the same wasm law (i32: mod 32, i64: mod 64), and the count rides the
 * lane instruction as the scalar i32 operand it already is — no splat exists
 * for a shift. Over Bytes the shift count must be a CONSTANT with
 * `count & 31 < 8` (the scalar result masks to the byte after shifting by
 * `count mod 32`, the lane shifts by `count mod 8`; the two agree for every
 * byte exactly when the mod-32 count is already below the lane width), and
 * the signed byte shift refuses outright — a byte lane at 0x80 reads as
 * negative i8 and the lane's arithmetic shift answers a different byte than
 * the scalar's unsigned shift. The rounding family: scalar
 * ceil/floor/trunc/nearest over f32/f64 windows are the same IEEE rounding
 * per lane, one lane instruction each, bit-identical to the scalar twin.
 * Everything else with a lane twin but no scalar shape in the map (the
 * saturating adds, the narrows, the compares' masks, the dot, popcount —
 * whose method surface is i32/i64/u32/u64-only, never a byte element)
 * keeps refusing — no scalar spelling produces them.
 *
 * The rewrite doubles the body (main + tail), so the size budget and the
 * per-function cap mirror the unroll passes'. Candidates are collected for
 * the whole function before any rewrite applies (the new main/tail nodes are
 * never re-recognized — the tail keeps the original scalar shape by
 * construction and must not re-fire).
 *
 * THE COVERAGE FAMILIES. Three site families ride the one
 * recognizer: the word/wide-slot arrays (the original coverage), the
 * BYTE-PACKED carriers — `Bytes` and `Array[byte]`, whose `rho_bytes_get/set`
 * and `rho_array_get1/set1` sites both lower to byte-indexed slots over the
 * same +12/+20 header shape, so both ride the bytes windows (the i8x16 wrap
 * family, the lane-blind i32x4 bitwise family, the constant-count shifts) —
 * and the SLICE windows: a `Slice[T]` view is three function-local words
 * (owner, start, len; the checker freezes the owner while the view lives),
 * the elided scalar site reads (owner, start + counter) through the
 * `_unchecked` helpers, and the rewrite re-emits the same address for the
 * window call. The window's in-range proof rides the slice invariant
 * `start + len <= owner.len` — the same fact the bounds pass's elision
 * already bets on for the scalar body — and the bound is the view's own len
 * word (`groupGet` member 2), read once before the loop exactly like a len
 * call's hoisted local. A second view in the body rides the min-bound law
 * (its own len word hoisted into the prelude, one more conjunct).
 *
 * Heap-element sites (the `_b` element accessors with a non-zero heap flag —
 * `Array[string]`, `Array[Array[T]]`, the group arrays) refuse: the window
 * moves four reference words with no RC traffic, where the scalar twin's
 * get/set pair owns and releases each element. A widening that dropped the
 * ownership would corrupt the RC balance — the law refuses the site, the
 * loop stays scalar.
 *
 * THE REDUCTION FAMILIES. The exact-order chain admits every pure binop the
 * scalar vocabulary spells the accumulation with — add, sub, mul over
 * f32/f64/i32/i64 and fmin/fmax over the floats — not just the f32/i32 add:
 * the rewrite replaces one op per iteration with lane extracts chained
 * onto the accumulator IN THE SCALAR ORDER (four over the 4-byte slots,
 * two over the 8-byte slots — the f64x2/i64x2 families ride the same
 * lowering), so any deterministic,
 * non-trapping op is bit-identical to the scalar loop regardless of
 * associativity (the order is the scalar's own). Wrapping integer ops ride
 * the release law; the debug build's overflow-stamped ops refuse with the
 * lane ops (trap parity). Byte reductions refuse: the byte window's lanes
 * are packed 4-byte groups, and chaining them would reorder the elements.
 *
 * THE FIXED-ARRAY WINDOWS. A fixed array `[T; N]` is a value struct, and its
 * length is IN THE TYPE — the one carrier whose length needs no runtime
 * proof at all. What constrains it is the REPRESENTATION, and the pass
 * reads the lowering's two shapes for what they are:
 *
 * - N <= 16 over a group binding (a local, a field chain rooted at one):
 *   the members live in frame slots, and the runtime-indexed element access
 *   is one index `switch` — case k reads (or writes) member k, the
 *   out-of-range index taking the `__rho_trap` fallback. Frame slots have
 *   no address, so there is no memory window to emit; the DISPATCH SHAPE
 *   ITSELF is the admission: a loop whose bound is a compile-time constant
 *   B and whose element sites are these dispatches has its whole index
 *   range — `start .. start + B - 1` over the exact counter — below every
 *   dispatch's case count, so the scalar loop cannot trap, and the rewrite
 *   replaces it with STRAIGHT-LINE WINDOWS over the frame slots: one image
 *   per `step` members (step member `groupGet`s, the splat of lane 0, one
 *   `simdReplaceLane` per further lane — the assembly IS the window load
 *   when the receiver has no memory to load from), the body's lane ops
 *   mapped exactly as the loop shapes spell them, and the stores scattered
 *   back with lane extracts + `groupSet`s. The reduction chains each
 *   window's lanes onto the accumulator in the scalar order, window by
 *   window — the same exact-order law. The tail is the original loop moved
 *   whole, re-based at `start + windows * step`, so the leftover elements
 *   (and the counter's post-loop value) keep the scalar's own shape. A
 *   bound that reaches past a case count refuses (`trap parity` — the
 *   scalar traps, the widened code has no trap to keep parity with); a
 *   loop shorter than one window refuses (`size budget`); a non-scalar
 *   element word (`fix element` — the narrow/byte/bool lanes do not widen;
 *   the mask law independently refuses every wrap-sensitive op on the
 *   narrow words anyway); a compound write's multi-instruction cases
 *   refuse (`body shape`), as does any body mixing these dispatch sites
 *   with the plain array/Bytes sites (the two shapes need different
 *   rewrites). Distinct group locals never alias (value semantics), and
 *   same-local read+write is the in-place read-modify-write shape the
 *   loads-before-stores window order keeps exact.
 * - N > 16 over a group binding, and every MEMORY-BACKED receiver (a heap
 *   struct's inline fixed-array field): the loop snapshots the array into
 *   a heap buffer and the sites are `rho_fix_getg`/`rho_fix_setg` calls
 *   addressing `obj + off + idx * stride`. There is no length word at +12
 *   for a window check and no contiguous-carrier header the window helpers
 *   trust (the Array windows address `*(recv + 20) + idx * stride`), so
 *   these sites refuse with the family's `unsupported call` — recorded as
 *   owed, not silently skipped: honoring them needs a fix-window accessor
 *   family of its own (emitter surface, bounds/hoist/rc tables), its own
 *   slice.
 *
 * THE REMARKS. On request (the `vectorizeReport` option) every candidate
 * loop's decision lands in the report: the vectorized loops with their
 * window width, lane family and shape (plus, when the guard admission
 * carried them, the receiver count the stretch guards discharged), and the
 * refused loops with the reason (not a counting loop, bounds, body shape,
 * unsupported call, alias, integer division, trap parity, unsupported op,
 * narrow mask, mixed families, reassociation, heap element, size budget,
 * operand shape, shift count, byte-uniform constant, family budget, guard
 * is not a length proof, offset base is not invariant, offset mismatch,
 * offset alignment, negative constant offset). The report is a diagnostic
 * surface only — never a gate; a compile that asked for no report behaves
 * byte-identically to one that did.
 *
 * Deterministic like every pass: same IR in, same IR out.
 */

/** One loop's vectorization decision, for the on-request report. */
export interface VectorizeRemark {
  /** The function holding the loop. */
  fn: string;
  /** The loop's source span (the first span found in the loop), when any —
   * some IR spans carry the start alone. */
  span?: { start: number; end?: number } | undefined;
  /** true: the loop rewrote into a windowed main loop plus the scalar tail. */
  vectorized: boolean;
  /** Elements per window (4 for the 4-byte slots, 2 for the 8-byte slots,
   * 16 for the byte-packed carriers) — vectorized loops only. */
  width?: number | undefined;
  /** The lane family and the lane ops the body mapped onto
   * (`"f32x4 mul"`, `"i32x4 add,xor"`) — vectorized loops only. */
  family?: string | undefined;
  /** `"map"` (element-wise stores), `"reduce"` (the exact-order chain), or
   * `"copy"` (window moves with no lane ops) — vectorized loops only. */
  shape?: string | undefined;
  /** How many widened receivers a proven stretch guard discharged — the
   * guard's own length check replaces the min-bound prelude's conjunct for
   * that receiver, so the emitted main condition stays the plain
   * `i + step <= end`. Present (and > 0) only on vectorized loops that
   * fired through the guard admission. */
  guardsDischarged?: number | undefined;
  /** Why the loop stayed scalar — refused loops only. */
  reason?: string | undefined;
}

/** The on-request vectorization report (the `vectorizeReport` option). */
export interface VectorizeReport {
  remarks: VectorizeRemark[];
}

import { IrFunc, IrInstr, IrModule, isOverflowCheckedBinop } from "../ir.js";
import { collectWrites, writerOf, walkInstrs } from "../irwalk.js";
import type { SimdLanes } from "../types.js";

// The lane vocabulary below (the op tables, the flavor/carrier classifiers,
// the budgets) is the vectorizer's SHARED LAW, not shape matching: the
// substrate vectorizer (`src/oir/vec.ts`) reads these exports so the two
// engines map body ops onto exactly the same lane surface and refuse with
// exactly the same reason texts. When the migration's last slice deletes
// this file, the vocabulary moves with it (the ADR's law: a pass's pins
// move with the pass).
/** Largest whole-body subtree (in instructions) the rewrite duplicates. */
export const MAX_BODY = 96;

/** Most loops one function may vectorize (the module-bytes guard). */
export const MAX_VECTORIZES_PER_FUNC = 8;

/** Numeric headroom for every constant that enters the trip arithmetic. */
export const NUM_LIMIT = 1 << 30;

/**
 * The length-preserving element accesses the strict scans admit (the same
 * family bounds.ts's SAFE_CALLS classifies): reads, writes and length reads.
 * The std/simd window twins are length-preserving too (a candidate's own
 * rewrite, or hand-written code, sitting in a later candidate's scanned
 * stretch). Everything else — pushes, pops, user calls, allocations — kills
 * the proof: the length stability ends where they begin.
 */
export const LENGTH_PRESERVING =
  /^(rho_array_get|rho_array_get1|rho_array_get8|rho_array_get8f|rho_array_set|rho_array_set1|rho_array_set8|rho_array_set8f|rho_bytes_get|rho_bytes_set|rho_array_len|rho_bytes_len|rho_simd_load_i16x8|rho_simd_store_i16x8|rho_simd_load_f32x4|rho_simd_store_f32x4|rho_simd_load_i32x4|rho_simd_store_i32x4|rho_simd_load_f64x2|rho_simd_store_f64x2|rho_simd_load_i64x2|rho_simd_store_i64x2|rho_simd_bytes_load_f32x4|rho_simd_bytes_store_f32x4|rho_simd_bytes_load_i32x4|rho_simd_bytes_store_i32x4|rho_simd_bytes_load_f64x2|rho_simd_bytes_store_f64x2|rho_simd_bytes_load_i64x2|rho_simd_bytes_store_i64x2|rho_simd_bytes_load_i16x8|rho_simd_bytes_store_i16x8|rho_simd_bytes_load_i8x16|rho_simd_bytes_store_i8x16|rho_simd_bytes_load_ext8x8_s|rho_simd_bytes_load_ext8x8_u|rho_simd_bytes_load_ext16x4_s|rho_simd_bytes_load_ext16x4_u|rho_simd_bytes_load_ext32x2_s|rho_simd_bytes_load_ext32x2_u)(_unchecked)?(_b)?$/;

/**
 * The builds whose length law the chase takes: Array.new(count, value) —
 * `rho_array_fill_val[_h] args [tag, value, count]` — builds a `count`-length
 * array. The empty `rho_array_new` and the capacity-only `rho_bytes_new_cap`
 * prove no length (Bytes grows by push), so they refuse the chase; a Bytes
 * receiver is therefore provable only as X itself (the bound's receiver).
 */
// The fill constructor's slot twins: the 4-byte-slot word fill, the byte-slot
// fill (`1`, Array[byte] — byte-packed, one byte of storage per element), the
// i64 wide-slot fill (`8`) and the f64 slot fill (`8f`) — one build law.
const BUILD_FILL = /^rho_array_fill_val(1|8|8f)?(_h)?$/;
/** Index of the count argument in the fill call's args. */
const FILL_COUNT_ARG = 2;

/** The element flavor a recognized site carries. */
export type Flavor = "f32" | "f64" | "i32" | "i64" | "bytes";

export function isArrayGet(func: string): boolean {
  return /^rho_array_get(_unchecked)?(_b)?$/.test(func);
}
export function isArraySet(func: string): boolean {
  return /^rho_array_set(_unchecked)?(_b)?$/.test(func);
}
export function isBytesGet(func: string): boolean {
  return /^rho_bytes_get(_unchecked)?(_b)?$/.test(func);
}
export function isBytesSet(func: string): boolean {
  return /^rho_bytes_set(_unchecked)?(_b)?$/.test(func);
}
/** Array[byte] — the byte-packed array carrier (one byte of storage per
 * element, the same layout Bytes uses; the window helpers' +12/+20 header
 * shape both carriers share). */
export function isByteSlotGet(func: string): boolean {
  return /^rho_array_get1(_unchecked)?(_b)?$/.test(func);
}
export function isByteSlotSet(func: string): boolean {
  return /^rho_array_set1(_unchecked)?(_b)?$/.test(func);
}

/** The flavor of a recognized get call (undefined = not a recognized get). */
export function flavorOfGet(instr: Extract<IrInstr, { k: "call" }>): Flavor | undefined {
  if (isArrayGet(instr.func)) return instr.resultConv === "bitsf32" ? "f32" : "i32";
  // The 8-byte-slot accessors: Array[f64] reads f64, Array[i64] reads i64
  // (no conversion wrinkle — the value IS the slot's 8 bytes).
  if (/^rho_array_get8f(_unchecked)?(_b)?$/.test(instr.func)) return "f64";
  if (/^rho_array_get8(_unchecked)?(_b)?$/.test(instr.func)) return "i64";
  if (isBytesGet(instr.func)) return "bytes";
  if (isByteSlotGet(instr.func)) return "bytes";
  return undefined;
}

/** The flavor of a recognized set call (undefined = not a recognized set). */
export function flavorOfSet(instr: Extract<IrInstr, { k: "call" }>): Flavor | undefined {
  if (isArraySet(instr.func)) return instr.argConv?.[2] === "f32bits" ? "f32" : "i32";
  if (/^rho_array_set8f(_unchecked)?(_b)?$/.test(instr.func)) return "f64";
  if (/^rho_array_set8(_unchecked)?(_b)?$/.test(instr.func)) return "i64";
  if (isBytesSet(instr.func)) return "bytes";
  if (isByteSlotSet(instr.func)) return "bytes";
  return undefined;
}

/** The site's window carrier: the bytes helpers index bytes over BOTH
 * byte-packed carriers (Bytes and Array[byte]); the array helpers index
 * elements of the slot families. Decided per site — one body may mix
 * carriers of one flavor (a Bytes load into an Array[byte] store), but a
 * receiver's own length always reads through its own carrier's helper. */
export function carrierOf(call: Extract<IrInstr, { k: "call" }>): "array" | "bytes" {
  return isBytesGet(call.func) || isBytesSet(call.func) ? "bytes" : "array";
}

/**
 * The heap-element law: a recognized element site whose heap flag (the
 * trailing const arg the array accessors carry — `rho_array_get`'s third,
 * `rho_array_set`'s fourth argument) is absent must be zero. A non-zero
 * flag means the elements are references: the scalar twin's get/set pair
 * dup'd and released each element, and the window moves four reference
 * words with no RC traffic — the ownership would drop on the floor. The
 * site refuses; the loop stays scalar.
 */
export function heapElementFree(
  instr: Extract<IrInstr, { k: "call" }>,
  producerOfSlot: (slot: number) => IrInstr | undefined,
): boolean {
  const flagIdx = /^rho_array_set/.test(instr.func) ? 3 : /^rho_array_get/.test(instr.func) ? 2 : -1;
  if (flagIdx < 0) return true; // the bytes accessors carry no flag
  const flag = instr.args[flagIdx];
  if (flag === undefined) return true;
  const p = producerOfSlot(flag);
  if (p === undefined || p.k !== "const") return false; // a computed flag: refuse
  return Number(p.value) === 0;
}

/**
 * The reduction ops the exact-order chain admits: the rewrite replaces one
 * op per iteration with lane extracts chained onto the accumulator in
 * the scalar order (four over the 4-byte slots, two over the 8-byte
 * slots), so any deterministic non-trapping binop is
 * bit-identical to the scalar loop — the order is the scalar's own, and
 * associativity never enters. Wrapping integer add/sub/mul ride the release
 * law; fmin/fmax are associative to boot. Everything else (division and
 * remainder — the per-lane trap parity; the compares — no lane twin; the
 * casts) stays out.
 */
export const REDUCIBLE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["add", new Set(["f32", "f64", "i32", "i64"])],
  ["sub", new Set(["f32", "f64", "i32", "i64"])],
  ["mul", new Set(["f32", "f64", "i32", "i64"])],
  ["and", new Set(["i32", "i64"])],
  ["or", new Set(["i32", "i64"])],
  ["xor", new Set(["i32", "i64"])],
  ["fmin", new Set(["f32", "f64"])],
  ["fmax", new Set(["f32", "f64"])],
]);

/** The scalar wasm width a flavor's lanes ride (the extract/sum locals'). */
export function scalarWasmOf(flavor: Flavor): "f32" | "f64" | "i32" | "i64" {
  switch (flavor) {
    case "f32":
      return "f32";
    case "f64":
      return "f64";
    case "i64":
      return "i64";
    default:
      return "i32";
  }
}

/**
 * The lane family a body op's lane op belongs to — the one-family-per-candidate
 * law's unit. The four-lane float/integer families are the flavor's own; the
 * Bytes flavor splits: the bitwise ops ride the lane-blind i32x4 words (the
 * byte-uniform constant law), the wrap ops ride the true 8-bit lanes of
 * i8x16 — the scalar byte op wraps at 8 bits and so does i8x16_add/sub per
 * lane, so the map is exact where the i32x4 reading was not.
 */
export type LaneFam = "f32x4" | "f64x2" | "i32x4" | "i64x2" | "i8x16";

/** The v128 lane op (with its family) a scalar body op maps onto, or
 * undefined = refuse. */
export function laneOpOf(op: string, wasm: string, flavor: Flavor): { lane: string; fam: LaneFam } | undefined {
  if (flavor === "f32") {
    if (wasm !== "f32") return undefined;
    switch (op) {
      case "add":
        return { lane: "f32x4_add", fam: "f32x4" };
      case "sub":
        return { lane: "f32x4_sub", fam: "f32x4" };
      case "mul":
        return { lane: "f32x4_mul", fam: "f32x4" };
      case "div":
        return { lane: "f32x4_div", fam: "f32x4" };
      case "fmin":
        return { lane: "f32x4_min", fam: "f32x4" };
      case "fmax":
        return { lane: "f32x4_max", fam: "f32x4" };
      default:
        return undefined;
    }
  }
  if (flavor === "f64") {
    if (wasm !== "f64") return undefined;
    switch (op) {
      case "add":
        return { lane: "f64x2_add", fam: "f64x2" };
      case "sub":
        return { lane: "f64x2_sub", fam: "f64x2" };
      case "mul":
        return { lane: "f64x2_mul", fam: "f64x2" };
      case "div":
        return { lane: "f64x2_div", fam: "f64x2" };
      case "fmin":
        return { lane: "f64x2_min", fam: "f64x2" };
      case "fmax":
        return { lane: "f64x2_max", fam: "f64x2" };
      default:
        return undefined;
    }
  }
  if (flavor === "i64") {
    // The wrapping integer ops of the 64-bit lanes: add/sub/mul wrap per
    // lane exactly like scalar i64; the bitwise ops are lane-blind; the
    // shifts take the count modulo 64 on both sides of the map.
    if (wasm !== "i64") return undefined;
    switch (op) {
      case "add":
        return { lane: "i64x2_add", fam: "i64x2" };
      case "sub":
        return { lane: "i64x2_sub", fam: "i64x2" };
      case "mul":
        return { lane: "i64x2_mul", fam: "i64x2" };
      case "and":
        return { lane: "i64x2_and", fam: "i64x2" };
      case "or":
        return { lane: "i64x2_or", fam: "i64x2" };
      case "xor":
        return { lane: "i64x2_xor", fam: "i64x2" };
      case "shl":
        return { lane: "i64x2_shl", fam: "i64x2" };
      case "shr_s":
        return { lane: "i64x2_shr_s", fam: "i64x2" };
      case "shr_u":
        return { lane: "i64x2_shr_u", fam: "i64x2" };
      default:
        return undefined;
    }
  }
  // i32 and Bytes windows: the wrapping integer ops.
  if (wasm !== "i32") return undefined;
  switch (op) {
    case "add":
      return flavor === "i32" ? { lane: "i32x4_add", fam: "i32x4" } : { lane: "i8x16_add", fam: "i8x16" };
    case "sub":
      return flavor === "i32" ? { lane: "i32x4_sub", fam: "i32x4" } : { lane: "i8x16_sub", fam: "i8x16" };
    case "mul":
      return flavor === "i32" ? { lane: "i32x4_mul", fam: "i32x4" } : undefined;
    case "and":
      return { lane: "i32x4_and", fam: "i32x4" };
    case "or":
      return { lane: "i32x4_or", fam: "i32x4" };
    case "xor":
      return { lane: "i32x4_xor", fam: "i32x4" };
    case "shl":
      // i32 windows: the count rides the lane instruction as the scalar i32
      // operand it already is, modulo 32 on both sides — any invariant count
      // is exact. Bytes windows: the lane shifts by count mod 8 where the
      // scalar shifts by count mod 32 before the byte mask — exact only for
      // a constant count already below 8 (checked at the plan).
      return flavor === "i32" ? { lane: "i32x4_shl", fam: "i32x4" } : { lane: "i8x16_shl", fam: "i8x16" };
    case "shr_s":
      // i32 windows only. Bytes refuse: a byte lane at 0x80 reads as a
      // negative i8, and the lane's arithmetic shift answers a different
      // byte than the scalar's shift over the unsigned element.
      return flavor === "i32" ? { lane: "i32x4_shr_s", fam: "i32x4" } : undefined;
    case "shr_u":
      return flavor === "i32" ? { lane: "i32x4_shr_u", fam: "i32x4" } : { lane: "i8x16_shr_u", fam: "i8x16" };
    default:
      return undefined;
  }
}

/** Whether a mapped lane op takes its second operand as the scalar i32
 * count (the shifts' shape — no v128 image, no splat). */
export function isLaneShift(lane: string): boolean {
  return lane.endsWith("_shl") || lane.endsWith("_shr_s") || lane.endsWith("_shr_u");
}

/** The v128 unop name (with its family) a scalar body unop maps onto, or
 * undefined = refuse. */
export function laneUnopOf(op: string, wasm: string, flavor: Flavor): { lane: string; fam: LaneFam } | undefined {
  if (flavor === "f32" && wasm === "f32") {
    switch (op) {
      case "abs":
        return { lane: "abs", fam: "f32x4" };
      case "neg":
        return { lane: "neg", fam: "f32x4" };
      case "sqrt":
        return { lane: "sqrt", fam: "f32x4" };
      case "ceil":
        return { lane: "f32x4_ceil", fam: "f32x4" };
      case "floor":
        return { lane: "f32x4_floor", fam: "f32x4" };
      case "trunc":
        return { lane: "f32x4_trunc", fam: "f32x4" };
      case "nearest":
        return { lane: "f32x4_nearest", fam: "f32x4" };
      default:
        return undefined;
    }
  }
  if (flavor === "f64" && wasm === "f64") {
    switch (op) {
      case "abs":
        return { lane: "f64x2_abs", fam: "f64x2" };
      case "neg":
        return { lane: "f64x2_neg", fam: "f64x2" };
      case "sqrt":
        return { lane: "f64x2_sqrt", fam: "f64x2" };
      case "ceil":
        return { lane: "f64x2_ceil", fam: "f64x2" };
      case "floor":
        return { lane: "f64x2_floor", fam: "f64x2" };
      case "trunc":
        return { lane: "f64x2_trunc", fam: "f64x2" };
      case "nearest":
        return { lane: "f64x2_nearest", fam: "f64x2" };
      default:
        return undefined;
    }
  }
  return undefined;
}

/** The lane family a flavor's window copies ride when the body has no ops
 * (the load/store names' family — every family's 16-byte reinterpret moves
 * the same bytes, so the pick is free). */
export function defaultFamOf(flavor: Flavor): LaneFam {
  switch (flavor) {
    case "f64":
      return "f64x2";
    case "i64":
      return "i64x2";
    case "f32":
      return "f32x4";
    default:
      return "i32x4"; // i32 arrays and Bytes copies
  }
}

/** A byte-uniform constant: all four bytes equal, so a lane-wide bitwise op
 * with it computes the masked byte op on every element. */
export function byteUniformConst(v: number): boolean {
  const b0 = v & 0xff;
  return b0 === ((v >>> 8) & 0xff) && b0 === ((v >>> 16) & 0xff) && b0 === ((v >>> 24) & 0xff);
}


/**
 * What the recognizer decided about one scalar slot the main loop consumes:
 * the window load of a get's result, a splat of a constant, a splat of a
 * loop-invariant scalar local, or the result of a lane op. Keyed by the slot
 * the scalar producer wrote. A lane op whose mapped instruction takes the
 * second operand as the scalar i32 count (the shifts) carries `count`
 * instead of planning the rhs as a v128 image — the lane shift instruction
 * has no splat shape.
 */
export type CountPlan =
  | { kind: "countConst"; wasm: "i32"; value: number | bigint }
  // `wrap`: the scalar count rides an i64 slot (the lowerer widens a shift
  // count to the left operand's width) and the lane instruction takes the
  // count as an i32 — the rewrite emits the i32 wrap first. Exact: the
  // lane shift takes the count modulo 64, and 64 divides 2^32, so the
  // wrapped count's mod-64 answer is the scalar's.
  | { kind: "countLocal"; local: number; wrap?: boolean };

/**
 * The address base one site's window rides: the exact counter, or the
 * counter plus one value the offset law proved loop-invariant (a
 * non-negative i32 constant, or a non-heap i32 local the loop subtree
 * never writes and neither the counter nor the bound).
 */
type SiteBase = { kind: "exact" } | { kind: "local"; slot: number } | { kind: "const"; value: number };

/**
 * One node of a computed offset base (THE COMPUTED BASE): a write-once pure
 * i32 binop the loop body spells on the way to an access index (`i * n`
 * under `a[i * n + t]`), whose leaves are all loop-stable. The rewrite
 * hoists the chain into fresh prelude temps and every window reads the
 * temp the way it reads a hoisted base local. `dst` is a synthetic slot
 * (negative, never colliding with a real local); the build allocates the
 * real local and substitutes.
 */
type BaseChainNode = {
  dst: number;
  op: string;
  wasm: "i32";
  lhs: ChainOperand;
  rhs: ChainOperand;
};
type ChainOperand =
  | { kind: "slot"; slot: number }
  | { kind: "const"; value: number | bigint; wasm: string }
  | { kind: "node"; dst: number };

/** Serialize a chain (for the structural dedup across sites) and walk it. */
const chainKeyOf = (node: BaseChainNode, byDst: Map<number, BaseChainNode>): string => {
  const side = (o: ChainOperand): string => {
    if (o.kind === "slot") return `s${o.slot}`;
    if (o.kind === "const") return `c${o.wasm}:${o.value}`;
    const n = byDst.get(o.dst)!;
    return `(${chainKeyOf(n, byDst)})`;
  };
  return `${node.op} ${side(node.lhs)} ${side(node.rhs)}`;
};

/** Whether two site bases name the same window phase. */
function sameBase(a: SiteBase, b: SiteBase): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "local" && b.kind === "local") return a.slot === b.slot;
  if (a.kind === "const" && b.kind === "const") return a.value === b.value;
  return true; // both exact
}

type VectorPlan =
  | { kind: "load"; call: Extract<IrInstr, { k: "call" }>; recv: number; view?: number; base?: SiteBase }
  | {
      /** A fixed-array dispatch read (THE FIXED-ARRAY WINDOWS): the value
       * is member `memberBase + i` of the group local's frame slots — the
       * image assembles from `step` member reads per window, no memory
       * window exists or is needed. */
      kind: "fixLoad";
      local: number;
      memberBase: number;
      flavor: Flavor;
    }
  | { kind: "splatConst"; wasm: "f32" | "f64" | "i32" | "i64"; value: number | bigint }
  | { kind: "splatLocal"; local: number }
  | {
      kind: "op";
      instr: Extract<IrInstr, { k: "binop" | "unop" }>;
      count?: CountPlan;
      /** The operand slots the images read, chase-resolved to their planned
       * roots in body order (binop: [lhs, rhs] or [lhs] for a shift; unop:
       * [src]). The rewrite reads these instead of re-chasing the instr's
       * raw operand slots, which may be write-once copies of the roots. */
      operands: number[];
    };

/** One candidate loop's full rewrite plan. */
interface Plan {
  loop: Extract<IrInstr, { k: "while" }>;
  list: IrInstr[];
  /** The counter slot. */
  k: number;
  /** The bound slot (the len call's hoisted local, or a slice view's own
   * len word read the same way). */
  end: number;
  /** Byte-packed sites step 16 bytes; the 8-byte-slot arrays step 2
   * elements; the 4-byte-slot arrays step 4. */
  step: number;
  flavor: Flavor;
  /** The candidate's one lane family (the ops' table entries and the window
   * call names all carry it). */
  fam: LaneFam;
  /** The lane op names the body mapped onto (the remark's family). */
  ops: string[];
  /** "map" (element-wise stores), "reduce", or "copy" (no lane ops). */
  shape: "map" | "reduce" | "copy";
  /** The counter's compile-time start (the fixed-array shape's window
   * addressing and tail re-base read it; the loop shapes leave it unused). */
  start: number;
  /**
   * When the bound is a slice view's len word: the view's group base slot.
   * The view rides the bound (no prelude of its own); every site over it
   * indexes (owner, start + counter), the words the body's own groupGet
   * plumbing already computes.
   */
  sliceView: number | undefined;
  /** Vector image per scalar slot, in body order of the producers. */
  vectors: Map<number, VectorPlan>;
  /** The window stores, in body order: plain receiver slot or slice-view
   * base, value slot, span, the site's own window carrier, and the site's
   * address base (undefined = the exact counter). */
  stores: {
    recv: number;
    view: number | undefined;
    value: number;
    span: { start: number; end: number } | undefined;
    carrier: "array" | "bytes";
    /** The store site's own flavor: the per-element narrowing the scalar
     * store applies. One window family per candidate means every store
     * widens under the family too — a bytes store under an i32 window
     * (the scalar's i32-to-byte store coercion) has no lane twin, and the
     * scalar tail keeps the loop. */
    flavor: Flavor;
    base?: SiteBase;
    /** The fixed-array frame-slot spelling: the store scatters the image
     * back with lane extracts + `groupSet`s at member memberBase + i. */
    fix?: { local: number; memberBase: number };
  }[];
  /**
   * The runtime window-alignment guards: one entry per (write, read) site
   * pair whose bases are not provably the same value and did not fold
   * statically. Each emits one prelude conjunct `(w - r) mod step == 0`
   * ANDed into the main condition — aligned phases replay the scalar's
   * element chain exactly; a misaligned pair leaves the whole trip to the
   * tail.
   */
  align: { w: SiteBase; r: SiteBase }[];
  /**
   * The widened receivers (the min-bound law): each one hoists its
   * own length read before the main loop and adds one `i + step <= len(Y)`
   * conjunct to the main condition, which proves every window in range for
   * it without any build proof. A build-law receiver never lands here, so
   * every shape that fires before the widening keeps its exact rewrite.
   * A plain receiver's read is the carrier's own len call; a slice view's
   * is a `groupGet` of its member-2 word. An entry with a `base` widens
   * the conjunct by the offset: `i + step <= len(Y) - base`, gated by
   * `base >= 0` for a runtime base — the offset windows' range law.
   */
  minBound: { local: number; view: boolean; lenFunc: "rho_array_len" | "rho_bytes_len"; base?: Exclude<SiteBase, { kind: "exact" }> }[];
  /**
   * How many widened receivers a proven stretch guard discharged (the
   * guard's own length check proved `len(Y) >= end` at loop entry, so Y
   * takes no min-bound prelude conjunct). The remark surfaces it.
   */
  discharged: number;
  /**
   * The reduction shape (the exact-order chain): the accumulator slot, the
   * slot of the final image whose lanes chain onto it in exact scalar
   * order, and the scalar op + width the accumulation spells. Undefined on
   * the store shapes.
   */
  reduce: { acc: number; root: number; op: string; wasm: "f32" | "f64" | "i32" | "i64" } | undefined;
  /**
   * THE FIXED-ARRAY WINDOWS: the compile-time trip count B when the
   * candidate is the full-widening shape (every widened site is a
   * value-struct frame-slot dispatch). Undefined on the loop shapes. The
   * rewrite replaces the loop with straight-line windows over the frame
   * slots plus the original loop re-based as the tail.
   */
  fix: number | undefined;
  /**
   * The computed offset bases (THE COMPUTED BASE): each entry is one
   * distinct write-once binop chain the body spells on the way to an
   * access index (`i * n` under `a[i * n + t]`), hoisted into a fresh
   * prelude temp per entry. A site base whose `local` slot is negative
   * names the entry by `dst`; the build computes the chains first and
   * substitutes the temps before any base read.
   */
  baseChains: BaseChainNode[];
}

/** The loop's own source span: the first span any instruction in the loop's
 * subtree carries (the accesses' spans name the loop's source region). */
export function loopSpan(loop: Extract<IrInstr, { k: "while" }>): { start: number; end?: number } | undefined {
  const stack: IrInstr[][] = [loop.condInstrs, loop.body];
  while (stack.length > 0) {
    for (const ins of stack.pop()!) {
      if ("span" in ins && ins.span !== undefined) return ins.span;
      if (ins.k === "while") stack.push(ins.condInstrs, ins.body);
      else if (ins.k === "if") stack.push(ins.then, ins.else);
      else if (ins.k === "blockScope") stack.push(ins.body);
    }
  }
  return undefined;
}

export function rewriteFunc(fn: IrFunc, fnName: string, report: VectorizeRemark[] | undefined): void {
  // One walk collects every candidate's plan; the rewrites then apply by
  // node identity (positions re-found per rewrite), so the main/tail nodes a
  // rewrite introduces are never re-recognized.
  const plans: Plan[] = [];
  collect(fn, plans, fnName, report);
  let applied = 0;
  for (const plan of plans) {
    if (applied >= MAX_VECTORIZES_PER_FUNC) break;
    const pos = plan.list.indexOf(plan.loop);
    if (pos < 0) continue; // unreachable: loops never leave their list
    plan.list.splice(pos, 1, ...buildRewrite(fn, plan));
    applied++;
    if (report !== undefined) {
      report.push({
        fn: fnName,
        span: loopSpan(plan.loop),
        vectorized: true,
        width: plan.step,
        family: plan.ops.length > 0 ? `${plan.fam} ${plan.ops.join(",")}` : plan.fam,
        shape: plan.shape,
        ...(plan.discharged > 0 ? { guardsDischarged: plan.discharged } : {}),
      });
    }
  }
}

/**
 * One ancestor-list node in the path a scanned list sits under: the list and
 * the position the descent left through. Nodes link to the enclosing list's
 * node instead of copying the path per descent — deep match nests (one `if`
 * per arm) cost one O(1) node each instead of an O(depth) array copy per
 * nesting level (the bounds.ts Frame shape), and `gapClean` walks the parent
 * links outermost-first exactly as it read the old array from its front.
 */
interface PathNode {
  list: IrInstr[];
  index: number;
  /** The enclosing list's node; undefined at the function body's root. */
  parent: PathNode | undefined;
}

/**
 * One instruction list the collection is scanning. The walk drives a stack of
 * these instead of recursing (the rc.ts WalkFrame / inline.ts TransformFrame
 * pattern): lowered match arms nest one `if` per arm, so the tree's depth
 * grows with the arm count and one JS frame per nesting level overflows the
 * engine stack on deep matches. A child frame runs to exhaustion before the
 * parent resumes; children spawn in the recursive form's visit order (a
 * loop's condition before its body, then before else), and a loop's body
 * frame carries the `onRecognize` job its exhaustion fires, so plans land in
 * the same order the recursive form produced them.
 */
interface CollectFrame {
  /** The instruction list this frame is scanning. */
  list: IrInstr[];
  /** Index of the next instruction to process. */
  pos: number;
  /** The node describing how this list was reached; undefined at the root. */
  path: PathNode | undefined;
  /** The loop recognition this frame's exhaustion triggers; only a `while`'s
   * body frame carries one, holding the loop and its containing position. */
  onRecognize:
    | { instr: Extract<IrInstr, { k: "while" }>; list: IrInstr[]; pos: number; path: PathNode | undefined }
    | undefined;
}

function collect(fn: IrFunc, plans: Plan[], fnName: string, report: VectorizeRemark[] | undefined): void {
  const stack: CollectFrame[] = [
    { list: fn.body, pos: 0, path: undefined, onRecognize: undefined },
  ];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    if (fr.pos >= fr.list.length) {
      stack.pop();
      if (fr.onRecognize !== undefined) {
        const job = fr.onRecognize;
        if (plans.length >= MAX_VECTORIZES_PER_FUNC) {
          if (report !== undefined) {
            report.push({ fn: fnName, span: loopSpan(job.instr), vectorized: false, reason: "family budget" });
          }
          continue;
        }
        const plan = recognize(fn, job.instr, job.list, job.pos, job.path, fnName, report);
        if (plan !== undefined) plans.push(plan);
      }
      continue;
    }
    const pos = fr.pos;
    fr.pos++;
    const instr = fr.list[pos]!;
    if (instr.k === "while") {
      const node: PathNode = { list: fr.list, index: pos, parent: fr.path };
      stack.push({
        list: instr.body,
        pos: 0,
        path: node,
        onRecognize: { instr, list: fr.list, pos, path: fr.path },
      });
      stack.push({ list: instr.condInstrs, pos: 0, path: node, onRecognize: undefined });
    } else if (instr.k === "if") {
      const node: PathNode = { list: fr.list, index: pos, parent: fr.path };
      stack.push({ list: instr.else, pos: 0, path: node, onRecognize: undefined });
      stack.push({ list: instr.then, pos: 0, path: node, onRecognize: undefined });
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (LIFO pops case 0 first).
      const node: PathNode = { list: fr.list, index: pos, parent: fr.path };
      stack.push({ list: instr.fallback, pos: 0, path: node, onRecognize: undefined });
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) {
        stack.push({ list: instr.cases[ci]!.body, pos: 0, path: node, onRecognize: undefined });
      }
    } else if (instr.k === "blockScope") {
      stack.push({
        list: instr.body,
        pos: 0,
        path: { list: fr.list, index: pos, parent: fr.path },
        onRecognize: undefined,
      });
    }
  }
}

/**
 * The recognition half: counting shape, len-call (or slice-view len word)
 * bound, flat element-wise body, receiver laws. A refusal returns undefined
 * (the loop stays scalar) and — when the report asked — records the reason.
 * Pure: no local allocation happens here — the build half allocates.
 */
function recognize(
  fn: IrFunc,
  loop: Extract<IrInstr, { k: "while" }>,
  list: IrInstr[],
  pos: number,
  path: PathNode | undefined,
  fnName: string,
  report: VectorizeRemark[] | undefined,
): Plan | undefined {
  /** Record a refusal's reason (on request) and stay scalar. */
  const fail = (reason: string): undefined => {
    if (report !== undefined) {
      report.push({ fn: fnName, span: loopSpan(loop), vectorized: false, reason });
    }
    return undefined;
  };
  const counts: number[] = [];
  const producers = new Map<number, IrInstr>();
  walkInstrs(fn.body, (instr) => {
    const dst = writerOf(instr);
    if (dst === undefined) return;
    counts[dst] = (counts[dst] ?? 0) + 1;
    if (!producers.has(dst)) producers.set(dst, instr);
  });

  /** The single writer of a slot, when the slot is write-once. */
  const producerOfSlot = (slot: number): IrInstr | undefined => {
    if (counts[slot] !== 1) return undefined;
    return producers.get(slot);
  };

  /**
   * The identity root of a slot: chase write-once copies (loadLocal plumbing,
   * declareLocal/storeLocal of another slot's load) to the slot whose content
   * the value IS. A param, a multi-write local, or a slot defined from
   * computed data answers itself; a computed value answers its own temp slot
   * (the receiver law then refuses it — no identity to prove).
   */
  const resolveSlot = (slot: number): number => {
    let node = slot;
    for (let d = 0; d < 64; d++) {
      const p = producerOfSlot(node);
      if (p === undefined) return node;
      if (p.k === "loadLocal") {
        node = p.src;
        continue;
      }
      if (p.k === "declareLocal" || p.k === "storeLocal") {
        const v = p.k === "declareLocal" ? p.init : p.src;
        if (v === undefined) return node;
        const pv = producerOfSlot(v);
        if (pv !== undefined && pv.k === "loadLocal") {
          node = pv.src;
          continue;
        }
        return node;
      }
      return node;
    }
    return node;
  };

  /** The i32 constant a counter-init write spells, through every init
   * spelling the lowerer produces (const, loadLocal of a const temp,
   * declareLocal/storeLocal of one). */
  const constOfWrite = (ins: IrInstr): number | undefined => {
    if (ins.k === "const" && ins.wasm === "i32") {
      const v = Number(ins.value);
      return Number.isInteger(v) ? v : undefined;
    }
    const val =
      ins.k === "loadLocal"
        ? ins.src
        : ins.k === "declareLocal"
          ? ins.init
          : ins.k === "storeLocal"
            ? ins.src
            : undefined;
    if (val === undefined) return undefined;
    const p = producerOfSlot(val);
    if (p === undefined || p.k !== "const" || p.wasm !== "i32") return undefined;
    const v = Number(p.value);
    return Number.isInteger(v) ? v : undefined;
  };

  /** The i32 constant a bound slot's write-once definition chain spells —
   * the const temp itself (the literal-bound cond), or a local declared
   * from one (`let n = 16`). Undefined for every other origin. */
  const boundConstOf = (slot: number): number | undefined => {
    let node = slot;
    for (let d = 0; d < 8; d++) {
      const p = producerOfSlot(node);
      if (p === undefined) return undefined;
      if (p.k === "const" && p.wasm === "i32") {
        const v = Number(p.value);
        return Number.isInteger(v) ? v : undefined;
      }
      if (p.k === "loadLocal") {
        node = p.src;
        continue;
      }
      if (p.k === "declareLocal") {
        if (p.init === undefined) return undefined;
        node = p.init;
        continue;
      }
      if (p.k === "storeLocal") {
        node = p.src;
        continue;
      }
      return undefined;
    }
    return undefined;
  };

  // -- the condition: exactly `k < end` over plain loads (the two-input
  //    spelling the lowerer and the for-range lowering both produce
  //    pre-coalesce), or `k < C` with the bound spelled as the constant
  //    itself — the literal-bound counting loop, whose only admission is
  //    the fixed-array shape below (a compile-time trip count needs no
  //    length proof; a runtime length does).
  const cond = loop.condInstrs;
  if (
    cond.length !== 3 ||
    cond[0]!.k !== "loadLocal" ||
    (cond[1]!.k !== "loadLocal" && cond[1]!.k !== "const") ||
    cond[2]!.k !== "binop" ||
    cond[2]!.op !== "lt" ||
    cond[2]!.wasm !== "i32" ||
    cond[2]!.lhs !== cond[0]!.dst ||
    cond[2]!.rhs !== cond[1]!.dst
  ) {
    return fail("not a counting loop");
  }
  const k = cond[0]!.src;
  const end = cond[1]!.k === "loadLocal" ? cond[1]!.src : cond[1]!.dst;
  // A bound spelled as the const itself re-evaluates its own definition —
  // the same literal every time, so no rebind is even expressible.
  const endIsConst = cond[1]!.k === "const";
  if (k === end) return fail("not a counting loop");
  const kLocal = fn.locals[k];
  const endLocal = fn.locals[end];
  if (kLocal === undefined || endLocal === undefined) return fail("not a counting loop");
  if (kLocal.heap || kLocal.wasm !== "i32" || endLocal.heap || endLocal.wasm !== "i32") {
    return fail("not a counting loop");
  }

  // -- the bound: one `rho_array_len`/`rho_bytes_len` call — either the cond
  //    loads the call's own dst temp (the for-range lowering) or a write-once
  //    local defined from it (`let n = a.len()`). Its receiver traces to a
  //    heap local X. The slice-window bound: the view's own len word, one
  //    `groupGet` of member 2 over a write-once non-heap value local — the
  //    same hoisted-read shape (`let n = view.len()`), the view's words are
  //    the value's own.
  const endProducer = producerOfSlot(end);
  let lenCall: Extract<IrInstr, { k: "call" }> | undefined;
  let sliceView: number | undefined;
  if (endProducer !== undefined && endProducer.k === "call") {
    lenCall = endProducer;
  } else {
    const endDef = writerOfLocal(end, producerOfSlot);
    const endInit = endDef?.k === "declareLocal" ? endDef.init : endDef?.k === "storeLocal" ? endDef.src : undefined;
    const p = endInit !== undefined ? producerOfSlot(endInit) : undefined;
    if (p !== undefined && p.k === "groupGet" && p.member === 2 && p.wasm === "i32") {
      const v = p.src;
      const vLocal = fn.locals[v];
      if (vLocal === undefined || vLocal.heap || vLocal.wasm !== "i32") return fail("bound is not a length");
      if (!vLocal.isParam && producerOfSlot(v) === undefined) return fail("bound receiver is unstable");
      sliceView = v;
    } else if (p !== undefined && p.k === "call") {
      lenCall = p;
    }
  }
  let x: number | undefined;
  let overBytes = false;
  /**
   * The compile-time trip count (THE FIXED-ARRAY WINDOWS): the bound is a
   * constant, so the loop needs no length proof at all — every widened
   * receiver's length is in its type. Tentative here, confirmed after the
   * body walk: every widened site must then be a fixed-array frame-slot
   * dispatch whose case count covers the whole index range.
   */
  let fixBound: number | undefined;
  /**
   * The bound is a plain stable scalar local — a parameter, a hoisted
   * constant or product, or an enclosing loop's induction variable — rather
   * than a length read (THE PARAMETER BOUND; the induction-bound widening).
   * The trip count is a runtime value the body's accesses are not tied to:
   * every kept receiver's window range comes from its own min-bound
   * conjunct (`i + step <= len(Y)`, the offset law's widened form when the
   * sites carry a base), preluded and ANDed into the main condition. A
   * loop whose body refuses for its own reasons keeps naming that reason.
   */
  if (lenCall !== undefined) {
    if (lenCall.args.length !== 1) return fail("bound is not a length");
    const lenMatch = /^rho_(array|bytes)_len(_unchecked)?(_b)?$/.exec(lenCall.func);
    if (!lenMatch) return fail("bound is not a length");
    x = resolveSlot(lenCall.args[0]!);
    const xLocal = fn.locals[x];
    if (xLocal === undefined || !xLocal.heap || xLocal.wasm !== "i32") return fail("bound receiver is unstable");
    overBytes = lenMatch[1] === "bytes";
    // X write-once or a parameter: a re-binding between the len call and the
    // loop would invalidate `end` (the gap scan refuses the re-binding too —
    // this is the shape law that keeps the chase's producers meaningful).
    if (!xLocal.isParam && producerOfSlot(x) === undefined) return fail("bound receiver is unstable");
  } else if (sliceView !== undefined) {
    x = sliceView;
  } else {
    // A constant bound takes one of two laws by its body: the fixed-array
    // dispatch shape measures its trip against the dispatch range (the fix
    // path below), while a plain memory-backed body (array/Bytes/slice
    // loads and stores) rides the parameter-bound law with the constant as
    // its trip count — every receiver's own min-bound conjunct carries its
    // windows' range, and the tail is the original checked loop. A
    // parameter or a write-once local of any other origin rides the same
    // law. Any OTHER scalar local rides it too: the slot's value at loop
    // entry is the trip count — an enclosing loop's induction variable (the
    // reduction walks' `while t < j`, the bound a sibling counter) reads
    // the same live slot the rewrite reads, and nothing may write it in
    // the loop subtree (the subtree write scan below refuses that — a
    // multi-write bound whose writes all sit outside the subtree is stable
    // for exactly the loop's lifetime, which is all the trip count needs).
    const b = boundConstOf(end);
    if (b !== undefined && b >= 0 && b < NUM_LIMIT) {
      fixBound = b;
    }
  }

  // The loop subtree's own writes, once: the offset base law's invariance
  // checks read them, and the bound may not be one of them — a loop that
  // rebinds its own bound would make the windowed trip and the tail's
  // replay disagree.
  const loopWrites = new Set<number>();
  collectWrites([loop], loopWrites);
  if (loopWrites.has(end) && !endIsConst) return fail("body shape");

  // THE COMPUTED BASE: an offset base the body spells inline (`i * n` under
  // `a[i * n + t]` — the reduction walks' addressing) hoists into a fresh
  // prelude temp the same way a spelled-before-the-loop base local rides
  // its slot. The chain admission: a write-once pure i32 binop whose leaves
  // are all loop-stable (a parameter, an out-of-subtree local, a constant),
  // no division or remainder (trap parity: a chain's trap must stay
  // per-iteration), no overflow-stamped op (the debug check stays with the
  // loop). Exactness: every leaf reads the same value at the prelude as it
  // would inside the loop — nothing in the subtree writes it — so the
  // recomputed base is the scalar's own, bit for bit. Distinct chains dedup
  // by structure across sites; each distinct chain materializes into one
  // fresh prelude temp that every naming site's windows read.
  type TplOperand =
    | { kind: "slot"; slot: number }
    | { kind: "const"; value: number | bigint; wasm: string }
    | { kind: "node"; node: TplNode };
  type TplNode = { dst: number; op: string; lhs: TplOperand; rhs: TplOperand };
  const tplKeyOf = (o: TplOperand): string => {
    if (o.kind === "slot") return `s${o.slot}`;
    if (o.kind === "const") return `c${o.wasm}:${o.value}`;
    return `(${o.node.op} ${tplKeyOf(o.node.lhs)} ${tplKeyOf(o.node.rhs)})`;
  };
  const templates = new Map<string, TplNode>();
  let nextSynthetic = -1;
  /** The body binops a planned chain replaces — the walk skips them (the
   * prelude recomputes; the tail replays the original body verbatim). */
  const chainInstrs = new Set<IrInstr>();
  /** Every slot the instruction reads (the chain admission's order law). */
  const readsOf = (ins: IrInstr): number[] => {
    switch (ins.k) {
      case "binop":
        return [ins.lhs, ins.rhs];
      case "unop":
        return [ins.src];
      case "call":
        return ins.args ?? [];
      case "loadLocal":
      case "storeLocal":
        return [ins.src];
      case "declareLocal":
        return ins.init !== undefined ? [ins.init] : [];
      case "groupGet":
        return [ins.src];
      case "loadField":
        return [ins.local];
      default:
        return [];
    }
  };
  const chainOperandOf = (slot: number, depth: number): TplOperand | undefined => {
    if (slot === k) return undefined; // the counter changes per iteration
    const l = fn.locals[slot];
    if (l === undefined || l.heap || l.wasm !== "i32") return undefined;
    if (!loopWrites.has(slot)) return { kind: "slot", slot }; // loop-stable leaf
    if (depth >= 4) return undefined;
    if (nestedWrites.has(slot)) return undefined; // a nested construct writes it: no hoist
    const w = bodyWriter.get(slot);
    if (w === undefined || w.pos < 0) return undefined; // multi-write in the body: no hoist
    // Order law: nothing in the body reads the slot before its write (the
    // prelude recomputes the write's value; an earlier read would answer
    // the pre-loop value the main loop no longer produces).
    for (let p2 = 0; p2 < w.pos; p2++) {
      if (readsOf(body[p2]!).includes(slot)) return undefined;
    }
    const p = w.instr;
    // The lowering reads every operand through a loadLocal temp: a body
    // write that copies a stable source is itself stable — the leaf rides
    // the source (the prelude recomputes from it; the copy is skipped).
    if (p.k === "loadLocal") return chainOperandOf(p.src, depth + 1);
    if (p.k !== "binop" || p.wasm !== "i32") return undefined;
    if (p.op === "div" || p.op === "rem") return undefined; // trap parity
    if (isOverflowCheckedBinop(p)) return undefined; // the stamped check stays with the loop
    const lhs = chainOperandOf(p.lhs, depth + 1);
    if (lhs === undefined) return undefined;
    const rhs = chainOperandOf(p.rhs, depth + 1);
    if (rhs === undefined) return undefined;
    const node: TplNode = { dst: 0, op: p.op, lhs, rhs };
    const key = tplKeyOf({ kind: "node", node });
    const existing = templates.get(key);
    chainInstrs.add(p);
    if (existing !== undefined) return { kind: "node", node: existing };
    node.dst = nextSynthetic--;
    templates.set(key, node);
    return { kind: "node", node };
  };

  // -- the counter: a non-negative constant start written before the loop,
  //    nothing between that can touch it (the unroll passes' hazard law).
  let start: number | undefined;
  for (let p = pos - 1; p >= 0; p--) {
    const ins = list[p]!;
    if (ins.k === "if" || ins.k === "while" || ins.k === "switch" || ins.k === "blockScope") {
      const nested = new Set<number>();
      collectWrites([ins], nested);
      if (nested.has(k)) return fail("counter start is not a constant");
      continue;
    }
    if (writerOf(ins) !== k) continue;
    const v = constOfWrite(ins);
    if (v !== undefined && v >= 0 && Math.abs(v) < NUM_LIMIT) start = v;
    break;
  }
  if (start === undefined) return fail("counter start is not a constant");

  // -- the step: exactly +1, in the body's last flat position (the shape
  //    that makes the condition's range the body's counter range).
  const body = loop.body;
  // The body-local flat writers (THE COMPUTED BASE's producer source): the
  // global write-once map counts a temp slot's writes across the whole
  // function, and the lowerer reuses expression temps (`i * n` spelled at
  // two sites answers two slots or one recycled one), so a chain's in-body
  // producer reads HERE: exactly one flat write, never written inside a
  // nested construct of the body.
  const bodyWriter = new Map<number, { instr: IrInstr; pos: number }>();
  const nestedWrites = new Set<number>();
  {
    for (let p = 0; p < body.length; p++) {
      const ins = body[p]!;
      const w = writerOf(ins);
      if (w === undefined) continue;
      if (bodyWriter.has(w)) bodyWriter.set(w, { instr: ins, pos: -1 });
      else bodyWriter.set(w, { instr: ins, pos: p });
    }
    for (const ins of body) {
      if (ins.k === "while" || ins.k === "if" || ins.k === "switch" || ins.k === "blockScope") {
        collectWrites([ins], nestedWrites);
      }
    }
  }
  let kWrites = 0;
  let stepPos = -1;
  for (let p = 0; p < body.length; p++) {
    const ins = body[p]!;
    if (ins.k === "storeLocal" && ins.dst === k) {
      kWrites++;
      stepPos = p;
    } else if (writerOf(ins) === k) {
      return fail("step is not +1");
    }
  }
  if (kWrites !== 1 || stepPos !== body.length - 1) return fail("step is not +1");
  const stepWrite = body[stepPos] as Extract<IrInstr, { k: "storeLocal" }>;
  const stepBin = producerOfSlot(stepWrite.src);
  if (stepBin === undefined || stepBin.k !== "binop" || stepBin.op !== "add" || stepBin.wasm !== "i32") {
    return fail("step is not +1");
  }
  const stepSelf = [stepBin.lhs, stepBin.rhs].some((side) => side === k || resolveSlot(side) === k);
  const stepOne = [stepBin.lhs, stepBin.rhs].some((side) => {
    const p = producerOfSlot(side);
    return p !== undefined && p.k === "const" && p.wasm === "i32" && Number(p.value) === 1;
  });
  if (!stepSelf || !stepOne) return fail("step is not +1");

  // -- the size budget: the rewrite duplicates the whole body.
  if (body.length > MAX_BODY) return fail("size budget");

  // -- the slice-window sites: the elided slice access the bounds pass left
  //    behind — `groupGet(owner, view, 0)`, `groupGet(start, view, 1)`,
  //    `addr = start + counter`, then the `_unchecked` element call over
  //    (owner, addr). Every instruction of the pattern is marked plumbing:
  //    the body walk skips it, the rewrite re-emits the window call over the
  //    same (owner, start + counter) address the scalar site computed. The
  //    in-range proof rides the slice invariant `start + len <= owner.len`
  //    (the view construction's own check plus the checker's owner freeze —
  //    the same fact the elided scalar body bets on), so a view whose sites
  //    match never needs a build proof; a view other than the bound's own
  //    rides the min-bound law (its len word hoisted, one more conjunct).
  const plumbing = new Set<IrInstr>();
  /** Every slice view with at least one recognized site (the bound view
   * included); each rides the gap scan's stability law. */
  const sliceViews = new Set<number>();
  const viewOk = (v: number): boolean => {
    const l = fn.locals[v];
    if (l === undefined || l.heap || l.wasm !== "i32") return false;
    if (!l.isParam && producerOfSlot(v) === undefined) return false;
    sliceViews.add(v);
    return true;
  };
  const sliceSiteOf = (ins: Extract<IrInstr, { k: "call" }>, record: boolean):
    | { view: number; bytesCarrier: boolean }
    | undefined => {
    const refuse = (reason: string): undefined => {
      if (record) fail(reason);
      return undefined;
    };
    if (ins.args.length < 2) return undefined;
    const flavor = flavorOfGet(ins) ?? flavorOfSet(ins);
    if (flavor === undefined) return undefined;
    const ownerProd = producerOfSlot(ins.args[0]!);
    if (ownerProd === undefined || ownerProd.k !== "groupGet" || ownerProd.member !== 0) return undefined;
    const view = ownerProd.src;
    if (!viewOk(view)) return refuse("bound receiver is unstable");
    const addrProd = producerOfSlot(ins.args[1]!);
    if (addrProd === undefined || addrProd.k !== "binop" || addrProd.op !== "add" || addrProd.wasm !== "i32") {
      return undefined;
    }
    const isViewWord = (slot: number): boolean => {
      const p = producerOfSlot(slot);
      return p !== undefined && p.k === "groupGet" && p.src === view && p.member === 1;
    };
    const counterSide = isViewWord(addrProd.lhs) ? addrProd.rhs : isViewWord(addrProd.rhs) ? addrProd.lhs : undefined;
    if (counterSide === undefined) return undefined;
    if (resolveSlot(counterSide) !== k) return refuse("access index is not the counter");
    if (!heapElementFree(ins, producerOfSlot)) return refuse("heap element");
    plumbing.add(ownerProd);
    plumbing.add(addrProd);
    const startGet = producerOfSlot(isViewWord(addrProd.lhs) ? addrProd.lhs : addrProd.rhs);
    if (startGet !== undefined) plumbing.add(startGet);
    return { view, bytesCarrier: carrierOf(ins) === "bytes" };
  };
  // The marking pre-pass: run the pattern over the body's calls in order so
  // the plumbing instructions are known before the walk (the producers all
  // precede their calls in the flat body). No reasons recorded here — the
  // walk's own recognition names them. A plain site's index binop joins the
  // plumbing whatever its op: for an admitted offset the rewrite re-emits
  // the same add, and the walk must not read it as a lane op (its operands
  // are plain locals, and the store consumes the binop directly); for a
  // refused index shape the mark keeps the walk off the binop so the site's
  // own law names the refusal (`access index is not the counter`), the way
  // the old exact-index check did.
  for (const ins of body) {
    if (ins.k !== "call") continue;
    if (sliceSiteOf(ins, false) !== undefined) continue;
    if (flavorOfGet(ins) === undefined && flavorOfSet(ins) === undefined) continue;
    if (ins.args.length < 2) continue;
    const idxProd = producerOfSlot(resolveSlot(ins.args[1]!));
    if (idxProd !== undefined && idxProd.k === "binop") {
      plumbing.add(idxProd);
    }
  }

  /**
   * The addressing law for one plain site's index (THE OFFSET WINDOWS):
   * exactly the counter, or the counter plus ONE base — a non-negative i32
   * constant, or a non-heap i32 local the loop subtree never writes and
   * neither the counter nor the bound is. A counter multiple (`j * 2`), a
   * second induction or a subtraction is not an offset (`access index is
   * not the counter`); an add whose other side fails the invariance law
   * names it (`offset base is not invariant`).
   */
  const siteBaseOf = (slot: number): { base: SiteBase; reason?: undefined } | { base?: undefined; reason: string } => {
    const r = resolveSlot(slot);
    if (r === k) return { base: { kind: "exact" } };
    // The index add's producer: the global write-once map first, then the
    // body-local flat writer — the lowerer recycles expression temps across
    // the function, so an in-body `base + counter` spelled at two loops can
    // share a slot whose global count exceeds one. The body-local read only
    // fires when nothing in the body reads the slot before its write (the
    // hoisted addressing replays the write's value).
    let p = producerOfSlot(r);
    if (p === undefined) {
      const bw = bodyWriter.get(r);
      if (bw !== undefined && bw.pos >= 0) {
        let readBefore = false;
        for (let p2 = 0; p2 < bw.pos; p2++) {
          if (readsOf(body[p2]!).includes(r)) {
            readBefore = true;
            break;
          }
        }
        if (!readBefore) p = bw.instr;
      }
    }
    if (p === undefined || p.k !== "binop" || p.op !== "add" || p.wasm !== "i32") {
      return { reason: "access index is not the counter" };
    }
    // The index add is the site's own addressing (`base + counter`) — the
    // rewrite re-emits it over the window images (recvIdxArgs); the body
    // walk must not try to plan it as a lane op.
    chainInstrs.add(p);
    const lhs = resolveSlot(p.lhs);
    const rhs = resolveSlot(p.rhs);
    let baseSide: number;
    if (lhs === k && rhs !== k) baseSide = rhs;
    else if (rhs === k && lhs !== k) baseSide = lhs;
    else return { reason: "access index is not the counter" };
    // The base side: chase write-once copies to the value's root — a
    // constant rides the const law, anything else rides the local law on
    // the identity local the copies carry.
    let constBase: number | undefined;
    {
      let node = baseSide;
      for (let d = 0; d < 64; d++) {
        const q = producerOfSlot(node);
        if (q === undefined) break; // a param or multi-write local: the value IS the local
        if (q.k === "const" && q.wasm === "i32") {
          const v = Number(q.value);
          if (!Number.isInteger(v) || v < 0) return { reason: "negative constant offset" };
          constBase = v;
          break;
        }
        if (q.k === "loadLocal") {
          node = q.src;
          continue;
        }
        if (q.k === "declareLocal" || q.k === "storeLocal") {
          const v = q.k === "declareLocal" ? q.init : q.src;
          if (v === undefined) break;
          node = v;
          continue;
        }
        break; // a computed value (a binop, a call): the local's value at loop entry
      }
    }
    if (constBase !== undefined) return { base: { kind: "const", value: constBase } };
    const bl = fn.locals[baseSide];
    if (bl === undefined || bl.heap || bl.wasm !== "i32") return { reason: "offset base is not invariant" };
    if (baseSide === k || baseSide === end) return { reason: "offset base is not invariant" };
    if (loopWrites.has(baseSide)) {
      // THE COMPUTED BASE: the base side is a write-once binop chain over
      // loop-stable leaves — hoist it (the negative synthetic slot names the
      // template; the build materializes the chains into fresh prelude
      // temps and substitutes). Anything else written in the subtree stays
      // refused — a base that changes per iteration has no hoisted value.
      const chain = chainOperandOf(baseSide, 0);
      if (chain === undefined || chain.kind !== "node") return { reason: "offset base is not invariant" };
      return { base: { kind: "local", slot: chain.node.dst } };
    }
    return { base: { kind: "local", slot: baseSide } };
  };

  /** One base per receiver: a receiver's load and store windows are the
   * in-place read-modify-write shape — exact like the same-index law —
   * only when their phases coincide, so its sites must share one base. */
  const recvBase = new Map<number, SiteBase>();
  const noteSiteBase = (recv: number, base: SiteBase): boolean => {
    const prev = recvBase.get(recv);
    if (prev === undefined) {
      recvBase.set(recv, base);
      return true;
    }
    // A store-free body (the reduction) has no (write, read) pair to align
    // — its sites may each carry their own base (the chol walk's `a[i*n+t]`
    // and `a[j*n+t]`), every window's own conjunct carries its range.
    if (reduce !== undefined) return true;
    return sameBase(prev, base);
  };

  // -- the body: flat, gets before sets, every site's index exactly the
  //    counter, no local written but the step (or, in the reduction shape,
  //    the one accumulator), every op lane-mappable, every operand rooted in
  //    recognized dataflow. The vector plan builds here; any surprise
  //    refuses.
  //
  //    The reduction pre-detect (the exact-order chain): the body's
  //    last write before the STEP CHAIN is a storeLocal to a scalar
  //    accumulator whose source is one binop — one side chases (through
  //    write-once loads) to the accumulator itself, the other is the
  //    iteration's image root, and the op is one REDUCIBLE admits. The main
  //    loop replaces the op with lane extracts chained onto the
  //    accumulator IN THE SCALAR ORDER (four over the 4-byte slots, two
  //    over the 8-byte slots — the f64x2/i64x2 families ride the same
  //    lowering) — bit-identical to the scalar loop
  //    for any deterministic non-trapping op, because the order is the
  //    scalar's own (add/sub/mul over f32/f64/i32/i64, fmin/fmax over the
  //    floats). Byte windows refuse (the lanes are packed 4-byte groups —
  //    chaining them would reorder the elements), and the debug build's
  //    overflow-stamped ops refuse with the lane ops (trap parity).
  //    `total = total + a.get(j)` lowers with the step's own load/const/add
  //    sitting between the accumulator's store and the step's store, so the
  //    scan skips exactly the step's producer chain (the slots its binop
  //    reads) before looking for the accumulator's store; anything else in
  //    between means no reduction.
  const stepChain = new Set<number>([stepWrite.src]);
  if (stepBin.k === "binop") {
    stepChain.add(stepBin.lhs);
    stepChain.add(stepBin.rhs);
  }
  let accStore: Extract<IrInstr, { k: "storeLocal" }> | undefined;
  for (let p = stepPos - 1; p >= 0; p--) {
    const ins = body[p]!;
    const w = writerOf(ins);
    if (ins.k === "storeLocal" && ins.dst !== k) {
      accStore = ins;
      break;
    }
    if (w !== undefined && stepChain.has(w)) continue;
    break; // an instruction outside the step's chain: the shape is not a
    // pure accumulate-then-step body
  }
  let reduce: { acc: number; root: number; add: Extract<IrInstr, { k: "binop" }>; wasm: "f32" | "f64" | "i32" | "i64" } | undefined;
  if (accStore?.k === "storeLocal") {
    const src = accStore.src;
    const p = producerOfSlot(src);
    const reducible = p?.k === "binop" ? REDUCIBLE.get(p.op)?.has(p.wasm) ?? false : false;
    if (p?.k === "binop" && reducible && !isOverflowCheckedBinop(p)) {
      const acc = accStore.dst;
      const chasesToAcc = (slot: number): boolean => {
        let node = slot;
        for (let d = 0; d < 8; d++) {
          if (node === acc) return true;
          const prod = producerOfSlot(node);
          if (prod === undefined || prod.k !== "loadLocal") return false;
          node = prod.src;
        }
        return false;
      };
      const lhsIsAcc = chasesToAcc(p.lhs);
      const rhsIsAcc = chasesToAcc(p.rhs);
      if (lhsIsAcc !== rhsIsAcc) {
        const accLocal = fn.locals[acc];
        if (
          accLocal !== undefined &&
          !accLocal.heap &&
          accLocal.wasm === p.wasm &&
          (p.wasm === "f32" || p.wasm === "f64" || p.wasm === "i32" || p.wasm === "i64")
        ) {
          reduce = { acc, root: lhsIsAcc ? p.rhs : p.lhs, add: p, wasm: p.wasm };
        }
      }
    } else if (accStore !== undefined && p?.k === "binop" && !reducible) {
      // The accumulate shape with an op the chain law refuses: name the
      // law that keeps it scalar (division's per-lane trap parity, or the
      // op's missing twin).
      if (p.op === "div" || p.op === "rem") {
        if (p.wasm === "i32" || p.wasm === "i64") return fail("integer division");
        return fail("unsupported op");
      }
    }
  }
  const vectors = new Map<number, VectorPlan>();
  const stores: Plan["stores"] = [];
  /** The lane op names the body mapped onto (the remark's family). */
  const opsSeen = new Set<string>();
  let sawSet = false;
  /** The candidate's lane family, set by the first recognized op (or the
   * flavor's default at the plan build when the body has none). */
  let famSeen: LaneFam | undefined = undefined;
  /**
   * The copy chase: the planned root a slot's write-once copy chain
   * reaches (the slot itself when it is planned). The for-range loop
   * variable (`declareLocal v init=elem`) and the expression temps'
   * loadLocal plumbing sit between the dispatch sites and the body's ops;
   * operand resolution reads through them.
   */
  const chaseToPlan = (slot: number): number | undefined => {
    let node = slot;
    for (let d = 0; d < 8; d++) {
      if (vectors.has(node)) return node;
      const p = producerOfSlot(node);
      if (p === undefined) return undefined;
      if (p.k === "loadLocal") {
        node = p.src;
        continue;
      }
      if (p.k === "declareLocal") {
        if (p.init === undefined) return undefined;
        node = p.init;
        continue;
      }
      if (p.k === "storeLocal") {
        // A write-once scalar copy (an inlined leaf's result carrier, a
        // scalar temp): the plan lives under the slot's source.
        const dst = fn.locals[node];
        if (dst === undefined || dst.heap) return undefined;
        node = p.src;
        continue;
      }
      return undefined;
    }
    return undefined;
  };
  /**
   * The narrowest dispatch case count the body spelled (the fixed-array
   * range law's bound: the whole index range must sit below every
   * dispatch's case count for the scalar loop to be trap-free).
   */
  let fixCaseCount = Number.MAX_SAFE_INTEGER;
  /** Whether the body spelled any fixed-array dispatch site at all. */
  let sawFixSite = false;
  /**
   * The fixed-array dispatch shapes (THE FIXED-ARRAY WINDOWS): the
   * runtime-indexed element access over a value-struct frame-slot receiver
   * is one index `switch` — case k reads (or writes) member
   * `memberBase + k` member-wise, the out-of-range index taking the
   * `__rho_trap` fallback. Classified while the candidate carries the
   * compile-time bound (the only admission that can pay for them); the
   * dispatch's own shape carries the length law (an index below the case
   * count never reaches the fallback), and the scalar element flavors ride
   * the same lane-op map as the array windows. Answers "handled" when the
   * switch planned (or dropped, for a discarded read), "notfix" when it is
   * not a fix dispatch at all (the caller refuses the loop as `body
   * shape`, exactly as before), or the refusal reason that keeps it
   * scalar.
   */
  const classifyFixSwitch = (ins: Extract<IrInstr, { k: "switch" }>): "handled" | "notfix" | string => {
    if (ins.base !== 0) return "notfix";
    if (resolveSlot(ins.cond) !== k) return "notfix";
    if (ins.cases.length === 0) return "notfix";
    let kind: "load" | "store" | "discard" | undefined;
    let elem = -1;
    let group = -1;
    let memberBase = -1;
    let value = -1;
    let wasm: string | undefined;
    for (let ci = 0; ci < ins.cases.length; ci++) {
      const caseBody = ins.cases[ci]!.body;
      if (caseBody.length === 0) {
        // A discarded read: the dispatch's cases spell nothing (the value
        // goes nowhere); the widening drops the whole dispatch — the range
        // law below keeps the fallback unreachable.
        if (kind === undefined) kind = "discard";
        else if (kind !== "discard") return "body shape";
        continue;
      }
      if (caseBody.length !== 1) return "body shape"; // a compound or multi-member element: stays scalar
      const one = caseBody[0]!;
      if (one.k === "groupGet") {
        if (kind === undefined) kind = "load";
        else if (kind !== "load") return "body shape";
        if (one.dstMember !== undefined) return "body shape";
        if (elem < 0) {
          elem = one.dst;
          group = one.src;
          memberBase = one.member - ci;
          wasm = one.wasm;
        } else if (one.dst !== elem || one.src !== group || one.member !== memberBase + ci) {
          return "body shape";
        }
        continue;
      }
      if (one.k === "groupSet") {
        if (kind === undefined) kind = "store";
        else if (kind !== "store") return "body shape";
        if (group < 0) {
          group = one.dst;
          memberBase = one.member - ci;
          value = one.src;
          wasm = one.wasm;
        } else if (one.dst !== group || one.member !== memberBase + ci || one.src !== value) {
          return "body shape";
        }
        continue;
      }
      return "body shape";
    }
    if (kind === undefined) return "notfix";
    // The receiver: a non-heap group local (the frame slots a widening can
    // address member-wise; a heap local is a pointer, never this shape).
    const rl = fn.locals[group];
    if (rl === undefined || rl.heap || rl.type.kind !== "struct") return "body shape";
    const siteFlavor: Flavor | undefined =
      wasm === "f32" ? "f32" : wasm === "f64" ? "f64" : wasm === "i64" ? "i64" : wasm === "i32" ? "i32" : undefined;
    if (kind === "load") {
      if (sawSet) return "alias"; // a read after a write: the same law the plain sites keep
      if (siteFlavor === undefined) return "fix element";
      vectors.set(elem, { kind: "fixLoad", local: group, memberBase, flavor: siteFlavor });
    } else if (kind === "store") {
      sawSet = true;
      if (siteFlavor === undefined) return "fix element";
      const planned = vectorOperandOf(value, fn, vectors, siteFlavor, famSeen ?? defaultFamOf(siteFlavor), loop, producerOfSlot, chaseToPlan);
      if (planned === undefined) return "operand shape";
      stores.push({ recv: group, view: undefined, value, span: undefined, carrier: "array", flavor: siteFlavor, fix: { local: group, memberBase } });
    }
    fixCaseCount = Math.min(fixCaseCount, ins.cases.length);
    sawFixSite = true;
    return "handled";
  };
  // The chain pre-scan: every plain access site's index resolved before the
  // walk, so the computed-base chains' binops (which the walk would
  // otherwise meet before their site does) are already recorded and the
  // walk skips them. Pure: the planning itself runs again at each site.
  for (const ins of body) {
    if (ins.k !== "call") continue;
    if (flavorOfGet(ins) === undefined && flavorOfSet(ins) === undefined) continue;
    if (sliceSiteOf(ins, false) !== undefined) continue; // slice sites ride their view words
    siteBaseOf(ins.args[1]!);
  }
  for (let p = 0; p < body.length; p++) {
    const ins = body[p]!;
    if (p === stepPos) continue;
    if (reduce !== undefined && ins === reduce.add) continue; // the horizontal add: rewritten, not planned
    if (reduce !== undefined && ins === accStore) continue; // the accumulator store: rewritten
    if (plumbing.has(ins)) continue; // a slice site's owner/start/addr words: re-emitted by the rewrite
    switch (ins.k) {
      case "call": {
        const getFlavor = flavorOfGet(ins);
        const setFlavor = flavorOfSet(ins);
        if (getFlavor !== undefined || setFlavor !== undefined) {
          // The slice-window pattern first: (owner, start + counter) through
          // the view's own words.
          const sliceSite = sliceSiteOf(ins, true);
          if (sliceSite !== undefined) {
            if (getFlavor !== undefined) {
              if (sawSet) return fail("alias"); // a get after a set refuses
              if (ins.dst === undefined) return fail("body shape");
              vectors.set(ins.dst, { kind: "load", call: ins, recv: -1, view: sliceSite.view });
              continue;
            }
            sawSet = true;
            const value = vectorOperandOf(ins.args[2]!, fn, vectors, setFlavor!, famSeen ?? defaultFamOf(setFlavor!), loop, producerOfSlot, chaseToPlan);
            if (value === undefined) return fail("operand shape");
            stores.push({ recv: -1, view: sliceSite.view, value, span: ins.span, carrier: sliceSite.bytesCarrier ? "bytes" : "array", flavor: setFlavor! });
            continue;
          }
        }
        if (getFlavor !== undefined) {
          if (sawSet) return fail("alias"); // a get after a set refuses
          if (ins.dst === undefined) return fail("body shape");
          if (!heapElementFree(ins, producerOfSlot)) return fail("heap element");
          const recv = resolveSlot(ins.args[0]!);
          if (!isHeapRecv(fn, recv)) return fail("body shape");
          const site = siteBaseOf(ins.args[1]!);
          if (site.reason !== undefined) return fail(site.reason);
          if (!noteSiteBase(recv, site.base)) return fail("offset mismatch");
          vectors.set(ins.dst, {
            kind: "load",
            call: ins,
            recv,
            ...(site.base.kind === "exact" ? {} : { base: site.base }),
          });
          continue;
        }
        if (setFlavor !== undefined) {
          sawSet = true;
          if (!heapElementFree(ins, producerOfSlot)) return fail("heap element");
          const recv = resolveSlot(ins.args[0]!);
          if (!isHeapRecv(fn, recv)) return fail("body shape");
          const site = siteBaseOf(ins.args[1]!);
          if (site.reason !== undefined) return fail(site.reason);
          if (!noteSiteBase(recv, site.base)) return fail("offset mismatch");
          const value = vectorOperandOf(ins.args[2]!, fn, vectors, setFlavor, famSeen ?? defaultFamOf(setFlavor), loop, producerOfSlot, chaseToPlan);
          if (value === undefined) return fail("operand shape");
          stores.push({
            recv,
            view: undefined,
            value,
            span: ins.span,
            carrier: carrierOf(ins),
            flavor: setFlavor,
            ...(site.base.kind === "exact" ? {} : { base: site.base }),
          });
          continue;
        }
        return fail("unsupported call"); // any other call refuses (debug step calls included)
      }
      case "switch": {
        // The fixed-array dispatch shapes (THE FIXED-ARRAY WINDOWS) — or a
        // match-lowered dispatch, which refuses exactly as before.
        const res = classifyFixSwitch(ins);
        if (res === "notfix") return fail("body shape");
        if (res !== "handled") return fail(res);
        continue;
      }
      case "binop":
      case "unop": {
        // A computed-base chain node: the prelude recomputes it (THE
        // COMPUTED BASE); the walk skips it like the slice plumbing.
        if (ins.k === "binop" && chainInstrs.has(ins)) continue;
        // An op nobody consumes is dead pure computation — it stays scalar
        // in the tail; the main loop's dataflow carries only consumed values.
        // (The horizontal add itself is skipped above; every op it transitively
        // reads is consumed by it right here.)
        if (!consumedInBody(ins.dst, body, stepPos)) {
          // The accumulate shape whose op the pre-detect refused (the debug
          // build's overflow-stamped add, an integer division): the op feeds
          // the accumulator's store — name the law that kept it scalar.
          if (reduce === undefined && accStore !== undefined && producerOfSlot(accStore.src) === ins) {
            if (isOverflowCheckedBinop(ins)) return fail("trap parity");
            if (ins.op === "div" || ins.op === "rem") {
              return fail(ins.wasm === "i32" || ins.wasm === "i64" ? "integer division" : "unsupported op");
            }
          }
          continue;
        }
        const flavor = flavorFromOperands(ins, vectors, chaseToPlan);
        if (flavor === undefined) return fail("operand shape"); // no load
        // underneath: an invariant scalar computation — the source hoists
        // it, this pass refuses (v1 ceiling, pinned).
        if (ins.k === "binop") {
          // The debug build stamps source-level + - * with an overflow-check
          // site; the stamped op must keep its per-iteration check.
          if (isOverflowCheckedBinop(ins)) return fail("trap parity");
          // The narrow law: a masked op's per-element mask must be the lane
          // op's own law. The Bytes windows' i8x16 wrap ops mask at 8 bits
          // by construction (the scalar byte op's own law), so a byte mask
          // is the admitted shape there; every other mask refuses — the
          // word-slot narrow arrays (u16/i16/i8) mask each op at production
          // (`x + y` on Array[u16] wraps at 16 before the store), the lane
          // vocabulary has no 16-bit mask to apply, and a rewrite that
          // stored the unmasked 32-bit words would read back values the
          // scalar twin never produced.
          if (ins.mask !== undefined && !(flavor === "bytes" && ins.mask.bits === 8)) return fail("narrow mask");
          // Division and remainder have no per-lane twin that traps in
          // parity: the scalar op traps (or answers) per element with the
          // divisor's own law, the lane vocabulary has none.
          if (ins.op === "div" || ins.op === "rem") {
            if (ins.wasm === "i32" || ins.wasm === "i64") return fail("integer division");
          }
          const mapped = laneOpOf(ins.op, ins.wasm, flavor);
          if (mapped === undefined) return fail("unsupported op");
          // One lane family per candidate: the Bytes flavor's wrap ops ride
          // i8x16 and its bitwise ops i32x4, and a candidate mixing the two
          // would need one constant splatted two ways — it refuses.
          if (famSeen === undefined) famSeen = mapped.fam;
          else if (famSeen !== mapped.fam) return fail("mixed families");
          opsSeen.add(mapped.lane);
          if (isLaneShift(mapped.lane)) {
            // The shifts: lhs plans to the window image, rhs is the scalar
            // i32 count. Over Bytes the count must be a constant with
            // `count & 31 < 8` — the scalar shifts by count mod 32 before
            // the byte mask, the lane by count mod 8; the two agree for
            // every byte exactly when the mod-32 count is below the lane
            // width. The array flavors take any invariant count (mod-32 /
            // mod-64 law identical both sides).
            const lhs = vectorOperandOf(ins.lhs, fn, vectors, flavor, famSeen!, loop, producerOfSlot, chaseToPlan);
            if (lhs === undefined) return fail("operand shape");
            const count = countOperandOf(ins.rhs, fn, flavor, loop, producerOfSlot);
            if (count === undefined) return fail("shift count");
            vectors.set(ins.dst, { kind: "op", instr: ins, count, operands: [lhs] });
            continue;
          }
          const lhs = vectorOperandOf(ins.lhs, fn, vectors, flavor, famSeen!, loop, producerOfSlot, chaseToPlan);
          const rhs = vectorOperandOf(ins.rhs, fn, vectors, flavor, famSeen!, loop, producerOfSlot, chaseToPlan);
          if (lhs === undefined || rhs === undefined) return fail("operand shape");
          vectors.set(ins.dst, { kind: "op", instr: ins, operands: [lhs, rhs] });
        } else {
          const mapped = laneUnopOf(ins.op, ins.wasm, flavor);
          if (mapped === undefined) return fail("unsupported op");
          if (famSeen === undefined) famSeen = mapped.fam;
          else if (famSeen !== mapped.fam) return fail("mixed families");
          opsSeen.add(mapped.lane);
          const src = vectorOperandOf(ins.src, fn, vectors, flavor, famSeen!, loop, producerOfSlot, chaseToPlan);
          if (src === undefined) return fail("operand shape");
          vectors.set(ins.dst, { kind: "op", instr: ins, operands: [src] });
        }
        continue;
      }
      case "const":
      case "loadLocal":
      case "declareLocal":
        break; // plumbing (the for-range lowering declares the loop variable
        // per iteration — a fresh copy of the counter, no cross-iteration
        // state); each reader's operand walk validates its own chain
      case "storeLocal": {
        // A write-once copy into a scalar temp (an inlined leaf's result
        // carrier): its only producer is this store and every reader chases
        // it; the windowed main loop re-emits the value directly. A scalar
        // local declared before the loop is multi-write (its declaration is
        // a writer) and a parameter's assignment has no declaration, so both
        // refuse — loop-carried state keeps its check.
        const dl = fn.locals[ins.dst];
        if (dl === undefined || dl.heap || dl.isParam) return fail("body shape");
        if (ins.dst === k || ins.dst === end) return fail("body shape");
        if (producerOfSlot(ins.dst) !== ins) return fail("body shape");
        break;
      }
      case "convert":
      case "convertInt":
      case "reinterpret":
        // A widening or reinterpretation between the window and the op: no
        // lane twin exists in the vocabulary.
        return fail("unsupported op");
      default:
        // storeLocal (an accumulator or any other cross-iteration state),
        // nested control, allocs — everything else refuses.
        return fail("body shape");
    }
  }
  if (reduce !== undefined) {
    // The reduction carries no stores; its root must plan to a window. The
    // root normalizes through its copy chain first (the for-range loop
    // variable sits between the dispatch site and the accumulation).
    const root = chaseToPlan(reduce.root);
    if (root === undefined) return fail("operand shape");
    reduce.root = root;
    // The reduction carries no stores; its root must plan to a window.
    if (stores.length > 0) return fail("body shape");
    if (vectors.get(reduce.root) === undefined) return fail("operand shape");
  } else {
    if (stores.length === 0) return fail("body shape");
  }
  if (
    ![...vectors.values()].some((v) => v.kind === "load" || v.kind === "fixLoad") &&
    ![...vectors.values()].some((v) => v.kind === "op")
  ) {
    return fail("body shape"); // pure per-iteration stores carry no computation to widen
  }

  // -- one window family per candidate: EVERY load's flavor must agree (the
  //    flavor rides the loads; a pure-constant candidate takes the sets').
  //    The agreement is per element width, not per carrier: a Bytes load and
  //    an Array[byte] load are one bytes family over two carriers, and the
  //    window helpers index bytes over both. The fixed-array dispatch reads
  //    carry their flavor from the member's own wasm word.
  let flavor: Flavor | undefined;
  for (const plan of vectors.values()) {
    if (plan.kind !== "load" && plan.kind !== "fixLoad") continue;
    const f = plan.kind === "load" ? flavorOfGet(plan.call) : plan.flavor;
    if (f === undefined) return fail("unsupported call");
    if (flavor === undefined) flavor = f;
    else if (flavor !== f) return fail("mixed families");
  }
  if (flavor === undefined) {
    for (const store of stores) {
      const p = producerOfSlot(store.value);
      if (p !== undefined && p.k === "call") {
        flavor = flavorOfGet(p);
        if (flavor !== undefined) break;
      }
    }
  }
  if (flavor === undefined) {
    for (const ins of body) {
      if (ins.k !== "call") continue;
      const f = flavorOfSet(ins);
      if (f !== undefined) {
        flavor = f;
        break;
      }
    }
  }
  if (flavor === undefined) return fail("unsupported call");
  // The stores ride the same family as the loads: a store site's own
  // flavor is the per-element narrowing the scalar spelling applies, and
  // only its own family's window widens it. An i32 load feeding a Bytes
  // store (the i32-to-byte store coercion at `pixels[k] = words[k]`) has
  // no lane twin — a window over the load's family at the store's
  // receiver writes wide words at the wrong stride and runs past the
  // byte buffer (the resample driver's corrupted Image header). Every
  // carrier mix stays legal WITHIN a flavor — Bytes load into an
  // Array[byte] store widens under i8x16 over both carriers — a
  // cross-flavor mix refuses here and the scalar tail keeps the loop.
  for (const s of stores) {
    if (s.flavor !== flavor) return fail("mixed families");
  }
  // A Bytes-bound candidate's sites are byte sites by construction (the
  // flavors ride the calls); the belt keeps the direction named.
  if (overBytes && flavor !== "bytes") return fail("mixed families");
  // The byte reduction: the byte window's lanes are packed 4-byte groups —
  // chaining them onto the accumulator would reorder the elements.
  if (reduce !== undefined && flavor === "bytes") return fail("reassociation");
  // The slice-view alias law: two DISTINCT views in one body can overlap
  // with different starts (two live views of one owner — the checker's
  // freeze allows both), and same-index windows over different starts hit
  // different absolute slots: the windowed main loop's loads-then-stores
  // would answer values the scalar loop's interleaved order never produced.
  // One view base (the bound view's own sites included) keeps the
  // same-index law: every load and store window hits the same absolute
  // slots, the load reading each before the store writes it. A view and a
  // plain receiver cannot alias — while a view lives the checker freezes
  // its owner, so no other spelling of the body can reach the owner.
  if (sliceViews.size > 1) return fail("alias");
  // The parameter bound is only a trip count: no window can lean on
  // `end == len(X)`, so EVERY receiver — whatever index form its sites
  // spell (the exact counter, an offset base, a slice view) — takes the
  // min-bound law's own widened conjunct `i + step <= len(Y)`, read once
  // into the prelude and ANDed into the main condition. The tail is the
  // original loop with its own checks, so a trip the conjuncts cut short
  // traps exactly where the scalar loop would have trapped.

  // -- THE FIXED-ARRAY WINDOWS, confirmed: the compile-time bound plus a
  //    body of frame-slot dispatch sites is the full-widening candidate.
  //    Every widened site must be a dispatch (the plain array/Bytes sites
  //    lean on runtime lengths this shape does not prove); every planned
  //    dispatch read must be consumed (an op image, a store's value, or the
  //    reduction's root — a dead read has no image to contribute); and the
  //    dispatch range law: the scalar loop traps iff some dispatch index
  //    reaches a case count, so `start + bound` below every case count is
  //    the no-trap proof the widening bets on. A bound that reaches a
  //    fallback refuses (`trap parity` — the widened code has no trap to
  //    keep parity with), and a trip shorter than one window has nothing to
  //    widen (`size budget`).
  if (fixBound !== undefined && sawFixSite) {
    for (const v of vectors.values()) {
      if (v.kind === "load") return fail("body shape");
    }
    for (const s of stores) {
      if (s.fix === undefined) return fail("body shape");
    }
    const consumed = new Set<number>();
    if (reduce !== undefined) consumed.add(reduce.root);
    for (const [slot, v] of vectors) {
      if (v.kind !== "op") continue;
      const ins = v.instr;
      const imgOperands =
        v.count !== undefined ? (ins.k === "binop" ? [ins.lhs] : [ins.src]) : ins.k === "binop" ? [ins.lhs, ins.rhs] : [ins.src];
      for (const operand of imgOperands) {
        const c = chaseToPlan(operand);
        if (c !== undefined) consumed.add(c);
      }
    }
    for (const s of stores) {
      const c = chaseToPlan(s.value);
      if (c !== undefined) consumed.add(c);
    }
    for (const [slot, v] of vectors) {
      if (v.kind === "fixLoad" && !consumed.has(slot)) return fail("body shape");
    }
    if (start + fixBound > fixCaseCount) return fail("trap parity");
    const fixStep = flavor === "f64" || flavor === "i64" ? 2 : 4;
    if (fixBound - start < fixStep) return fail("size budget");
    const fixFam: LaneFam = famSeen ?? defaultFamOf(flavor);
    const fixShape: Plan["shape"] = reduce !== undefined ? "reduce" : opsSeen.size > 0 ? "map" : "copy";
    return {
      loop,
      list,
      k,
      end,
      start,
      step: fixStep,
      flavor,
      fam: fixFam,
      ops: [...opsSeen],
      shape: fixShape,
      sliceView: undefined,
      vectors,
      stores,
      align: [],
      minBound: [],
      discharged: 0,
      fix: fixBound,
      baseChains: [],
      reduce:
        reduce === undefined
          ? undefined
          : { acc: reduce.acc, root: reduce.root, op: reduce.add.op, wasm: reduce.wasm },
    };
  }
  // A length-bound loop cannot carry dispatch sites: the member-wise reads
  // need the compile-time trip count, and one rewrite cannot carry both
  // shapes (`body shape`, exactly the refusal the switch spelled before).
  if (sawFixSite) return fail("body shape");

  // -- the window-alignment pairs (THE ALIGNMENT LAW): every (write, read)
  //    site pair whose bases are not provably the same value. Constant
  //    pairs fold: a provably misaligned pair refuses, a provably aligned
  //    pair needs no guard. Runtime pairs take one conjunct
  //    `(w - r) mod step == 0` in the main condition.
  const stepNow = flavor === "bytes" ? 16 : flavor === "f64" || flavor === "i64" ? 2 : 4;
  const align: { w: SiteBase; r: SiteBase }[] = [];
  {
    const writeBases: SiteBase[] = [];
    for (const store of stores) {
      if (store.view === undefined) writeBases.push(recvBase.get(store.recv)!);
    }
    const readBases: SiteBase[] = [];
    for (const load of vectors.values()) {
      if (load.kind === "load" && load.view === undefined) readBases.push(recvBase.get(load.recv)!);
    }
    const seen = new Set<string>();
    // The numeric value of a non-runtime base: an exact site rides 0, a
    // constant rides itself; a local base has none.
    const constValueOf = (b: SiteBase): number | undefined =>
      b.kind === "const" ? b.value : b.kind === "exact" ? 0 : undefined;
    for (const wb of writeBases) {
      for (const rb of readBases) {
        if (sameBase(wb, rb)) continue;
        const wv = constValueOf(wb);
        const rv = constValueOf(rb);
        if (wv !== undefined && rv !== undefined) {
          const d = (((wv - rv) % stepNow) + stepNow) % stepNow;
          if (d !== 0) return fail("offset alignment");
          continue;
        }
        const key = `${JSON.stringify(wb)}>${JSON.stringify(rb)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        align.push({ w: wb, r: rb });
      }
    }
  }

  // -- the plan's lane family: the ops' own family, or the flavor's default
  //    for an op-less (pure window copy) candidate.
  const fam: LaneFam = famSeen ?? defaultFamOf(flavor);
  const shape: Plan["shape"] = reduce !== undefined ? "reduce" : opsSeen.size > 0 ? "map" : "copy";

  // -- the receivers: X plus the build-chase-proven others. The strict scan
  //    runs for EVERY candidate: the counting law needs len(X) stable from
  //    the len call to the loop (else `end` over-shoots and an unchecked
  //    window traps), and the chase needs every other length stable too.
  //    Every recognized slice view joins the stability set as well (its
  //    words are the loop's addressing). The min-bound widening: a receiver
  //    the build law cannot prove rides the min-bound law, hoisting its own
  //    length read and conjuncting the main condition with `i + step <= ny`
  //    so every window it executes is in range by the same argument X's
  //    own bound gives (aliased or not: same-index windows with loads
  //    before stores keep the values equal even when the receivers are one
  //    object; the conjunct is what carries the bounds). A build-proven
  //    receiver keeps the exact pre-widening shape. An offset receiver
  //    always takes the widened conjunct — no build proof or guard
  //    discharge covers `base + i + step`.
  const receivers = new Set<number>();
  if (x !== undefined) receivers.add(x);
  /** The facts proven guards established during the stretch scan below:
   * `recv -> true` names `len(recv) >= end` at loop entry (the guard's
   * fall-through path is the only one the loop executes on). */
  const guardFacts = new Map<number, boolean>();
  for (const v of sliceViews) receivers.add(v);
  /** Each plain receiver's window carrier (for the min-bound len helper's
   * name) — a receiver's sites all carry one carrier. */
  const recvCarrier = new Map<number, "array" | "bytes">();
  for (const plan of vectors.values()) {
    if (plan.kind === "load" && plan.view === undefined) {
      receivers.add(plan.recv);
      if (!recvCarrier.has(plan.recv)) recvCarrier.set(plan.recv, carrierOf(plan.call));
    }
  }
  for (const store of stores) {
    if (store.view === undefined) {
      receivers.add(store.recv);
      if (!recvCarrier.has(store.recv)) recvCarrier.set(store.recv, store.carrier);
    }
  }
  const gapReason = gapClean(list, pos, path, receivers, {
    end,
    x,
    fn,
    producerOfSlot,
    resolveSlot,
    candidates: receivers,
    facts: guardFacts,
  });
  if (gapReason !== undefined) return fail(gapReason);
  const minBound: Plan["minBound"] = [];
  let discharged = 0;
  // The slice views ride the bound (no prelude of their own); the plain
  // receivers take the min-bound entries per (receiver, base) pair — one
  // base per receiver on the store shapes (noteSiteBase enforced it), and
  // per distinct base on the store-free reductions (`a[i*n+t]` beside
  // `a[j*n+t]`: two conjuncts on one receiver, each carrying its window's
  // range).
  for (const recv of sliceViews) {
    if (recv === x) continue; // the bound view rides the loop's own end
    minBound.push({ local: recv, view: true, lenFunc: "rho_array_len" });
  }
  {
    const seenPair = new Set<string>();
    const pairs: { recv: number; base: SiteBase | undefined }[] = [];
    for (const load of vectors.values()) {
      if (load.kind !== "load" || load.view !== undefined) continue;
      const key = `${load.recv}:${JSON.stringify(load.base ?? null)}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      pairs.push({ recv: load.recv, base: load.base });
    }
    for (const store of stores) {
      if (store.view !== undefined) continue;
      const key = `${store.recv}:${JSON.stringify(store.base ?? null)}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      pairs.push({ recv: store.recv, base: store.base });
    }
    for (const pair of pairs) {
      const recv = pair.recv;
      const base = pair.base;
      // X's own proof — `end == len(X)` at loop entry — covers only its
      // exact-index windows; an offset site on the bound's own receiver takes
      // the widened conjunct like any other offset receiver.
      if (recv === x && base === undefined) continue;
      if (base !== undefined && base.kind !== "exact") {
        // The offset windows' range law: `i + step <= len(Y) - base`, gated
        // by `base >= 0` for a runtime base — no build proof or guard
        // discharge covers `base + i + step`.
        minBound.push({
          local: recv,
          view: false,
          lenFunc: recvCarrier.get(recv) === "bytes" ? "rho_bytes_len" : "rho_array_len",
          base,
        });
        continue;
      }
      // The guard discharge: a scanned-stretch guard proved `len(recv) >= end`
      // at loop entry (the checked wrapper's own BufferTooSmall /
      // LengthMismatch check), so the main condition's `i + step <= end`
      // bounds this receiver's windows through the proven fact and the
      // stretch's length stability — no prelude conjunct of its own.
      if (guardFacts.get(recv) === true) {
        discharged++;
        continue;
      }
      if (x !== undefined && proveReceiver(fn, recv, x, producerOfSlot)) continue;
      minBound.push({ local: recv, view: false, lenFunc: recvCarrier.get(recv) === "bytes" ? "rho_bytes_len" : "rho_array_len" });
    }
  }

  // The computed bases, materialized for the build: every distinct template
  // (its `dst` is the synthetic slot the site bases carry) becomes one
  // chain; children first, so the build can emit in list order.
  const baseChains: BaseChainNode[] = [];
  {
    const emitted = new Set<number>();
    const pending = [...templates.values()];
    let progress = true;
    while (pending.length > 0 && progress) {
      progress = false;
      for (let i = pending.length - 1; i >= 0; i--) {
        const node = pending[i]!;
        const ready = (o: TplOperand): boolean =>
          o.kind !== "node" || emitted.has(o.node.dst);
        if (!ready(node.lhs) || !ready(node.rhs)) continue;
        pending.splice(i, 1);
        progress = true;
        const toOperand = (o: TplOperand): ChainOperand =>
          o.kind === "slot"
            ? { kind: "slot", slot: o.slot }
            : o.kind === "const"
              ? { kind: "const", value: o.value, wasm: o.wasm }
              : { kind: "node", dst: o.node.dst };
        emitted.add(node.dst);
        baseChains.push({ dst: node.dst, op: node.op, wasm: "i32", lhs: toOperand(node.lhs), rhs: toOperand(node.rhs) });
      }
    }
    if (pending.length > 0) return fail("offset base is not invariant"); // unreachable: chains are finite trees
  }

  return {
    loop,
    list,
    k,
    end,
    start,
    step: stepNow,
    flavor,
    fam,
    ops: [...opsSeen],
    shape,
    sliceView,
    vectors,
    stores,
    align,
    minBound,
    discharged,
    fix: undefined,
    baseChains,
    reduce:
      reduce === undefined
        ? undefined
        : { acc: reduce.acc, root: reduce.root, op: reduce.add.op, wasm: reduce.wasm },
  };
}

function isHeapRecv(fn: IrFunc, local: number): boolean {
  const l = fn.locals[local];
  return l !== undefined && l.heap && l.wasm === "i32";
}

/** The scalar slots a switch's nested bodies read — the fixed-array write
 * dispatch's value temp and its case plumbing among them. */
function switchNestedReads(ins: Extract<IrInstr, { k: "switch" }>): number[] {
  const reads: number[] = [ins.cond];
  const stack: IrInstr[][] = [];
  for (const c of ins.cases) stack.push(c.body);
  stack.push(ins.fallback);
  while (stack.length > 0) {
    for (const ins2 of stack.pop()!) {
      switch (ins2.k) {
        case "binop":
          reads.push(ins2.lhs, ins2.rhs);
          break;
        case "unop":
          reads.push(ins2.src);
          break;
        case "call":
          if (ins2.args !== undefined) reads.push(...ins2.args);
          break;
        case "groupGet":
          reads.push(ins2.src);
          break;
        case "groupSet":
          reads.push(ins2.src);
          break;
        case "loadLocal":
        case "storeLocal":
          reads.push(ins2.src);
          break;
        case "declareLocal":
          if (ins2.init !== undefined) reads.push(ins2.init);
          break;
        case "if":
          stack.push(ins2.then, ins2.else);
          break;
        case "while":
          stack.push(ins2.condInstrs, ins2.body);
          break;
        case "switch":
          for (const c2 of ins2.cases) stack.push(c2.body);
          stack.push(ins2.fallback);
          break;
        case "blockScope":
          stack.push(ins2.body);
          break;
        default:
          break;
      }
    }
  }
  return reads;
}

/** Whether anything in the body (outside the step) reads the slot this op
 * wrote — the main loop's dataflow only carries consumed values. The copy
 * chains (a declareLocal's init) and the fixed-array dispatch cases read
 * nested, so the same law reads them. */
function consumedInBody(dst: number, body: IrInstr[], stepPos: number): boolean {
  for (let p = 0; p < body.length; p++) {
    if (p === stepPos) continue;
    const ins = body[p]!;
    const reads: number[] =
      ins.k === "binop"
        ? [ins.lhs, ins.rhs]
        : ins.k === "unop"
          ? [ins.src]
          : ins.k === "call"
            ? ins.args
            : ins.k === "declareLocal"
              ? ins.init !== undefined
                ? [ins.init]
                : []
              : ins.k === "storeLocal" || ins.k === "loadLocal"
                ? [ins.src]
                : ins.k === "switch"
                  ? switchNestedReads(ins)
                  : [];
    if (reads.includes(dst)) return true;
  }
  return false;
}

/** The flavor an op's window must carry, from the loads it (transitively)
 * reads — chase-resolving each operand through its write-once copies to the
 * planned root. Undefined = no load underneath. */
function flavorFromOperands(
  op: Extract<IrInstr, { k: "binop" | "unop" }>,
  vectors: Map<number, VectorPlan>,
  chase: (slot: number) => number | undefined,
): Flavor | undefined {
  const stack = op.k === "binop" ? [op.lhs, op.rhs] : [op.src];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const slot = stack.pop()!;
    if (seen.has(slot)) continue;
    seen.add(slot);
    const plan = vectors.get(chase(slot) ?? slot);
    if (plan === undefined) continue;
    if (plan.kind === "load") return flavorOfGet(plan.call);
    if (plan.kind === "fixLoad") return plan.flavor;
    if (plan.kind === "op") {
      const inner = plan.instr;
      if (inner.k === "binop") stack.push(inner.lhs, inner.rhs);
      else stack.push(inner.src);
    }
  }
  return undefined;
}

/** Build (or find) the vector plan of one scalar operand slot. The copy
 * chase resolves the slot through its write-once copies (the for-range loop
 * variable's declareLocal, the expression temps' loadLocal plumbing) to a
 * planned root and answers that root; otherwise constants and invariant
 * locals gain splat plans on demand, and computed slots must already carry
 * one (body order guarantees their producers were walked first). */
function vectorOperandOf(
  slot: number,
  fn: IrFunc,
  vectors: Map<number, VectorPlan>,
  flavor: Flavor,
  fam: LaneFam,
  loop: Extract<IrInstr, { k: "while" }>,
  producerOfSlot: (slot: number) => IrInstr | undefined,
  chase: (slot: number) => number | undefined,
): number | undefined {
  // Unwrap single-write scalar copies (an inlined leaf's parameter binding,
  // a lowered temp) to the effective producer; the plan still lands under
  // the requested slot.
  let node = slot;
  let p: IrInstr | undefined;
  for (let d = 0; d < 8; d++) {
    const chased = chase(node);
    if (chased !== undefined) return chased;
    p = producerOfSlot(node);
    if (p === undefined) return undefined;
    if (p.k === "storeLocal") {
      const dl = fn.locals[p.dst];
      if (dl === undefined || dl.heap) return undefined;
      node = p.src;
      continue;
    }
    if (p.k === "declareLocal" && p.init !== undefined) {
      node = p.init;
      continue;
    }
    break;
  }
  if (p === undefined) return undefined;
  if (p.k === "const") {
    if (flavor === "bytes") {
      if (p.wasm !== "i32") return undefined;
      // The i32x4 word family keeps the byte-uniform mask law; the i8x16
      // wrap family takes any i32 constant — the splat's low byte IS the
      // addend, and `(a + k) mod 256` is exactly the scalar byte op's wrap.
      if (fam === "i32x4" && !byteUniformConst(Number(p.value))) return undefined;
    } else if (
      (flavor === "f32" && p.wasm !== "f32") ||
      (flavor === "f64" && p.wasm !== "f64") ||
      (flavor === "i64" && p.wasm !== "i64") ||
      (flavor === "i32" && p.wasm !== "i32")
    ) {
      return undefined;
    }
    vectors.set(slot, {
      kind: "splatConst",
      wasm: p.wasm === "f32" || p.wasm === "f64" || p.wasm === "i64" ? p.wasm : "i32",
      value: p.value,
    });
    return slot;
  }
  if (p.k === "loadLocal") {
    const src = p.src;
    const l = fn.locals[src];
    if (l === undefined || l.heap) return undefined;
    // Loop-invariance: no writer anywhere in the loop subtree. (The body law
    // already refused every write but the step's; this is the belt to that
    // brace — it also refuses the counter itself as an operand.)
    const writes = new Set<number>();
    collectWrites([loop], writes);
    if (writes.has(src)) return undefined;
    const wantWasm = flavor === "f32" ? "f32" : flavor === "f64" ? "f64" : flavor === "i64" ? "i64" : "i32";
    if (l.wasm !== wantWasm) return undefined;
    vectors.set(slot, { kind: "splatLocal", local: src });
    return slot;
  }
  return undefined;
}

/** The scalar i32 count a lane shift takes, or undefined = refuse. A
 * constant plans verbatim (over Bytes, only with `count & 31 < 8` — the
 * mod-32-vs-mod-8 count law); otherwise a loop-invariant non-heap local
 * plans by slot. The lowerer widens a shift count to the left operand's
 * width, so an i64 shift's count arrives in an i64 slot: the plan carries
 * `wrap` and the rewrite emits the i32 wrap first — exact because the lane
 * shift takes the count modulo 64 and 64 divides 2^32. */
function countOperandOf(
  slot: number,
  fn: IrFunc,
  flavor: Flavor,
  loop: Extract<IrInstr, { k: "while" }>,
  producerOfSlot: (slot: number) => IrInstr | undefined,
): CountPlan | undefined {
  const p = producerOfSlot(slot);
  if (p === undefined) return undefined;
  if (p.k === "const" && (p.wasm === "i32" || p.wasm === "i64")) {
    if (p.wasm === "i64") {
      // The i64 count const: the lane instruction takes the count modulo 64
      // as an i32, so the const plans as its own mod-64 residue.
      const b = BigInt(p.value);
      return { kind: "countConst", wasm: "i32", value: Number(((b % 64n) + 64n) % 64n) };
    }
    if (flavor === "bytes") {
      const v = Number(p.value);
      if (!Number.isInteger(v)) return undefined;
      if ((v & 31) >= 8) return undefined;
    }
    return { kind: "countConst", wasm: "i32", value: p.value };
  }
  if (p.k === "loadLocal") {
    if (flavor === "bytes") return undefined; // the count law needs the constant
    const src = p.src;
    const l = fn.locals[src];
    if (l === undefined || l.heap || (l.wasm !== "i32" && l.wasm !== "i64")) return undefined;
    const writes = new Set<number>();
    collectWrites([loop], writes);
    if (writes.has(src)) return undefined;
    return l.wasm === "i64" ? { kind: "countLocal", local: src, wrap: true } : { kind: "countLocal", local: src };
  }
  return undefined;
}

/** The single writer instruction of a local, when the local is write-once. */
function writerOfLocal(
  local: number,
  producerOfSlot: (slot: number) => IrInstr | undefined,
): Extract<IrInstr, { k: "declareLocal" | "storeLocal" }> | undefined {
  const p = producerOfSlot(local);
  if (p === undefined) return undefined;
  return p.k === "declareLocal" || p.k === "storeLocal" ? p : undefined;
}

/**
 * The build chase: prove `len(Y) >= end` for a non-X receiver. Y's definition
 * must be a fill call whose count traces to the same constant or the same
 * source local as X's own build's count (X must be build-proven too). A
 * Bytes receiver never proves (Bytes grow by push — no fill call exists for
 * them); an Array[byte] receiver proves through the byte fill's own build
 * law. The strict scan (gapClean) has already run for every receiver — this
 * is only the count-source identity.
 */
function proveReceiver(
  fn: IrFunc,
  y: number,
  x: number,
  producerOfSlot: (slot: number) => IrInstr | undefined,
): boolean {
  const ySrc = countSource(fn, y, producerOfSlot);
  const xSrc = countSource(fn, x, producerOfSlot);
  if (ySrc === undefined || xSrc === undefined) return false;
  return (
    (ySrc.kind === "const" && xSrc.kind === "const" && ySrc.value === xSrc.value) ||
    (ySrc.kind === "local" && xSrc.kind === "local" && ySrc.slot === xSrc.slot)
  );
}

/** The count source of a receiver's build: a constant or a source local. */
type CountSource = { kind: "const"; value: number } | { kind: "local"; slot: number };

function countSource(fn: IrFunc, recv: number, producerOfSlot: (slot: number) => IrInstr | undefined): CountSource | undefined {
  const local = fn.locals[recv];
  if (local === undefined || !local.heap || local.isParam) return undefined;
  const p = producerOfSlot(recv);
  if (p === undefined || p.k !== "declareLocal" || p.init === undefined) return undefined;
  const call = producerOfSlot(p.init);
  if (call === undefined || call.k !== "call" || !BUILD_FILL.test(call.func) || call.args.length !== 3) {
    return undefined;
  }
  return valueSource(call.args[FILL_COUNT_ARG]!, fn, producerOfSlot);
}

/** The source of a value: a constant, or the first local a load chain
 * settles on (write-once copies chase through their definitions). */
function valueSource(slot: number, fn: IrFunc, producerOfSlot: (slot: number) => IrInstr | undefined): CountSource | undefined {
  let node = slot;
  for (let s = 0; s < 64; s++) {
    const p = producerOfSlot(node);
    if (p === undefined) {
      // A multi-write local or a param's slot: the value IS that local.
      const l = fn.locals[node];
      if (l === undefined || l.heap || l.wasm !== "i32") return undefined;
      return { kind: "local", slot: node };
    }
    if (p.k === "const" && p.wasm === "i32") {
      const v = Number(p.value);
      if (Number.isInteger(v) && v >= 0 && Math.abs(v) < NUM_LIMIT) return { kind: "const", value: v };
      return undefined;
    }
    if (p.k === "loadLocal") {
      const l = fn.locals[p.src];
      if (l === undefined || l.heap || l.wasm !== "i32") return undefined;
      const def = producerOfSlot(p.src);
      if (def === undefined || (def.k !== "declareLocal" && def.k !== "storeLocal")) {
        return { kind: "local", slot: p.src };
      }
      node = p.src;
      continue;
    }
    if (p.k === "declareLocal" || p.k === "storeLocal") {
      node = p.k === "declareLocal" ? (p.init ?? -1) : p.src;
      if (node < 0) return undefined;
      continue;
    }
    return undefined;
  }
  return undefined;
}

/**
 * What the guard admission needs from the recognizer's own view of the
 * function: the loop's bound slot, the locals and the write-once producer
 * map, the identity chase, and the sink for the facts proven guards
 * establish (`recv -> true` names `len(recv) >= end` at loop entry).
 */
interface GuardContext {
  end: number;
  /** The bound's own receiver — undefined when the bound is a plain
   * stable local (THE PARAMETER BOUND: no length is the bound, so no
   * guard can name one either). A guard may compare against a second len
   * read of it (the checked wrapper spells `let n = x.len()` where the
   * inlined core's loop bound is another such read) — the bound law names
   * both equal at loop entry, and the stretch scan holds X's length stable. */
  x: number | undefined;
  fn: IrFunc;
  producerOfSlot: (slot: number) => IrInstr | undefined;
  resolveSlot: (slot: number) => number;
  /** The widened receiver set (the min-bound law's candidates): a guard
   * proves something only about a receiver the rewrite actually windows. */
  candidates: Set<number>;
  facts: Map<number, boolean>;
}

/**
 * The early-return guards the discharge law reads: `rho_*_len` on one side
 * (possibly hoisted into a write-once local first — `let m = y.len()`), the
 * loop's bound on the other, and an operator whose exit arm runs exactly
 * when the fact fails. The proven fact is `len(Y) >= end` at loop entry:
 *
 * - `if len(Y) <  end { return }` — exits while `len(Y) <  end`,
 * - `if end   >  len(Y) { return }` — the same comparison, mirrored,
 * - `if len(Y) != end { return }` — exits while they differ, so the
 *   fall-through holds them equal (equality implies the bound).
 *
 * The mirrored `len(Y) > end`, `eq`, `le` and `ge` either prove the wrong
 * direction or nothing the trip count can use — they refuse (the receiver
 * rides no discharge; the loop keeps its scalar answer). The receiver must
 * be a heap local the candidate loop actually widens, or the fact names
 * nothing the rewrite needs.
 */
function guardDischargeOf(ins: Extract<IrInstr, { k: "if" }>, ctx: GuardContext): number | undefined {
  const p = ctx.producerOfSlot(ins.cond);
  if (p === undefined || p.k !== "binop" || p.wasm !== "i32") return undefined;
  if (p.op !== "lt" && p.op !== "gt" && p.op !== "ne") return undefined;
  const sideOf = (slot: number): { kind: "end" } | { kind: "len"; recv: number } | undefined => {
    const node = ctx.resolveSlot(slot);
    if (node === ctx.end) return { kind: "end" };
    const prod = ctx.producerOfSlot(node);
    let call: Extract<IrInstr, { k: "call" }> | undefined = prod !== undefined && prod.k === "call" ? prod : undefined;
    if (call === undefined && prod !== undefined && (prod.k === "declareLocal" || prod.k === "storeLocal")) {
      const v = prod.k === "declareLocal" ? prod.init : prod.src;
      if (v !== undefined) {
        const pv = ctx.producerOfSlot(v);
        if (pv !== undefined && pv.k === "call") call = pv;
      }
    }
    if (call === undefined) return undefined;
    if (!/^rho_(array|bytes)_len(_unchecked)?(_b)?$/.test(call.func) || call.args.length !== 1) return undefined;
    return { kind: "len", recv: ctx.resolveSlot(call.args[0]!) };
  };
  const lhs = sideOf(p.lhs);
  const rhs = sideOf(p.rhs);
  // The end side: the bound slot itself, or a len read of the bound's own
  // receiver (both name `len(X)` — the value the loop bound carries).
  const isEnd = (side: { kind: "end" } | { kind: "len"; recv: number } | undefined): boolean =>
    side !== undefined && (side.kind === "end" || side.recv === ctx.x);
  let recv: number | undefined;
  if (p.op === "lt") {
    if (lhs !== undefined && lhs.kind === "len" && isEnd(rhs)) recv = lhs.recv;
  } else if (p.op === "gt") {
    if (rhs !== undefined && rhs.kind === "len" && isEnd(lhs)) recv = rhs.recv;
  } else {
    if (lhs !== undefined && lhs.kind === "len" && isEnd(rhs)) recv = lhs.recv;
    else if (rhs !== undefined && rhs.kind === "len" && isEnd(lhs)) recv = rhs.recv;
  }
  if (recv === undefined) return undefined;
  const local = ctx.fn.locals[recv];
  if (local === undefined || !local.heap) return undefined;
  if (!ctx.candidates.has(recv)) return undefined;
  return recv;
}

/**
 * Whether a guard the discharge law cannot read is still admissible for
 * the scan (THE STRETCH GUARDS, WIDENED): its condition's computation
 * makes no call but a length read, no operand names the bound of a
 * length-bound loop, and no length read names that bound's own receiver —
 * so the guard proves nothing about any fact the loop's proof carries, and
 * skipping its exit arm (which never reaches the loop) leaves the scan's
 * stability argument untouched. The wrapper's dimension checks (`m < 0`,
 * `k == 0`) and product-form length checks (`a.len() < m * k`) ride this;
 * a condition that names the bound of a length-bound loop must stay a
 * discharge the trip count can use, and a condition computed from element
 * data (any non-length call — the data-dependent divisor scan) stays
 * refused. On a parameter-bound loop the bound is a plain scalar, so even
 * a comparison against it proves nothing the loop leans on.
 */
function guardProvesNothingOf(ins: Extract<IrInstr, { k: "if" }>, ctx: GuardContext): boolean {
  const seen = new Set<number>();
  const stack: number[] = [ins.cond];
  while (stack.length > 0) {
    const slot = stack.pop()!;
    const node = ctx.resolveSlot(slot);
    if (seen.has(node)) continue;
    seen.add(node);
    if (ctx.x !== undefined && node === ctx.end) return false;
    const p = ctx.producerOfSlot(node);
    if (p === undefined) continue; // a param or multi-write local: the value rides in
    if (p.k === "loadLocal") {
      stack.push(p.src);
      continue;
    }
    if (p.k === "declareLocal" || p.k === "storeLocal") {
      const v = p.k === "declareLocal" ? p.init : p.src;
      if (v !== undefined) stack.push(v);
      continue;
    }
    if (p.k === "binop") {
      stack.push(p.lhs, p.rhs);
      continue;
    }
    if (p.k === "const" || p.k === "constAddr" || p.k === "loadStaticString") continue;
    if (p.k === "unop" || p.k === "convert" || p.k === "convertInt" || p.k === "reinterpret") {
      stack.push(p.src);
      continue;
    }
    if (p.k === "call") {
      if (/^rho_(array|bytes)_len(_unchecked)?(_b)?$/.test(p.func) && p.args.length === 1) {
        if (ctx.x !== undefined && ctx.resolveSlot(p.args[0]!) === ctx.x) return false;
        continue;
      }
      return false; // element data or a user call: the data-dependent guard
    }
    return false;
  }
  return true;
}

/**
 * The guard's exit arm: an instruction list every path through which hits
 * its trailing `return` — flat (no nested control), non-empty, last
 * instruction a return. Exactly one arm of the `if` may be such an arm (the
 * other falls through to the loop); returns buried under nested control
 * leave the shape unread and the old whole-subtree scan in charge.
 */
function guardExitArmOf(ins: Extract<IrInstr, { k: "if" }>): { exit: IrInstr[]; fall: IrInstr[] } | undefined {
  const flatReturn = (arm: IrInstr[]): boolean => {
    if (arm.length === 0) return false;
    for (const ins of arm) {
      if (ins.k === "if" || ins.k === "while" || ins.k === "switch" || ins.k === "blockScope") return false;
    }
    return arm[arm.length - 1]!.k === "return";
  };
  const returnsSomewhere = (arm: IrInstr[]): boolean => {
    const stack: IrInstr[][] = [arm];
    while (stack.length > 0) {
      for (const ins of stack.pop()!) {
        if (ins.k === "return") return true;
        if (ins.k === "if") stack.push(ins.then, ins.else);
        else if (ins.k === "while") stack.push(ins.condInstrs, ins.body);
        else if (ins.k === "switch") stack.push(...ins.cases.map((c) => c.body), ins.fallback);
        else if (ins.k === "blockScope") stack.push(ins.body);
      }
    }
    return false;
  };
  if (flatReturn(ins.then) && !returnsSomewhere(ins.else)) return { exit: ins.then, fall: ins.else };
  if (flatReturn(ins.else) && !returnsSomewhere(ins.then)) return { exit: ins.else, fall: ins.then };
  return undefined;
}

/**
 * The strict scan over the instructions executed before the loop — every
 * region down the container chain (the knowledge-walk's prefix shape): plain
 * scalar computation, the length-preserving element accesses, the builds and
 * trap guards themselves, and nested control carrying the same law, writing
 * no candidate slot anywhere. Everything else refuses. The optional guard
 * context turns the scan on for the early-return length guards: a
 * guard-shaped `if` is admitted when the discharge law reads its condition
 * (and the proven fact lands in the context's sink, on the dominated path
 * only), and refused with its own reason otherwise.
 */
function gapClean(
  list: IrInstr[],
  pos: number,
  path: PathNode | undefined,
  candidates: Set<number>,
  guard: GuardContext | undefined,
): string | undefined {
  // Pure predicate over the scanned instructions: every instruction in the
  // given subtree must be admitted, and the explicit stack visits each one
  // once regardless of how deep the nesting runs. The answer names the law
  // that refused: a candidate slot's rebind is a stability refusal
  // (`bounds` — a length the proof rides could move), a guard-shaped `if`
  // the discharge law cannot read is `guard is not a length proof`, any
  // other un-admitted instruction is `unsupported call` (the stretch admits
  // only the calls the length law knows). Each stack entry carries whether
  // its list is DOMINATED — reached unconditionally on every path from the
  // function entry to the loop — because a proven guard's fact holds at the
  // loop only when the guard itself ran: region prefixes and guard
  // fall-throughs stay dominated, the arms of a non-guard `if` and the
  // bodies of loops and switches do not.
  const clean = (instrs: IrInstr[], dominated: boolean): string | undefined => {
    const stack: { instrs: IrInstr[]; dominated: boolean }[] = [{ instrs, dominated }];
    while (stack.length > 0) {
      const frame = stack.pop()!;
      for (const ins of frame.instrs) {
        switch (ins.k) {
          case "const":
          case "loadLocal":
          case "binop":
          case "unop":
          case "convert":
          case "convertInt":
          case "reinterpret":
            break;
          case "declareLocal":
            break; // a definition creates a slot; it rebinds nothing
          case "groupGet":
            break; // a member read: pure, no RC, no length moves
          case "groupInit":
            // A fresh value group's build (the slice view's own construction
            // sits here): its words are written once, by this instruction.
            break;
          case "groupSet":
            if (candidates.has(ins.dst)) return "bounds"; // a candidate view's word rebinds
            break; // another value struct's field: no candidate's length moves
          case "loadField":
            // A plain (non-heap) word read — a value struct's field or a
            // collection's length word: reads move no length, no RC.
            if (ins.heap === false) break;
            return "unsupported call";
          case "allocStruct":
          case "allocEnum":
          case "allocClosure":
          case "allocDyn":
          case "concatN":
          case "groupInit":
            // A fresh value built in the stretch: it allocates its own object
            // (or builds a value group) and reads its operands without
            // touching any existing collection's length; only the write of
            // its own destination could endanger a candidate slot.
            if (candidates.has(ins.dst)) return "bounds";
            break;
          case "storeLocal":
            if (candidates.has(ins.dst)) return "bounds";
            break;
          case "if": {
            const writes = new Set<number>();
            collectWrites([ins], writes);
            for (const c of candidates) if (writes.has(c)) return "bounds";
            const arms = guardExitArmOf(ins);
            if (arms !== undefined && guard !== undefined) {
              // The early-return guard: the loop executes only its
              // fall-through. First the discharge law — a condition it can
              // read proves `len(Y) >= end` at loop entry, and the fact
              // lands in the sink only where the guard dominates the loop
              // (a guard under a non-guard `if` still scans, it just
              // proves nothing). Then the widened bucket: a condition that
              // touches no fact the loop's proof carries (no call but a
              // length read; no operand naming the bound of a length-bound
              // loop; no length read naming that bound's own receiver)
              // skips its exit arm and proves nothing — the arm never
              // reaches the loop, so the scan's stability argument is
              // unaffected. Everything else refuses.
              const recv = guardDischargeOf(ins, guard);
              if (recv !== undefined) {
                if (frame.dominated) guard.facts.set(recv, true);
                stack.push({ instrs: arms.fall, dominated: frame.dominated });
                break;
              }
              if (guardProvesNothingOf(ins, guard)) {
                stack.push({ instrs: arms.fall, dominated: frame.dominated });
                break;
              }
              return "guard is not a length proof";
            }
            stack.push({ instrs: ins.else, dominated: false });
            stack.push({ instrs: ins.then, dominated: false });
            break;
          }
          case "while": {
            const writes = new Set<number>();
            collectWrites([ins], writes);
            for (const c of candidates) if (writes.has(c)) return "bounds";
            stack.push({ instrs: ins.condInstrs, dominated: false });
            stack.push({ instrs: ins.body, dominated: false });
            break;
          }
          case "switch": {
            const writes = new Set<number>();
            collectWrites([ins], writes);
            for (const c of candidates) if (writes.has(c)) return "bounds";
            stack.push(...ins.cases.map((arm) => ({ instrs: arm.body, dominated: false })), {
              instrs: ins.fallback,
              dominated: false,
            });
            break;
          }
          case "call": {
            if (ins.func === "__rho_trap") break;
            if (BUILD_FILL.test(ins.func) && ins.args.length === 3) break;
            if (LENGTH_PRESERVING.test(ins.func)) break;
            // The pre-sizing widening: these constructors allocate a
            // FRESH object (a push-built receiver's builder — length-neutral
            // for every existing object), so the builder call and the
            // fill loop it heads stay in the scanned stretch. The builder's
            // length write below is the one storeField the scan admits.
            if (/^rho_(array|bytes)_new(_cap(8|8f|1)?)?$/.test(ins.func)) break;
            // The fill constructor's twin: Bytes.new(count, value) — a FRESH
            // Bytes object, length-neutral for every existing one, the same
            // class the pre-sizing constructors ride.
            if (ins.func === "__rho_bytes_fill_new") break;
            return "unsupported call";
          }
          case "storeField":
            // offset 12 is the length word of a pre-sized builder (presize's
            // own post-loop write) — or the first field of a struct, which
            // is field data, never a length. Either way no candidate's
            // length moves; anything else refuses.
            if (ins.offset === 12) break;
            return "unsupported call";
          default:
            return "unsupported call";
        }
      }
    }
    return undefined;
  };
  // The executed stretch: each ancestor list's prefix down to the container
  // the next level descended through, then this list's prefix to the loop —
  // every region dominated (it runs unconditionally on the way down).
  const regions: PathNode[] = [];
  for (let node = path; node !== undefined; node = node.parent) regions.push(node);
  for (let i = regions.length - 1; i >= 0; i--) {
    const region = regions[i]!;
    const reason = clean(region.list.slice(0, region.index), true);
    if (reason !== undefined) return reason;
  }
  return clean(list.slice(0, pos), true);
}

/**
 * The rewrite: the windowed main loop (step 4 over the 4-byte slots, 2 over
 * the 8-byte slots, 16 over the byte-packed carriers) plus the original
 * scalar body as the tail. The main loop emits exactly the hand-spelled
 * std/simd shape; the tail MOVES the original body (no clone — the original
 * loop node is discarded), so the tail's check profile, spans and debug
 * stamps are the original loop's own. A slice-view site's window rides the
 * view's own words: `owner = view[0]`, `start = view[1]`,
 * `addr = start + counter` — the address the scalar site itself computed —
 * with the window call borrowing the owner (the view's word is a borrowed
 * reference; the view local holds it to the frame's end).
 */
/** One fresh temp local of the given wasm width (the rewrites' plumbing). */
export function newTempLocal(fn: IrFunc, name: string, wasm: "i32" | "f32" | "f64" | "i64" | "v128"): number {
  const idx = fn.locals.length;
  fn.locals.push({
    index: idx,
    name,
    type: { kind: "prim", name: wasm, wasm, heap: false },
    wasm,
    heap: false,
    isParam: false,
    isTemp: true,
  });
  return idx;
}

function buildRewrite(fn: IrFunc, plan: Plan): IrInstr[] {
  if (plan.fix !== undefined) return buildFixRewrite(fn, plan);
  const { k, end, step, flavor, fam, vectors, stores, align, minBound, reduce } = plan;
  const lanes: SimdLanes = fam;

  const newLocal = (name: string, wasm: "i32" | "f32" | "f64" | "i64" | "v128"): number =>
    newTempLocal(fn, name, wasm);
  const prelude: IrInstr[] = [];

  // THE COMPUTED BASE materialization: one fresh temp per distinct chain
  // (children emit first — the recognizer ordered the list so), computed at
  // the very top of the prelude; every synthetic base slot then names its
  // temp, and the substitution rewrites the plan's site bases in place
  // before any of the readers below run. Exact because every leaf is
  // loop-stable: the prelude's recomputation is the scalar's own value.
  if (plan.baseChains.length > 0) {
    const temps = new Map<number, number>();
    for (const node of plan.baseChains) {
      const t = newLocal("$vec.base", "i32");
      temps.set(node.dst, t);
    }
    const operandOf = (o: ChainOperand, out: IrInstr[]): number => {
      if (o.kind === "slot") return o.slot;
      if (o.kind === "node") return temps.get(o.dst)!;
      const cT = newLocal("$vec.basec", "i32");
      out.push({ k: "const", dst: cT, wasm: "i32", value: o.value });
      return cT;
    };
    for (const node of plan.baseChains) {
      const t = temps.get(node.dst)!;
      const lhs = operandOf(node.lhs, prelude);
      const rhs = operandOf(node.rhs, prelude);
      prelude.push({ k: "binop", dst: t, op: node.op as never, wasm: "i32", lhs, rhs });
    }
    const sub = (b: SiteBase): SiteBase => {
      if (b.kind !== "local" || b.slot >= 0) return b;
      const t = temps.get(b.slot);
      if (t === undefined) return b;
      return { kind: "local", slot: t };
    };
    for (const recv of minBound) {
      if (recv.base !== undefined) recv.base = sub(recv.base) as typeof recv.base;
    }
    for (const s of stores) {
      if (s.base !== undefined) s.base = sub(s.base);
    }
    for (const v of vectors.values()) {
      if (v.kind === "load" && v.base !== undefined) v.base = sub(v.base);
    }
    for (const pair of align) {
      pair.w = sub(pair.w);
      pair.r = sub(pair.r);
    }
  }
  const loadName = `rho_simd_${flavor === "bytes" ? "bytes_" : ""}load_${lanes}_unchecked`;
  const storeName = `rho_simd_${flavor === "bytes" ? "bytes_" : ""}store_${lanes}_unchecked`;

  /** Attach a source span only when there is one (exactOptionalPropertyTypes). */
  const withSpan = (instr: IrInstr, span: { start: number; end: number } | undefined): IrInstr => {
    if (span === undefined) return instr;
    return { ...instr, span } as IrInstr;
  };

  // -- the window-alignment prelude: one conjunct per (write, read) pair,
  //    `(w - r) mod step == 0`, computed once here and ANDed into the main
  //    condition below. The zero test is symmetric modulo the power-of-two
  //    step, so a constant side may ride either operand of the subtraction.
  //    Aligned phases replay the scalar's element chain exactly (aliased
  //    receivers included); a misaligned pair fails the conjunct at the
  //    first iteration and the main loop leaves the whole trip to the tail.
  let alignCond: number | undefined;
  if (align.length > 0) {
    const maskT = newLocal("$vec.al", "i32");
    prelude.push({ k: "const", dst: maskT, wasm: "i32", value: step - 1 });
    const zeroT = newLocal("$vec.al", "i32");
    prelude.push({ k: "const", dst: zeroT, wasm: "i32", value: 0 });
    for (const pair of align) {
      const loadOf = (slot: number): number => {
        const t = newLocal("$vec.b", "i32");
        prelude.push({ k: "loadLocal", dst: t, src: slot, wasm: "i32" });
        return t;
      };
      const constOf = (v: number): number => {
        const t = newLocal("$vec.b", "i32");
        prelude.push({ k: "const", dst: t, wasm: "i32", value: v });
        return t;
      };
      // The numeric value of the non-runtime side: an exact site rides 0.
      let dT: number;
      if (pair.w.kind === "local" && pair.r.kind === "local") {
        const wT = loadOf(pair.w.slot);
        const rT = loadOf(pair.r.slot);
        dT = newLocal("$vec.al2", "i32");
        prelude.push({ k: "binop", dst: dT, op: "sub", wasm: "i32", lhs: wT, rhs: rT });
      } else if (pair.w.kind === "local") {
        const wT = loadOf(pair.w.slot);
        const cT = constOf(pair.r.kind === "const" ? pair.r.value : 0);
        dT = newLocal("$vec.al2", "i32");
        prelude.push({ k: "binop", dst: dT, op: "sub", wasm: "i32", lhs: wT, rhs: cT });
      } else if (pair.r.kind === "local") {
        const rT = loadOf(pair.r.slot);
        const cT = constOf(pair.w.kind === "const" ? pair.w.value : 0);
        dT = newLocal("$vec.al2", "i32");
        prelude.push({ k: "binop", dst: dT, op: "sub", wasm: "i32", lhs: rT, rhs: cT });
      } else {
        // Both sides fold to constants: statically checked at plan time;
        // unreachable here.
        continue;
      }
      const mT = newLocal("$vec.al3", "i32");
      prelude.push({ k: "binop", dst: mT, op: "and", wasm: "i32", lhs: dT, rhs: maskT });
      const eT = newLocal("$vec.al4", "i32");
      prelude.push({ k: "binop", dst: eT, op: "eq", wasm: "i32", lhs: mT, rhs: zeroT });
      if (alignCond === undefined) {
        alignCond = eT;
      } else {
        const aT = newLocal("$vec.al4", "i32");
        prelude.push({ k: "binop", dst: aT, op: "and", wasm: "i32", lhs: alignCond, rhs: eT });
        alignCond = aT;
      }
    }
  }

  // -- the min-bound prelude: one length read per widened receiver, spliced
  //    before the main loop (immediately after the scanned stretch — nothing
  //    sits between the read and the loop). A plain receiver's read is its
  //    own carrier's len call — the owned helper names go out (rc-insert
  //    sits downstream and renames the receiver-borrowed twins itself, the
  //    same rename every `a.len()` read gets; a pre-named `_b` call here
  //    would take the owning dup path and strand the dup) — and a slice
  //    view's read is a `groupGet` of its member-2 word (the view's own
  //    length, the value's word, no call at all). An offset receiver
  //    widens its conjunct: the prelude also computes `d = len - base` and,
  //    for a runtime base, `ok = base >= 0` — the offset windows' range
  //    law, exact i32 arithmetic (both operands non-negative when the
  //    conjunct passes, so neither the subtraction nor the comparison can
  //    wrap past the truth).
  const boundSlots: { n: number; d?: number; ok?: number }[] = [];
  for (const recv of minBound) {
    const nT = newLocal("$vec.n", "i32");
    if (recv.view) {
      prelude.push({ k: "groupGet", dst: nT, src: recv.local, member: 2, wasm: "i32" });
    } else {
      const rT = newLocal("$vec.r", "i32");
      prelude.push({ k: "loadLocal", dst: rT, src: recv.local, wasm: "i32" });
      prelude.push({
        k: "call",
        dst: nT,
        func: recv.lenFunc,
        args: [rT],
      });
    }
    const slot: { n: number; d?: number; ok?: number } = { n: nT };
    if (recv.base !== undefined) {
      const bT = newLocal("$vec.b", "i32");
      if (recv.base.kind === "local") {
        prelude.push({ k: "loadLocal", dst: bT, src: recv.base.slot, wasm: "i32" });
        const zT = newLocal("$vec.z", "i32");
        const okT = newLocal("$vec.ok", "i32");
        prelude.push({ k: "const", dst: zT, wasm: "i32", value: 0 });
        prelude.push({ k: "binop", dst: okT, op: "ge", wasm: "i32", lhs: bT, rhs: zT });
        slot.ok = okT;
      } else {
        prelude.push({ k: "const", dst: bT, wasm: "i32", value: recv.base.value });
      }
      const dT = newLocal("$vec.d", "i32");
      prelude.push({ k: "binop", dst: dT, op: "sub", wasm: "i32", lhs: nT, rhs: bT });
      slot.d = dT;
    }
    boundSlots.push(slot);
  }

  const body: IrInstr[] = [];
  /** The v128 slot each planned scalar slot's image landed in (memoized —
   * shared operands emit their producers once). */
  const images = new Map<number, number>();

  /** The receiver/index arg temps a window call takes (the hand shape's
   * loadLocal plumbing). An offset site's index is `base + counter` — the
   * same binop the scalar body computed, re-emitted over the base the
   * offset law proved invariant. */
  const recvIdxArgs = (recv: number, base?: SiteBase): [number, number] => {
    const rT = newLocal("$vec.r", "i32");
    body.push({ k: "loadLocal", dst: rT, src: recv, wasm: "i32" });
    if (base === undefined || base.kind === "exact") {
      const iT = newLocal("$vec.i", "i32");
      body.push({ k: "loadLocal", dst: iT, src: k, wasm: "i32" });
      return [rT, iT];
    }
    const bT = newLocal("$vec.b", "i32");
    body.push(base.kind === "local" ? { k: "loadLocal", dst: bT, src: base.slot, wasm: "i32" } : { k: "const", dst: bT, wasm: "i32", value: base.value });
    const iT = newLocal("$vec.i", "i32");
    body.push({ k: "loadLocal", dst: iT, src: k, wasm: "i32" });
    const aT = newLocal("$vec.a", "i32");
    body.push({ k: "binop", dst: aT, op: "add", wasm: "i32", lhs: bT, rhs: iT });
    return [rT, aT];
  };

  /** The slice-view address temps a view window call takes: the view's own
   * owner/start words (member reads — borrowed, no RC traffic) and the
   * absolute element/byte index `start + counter`. */
  const viewIdxArgs = (view: number): [number, number] => {
    const rT = newLocal("$vec.r", "i32");
    const sT = newLocal("$vec.s", "i32");
    const iT = newLocal("$vec.i", "i32");
    const aT = newLocal("$vec.a", "i32");
    body.push({ k: "groupGet", dst: rT, src: view, member: 0, wasm: "i32" });
    body.push({ k: "groupGet", dst: sT, src: view, member: 1, wasm: "i32" });
    body.push({ k: "loadLocal", dst: iT, src: k, wasm: "i32" });
    body.push({ k: "binop", dst: aT, op: "add", wasm: "i32", lhs: sT, rhs: iT });
    return [rT, aT];
  };

  const imageOf = (slot: number): number | undefined => {
    const cached = images.get(slot);
    if (cached !== undefined) return cached;
    const p = vectors.get(slot);
    if (p === undefined) return undefined;
    let v: number | undefined;
    switch (p.kind) {
      case "load": {
        v = newLocal("$vec.load", "v128");
        if (p.view !== undefined) {
          const [rT, aT] = viewIdxArgs(p.view);
          body.push(withSpan({ k: "call", dst: v, func: loadName, args: [rT, aT], borrowRecv: true }, p.call.span));
        } else {
          const [rT, aT] = recvIdxArgs(p.recv, p.base);
          body.push(withSpan({ k: "call", dst: v, func: loadName, args: [rT, aT] }, p.call.span));
        }
        break;
      }
      case "splatConst": {
        const cT = newLocal("$vec.c", p.wasm);
        body.push({ k: "const", dst: cT, wasm: p.wasm, value: p.value });
        v = newLocal("$vec.splat", "v128");
        body.push({ k: "simdSplat", dst: v, src: cT, lanes });
        break;
      }
      case "splatLocal": {
        v = newLocal("$vec.splat", "v128");
        body.push({ k: "simdSplat", dst: v, src: p.local, lanes });
        break;
      }
      case "op": {
        const ins = p.instr;
        if (ins.k === "binop") {
          const lane = laneOpOf(ins.op, ins.wasm, flavor)!;
          const l = imageOf(p.operands[0]!);
          if (l === undefined) return undefined;
          v = newLocal("$vec.op", "v128");
          const count = p.count;
          if (count !== undefined && count.kind === "countConst") {
            // The shifts: the count rides the lane instruction as the scalar
            // i32 operand (the hand-spelled shape — no splat exists).
            const cT = newLocal("$vec.c", "i32");
            body.push({ k: "const", dst: cT, wasm: "i32", value: count.value });
            body.push({ k: "binop", dst: v, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
          } else if (count !== undefined && count.kind === "countLocal") {
            // An i64 slot's count wraps to the i32 the lane instruction
            // takes (exact: the lane shift mods 64, and 64 divides 2^32).
            const cT = count.wrap === true ? newLocal("$vec.c", "i32") : count.local;
            if (count.wrap === true) {
              body.push({ k: "convertInt", dst: cT, src: count.local, to: "i32" });
            }
            body.push({ k: "binop", dst: v, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
          } else {
            const r = imageOf(p.operands[1]!);
            if (r === undefined) return undefined;
            body.push({ k: "binop", dst: v, op: lane.lane as never, wasm: "v128", lhs: l, rhs: r });
          }
        } else {
          const s = imageOf(p.operands[0]!);
          if (s === undefined) return undefined;
          const lane = laneUnopOf(ins.op, ins.wasm, flavor)!.lane;
          v = newLocal("$vec.op", "v128");
          body.push({ k: "unop", dst: v, op: lane as never, wasm: "v128", src: s });
        }
        break;
      }
      default:
        // A fixed-array dispatch read cannot reach the loop rewrite (the
        // fix candidates take buildFixRewrite at the function's top).
        return undefined;
    }
    images.set(slot, v!);
    return v;
  };

  // -- the window loads first, then the lane ops (vectors maps preserve the
  //    body's producer order), then the window stores — or, in the reduction
  //    shape, the image's lane extracts chained onto the accumulator in the
  //    scalar order.
  for (const [slot, p] of vectors) {
    if (p.kind !== "load") continue;
    if (imageOf(slot) === undefined) return [plan.loop]; // unreachable
  }
  for (const [slot, p] of vectors) {
    if (p.kind !== "op") continue;
    if (imageOf(slot) === undefined) return [plan.loop]; // unreachable
  }
  if (reduce !== undefined) {
    const v = imageOf(reduce.root);
    if (v === undefined) return [plan.loop]; // unreachable
    // acc op l0 op l1 op ... op l(laneCount - 1) — exactly the scalar
    // loop's order of operations, so the accumulation is bit-identical for
    // every op the REDUCIBLE table admits (the order is the scalar's own;
    // associativity never enters — IEEE add/mul/min/max and the wrapping
    // integer ops all replay the scalar sequence op for op). The lane
    // count is two over the 8-byte slots (f64x2/i64x2) and four over the
    // 4-byte slots (f32x4/i32x4).
    const scalarWasm = scalarWasmOf(flavor);
    // The image's lane count rides the family: four lanes over the 4-byte
    // slots (f32x4/i32x4), two over the 8-byte slots (f64x2/i64x2).
    const laneCount = reduce.wasm === "f64" || reduce.wasm === "i64" ? 2 : 4;
    let sum = reduce.acc;
    for (let lane = 0; lane < laneCount; lane++) {
      const lT = newLocal("$vec.lane", scalarWasm);
      body.push({ k: "simdExtractLane", dst: lT, src: v, lane, lanes });
      const sT = newLocal("$vec.sum", scalarWasm);
      body.push({ k: "binop", dst: sT, op: reduce.op as never, wasm: reduce.wasm, lhs: sum, rhs: lT });
      sum = sT;
    }
    body.push({ k: "storeLocal", dst: reduce.acc, src: sum, wasm: reduce.wasm });
  } else {
    for (const store of stores) {
      const v = imageOf(store.value);
      if (v === undefined) return [plan.loop]; // unreachable
      if (store.view !== undefined) {
        const [rT, aT] = viewIdxArgs(store.view);
        body.push(withSpan({ k: "call", func: storeName, args: [rT, aT, v], borrowRecv: true }, store.span));
      } else {
        const [rT, aT] = recvIdxArgs(store.recv, store.base);
        body.push(withSpan({ k: "call", func: storeName, args: [rT, aT, v] }, store.span));
      }
    }
  }

  // -- the step: k += step.
  {
    const aT = newLocal("$vec.k", "i32");
    const sT = newLocal("$vec.s", "i32");
    const sumT = newLocal("$vec.k2", "i32");
    body.push({ k: "loadLocal", dst: aT, src: k, wasm: "i32" });
    body.push({ k: "const", dst: sT, wasm: "i32", value: step });
    body.push({ k: "binop", dst: sumT, op: "add", wasm: "i32", lhs: aT, rhs: sT });
    body.push({ k: "storeLocal", dst: k, src: sumT, wasm: "i32" });
  }

  // -- the main loop: while k + step <= end (&& k + step <= ny for every
  //    min-bound receiver — the widened law's conjuncts; an offset
  //    receiver's conjunct is `k + step <= len(Y) - base`, gated by
  //    `base >= 0` for a runtime base; and, when any (write, read) window
  //    pair took the alignment law, the pairs' `mod step == 0` conjunct).
  //    The conjuncts chain onto the bound comparison with `and`, and the
  //    while's condition names the chain's final local.
  const kT = newLocal("$vec.k", "i32");
  const stepT = newLocal("$vec.s", "i32");
  const sumT = newLocal("$vec.k3", "i32");
  const endT = newLocal("$vec.n", "i32");
  let cond = newLocal("$vec.c", "i32");
  const condInstrs: IrInstr[] = [
    { k: "loadLocal", dst: kT, src: k, wasm: "i32" },
    { k: "const", dst: stepT, wasm: "i32", value: step },
    { k: "binop", dst: sumT, op: "add", wasm: "i32", lhs: kT, rhs: stepT },
    { k: "loadLocal", dst: endT, src: end, wasm: "i32" },
    { k: "binop", dst: cond, op: "le", wasm: "i32", lhs: sumT, rhs: endT },
  ];
  for (const bs of boundSlots) {
    const cmpT = newLocal("$vec.n", "i32");
    const cT = newLocal("$vec.c2", "i32");
    condInstrs.push({
      k: "loadLocal",
      dst: cmpT,
      src: bs.d !== undefined ? bs.d : bs.n,
      wasm: "i32",
    });
    condInstrs.push({ k: "binop", dst: cT, op: "le", wasm: "i32", lhs: sumT, rhs: cmpT });
    let tail: number = cT;
    if (bs.ok !== undefined) {
      const oT = newLocal("$vec.n", "i32");
      const okC = newLocal("$vec.c2", "i32");
      condInstrs.push({ k: "loadLocal", dst: oT, src: bs.ok, wasm: "i32" });
      condInstrs.push({ k: "binop", dst: okC, op: "and", wasm: "i32", lhs: cT, rhs: oT });
      tail = okC;
    }
    const andT = newLocal("$vec.c", "i32");
    condInstrs.push({ k: "binop", dst: andT, op: "and", wasm: "i32", lhs: cond, rhs: tail });
    cond = andT;
  }
  if (alignCond !== undefined) {
    const aT = newLocal("$vec.n", "i32");
    const aC = newLocal("$vec.c2", "i32");
    condInstrs.push({ k: "loadLocal", dst: aT, src: alignCond, wasm: "i32" });
    condInstrs.push({ k: "binop", dst: aC, op: "and", wasm: "i32", lhs: cond, rhs: aT });
    cond = aC;
  }
  const main: Extract<IrInstr, { k: "while" }> = {
    k: "while",
    condInstrs,
    cond,
    body,
  };

  // -- the tail: the original loop, moved whole (its own cond, body and +1
  //    step — exactly the scalar semantics for the elements the windows do
  //    not cover).
  const tail: Extract<IrInstr, { k: "while" }> = {
    k: "while",
    condInstrs: plan.loop.condInstrs,
    cond: plan.loop.cond,
    body: plan.loop.body,
  };
  return [...prelude, main, tail];
}

/**
 * The fixed-array rewrite (THE FIXED-ARRAY WINDOWS): the loop is replaced
 * by straight-line windows over the frame slots plus the original loop as
 * the tail. One window per `step` members: the window's image assembles
 * from `step` member reads (the splat of lane 0, one `simdReplaceLane` per
 * further lane — the assembly IS the window load, because a value-struct
 * receiver has no memory to load from and the compile-time trip count
 * needs no runtime bounds), the body's lane ops ride the images exactly as
 * the loop shapes spell them, and the stores scatter the image back with
 * lane extracts + `groupSet`s. The reduction chains each window's lanes
 * onto the accumulator in the scalar order, window after window — the
 * same exact-order law the loop shapes keep, bit-identical for every op
 * the REDUCIBLE table admits. The tail is the original loop moved whole,
 * re-based at `start + windows * step`: its dispatches and check profile
 * stay the scalar's own for the elements the windows do not cover, and
 * the counter's post-loop value stays the bound, exactly as the scalar
 * left it.
 */
function buildFixRewrite(fn: IrFunc, plan: Plan): IrInstr[] {
  const { k, step, flavor, fam, vectors, stores, reduce, start } = plan;
  const fix = plan.fix !== undefined ? plan.fix : 0; // the caller branched on it
  const lanes: SimdLanes = fam;
  const scalarWasm = scalarWasmOf(flavor);
  const windows = Math.floor((fix - start) / step);
  const out: IrInstr[] = [];

  for (let w = 0; w < windows; w++) {
    const base = start + w * step;
    /** The v128 slot each planned scalar slot's image landed in for THIS
     * window (fresh per window: the member reads differ). */
    const images = new Map<number, number>();

    const imageOf = (slot: number): number | undefined => {
      const cached = images.get(slot);
      if (cached !== undefined) return cached;
      const p = vectors.get(slot);
      if (p === undefined) return undefined;
      let v: number | undefined;
      switch (p.kind) {
        case "fixLoad": {
          // The assembly: step member reads, the splat of lane 0, one
          // replace-lane per further lane.
          const laneTs: number[] = [];
          for (let j = 0; j < step; j++) {
            const laneT = newTempLocal(fn, "$vec.fl", scalarWasm);
            out.push({ k: "groupGet", dst: laneT, src: p.local, member: p.memberBase + base + j, wasm: scalarWasm });
            laneTs.push(laneT);
          }
          let img = newTempLocal(fn, "$vec.fv", "v128");
          out.push({ k: "simdSplat", dst: img, src: laneTs[0]!, lanes });
          for (let j = 1; j < step; j++) {
            const next = newTempLocal(fn, "$vec.fv", "v128");
            out.push({ k: "simdReplaceLane", dst: next, src: img, value: laneTs[j]!, lane: j, lanes });
            img = next;
          }
          v = img;
          break;
        }
        case "splatConst": {
          const cT = newTempLocal(fn, "$vec.c", p.wasm);
          out.push({ k: "const", dst: cT, wasm: p.wasm, value: p.value });
          v = newTempLocal(fn, "$vec.splat", "v128");
          out.push({ k: "simdSplat", dst: v, src: cT, lanes });
          break;
        }
        case "splatLocal": {
          v = newTempLocal(fn, "$vec.splat", "v128");
          out.push({ k: "simdSplat", dst: v, src: p.local, lanes });
          break;
        }
        case "op": {
          const ins = p.instr;
          if (ins.k === "binop") {
            const lane = laneOpOf(ins.op, ins.wasm, flavor)!;
            const l = imageOf(p.operands[0]!);
            if (l === undefined) return undefined;
            v = newTempLocal(fn, "$vec.op", "v128");
            const count = p.count;
            if (count !== undefined && count.kind === "countConst") {
              const cT = newTempLocal(fn, "$vec.c", "i32");
              out.push({ k: "const", dst: cT, wasm: "i32", value: count.value });
              out.push({ k: "binop", dst: v, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
            } else if (count !== undefined && count.kind === "countLocal") {
              const cT = count.wrap === true ? newTempLocal(fn, "$vec.c", "i32") : count.local;
              if (count.wrap === true) {
                out.push({ k: "convertInt", dst: cT, src: count.local, to: "i32" });
              }
              out.push({ k: "binop", dst: v, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
            } else {
              const r = imageOf(p.operands[1]!);
              if (r === undefined) return undefined;
              out.push({ k: "binop", dst: v, op: lane.lane as never, wasm: "v128", lhs: l, rhs: r });
            }
          } else {
            const s = imageOf(p.operands[0]!);
            if (s === undefined) return undefined;
            const lane = laneUnopOf(ins.op, ins.wasm, flavor)!.lane;
            v = newTempLocal(fn, "$vec.op", "v128");
            out.push({ k: "unop", dst: v, op: lane as never, wasm: "v128", src: s });
          }
          break;
        }
        default:
          // A plain memory-load plan cannot reach the fix rewrite (those
          // candidates take buildRewrite at the function's top).
          return undefined;
      }
      images.set(slot, v!);
      return v;
    };

    // The window loads first, then the lane ops (vectors preserves the
    // body's producer order), then the stores — or, in the reduction shape,
    // the image's lane extracts chained onto the accumulator in the scalar
    // order.
    for (const [slot, p] of vectors) {
      if (p.kind !== "fixLoad") continue;
      if (imageOf(slot) === undefined) return [plan.loop]; // unreachable
    }
    for (const [slot, p] of vectors) {
      if (p.kind !== "op") continue;
      if (imageOf(slot) === undefined) return [plan.loop]; // unreachable
    }
    if (reduce !== undefined) {
      const v = imageOf(reduce.root);
      if (v === undefined) return [plan.loop]; // unreachable
      // acc op l0 op l1 ... — exactly the scalar loop's order of operations
      // within the window, and the accumulator's store hands the chain to
      // the next window: window after window, one scalar sequence.
      let sum = reduce.acc;
      for (let lane = 0; lane < step; lane++) {
        const lT = newTempLocal(fn, "$vec.lane", scalarWasm);
        out.push({ k: "simdExtractLane", dst: lT, src: v, lane, lanes });
        const sT = newTempLocal(fn, "$vec.sum", reduce.wasm);
        out.push({ k: "binop", dst: sT, op: reduce.op as never, wasm: reduce.wasm, lhs: sum, rhs: lT });
        sum = sT;
      }
      out.push({ k: "storeLocal", dst: reduce.acc, src: sum, wasm: reduce.wasm });
    } else {
      for (const store of stores) {
        const v = imageOf(store.value);
        if (v === undefined) return [plan.loop]; // unreachable
        const fb = store.fix!;
        for (let j = 0; j < step; j++) {
          const laneT = newTempLocal(fn, "$vec.fl", scalarWasm);
          out.push({ k: "simdExtractLane", dst: laneT, src: v, lane: j, lanes });
          out.push({ k: "groupSet", dst: fb.local, member: fb.memberBase + base + j, src: laneT, wasm: scalarWasm });
        }
      }
    }
  }

  // The tail: the original loop, moved whole and re-based past the windows
  // (its own cond, body and +1 step — exactly the scalar semantics for the
  // elements the windows do not cover).
  if (windows > 0) {
    const rT = newTempLocal(fn, "$vec.fr", "i32");
    out.push({ k: "const", dst: rT, wasm: "i32", value: start + windows * step });
    out.push({ k: "storeLocal", dst: k, src: rT, wasm: "i32" });
  }
  const tail: Extract<IrInstr, { k: "while" }> = {
    k: "while",
    condInstrs: plan.loop.condInstrs,
    cond: plan.loop.cond,
    body: plan.loop.body,
  };
  return [...out, tail];
}
