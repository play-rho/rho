/**
 * Scalar constant folding/propagation plus block-local GVN: an IR pass
 * between user-function inlining and bounds-check elision.
 *
 * Pipeline position, and why it holds:
 * - AFTER `inlineFunctions`: inlining is what turns "a call that returns a
 *   constant" into local dataflow — a callee's literal return becomes a
 *   `const`, and a literal argument becomes a `storeLocal` of a `const`
 *   into the mapped parameter slot. Both shapes are exactly what this pass
 *   binds and folds; before inlining, the constants hide behind calls.
 * - BEFORE `elideBoundsChecks`: a folded index (`buf.get(2 * 3 + 1)`)
 *   presents the range analysis a plain `const` producer, which its chase
 *   already understands — folding can only strengthen elision, never take
 *   a proof away (the elision shapes match on call/loop skeletons and
 *   chase producers through `const`/`loadLocal`, the two shapes this pass
 *   writes; loop-carried values are never constants, so loop recognition
 *   shapes are untouched).
 * - BEFORE `insertRc`: the IR here is still pre-RC — no `dup`/`drop`/
 *   `dupReg` exist yet, and every value this pass rewrites is a non-heap
 *   scalar. RC discipline is untouched by construction (this pass only
 *   rewrites pure scalar dataflow; the balance verifier re-checks the
 *   module after it, like after every IR pass).
 *
 * What it does, clause by clause:
 *
 * 1. Scalar constant tables. Within a straight-line region, each non-heap
 *    local whose `wasm` type is i32/i64/f32/f64 may carry a compile-time
 *    value: `const` binds it; `loadLocal`/`storeLocal` copies and
 *    `declareLocal` inits propagate the source's binding (the inline pass
 *    leaves parameter bindings as exactly such copies, so a literal
 *    argument flows into the callee body's uses); any other write kills
 *    the binding. A copy propagates only from a non-heap source. Heap
 *    locals are never tracked (they hold references, not scalars), and
 *    value-struct group locals are excluded by the `wasm`-type gate. A
 *    call kills only its own destination: rho scalars live in distinct
 *    slots and copy by value, so no call can rewrite an unrelated
 *    non-heap local — the same slot-disjointness every other scalar pass
 *    here relies on. Dataflow through control flow is explicit: `if` arms
 *    run on their own copy-on-write VIEW of the entry tables (the Layer
 *    below: the arm reads the entry tables through its base chain and
 *    records only its own writes) and merge at the join (a local stays
 *    constant only when both arms still carry the same value, and a
 *    binding an arm KILLED joins as killed — never as the pre-branch
 *    value, which a later fold would read stale); `while` condition and
 *    body run on fresh tables (an iteration sees the previous body's
 *    writes) and every local written inside is killed after the loop;
 *    `blockScope` is a straight-line continuation and shares the table.
 *    The views make an arm split O(1) where a table clone was O(entries):
 *    a lowered 20000-arm match cloned up to 512 entries twice per arm
 *    (~20M entry copies, half the pass's wall on that shape) where a view
 *    allocates one small object and the join decides per key over the
 *    arms' own writes only. The merge law is unchanged — the join still
 *    keeps only what every arm still holds, and killed-at-join still
 *    joins as killed — it is just computed over the deltas; the pass's
 *    exactness pins and the byte pins hold it there.
 *
 * 2. Pure-op folding. A binop/unop/convert/convertInt/reinterpret whose
 *    every operand is a known constant is replaced by a `const` carrying
 *    the operation's exact result — exact meaning bit-for-bit against the
 *    emitted wasm, per these laws:
 *    - Integers wrap (i32 via int32 semantics, i64 via BigInt with
 *      asIntN); shifts mask the count like the wasm instructions do;
 *      byte results fold to their masked value (the byte masking law
 *      applies where the result is produced, and the folded constant IS
 *      the produced result).
 *    - A checked arithmetic site never folds: in a build with the debug
 *      checks on, source-level `+`/`-`/`*` on i32/i64 carry their
 *      operator's span (isOverflowCheckedBinop), the marker the emitter's
 *      overflow traps (kind 9) key on — folding would delete the run-time
 *      check. Release builds stamp nothing, so release folding is
 *      byte-identical to the unchecked shape.
 *    - Trap-shaped integer divisions never fold: `/` or `%` by a zero
 *      constant, and i32/i64 `MIN / -1`, keep the binop — the emitter's
 *      check still runs and still writes the same kind-3 trap record
 *      (divisor, dividend, site offset) before the instruction faults.
 *      Signed `MIN % -1` is NOT a trap (wasm defines it to 0) and folds.
 *    - Floats fold only when every operand is finite and the result is
 *      finite: an operation that would answer NaN or +-Infinity (0.0/0.0,
 *      inf-inf, sqrt of a negative, an overflowing product) keeps the
 *      instruction, and a NaN/Infinity constant operand is never folded
 *      through. Everything else is bit-exact: JS doubles ARE IEEE
 *      binary64, f32 folds round through `Math.fround` (the double
 *      intermediate is wide enough that the double rounding is
 *      innocuous), and JS `Math.min`/`Math.max` share the wasm fmin/fmax
 *      zero law (fmin(+0,-0) = -0, fmax(+0,-0) = +0). Comparisons are
 *      exact for every input shape (their result is a 0/1, defined even
 *      against NaN), so they fold whenever both sides are known.
 *    - Casts mirror the emitter's convert table exactly: int->int
 *      wraps/extends, float->int is trunc_sat (a NaN operand would answer
 *      0; NaN operands are already refused), float->byte saturates into
 *      0..255, byte->float reads unsigned, and `reinterpret` moves bits
 *      without touching them.
 *
 * 3. Pure-call-of-constants folding: deliberately NOT attempted in v1
 *    beyond what inlining already exposed. A call whose body was too
 *    large (or on a cycle) stays a call; deciding that an un-inlined user
 *    function is effect-free needs interprocedural purity analysis, which
 *    this pass does not do.
 *
 * 4. GVN-lite, block-local. Within one straight-line region, a pure
 *    scalar computation (the same binop/unop/convert/convertInt/
 *    reinterpret shapes, non-heap destination, scalar wasm type)
 *    computed twice with identical OPERAND VALUES computes once: the
 *    second site is rewritten to a `loadLocal` copy of the first's
 *    destination. Operand identity is tracked by value number —
 *    constants canonicalize (two locals bound to the same value are
 *    interchangeable), copies share the source's number, every other
 *    write mints a fresh one, and a cached entry is used only while its
 *    producer local still carries the recorded number. The table resets
 *    at `if`/`while` boundaries and flows through `blockScope` (a
 *    straight-line continuation), so two sites CSE only when they sit in
 *    one region — mirrored from coalesce.ts's law of touching non-heap
 *    values only. Integer division/remainder take part: with identical
 *    operands the second site is unreachable whenever the first traps
 *    (the trap ends the run), so the rewrite is exact including the trap
 *    law.
 *
 * What this pass deliberately does NOT do in v1:
 * - No GENERAL dead-code elimination. A fold or a CSE rewrite orphans its
 *   operands' producers, and those specific bindings are cleaned up — the
 *   bounded, seeded sweep strength.ts's own post-pass DCE established
 *   (cleanupOrphans below: write-once `const`/`loadLocal`/`storeLocal`
 *   producers of non-heap scalars whose read count fell to zero, cascading
 *   through their operands; everything removed is pure scalar computation,
 *   so the balance verifier re-checks the module after it for free). What
 *   stays out of scope is a function-wide DCE: dead code the pass did not
 *   create is left alone. The alternative — leaving the pass's own orphans
 *   in place — was measured and rejected: the emitter has no general
 *   dead-store elimination (its cleanup plan folds ADJACENT
 *   producer/consumer pairs only; its reachability walk drops dead
 *   functions, not dead instructions), so the claim "emit-time
 *   tree-shaking handles residual dead code" is FALSE at the instruction
 *   level and is not made anywhere; the orphaned pairs lingered in the
 *   wasm of every folded loop (four dead stores per iteration in the
 *   `360.0 * pi() / 180.0` shape) and broke the coalesce/inline-access
 *   exact-shape pins downstream.
 * - No branch elimination, no interprocedural purity, no SIMD folding.
 *   An `if` whose condition folded to a constant keeps both arms (an
 *   arm's calls may have effects this pass cannot see).
 *
 * Determinism: the walk is a pure function of the IR, driven by an
 * explicit frame stack (the rc.ts WalkFrame pattern — lowered match arms
 * nest one `if` per arm and the recursive form throws RangeError past
 * ~6500 of them), so same input, same module, every run.
 */

import { IrFunc, IrInstr, IrModule, isOverflowCheckedBinop, NarrowLaw } from "./ir.js";
import { collectWrites, walkInstrs, writerOf } from "./irwalk.js";
import { WasmVal } from "./types.js";

/** One foldable scalar constant, mirroring the emitted wasm value exactly. */
interface ConstVal {
  /** The wasm width the value rides. */
  wasm: Exclude<WasmVal, "v128">;
  /** i32: int32 number; i64: int64 bigint; f32/f64: the exact JS double. */
  v: number | bigint;
}

/** The pass's rewrite counts, for the tests. */
export interface ConstPropResult {
  /** Operations replaced by a folded constant. */
  folded: number;
  /** Redundant computations rewritten to a copy of the first. */
  cse: number;
  /**
   * Constant-table entries COPIED at control-flow splits and joins. The
   * tables are shared copy-on-write across arms (the Layer below), so the
   * arm splits — the `if`/`switch` walks whose per-arm clones the survey
   * flagged — copy none, whatever the arm count; the counter exists so a
   * regression back to per-arm cloning is a visible, pinnable number
   * instead of a silent wall change (the arm-count sharing pin reads it).
   * The one deliberate copy the law keeps, the blockScope multi-exit
   * snapshot's own-delta copy (childFrozen), lands here too — never
   * proportional to an arm count, never hidden.
   */
  clonedEntries: number;
  /**
   * The OIR engine's conversion split (oir/constprop.ts), present only
   * when the step ran under `optPipeline: "oir"`: the functions whose
   * conversion succeeded and the ones that bailed to this pass's own
   * treatment, with the per-reason bail tally (reason code -> function
   * count — the census law: a shrinking bail set must not hide inside
   * one aggregate number). The differential gate's census reads it.
   */
  oirFuncs?: number;
  bailedFuncs?: number;
  bailReasons?: Record<string, number>;
}

/**
 * An operand's identity for GVN: a canonical constant key (`i32:7`, a
 * bit-exact float text), a fresh token (a positive number — an opaque
 * value), or a computation's interned identity (a negative number — the
 * GVN intern in propagateFunc). The three spaces cannot collide (string,
 * positive, negative), so `===` is the identity test everywhere.
 */
type VNum = string | number;

/**
 * The constant table's entry cap (see the clone-site comment at the `if`
 * case): past this many tracked locals the walk forgets everything, which
 * is sound at any point. 512 is far above any straight-line region's live
 * scalar count and keeps a lowered 20000-arm match's clones bounded.
 */
const BLOCKING_TABLE_CAP = 512;

/**
 * The resolution cache's write bound: how many of the layers a walk passed
 * through (nearest the query first) receive the answer's pin. A pin is a
 * pure memo — it can only short-circuit a later identical lookup, never
 * change an answer (law 3) — so any subset of pins preserves the pass's
 * output exactly, and the bound exists for the allocator: an unbounded
 * resolution writes one Map entry per layer walked, and a lowered
 * 20000-arm match walks ~34 layers per resolution (~8M pin entries per
 * compile, measured), nearly all of which no reader ever hits (the next
 * arm's walk pins its own nearest layers and the fresh near-query layers
 * are where the hits land). Keeping the nearest layers pins exactly where
 * the future reads are: siblings of the querying frame and the merge jobs
 * read through the layers closest to it, so the repeat-read O(1) law
 * holds at the shallow end and only the never-hit deep tail entries are
 * gone.
 */
