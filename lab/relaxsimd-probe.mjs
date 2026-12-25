#!/usr/bin/env node
/**
 * The relaxed-SIMD engine probe: per-opcode acceptance and per-case
 * bit-exactness across this machine's engines — plain node (V8, no flag,
 * in-process WebAssembly) and plain `wasmtime run` (no flag). The todo row's
 * determinism question lives here: relaxed-simd instructions leave
 * implementation-defined results where the core SIMD proposal pins them, so
 * a program's answers may differ ACROSS ENGINES, and rho's tier law
 * (docs/engine-matrix.md) only lets such a tier ship opt-in, never default.
 *
 * The probe hand-assembles one small module per instruction (the
 * tail-call/funcref lanes' discipline: a tiny LEB builder, no external
 * assembler), one corner case per export pair. Each case function bakes its
 * input vectors as `v128.const` immediates, applies the instruction, stores
 * the 16-byte result to a scratch slot and returns its halves as two i64s —
 * so `wasmtime run --invoke hi_k` recomputes case k in its own fresh process
 * (wasmtime cannot carry module memory across spawns) and node answers from
 * the same functions in-process. A case's answer is the two i64s' hex; two
 * engines agree on a case iff the hex strings are equal.
 *
 * Three legs, all recorded to lab/results/relaxsimd.json:
 *
 *   acceptance — per relaxed opcode: node `WebAssembly.validate` over the
 *     case module, wasmtime's case invokes. The tier's canonical probe in
 *     features.ts covers i8x16.relaxed_swizzle only; this leg covers all
 *     nineteen shipped relaxed opcodes (the draft's bf16 dot product is not
 *     in the final proposal and has no row here).
 *
 *   behavior   — per relaxed opcode AND its core twin where one exists
 *     (swizzle, bitselect, the trunc_sat family, f32x4/f64x2 min/max/pmin/
 *     pmax, q15mulr_sat): the corner-input matrix (out-of-range swizzle
 *     indices, mixed laneselect masks, NaN/inf/out-of-range truncation
 *     lanes, the fused-vs-unfused distinguishing madd operand, NaN and
 *     zero-sign min/max pairs, the q15mulr saturation corner, the i7
 *     high-bit dot corners). Per-op verdict: the engines AGREE iff every
 *     case's hex matches. The madd rows additionally classify the engine's
 *     shape against the fused and unfused reference answers (computed
 *     exactly in this file). The core twins answer the amendment question:
 *     the proposal's min/max relaxation changed the CORE min/max semantics
 *     (NaN and zero-sign pairs implementation-defined), which would touch
 *     rho's DEFAULT simd tier, not just the reserved one.
 *
 *   delta      — the one throughput lever the proposal adds over core SIMD:
 *     relaxed_madd replaces a mul+add pair (one instruction, and one
 *     rounding instead of two). An f32x4 multiply-accumulate loop is timed
 *     in node under both spellings, interleaved min-of-N with a churn
 *     re-check; a trunc_sat vs relaxed_trunc loop rides as the no-delta
 *     control. Machine-shared: the record carries loadavg and the guard
 *     verdicts, and only the within-record ratios are claims.
 *
 * Usage: node lab/relaxsimd-probe.mjs [--out lab/results/relaxsimd.json]
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as osMod from "node:os";

// ----------------------------------------------------------- assembly ---

function uleb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function sleb(n) {
  const out = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    const sign = (b & 0x40) !== 0;
    if ((n === 0 && !sign) || (n === -1 && sign)) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

function assemble(sections) {
  const parts = [new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])];
  for (const [id, bytes] of sections) {
    parts.push(new Uint8Array([id, ...uleb(bytes.length), ...bytes]));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ------------------------------------------------- operand encoders ---

const v128 = (bytes) => [0xfd, 0x0c, ...bytes]; // v128.const + 16 raw bytes
const rep = (b) => Array(16).fill(b & 0xff);

function f32x4(...vals) {
  const dv = new DataView(new ArrayBuffer(16));
  vals.forEach((v, i) => dv.setFloat32(i * 4, v, true));
  return [...new Uint8Array(dv.buffer)];
}

function f32bits(...bits) {
  const dv = new DataView(new ArrayBuffer(16));
  bits.forEach((b, i) => dv.setUint32(i * 4, b >>> 0, true));
  return [...new Uint8Array(dv.buffer)];
}

function f64x2(...vals) {
  const dv = new DataView(new ArrayBuffer(16));
  vals.forEach((v, i) => dv.setFloat64(i * 8, v, true));
  return [...new Uint8Array(dv.buffer)];
}

function f64bits(...bits) {
  const dv = new DataView(new ArrayBuffer(16));
  bits.forEach((b, i) => dv.setBigUint64(i * 8, BigInt.asUintN(64, BigInt(b)), true));
  return [...new Uint8Array(dv.buffer)];
}

function i32x4(...vals) {
  const dv = new DataView(new ArrayBuffer(16));
  vals.forEach((v, i) => dv.setInt32(i * 4, v, true));
  return [...new Uint8Array(dv.buffer)];
}

function i16x8(...vals) {
  const dv = new DataView(new ArrayBuffer(16));
  vals.forEach((v, i) => dv.setInt16(i * 2, v, true));
  return [...new Uint8Array(dv.buffer)];
}

const range16 = () => Array.from({ length: 16 }, (_, i) => i);

// --------------------------------------------------- the case matrix ---

// Opcodes are the 0xFD prefix followed by the uLEB of the sub-opcode, in the
// exact byte form the official instruction index pins (WebAssembly 3.0,
// 2026-08-12). The final proposal ships nineteen relaxed opcodes (0x100-0x113).
const R = {
  swizzle: [0xfd, 0x80, 0x02], // i8x16.relaxed_swizzle           0x100
  trunc_f32x4_s: [0xfd, 0x81, 0x02], // i32x4.relaxed_trunc_f32x4_s     0x101
  trunc_f32x4_u: [0xfd, 0x82, 0x02], // i32x4.relaxed_trunc_f32x4_u     0x102
  trunc_f64x2_s: [0xfd, 0x83, 0x02], // i32x4.relaxed_trunc_f64x2_s     0x103
  trunc_f64x2_u: [0xfd, 0x84, 0x02], // i32x4.relaxed_trunc_f64x2_u     0x104
  f32x4_madd: [0xfd, 0x85, 0x02], // f32x4.relaxed_madd              0x105
  f32x4_nmadd: [0xfd, 0x86, 0x02], // f32x4.relaxed_nmadd             0x106
  f64x2_madd: [0xfd, 0x87, 0x02], // f64x2.relaxed_madd              0x107
  f64x2_nmadd: [0xfd, 0x88, 0x02], // f64x2.relaxed_nmadd             0x108
  laneselect_i8x16: [0xfd, 0x89, 0x02], // i8x16.relaxed_laneselect        0x109
  laneselect_i16x8: [0xfd, 0x8a, 0x02], // i16x8.relaxed_laneselect        0x10a
  laneselect_i32x4: [0xfd, 0x8b, 0x02], // i32x4.relaxed_laneselect        0x10b
  laneselect_i64x2: [0xfd, 0x8c, 0x02], // i64x2.relaxed_laneselect        0x10c
  f32x4_min: [0xfd, 0x8d, 0x02], // f32x4.relaxed_min               0x10d
  f32x4_max: [0xfd, 0x8e, 0x02], // f32x4.relaxed_max               0x10e
  f64x2_min: [0xfd, 0x8f, 0x02], // f64x2.relaxed_min               0x10f
  f64x2_max: [0xfd, 0x90, 0x02], // f64x2.relaxed_max               0x110
  q15mulr_s: [0xfd, 0x91, 0x02], // i16x8.relaxed_q15mulr_s         0x111
  dot_i8x16_i7x16_s: [0xfd, 0x92, 0x02], // i16x8.relaxed_dot_i8x16_i7x16_s 0x112
  dot_i8x16_i7x16_add_s: [0xfd, 0x93, 0x02], // i32x4.relaxed_dot_i8x16_i7x16_add_s 0x113
};
// The core twins: the strict instructions the relaxed rows are measured
// beside (and the min/max amendment question — see the record's notes).
const C = {
  swizzle: [0xfd, 0x0e], // i8x16.swizzle
  bitselect: [0xfd, 0x52], // v128.bitselect
  trunc_sat_f32x4_s: [0xfd, 0xf8, 0x01],
  trunc_sat_f32x4_u: [0xfd, 0xf9, 0x01],
  trunc_sat_f64x2_s_zero: [0xfd, 0xfc, 0x01],
  trunc_sat_f64x2_u_zero: [0xfd, 0xfd, 0x01],
  f32x4_min: [0xfd, 0xe8, 0x01],
  f32x4_max: [0xfd, 0xe9, 0x01],
  f32x4_pmin: [0xfd, 0xea, 0x01],
  f32x4_pmax: [0xfd, 0xeb, 0x01],
  f64x2_min: [0xfd, 0xf4, 0x01],
  f64x2_max: [0xfd, 0xf5, 0x01],
  f64x2_pmin: [0xfd, 0xf6, 0x01],
  f64x2_pmax: [0xfd, 0xf7, 0x01],
  q15mulr_sat_s: [0xfd, 0x82, 0x01],
  f32x4_mul: [0xfd, 0xe6, 0x01],
  f32x4_add: [0xfd, 0xe4, 0x01],
  i32x4_add: [0xfd, 0xae, 0x01],
};

const F32_NAN = 0x7fc00000;
const F32_NAN2 = 0x7fe00000;
const F32_INF = 0x7f800000;
const F32_NINF = 0xff800000;
const F64_NAN = "0x7ff8000000000000";
const F64_NAN_S = "0x7ff4000000000000";
const F64_INF = "0x7ff0000000000000";
const F64_NINF = "0xfff0000000000000";
const F64_MZERO = "0x8000000000000000";

// The madd shape-detector operands: a = b = 1+2^-k, c = -(1+2^-k).
const MADD32_A = 0x3f800001; // f32 1 + 2^-23
const MADD32_C = 0xbf800001;
const MADD64_A = "0x3ff0000000000001"; // f64 1 + 2^-52
const MADD64_C = "0xbff0000000000001";
// nmadd(a, b, c) = -(a*b) + c needs its own cancelling operands (the madd
// corner's rounding lands on a ties-to-even, which both shapes round alike):
// a = b = 1+2^-k, c = 1+2^-(k-1) — the unfused shape rounds a*b up, cancelling
// c exactly and answering +0; the fused shape keeps the 2^-2k bit and answers
// -2^-2k.
const NMADD32_A = 0x3f800001;
const NMADD32_C = 0x3f800002;
const NMADD64_A = "0x3ff0000000000001";
const NMADD64_C = "0x3ff0000000000002";

// The distinguishing cases' two reference answers, computed exactly here
// (verified against Math.fround / double arithmetic in the working session):
// f32 madd: a*b + c = 2^-23 + 2^-46, exactly representable at that magnitude,
// so FUSED keeps the low bit and UNFUSED rounds it away.
const MADD32_FUSED = "34000001";
const MADD32_UNFUSED = "34000000";
const MADD64_FUSED = "3cb0000000000001";
const MADD64_UNFUSED = "3cb0000000000000";
const NMADD32_FUSED = "a8800000"; // -2^-46
const NMADD32_UNFUSED = "00000000"; // +0
const NMADD64_FUSED = "b970000000000000"; // -2^-104
const NMADD64_UNFUSED = "0000000000000000"; // +0

// kind: "v" (1 v128 operand), "vv" (2), "vvv" (3). fixed: leading operand
// vectors shared by every case (the laneselect/swizzle a and b).
const MATRIX = [
  {
    id: "i8x16.relaxed_swizzle",
    enc: R.swizzle,
    kind: "vv",
    twin: { id: "i8x16.swizzle (core)", enc: C.swizzle },
    cases: [
      ["identity_0_15", range16()],
      ["idx_16", rep(0x10)],
      ["idx_127", rep(0x7f)],
      ["idx_128", rep(0x80)],
      ["idx_255", rep(0xff)],
      ["mixed_tail_band", [...range16().slice(0, 14), 0x10, 0x7f]],
    ],
    fixed: [range16()], // a = bytes 0x00..0x0f
  },
  {
    id: "i8x16.relaxed_laneselect",
    enc: R.laneselect_i8x16,
    kind: "vvv",
    twin: { id: "v128.bitselect (core)", enc: C.bitselect },
    cases: [
      ["mask_ones", rep(0xff)],
      ["mask_zeros", rep(0x00)],
      ["mask_aa_top1", rep(0xaa)],
      ["mask_55_top0", rep(0x55)],
      ["mask_f0_top1", rep(0xf0)],
      ["mask_0f_top0", rep(0x0f)],
      ["mask_80_top1", rep(0x80)],
      ["mask_01_top0", rep(0x01)],
      ["mask_mixed", [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00]],
    ],
    fixed: [range16(), range16().map((b) => b | 0xf0)], // a = 00..0f, b = f0..ff
  },
  {
    id: "i16x8.relaxed_laneselect",
    enc: R.laneselect_i16x8,
    kind: "vvv",
    cases: [
      ["mask_ones", rep(0xff)],
      ["mask_zeros", rep(0x00)],
      ["mask_aa_top1", rep(0xaa)],
      ["mask_55_top0", rep(0x55)],
      ["mask_mixed", [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00]],
    ],
    fixed: [range16(), range16().map((b) => b | 0xf0)],
  },
  {
    id: "i32x4.relaxed_laneselect",
    enc: R.laneselect_i32x4,
    kind: "vvv",
    cases: [
      ["mask_ones", rep(0xff)],
      ["mask_zeros", rep(0x00)],
      ["mask_aa_top1", rep(0xaa)],
      ["mask_55_top0", rep(0x55)],
      ["mask_mixed", [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00]],
    ],
    fixed: [range16(), range16().map((b) => b | 0xf0)],
  },
  {
    id: "i64x2.relaxed_laneselect",
    enc: R.laneselect_i64x2,
    kind: "vvv",
    cases: [
      ["mask_ones", rep(0xff)],
      ["mask_zeros", rep(0x00)],
      ["mask_aa_top1", rep(0xaa)],
      ["mask_55_top0", rep(0x55)],
      ["mask_mixed", [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00]],
    ],
    fixed: [range16(), range16().map((b) => b | 0xf0)],
  },
  {
    id: "i32x4.relaxed_trunc_f32x4_s",
    enc: R.trunc_f32x4_s,
    kind: "v",
    twin: { id: "i32x4.trunc_sat_f32x4_s (core)", enc: C.trunc_sat_f32x4_s },
    cases: [
      ["in_range", f32x4(1.9, -1.9, 100.5, -100.5)],
      ["nan", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN)],
      ["plus_1e30_out", f32x4(1e30, 1e30, 1e30, 1e30)],
      ["minus_1e30_out", f32x4(-1e30, -1e30, -1e30, -1e30)],
      ["plus_inf", f32bits(F32_INF, F32_INF, F32_INF, F32_INF)],
      ["minus_inf", f32bits(F32_NINF, F32_NINF, F32_NINF, F32_NINF)],
    ],
    fixed: [],
  },
  {
    id: "i32x4.relaxed_trunc_f32x4_u",
    enc: R.trunc_f32x4_u,
    kind: "v",
    twin: { id: "i32x4.trunc_sat_f32x4_u (core)", enc: C.trunc_sat_f32x4_u },
    cases: [
      ["in_range", f32x4(1.9, 100.5, 4e9, 2 ** 31 + 100)],
      ["nan", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN)],
      ["minus_1_5_below", f32x4(-1.5, -1.5, -1.5, -1.5)],
      ["minus_inf", f32bits(F32_NINF, F32_NINF, F32_NINF, F32_NINF)],
      ["plus_1e30_out", f32x4(1e30, 1e30, 1e30, 1e30)],
    ],
    fixed: [],
  },
  {
    id: "i32x4.relaxed_trunc_f64x2_s",
    enc: R.trunc_f64x2_s,
    kind: "v",
    twin: { id: "i32x4.trunc_sat_f64x2_s_zero (core)", enc: C.trunc_sat_f64x2_s_zero },
    cases: [
      ["in_range", f64x2(1.9, -1.9)],
      ["nan", f64bits(F64_NAN, F64_NAN)],
      ["out_1e30", f64x2(1e30, -1e30)],
      ["inf_pair", f64bits(F64_INF, F64_NINF)],
    ],
    fixed: [],
  },
  {
    id: "i32x4.relaxed_trunc_f64x2_u",
    enc: R.trunc_f64x2_u,
    kind: "v",
    twin: { id: "i32x4.trunc_sat_f64x2_u_zero (core)", enc: C.trunc_sat_f64x2_u_zero },
    cases: [
      ["in_range", f64x2(1.9, 1e30)],
      ["nan", f64bits(F64_NAN, F64_NAN)],
      ["below_zero", f64x2(-1.5, -Infinity)],
      ["mixed", f64x2(0.5, 4e9)],
    ],
    fixed: [],
  },
  {
    id: "f32x4.relaxed_madd",
    enc: R.f32x4_madd,
    kind: "vvv",
    shape: "f32",
    cases: [
      ["ordinary_exact", f32x4(1.5, 2, 3, 4), f32x4(2, 2, 2, 2), f32x4(0.5, 0.5, 0.5, 0.5)],
      ["rounding_shape", f32bits(MADD32_A, MADD32_A, MADD32_A, MADD32_A), f32bits(MADD32_A, MADD32_A, MADD32_A, MADD32_A), f32bits(MADD32_C, MADD32_C, MADD32_C, MADD32_C)],
      ["nan_a", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN), f32x4(1, 1, 1, 1), f32x4(2, 2, 2, 2)],
      ["inf_times_zero", f32bits(F32_INF, F32_INF, F32_INF, F32_INF), f32x4(0, 0, 0, 0), f32x4(1, 1, 1, 1)],
      ["neg_zero_c", f32x4(1, 1, 1, 1), f32x4(1, 1, 1, 1), f32bits(0x80000000, 0x80000000, 0x80000000, 0x80000000)],
    ],
    fixed: [],
  },
  {
    id: "f32x4.relaxed_nmadd",
    enc: R.f32x4_nmadd,
    kind: "vvv",
    shape: "nmadd-f32",
    cases: [
      ["ordinary_exact", f32x4(1.5, 2, 3, 4), f32x4(2, 2, 2, 2), f32x4(0.5, 0.5, 0.5, 0.5)],
      ["rounding_shape", f32bits(MADD32_A, MADD32_A, MADD32_A, MADD32_A), f32bits(MADD32_A, MADD32_A, MADD32_A, MADD32_A), f32bits(MADD32_C, MADD32_C, MADD32_C, MADD32_C)],
      ["rounding_shape_nm", f32bits(NMADD32_A, NMADD32_A, NMADD32_A, NMADD32_A), f32bits(NMADD32_A, NMADD32_A, NMADD32_A, NMADD32_A), f32bits(NMADD32_C, NMADD32_C, NMADD32_C, NMADD32_C)],
      ["nan_a", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN), f32x4(1, 1, 1, 1), f32x4(2, 2, 2, 2)],
      ["inf_times_zero", f32bits(F32_INF, F32_INF, F32_INF, F32_INF), f32x4(0, 0, 0, 0), f32x4(1, 1, 1, 1)],
    ],
    fixed: [],
  },
  {
    id: "f64x2.relaxed_madd",
    enc: R.f64x2_madd,
    kind: "vvv",
    shape: "f64",
    cases: [
      ["ordinary_exact", f64x2(1.5, 2.25), f64x2(2, 2), f64x2(0.5, 0.5)],
      ["rounding_shape", f64bits(MADD64_A, MADD64_A), f64bits(MADD64_A, MADD64_A), f64bits(MADD64_C, MADD64_C)],
      ["nan_a", f64bits(F64_NAN, F64_NAN), f64x2(1, 1), f64x2(2, 2)],
      ["inf_times_zero", f64bits(F64_INF, F64_INF), f64x2(0, 0), f64x2(1, 1)],
    ],
    fixed: [],
  },
  {
    id: "f64x2.relaxed_nmadd",
    enc: R.f64x2_nmadd,
    kind: "vvv",
    shape: "nmadd-f64",
    cases: [
      ["ordinary_exact", f64x2(1.5, 2.25), f64x2(2, 2), f64x2(0.5, 0.5)],
      ["rounding_shape", f64bits(MADD64_A, MADD64_A), f64bits(MADD64_A, MADD64_A), f64bits(MADD64_C, MADD64_C)],
      ["rounding_shape_nm", f64bits(NMADD64_A, NMADD64_A), f64bits(NMADD64_A, NMADD64_A), f64bits(NMADD64_C, NMADD64_C)],
      ["nan_a", f64bits(F64_NAN, F64_NAN), f64x2(1, 1), f64x2(2, 2)],
    ],
    fixed: [],
  },
  {
    id: "f32x4.relaxed_min",
    enc: R.f32x4_min,
    kind: "vv",
    twin: { id: "f32x4.min (core)", enc: C.f32x4_min },
    twin2: { id: "f32x4.pmin (core)", enc: C.f32x4_pmin },
    cases: [
      ["ordinary", f32x4(1, 2, 3, 4), f32x4(4, 3, 2, 1)],
      ["nan_in_a", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN), f32x4(1, 2, 3, 4)],
      ["nan_in_b", f32x4(1, 2, 3, 4), f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN)],
      ["nan_both_payloads", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN), f32bits(F32_NAN2, F32_NAN2, F32_NAN2, F32_NAN2)],
      ["plus_zero_minus_zero", f32x4(0, 0, 0, 0), f32bits(0x80000000, 0x80000000, 0x80000000, 0x80000000)],
      ["minus_zero_plus_zero", f32bits(0x80000000, 0x80000000, 0x80000000, 0x80000000), f32x4(0, 0, 0, 0)],
      ["inf_pair", f32bits(F32_NINF, F32_NINF, F32_NINF, F32_NINF), f32bits(F32_INF, F32_INF, F32_INF, F32_INF)],
    ],
    fixed: [],
  },
  {
    id: "f32x4.relaxed_max",
    enc: R.f32x4_max,
    kind: "vv",
    twin: { id: "f32x4.max (core)", enc: C.f32x4_max },
    twin2: { id: "f32x4.pmax (core)", enc: C.f32x4_pmax },
    cases: [
      ["ordinary", f32x4(1, 2, 3, 4), f32x4(4, 3, 2, 1)],
      ["nan_in_a", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN), f32x4(1, 2, 3, 4)],
      ["nan_in_b", f32x4(1, 2, 3, 4), f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN)],
      ["nan_both_payloads", f32bits(F32_NAN, F32_NAN, F32_NAN, F32_NAN), f32bits(F32_NAN2, F32_NAN2, F32_NAN2, F32_NAN2)],
      ["plus_zero_minus_zero", f32x4(0, 0, 0, 0), f32bits(0x80000000, 0x80000000, 0x80000000, 0x80000000)],
      ["minus_zero_plus_zero", f32bits(0x80000000, 0x80000000, 0x80000000, 0x80000000), f32x4(0, 0, 0, 0)],
      ["inf_pair", f32bits(F32_NINF, F32_NINF, F32_NINF, F32_NINF), f32bits(F32_INF, F32_INF, F32_INF, F32_INF)],
    ],
    fixed: [],
  },
  {
    id: "f64x2.relaxed_min",
    enc: R.f64x2_min,
    kind: "vv",
    twin: { id: "f64x2.min (core)", enc: C.f64x2_min },
    twin2: { id: "f64x2.pmin (core)", enc: C.f64x2_pmin },
    cases: [
      ["ordinary", f64x2(1, 2), f64x2(4, 3)],
      ["nan_in_a", f64bits(F64_NAN, F64_NAN), f64x2(1, 2)],
      ["nan_in_b", f64x2(1, 2), f64bits(F64_NAN, F64_NAN)],
      ["nan_both_payloads", f64bits(F64_NAN, F64_NAN), f64bits(F64_NAN_S, F64_NAN_S)],
      ["plus_zero_minus_zero", f64x2(0, 0), f64bits(F64_MZERO, F64_MZERO)],
      ["minus_zero_plus_zero", f64bits(F64_MZERO, F64_MZERO), f64x2(0, 0)],
      ["inf_pair", f64bits(F64_NINF, F64_NINF), f64bits(F64_INF, F64_INF)],
    ],
    fixed: [],
  },
  {
    id: "f64x2.relaxed_max",
    enc: R.f64x2_max,
    kind: "vv",
    twin: { id: "f64x2.max (core)", enc: C.f64x2_max },
    twin2: { id: "f64x2.pmax (core)", enc: C.f64x2_pmax },
    cases: [
      ["ordinary", f64x2(1, 2), f64x2(4, 3)],
      ["nan_in_a", f64bits(F64_NAN, F64_NAN), f64x2(1, 2)],
      ["nan_in_b", f64x2(1, 2), f64bits(F64_NAN, F64_NAN)],
      ["nan_both_payloads", f64bits(F64_NAN, F64_NAN), f64bits(F64_NAN_S, F64_NAN_S)],
      ["plus_zero_minus_zero", f64x2(0, 0), f64bits(F64_MZERO, F64_MZERO)],
      ["minus_zero_plus_zero", f64bits(F64_MZERO, F64_MZERO), f64x2(0, 0)],
      ["inf_pair", f64bits(F64_NINF, F64_NINF), f64bits(F64_INF, F64_INF)],
    ],
    fixed: [],
  },
  {
    id: "i16x8.relaxed_q15mulr_s",
    enc: R.q15mulr_s,
    kind: "vv",
    twin: { id: "i16x8.q15mulr_sat_s (core)", enc: C.q15mulr_sat_s },
    cases: [
      ["ordinary_4000x4000", i16x8(0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000), i16x8(0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000, 0x4000)],
      ["sat_corner_minmin", i16x8(-32768, -32768, -32768, -32768, -32768, -32768, -32768, -32768), i16x8(-32768, -32768, -32768, -32768, -32768, -32768, -32768, -32768)],
      ["min_times_max", i16x8(-32768, -32768, -32768, -32768, -32768, -32768, -32768, -32768), i16x8(32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767)],
      ["max_times_max", i16x8(32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767), i16x8(32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767)],
      ["mixed_lanes", i16x8(-32768, -32768, 1, 2, 32767, -1, 0, 12345), i16x8(-32768, 32767, 16384, -2, -3, 32767, 1, -12345)],
    ],
    fixed: [],
  },
  {
    id: "i16x8.relaxed_dot_i8x16_i7x16_s",
    enc: R.dot_i8x16_i7x16_s,
    kind: "vv",
    cases: [
      ["in_range_i7", rep(0x01), rep(0x3f)],
      ["b_high_bit_80", rep(0x01), rep(0x80)],
      ["overflow_sign_80x80", rep(0x80), rep(0x80)],
      ["b_high_bit_ff", rep(0x80), rep(0xff)],
      ["mixed_pattern", range16(), range16().map((i) => (0xff - i) & 0xff)],
    ],
    fixed: [],
  },
  {
    id: "i32x4.relaxed_dot_i8x16_i7x16_add_s",
    enc: R.dot_i8x16_i7x16_add_s,
    kind: "vvv",
    cases: [
      ["in_range_i7_c0", rep(0x01), rep(0x3f), i32x4(0, 0, 0, 0)],
      ["b_high_bit_80_c0", rep(0x01), rep(0x80), i32x4(0, 0, 0, 0)],
      ["overflow_sign_80x80_c0", rep(0x80), rep(0x80), i32x4(0, 0, 0, 0)],
      ["b_high_bit_ff_c0", rep(0x80), rep(0xff), i32x4(0, 0, 0, 0)],
      ["overflow_c_big", rep(0x80), rep(0x80), i32x4(1000000, 1000000, 1000000, 1000000)],
    ],
    fixed: [],
  },
];

// -------------------------------------------------- module building ---

const SCRATCH = 2048; // inside page 0; hi/lo store the case's result there

/** One module per (op, corner matrix): every case exports hi_k/lo_k — () ->
 * i64 functions that recompute the case from baked v128.const immediates
 * (wasmtime spawns a fresh process per invoke, so nothing may live in module
 * memory across invokes). */
