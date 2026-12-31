/**
 * The optimization IR's declared-law value rewrites: constant folding and
 * global value numbering over the SSA form (form.ts). This is the moved
 * constprop step's rewrite (spec/internals/optimization-ir.md, decision 4):
 * the MIR constprop's per-region binding tables and block-local GVN-lite
 * become global value numbering over the def-use graph, with the join-merge
 * law falling out of block arguments instead of a special-case merge rule.
 *
 * The fold tables are the MIR pass's own, ported whole: integers wrap
 * (shifts mask their counts, byte results fold to their masked value, the
 * narrow-mask law's unsigned mask / signed sign-extend), comparisons fold
 * to 0/1, integer division and remainder fold except their trap shapes
 * (divisor 0, i32/i64 MIN / -1; MIN % -1 folds to 0 — wasm defines it so),
 * a checked arithmetic site (isOverflowCheckedBinop) never folds (the
 * fold would delete the run-time check), casts mirror the emitter's convert
 * table (trunc_sat, saturating float->narrow, wrap masks), `reinterpret`
 * moves bits without touching them, and floats fold under the finiteness
 * law (finite operands and result, f32 per operation — the fold's constants
 * ARE the emitted f32 values, so every f32 operation computes on exact f32
 * operands and rounds once, `Math.fround`, never in f64 with one rounding
 * at the end; -1.0 * 0.0 folds to -0.0; a NaN operand never folding
 * through; comparisons are exact for any known operands).
 *
 * GVN keys the pure scalar ops (binop/unop/convert/convertInt/reinterpret,
 * non-heap destination and operands) on their operand VALUES — constant
 * identities, copies share the source's value id, block arguments ride the
 * def-use edges. Every scalar binop commons on identical operands: with the
 * same operands a trapping site is unreachable past the first trap, and an
 * overflow-checked site's check already validated the same operands — the
 * MIR GVN-lite's exactness law; the narrow mask rides the key. The float
 * keys stay bit-exact (`floatConstBits`), so a -0.0 or a NaN payload never
 * commons into its twin. A representative is recorded only when its row
 * has one defining instruction in the whole function (the materializer
 * spells reads by slot, and a reused row would read the wrong value).
 *
 * The commoning fixup runs through form.ts's incremental OirUseIndex: each
 * value's uses are indexed once and the rewrite visits only that value's
 * own uses, where a whole-form rescan per commoned site made a wide match
 * quadratic (the compile-time-critical leg's cure).
 */

import { isOverflowCheckedBinop, type IrLocal, type NarrowLaw } from "../ir.js";
import { isGuardedInlineEnum, type WasmVal } from "../types.js";
import { OirUseIndex } from "./form.js";
import type { OirBlock, OirFunc, OirInstr, OirValue } from "./form.js";

/** One foldable scalar constant, mirroring the emitted wasm value exactly. */
interface ConstVal {
  /** The wasm width the value rides. */
  wasm: Exclude<WasmVal, "v128">;
  /** i32: int32 number; i64: int64 bigint; f32/f64: the exact JS double. */
  v: number | bigint;
}

/** Bit-exact key of a double (distinguishes -0.0 and NaN payloads). */
function floatKey(v: number): string {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, v);
  return buf.getBigUint64(0).toString(16);
}

const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