const RESOLUTION_PIN_LAYERS = 4;

let tokenCounter = 0;

/**
 * A fresh, never-again-minted value number for an opaque value. Plain
 * numbers: the binder mints one per kill (every writer-only instruction),
 * so the allocation-free number keeps the per-instruction cost down (a
 * constant's canonical identity is a string and a computation's is a
 * negative number — see the GVN intern in propagateFunc — so the positive
 * space never collides with either).
 */
function freshToken(): VNum {
  tokenCounter += 1;
  return tokenCounter;
}

/** Bit-exact key of a double (distinguishes -0.0 and NaN payloads). */
function floatKey(v: number): string {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, v);
  return buf.getBigUint64(0).toString(16);
}

/** Canonical key of a constant: bit-exact across widths. */
function constKey(c: ConstVal): string {
  if (c.wasm === "i64") return `i64:${c.v}`;
  if (c.wasm === "i32") return `i32:${c.v}`;
  return `${c.wasm}:${floatKey(c.v as number)}`;
}

const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

function isFiniteNum(v: number | bigint): boolean {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Truncating saturation of a finite double into [-2^31, 2^31-1] — the
 * emitter's trunc_sat twin for a finite operand (NaN never reaches here).
 */
/**
 * The narrow-result reduction over a folded i32 value — the exact mirror of
 * emitNarrowReduction: an unsigned narrow masks its low bits, a signed one
 * sign-extends from its width.
 */
/** The memo key of a narrow law: `0` when absent, else `8u`/`16u`/`8s`/`16s`. */
function maskKey(law: NarrowLaw | undefined): string {
  if (law === undefined) return "0";
  return `${law.bits}${law.signed ? "s" : "u"}`;
}

function narrowReduce(r: number, law: NarrowLaw): number {
  if (!law.signed) return law.bits === 8 ? r & 255 : r & 65535;
  const shift = 32 - law.bits;
  return (r << shift) >> shift;
}

function truncSatI32(v: number): number {
  const t = Math.trunc(v);
  if (t > I32_MAX) return I32_MAX;
  if (t < I32_MIN) return I32_MIN;
  return t;
}

/**
 * The float->u32 saturating truncation, stored as the word's signed i32
 * reading (the canonical u32 local value): NaN -> 0, everything below zero
 * clamps at 0, everything at or above 2^32 clamps at 4294967295 (stored as
 * the negative half its bit pattern reads). The exact double integers in
 * 0..2^32 land unchanged — the law wasm's `i32.trunc_sat_*_u` gives.
 */
function truncSatU32(v: number): number {
  const t = Math.trunc(v);
  const c = t < 0 ? 0 : t > 4294967295 ? 4294967295 : t;
  return c > I32_MAX ? c - 4294967296 : c;
}

/** The float->narrow saturations, one row per narrow domain (the byte clamp
 * law generalized): NaN never reaches here (the caller refuses it). */
function truncSatI8(v: number): number {
  const t = Math.trunc(v);
  return t < -128 ? -128 : t > 127 ? 127 : t;
}

function truncSatI16(v: number): number {
  const t = Math.trunc(v);
  return t < -32768 ? -32768 : t > 32767 ? 32767 : t;
}

function truncSatU16(v: number): number {
  const t = Math.trunc(v);
  return t < 0 ? 0 : t > 65535 ? 65535 : t;
}

/** The float->u64 saturation: 0..2^64-1 stored as the word's signed i64
 * reading (the fold's i64 convention), NaN never reaches here. The upper
 * bound compares against 2^64 itself (the double above every u64): every
 * finite double below it is an exact integer, so BigInt is exact. */
function truncSatU64(v: number): bigint {
  const t = Math.trunc(v);
  const c = t < 0 ? 0n : t >= 18446744073709551616.0 ? 18446744073709551615n : BigInt(t);
  return BigInt.asIntN(64, c);
}

/** The signed narrow reduction of a folded i32 word (the emitter's
 * shl/shr_s pair): the low bits' pattern, sign-extended. */
function reduceSignedNarrow(r: number, bits: 8 | 16): number {
  const shift = 32 - bits;
  return (r << shift) >> shift;
}

/** The same into the i64 range, on exact integer-valued doubles via BigInt. */
function truncSatI64(v: number): bigint {
  const t = Math.trunc(v);
  if (t > 0x7fffffffffffffff) return I64_MAX;
  if (t < -0x8000000000000000) return I64_MIN;
  return BigInt(t);
}

/** Round-half-to-even (the wasm `nearest` instruction, not Math.round). */
function nearestEven(v: number): number {
  if (!Number.isFinite(v) || Number.isInteger(v)) return v;
  const r = Math.floor(Math.abs(v));
  const frac = Math.abs(v) - r; // exact: the difference of two near integers
  let n = r;
  if (frac > 0.5) n = r + 1;
  else if (frac === 0.5 && r % 2 === 1) n = r + 1;
  return v < 0 ? -n : n;
}

/** i32 rotate left on the 32-bit pattern. */
function rotl32(a: number, b: number): number {
  const shift = b & 31;
  if (shift === 0) return a | 0;
  const ua = a >>> 0;
  return ((ua << shift) | (ua >>> (32 - shift))) | 0;
}

function rotr32(a: number, b: number): number {
  const shift = b & 31;
  if (shift === 0) return a | 0;
  const ua = a >>> 0;
  return ((ua >>> shift) | (ua << (32 - shift))) | 0;
}

function rotl64(a: bigint, b: bigint): bigint {
  const shift = Number(b & 63n);
  if (shift === 0) return BigInt.asIntN(64, a);
  const ua = BigInt.asUintN(64, a);
  return BigInt.asIntN(64, (ua << BigInt(shift)) | (ua >> BigInt(64 - shift)));
}

function rotr64(a: bigint, b: bigint): bigint {
  const shift = Number(b & 63n);
  if (shift === 0) return BigInt.asIntN(64, a);
  const ua = BigInt.asUintN(64, a);
  return BigInt.asIntN(64, (ua >> BigInt(shift)) | (ua << BigInt(64 - shift)));
}

/**
 * The exact fold of one scalar binop over two known constants, or
 * undefined when the operation must keep the instruction: a trap shape
 * (integer division by zero, `MIN / -1`), a non-finite operand or result
 * for a float operation, or an operator/width pair the fold does not
 * know. Every answered value is bit-exact against the emitted wasm
 * instruction (see the pass header's laws).
 */
function foldBinop(op: string, wasm: WasmVal, mask: NarrowLaw | undefined, a: ConstVal, b: ConstVal): ConstVal | undefined {
  if (wasm === "i32") {
    // i32 covers i32, bool, byte and char arithmetic; `mask` marks a byte
    // result, which folds to its masked value.
    const x = a.v as number;
    const y = b.v as number;
    let r: number;
    switch (op) {
      case "add": r = (x + y) | 0; break;
      case "sub": r = (x - y) | 0; break;
      case "mul": r = Math.imul(x, y); break;
      case "div":
        if (y === 0 || (x === I32_MIN && y === -1)) return undefined; // traps: keep the site
        r = (x / y) | 0;
        break;
      case "rem":
        if (y === 0) return undefined; // traps: keep the site (MIN % -1 = 0 folds)
        r = x % y;
        break;
      case "udiv": {
        const uy = y >>> 0;
        if (uy === 0) return undefined; // traps: keep the site
        r = ((x >>> 0) / uy) | 0;
        break;
      }
      case "urem": {
        const uy = y >>> 0;
        if (uy === 0) return undefined; // traps: keep the site
        r = ((x >>> 0) % uy) | 0;
        break;
      }
      case "rotl": r = rotl32(x, y); break;
      case "rotr": r = rotr32(x, y); break;
      case "and": r = x & y; break;
      case "or": r = x | y; break;
      case "xor": r = x ^ y; break;
      case "shl": r = x << y; break;
      case "shr_s": r = x >> y; break;
      case "shr_u": r = x >>> y; break;
      case "eq": return { wasm: "i32", v: x === y ? 1 : 0 };
      case "ne": return { wasm: "i32", v: x !== y ? 1 : 0 };
      case "lt": return { wasm: "i32", v: x < y ? 1 : 0 };
      case "le": return { wasm: "i32", v: x <= y ? 1 : 0 };
      case "gt": return { wasm: "i32", v: x > y ? 1 : 0 };
      case "ge": return { wasm: "i32", v: x >= y ? 1 : 0 };
      // The unsigned ordering views (ult/ule/ugt/uge methods): the operands
      // read as bit patterns (the `>>> 0` view), the answer is the 0/1 the
      // wasm comparison instruction produces.
      case "lt_u": return { wasm: "i32", v: (x >>> 0) < (y >>> 0) ? 1 : 0 };
      case "le_u": return { wasm: "i32", v: (x >>> 0) <= (y >>> 0) ? 1 : 0 };
      case "gt_u": return { wasm: "i32", v: (x >>> 0) > (y >>> 0) ? 1 : 0 };
      case "ge_u": return { wasm: "i32", v: (x >>> 0) >= (y >>> 0) ? 1 : 0 };
      // fmin/fmax/copysign are float-only; never emitted on i32.
      default: return undefined;
    }
    if (mask) r = narrowReduce(r, mask);
    return { wasm: "i32", v: r };
  }
  if (wasm === "i64") {
    const x = BigInt.asIntN(64, a.v as bigint);
    const y = BigInt.asIntN(64, b.v as bigint);
    let r: bigint;
    switch (op) {
      case "add": r = BigInt.asIntN(64, x + y); break;
      case "sub": r = BigInt.asIntN(64, x - y); break;
      case "mul": r = BigInt.asIntN(64, x * y); break;
      case "div":
        if (y === 0n || (x === I64_MIN && y === -1n)) return undefined; // traps: keep the site
        r = x / y;
        break;
      case "rem":
        if (y === 0n) return undefined; // traps: keep the site (MIN % -1 = 0n folds)
        r = x % y;
        break;
      case "udiv": {
        const uy = BigInt.asUintN(64, y);
        if (uy === 0n) return undefined; // traps: keep the site
        r = BigInt.asIntN(64, BigInt.asUintN(64, x) / uy);
        break;
      }
      case "urem": {
        const uy = BigInt.asUintN(64, y);
        if (uy === 0n) return undefined; // traps: keep the site
        r = BigInt.asIntN(64, BigInt.asUintN(64, x) % uy);
        break;
      }
      case "rotl": r = rotl64(x, y); break;
      case "rotr": r = rotr64(x, y); break;
      case "and": r = x & y; break;
      case "or": r = x | y; break;
      case "xor": r = x ^ y; break;
      case "shl": r = BigInt.asIntN(64, x << (y & 63n)); break;
      case "shr_s": r = x >> (y & 63n); break;
      case "shr_u": r = BigInt.asIntN(64, BigInt.asUintN(64, x) >> (y & 63n)); break;
      case "eq": return { wasm: "i32", v: x === y ? 1 : 0 };
      case "ne": return { wasm: "i32", v: x !== y ? 1 : 0 };
      case "lt": return { wasm: "i32", v: x < y ? 1 : 0 };
      case "le": return { wasm: "i32", v: x <= y ? 1 : 0 };
      case "gt": return { wasm: "i32", v: x > y ? 1 : 0 };
      case "ge": return { wasm: "i32", v: x >= y ? 1 : 0 };
      // The unsigned ordering views over 64-bit bit patterns.
      case "lt_u": return { wasm: "i32", v: BigInt.asUintN(64, x) < BigInt.asUintN(64, y) ? 1 : 0 };
      case "le_u": return { wasm: "i32", v: BigInt.asUintN(64, x) <= BigInt.asUintN(64, y) ? 1 : 0 };
      case "gt_u": return { wasm: "i32", v: BigInt.asUintN(64, x) > BigInt.asUintN(64, y) ? 1 : 0 };
      case "ge_u": return { wasm: "i32", v: BigInt.asUintN(64, x) >= BigInt.asUintN(64, y) ? 1 : 0 };
      default: return undefined;
    }
    return { wasm: "i64", v: r };
  }
  if (wasm === "f64" || wasm === "f32") {
    const x = a.v as number;
    const y = b.v as number;
    // The float law: finite operands and finite results fold; a
    // comparison is exact for any known operands (its answer is a 0/1).
    switch (op) {
      case "eq": return { wasm: "i32", v: x === y ? 1 : 0 };
      case "ne": return { wasm: "i32", v: x !== y ? 1 : 0 };
      case "lt": return { wasm: "i32", v: x < y ? 1 : 0 };
      case "le": return { wasm: "i32", v: x <= y ? 1 : 0 };
      case "gt": return { wasm: "i32", v: x > y ? 1 : 0 };
      case "ge": return { wasm: "i32", v: x >= y ? 1 : 0 };
      default: break;
    }
    if (!isFiniteNum(x) || !isFiniteNum(y)) return undefined;
    let r: number;
    switch (op) {
      case "add": r = x + y; break;
      case "sub": r = x - y; break;
      case "mul": r = x * y; break;
      case "div": r = x / y; break; // no trap: a non-finite answer is refused below
      // The wasm zero law is Math.min/max's own (fmin(+0,-0) = -0,
      // fmax(+0,-0) = +0); NaN operands never reach here.
      case "fmin": r = Math.min(x, y); break;
      case "fmax": r = Math.max(x, y); break;
      case "copysign": r = y < 0 || (y === 0 && floatKey(y) === floatKey(-0)) ? -Math.abs(x) : Math.abs(x); break;
      default: return undefined; // rem and the shifts are never emitted on floats
    }
    if (!Number.isFinite(r)) return undefined; // NaN/+-Infinity results keep the instruction
    if (wasm === "f32") r = Math.fround(r);
    return { wasm, v: r };
  }
  return undefined;
}

/**
 * The exact fold of one scalar unop over a known constant, or undefined
 * when the instruction must stay (the same laws as foldBinop).
 */
function foldUnop(op: string, wasm: WasmVal, mask: NarrowLaw | undefined, a: ConstVal): ConstVal | undefined {
  if (wasm === "i32") {
    const x = a.v as number;
    let r: number;
    switch (op) {
      case "not": r = x === 0 ? 1 : 0; break; // boolean complement
      case "neg": r = (0 - x) | 0; break;
      case "clz": {
        r = x === 0 ? 32 : Math.clz32(x); // Math.clz32 reads the uint32 pattern
        break;
      }
      case "ctz": {
        // The isolation trick is modular: the isolated bit's int32 is
        // negative for the high bit, and Math.clz32 reads it back unsigned.
        r = x === 0 ? 32 : 31 - Math.clz32(x & -x);
        break;
      }
      case "popcnt": {
        r = (x >>> 0).toString(2).replace(/0/g, "").length;
        break;
      }
      default: return undefined; // the float intrinsics never ride i32
    }
    if (mask) r = narrowReduce(r, mask);
    return { wasm: "i32", v: r };
  }
  if (wasm === "i64") {
    const x = BigInt.asIntN(64, a.v as bigint);
    let r: bigint;
    switch (op) {
      case "neg": r = BigInt.asIntN(64, -x); break;
      case "clz": {
        const ux = BigInt.asUintN(64, x);
        r = ux === 0n ? 64n : BigInt(64 - ux.toString(2).length);
        break;
      }
      case "ctz": {
        const ux = BigInt.asUintN(64, x);
        r = ux === 0n ? 64n : BigInt((ux & -ux).toString(2).length - 1);
        break;
      }
      case "popcnt": {
        r = BigInt(BigInt.asUintN(64, x).toString(2).replace(/0/g, "").length);
        break;
      }
      default: return undefined;
    }
    return { wasm: "i64", v: r };
  }
  if (wasm === "f64" || wasm === "f32") {
    const x = a.v as number;
    if (!isFiniteNum(x)) return undefined; // NaN/Infinity operands keep the instruction
    let r: number;
    switch (op) {
      case "neg": r = -x; break; // the sign flip is exact, -0.0 included
      case "abs": r = Math.abs(x); break;
      case "floor": r = Math.floor(x); break;
      case "ceil": r = Math.ceil(x); break;
      case "trunc": r = Math.trunc(x); break;
      case "nearest": r = nearestEven(x); break;
      case "sqrt":
        r = Math.sqrt(x);
        if (!Number.isFinite(r)) return undefined; // sqrt of a negative: keep the instruction
        break;
      default: return undefined; // not is boolean-only (i32)
    }
    if (!Number.isFinite(r)) return undefined;
    if (wasm === "f32") r = Math.fround(r);
    return { wasm, v: r };
  }
  return undefined;
}

/**
 * The exact fold of one cast (`expr as T`) over a known constant, or
 * undefined when the instruction must stay. Mirrors the emitter's
 * convert table: sign/zero extension, wrap, trunc_sat float->int,
 * saturating float->byte, unsigned byte->float, bit-preserving
 * promote/demote. Identity pairs (byte->i32, char->i32, byte->char,
 * i32->i32) emit no opcode and keep the instruction.
 */
function foldConvert(fromName: string, toName: string, a: ConstVal): ConstVal | undefined {
  switch (fromName) {
    case "i32": {
      const x = a.v as number;
      switch (toName) {
        case "i64": return { wasm: "i64", v: BigInt(x) };
        case "f32": return { wasm: "f32", v: Math.fround(x) };
        case "f64": return { wasm: "f64", v: x };
        case "byte": return { wasm: "i32", v: x & 255 };
        // i32 -> u32 is the bit-pattern wrap: the word is the value.
        case "u32": return { wasm: "i32", v: x };
        case "u64": return { wasm: "i64", v: BigInt(x) }; // the sign-extended pattern
        case "u16": return { wasm: "i32", v: x & 65535 };
        case "i8": return { wasm: "i32", v: reduceSignedNarrow(x, 8) };
        case "i16": return { wasm: "i32", v: reduceSignedNarrow(x, 16) };
        default: return undefined;
      }
    }
    case "i64": {
      const x = BigInt.asIntN(64, a.v as bigint);
      switch (toName) {
        case "i32": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) };
        case "f32": return { wasm: "f32", v: Math.fround(Number(x)) };
        case "f64": return { wasm: "f64", v: Number(x) };
        case "byte": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) & 255 };
        case "u32": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) }; // the low 32 bits
        case "u64": return { wasm: "i64", v: x }; // the same bits, read unsigned
        case "u16": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) & 65535 };
        case "i8": return { wasm: "i32", v: reduceSignedNarrow(Number(BigInt.asIntN(32, x)), 8) };
        case "i16": return { wasm: "i32", v: reduceSignedNarrow(Number(BigInt.asIntN(32, x)), 16) };
        default: return undefined;
      }
    }
    case "f32":
    case "f64": {
      const x = a.v as number;
      if (!isFiniteNum(x)) return undefined; // NaN/Infinity operands keep the cast
      switch (toName) {
        case "f64": return fromName === "f64" ? undefined : { wasm: "f64", v: x };
        case "f32": return fromName === "f32" ? undefined : { wasm: "f32", v: Math.fround(x) };
        case "i32": return { wasm: "i32", v: truncSatI32(x) };
        case "i64": return { wasm: "i64", v: truncSatI64(x) };
        case "u32": return { wasm: "i32", v: truncSatU32(x) };
        case "u64": return { wasm: "i64", v: truncSatU64(x) };
        case "u16": return { wasm: "i32", v: truncSatU16(x) };
        case "i8": return { wasm: "i32", v: truncSatI8(x) };
        case "i16": return { wasm: "i32", v: truncSatI16(x) };
        case "byte": {
          const t = truncSatI32(x);
          return { wasm: "i32", v: t < 0 ? 0 : t > 255 ? 255 : t };
        }
        default: return undefined;
      }
    }
    case "byte": {
      const x = a.v as number; // already 0..255
      switch (toName) {
        case "i64": return { wasm: "i64", v: BigInt(x) }; // zero-extend
        case "u64": return { wasm: "i64", v: BigInt(x) }; // the same zero-extend
        case "f32": return { wasm: "f32", v: Math.fround(x) }; // unsigned
        case "f64": return { wasm: "f64", v: x }; // unsigned
        case "u32": return { wasm: "i32", v: x }; // zero-extend: already the value
        case "u16": return { wasm: "i32", v: x }; // the same identity
        case "i16": return { wasm: "i32", v: x }; // the same identity
        case "i8": return { wasm: "i32", v: reduceSignedNarrow(x, 8) }; // byte 255 wraps to i8 -1
        default: return undefined;
      }
    }
    case "u32": {
      const x = a.v as number; // the word's signed i32 reading
      switch (toName) {
        case "i64": return { wasm: "i64", v: BigInt(x >>> 0) }; // ZERO-extend: 4294967295 stays itself
        case "u64": return { wasm: "i64", v: BigInt(x >>> 0) }; // the same zero-extend
        case "f32": return { wasm: "f32", v: Math.fround(x >>> 0) }; // unsigned read
        case "f64": return { wasm: "f64", v: x >>> 0 }; // unsigned read
        case "byte": return { wasm: "i32", v: x & 255 };
        case "u16": return { wasm: "i32", v: x & 65535 };
        case "i8": return { wasm: "i32", v: reduceSignedNarrow(x, 8) };
        case "i16": return { wasm: "i32", v: reduceSignedNarrow(x, 16) };
        default: return undefined; // u32 -> i32 is the identity
      }
    }
    case "u16": {
      const x = a.v as number; // 0..65535
      switch (toName) {
        case "i64": return { wasm: "i64", v: BigInt(x) }; // zero-extend
        case "u64": return { wasm: "i64", v: BigInt(x) }; // the same zero-extend
        case "f32": return { wasm: "f32", v: Math.fround(x) }; // the unsigned read
        case "f64": return { wasm: "f64", v: x };
        case "byte": return { wasm: "i32", v: x & 255 };
        case "i8": return { wasm: "i32", v: reduceSignedNarrow(x, 8) }; // 65535 wraps to i8 -1
        case "i16": return { wasm: "i32", v: reduceSignedNarrow(x, 16) }; // 40000 wraps to i16 -25536
        default: return undefined; // u16 -> i32/u32 are the identities
      }
    }
    case "u64": {
      const x = BigInt.asIntN(64, a.v as bigint); // the word's signed i64 reading
      switch (toName) {
        case "i64": return { wasm: "i64", v: x }; // the identity: same bits, read signed
        case "i32": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) }; // the wrap
        case "u32": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) }; // the low 32 bits
        case "f32": return { wasm: "f32", v: Math.fround(Number(BigInt.asUintN(64, x))) }; // the UNSIGNED read
        case "f64": return { wasm: "f64", v: Number(BigInt.asUintN(64, x)) };
        case "byte": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) & 255 };
        case "u16": return { wasm: "i32", v: Number(BigInt.asIntN(32, x)) & 65535 };
        case "i8": return { wasm: "i32", v: reduceSignedNarrow(Number(BigInt.asIntN(32, x)), 8) };
        case "i16": return { wasm: "i32", v: reduceSignedNarrow(Number(BigInt.asIntN(32, x)), 16) };
        default: return undefined;
      }
    }
    case "i8":
    case "i16": {
      const x = a.v as number; // the canonical sign-extended reading
      const bits: 8 | 16 = fromName === "i8" ? 8 : 16;
      switch (toName) {
        case "i64": return { wasm: "i64", v: BigInt(x) }; // the SIGN-extended value
        case "u64": return { wasm: "i64", v: BigInt(x) }; // the sign-extended word, read unsigned
        case "f32": return { wasm: "f32", v: Math.fround(x) }; // the signed read
        case "f64": return { wasm: "f64", v: x };
        case "byte": return { wasm: "i32", v: x & 255 }; // i8 -1 wraps to byte 255
        case "u16": return { wasm: "i32", v: bits === 8 ? x & 65535 : x & 65535 }; // i8 -1 -> 65535; i16 -1 -> 65535
        case "u32": return { wasm: "i32", v: x }; // the two's-complement pattern IS the u32 value
        case "i8": return bits === 16 ? { wasm: "i32", v: reduceSignedNarrow(x, 8) } : undefined;
        case "i16": return bits === 8 ? { wasm: "i32", v: reduceSignedNarrow(x, 16) } : undefined;
        default: return undefined; // i8 -> i16/i32 and i16 -> i32 are the identities
      }
    }
    case "char": {
      const x = a.v as number;
      switch (toName) {
        case "byte": return { wasm: "i32", v: x & 255 };
        default: return undefined; // char -> i32 is the identity
      }
    }
    default: return undefined;
  }
}