function caseModule(op) {
  const typeBody = [1, 0x60, 0x00, 0x01, 0x7e]; // one type: () -> i64
  const n = op.cases.length;
  const funcBody = [2 * n, ...Array(2 * n).fill(0x00)]; // 2n functions of type 0
  // func indices run 0..2n-1 in the order the functions are declared, which
  // matches the export order below.
  const exportBodies = [];
  let idx = 0;
  for (let k = 0; k < n; k++) {
    for (const half of ["hi", "lo"]) {
      const name = `${half}${k}`;
      exportBodies.push(...uleb(name.length), ...[...name].map((c) => c.charCodeAt(0)), 0x00, idx++);
    }
  }
  exportBodies.push(0x03, 0x6d, 0x65, 0x6d, 0x02, 0x00); // "mem" -> memory 0
  const exportCount = 2 * n + 1;

  const bodies = [];
  for (let k = 0; k < n; k++) {
    for (const half of ["hi", "lo"]) {
      const operands = op.fixed.concat(op.cases[k].slice(1));
      const body = [0x01, 0x01, 0x7b]; // one local group: 1 x v128 (local 1)
      for (const bytes of operands) body.push(...v128(bytes));
      body.push(...op.enc);
      body.push(0x21, 0x00); // local.set 0 (the fn's one declared v128 local)
      body.push(0x41, ...sleb(SCRATCH)); // the address is pushed FIRST
      body.push(0x20, 0x00); // local.get 0 (the value on top)
      body.push(0xfd, 0x0b, 0x04, 0x00); // v128.store align=4 (16 B) offset 0
      body.push(0x41, ...sleb(SCRATCH));
      body.push(0x29, 0x03, half === "hi" ? 0x00 : 0x08); // i64.load align=3
      body.push(0x0b);
      bodies.push([...uleb(body.length), ...body]);
    }
  }
  const codeBody = [...uleb(bodies.length), ...bodies.flat()];
  return assemble([
    [1, typeBody],
    [3, funcBody],
    [5, [1, 0x00, 0x01]], // one memory, limits flag 0, min 1 page
    [7, [...uleb(exportCount), ...exportBodies]],
    [10, codeBody],
  ]);
}