function isFiniteNum(v: number | bigint): boolean {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Model the emitted value of one `const` instruction — the boundConst law
 * the pre-rewrite constprop carried, which the substrate's constOf lost in
 * the move and the consts pin caught: an f32 word holds the ROUNDED value
 * (the emitted `f32.const` spells `Math.fround` of the stored double), so
 * every float computation below runs on exact f32 operands and rounds once
 * per operation — the per-operation f32 law. Computing on the unrounded
 * double and rounding once at the end answers different bits
 * (`1.1f32 + 2.2f32`: the hardware adds the two rounded operands, hits the
 * exact f32 tie, and resolves it ties-to-even into 1079194420; the raw
 * doubles' f64 sum rounds once into 1079194419 — a different float
 * entirely). f64 words ride the stored value unchanged. The INTEGER words
 * hold the emitted spelling: the `i32.const`/`i64.const` a u32/u64 literal
 * minted stores the UNSIGNED number (`2147483648`, `18446744073709551615n`)
 * while every arithmetic fold below wraps into the SIGNED word (`(x+y)|0`,
 * `BigInt.asIntN(64, x+y)`) — one bit pattern, two numbers, and an eq/ne
 * fold comparing the numbers answers unequal for equal bits (`y + 1
 * != 2147483648u32` folded true; the `u64 as u32` wrap read a cast of the
 * unnormalized word). Normalizing here — each integer const's value read
 * through the signed word the emitter spells — makes the fold's number
 * space one-to-one with the emitted bits.
 */
function constVal(wasm: ConstVal["wasm"], value: number | bigint): ConstVal {
  if (wasm === "f32") return { wasm, v: Math.fround(value as number) };
  if (wasm === "i32") {
    if (typeof value === "bigint") return { wasm, v: Number(BigInt.asIntN(32, value)) };
    return { wasm, v: value | 0 };
  }
  if (wasm === "i64") {
    return { wasm, v: BigInt.asIntN(64, typeof value === "bigint" ? value : BigInt(Math.trunc(value))) };
  }
  return { wasm, v: value };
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


function constOf(v: OirValue, agreed: Map<OirValue, ConstVal> | undefined): ConstVal | undefined {
  if (v.heap) return undefined;
  if (v.kind === "param") {
    // The join-merge law's positive half: a block argument every incoming
    // edge hands the same constant to IS that constant — the agreement is
    // the merge, and the reads fold against it exactly as the MIR pass's
    // per-region tables folded an agreed join. A loop header's argument
    // follows the same rule (both the enter and the latch hand the same
    // value, so the carried value never changes across iterations).
    return agreed?.get(v);
  }
  if (v.kind !== "instr" || v.instr === undefined || v.instr.dead) return undefined;
  const raw = v.instr.raw;
  if (raw.k !== "const") return undefined;
  if (raw.wasm === "v128") return undefined;
  return constVal(raw.wasm, raw.value);
}

/**
 * The agreeing-param constant table: for every block argument whose every
 * incoming edge hands the same constant (bit-exact — the float key reads
 * the bit pattern, so `-0.0` and `+0.0` stay apart), the argument's
 * constant. An edge that hands a non-constant, a heap value, or a
 * disagreeing pair leaves the argument out (the reads stay opaque).
 */
function agreeingParamConsts(oir: OirFunc): Map<OirValue, ConstVal> {
  const out = new Map<OirValue, ConstVal>();
  // A brk edge's spill stores write the carrier row with the brk path's own
  // value AFTER the edges' hands were registered — the row's writers are not
  // only the incoming edges' stores, and a read of the row materializes from
  // the last store, spill included. A spill-carried argument never folds.
  const spilled = new Set<OirValue>();
  for (const b of oir.blocks) {
    const t = b.term;
    if (t === null) continue;
    if (t.k === "branch") {
      const edges = t.shape === "switch" ? t.edges : [t.t, t.f];
      for (const e of edges) for (const rec of e.spill ?? []) spilled.add(rec.dst);
    }
    if (t.k === "jump") for (const rec of t.edge.spill ?? []) spilled.add(rec.dst);
  }
  for (const b of oir.blocks) {
    if (b.params.length === 0 || b.edgesIn.length === 0) continue;
    for (let i = 0; i < b.params.length; i++) {
      const p = b.params[i]!;
      if (p.heap || spilled.has(p)) continue;
      let agreed: ConstVal | undefined;
      let ok = true;
      for (const e of b.edgesIn) {
        const handed = e.args[i];
        if (handed === undefined || handed.heap) { ok = false; break; }
        let c: ConstVal | undefined;
        if (handed.kind === "instr" && handed.instr !== undefined && !handed.instr.dead) {
          const raw = handed.instr.raw;
          if (raw.k === "const" && raw.wasm !== "v128") c = constVal(raw.wasm, raw.value);
        }
        if (c === undefined) { ok = false; break; }
        if (agreed === undefined) { agreed = c; continue; }
        if (agreed.wasm !== c.wasm) { ok = false; break; }
        if (c.wasm === "f32" || c.wasm === "f64") {
          if (floatConstBits(c.wasm, c.v as number) !== floatConstBits(agreed.wasm, agreed.v as number)) { ok = false; break; }
        } else if (agreed.v !== c.v) { ok = false; break; }
      }
      if (ok && agreed !== undefined) out.set(p, agreed);
    }
  }
  return out;
}

/** Fold one instruction in place when every operand is a known constant;
 * answers whether the rewrite landed. */
function foldOne(s: OirInstr, agreed: Map<OirValue, ConstVal>): boolean {
  if (s.dead || s.dst === null) return false;
  const raw = s.raw;
  let res: ConstVal | undefined;
  switch (raw.k) {
    case "binop": {
      // A checked arithmetic site never folds: the folded const would
      // delete the run-time overflow check the emitter writes for the
      // marker. GVN may still common two identical sites.
      if (isOverflowCheckedBinop(raw)) return false;
      if (s.operands.length !== 2) return false;
      const a = constOf(s.operands[0]!, agreed);
      const c = constOf(s.operands[1]!, agreed);
      if (a === undefined || c === undefined) return false;
      if (a.wasm !== raw.wasm || c.wasm !== raw.wasm) return false;
      res = foldBinop(raw.op, raw.wasm, raw.mask, a, c);
      break;
    }
    case "unop": {
      if (s.operands.length !== 1) return false;
      const a = constOf(s.operands[0]!, agreed);
      if (a === undefined || a.wasm !== raw.wasm) return false;
      res = foldUnop(raw.op, raw.wasm, raw.mask, a);
      break;
    }
    case "convert": {
      if (raw.from.kind !== "prim" || raw.to.kind !== "prim" || raw.to.wasm === "none") return false;
      if (s.operands.length !== 1) return false;
      const a = constOf(s.operands[0]!, agreed);
      if (a === undefined) return false;
      res = foldConvert(raw.from.name, raw.to.name, a);
      break;
    }
    case "convertInt": {
      if (s.operands.length !== 1) return false;
      const a = constOf(s.operands[0]!, agreed);
      if (a === undefined) return false;
      res = foldConvertInt(raw.to, a);
      break;
    }
    case "reinterpret": {
      if (raw.wasm === "v128" || s.operands.length !== 1) return false;
      const a = constOf(s.operands[0]!, agreed);
      if (a === undefined || a.wasm !== raw.wasm) return false;
      res = foldReinterpret(raw.wasm, a);
      break;
    }
    default:
      return false;
  }
  if (res === undefined) return false;
  // The folded constant carries the RESULT's width: a comparison folds to
  // the 0/1 bool (i32) whatever the compared widths, an i64 computation
  // to an i64, and the emitter's const spells the value into that width.
  s.raw = { k: "const", dst: raw.dst, wasm: res.wasm, value: res.v };
  s.operands = [];
  s.dst.instr = s;
  return true;
}

/** The narrow law's key: `0` when absent, else `8u`/`16u`/`8s`/`16s`. */
function maskKeyOf(law: NarrowLaw | undefined): string {
  if (law === undefined) return "0";
  return `${law.bits}${law.signed ? "s" : "u"}`;
}

/** The bit-exact key of a float constant. `String(-0.0)` is `"0"` and a
 * NaN's payload is invisible to `===`, so the plain-value key would
 * common a `-0.0` into a `+0.0` def (or one NaN payload into another)
 * and answer the wrong bits — a distinction the fold table itself can
 * create (`-1.0 * 0.0` folds to `-0.0`). */
function floatConstBits(wasm: WasmVal, v: number): string {
  const dv = new DataView(new ArrayBuffer(8));
  if (wasm === "f32") {
    dv.setFloat32(0, v);
    return `${dv.getUint32(0)}`;
  }
  dv.setFloat64(0, v);
  return `${dv.getBigUint64(0)}`;
}

/**
 * The RC machine's managed rows over one local table: the plain heap slots
 * AND the guarded inline enum's group slots — exactly the set rc.ts's
 * isManagedSlot consumes at calls, stores and returns (`isGuardedInlineEnum`
 * because a guarded group is never a heap pointer: its `heap` flag is
 * false, and the plain-flag reads miss it). A const writing a managed row
 * is a CONSUMABLE value: a call consumes every managed argument position,
 * so commoning the const would hand one row to two consuming positions in
 * one call (or repoint a second read at a row an earlier call already
 * consumed) — the use-after-move the balance verifier throws on. The
 * trampoline entry wrappers' `$tco.seed` temps are exactly that shape:
 * several null seeds of one wrapper share the const's key, and a guarded
 * enum seed among them made the wrapper's call name its slot twice.
 */
function managedSlots(locals: readonly IrLocal[]): Set<number> {
  const out = new Set<number>();
  for (const l of locals) {
    if (l === undefined) continue;
    if (l.heap === true || isGuardedInlineEnum(l.type)) out.add(l.index);
  }
  return out;
}

/** The pure, untracked-scalar ops GVN may common, with their value key.
 * `managed` carries the function's managed rows (see `managedSlots`): a
 * const into one is refused on both faces — as a representative (a second
 * arg position would name its consumed row) and as a site (its uses would
 * repoint at a foreign row, the same refusal the heap flag spells for the
 * plain heap rows). */
function pureKey(s: OirInstr, managed: ReadonlySet<number>): string | undefined {
  const raw = s.raw;
  if (s.dst !== null && (s.dst.heap || managed.has(s.dst.slot))) return undefined;
  if (s.operands.some((o) => o.heap)) return undefined;
  const operandIds = s.operands.map((o) => o.id).join(",");
  switch (raw.k) {
    case "const":
      if (raw.wasm === "f32" || raw.wasm === "f64") return `const|${raw.wasm}|${floatConstBits(raw.wasm, raw.value as number)}`;
      if (raw.wasm === "v128") return undefined;
      // The key reads the value through constVal's normalization, so a
      // literal's unsigned spelling and a folded signed word of the same
      // bits common to one def (two spellings, one value).
      return `const|${raw.wasm}|${String(constVal(raw.wasm, raw.value).v)}`;
    case "binop":
      // Every scalar binop commons on identical operand VALUES: with the
      // same operands a trapping site (division by zero, MIN / -1) is
      // unreachable past the first trap, and an overflow-checked site's
      // check already validated the same operands — the MIR GVN-lite's
      // exactness law. The narrow mask rides the key: a masked result is
      // a different computation from the unmasked one.
      if (raw.wasm === "v128") return undefined;
      return `binop|${raw.op}|${raw.wasm}|${maskKeyOf(raw.mask)}|${operandIds}`;
    case "unop":
      if (raw.wasm === "v128") return undefined;
      return `unop|${raw.op}|${raw.wasm}|${maskKeyOf(raw.mask)}|${operandIds}`;
    case "convert":
      if (raw.from.kind !== "prim" || raw.to.kind !== "prim") return undefined;
      return `convert|${raw.from.name}|${raw.to.name}|${operandIds}`;
    case "convertInt":
      return `convertInt|${raw.to}|${operandIds}`;
    case "reinterpret":
      if (raw.wasm === "v128") return undefined;
      return `reinterpret|${raw.wasm}|${operandIds}`;
    default:
      return undefined;
  }
}

export interface FoldGvnReport {
  /** Operations folded to constants. */
  folded: number;
  /** Pure computations commoned to a dominating def. */
  commoned: number;
}

/**
 * The bounded dead-binding cleanup, the moved constprop step's own (the
 * shape strength.ts's post-pass DCE established and the MIR pass's
 * cleanupOrphans carried): a fold or a common takes the last reader away
 * from the rewritten instruction's operands, and write-once pure scalar
 * producers with no reader left anywhere are marked dead, cascading
 * through their own operands. Only the declared-pure scalar kinds are
 * removable — no heap traffic, no control flow, no trap, no call — so
 * everything removed is computation the balance verifier need not see
 * (the legalizer skips dead instructions; the materialized body is the
 * original minus the orphans).
 *
 * On the SSA form the cleanup is simpler than the MIR pass's: a slot copy
 * has dissolved into a def-use edge, so `loadLocal`/`storeLocal` producers
 * do not exist here — an unread value's producer becomes an unread value,
 * and the cascade is a use-count walk over the value graph. Block-argument
 * hand-offs, spill sources, branch conditions and return sources are uses
 * (an edge-counted value never prunes); a value used only by a dead
 * instruction loses that use when the instruction dies.
 */
function pruneOrphans(oir: OirFunc, managed: ReadonlySet<number>): void {
  // The instrumented build's step-site spill rows (oir.stepSpillRows): the
  // rows the sites' snapshots name for the frame's spillable locals. The
  // spill each site spells reads these rows at the park — a use the
  // optimizer must respect — so a named row's definition may not die here
  // even when every folded read left it: the folded reads rematerialized
  // their constants at the use sites in OTHER rows, and the site's park
  // would spill a row nobody writes (the panel rendering 0 where the
  // program computes with the value). Absent on every release body (no
  // sites, no snapshots), so the guard is inert there.
  const spillRows = oir.stepSpillRows;
  const removable = (s: OirInstr): boolean => {
    if (s.dead || s.dst === null || s.dst.heap) return false;
    if (spillRows !== undefined && (spillRows.has(s.dst.slot) || (s.dst2 !== undefined && spillRows.has(s.dst2.slot)))) {
      return false;
    }
    // The integer division and remainder shapes ride the pure key for GVN
    // (a second identical site is unreachable past the first trap) but they
    // are not removable: the FIRST site's trap is observable behavior, and
    // an unused `1 / 0` still ends the run — deleting it answers the wrong
    // program (the trap's record never written, the unwinding never
    // started). The MIR cleanup's own removable law (const, loadLocal,
    // storeLocal only) refused every trap by construction; this keeps the
    // refusal exact on the OIR form — the only pure-key kinds that can
    // trap. The float shapes of the same op names cannot (wasm division by
    // zero answers +-Infinity/NaN, and rem/udiv/urem are never emitted on
    // floats), so a dead float division still prunes.
    const raw = s.raw;
    if (raw.k === "binop" && (raw.wasm === "i32" || raw.wasm === "i64")) {
      if (raw.op === "div" || raw.op === "rem" || raw.op === "udiv" || raw.op === "urem") return false;
    }
    return pureKey(s, managed) !== undefined;
  };
  // Use counts over the LIVE instructions and the terminators (the same
  // enumeration OirUseIndex builds: operands, dst2, conditions, edge args,
  // spill sources, return values).
  const counts = new Map<OirValue, number>();
  const note = (v: OirValue | undefined): void => {
    if (v === undefined) return;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  };
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (const o of s.operands) note(o);
      if (s.dst2 !== undefined) note(s.dst2);
    }
    const t = b.term;
    if (t === null) continue;
    if (t.k === "branch") {
      note(t.cond);
      const edges = t.shape === "switch" ? t.edges : [t.t, t.f];
      for (const edge of edges) {
        for (const a of edge.args) note(a);
      }
    }
    if (t.k === "jump") {
      for (const a of t.edge.args) note(a);
      for (const rec of t.edge.spill ?? []) note(rec.src);
    }
    if (t.k === "return" && t.val !== null) note(t.val);
  }
  const defOf = (v: OirValue | undefined): OirInstr | undefined =>
    v !== undefined && v.kind === "instr" && v.instr !== undefined && !v.instr.dead ? v.instr : undefined;
  // The cascade: a candidate with zero uses dies, its operands' counts
  // drop, and a producer whose count hit zero joins the worklist. A value
  // read by a terminator or an edge never reaches zero.
  const work: OirInstr[] = [];
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (removable(s) && (counts.get(s.dst!) ?? 0) === 0) work.push(s);
    }
  }
  while (work.length > 0) {
    const s = work.pop()!;
    if (s.dead || s.dst === null) continue;
    if ((counts.get(s.dst) ?? 0) !== 0) continue; // pushed twice; the first pop killed it
    s.dead = true;
    for (const o of s.operands) {
      const c = counts.get(o);
      if (c === undefined) continue; // already at zero
      if (c > 1) {
        counts.set(o, c - 1);
        continue;
      }
      counts.delete(o);
      const prod = defOf(o);
      if (prod !== undefined && removable(prod)) work.push(prod);
    }
  }
}