/** The exact fold of one `convertInt` (the shift-count width changer). */
function foldConvertInt(to: string, a: ConstVal): ConstVal | undefined {
  if (to === "i64") return { wasm: "i64", v: BigInt((a.v as number) >>> 0) }; // zero-extend
  if (to === "i32") return { wasm: "i32", v: Number(BigInt.asIntN(32, a.v as bigint)) }; // wrap
  return undefined;
}

/** The exact fold of one bit reinterpretation (f64<->i64, f32<->i32). */
function foldReinterpret(wasm: WasmVal, a: ConstVal): ConstVal | undefined {
  if (wasm === "f64") {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setFloat64(0, a.v as number, true);
    return { wasm: "i64", v: buf.getBigInt64(0, true) };
  }
  if (wasm === "i64") {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setBigInt64(0, BigInt.asIntN(64, a.v as bigint), true);
    return { wasm: "f64", v: buf.getFloat64(0, true) };
  }
  if (wasm === "f32") {
    const buf = new DataView(new ArrayBuffer(4));
    buf.setFloat32(0, a.v as number, true);
    return { wasm: "i32", v: buf.getInt32(0, true) };
  }
  if (wasm === "i32") {
    const buf = new DataView(new ArrayBuffer(4));
    buf.setInt32(0, a.v as number, true);
    return { wasm: "f32", v: Math.fround(buf.getFloat32(0, true)) };
  }
  return undefined;
}