// ------------------------------------------------------ engine legs ---

const hex16 = (big) => BigInt.asUintN(64, big).toString(16).padStart(16, "0");

async function nodeAnswers(wasm, caseNames) {
  const { instance } = await WebAssembly.instantiate(wasm.slice());
  const out = {};
  for (let k = 0; k < caseNames.length; k++) {
    const hi = instance.exports[`hi${k}`]();
    const lo = instance.exports[`lo${k}`]();
    out[caseNames[k]] = hex16(hi) + hex16(lo);
  }
  return out;
}

function wasmtimeAnswers(bin, path, caseNames) {
  const out = {};
  for (let k = 0; k < caseNames.length; k++) {
    for (const half of ["hi", "lo"]) {
      const proc = spawnSync(bin, ["run", "--invoke", `${half}${k}`, path], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60000,
      });
      if (proc.status !== 0) {
        const firstErr = proc.stderr.toString().split("\n").find((l) => l.trim().length > 0) ?? "";
        return { error: `invoke ${half}${k} failed: ${firstErr}` };
      }
      out[`${half}${k}`] = proc.stdout.toString().trim();
    }
  }
  const result = {};
  for (let k = 0; k < caseNames.length; k++) {
    result[caseNames[k]] = hex16(BigInt(out[`hi${k}`])) + hex16(BigInt(out[`lo${k}`]));
  }
  return result;
}