/** The fold-and-GVN rewrite: fold the declared table's constant
 * computations (block arguments whose every incoming edge hands the same
 * constant fold as that constant — the join-merge law's positive half),
 * then common pure non-heap computations whose identical def dominates
 * them (global value numbering over the def-use graph), then prune the
 * orphans the rewrites left behind. */
export function foldAndGvn(oir: OirFunc): FoldGvnReport {
  const report: FoldGvnReport = { folded: 0, commoned: 0 };
  // The managed rows (rc.ts's isManagedSlot twin — see `managedSlots`):
  // computed once, read by the GVN's pure-key gate and the orphan cleanup.
  const managed = managedSlots(oir.locals);
  const agreed = agreeingParamConsts(oir);
  // Constant folding, one pass over every instruction.
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (foldOne(s, agreed)) report.folded++;
    }
  }
  // Scoped GVN over the dominator tree, walked on an explicit frame
  // stack (the deep match chains make a recursive walk overflow). A
  // value commoned from an outer scope dominates every inner scope by
  // construction. The one boundary the walk keeps: a loop BODY's scopes
  // do not inherit ANY loop's condition region — the downstream loop
  // rewrites own the loop spelling, and the counting-loop full unroll
  // deletes the condition instructions outright, so a body instruction
  // reading a condition-defined temp is a shape their contracts never
  // held. Values defined BEFORE the loop still reach the body; the
  // region frames are the ones that stop. Each frame carries the set of
  // block ids whose scopes it must skip, so the body's subtree — its
  // nested blocks and its own nested loops' bodies included — never sees
  // a region scope. The commoning fixup rides the incremental use index
  // (form.ts): each rewrite touches only the commoned value's own uses.
  const regionOfBody = new Map<number, boolean>(); // body-chain child block id -> the descent excludes the regions
  const allRegionIds = new Set<number>();
  const collectRegion = (blocks: OirBlock[], into: Set<number>): void => {
    for (const b of blocks) {
      if (into.has(b.id)) continue;
      into.add(b.id);
      const t = b.term;
      if (t === null) continue;
      if (t.k === "branch") {
        if (t.shape === "if") {
          collectRegion(t.thenChain, into);
          collectRegion(t.elseChain, into);
        } else if (t.shape === "switch") {
          for (const c of t.caseChains) collectRegion(c, into);
          collectRegion(t.fallbackChain, into);
        } else if (t.shape === "while") {
          // A `while` inside a condition region contributes its whole
          // condition region — a loop nested in a condition is still the
          // region's own machinery.
          collectRegion(t.condChain, into);
        }
      } else if (t.k === "jump" && t.enter !== undefined) {
        collectRegion(t.enter.bodyChain, into);
      }
    }
  };
  for (const b of oir.blocks) {
    if (b.term !== null && b.term.k === "branch" && b.term.shape === "while") {
      const region = new Set<number>();
      collectRegion(b.term.condChain, region);
      for (const id of region) allRegionIds.add(id);
      for (const child of b.term.bodyChain) regionOfBody.set(child.id, true);
    }
  }
  // The materializer spells reads by SLOT (the value's slot names the row
  // the defining instruction writes), so a representative is legal only
  // while its row still holds its value. A row the MIR reused for a later
  // def breaks that: commoning a loop site to an entry-block constant
  // whose slot the entry block redefines afterwards would spell the loop's
  // read at the reused row and read the wrong constant. The legacy pass's
  // value-number check guarded the same hazard; over the SSA form the
  // equivalent, checked once per slot: a representative's row must have
  // exactly one defining instruction in the whole function. Rows written
  // several times by path-disjoint writers (the block-argument rows: one
  // edge store per incoming edge) keep the discipline and stay eligible;
  // GVN only ever records instruction values as representatives, never
  // parameters.
  const slotDefs = new Map<number, number>();
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dst === null) continue;
      slotDefs.set(s.dst.slot, (slotDefs.get(s.dst.slot) ?? 0) + 1);
    }
  }
  const repSafe = (hit: OirValue): boolean =>
    hit.kind === "instr" && slotDefs.get(hit.slot) === 1;
  // The step-spell law (the MIR pass's storeFed set, ported): a
  // computation whose destination value is a block-argument hand-off is
  // never commoned away. The downstream loop passes read the canonical
  // update spelling — the carrier's own write at the handing site — and
  // commoning the step would splice the write onto the earlier twin's
  // position (or leave the hand-off to the naive edge store, a shape
  // those gates refuse). The MIR pass's law was function-wide over
  // storeLocal feeds; on the SSA form the storeLocal spelling a rewrite
  // must preserve is exactly the edge hand-off.
  const handOffs = new Set<OirValue>();
  for (const b of oir.blocks) {
    for (const e of b.edgesIn) {
      for (const a of e.args) handOffs.add(a);
    }
  }
  const uses = new OirUseIndex(oir);
  // The visible-scope index: every recorded representative on the current
  // dominator-tree path, keyed by its value key, each entry naming its
  // defining block. A lookup reads the top entry whose block is visible
  // (not in the descent's loop-region exclusion — the current block's own
  // entries always are) — O(entries per key) instead of a walk over the
  // frame chain, which a 20000-deep match chain made O(depth) per
  // instruction (the GVN's second quadratic, after the per-commons fixup
  // the use index cured).
  const visible = new Map<string, { value: OirValue; block: OirBlock }[]>();
  const lookup = (key: string, cur: OirBlock, exclude: Set<number>): OirValue | undefined => {
    const list = visible.get(key);
    if (list === undefined) return undefined;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i]!;
      if (e.block !== cur && exclude.has(e.block.id)) continue;
      return e.value;
    }
    return undefined;
  };
  interface GvnFrame {
    block: OirBlock;
    childIdx: number;
    /** The keys this frame's block recorded (popped when the frame ends). */
    keys: string[];
    /** Block ids whose scopes are invisible here — the loop regions
     * every body subtree excludes. */
    exclude: Set<number>;
  }
  const frames: GvnFrame[] = [];
  frames.push({ block: oir.entry, childIdx: 0, keys: [], exclude: new Set() });
  while (frames.length > 0) {
    const fr = frames[frames.length - 1]!;
    if (fr.childIdx === 0) {
      fr.childIdx = 1;
      for (const s of fr.block.instrs) {
        if (s.dead || s.dst === null) continue;
        const key = pureKey(s, managed);
        if (key === undefined) continue;
        const hit = lookup(key, fr.block, fr.exclude);
        // A step-site spill row keeps its own def: the site's snapshot names
        // the row (the row the spill reads at the park), and commoning this
        // def away would leave the row unwritten — the park spilling a row
        // nobody writes (see oir.stepSpillRows). Absent on release bodies.
        if (hit !== undefined && !handOffs.has(s.dst) && oir.stepSpillRows?.has(s.dst.slot) !== true) {
          uses.replace(s.dst, hit);
          s.dead = true;
          report.commoned++;
          continue;
        }
        // A reused row cannot serve as a representative: record only a
        // single-def site, so a later lookup never repoints a read at a
        // row a redefinition may have taken in between.
        if (repSafe(s.dst)) {
          let list = visible.get(key);
          if (list === undefined) visible.set(key, (list = []));
          list.push({ value: s.dst, block: fr.block });
          fr.keys.push(key);
        }
      }
      continue;
    }
    const children = oir.domChildren.get(fr.block.id) ?? [];
    const ci = fr.childIdx - 1;
    if (ci >= children.length) {
      for (const key of fr.keys) visible.get(key)!.pop();
      frames.pop();
      continue;
    }
    fr.childIdx++;
    const child = children[ci]!;
    // The loop body starts without ANY loop region's frames; every
    // other descent inherits the enclosing exclusions unchanged.
    const exclude = regionOfBody.get(child.id) === true ? new Set<number>(allRegionIds) : fr.exclude;
    frames.push({ block: child, childIdx: 0, keys: [], exclude });
  }
  // The bounded cleanup: the rewrites' orphaned producers die before the
  // legalizer materializes them.
  pruneOrphans(oir, managed);
  return report;
}