/**
 * Whether `instrs` contains a `leaveBlock` that exits THE region these
 * instructions belong to — one not nested inside an inner `blockScope`
 * (a nested region's exits are its own; `if`/`while` nesting does not
 * bind the branch anywhere).
 */
function hasDirectLeaveBlock(instrs: IrInstr[]): boolean {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "leaveBlock") return true;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") continue; // its exits are its own
    }
  }
  return false;
}

/** Model the emitted value of one `const` instruction. */function boundConst(wasm: WasmVal, value: number | bigint): ConstVal | undefined {
  if (wasm === "i32") {
    const v = value as number;
    return Number.isInteger(v) ? { wasm: "i32", v: v | 0 } : undefined;
  }
  if (wasm === "i64") {
    // The lowerer spells small i64 constants as plain numbers; normalize
    // both spellings at this single entry point so every fold input is a
    // proper int64 bigint.
    const v = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
    return { wasm: "i64", v: BigInt.asIntN(64, v) };
  }
  if (wasm === "f32") {
    return { wasm: "f32", v: Math.fround(value as number) }; // the emitted f32 is the rounded value
  }
  if (wasm === "f64") {
    return { wasm: "f64", v: value as number };
  }
  return undefined; // v128 has no const instruction
}


/** The reinterpret result width: the source type's twin (f64<->i64, f32<->i32). */
function twinOf(wasm: WasmVal): WasmVal {
  switch (wasm) {
    case "f64":
      return "i64";
    case "i64":
      return "f64";
    case "f32":
      return "i32";
    default:
      return "f32";
  }
}

/**
 * One copy-on-write layer of the pass's constant tables — the arm views,
 * the fresh `while` tables, and the walk's root all share this shape.
 *
 * A layer NAMES the tables it inherited (`base`) and records only its OWN
 * writes: `binding` overrides base entries or adds brand-new ones,
 * `killed` drops base entries, `consts` registers the constants the layer
 * bound. A read resolves own maps first, then the base chain. This is
 * what makes an arm split O(1): the split hands the arm a layer whose
 * base is the parent's tables, no entry copied.
 *
 * The sharing law that keeps this exact (each clause is load-bearing):
 *
 * 1. A layer's maps are written only by that layer's own operations, or
 *    by a merge job whose target is that layer. A merge runs strictly
 *    after every layer BELOW it in the base chain has completed — the
 *    explicit stack pops the arms before it pops the join — so no live
 *    reader of the base chain exists while the merge writes it. A frame
 *    writes its own tables only while it is the active walker (nothing
 *    below it is alive). Hence every layer's base chain is frozen for as
 *    long as any reader can look through it.
 *
 * 2. A merge that changes the parent's tables reads the arms' exit tables
 *    while doing so, and the arms' chains pass through the parent's maps.
 *    The merge's decisions therefore never re-read a key it has already
 *    changed: each phase iterates one side's delta keys, the deltas are
 *    key-disjoint (a Map), and the guard reads use the other side's or
 *    the parent's value for keys the merge has not touched. A re-decided
 *    key would read the pre-merge value, exactly like the old full-table
 *    clone read it.
 *
 * 3. `vcache`/`ccache` memoize answers resolved through the base chain,
 *    and a resolution pins its answer at up to RESOLUTION_PIN_LAYERS of
 *    the layers it passed through, nearest the query first, so a deep
 *    frame's read of a root-bound local costs O(1) after the first among
 *    the frames that share its nearest ancestors — where every live
 *    repeat read lives (sibling arms and the merge jobs read through the
 *    querying frame's own base). A cache entry describes the BASE chain
 *    only — own `binding`/`killed`/`consts` shadow it on every read —
 *    and base chains are frozen while readers live (law 1), so entries
 *    never go stale for a live reader; a pin is a pure memo, so bounding
 *    how many layers receive one changes only the walk cost of a repeat
 *    read, never an answer. Skipped merge kills pin the proof (the
 *    parent never held the local) into the parent's cache, which is what
 *    keeps the per-arm bind classification O(1) down a long match chain.
 *
 * 4. `size` is the EXACT count of effectively-bound locals of this layer
 *    (the cap-clear law reads it). It starts at the base's count and is
 *    adjusted by every own write; the cap-clear itself forgets the base
 *    and everything own, in O(1), exactly where the flat-table walk
 *    cleared its over-cap table.
 *
 * 5. Two absence proofs never need a walk. A local that never carried a
 *    value number anywhere in the function (`everBound` lacks it —
 *    `set`/`mint` record every first binding, and every kill names a
 *    held local) is bound on no layer and killed on none, so
 *    `resolveLocal` answers undefined in O(1). A numeric vnum (a fresh
 *    token or a computation identity) names a constant on no layer, be-
 *    cause constants register only under a const identity's canonical
 *    string key and every consts writer carries that key (see
 *    `constGet`), so `constGet` answers undefined in O(1). Without the
 *    two guards each first query of a per-arm temp or token walked the
 *    whole chain, and a lowered match's chain depth is its arm index —
 *    the pass's quadratic term. Both guards answer what the walk would
 *    have answered, so the bytes are the walk's bytes.
 */
class Layer {
  /** The tables this layer reads through, or null at a fresh root. */
  base: Layer | null;
  /** Own effective bindings (overrides and brand-new ones). */
  binding: Map<number, VNum> | null;
  /** Own effective kills of base entries. */
  killed: Set<number> | null;
  /**
   * Own bindings that ADDED a tracked local — the base chain lacked them.
   * The joins read this to skip (and cache the proof of) killing locals
   * the parent never held, without walking the parent's tables.
   */
  fresh: Set<number> | null;
  /** Own constant registrations. */
  consts: Map<VNum, ConstVal> | null;
  /** Memoized base-chain value numbers (null = unbound below). Lazy. */
  vcache: Map<number, VNum | null> | null;
  /** Memoized base-chain constants (null = absent below). Lazy. */
  ccache: Map<VNum, ConstVal | null> | null;
  /** The exact count of effectively-bound locals (see law 4). */
  size: number;
  /**
   * The function-wide set of locals that have ever carried a value number
   * (propagateFunc's `everBound`), shared by every layer of one function's
   * chain. `set`/`mint` record every first binding there, so a local the
   * set lacks is bound on NO layer anywhere — the O(1) absence proof
   * `resolveLocal`'s guard reads (law 5).
   */
  boundLocals: Set<number> | null;

  private constructor(base: Layer | null, boundLocals: Set<number> | null) {
    this.base = base;
    this.binding = null;
    this.killed = null;
    this.fresh = null;
    this.consts = null;
    this.vcache = null;
    this.ccache = null;
    this.size = base !== null ? base.size : 0;
    this.boundLocals = boundLocals;
  }

  /** A fresh root: nothing bound, nothing inherited (a `while` region, a
   * cleared layer, the walk's entry frame). The root carries the
   * function's ever-bound set; every descendant inherits it unchanged. */
  static root(boundLocals: Set<number>): Layer {
    return new Layer(null, boundLocals);
  }

  /**
   * An arm view of these tables: O(1), nothing copied. The child reads
   * this layer's maps through its base chain; this layer stays suspended
   * until the child's subtree has merged (law 1), so the shared maps are
   * frozen for exactly as long as the child can read them.
   */
  child(): Layer {
    return new Layer(this, this.boundLocals);
  }

  /**
   * A TRUE snapshot view: the child's base holds COPIES of this layer's
   * own delta, so this layer's later writes are invisible to the child.
   * Only the blockScope clone needs it: the flat walk copied the tables
   * BEFORE the region's post-encounter kill-sets ran, so the region's
   * arms never saw those kill-tokens (an arm read of a region-written
   * local minted its own token, and the join killed it as a
   * disagreement). A live-base child would see the kill-tokens through
   * the base and keep the binding alive at the join — different CSE
   * validity answers, different bytes. The copy is of this layer's own
   * delta only (its inherited state sits in `base`, frozen by law 1), so
   * it stays O(own writes). The copied delta lands in `count.clonedEntries`
   * — the honest cost of this one snapshot shape, never hidden from the
   * counter the sharing pin reads (an arm split hands out `child()` views
   * and copies nothing; this snapshot is the walk's one deliberate copy).
   */
  childFrozen(count: { clonedEntries: number }): Layer {
    const snap = new Layer(this.base, this.boundLocals);
    if (this.binding !== null) {
      snap.binding = new Map(this.binding);
      count.clonedEntries += this.binding.size;
    }
    if (this.killed !== null) {
      snap.killed = new Set(this.killed);
      count.clonedEntries += this.killed.size;
    }
    if (this.consts !== null) {
      snap.consts = new Map(this.consts);
      count.clonedEntries += this.consts.size;
    }
    snap.size = this.size;
    return new Layer(snap, this.boundLocals);
  }