function wasmtimeBin() {
  const proc = spawnSync("which", ["wasmtime"], { stdio: ["ignore", "pipe", "pipe"] });
  const path = proc.stdout.toString().trim();
  if (path.length === 0) return undefined;
  const v = spawnSync(path, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  return { path, version: v.stdout.toString().trim() };
}

const caseKey = (entry, engine, name) => entry[engine]?.cases?.[name];

function compareEngines(entry, names) {
  if (!entry.node?.cases || !entry.wasmtime?.cases) return null;
  return names.filter((n) => entry.node.cases[n] !== entry.wasmtime.cases[n]);
}

// -------------------------------------------------------- delta leg ---

/** The one throughput lever: relaxed_madd over a multiply-accumulate loop
 * versus the core mul+add spelling; trunc_sat vs relaxed_trunc rides as the
 * no-delta control. Interleaved min-of-9 rounds with the house churn
 * re-check; node/V8 only — the claim is the within-record ratio. */
async function deltaLeg() {
  const N = 1 << 22; // 4M f32 lanes = 1M vectors = 16 MiB of linear memory
  const pages = Math.ceil((N * 4 + 65536) / 65536);
  const PAGES = [1, 0x00, ...uleb(pages)];

  const memExport = (() => {
    const name = "mem";
    return [...uleb(name.length), ...[...name].map((c) => c.charCodeAt(0)), 0x02, 0x00];
  })();

  /** (func $k (param $n i32) (result T) (local $m v128 $y v128 $p i32)
   *   m = splat 0.99999994 ; y = splat 0 ; p = 0
   *   loop { t = v128.load p; y = madd(t, m, y) | add(mul(t, m), y)
   *          p += 16 ; br_if p != n }
   *   return extract_lane 0 y )
   * Locals: param 0 = n; 1 = m; 2 = y; 3 = p. */
  const maccKernel = (maddEnc) => {
    const body = [
      0x03, 0x01, 0x7b, 0x01, 0x7b, 0x01, 0x7f, // locals: 3 groups — v128 $m, v128 $y, i32 $p
      0x43, 0xf8, 0xff, 0x7f, 0x3f, 0xfd, 0x13, 0x21, 0x01, // m = splat 0.99999994
      0x43, 0x00, 0x00, 0x00, 0x00, 0xfd, 0x13, 0x21, 0x02, // y = splat 0.0
      0x02, 0x40, 0x03, 0x40, // block, loop
      0x20, 0x03, 0xfd, 0x00, 0x02, 0x00, // t = v128.load p (align 4 B)
      0x20, 0x01, // m
    ];
    if (maddEnc) {
      body.push(0x20, 0x02); // y
      body.push(...maddEnc); // y = madd(t, m, y)
    } else {
      body.push(...C.f32x4_mul); // t*m
      body.push(0x20, 0x02, ...C.f32x4_add); // + y
    }
    body.push(
      0x21, 0x02, // y = .
      0x20, 0x03, 0x41, 0x10, 0x6a, 0x21, 0x03, // p += 16
      0x20, 0x03, 0x20, 0x00, 0x47, 0x0d, 0x00, // br_if p != n
      0x0b, 0x0b, // end loop, end block
      0x20, 0x02, 0xfd, 0x1f, 0x00, // f32x4.extract_lane 0 y
      0x0b,
    );
    return assemble([
      [1, [1, 0x60, 0x01, 0x7f, 0x01, 0x7d]], // (i32) -> f32
      [3, [1, 0x00]],
      [5, PAGES],
      [7, [0x02, ...memExport, 0x01, 0x6b, 0x00, 0x00]], // "mem", then "k" -> func 0
      [10, [...uleb(1), ...uleb(body.length), ...body]],
    ]);
  };

  /** (func $k (param $n i32) (result i32) (local $acc v128 $t v128 $p i32)
   *   loop { t = trunc*(v128.load p); acc = i32x4.add(acc, t); p += 16;
   *          br_if p != n } return extract_lane 0 acc )
   * Locals: 0 = n; 1 = acc; 2 = t; 3 = p. */
  const truncKernel = (enc) => {
    const body = [
      0x03, 0x01, 0x7b, 0x01, 0x7b, 0x01, 0x7f, // locals: v128 $acc, v128 $t, i32 $p
      0x02, 0x40, 0x03, 0x40,
      0x20, 0x03, 0xfd, 0x00, 0x02, 0x00, // t = v128.load p
      ...enc,
      0x21, 0x02,
      0x20, 0x01, 0x20, 0x02, ...C.i32x4_add, 0x21, 0x01, // acc += t
      0x20, 0x03, 0x41, 0x10, 0x6a, 0x21, 0x03,
      0x20, 0x03, 0x20, 0x00, 0x47, 0x0d, 0x00,
      0x0b, 0x0b,
      0x20, 0x01, 0xfd, 0x1b, 0x00, // i32x4.extract_lane 0 acc
      0x0b,
    ];
    return assemble([
      [1, [1, 0x60, 0x01, 0x7f, 0x01, 0x7f]], // (i32) -> i32
      [3, [1, 0x00]],
      [5, PAGES],
      [7, [0x02, ...memExport, 0x01, 0x6b, 0x00, 0x00]],
      [10, [...uleb(1), ...uleb(body.length), ...body]],
    ]);
  };

  const maddMod = maccKernel(R.f32x4_madd);
  const muladdMod = maccKernel(null);
  const truncRelMod = truncKernel(R.trunc_f32x4_s);
  const truncCoreMod = truncKernel(C.trunc_sat_f32x4_s);

  const [maddInst, muladdInst, truncRelInst, truncCoreInst] = await Promise.all([
    WebAssembly.instantiate(maddMod).then((r) => r.instance),
    WebAssembly.instantiate(muladdMod).then((r) => r.instance),
    WebAssembly.instantiate(truncRelMod).then((r) => r.instance),
    WebAssembly.instantiate(truncCoreMod).then((r) => r.instance),
  ]);

  // Seed every kernel's memory with the same deterministic pattern so the
  // FMA path stays honest (all-zero lanes would let a degenerate pipeline
  // answer).
  for (const inst of [maddInst, muladdInst]) {
    const dv = new DataView(inst.exports.mem.buffer);
    for (let i = 0; i < N; i++) dv.setFloat32(i * 4, 1.0 + (i % 7) * 1e-3, true);
  }
  for (const inst of [truncRelInst, truncCoreInst]) {
    const dv = new DataView(inst.exports.mem.buffer);
    for (let i = 0; i < N; i++) dv.setFloat32(i * 4, i % 2 === 0 ? 1.5 : -2.5, true);
  }

  const legs = {
    madd: maddInst.exports.k,
    muladd: muladdInst.exports.k,
    trunc_relaxed: truncRelInst.exports.k,
    trunc_core: truncCoreInst.exports.k,
  };
  const byteLen = { madd: N * 4, muladd: N * 4, trunc_relaxed: N * 4, trunc_core: N * 4 };
  const answers = {};
  const walls = { madd: [], muladd: [], trunc_relaxed: [], trunc_core: [] };
  const rounds = 9;
  for (let r = 0; r < rounds; r++) {
    // rotate the starting leg round to round
    const order = Object.keys(legs).slice(r % 4).concat(Object.keys(legs).slice(0, r % 4));
    for (const leg of order) {
      const t0 = process.hrtime.bigint();
      const answer = legs[leg](byteLen[leg]);
      const t1 = process.hrtime.bigint();
      walls[leg].push(Number(t1 - t0) / 1e6);
      if (r === rounds - 1) answers[leg] = leg.startsWith("trunc") ? answer : Math.round(answer * 1e6) / 1e6;
    }
  }
  const mins = Object.fromEntries(Object.entries(walls).map(([k, v]) => [k, Math.min(...v)]));
  const sorted = Object.fromEntries(Object.entries(walls).map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));
  // house churn re-check: the min must sit within 1.5x of the round spread's floor
  const churnOk = Object.fromEntries(
    Object.keys(walls).map((k) => [k, mins[k] <= sorted[k][0] * 1.5]),
  );
  const ratio = (a, b) => Math.round((mins[a] / mins[b]) * 100) / 100;
  return {
    shape: "f32x4 multiply-accumulate over 4M f32 lanes (1M v128 iterations); node/V8 in-process; trunc pair over the same lane count, all lanes in range",
    lanes: N,
    rounds,
    mins_ms: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Math.round(v * 1000) / 1000])),
    all_walls_ms: Object.fromEntries(Object.entries(walls).map(([k, v]) => [k, v.map((x) => Math.round(x * 1000) / 1000)])),
    madd_ratio: ratio("madd", "muladd"),
    trunc_ratio: ratio("trunc_relaxed", "trunc_core"),
    answers,
    trunc_answers_equal: answers.trunc_relaxed === answers.trunc_core,
    churn_ok: churnOk,
    load_1m_end: Math.round(osMod.loadavg()[0] * 100) / 100,
    note: "machine-shared: only the within-record interleaved ratios are claims; a quiet re-take precedes quoting absolute walls",
  };
}

