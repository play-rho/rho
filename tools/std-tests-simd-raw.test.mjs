/**
 * The std/simd/raw wrapper census: EVERY `#[cfg(simd)] pub fn` of
 * packages/std/src/simd/raw.rho compiled and run at least once through the
 * real pipeline, its answer pinned lane for lane against a hand-computed
 * JavaScript twin of the wasm instruction the wrapper spells.
 *
 * - the census law: the unit's pub fn list is parsed out of the source at
 *   harness start, so a wrapper added without a census entry reds the
 *   census test and a name drift between the table and the unit reds the
 *   same way (the mathsimd FUNCTIONS lesson: static audits cannot see
 *   dynamic surfaces, so this harness walks the unit itself);
 * - per-wrapper blocks: each wrapper is called once with constants that
 *   vary per lane (never uniform splats, so a swapped argument pair — the
 *   shrS/shrU twin class, the swizzle's data/index order — cannot hide),
 *   and the printed lanes must equal the twin's values BIT for BIT
 *   (integer lanes exact, float lanes exact by construction: every float
 *   input below is chosen so the IEEE answer is exactly representable, so
 *   no rounding bound is needed anywhere);
 * - the i16x8 and i8x16 inputs ride the narrow ops (the only constructors
 *   the surface offers that vary per lane), spelled in the SIGNED form of the
 *   unsigned bit pattern the unsigned-view ops read — a lane at or above
 *   the narrow range would saturate in the builder, so every input below
 *   stays inside it and the unsigned lanes carry their u16/u8 values
 *   through their signed spellings;
 * - the window and store wrappers: the load wrappers print the loaded
 *   lanes; the store wrappers write through the wrapper and the bytes are
 *   read back through the carrier's element access — an independent path,
 *   never the matching load wrapper alone; the two Bytes blocks cross
 *   families (an f32 store read back as i32 lanes), the raw surface's own
 *   reinterpretation law;
 * - the inlining law, whole instead of sampled: every census batch is a
 *   compiled project whose merged IR may carry ZERO calls naming a `raw.`
 *   wrapper — all 162 one-liners inline into their callers;
 * - the formatter law: every batch is folded through `format()` and the
 *   PRINTED form is what compiles and runs (fmt∘fmt idempotence asserted),
 *   so a shape the printer cannot reproduce reds here with it;
 * - every batch run is leak-free (`__rho_live_objects() == 0`), the RC
 *   balance verified at compile;
 * - the engine gate: the lane families are the simd tier, so the batch
 *   describe joins the house load gate (`std-test-shared`'s `loadSkip`)
 *   with the compiler suite's own simd guard — `simdSupported()`, the
 *   v128 feature probe the `features.test.ts` true pins skip on — and
 *   skips with the named reason when this engine cannot validate the
 *   probe; the pure-source census above still pins the unit's surface.
 *
 * A wrapper that fails to compile or answers a wrong bit is a REAL bug:
 * the failing lane names the wrapper and prints the got/want bits.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { loadSkip, stdDir, testsDir } from "./std-test-shared.mjs";
import {
  compileProject,
  format,
  instantiateRho,
  simdSupported,
} from "../packages/compiler/dist/src/index.js";

// ------------------------------------------------------------ the census --

const RAW_SOURCE = readFileSync(join(stdDir, "simd", "raw.rho"), "utf8");

// Every wrapper is `#[cfg(simd)]` directly above its `pub fn` — the gate
// attribute is part of the signature this census walks.
const SIG_RE = /#\[cfg\(simd\)\]\npub fn ([A-Za-z0-9]+)\(([^)]*)\) -> ([^{]+)\{/g;

const WRAPPERS = [...RAW_SOURCE.matchAll(SIG_RE)].map((m) => ({
  name: m[1],
  params: m[2],
  ret: m[3].trim(),
}));

const WRAPPER_NAMES = WRAPPERS.map((w) => w.name);
const WRAPPER_COUNT = WRAPPERS.length;

// --------------------------------------------------------- bit plumbing --

const f64buf = new Float64Array(1);
const u64view = new BigUint64Array(f64buf.buffer);
const f32buf = new Float32Array(1);
const u32view = new Uint32Array(f32buf.buffer);

const f32bits = (v) => {
  f32buf[0] = Math.fround(v);
  return u32view[0];
};
const f64bits = (v) => {
  f64buf[0] = v;
  return u64view[0];
};

const wrapI32 = (v) => v | 0;
const wrapI16 = (v) => {
  const u = v & 0xffff;
  return u >= 0x8000 ? u - 0x10000 : u;
};
const wrapI8 = (v) => {
  const u = v & 0xff;
  return u >= 0x80 ? u - 0x100 : u;
};
const satI16 = (v) => Math.min(32767, Math.max(-32768, v));
const satI8 = (v) => Math.min(127, Math.max(-128, v));
const popcount8 = (v) => {
  let c = 0;
  let u = v & 0xff;
  while (u !== 0) {
    c += u & 1;
    u >>= 1;
  }
  return c;
};
// The wasm nearest: ties to even (Math.round rounds half toward +inf).
const nearestEven = (x) => {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
};

// The i64 lanes ride BigInt (the printed spelling is signed decimal).
const I64_MOD = 18446744073709551616n;
const wrapI64 = (v) => {
  const u = ((v % I64_MOD) + I64_MOD) % I64_MOD;
  return u >= 9223372036854775808n ? u - I64_MOD : u;
};
const toU64 = (v) => (v < 0n ? v + I64_MOD : v);

const maskOf = (cond) => (cond ? -1 : 0);
const u16 = (v) => v & 0xffff;
const u8v = (v) => v & 0xff;

// ------------------------------------------------------------ the lanes --

const F32_A = [1.0, 2.0, 3.5, 4.0];
const F32_B = [0.5, 2.5, 3.5, 8.0];
const F32_DIV_B = [2.0, 1.0, 7.0, 8.0];
const F32_SQRT_A = [4.0, 9.0, 16.0, 25.0];
const F32_ROUND_A = [1.2, -1.2, 1.0, -1.0];
const F32_NEAREST_A = [1.5, 2.5, 3.5, 0.5];
const F32_TRUNC_A = [1.9, -1.9, 1e30, -1e30];

const F64_A = [1.5, 2.5];
const F64_B = [0.25, 3.5];
const F64_DIV_B = [0.5, 2.5];
const F64_SQRT_A = [4.0, 2.25];
const F64_ROUND_A = [1.2, -1.2];
const F64_NEAREST_A = [1.5, 2.5];

const I32_A = [1, -2, 3, -4];
const I32_B = [5, -2, -7, 8];

const I64_A = [1n, -2n];
const I64_B = [5n, -2n];

// The i16 lanes in their signed spellings; the U-view tables carry their
// unsigned values through the minus-65536 spelling (40000 as -25536 and so
// on), so the narrow builders stay exact and the u16 reads see the bits.
const I16_A = [5, -200, 300, -400, 1000, 2000, -11, 4000];
const I16_B = [5, 6, -7, 8, 9, 10, -11, 12];
const I16_SAT_A = [20000, -20000, 30000, -30000, 1, -1, 0, 32767];
const I16_SAT_B = [20000, -20000, 30000, -30000, 1, 1, 0, -1];
const I16_SAT_SUB_B = [-20000, 20000, -30000, 30000, -1, 1, 0, 0];
const I16_U_A = [-25536, 0, -1, 1, 100, 200, 300, 400]; // u16: 40000, 0, 65535, 1, ...
const I16_U_B = [-25536, 0, 1, -1, 1, 1, 1, 1]; // u16: 40000, 0, 1, 65535, ...
const I16_U_SUB_A = [1, -1, 100, 200, 300, 400, 500, 600]; // u16: 1, 65535, ...
const I16_U_SUB_B = [2, 1, 300, 100, 1, 1, 1, 1];
const I16_AVGR_A = [100, -2, 0, 255, 7, 8, 9, 10]; // u16: 100, 65534, ...
const I16_AVGR_B = [200, -1, 1, 255, 8, 9, 10, 11]; // u16: 200, 65535, ...

// The i8 lanes, same law: the U-view tables spell 255 as -1 and friends.
const I8_A = [16, -2, 3, -4, 5, -6, 7, -8, 9, -10, 11, -12, 13, -14, 15, -16];
const I8_B = [16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const I8_SAT_A = [127, -128, 100, -100, 1, -1, 0, 127, -128, 1, 0, -1, 127, -128, 0, 0];
const I8_SAT_B = [1, -1, 100, -100, 1, -1, 0, 127, -128, -2, 0, 1, 2, -2, 0, 0];
const I8_SAT_SUB_B = [-128, 127, -100, 100, -1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const I8_U_A = [-2, 0, -1, 1, 100, -56, 0, 0, -6, 10, -1, 127, 1, 2, 3, 4]; // u8: 254, 0, 255, ...
const I8_U_B = [2, 0, 1, -1, 1, 1, 0, 0, 5, 5, 0, 0, -2, -3, -4, -5]; // u8: ..., 254, 253, 252, 251
const I8_U_SUB_A = [1, -1, 100, -56, 7, 8, 9, 10, 0, 1, 2, 3, 4, 5, 6, 7]; // u8: 1, 255, 100, 200, ...
const I8_U_SUB_B = [2, 1, 44, 100, 8, 8, 8, 8, 1, 1, 1, 1, 1, 1, 1, 1]; // the 44 carries u8 300's own byte
const I8_AVGR_A = [100, -1, 0, 1, 7, 8, 9, 10, 0, 1, 2, 3, 4, 5, 6, 7]; // u8: 100, 255, ...
const I8_AVGR_B = [101, -1, 2, 2, 8, 8, 8, 8, 0, 1, 2, 3, 4, 5, 6, 7];
const I8_POPCNT_A = [0, 127, 5, -1, 42, -85, 15, -16, 0, 100, -100, 3, -3, 90, -90, 1];
const I8_SWIZZLE_DATA = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
// The swizzle's index lanes ride the u8 view: an index whose u8 reading
// sits at or above 16 answers 0 — 100 covers the 16..255 band, and -1 (the
// u8 spelling of 255) covers the high half without leaving the i8 range.
const I8_SWIZZLE_IDX = [3, 100, 1, -1, 0, 15, 15, 2, 7, 6, 5, 4, 3, 2, 1, 0];

// The narrow ops are the only constructors for the i16x8 and i8x16
// families that vary per lane; every lane above stays inside the narrow
// range so the builders carry the exact values the tables name.
const vf32 = (arr) => `raw.loadF32x4([${arr.join(", ")}], 0)`;
const v32 = (arr) => `raw.loadI32x4([${arr.join(", ")}], 0)`;
const vf64 = (arr) => `raw.loadF64x2([${arr.join(", ")}], 0)`;
const v64 = (arr) => `raw.loadI64x2([${arr.join(", ")}], 0)`;
const vi16 = (arr) =>
  `raw.i16x8NarrowI32x4S(${v32(arr.slice(0, 4))}, ${v32(arr.slice(4, 8))})`;
const vi8 = (arr) =>
  `raw.i8x16NarrowI16x8S(${vi16(arr.slice(0, 8))}, ${vi16(arr.slice(8, 16))})`;

// ------------------------------------------------- the block vocabulary --

const LANES_OF_VIEW = { f32: 4, f64: 2, i32: 4, i64: 2, i16s: 8, i16u: 8, i8s: 16, i8u: 16 };

const EXTRACT = {
  f32: (t, i) => `${t}.f32x4ExtractLane(${i}).toBits()`,
  f64: (t, i) => `${t}.f64x2ExtractLane(${i}).toBits()`,
  i32: (t, i) => `${t}.i32x4ExtractLane(${i})`,
  i64: (t, i) => `${t}.i64x2ExtractLane(${i})`,
  i16s: (t, i) => `${t}.i16x8ExtractLaneS(${i})`,
  i16u: (t, i) => `${t}.i16x8ExtractLaneU(${i})`,
  i8s: (t, i) => `${t}.i8x16ExtractLaneS(${i})`,
  i8u: (t, i) => `${t}.i8x16ExtractLaneU(${i})`,
};

// The printed line, normalized to the comparison domain: float lanes to
// their unsigned bit BigInts (both toBits spellings are SIGNED — the f32
// one an i32, the f64 one an i64), the integer lanes to their printed
// values.
function parseLane(view, line) {
  const b = BigInt(line);
  if (view === "f32") return b < 0n ? b + 0x100000000n : b;
  if (view === "f64") return b < 0n ? b + 0x10000000000000000n : b;
  return b;
}

// A twin's lane value, normalized the same way.
function laneBits(view, v) {
  if (view === "f32") return BigInt(f32bits(v));
  if (view === "f64") return BigInt(f64bits(v));
  return BigInt(v);
}

// ------------------------------------------------------------ the twins --

const F32_BIN = {
  f32x4Add: (a, b) => Math.fround(a + b),
  f32x4Sub: (a, b) => Math.fround(a - b),
  f32x4Mul: (a, b) => Math.fround(a * b),
  f32x4Div: (a, b) => Math.fround(a / b),
  f32x4Min: (a, b) => Math.min(a, b),
  f32x4Max: (a, b) => Math.max(a, b),
};
const F32_UN = {
  f32x4Abs: (a) => Math.abs(a),
  f32x4Neg: (a) => -a,
  f32x4Sqrt: (a) => Math.sqrt(a),
  f32x4Ceil: (a) => Math.ceil(a),
  f32x4Floor: (a) => Math.floor(a),
  f32x4Trunc: (a) => Math.trunc(a),
  f32x4Nearest: (a) => nearestEven(a),
};
const F32_CMP = {
  f32x4Eq: (a, b) => maskOf(a === b),
  f32x4Ne: (a, b) => maskOf(a !== b),
  f32x4Lt: (a, b) => maskOf(a < b),
  f32x4Le: (a, b) => maskOf(a <= b),
  f32x4Gt: (a, b) => maskOf(a > b),
  f32x4Ge: (a, b) => maskOf(a >= b),
};

const F64_BIN = {
  f64x2Add: (a, b) => a + b,
  f64x2Sub: (a, b) => a - b,
  f64x2Mul: (a, b) => a * b,
  f64x2Div: (a, b) => a / b,
  f64x2Min: (a, b) => Math.min(a, b),
  f64x2Max: (a, b) => Math.max(a, b),
};
const F64_UN = {
  f64x2Abs: (a) => Math.abs(a),
  f64x2Neg: (a) => -a,
  f64x2Sqrt: (a) => Math.sqrt(a),
  f64x2Ceil: (a) => Math.ceil(a),
  f64x2Floor: (a) => Math.floor(a),
  f64x2Trunc: (a) => Math.trunc(a),
  f64x2Nearest: (a) => nearestEven(a),
};
const F64_CMP = {
  f64x2Eq: (a, b) => maskOf(a === b),
  f64x2Ne: (a, b) => maskOf(a !== b),
  f64x2Lt: (a, b) => maskOf(a < b),
  f64x2Le: (a, b) => maskOf(a <= b),
  f64x2Gt: (a, b) => maskOf(a > b),
  f64x2Ge: (a, b) => maskOf(a >= b),
};

const I32_BIN = {
  i32x4Add: (a, b) => wrapI32(a + b),
  i32x4Sub: (a, b) => wrapI32(a - b),
  i32x4Mul: (a, b) => wrapI32(a * b),
  i32x4And: (a, b) => wrapI32(a & b),
  i32x4Or: (a, b) => wrapI32(a | b),
  i32x4Xor: (a, b) => wrapI32(a ^ b),
  i32x4MinS: (a, b) => Math.min(a, b),
  i32x4MaxS: (a, b) => Math.max(a, b),
  i32x4MinU: (a, b) => wrapI32(Number(u32v(a) < u32v(b) ? u32v(a) : u32v(b))),
  i32x4MaxU: (a, b) => wrapI32(Number(u32v(a) > u32v(b) ? u32v(a) : u32v(b))),
};
const u32v = (v) => BigInt.asUintN(32, BigInt(v | 0));

const I32_CMP = {
  i32x4Eq: (a, b) => maskOf(a === b),
  i32x4Ne: (a, b) => maskOf(a !== b),
  i32x4LtS: (a, b) => maskOf(a < b),
  i32x4GtS: (a, b) => maskOf(a > b),
  i32x4LeS: (a, b) => maskOf(a <= b),
  i32x4GeS: (a, b) => maskOf(a >= b),
  i32x4LtU: (a, b) => maskOf(u32v(a) < u32v(b)),
  i32x4GtU: (a, b) => maskOf(u32v(a) > u32v(b)),
  i32x4LeU: (a, b) => maskOf(u32v(a) <= u32v(b)),
  i32x4GeU: (a, b) => maskOf(u32v(a) >= u32v(b)),
};

const I64_BIN = {
  i64x2Add: (a, b) => wrapI64(a + b),
  i64x2Sub: (a, b) => wrapI64(a - b),
  i64x2Mul: (a, b) => wrapI64(a * b),
  i64x2And: (a, b) => wrapI64(a & b),
  i64x2Or: (a, b) => wrapI64(a | b),
  i64x2Xor: (a, b) => wrapI64(a ^ b),
};
const I64_CMP = {
  i64x2Eq: (a, b) => maskOf(a === b),
  i64x2Ne: (a, b) => maskOf(a !== b),
  i64x2LtS: (a, b) => maskOf(a < b),
  i64x2GtS: (a, b) => maskOf(a > b),
  i64x2LeS: (a, b) => maskOf(a <= b),
  i64x2GeS: (a, b) => maskOf(a >= b),
};

const I16_BIN = {
  i16x8Add: (a, b) => wrapI16(a + b),
  i16x8Sub: (a, b) => wrapI16(a - b),
  i16x8Mul: (a, b) => wrapI16(a * b),
  i16x8AddSatS: (a, b) => satI16(a + b),
  i16x8SubSatS: (a, b) => satI16(a - b),
  i16x8AddSatU: (a, b) => Math.min(65535, u16(a) + u16(b)),
  i16x8SubSatU: (a, b) => Math.max(0, u16(a) - u16(b)),
  i16x8MinS: (a, b) => Math.min(a, b),
  i16x8MaxS: (a, b) => Math.max(a, b),
  i16x8MinU: (a, b) => Math.min(u16(a), u16(b)),
  i16x8MaxU: (a, b) => Math.max(u16(a), u16(b)),
  i16x8AvgrU: (a, b) => (u16(a) + u16(b) + 1) >> 1,
  i16x8Q15MulrSatS: (a, b) => satI16(((a * b + 0x4000) | 0) >> 15),
};
const I16_CMP = {
  i16x8Eq: (a, b) => maskOf(a === b),
  i16x8Ne: (a, b) => maskOf(a !== b),
  i16x8LtS: (a, b) => maskOf(a < b),
  i16x8GtS: (a, b) => maskOf(a > b),
  i16x8LeS: (a, b) => maskOf(a <= b),
  i16x8GeS: (a, b) => maskOf(a >= b),
  i16x8LtU: (a, b) => maskOf(u16(a) < u16(b)),
  i16x8GtU: (a, b) => maskOf(u16(a) > u16(b)),
  i16x8LeU: (a, b) => maskOf(u16(a) <= u16(b)),
  i16x8GeU: (a, b) => maskOf(u16(a) >= u16(b)),
};

const I8_BIN = {
  i8x16Add: (a, b) => wrapI8(a + b),
  i8x16Sub: (a, b) => wrapI8(a - b),
  i8x16AddSatS: (a, b) => satI8(a + b),
  i8x16SubSatS: (a, b) => satI8(a - b),
  i8x16AddSatU: (a, b) => Math.min(255, u8v(a) + u8v(b)),
  i8x16SubSatU: (a, b) => Math.max(0, u8v(a) - u8v(b)),
  i8x16MinS: (a, b) => Math.min(a, b),
  i8x16MaxS: (a, b) => Math.max(a, b),
  i8x16MinU: (a, b) => Math.min(u8v(a), u8v(b)),
  i8x16MaxU: (a, b) => Math.max(u8v(a), u8v(b)),
  i8x16AvgrU: (a, b) => (u8v(a) + u8v(b) + 1) >> 1,
};
const I8_CMP = {
  i8x16Eq: (a, b) => maskOf(a === b),
  i8x16Ne: (a, b) => maskOf(a !== b),
  i8x16LtS: (a, b) => maskOf(a < b),
  i8x16GtS: (a, b) => maskOf(a > b),
  i8x16LeS: (a, b) => maskOf(a <= b),
  i8x16GeS: (a, b) => maskOf(a >= b),
  i8x16LtU: (a, b) => maskOf(u8v(a) < u8v(b)),
  i8x16GtU: (a, b) => maskOf(u8v(a) > u8v(b)),
  i8x16LeU: (a, b) => maskOf(u8v(a) <= u8v(b)),
  i8x16GeU: (a, b) => maskOf(u8v(a) >= u8v(b)),
};

// name -> { view, lanes: [A, B?], twin, builder, extraArgs? } — the twin
// reads one lane per position (a, b) and answers the value the printed
// lane must equal; the builder carries a lane array into the call (the
// float and 4/2-lane integer families load a window, the i16/i8 families
// narrow); extraArgs ride the call as scalar literals (the shifts' i32
// count operand).
const TWINS = {};
function register(table, view, A, B, builder) {
  for (const [name, twin] of Object.entries(table)) {
    TWINS[name] = { view, lanes: B === null || B === undefined ? [A] : [A, B], twin, builder };
  }
}

register(F32_BIN, "f32", F32_A, F32_B, vf32);
register(F32_UN, "f32", F32_SQRT_A, null, vf32);
register(F32_CMP, "i32", F32_A, F32_B, vf32);
TWINS.f32x4Ceil.lanes = [F32_ROUND_A];
TWINS.f32x4Floor.lanes = [F32_ROUND_A];
TWINS.f32x4Trunc.lanes = [F32_ROUND_A];
TWINS.f32x4Nearest.lanes = [F32_NEAREST_A];
TWINS.f32x4Div.lanes = [F32_A, F32_DIV_B];

register(F64_BIN, "f64", F64_A, F64_B, vf64);
register(F64_UN, "f64", F64_SQRT_A, null, vf64);
// The f64 compares answer the wasm lane masks as i32 lanes: each f64 lane's
// mask spans TWO i32 lanes, so the printed lane i reads the compare of f64
// lane i >> 1.
for (const [name, twin] of Object.entries(F64_CMP)) {
  TWINS[name] = {
    view: "i32",
    lanes: [F64_A, F64_B],
    builder: vf64,
    laneMap: (i) => i >> 1,
    twin: (a, b) => maskOf(twin(a, b)),
  };
}
TWINS.f64x2Ceil.lanes = [F64_ROUND_A];
TWINS.f64x2Floor.lanes = [F64_ROUND_A];
TWINS.f64x2Trunc.lanes = [F64_ROUND_A];
TWINS.f64x2Nearest.lanes = [F64_NEAREST_A];
TWINS.f64x2Div.lanes = [F64_A, F64_DIV_B];

register(I32_BIN, "i32", I32_A, I32_B, v32);
register(I32_CMP, "i32", I32_A, I32_B, v32);
// The shifts take the count in an i32 operand, not a lane — the count
// literal rides the call and the twin bakes the same count in.
TWINS.i32x4Shl = { view: "i32", lanes: [I32_A], twin: (a) => wrapI32(a << 3), builder: v32, extraArgs: ["3"] };
TWINS.i32x4ShrS = { view: "i32", lanes: [I32_A], twin: (a) => wrapI32(a >> 1), builder: v32, extraArgs: ["1"] };
TWINS.i32x4ShrU = { view: "i32", lanes: [I32_A], twin: (a) => wrapI32(a >>> 1), builder: v32, extraArgs: ["1"] };

register(I64_BIN, "i64", I64_A, I64_B, v64);
register(I64_CMP, "i64", I64_A, I64_B, v64);
TWINS.i64x2Shl = { view: "i64", lanes: [I64_A], twin: (a) => wrapI64(a << 2n), builder: v64, extraArgs: ["2"] };
TWINS.i64x2ShrS = { view: "i64", lanes: [I64_A], twin: (a) => a >> 1n, builder: v64, extraArgs: ["1"] };
TWINS.i64x2ShrU = { view: "i64", lanes: [I64_A], twin: (a) => wrapI64(toU64(a) >> 1n), builder: v64, extraArgs: ["1"] };

register(I16_BIN, "i16s", I16_A, I16_B, vi16);
register(I16_CMP, "i16s", I16_A, I16_B, vi16);
TWINS.i16x8AddSatS.lanes = [I16_SAT_A, I16_SAT_B];
TWINS.i16x8SubSatS.lanes = [I16_SAT_A, I16_SAT_SUB_B];
TWINS.i16x8AddSatU.view = "i16u";
TWINS.i16x8AddSatU.lanes = [I16_U_A, I16_U_B];
TWINS.i16x8SubSatU.view = "i16u";
TWINS.i16x8SubSatU.lanes = [I16_U_SUB_A, I16_U_SUB_B];
TWINS.i16x8MinU.view = "i16u";
TWINS.i16x8MaxU.view = "i16u";
TWINS.i16x8AvgrU.view = "i16u";
TWINS.i16x8AvgrU.lanes = [I16_AVGR_A, I16_AVGR_B];
TWINS.i16x8Shl = { view: "i16s", lanes: [I16_A], twin: (a) => wrapI16(a << 2), builder: vi16, extraArgs: ["2"] };
TWINS.i16x8ShrS = { view: "i16s", lanes: [I16_A], twin: (a) => a >> 1, builder: vi16, extraArgs: ["1"] };
TWINS.i16x8ShrU = { view: "i16u", lanes: [I16_A], twin: (a) => u16(a) >> 1, builder: vi16, extraArgs: ["1"] };
TWINS.i16x8Splat = { view: "i16s", scalar: "20000" };

register(I8_BIN, "i8s", I8_A, I8_B, vi8);
register(I8_CMP, "i8s", I8_A, I8_B, vi8);
TWINS.i8x16AddSatS.lanes = [I8_SAT_A, I8_SAT_B];
TWINS.i8x16SubSatS.lanes = [I8_SAT_A, I8_SAT_SUB_B];
TWINS.i8x16AddSatU.view = "i8u";
TWINS.i8x16AddSatU.lanes = [I8_U_A, I8_U_B];
TWINS.i8x16SubSatU.view = "i8u";
TWINS.i8x16SubSatU.lanes = [I8_U_SUB_A, I8_U_SUB_B];
TWINS.i8x16MinU.view = "i8u";
TWINS.i8x16MaxU.view = "i8u";
TWINS.i8x16AvgrU.view = "i8u";
TWINS.i8x16AvgrU.lanes = [I8_AVGR_A, I8_AVGR_B];
TWINS.i8x16Shl = { view: "i8s", lanes: [I8_A], twin: (a) => wrapI8(a << 1), builder: vi8, extraArgs: ["1"] };
TWINS.i8x16ShrS = { view: "i8s", lanes: [I8_A], twin: (a) => a >> 1, builder: vi8, extraArgs: ["1"] };
TWINS.i8x16ShrU = { view: "i8u", lanes: [I8_A], twin: (a) => u8v(a) >> 1, builder: vi8, extraArgs: ["1"] };
TWINS.i8x16Splat = { view: "i8s", scalar: "100" };
TWINS.i8x16Popcnt = { view: "i8u", lanes: [I8_POPCNT_A], twin: (a) => popcount8(a), builder: vi8 };
// The wasm swizzle law: the receiver is the data, the argument the indices
// — lane i answers data[indices[i]], and 0 for an index whose u8 reading
// sits at or above 16.
TWINS.i8x16Swizzle = {
  view: "i8s",
  lanes: [I8_SWIZZLE_DATA, I8_SWIZZLE_IDX],
  twin: (a, b) => (u8v(b) < 16 ? a : 0),
  builder: vi8,
  pairWise: false,
};

TWINS.f32x4Splat = { view: "f32", scalar: "3.5" };
TWINS.i32x4Splat = { view: "i32", scalar: "-7" };
TWINS.f64x2Splat = { view: "f64", scalar: "1.25" };
TWINS.i64x2Splat = { view: "i64", scalar: "4000000000" };

// The hand-pinned blocks: conversion, saturation and combining laws whose
// expected lane values are constants (the input spellings sit beside each
// entry in the emitted lines).
const BESPOKE = {
  f32x4ConvertI32x4S: { view: "f32", inputs: [v32(I32_A)], expect: I32_A.map((v) => f32bits(v)) },
  f32x4ConvertI32x4U: {
    view: "f32",
    inputs: [v32(I32_A)],
    expect: I32_A.map((v) => f32bits(Number(BigInt.asUintN(32, BigInt(v))))),
  },
  f32x4DemoteF64x2Zero: {
    view: "f32",
    inputs: [vf64([1.5, -2.5])],
    expect: [1.5, -2.5, 0.0, 0.0].map((v) => f32bits(v)),
  },
  i32x4TruncSatF32x4S: {
    view: "i32",
    inputs: [vf32(F32_TRUNC_A)],
    expect: [1, -1, 2147483647, -2147483648],
  },
  i32x4TruncSatF32x4U: { view: "i32", inputs: [vf32(F32_TRUNC_A)], expect: [1, 0, -1, 0] },
  i32x4TruncSatF64x2SZero: { view: "i32", inputs: [vf64([1.9, -1.9])], expect: [1, -1, 0, 0] },
  i32x4TruncSatF64x2UZero: { view: "i32", inputs: [vf64([1.9, -1.9])], expect: [1, 0, 0, 0] },
  f64x2ConvertLowI32x4S: {
    view: "f64",
    inputs: [v32([3, -4, 999, 999])],
    expect: [3.0, -4.0].map((v) => f64bits(v)),
  },
  f64x2ConvertLowI32x4U: {
    view: "f64",
    inputs: [v32([3, -4, 999, 999])],
    expect: [3.0, 4294967292.0].map((v) => f64bits(v)),
  },
  f64x2PromoteLowF32x4: {
    view: "f64",
    inputs: [vf32([1.5, -2.5, 9.0, 9.0])],
    expect: [1.5, -2.5].map((v) => f64bits(v)),
  },
  i32x4DotI16x8S: {
    view: "i32",
    inputs: [vi16([1, 2, 3, 4, 5, 6, 7, 8]), vi16([10, 20, 30, 40, 50, 60, 70, 80])],
    expect: [50, 250, 610, 1130],
  },
  i16x8NarrowI32x4S: {
    view: "i16s",
    inputs: [v32([1, -2, 3, -4]), v32([100000, -100000, 5, 6])],
    expect: [1, -2, 3, -4, 32767, -32768, 5, 6],
  },
  i16x8NarrowI32x4U: {
    view: "i16u",
    inputs: [v32([1, -2, 3, -4]), v32([100000, -100000, 5, 6])],
    expect: [1, 0, 3, 0, 65535, 0, 5, 6],
  },
  i8x16NarrowI16x8S: {
    view: "i8s",
    inputs: [vi16([1, -2, 300, -400, 5, -6, 7, -8]), vi16([1000, -1000, 30000, -30000, 5, 6, 7, 8])],
    expect: [1, -2, 127, -128, 5, -6, 7, -8, 127, -128, 127, -128, 5, 6, 7, 8],
  },
  i8x16NarrowI16x8U: {
    view: "i8u",
    inputs: [vi16([1, -2, 300, -400, 5, -6, 7, -8]), vi16([1000, -1000, 30000, -30000, 5, 6, 7, 8])],
    expect: [1, 0, 255, 0, 5, 0, 7, 0, 255, 0, 255, 0, 5, 6, 7, 8],
  },
  v128BitSelect: {
    view: "i32",
    inputs: [
      v32([10, 20, 30, 40]),
      v32([1, 2, 3, 4]),
      `raw.i32x4GtS(${v32([5, 1, 5, 1])}, ${v32([1, 5, 1, 5])})`,
    ],
    expect: [10, 2, 30, 4],
  },
};

// The window wrappers: loads print their lanes, stores write through the
// carrier and the bytes come back through element access. The two Bytes
// blocks also cross families — an f32 store read back as i32 lanes is the
// raw surface's reinterpretation law.
const F32_STORE_BITS = [1.0, -2.0, 3.5, -4.0].map((v) => BigInt(f32bits(v)));
const F32_STORE_BYTES = F32_STORE_BITS.flatMap((bits) =>
  [0n, 8n, 16n, 24n].map((s) => Number((bits >> s) & 0xffn)),
);
const I32_STORE_BYTES = [7, -8, 9, -10].flatMap((v) => {
  const u = BigInt.asUintN(32, BigInt(v));
  return [0n, 8n, 16n, 24n].map((s) => Number((u >> s) & 0xffn));
});

const WINDOWS = {
  loadF32x4: {
    view: "f32",
    lines: (t) => [
      `  let ${t}a = ${vf32([9.5, 10.5, 11.5, 12.5])};`,
      `  let ${t}b = raw.loadF32x4([1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0], 4);`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}a.f32x4ExtractLane(${i}).toBits());`),
      ...[0, 1, 2, 3].map((i) => `  println(${t}b.f32x4ExtractLane(${i}).toBits());`),
    ],
    expect: [...[9.5, 10.5, 11.5, 12.5], ...[5.0, 6.0, 7.0, 8.0]].map((v) => BigInt(f32bits(v))),
  },
  storeF32x4: {
    view: "f32",
    lines: (t) => [
      `  let mut ${t}c: Array[f32] = [0.0, 0.0, 0.0, 0.0];`,
      `  raw.storeF32x4(${t}c, 0, ${vf32([1.0, -2.0, 3.5, -4.0])});`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}c[${i}].toBits());`),
    ],
    expect: F32_STORE_BITS,
  },
  loadI32x4: {
    view: "i32",
    lines: (t) => [
      `  let ${t}a = ${v32([7, -8, 9, -10])};`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}a.i32x4ExtractLane(${i}));`),
    ],
    expect: [7, -8, 9, -10].map((v) => BigInt(v)),
  },
  storeI32x4: {
    view: "i32",
    lines: (t) => [
      `  let mut ${t}c: Array[i32] = [0, 0, 0, 0];`,
      `  raw.storeI32x4(${t}c, 0, ${v32([7, -8, 9, -10])});`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}c[${i}]);`),
    ],
    expect: [7, -8, 9, -10].map((v) => BigInt(v)),
  },
  loadF64x2: {
    view: "f64",
    lines: (t) => [
      `  let ${t}a = ${vf64([3.5, -7.25])};`,
      ...[0, 1].map((i) => `  println(${t}a.f64x2ExtractLane(${i}).toBits());`),
    ],
    expect: [3.5, -7.25].map((v) => BigInt(f64bits(v))),
  },
  storeF64x2: {
    view: "f64",
    lines: (t) => [
      `  let mut ${t}c: Array[f64] = [0.0, 0.0];`,
      `  raw.storeF64x2(${t}c, 0, ${vf64([3.5, -7.25])});`,
      ...[0, 1].map((i) => `  println(${t}c[${i}].toBits());`),
    ],
    expect: [3.5, -7.25].map((v) => BigInt(f64bits(v))),
  },
  loadI64x2: {
    view: "i64",
    lines: (t) => [
      `  let ${t}a = ${v64([123456789012345, -1])};`,
      ...[0, 1].map((i) => `  println(${t}a.i64x2ExtractLane(${i}));`),
    ],
    expect: [123456789012345n, -1n],
  },
  storeI64x2: {
    view: "i64",
    lines: (t) => [
      `  let mut ${t}c: Array[i64] = [0, 0];`,
      `  raw.storeI64x2(${t}c, 0, ${v64([123456789012345, -1])});`,
      ...[0, 1].map((i) => `  println(${t}c[${i}]);`),
    ],
    expect: [123456789012345n, -1n],
  },
  storeBytesF32x4: {
    view: "bits32",
    lines: (t) => [
      `  let mut ${t}b: Bytes = Bytes.new(16, 0byte);`,
      `  raw.storeBytesF32x4(${t}b, 0, ${vf32([1.0, -2.0, 3.5, -4.0])});`,
      `  let ${t}l = raw.loadBytesF32x4(${t}b, 0);`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}l.f32x4ExtractLane(${i}).toBits());`),
      `  let ${t}x = raw.loadBytesI32x4(${t}b, 0);`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}x.i32x4ExtractLane(${i}));`),
      ...[...Array(16).keys()].map((i) => `  println(${t}b[${i}] as i32);`),
    ],
    expect: [
      // The f32 lanes read back whole, then the SAME bytes read as i32
      // lanes (the raw surface's reinterpretation law — the cross-family
      // i32 lanes are the same 32-bit patterns), then the raw bytes.
      ...F32_STORE_BITS,
      ...F32_STORE_BITS,
      ...F32_STORE_BYTES.map((b) => BigInt(b)),
    ],
  },
  storeBytesI32x4: {
    view: "i64",
    lines: (t) => [
      `  let mut ${t}b: Bytes = Bytes.new(16, 0byte);`,
      `  raw.storeBytesI32x4(${t}b, 0, ${v32([7, -8, 9, -10])});`,
      `  let ${t}l = raw.loadBytesI32x4(${t}b, 0);`,
      ...[0, 1, 2, 3].map((i) => `  println(${t}l.i32x4ExtractLane(${i}));`),
      ...[...Array(16).keys()].map((i) => `  println(${t}b[${i}] as i32);`),
    ],
    expect: [...[7, -8, 9, -10].map((v) => BigInt(v)), ...I32_STORE_BYTES.map((b) => BigInt(b))],
  },
};
// The two Bytes wrappers each appear under their STORE spelling; the LOAD
// spellings share the block, so the census's wrapper-name coverage needs
// both names registered as called.
WINDOWS.loadBytesF32x4 = { sharedWith: "storeBytesF32x4" };
WINDOWS.loadBytesI32x4 = { sharedWith: "storeBytesI32x4" };

// ------------------------------------------------------------ the blocks --

// The emitted rho lines for one wrapper, plus the expected lane BigInts.
function entryFor(name, tag) {
  const win = WINDOWS[name];
  if (win) {
    if (win.sharedWith) return null; // its lines ride the store block
    return { lines: win.lines(tag), expect: win.expect, view: win.view };
  }
  const bespoke = BESPOKE[name];
  if (bespoke) {
    const argNames = bespoke.inputs.map((_, k) => `${tag}${k === 0 ? "a" : k === 1 ? "b" : "m"}`);
    const lines = [
      ...bespoke.inputs.map((expr, k) => `  let ${argNames[k]} = ${expr};`),
      `  let ${tag}r = raw.${name}(${argNames.join(", ")});`,
      ...[...Array(LANES_OF_VIEW[bespoke.view]).keys()].map(
        (i) => `  println(${EXTRACT[bespoke.view](`${tag}r`, i)});`,
      ),
    ];
    return { lines, expect: bespoke.expect.map((v) => BigInt(v)), view: bespoke.view };
  }
  const spec = TWINS[name];
  assert.ok(spec, `no census entry for raw.${name}`);
  if (spec.scalar !== undefined) {
    return {
      lines: [
        `  let ${tag}r = raw.${name}(${spec.scalar});`,
        ...[...Array(LANES_OF_VIEW[spec.view]).keys()].map(
          (i) => `  println(${EXTRACT[spec.view](`${tag}r`, i)});`,
        ),
      ],
      expect: [...Array(LANES_OF_VIEW[spec.view]).fill(laneBits(spec.view, Number(spec.scalar)))],
      view: spec.view,
    };
  }
  const [A, B] = spec.lanes;
  const inputs = spec.lanes.length > 1 ? [A, B] : [A];
  if (spec.pairWise === false) {
    // The swizzle: the receiver is the data, the argument the indices —
    // lane i answers data[indices[i]], and 0 for an index whose u8 reading
    // sits at or above 16 (the wasm swizzle law; the twin reads the whole
    // data array, which is why this branch is not the pairwise mapper).
    const argNames = ["a", "b"].map((s) => `${tag}${s}`);
    return {
      lines: [
        `  let ${argNames[0]} = ${vi8(A)};`,
        `  let ${argNames[1]} = ${vi8(B)};`,
        `  let ${tag}r = raw.${name}(${argNames.join(", ")});`,
        ...[...Array(LANES_OF_VIEW[spec.view]).keys()].map(
          (i) => `  println(${EXTRACT[spec.view](`${tag}r`, i)});`,
        ),
      ],
      expect: B.map((idx) => laneBits(spec.view, u8v(idx) < 16 ? A[u8v(idx)] : 0)),
      view: spec.view,
    };
  }
  const argNames = inputs.length > 1 ? ["a", "b"] : ["a"];
  const callArgs = [
    ...argNames.map((s) => `${tag}${s}`),
    ...(spec.extraArgs ?? []),
  ];
  const laneOf = (arr, i) => arr[i % arr.length];
  const laneAt = (i) => {
    const src = spec.laneMap ? spec.laneMap(i) : i;
    return [laneOf(A, src), B !== undefined ? laneOf(B, src) : undefined];
  };
  return {
    lines: [
      ...inputs.map((arr, k) => `  let ${tag}${argNames[k]} = ${spec.builder(arr)};`),
      `  let ${tag}r = raw.${name}(${callArgs.join(", ")});`,
      ...[...Array(LANES_OF_VIEW[spec.view]).keys()].map(
        (i) => `  println(${EXTRACT[spec.view](`${tag}r`, i)});`,
      ),
    ],
    expect: [...Array(LANES_OF_VIEW[spec.view]).keys()].map((i) =>
      laneBits(spec.view, spec.twin(...laneAt(i))),
    ),
    view: spec.view,
  };
}

// ---------------------------------------------------------- the batching --

const LINES_PER_CHUNK = 160;

function assembleBatches() {
  const batches = [];
  let lines = [];
  let expected = [];
  let chunkIndex = 0;
  const flush = () => {
    if (lines.length === 0) return;
    batches.push({
      name: `batch${chunkIndex}`,
      source: [
        'import "std/simd/raw";',
        "",
        `fn chunk${chunkIndex}() -> i32 {`,
        ...lines,
        "  0",
        "}",
        "",
        "fn main() -> i32 {",
        `  chunk${chunkIndex}();`,
        "  0",
        "}",
        "",
      ].join("\n"),
      expected,
    });
    chunkIndex += 1;
    lines = [];
    expected = [];
  };

  for (const [index, w] of WRAPPERS.entries()) {
    const entry = entryFor(w.name, `w${index}`);
    if (entry === null) continue;
    lines.push(...entry.lines);
    expected.push({ name: w.name, view: entry.view, expect: entry.expect });
    if (lines.length >= LINES_PER_CHUNK) flush();
  }
  flush();
  return batches;
}

// ------------------------------------------------------------ the runner --

const resolveImport = diskResolver();

async function runBatch(batch) {
  // The formatter law: the census runs the printer's own output — whatever
  // shape the printer cannot reproduce cannot ride through this harness.
  const printed = format(batch.source);
  const again = format(printed);
  assert.equal(again, printed, `batch ${batch.name}: format must be idempotent`);
  const project = compileProject(printed, {
    path: join(testsDir, `simd_raw_${batch.name}.rho`),
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: resolveImport,
  });
  assert.equal(
    project.result.ok,
    true,
    `batch ${batch.name} failed to compile:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  // The inlining law, whole: no call in the merged IR may name a raw
  // wrapper — every one-liner folded into its callers.
  let wrapperCalls = 0;
  const ir = project.ir ?? project.result.ir;
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "call" && typeof ins.func === "string" && ins.func.startsWith("raw.")) {
        wrapperCalls += 1;
      }
      if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  assert.equal(
    wrapperCalls,
    0,
    `batch ${batch.name}: the raw wrappers must inline to zero runtime calls (${wrapperCalls} survived)`,
  );
  const stdout = { text: "" };
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
  );
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text.split("\n").filter((l) => l !== "");
}

// ------------------------------------------------------------- the suite --

describe("std/simd/raw wrapper census", () => {
  it("parses the unit's whole wrapper surface, every name unique and censused", () => {
    assert.equal(WRAPPER_COUNT, 162, "the unit's pub fn count drifted");
    assert.equal(new Set(WRAPPER_NAMES).size, WRAPPER_COUNT, "a wrapper name is duplicated");
    const covered = new Set([
      ...Object.keys(TWINS),
      ...Object.keys(BESPOKE),
      ...Object.keys(WINDOWS),
    ]);
    const missing = WRAPPER_NAMES.filter((n) => !covered.has(n));
    assert.deepEqual(missing, [], "wrappers without a census entry");
    const extra = [...covered].filter((n) => !WRAPPER_NAMES.includes(n));
    assert.deepEqual(extra, [], "census entries without a wrapper");
  });

  it("calls every wrapper in the generated batches", () => {
    const batches = assembleBatches();
    const all = batches.map((b) => b.source).join("\n");
    const uncalled = WRAPPER_NAMES.filter((n) => !all.includes(`raw.${n}(`));
    assert.deepEqual(uncalled, [], "wrappers the batches never call");
  });
});

// The batch describe's two gates, joined: the house load gate (the same
// `loadSkip` decision `gatedDescribe` carries — the ten batches are a
// compile storm, so a saturated machine skips them with its named line)
// and the engine's v128 probe (`simdSupported()`, the compiler suite's
// own simd guard — an engine that cannot validate the probe cannot
// instantiate a single compiled batch). The pure-source census above
// stays ungated: it reads the unit's text and needs no engine at all.
const BATCH_SKIP =
  loadSkip ||
  (simdSupported()
    ? false
    : "this WebAssembly engine does not support 128-bit SIMD (v128) — the raw wrapper batches are the simd tier and cannot run here (the census above still pinned the unit's surface)");

describe("std/simd/raw every wrapper compiles, inlines, and answers its lanes", { skip: BATCH_SKIP }, () => {
  for (const batch of assembleBatches()) {
    it(`${batch.name}: ${batch.expected.length} wrappers, lane-exact`, async () => {
      const lines = await runBatch(batch);
      let k = 0;
      for (const entry of batch.expected) {
        assert.ok(
          k + entry.expect.length <= lines.length,
          `raw.${entry.name}: the batch's output ended early`,
        );
        for (let i = 0; i < entry.expect.length; i++) {
          const parseView = entry.view === "bits32" ? "f32" : entry.view;
          const got = parseLane(parseView, lines[k]);
          const want = entry.expect[i];
          assert.equal(
            got,
            want,
            `raw.${entry.name} lane ${i}: got ${lines[k]}, want ${want}` +
              (parseView === "f32" || parseView === "f64" ? " (the lane's bits)" : ""),
          );
          k += 1;
        }
      }
      assert.equal(k, lines.length, "the batch printed lines the census did not expect");
    });
  }
});