  /**
   * The effective value number of `local`, or undefined when unbound.
   * Never mints — the fold probes read through this and must not grow the
   * tables (the GVN entry point below owns the lazy minting).
   */
  get(local: number): VNum | undefined {
    const binding = this.binding;
    if (binding !== null) {
      const own = binding.get(local);
      if (own !== undefined) return own;
    }
    const killed = this.killed;
    if (killed !== null && killed.has(local)) return undefined;
    const vcache = this.vcache;
    if (vcache !== null) {
      const hit = vcache.get(local);
      if (hit !== undefined) return hit === null ? undefined : hit;
    }
    return this.resolveLocal(local);
  }

  /** Resolve through the base chain, pinning the answer at the nearest
   * layers passed (law 3, bounded by RESOLUTION_PIN_LAYERS). */
  private resolveLocal(local: number): VNum | undefined {
    // Law 5: a local that never carried a value number anywhere in the
    // function is bound on no layer and killed on none (kills only ever
    // name held locals), so the walk below would prove absence the long
    // way — down the whole chain — for the same undefined. The vnumOf
    // mint path's first touch of a fresh temp is that query; the guard
    // gives it O(1). (The lowered match's never-find walks for
    // already-minted temps are a different absence — bound somewhere once,
    // gone now — and still walk; see the everBound-only bound this guard
    // can prove. perfcure3's record carries the numbers.) The set's
    // answer is exact, so the walk is skipped, and with it the pins (a
    // pure memo — law 3).
    const boundLocals = this.boundLocals;
    if (boundLocals !== null && !boundLocals.has(local)) return undefined;
    const passed = scratchLayers();
    let layer = this.base;
    while (layer !== null) {
      const binding = layer.binding;
      if (binding !== null) {
        const own = binding.get(local);
        if (own !== undefined) return pinLocal(passed, local, own);
      }
      const killed = layer.killed;
      if (killed !== null && killed.has(local)) return pinLocal(passed, local, null);
      const vcache = layer.vcache;
      if (vcache !== null) {
        const hit = vcache.get(local);
        if (hit !== undefined) return pinLocal(passed, local, hit);
      }
      passed.push(layer);
      layer = layer.base;
    }
    return pinLocal(passed, local, null);
  }

  /**
   * Bind `local` to `vnum`, registering `c` on the constant side when
   * known. `everBound` is the function-wide set of locals that have ever
   * carried a value number; it lets a never-bound local classify as
   * brand-new in O(1) instead of walking the base chain.
   */
  set(local: number, vnum: VNum, c: ConstVal | undefined, everBound: Set<number>): void {
    const binding = this.binding ?? (this.binding = new Map());
    if (binding.has(local)) {
      binding.set(local, vnum); // rebind: the tracked count is unchanged
    } else {
      const killed = this.killed;
      if (killed !== null && killed.has(local)) {
        // Reviving a killed base entry with a new value number.
        killed.delete(local);
        binding.set(local, vnum);
        this.size += 1;
      } else if (everBound.has(local)) {
        // Bound somewhere before: the base chain may or may not hold it.
        const had = this.get(local) !== undefined;
        binding.set(local, vnum);
        if (had) {
          const fresh = this.fresh;
          if (fresh !== null) fresh.delete(local);
        } else {
          (this.fresh ?? (this.fresh = new Set())).add(local);
          this.size += 1;
        }
      } else {
        everBound.add(local);
        binding.set(local, vnum);
        (this.fresh ?? (this.fresh = new Set())).add(local);
        this.size += 1;
      }
    }
    if (c !== undefined) (this.consts ?? (this.consts = new Map())).set(vnum, c);
  }

  /** The lazy mint of the GVN value number: the caller has already seen
   * `get` answer undefined, so the local is unbound HERE — either a killed
   * base entry (revive, count rises) or unknown everywhere (brand new). */
  mint(local: number, vnum: VNum, everBound: Set<number>): void {
    const killed = this.killed;
    if (killed !== null && killed.has(local)) {
      killed.delete(local);
      (this.binding ?? (this.binding = new Map())).set(local, vnum);
      this.size += 1;
      return;
    }
    (this.binding ?? (this.binding = new Map())).set(local, vnum);
    (this.fresh ?? (this.fresh = new Set())).add(local);
    this.size += 1;
    everBound.add(local);
  }

  /**
   * Kill a local the join KNOWS this layer holds (the arm deltas prove
   * it: the local was inherited and the arm paths do not carry it
   * unchanged). The own-binding cases keep the base entry dead through
   * `killed`; the fresh case never re-exposes anything.
   */
  killBound(local: number): void {
    const binding = this.binding;
    if (binding !== null && binding.has(local)) {
      binding.delete(local);
      if (this.fresh !== null && this.fresh.has(local)) {
        this.fresh.delete(local); // the base lacked it: nothing to keep dead
      } else {
        (this.killed ?? (this.killed = new Set())).add(local); // the base holds it
      }
    } else {
      (this.killed ?? (this.killed = new Set())).add(local);
    }
    this.size -= 1;
  }

  /** The constant a value number carries, or undefined. */
  constGet(vnum: VNum): ConstVal | undefined {
    // Constants register only under a const identity's canonical string
    // key: the `const` bind passes `constKey(c)`, and every other writer
    // (a copy's re-bind, the joins' refreshes) carries that same key
    // because it reads the value through `constGet` — by induction the
    // consts maps hold string keys only. A numeric vnum (a fresh token or
    // a computation identity) can therefore never name a constant on any
    // layer, and the walk below would prove absence the long way — down
    // the whole chain — for the same undefined. On a lowered match that
    // walk is quadratic: each arm's fresh tokens are queried once, at a
    // chain depth that grows with the arm index (a 20000-arm compile
    // measured first-query walks of ~3400 layers apiece riding ~2% of the
    // arms — the pass's single largest cost). Answer directly.
    if (typeof vnum === "number") return undefined;
    const consts = this.consts;
    if (consts !== null) {
      const own = consts.get(vnum);
      if (own !== undefined) return own;
    }
    const ccache = this.ccache;
    if (ccache !== null) {
      const hit = ccache.get(vnum);
      if (hit !== undefined) return hit === null ? undefined : hit;
    }
    return this.resolveConst(vnum);
  }

  /** Register a constant on the constant side (the joins' refreshes). */
  constSet(vnum: VNum, c: ConstVal): void {
    (this.consts ?? (this.consts = new Map())).set(vnum, c);
  }

  /**
   * Pin the proof that these tables' base chain never held `local` — the
   * join's fresh-set skip. The pin sits below the own maps (every read
   * checks `binding`/`killed` first), so any later own write shadows it;
   * and the base chain is frozen for as long as any reader can look
   * through it (law 1), so the pin never goes stale for a live reader.
   */
  pinUnbound(local: number): void {
    (this.vcache ?? (this.vcache = new Map())).set(local, null);
  }

  private resolveConst(vnum: VNum): ConstVal | undefined {
    const passed = scratchLayers();
    let layer = this.base;
    while (layer !== null) {
      const consts = layer.consts;
      if (consts !== null) {
        const own = consts.get(vnum);
        if (own !== undefined) return pinConst(passed, vnum, own);
      }
      const ccache = layer.ccache;
      if (ccache !== null) {
        const hit = ccache.get(vnum);
        if (hit !== undefined) return pinConst(passed, vnum, hit);
      }
      passed.push(layer);
      layer = layer.base;
    }
    return pinConst(passed, vnum, null);
  }

  /** Forget everything: the cap-clear law, O(1). The next read starts
   * from nothing, exactly like the flat walk's cleared tables. */
  forgetAll(): void {
    this.base = null;
    this.binding = null;
    this.killed = null;
    this.fresh = null;
    this.consts = null;
    this.vcache = null;
    this.ccache = null;
    this.size = 0;
  }
}

/** The walks pin answers into the layers they pass; one scratch list
 * serves them (a walk completes before the next begins). */
function scratchLayers(): Layer[] {
  const pool = pinScratch;
  pool.length = 0;
  return pool;
}
const pinScratch: Layer[] = [];

function pinLocal(passed: Layer[], local: number, answer: VNum | null): VNum | undefined {
  // The walk visited the layers nearest the query first, so the bound
  // keeps the shallow pins — the ones the next sibling frame or merge job
  // hits — and drops the deep tail (see RESOLUTION_PIN_LAYERS).
  const bound = passed.length < RESOLUTION_PIN_LAYERS ? passed.length : RESOLUTION_PIN_LAYERS;
  for (let i = 0; i < bound; i++) {
    (passed[i]!.vcache ?? (passed[i]!.vcache = new Map())).set(local, answer);
  }
  return answer === null ? undefined : answer;
}

function pinConst(passed: Layer[], vnum: VNum, answer: ConstVal | null): ConstVal | undefined {
  const bound = passed.length < RESOLUTION_PIN_LAYERS ? passed.length : RESOLUTION_PIN_LAYERS;
  for (let i = 0; i < bound; i++) {
    (passed[i]!.ccache ?? (passed[i]!.ccache = new Map())).set(vnum, answer);
  }
  return answer === null ? undefined : answer;
}

/**
 * One scan frame: an instruction list with its constant tables and its
 * GVN table. Frame tables are owned layers (arm views at `if`/`switch`
 * splits, fresh roots at `while` regions, the walk's own layer through
 * `blockScope`), so the explicit-stack drive below is the recursive
 * form's exact semantics.
 */
interface Frame {
  instrs: IrInstr[];
  pos: number;
  tables: Layer;
  /** Canonical GVN site per computation identity (the interned key). */
  gvn: Map<number, { local: number; vnum: VNum }>;
  /**
   * One-entry memo of compKey's last answer (the driver calls compKey for
   * a computation in the visitor and again in the binder step; the
   * instruction is the same object and nothing ran between). Avoids
   * re-answering the intern twice per computation.
   */
  lastKeyInstr?: IrInstr | undefined;
  lastKey?: number | undefined;
}

export function propagateConstants(module: IrModule): ConstPropResult {
  const result: ConstPropResult = { folded: 0, cse: 0, clonedEntries: 0 };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    propagateConstantsInFunc(fn, result);
  }
  return result;
}

/**
 * The per-function entry the module walk above and the OIR pass's bail
 * fallback (oir/constprop.ts) share: one function through the tables,
 * the fold and the GVN-lite, into `result`. The gate is the same cheap
 * scan the module walk always applied, so a bailed function pays exactly
 * what the legacy pipeline pays it — no more, no less.
 */
export function propagateConstantsInFunc(fn: IrFunc, result: ConstPropResult): void {
  if (!hasConstpropWork(fn)) return; // nothing bindable, foldable or CSE-able
  propagateFunc(fn, result);
}

/**
 * The cheap per-function gate: a function with no `const` and no pure
 * computation (binop/unop/convert/convertInt/reinterpret) has nothing this
 * pass can rewrite — constants can only enter through a `const`, a fold
 * needs a computation, and a GVN hit needs two computations — so the tables
 * would be built only to sit empty. One flat kind scan with no allocations
 * skips the many tiny wrappers of a monomorphized module for the price of a
 * bare walk (coalesce.ts's read enumeration showed such scans cost a small
 * fraction of the pass's own tables).
 */
function hasConstpropWork(fn: IrFunc): boolean {
  let found = false;
  walkInstrs(fn.body, (instr) => {
    if (
      instr.k === "const" ||
      instr.k === "binop" ||
      instr.k === "unop" ||
      instr.k === "convert" ||
      instr.k === "convertInt" ||
      instr.k === "reinterpret"
    ) {
      found = true;
    }
  });
  return found;
}