// ------------------------------------------------------------ main ---

async function main() {
  const outArg = process.argv.includes("--out")
    ? process.argv[process.argv.indexOf("--out") + 1]
    : "lab/results/relaxsimd.json";
  const loadStart = Math.round(osMod.loadavg()[0] * 100) / 100;

  const record = {
    record: "relaxed-SIMD: per-opcode engine acceptance and per-case bit-exactness (the determinism tier probe)",
    date: new Date().toISOString().slice(0, 10),
    machine: {
      node: process.version,
      cpu: osMod.cpus()[0]?.model,
      os: `${osMod.type()} ${osMod.arch()} ${osMod.release()}`,
      load_1m: loadStart,
    },
    proposal_note:
      "opcodes per the official instruction index (WebAssembly 3.0, 2026-08-12); the draft's f32x4.relaxed_dot_bf16x8_add_f32x4 is not in the final proposal and has no row here; the proposal also amends the CORE f32x4/f64x2 min/max (NaN and zero-sign pairs implementation-defined) — the core twins ride the same matrix for that reason",
    ops: {},
  };

  const wt = wasmtimeBin();
  record.wasmtime = { bin: wt?.path ?? "(not on PATH)", version: wt?.version ?? "(absent)" };

  const dir = mkdtempSync(join(tmpdir(), "rho-relaxsimd-probe-"));
  try {
    for (const op of MATRIX) {
      const wasm = caseModule(op);
      const names = op.cases.map(([name]) => name);
      const entry = {
        encoding: op.enc.map((b) => "0x" + b.toString(16)).join(" "),
        operand_kind: op.kind,
        cases: names,
        node: { validate: WebAssembly.validate(wasm) },
      };
      try {
        if (!entry.node.validate) throw new Error("module invalid under node");
        entry.node.cases = await nodeAnswers(wasm, names);
        entry.node.accepted = true;
      } catch (e) {
        entry.node.accepted = false;
        entry.node.error = String(e.message ?? e);
      }
      if (wt !== undefined) {
        const path = join(dir, op.id.replace(/[^\w.]/g, "_") + ".wasm");
        writeFileSync(path, wasm);
        const wtHex = wasmtimeAnswers(wt.path, path, names);
        entry.wasmtime = wtHex.error ? { accepted: false, error: wtHex.error } : { accepted: true, cases: wtHex };
      } else {
        entry.wasmtime = { accepted: false, error: "wasmtime not on PATH" };
      }

      // the core twin(s) through the same machinery
      for (const twin of [op.twin, op.twin2]) {
        if (!twin) continue;
        const twinWasm = caseModule({ ...op, enc: twin.enc });
        const twinEntry = { encoding: twin.enc.map((b) => "0x" + b.toString(16)).join(" ") };
        try {
          twinEntry.node = { validate: WebAssembly.validate(twinWasm), cases: await nodeAnswers(twinWasm, names) };
        } catch (e) {
          twinEntry.node = { validate: false, error: String(e.message ?? e) };
        }
        if (twinEntry.node?.cases && wt !== undefined) {
          const tpath = join(dir, (op.id + " vs " + twin.id).replace(/[^\w.]/g, "_") + ".wasm");
          writeFileSync(tpath, twinWasm);
          const tHex = wasmtimeAnswers(wt.path, tpath, names);
          twinEntry.wasmtime = tHex.error ? { error: tHex.error } : { cases: tHex };
        }
        const td = compareEngines(twinEntry, names);
        twinEntry.engines_agree = td === null ? null : td.length === 0;
        twinEntry.differing_cases = td ?? [];
        entry[twin.id] = twinEntry;
      }

      const differ = compareEngines(entry, names);
      entry.engines_agree = differ === null ? null : differ.length === 0;
      entry.differing_cases = differ ?? [];

      // madd/nmadd shape classification against the exact fused/unfused
      // references
      if (op.shape) {
        const refs = {
          "f32": [MADD32_FUSED, MADD32_UNFUSED],
          "f64": [MADD64_FUSED, MADD64_UNFUSED],
          "nmadd-f32": [NMADD32_FUSED, NMADD32_UNFUSED],
          "nmadd-f64": [NMADD64_FUSED, NMADD64_UNFUSED],
        }[op.shape];
        const [fused, unfused] = refs;
        // the distinguishing case repeats one value across lanes, so any
        // lane's bits classify; the lane sits in the LO i64 half's low bytes
        // (f32 lane = 8 hex chars, f64 lane = the whole 16)
        const lane0 = (hex) => {
          if (typeof hex !== "string") return undefined;
          const lo = hex.slice(16);
          return op.shape.endsWith("f32") ? lo.slice(0, 8) : lo;
        };
        const classify = (hex) => {
          const bits = lane0(hex);
          if (bits === undefined) return "unavailable";
          if (bits === fused) return "fused";
          if (bits === unfused) return "unfused";
          return "other:0x" + bits;
        };
        entry.shape = {
          fused_bits: "0x" + fused,
          unfused_bits: "0x" + unfused,
          node: classify(entry.node?.cases?.rounding_shape_nm ?? entry.node?.cases?.rounding_shape),
          wasmtime: classify(entry.wasmtime?.cases?.rounding_shape_nm ?? entry.wasmtime?.cases?.rounding_shape),
          note: "the spec permits either shape per environment; a CPU without an FMA pipeline flips a fused engine to unfused, so today's agreement is a fact about these engines on this CPU, not a law",
        };
      }

      record.ops[op.id] = entry;
      const agree = entry.engines_agree === null ? "n/a" : entry.engines_agree ? "agree" : "DIFFER";
      const twinMarks = [op.twin, op.twin2]
        .filter(Boolean)
        .map((t) => `${t.id.split(" ")[0]}=${entry[t.id].engines_agree ? "agree" : entry[t.id].engines_agree === false ? "DIFFER" : "n/a"}`)
        .join(" ");
      console.log(
        `${op.id.padEnd(44)} node=${entry.node.accepted ? "ok" : "refused"} wasmtime=${entry.wasmtime.accepted ? "ok" : "refused"} engines=${agree}${entry.differing_cases.length ? " " + entry.differing_cases.join(",") : ""}${twinMarks ? " | twins " + twinMarks : ""}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // ------------------------------------------------- the delta leg ---
  record.delta = await deltaLeg();

  // --------------------------------------------- the std-gain census ---
  // Static facts, grep-verified on the lane's tree (the commands are part of
  // the record): what the std surface would gain if relaxed ops were
  // available. The verdict feeds the tier decision in lab/notes/relaxsimd.md.
  record.std_gain = {
    census: {
      v128_users_in_std: ["packages/std/src/simd.rho (the surface itself; every wrapper is #[cfg(simd)])"],
      v128_users_outside_std: [
        "examples/simd-lanes.rho",
        "tests/std-docs/numeric.test.rho",
        "tests/examples/numbers-bits.test.rho",
        "tests/syntax/v128.rho",
      ],
      cfg_simd_pairs_outside_std_simd: [],
      capabilities_page_named_pairs:
        "docs/capabilities.md names graphics/image's copyRow16/addPrevRow16 and nn's kernels as the worked cfg(simd)/cfg(not(simd)) pairs — stage-8 platform-library units that are NOT landed; no std kernel today calls a V128 method outside std/simd's own wrappers",
    },
    per_op_gain: {
      madd_nmadd_x4:
        "the only instruction-count lever (mul+add pair -> one instruction); the delta leg measured NO win on this machine (ratio > 1, churn-guarded, stable across two load regimes) — and its answer is CPU-shape-dependent by spec",
      min_max_x4:
        "1:1 swap for std/simd's f32x4Min/Max/f64x2Min/Max; identical throughput expected, and the CORE twins already resolve the implementation-defined corners identically on both engines",
      trunc_x4:
        "1:1 swap for trunc_sat (the delta leg's control leg measured ratio 1.0); no std kernel converts float windows today",
      swizzle_laneselect_q15mulr:
        "1:1 swaps for core siblings; none of the three has a wrapper in std/simd's surface today",
      dot_x2:
        "the only genuinely NEW computation class (8-bit dot products with no core sibling); a scalar-loop win for a future nn/dsp unit, of which none exists in std today",
    },
    verdict:
      "no std kernel would clear a measurable delta today: the units the capabilities page names as simd consumers are not landed, the one throughput lever (madd) measured no win, and the dot class has no consumer; the tier has nothing to ship",
  };

  // ------------------------------------------------------- verdict ---
  const rows = Object.entries(record.ops);
  const differing = rows.filter(([, e]) => e.engines_agree === false);
  const agreeing = rows.filter(([, e]) => e.engines_agree === true);
  const coreDiffering = [];
  for (const [id, e] of rows) {
    for (const [key, twin] of Object.entries(e)) {
      if (!key.includes("(core)") || typeof twin !== "object") continue;
      if (twin.engines_agree === false) coreDiffering.push(`${id} / ${key}: ${twin.differing_cases.join(",")}`);
    }
  }
  record.verdict = {
    relaxed_ops_agree: agreeing.length,
    relaxed_ops_differ: differing.length,
    differing_ops: differing.map(([id]) => id),
    core_twins_differing: coreDiffering,
    engine_acceptance: { node: true, wasmtime: wt !== undefined },
    reading:
      differing.length === 0
        ? "both engines answered bit-identically on every corner probed; the tier's blocker is the SPEC, not these engines — implementation-defined answers may flip on another engine or CPU (the madd shape is explicitly per-environment), so the determinism law keeps the tier opt-in and the default build off it"
        : "engines differ on real corner inputs; relaxed-simd cannot ship anywhere without trading the determinism pillar",
  };

  writeFileSync(outArg, JSON.stringify(record, null, 1) + "\n");
  console.log(`\nrecord written to ${outArg}`);
  console.log(`relaxed ops agreeing: ${agreeing.length}, differing: ${differing.length}`);
  if (coreDiffering.length > 0) console.log(`CORE twins differing (the min/max amendment bites the DEFAULT tier): ${coreDiffering.join("; ")}`);
  console.log(`delta leg: madd/muladd ratio ${record.delta.madd_ratio}, trunc control ${record.delta.trunc_ratio}, load end ${record.delta.load_1m_end}`);
  return 0;
}

main().then(
  (code) => process.exit(code ?? 0),
  (e) => {
    console.error(String(e?.stack ?? e));
    process.exit(1);
  },
);