function propagateFunc(fn: IrFunc, result: ConstPropResult): void {
  /**
   * Orphaned operand locals: seeds for the bounded dead-binding cleanup at
   * the end of the pass. A fold or a CSE rewrite takes the last reader away
   * from the rewritten instruction's operands; their producer instructions
   * (write-once `const`/`loadLocal`/`storeLocal` of non-heap scalars) are
   * removed when no reader remains anywhere (see cleanupOrphans below).
   */
  const seeds = new Set<number>();

  /** The scalar local gate: tracked widths only, never heap, never a group. */
  const trackable = (local: number, wasm: WasmVal): boolean => {
    const l = fn.locals[local];
    return l !== undefined && !l.heap && l.wasm === wasm;
  };

  /**
   * Value locals a `storeLocal` reads. The step spells of the loop passes
   * downstream (the bounds analyses' induction gates, the unroll, presize,
   * strength, the LCG rewrite) all match `storeLocal k <- t` whose `t` is
   * ONE producer deep: a `binop` add/sub over the induction. A GVN copy
   * spliced in as `t` inserts a `loadLocal` level those gates do not chase,
   * and a recognized counting loop would silently lose its proof (kept
   * checks, lost unrolling). So a computation whose result feeds a
   * `storeLocal` is never GVN-rewritten to a copy — the step spell survives
   * verbatim (folding is unaffected: a step over an induction is never
   * all-constant, so the fold path cannot fire there).
   */
  const storeFed = new Set<number>();
  walkInstrs(fn.body, (instr) => {
    if (instr.k === "storeLocal") storeFed.add(instr.src);
  });

  /**
   * Locals that have ever carried a value number in this function. A
   * never-bound local classifies as brand-new in O(1) at every bind; an
   * ever-bound one resolves through the layer chain, whose pinned cache
   * makes the repeated classifications O(1) amortized.
   */
  const everBound = new Set<number>();

  /** The value number of a local, minting a stable token for unknowns. */
  const vnumOf = (tables: Layer, local: number): VNum => {
    let v = tables.get(local);
    if (v === undefined) {
      v = freshToken();
      tables.mint(local, v, everBound);
    }
    return v;
  };

  /** The constant a local's current binding carries, when it carries one. */
  const constValueOf = (tables: Layer, local: number): ConstVal | undefined => {
    const v = tables.get(local);
    return v !== undefined ? tables.constGet(v) : undefined;
  };

  /**
   * Bind `local` to `vnum`; constants register in `consts` so their
   * ConstVal stays reachable for folding.
   */
  const bind = (tables: Layer, local: number, c: ConstVal | undefined, vnum: VNum): void => {
    tables.set(local, vnum, c, everBound);
  };

  /**
   * The GVN identity intern, function-scoped: a computation's key is its
   * STRUCTURE — operator head plus operand value numbers — interned to a
   * small negative number through nested maps, so two computations share
   * an identity exactly when their heads and operand identities match.
   *
   * The key was a STRING that spelled this same structure, and a
   * computation's value number was that full text (`e:${key}`): a value
   * chain whose binding feeds two operand slots per link — `acc += (acc *
   * a) / b;` rung after rung — embedded the previous link's text twice,
   * the text doubled per rung (measured: 49,103 chars at rung 10, 50.3 M
   * at 20, ~51.5 G would-be at 30) and blew Node's max string length at
   * rung 24 with a raw RangeError out of the template literal. The intern
   * compares the operand NUMBERS instead of their texts, so one link
   * costs O(1) whatever the chain's length.
   *
   * The equivalence classes are the string key's: constant and token
   * identities are the same values the string spelled; by induction a
   * computation's identity matches exactly when its string did, except
   * where the old concatenation was ambiguous about the `|`-split (an
   * `e:`-text containing `|` could align two different operand pairs into
   * one string) — and there the string key over-merged, an unsound CSE no
   * program can rely on. Nothing else changed: same refusals, same
   * `vnumOf` minting order, same regions, so the same folds and the same
   * rewrites on every program the old encoding answered injectively.
   */
  const binopIntern = new Map<string, Map<VNum, Map<VNum, number>>>();
  const unopIntern = new Map<string, Map<VNum, number>>();
  let nextCompVnum = 0;

  /** The one-operand shapes share the second intern's two levels. */
  const internUnop = (head: string, src: VNum): number => {
    let bySrc = unopIntern.get(head);
    if (bySrc === undefined) unopIntern.set(head, (bySrc = new Map()));
    let v = bySrc.get(src);
    if (v === undefined) bySrc.set(src, (v = -++nextCompVnum));
    return v;
  };

  /** The GVN key of a pure computation, or undefined when it cannot CSE. */
  const compKey = (fr: Frame, instr: IrInstr): number | undefined => {
    if (fr.lastKeyInstr === instr && fr.lastKey !== undefined) return fr.lastKey;
    const key = compKeyUncached(fr.tables, instr);
    fr.lastKeyInstr = instr;
    fr.lastKey = key;
    return key;
  };

  const compKeyUncached = (tables: Layer, instr: IrInstr): number | undefined => {
    switch (instr.k) {
      case "binop": {
        if (instr.wasm === "v128") return undefined;
        if (instr.dst === instr.lhs || instr.dst === instr.rhs) return undefined; // never produced; defensive
        const head = `b:${instr.op}|${instr.wasm}|${maskKey(instr.mask)}`;
        const l = vnumOf(tables, instr.lhs);
        const r = vnumOf(tables, instr.rhs);
        let byLhs = binopIntern.get(head);
        if (byLhs === undefined) binopIntern.set(head, (byLhs = new Map()));
        let byRhs = byLhs.get(l);
        if (byRhs === undefined) byLhs.set(l, (byRhs = new Map()));
        let v = byRhs.get(r);
        if (v === undefined) byRhs.set(r, (v = -++nextCompVnum));
        return v;
      }
      case "unop": {
        if (instr.wasm === "v128") return undefined;
        if (instr.dst === instr.src) return undefined;
        return internUnop(`u:${instr.op}|${instr.wasm}|${maskKey(instr.mask)}`, vnumOf(tables, instr.src));
      }
      case "convert": {
        if (instr.from.kind !== "prim" || instr.to.kind !== "prim") return undefined;
        if (instr.dst === instr.src) return undefined;
        return internUnop(`c:${instr.from.name}->${instr.to.name}`, vnumOf(tables, instr.src));
      }
      case "convertInt": {
        if (instr.dst === instr.src) return undefined;
        return internUnop(`w:${instr.to}`, vnumOf(tables, instr.src));
      }
      case "reinterpret": {
        if (instr.wasm === "v128") return undefined;
        if (instr.dst === instr.src) return undefined;
        return internUnop(`r:${instr.wasm}`, vnumOf(tables, instr.src));
      }
      default:
        return undefined;
    }
  };

  /**
   * Fold one pure operator computation in place, at `pos - 1` of the
   * frame (the driver has already advanced past it). Returns true when
   * the instruction was replaced.
   */
  const visitComputation = (fr: Frame, instr: IrInstr, pos: number): boolean => {
    if (instr.k !== "binop" && instr.k !== "unop") return false;
    if (instr.wasm === "v128") return false; // SIMD folding is a registered non-goal in v1
    if (!trackable(instr.dst, instr.wasm)) return false;

    // -- constant folding: every operand known -> the exact constant. --------
    if (instr.k === "binop") {
      // A checked arithmetic site (a debug build stamps + - * on i32/i64 with
      // the operator's span — see isOverflowCheckedBinop) never folds: the
      // folded const would delete the run-time overflow check the emitter
      // writes for exactly this marker. GVN below may still merge two
      // identical sites — the division CSE's exactness law covers it: with
      // identical operand values the second site is unreachable whenever the
      // first traps, so the rewrite is exact including the trap law.
      if (isOverflowCheckedBinop(instr)) return false;
      const a = constValueOf(fr.tables, instr.lhs);
      const b = constValueOf(fr.tables, instr.rhs);
      if (a !== undefined && b !== undefined) {
        const folded = foldBinop(instr.op, instr.wasm, instr.mask, a, b);
        if (folded !== undefined) {
          fr.instrs.splice(pos, 1, { k: "const", dst: instr.dst, wasm: folded.wasm, value: folded.v });
          result.folded += 1;
          seeds.add(instr.lhs);
          seeds.add(instr.rhs);
          return true;
        }
      }
    } else {
      const a = constValueOf(fr.tables, instr.src);
      if (a !== undefined) {
        const folded = foldUnop(instr.op, instr.wasm, instr.mask, a);
        if (folded !== undefined) {
          fr.instrs.splice(pos, 1, { k: "const", dst: instr.dst, wasm: folded.wasm, value: folded.v });
          result.folded += 1;
          seeds.add(instr.src);
          return true;
        }
      }
    }
    return false;
  };

  /**
   * The cast-shape folding (convert/convertInt/reinterpret), split from
   * the operator shapes above only for type-narrowing clarity.
   */
  const visitCast = (fr: Frame, instr: IrInstr, pos: number): boolean => {
    if (instr.k === "convert") {
      const dst = instr.dst;
      if (instr.from.kind !== "prim" || instr.to.kind !== "prim") return false;
      if (instr.to.wasm === "none" || !trackable(dst, instr.to.wasm)) return false;
      const a = constValueOf(fr.tables, instr.src);
      if (a === undefined) return false;
      const folded = foldConvert(instr.from.name, instr.to.name, a);
      if (folded === undefined) return false;
      fr.instrs.splice(pos, 1, { k: "const", dst, wasm: folded.wasm, value: folded.v });
      result.folded += 1;
      seeds.add(instr.src);
      return true;
    }
    if (instr.k === "convertInt") {
      const dst = instr.dst;
      if (!trackable(dst, instr.to)) return false;
      const a = constValueOf(fr.tables, instr.src);
      if (a === undefined) return false;
      const folded = foldConvertInt(instr.to, a);
      if (folded === undefined) return false;
      fr.instrs.splice(pos, 1, { k: "const", dst, wasm: folded.wasm, value: folded.v });
      result.folded += 1;
      seeds.add(instr.src);
      return true;
    }
    if (instr.k === "reinterpret") {
      const dst = instr.dst;
      if (instr.wasm === "v128" || !trackable(dst, twinOf(instr.wasm))) return false;
      const a = constValueOf(fr.tables, instr.src);
      if (a === undefined) return false;
      const folded = foldReinterpret(instr.wasm, a);
      if (folded === undefined) return false;
      fr.instrs.splice(pos, 1, { k: "const", dst, wasm: folded.wasm, value: folded.v });
      result.folded += 1;
      seeds.add(instr.src);
      return true;
    }
    return false;
  };

  /**
   * GVN-lite: rewrite a pure computation whose operand values were
   * computed already in this region into a copy of the first result, or
   * record it as the region's canonical site for its key. Returns true
   * when the instruction was replaced.
   */
  const visitGvn = (fr: Frame, instr: IrInstr, pos: number): boolean => {
    if (
      instr.k !== "binop" && instr.k !== "unop" &&
      instr.k !== "convert" && instr.k !== "convertInt" && instr.k !== "reinterpret"
    ) {
      return false;
    }
    const key = compKey(fr, instr);
    if (key === undefined) return false;
    // The result width the instruction produces (the copy's wasm type).
    // compKey already refused the non-prim convert, so `to` names a prim.
    let copyWasm: WasmVal;
    if (instr.k === "binop" || instr.k === "unop") copyWasm = instr.wasm;
    else if (instr.k === "convertInt") copyWasm = instr.to;
    else if (instr.k === "convert") {
      if (instr.to.kind !== "prim" || instr.to.wasm === "none") return false;
      copyWasm = instr.to.wasm;
    } else copyWasm = twinOf(instr.wasm);
    if (!trackable(instr.dst, copyWasm)) return false;
    const hit = fr.gvn.get(key);
    if (
      hit !== undefined &&
      hit.local !== instr.dst &&
      fr.tables.get(hit.local) === hit.vnum &&
      trackable(hit.local, copyWasm) &&
      !storeFed.has(instr.dst)
    ) {
      // The first site's local still carries the value: the second
      // computation is that value's copy. Integer division sites ride the
      // same law (with identical operands the second site is unreachable
      // whenever the first traps — the trap ends the run). The binder step
      // (bindAfter) then binds the destination onto the copy source's
      // value number, like any copy.
      fr.instrs.splice(pos, 1, { k: "loadLocal", dst: instr.dst, src: hit.local, wasm: copyWasm });
      result.cse += 1;
      if (instr.k === "binop") {
        seeds.add(instr.lhs);
        seeds.add(instr.rhs);
      } else {
        seeds.add(instr.src);
      }
      return true;
    }
    // First occurrence in this region: record the canonical site. The
    // destination's own binding is the binder step's job, which names the
    // same interned identity (below), so identical later computations see
    // a valid entry.
    fr.gvn.set(key, { local: instr.dst, vnum: key });
    return false;
  };

  /**
   * The binder step for the instruction now at `pos - 1` (after a
   * possible replacement): update the tables for its write. Every writer
   * kind either binds (the const/copy shapes) or kills.
   */
  const bindAfter = (fr: Frame, instr: IrInstr): void => {
    switch (instr.k) {
      case "const": {
        const c = boundConst(instr.wasm, instr.value);
        if (c !== undefined && trackable(instr.dst, c.wasm)) {
          bind(fr.tables, instr.dst, c, constKey(c));
        } else {
          bind(fr.tables, instr.dst, undefined, freshToken());
        }
        return;
      }
      case "loadLocal": {
        const src = fn.locals[instr.src];
        if (src !== undefined && !src.heap && trackable(instr.dst, instr.wasm)) {
          // A copy: the destination shares the source's value number (a
          // borrowed read cannot arise here — its source is heap-typed,
          // which the !src.heap gate already refuses).
          const v = vnumOf(fr.tables, instr.src);
          bind(fr.tables, instr.dst, fr.tables.constGet(v), v);
        } else {
          bind(fr.tables, instr.dst, undefined, freshToken());
        }
        return;
      }
      case "storeLocal": {
        const src = fn.locals[instr.src];
        if (src !== undefined && !src.heap && trackable(instr.dst, instr.wasm)) {
          const v = vnumOf(fr.tables, instr.src);
          bind(fr.tables, instr.dst, fr.tables.constGet(v), v);
        } else {
          bind(fr.tables, instr.dst, undefined, freshToken());
        }
        return;
      }
      case "binop":
      case "unop":
      case "convert":
      case "convertInt":
      case "reinterpret": {
        // A computation's value number is its interned identity, so
        // identical later computations compare equal to it for the GVN
        // validity check. The memoized key from the visitor's own compKey
        // call is reused (same instruction, nothing ran between); when it
        // is unavailable (v128 ops, defensive shapes) the destination goes
        // opaque.
        const key = fr.lastKeyInstr === instr ? fr.lastKey : compKey(fr, instr);
        if (key !== undefined) {
          bind(fr.tables, writerOf(instr)!, undefined, key);
        } else {
          bind(fr.tables, writerOf(instr)!, undefined, freshToken());
        }
        return;
      }
      case "declareLocal": {
        if (instr.init === undefined) return; // declares a slot: no value written
        const declared = fn.locals[instr.local];
        const init = fn.locals[instr.init];
        const w = declared?.wasm;
        if (
          declared !== undefined && init !== undefined && !init.heap &&
          w !== undefined && w !== "none" && trackable(instr.local, w)
        ) {
          bind(fr.tables, instr.local, constValueOf(fr.tables, instr.init), vnumOf(fr.tables, instr.init));
        } else {
          bind(fr.tables, instr.local, undefined, freshToken());
        }
        return;
      }
      default: {
        const dst = writerOf(instr);
        if (dst !== undefined) bind(fr.tables, dst, undefined, freshToken());
        return;
      }
    }
  };

  // -- the explicit-stack drive. -------------------------------------------
  /**
   * Jobs: list frames scan one list with their tables; merge jobs fold two
   * arm views at an `if`'s join into the parent frame's tables (a local
   * stays constant only when both arms agree). Push order encodes
   * execution order: then, else, merge. `while` regions push fresh-table
   * frames for the condition and the body and need no job — the parent
   * kills everything the loop wrote when it reaches past the loop
   * (collectWrites over the loop's two lists).
   */
  type Job =
    | Frame
    | {
        kind: "merge";
        parent: Frame;
        thenTable: Layer;
        elseTable: Layer;
      }
    | {
        kind: "switchMerge";
        parent: Frame;
        /** Every arm's exit view, in arm order (cases, fallback). */
        armTables: Layer[];
      };

    const makeFrame = (instrs: IrInstr[], tables: Layer, gvn?: Map<number, { local: number; vnum: VNum }>): Frame => ({
    instrs,
    pos: 0,
    tables,
    gvn: gvn ?? new Map(),
    lastKeyInstr: undefined,
    lastKey: undefined,
  });

  const root = makeFrame(fn.body, Layer.root(everBound));
  const stack: Job[] = [root];
  while (stack.length > 0) {
    const job = stack[stack.length - 1]!;
    if ("kind" in job) {
      stack.pop();
      if (job.kind === "switchMerge") {
        // The match dispatch's join: every arm ran against its own view of
        // the parent's tables, so a local keeps its binding only when every
        // arm still holds that exact value number - the `if`'s pairwise
        // agreement rule folded across N+1 arms. Anything any arm killed or
        // rebound is forgotten; the survivors keep their constant (the arms
        // agreeing on the number agree on its value).
        //
        // The flat walk iterated the PARENT's keys and asked every arm;
        // the layered join asks the same question over the arms' own
        // writes only: a local no arm touched still carries the parent's
        // value in every arm (the bases are frozen at the split), so it
        // survives untouched, and the constOf refresh for those is the
        // parent's own value — a no-op. Only the arms' delta keys can
        // disagree with the parent, and those are exactly what the loops
        // below visit.
        const { parent, armTables } = job;
        const pt = parent.tables;
        const decided = new Set<number>();
        for (const arm of armTables) {
          if (arm.binding !== null) {
            for (const [local, vnum] of arm.binding) {
              if (decided.has(local)) continue;
              decided.add(local);
              // An arm-fresh local sits on no layer of the parent's chain —
              // the fresh-set proof (the chain lacked it when the arm bound
              // it, and law 1 freezes the chain while the arms live), so
              // the parent get below provably answers undefined and the
              // walk to that answer is pure cost on a lowered match's
              // per-arm locals.
              if (arm.fresh !== null && arm.fresh.has(local)) continue;
              const pv = pt.get(local);
              if (pv === undefined) continue; // an arm-only binding: never visited by the flat walk
              let survives = pv === vnum;
              if (survives) {
                for (const other of armTables) {
                  if (other.get(local) !== pv) {
                    survives = false;
                    break;
                  }
                }
              }
              if (survives) {
                const c = armTables[0]!.constGet(pv);
                if (c !== undefined && pt.constGet(pv) !== c) pt.constSet(pv, c);
              } else {
                pt.killBound(local);
              }
            }
          }
          if (arm.killed !== null) {
            for (const local of arm.killed) {
              if (decided.has(local)) continue;
              decided.add(local);
              // The arm's subtree killed an inherited local: its answer is
              // undefined, which never equals the parent's value — the join
              // forgets it (killed-at-join).
              if (pt.get(local) !== undefined) pt.killBound(local);
            }
          }
        }
        continue;
      }
      // The merge job: both arms ran (LIFO order). The flat walk iterated
      // the then-arm's whole exit table, asked the else-arm per key, and
      // applied the answer to the parent; the layered join walks the same
      // decisions over the arms' own writes only:
      // - a local NEITHER arm touched still carries the parent's value in
      //   both arms (the bases are frozen at the split) — it survives with
      //   no parent write at all;
      // - a local the then-arm REWROTE is decided against the else-arm;
      // - a local the then-arm KILLED joins as killed (the flat walk's
      //   keptInThen second loop: absence from the then table means the
      //   then path does not hold the value — the digit-class bug below);
      // - a local only the else-arm rewrote or killed is decided against
      //   the then-arm's inherited value.
      // Deleting instead of minting a fresh token per disagreement
      // is what keeps the else-chain of a lowered match linear: a minted
      // token per arm would inflate the parent table all the way up the
      // chain and cost O(arms^2) (bisected at 3000 arms: 24 s minting
      // ~41M tokens; with deletion the tables stay arm-small).
      const { parent, thenTable, elseTable } = job;
      const pt = parent.tables;
      // Phase 1: the then-arm's own writes, decided against the else-arm.
      // A then-fresh local sits on no layer of the shared base chain (the
      // fresh-set proof: the chain lacked it when the arm bound it, and law
      // 1 freezes the chain while the arms live), so for those keys the
      // else-arm answers from its own binding alone, and the parent's own
      // state needs no probe — the full walks these two short-circuits
      // replace were the match-chain sweep's dominant resolve cost
      // (measured ~320k full-chain walks, ~50 layers each, per lowered
      // 20000-arm compile; every one a fresh key).
      if (thenTable.binding !== null) {
        for (const [local, vnum] of thenTable.binding) {
          const thenFresh = thenTable.fresh !== null && thenTable.fresh.has(local);
          const elseHolds = thenFresh
            ? elseTable.binding !== null
              ? elseTable.binding.get(local)
              : undefined
            : elseTable.get(local);
          if (elseHolds !== vnum) {
            if (thenFresh) {
              // The then-arm minted/rebound a local the parent never held:
              // the delete is a no-op on the parent table.
              // Pin that proof so later arms' bind classifications stay
              // O(1) down a long match chain.
              pt.pinUnbound(local);
            } else {
              pt.killBound(local);
            }
          } else {
            // Both arms agree. The parent holds every binding both arms
            // inherited unchanged; only an agreed rebind (or an agreed
            // brand-new binding) writes, and the constOf refresh only
            // lands when the parent does not already carry the value.
            // For a fresh key the parent provably holds nothing, so the
            // probe is skipped rather than walked.
            if (thenFresh || pt.get(local) !== vnum) pt.set(local, vnum, undefined, everBound);
            const c = thenTable.constGet(vnum);
            if (c !== undefined && pt.constGet(vnum) !== c) pt.constSet(vnum, c);
          }
        }
      }
      // Phase 2: a binding the then-arm KILLED (its nested control flow
      // merged it away — an assignment under a nested `if` — or an
      // untrackable writer overwrote it) is absent from the then-arm's
      // effective domain, so the loop above never visits it and the
      // parent's stale value would silently survive the join. Every parent
      // binding was cloned into both arms at the split, so absence from the
      // then path means the then path does not hold that value: the join
      // forgets it too (the digit-class bug: a stale `let mut c = 0`
      // binding folded a later `c * 100` to 0 even though the arm had
      // assigned it — the printed sums were folded constants built on the
      // stale zeros while every micro shape stayed correct).
      if (thenTable.killed !== null) {
        for (const local of thenTable.killed) {
          pt.killBound(local);
        }
      }
      // Phase 3: the else-arm's own writes against the then-arm's
      // inherited value. Keys the then-arm decided are skipped (phases 1-2
      // settled them; a second killBound would double-decrement `size`).
      if (elseTable.binding !== null) {
        for (const [local, vnum] of elseTable.binding) {
          if (thenTable.binding !== null && thenTable.binding.has(local)) continue;
          if (thenTable.killed !== null && thenTable.killed.has(local)) continue;
          // An else-fresh local sits on no layer of the shared base chain,
          // and the then-arm's own maps were refused above, so the
          // then-arm's answer is undefined without the walk — the same
          // fresh-set proof phase 1 uses.
          const tv = elseTable.fresh !== null && elseTable.fresh.has(local) ? undefined : thenTable.get(local);
          if (tv !== vnum) {
            if (elseTable.fresh !== null && elseTable.fresh.has(local)) {
              pt.pinUnbound(local); // the parent never held it (see phase 1)
            } else {
              pt.killBound(local);
            }
          } else {
            // The else-arm rewrote the local to the value the then-arm
            // inherited: the parent already holds it (both read the same
            // frozen base), so only the constOf refresh can land.
            const c = thenTable.constGet(vnum);
            if (c !== undefined && pt.constGet(vnum) !== c) pt.constSet(vnum, c);
          }
        }
      }
      // Phase 4: the else-arm's kills of locals the then-arm carried
      // unchanged (the else path disagrees by holding nothing).
      if (elseTable.killed !== null) {
        for (const local of elseTable.killed) {
          if (thenTable.binding !== null && thenTable.binding.has(local)) continue;
          if (thenTable.killed !== null && thenTable.killed.has(local)) continue;
          pt.killBound(local);
        }
      }
      continue;
    }
    if (job.pos >= job.instrs.length) {
      stack.pop();
      continue;
    }
    const pos = job.pos;
    job.pos += 1;
    const instr = job.instrs[pos]!;

    if (instr.k === "if") {
      // A lowered match nests one `if` per arm, and each arm's table view
      // costs O(1) — but the ENTRY table still grows with the tracked
      // local count, so the cap below clears it once it grows past
      // BLOCKING_TABLE_CAP entries: forgetting knowledge is always sound
      // (every binding becomes unknown; nothing folds that did not), and
      // a table that deep rarely carries a live constant anyway. The
      // clearing decision reads the exact effective size, so the clears
      // fire on exactly the same shapes the flat walk cleared.
      // Deterministic: same sizes, same clears, every run.
      if (job.tables.size > BLOCKING_TABLE_CAP) {
        job.tables.forgetAll();
      }
      const thenTables = job.tables.child();
      const elseTables = job.tables.child();
      stack.push(
        { kind: "merge", parent: job, thenTable: thenTables, elseTable: elseTables },
        makeFrame(instr.else, elseTables),
        makeFrame(instr.then, thenTables),
      );
      continue;
    }
    if (instr.k === "switch") {
      // The match dispatch's arms: each walks its own view of the entry
      // tables, and the join keeps only bindings every arm agreed on. The
      // same table cap the `if` case applies holds here (the arms view the
      // entry tables too).
      if (job.tables.size > BLOCKING_TABLE_CAP) {
        job.tables.forgetAll();
      }
      const armTables = instr.cases.map(() => job.tables.child());
      armTables.push(job.tables.child());
      const arms = [...instr.cases.map((c) => c.body), instr.fallback];
      stack.push({ kind: "switchMerge", parent: job, armTables });
      for (let ai = arms.length - 1; ai >= 0; ai--) stack.push(makeFrame(arms[ai]!, armTables[ai]!));
      continue;
    }
    if (instr.k === "while") {
      // Fresh tables for both regions: an iteration enters the condition
      // after the previous body ran, so entry knowledge does not survive.
      // The roots share the function's ever-bound set: a local bound
      // before the loop is still a bound local, whatever the region's
      // tables forgot.
      stack.push(
        makeFrame(instr.condInstrs, Layer.root(everBound)),
        makeFrame(instr.body, Layer.root(everBound)),
      );
      // Everything the loop wrote turns opaque after it.
      const written = new Set<number>();
      collectWrites(instr.condInstrs, written);
      collectWrites(instr.body, written);
      for (const local of written) {
        job.tables.set(local, freshToken(), undefined, everBound);
      }
      continue;
    }
    if (instr.k === "blockScope") {
      // The inliner's region. Entry is single, so the entry tables flow
      // INTO the body — but the region is a straight-line continuation
      // ONLY when nothing inside exits it early: a `leaveBlock` (bound to
      // the nearest enclosing blockScope, so a nested region's exits are
      // its own) lands after the region from possibly many points, and
      // the inlined carrier has one store per return path. Sharing the
      // tables would keep the last FLAT store's binding — the value only
      // the fall-through path wrote — and fold a later read of the
      // carrier against the wrong path's value. So: with no direct
      // exit, the region shares the tables (exact straight-line); with
      // one, the body runs on its own view and every local written inside
      // is killed after the region (the if-arm merge discipline, applied
      // at the region's multi-exit join).
      const regionTables = hasDirectLeaveBlock(instr.body) ? job.tables.childFrozen(result) : job.tables;
      stack.push(makeFrame(instr.body, regionTables, regionTables === job.tables ? job.gvn : undefined));
      if (regionTables !== job.tables) {
        const written = new Set<number>();
        collectWrites(instr.body, written);
        for (const local of written) {
          job.tables.set(local, freshToken(), undefined, everBound);
        }
      }
      continue;
    }

    // A plain instruction: try the rewrites (each may replace the slot in
    // place), then run the binder over whatever now sits at the position.
    switch (instr.k) {
      case "binop":
      case "unop":
        if (!visitComputation(job, instr, pos)) visitGvn(job, instr, pos);
        break;
      case "convert":
      case "convertInt":
      case "reinterpret":
        if (!visitCast(job, instr, pos)) visitGvn(job, instr, pos);
        break;
      default:
        break;
    }
    bindAfter(job, job.instrs[pos]!);
  }

  if (seeds.size > 0) cleanupOrphans(fn, seeds);
}

/**
 * The bounded dead-binding cleanup, in the shape strength.ts's own post-pass
 * DCE established: the rewrites orphaned their operands' producers (a folded
 * binop leaves its operand `const`s unread; a CSE copy leaves the second
 * site's operand chains unread), and write-once `const`/`loadLocal`/
 * `storeLocal` producers of non-heap scalars with no reader left anywhere
 * are spliced out, cascading through their own operands. Only pure scalar
 * kinds are removable — no heap traffic, no control flow, no trap — so the
 * RC balance the verifier re-checks after this pass is untouched by
 * construction, and every read count is taken over the CURRENT body, so a
 * local read anywhere (another site, another block) keeps its producer.
 */
function cleanupOrphans(fn: IrFunc, seeds: Set<number>): void {
  // Function-wide write counts: only write-once producers are removable.
  const writes: number[] = [];
  const producers = new Map<number, { instr: IrInstr; list: IrInstr[] }>();
  walkInstrs(fn.body, (instr, list) => {
    // A `declareLocal` without an initializer reserves a slot and writes no
    // value (the binder step treats it the same way, and the emitter emits
    // nothing for a non-heap one), so it is not a producer write: a slot
    // declared and then stored once is write-once through that store.
    if (instr.k === "declareLocal" && instr.init === undefined) return;
    const dst = writerOf(instr);
    if (dst === undefined) return;
    writes[dst] = (writes[dst] ?? 0) + 1;
    if (writes[dst] === 1) producers.set(dst, { instr, list });
    else producers.delete(dst);
  });

  // Reads over the CURRENT body (the rewritten instructions are gone), with
  // the complete read enumeration coalesce.ts established.
  const reads: number[] = [];
  const note = (l: number | undefined): void => {
    if (l !== undefined) reads[l] = (reads[l] ?? 0) + 1;
  };
  walkInstrs(fn.body, (instr) => {
    switch (instr.k) {
      case "loadLocal":
      case "storeLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
      case "simdSplat":
      case "simdExtractLane":
        note(instr.src);
        break;
      case "simdReplaceLane":
        note(instr.src);
        note(instr.value);
        break;
      case "simdBitSelect":
        note(instr.a);
        note(instr.b);
        note(instr.mask);
        break;
      case "simdShuffle":
        note(instr.a);
        note(instr.b);
        break;
      case "declareLocal":
        note(instr.init);
        break;
      case "binop":
        note(instr.lhs);
        note(instr.rhs);
        break;
      case "enumTag":
      case "loadField":
      case "loadPayload":
      case "drop":
      case "dropField":
        note(instr.local);
        break;
      case "storeField":
        note(instr.local);
        note(instr.src);
        break;
      case "dupReg":
        note(instr.reg);
        break;
      case "dup":
        note(instr.src);
        break;
      case "call":
        for (const a of instr.args) note(a);
        break;
      case "callIndirect":
        note(instr.callee);
        note(instr.slot);
        for (const a of instr.args) note(a);
        break;
      case "if":
      case "while":
      case "switch":
        note(instr.cond);
        break;
      case "return":
        note(instr.src);
        break;
      case "concatN":
        for (const p of instr.pieces) note(p);
        break;
      case "allocStruct":
        for (const f of instr.fields) note(f.src);
        break;
      case "allocEnum":
      case "enumInit":
        for (const p of instr.payloads) note(p.src);
        break;
      case "allocClosure":
        for (const c of instr.captures) note(c.src);
        break;
      case "allocDyn":
        note(instr.payload);
        break;
      case "groupGet":
      case "groupSet":
        note(instr.src);
        break;
      case "groupInit":
        for (const f of instr.fields) note(f.src);
        break;
      default:
        break;
    }
  });

  const removable = (instr: IrInstr): boolean =>
    instr.k === "const" || instr.k === "loadLocal" || instr.k === "storeLocal";

  // Removals are marked, not spliced: an `indexOf`+`splice` walk per orphan
  // costs O(list) each, so a cascade over one long body was O(removals x
  // list). The `removed` set doubles as the already-spliced guard — a local
  // pushed twice (two of its readers' producers removed before it is popped)
  // must not feed twice, exactly as the old second `indexOf` returning -1
  // refused it.
  const removed = new Set<number>();
  const doomed = new Set<IrInstr>();
  const touched = new Set<IrInstr[]>();
  const work: number[] = [...seeds];
  while (work.length > 0) {
    const local = work.pop()!;
    if (removed.has(local)) continue;
    if (writes[local] !== 1 || (reads[local] ?? 0) !== 0) continue;
    const ty = fn.locals[local];
    if (ty === undefined || ty.heap || ty.wasm === "none") continue;
    const prod = producers.get(local);
    if (prod === undefined || !removable(prod.instr)) continue;
    removed.add(local);
    doomed.add(prod.instr);
    touched.add(prod.list);
    const feed = (l: number | undefined): void => {
      if (l === undefined) return;
      reads[l] = (reads[l] ?? 1) - 1;
      if (writes[l] === 1 && (reads[l] ?? 0) === 0) work.push(l);
    };
    if (prod.instr.k === "loadLocal" || prod.instr.k === "storeLocal") {
      feed(prod.instr.src);
    }
    // A removed `const` has no operands; the cascade stops there.
  }
  // One compaction pass per touched list, order-preserving: the final body
  // is the original minus the marked instructions, the same content the
  // per-removal splices left behind.
  for (const list of touched) {
    let w = 0;
    for (let r = 0; r < list.length; r++) {
      const ins = list[r]!;
      if (!doomed.has(ins)) list[w++] = ins;
    }
    list.length = w;
  }
}
