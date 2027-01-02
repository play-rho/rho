#!/usr/bin/env node
/**
 * The mixed-precision GEMM's cure ladder (lab/results/mixedgemm-ladder-<date>.json).
 *
 * The band's readings (the census's mixedFraction rows) sit at 1.27–1.93x
 * of the same-shape f32 kernel against the declared 0.5–0.75 fractions.
 * The two fallthroughs the walk still rides:
 *
 * - the float rows (f16 here; bf16 and the two f8 rows share the shape)
 *   decode once into compact f32 scratch and ride a multiply loop whose
 *   inner term broadcasts one decoded A cell per product through a lane
 *   extract and a splat — the extract/splat crossing per term;
 * - the integer rows pack B with one scalar storeI16 per cell per pair
 *   slot and hold the last k quad back to scalar chains, so ~6% of k and
 *   the whole pack run at scalar cost beside a 0.375-ops/MAC dot core.
 *
 * The arms, per dtype, all spelling the SAME contract computation (the
 * checksum law groups them before any timing; the group value is the
 * census row's own checksum at this shape):
 *
 * - `seat`      — the shipped library call (import kernels/mixed), the anchor;
 * - `f32ref`    — the same-shape f32 gemm baseline (import kernels/gemm),
 *                 the fraction's denominator in the same process;
 * - `bcast`     — the float walk with A decoded into a broadcast layout
 *                 (one F32x4 of the cell's f32 value per stored cell): the
 *                 multiply's per-term extract+splat collapses into one
 *                 already-broadcast load, the arithmetic untouched;
 * - `bcastJ2`   — bcast with the j walk unrolled to eight columns a step
 *                 (one broadcast A load serves two column quads);
 * - `bcastK2`   — bcast with the k walk unrolled to two quads a step;
 * - `ipack`     — the i8 walk with the B pack built by the byte-shuffle
 *                 record network (three shuffles per column pair per row
 *                 quad) beside the shipped dot loop;
 * - `ipackFull` — ipack with A copied once into a 16-byte-padded scratch,
 *                 so the dot walks every k quad and only the `k % 4`
 *                 cells stay scalar;
 * - `ipackFull4`— ipackFull with four column pairs per dot step (one
 *                 duplicated A vector serves eight dots).
 *
 * The laws are the numerics harness's: one timed run = one main() call =
 * the fixed fill + reps passes + one checksum line; every arm's checksum
 * byte-identical (and equal to the census row's own at this shape); live
 * objects 0 after every V8 run; calibrated interleaved min-of-rounds with
 * the arms rotated per round; the wasmtime leg rotates clocked spawns.
 *
 * Run, through the memory-bounded runner:
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 2400 -- node lab/mixedgemm-ladder.mjs
 *   (--skip-wasmtime drops the wasmtime leg; the record names it)
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compiler,
  instantiateArmV8,
  runClockedWasmtime,
  plainDriverSource,
  clockedDriverSource,
  detectWasmtime,
  calibrationReading,
  repoScopes,
  repoResolve,
} from "./numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "./numerics/schema.mjs";

const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

const M = 64;
const K = 64;
const N = 64;
const REPS_V8 = 40;
const REPS_WASMTIME = 200;

const SKIP_WASMTIME = process.argv.includes("--skip-wasmtime");
const roundsArg = process.argv.indexOf("--rounds");
const ROUNDS = roundsArg >= 0 ? Number(process.argv[roundsArg + 1]) : 6;
const WT_ROUNDS = roundsArg >= 0 ? Math.max(2, Math.min(4, ROUNDS)) : 3;

// ---------------------------------------------------------------- helpers --

/** The float variant helpers: the broadcast-decode walk and its unrolled
 * multiply loops, f16 spelled (bf16/f8 inherit the shape through their
 * own codecs). The arithmetic is the shipped walk's own: each output
 * cell keeps its p-ascending f32 chain over the decoded values, four
 * lanes at a time — only the A cells' ride into the loop changes. */
const FLOAT_HELPERS = `
import "kernels/convert";

fn gatherF16QuadL(src: Slice[f16], i: i32) -> I32x4 {
  let h = I32x4.splat(src.getUnchecked(i).toBits());
  let h1 = h.withLane(1, src.getUnchecked(i + 1).toBits());
  let h2 = h1.withLane(2, src.getUnchecked(i + 2).toBits());
  return h2.withLane(3, src.getUnchecked(i + 3).toBits());
}

fn storeQuadF16(mut out: Slice[f16], i: i32, v: F32x4) -> unit {
  let pats = convert.encodeF16Lanes(v);
  out.setUnchecked(i, f16.fromBits(pats.lane(0)));
  out.setUnchecked(i + 1, f16.fromBits(pats.lane(1)));
  out.setUnchecked(i + 2, f16.fromBits(pats.lane(2)));
  out.setUnchecked(i + 3, f16.fromBits(pats.lane(3)));
}

// The broadcast decode: A stored as one F32x4 of the cell's f32 value
// per cell (four f32 slots), B decoded contiguous — the shipped walk's
// decode pass with the A slots replicated.
fn decodeBcastF16(a: Slice[f16], b: Slice[f16], m: i32, k: i32, n: i32, mut abw: Slice[f32], mut bw: Slice[f32]) -> unit {
  let mut i = 0;
  while i < m {
    let mut p = 0;
    while p + 4 <= k {
      let v = convert.decodeF16Lanes(gatherF16QuadL(a, i * k + p));
      abw.storeF32x4Unchecked((i * k + p) * 4, F32x4.splat(v.lane(0)));
      abw.storeF32x4Unchecked((i * k + p + 1) * 4, F32x4.splat(v.lane(1)));
      abw.storeF32x4Unchecked((i * k + p + 2) * 4, F32x4.splat(v.lane(2)));
      abw.storeF32x4Unchecked((i * k + p + 3) * 4, F32x4.splat(v.lane(3)));
      p += 4;
    }
    while p < k {
      abw.storeF32x4Unchecked((i * k + p) * 4, F32x4.splat(a[i * k + p].toF32()));
      p += 1;
    }
    i += 1;
  }
  let mut t = 0;
  while t + 4 <= k * n {
    bw.storeF32x4Unchecked(t, convert.decodeF16Lanes(gatherF16QuadL(b, t)));
    t += 4;
  }
  while t < k * n {
    bw[t] = b[t].toF32();
    t += 1;
  }
}

fn gemmF16Bcast(mut out: Slice[f16], a: Slice[f16], b: Slice[f16], m: i32, n: i32, k: i32) -> unit {
  let region: Array[f32] = Array.new(m * k * 4 + k * n, 0.0);
  let w: Slice[f32] = region[0..m * k * 4 + k * n];
  let abw: Slice[f32] = w[0..m * k * 4];
  let bw: Slice[f32] = w[m * k * 4..m * k * 4 + k * n];
  decodeBcastF16(a, b, m, k, n, abw, bw);
  let mut ip = 0;
  while ip + 4 <= m {
    let a0 = ip * k;
    let a1 = a0 + k;
    let a2 = a1 + k;
    let a3 = a2 + k;
    let o0 = ip * n;
    let o1 = o0 + n;
    let o2 = o1 + n;
    let o3 = o2 + n;
    let mut j = 0;
    while j < n {
      let mut acc0 = F32x4.splat(0.0);
      let mut acc1 = F32x4.splat(0.0);
      let mut acc2 = F32x4.splat(0.0);
      let mut acc3 = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        let bv0 = bw.loadF32x4Unchecked(p * n + j);
        let bv1 = bw.loadF32x4Unchecked((p + 1) * n + j);
        let bv2 = bw.loadF32x4Unchecked((p + 2) * n + j);
        let bv3 = bw.loadF32x4Unchecked((p + 3) * n + j);
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p) * 4) * bv0;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 1) * 4) * bv1;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 2) * 4) * bv2;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 3) * 4) * bv3;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p) * 4) * bv0;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 1) * 4) * bv1;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 2) * 4) * bv2;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 3) * 4) * bv3;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p) * 4) * bv0;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 1) * 4) * bv1;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 2) * 4) * bv2;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 3) * 4) * bv3;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p) * 4) * bv0;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 1) * 4) * bv1;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 2) * 4) * bv2;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 3) * 4) * bv3;
        p += 4;
      }
      storeQuadF16(out, o0 + j, acc0);
      storeQuadF16(out, o1 + j, acc1);
      storeQuadF16(out, o2 + j, acc2);
      storeQuadF16(out, o3 + j, acc3);
      j += 4;
    }
    ip += 4;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < n {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        acc = acc + abw.loadF32x4Unchecked((aBase + p) * 4) * bw.loadF32x4Unchecked(p * n + j);
        p += 1;
      }
      storeQuadF16(out, oBase + j, acc);
      j += 4;
    }
    ir += 1;
  }
  let mut i2 = 0;
  while i2 < m {
    let aBase = i2 * k;
    let oBase = i2 * n;
    let mut j2 = n / 4 * 4;
    while j2 < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + abw[(aBase + p) * 4] * bw[p * n + j2];
        p += 1;
      }
      out.setUnchecked(oBase + j2, f16.fromF32(acc));
      j2 += 1;
    }
    i2 += 1;
  }
}

fn gemmF16BcastJ2(mut out: Slice[f16], a: Slice[f16], b: Slice[f16], m: i32, n: i32, k: i32) -> unit {
  let region: Array[f32] = Array.new(m * k * 4 + k * n, 0.0);
  let w: Slice[f32] = region[0..m * k * 4 + k * n];
  let abw: Slice[f32] = w[0..m * k * 4];
  let bw: Slice[f32] = w[m * k * 4..m * k * 4 + k * n];
  decodeBcastF16(a, b, m, k, n, abw, bw);
  let nVec = n / 8 * 8;
  let mut ip = 0;
  while ip + 4 <= m {
    let a0 = ip * k;
    let a1 = a0 + k;
    let a2 = a1 + k;
    let a3 = a2 + k;
    let o0 = ip * n;
    let o1 = o0 + n;
    let o2 = o1 + n;
    let o3 = o2 + n;
    let mut j = 0;
    while j < nVec {
      let mut c00 = F32x4.splat(0.0);
      let mut c01 = F32x4.splat(0.0);
      let mut c02 = F32x4.splat(0.0);
      let mut c03 = F32x4.splat(0.0);
      let mut c10 = F32x4.splat(0.0);
      let mut c11 = F32x4.splat(0.0);
      let mut c12 = F32x4.splat(0.0);
      let mut c13 = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        let av0 = abw.loadF32x4Unchecked((a0 + p) * 4);
        let av1 = abw.loadF32x4Unchecked((a0 + p + 1) * 4);
        let av2 = abw.loadF32x4Unchecked((a0 + p + 2) * 4);
        let av3 = abw.loadF32x4Unchecked((a0 + p + 3) * 4);
        let av4 = abw.loadF32x4Unchecked((a1 + p) * 4);
        let av5 = abw.loadF32x4Unchecked((a1 + p + 1) * 4);
        let av6 = abw.loadF32x4Unchecked((a1 + p + 2) * 4);
        let av7 = abw.loadF32x4Unchecked((a1 + p + 3) * 4);
        let av8 = abw.loadF32x4Unchecked((a2 + p) * 4);
        let av9 = abw.loadF32x4Unchecked((a2 + p + 1) * 4);
        let av10 = abw.loadF32x4Unchecked((a2 + p + 2) * 4);
        let av11 = abw.loadF32x4Unchecked((a2 + p + 3) * 4);
        let av12 = abw.loadF32x4Unchecked((a3 + p) * 4);
        let av13 = abw.loadF32x4Unchecked((a3 + p + 1) * 4);
        let av14 = abw.loadF32x4Unchecked((a3 + p + 2) * 4);
        let av15 = abw.loadF32x4Unchecked((a3 + p + 3) * 4);
        let b00 = bw.loadF32x4Unchecked(p * n + j);
        let b01 = bw.loadF32x4Unchecked((p + 1) * n + j);
        let b02 = bw.loadF32x4Unchecked((p + 2) * n + j);
        let b03 = bw.loadF32x4Unchecked((p + 3) * n + j);
        let b10 = bw.loadF32x4Unchecked(p * n + j + 4);
        let b11 = bw.loadF32x4Unchecked((p + 1) * n + j + 4);
        let b12 = bw.loadF32x4Unchecked((p + 2) * n + j + 4);
        let b13 = bw.loadF32x4Unchecked((p + 3) * n + j + 4);
        c00 = c00 + av0 * b00;
        c00 = c00 + av1 * b01;
        c00 = c00 + av2 * b02;
        c00 = c00 + av3 * b03;
        c01 = c01 + av4 * b00;
        c01 = c01 + av5 * b01;
        c01 = c01 + av6 * b02;
        c01 = c01 + av7 * b03;
        c02 = c02 + av8 * b00;
        c02 = c02 + av9 * b01;
        c02 = c02 + av10 * b02;
        c02 = c02 + av11 * b03;
        c03 = c03 + av12 * b00;
        c03 = c03 + av13 * b01;
        c03 = c03 + av14 * b02;
        c03 = c03 + av15 * b03;
        c10 = c10 + av0 * b10;
        c10 = c10 + av1 * b11;
        c10 = c10 + av2 * b12;
        c10 = c10 + av3 * b13;
        c11 = c11 + av4 * b10;
        c11 = c11 + av5 * b11;
        c11 = c11 + av6 * b12;
        c11 = c11 + av7 * b13;
        c12 = c12 + av8 * b10;
        c12 = c12 + av9 * b11;
        c12 = c12 + av10 * b12;
        c12 = c12 + av11 * b13;
        c13 = c13 + av12 * b10;
        c13 = c13 + av13 * b11;
        c13 = c13 + av14 * b12;
        c13 = c13 + av15 * b13;
        p += 4;
      }
      storeQuadF16(out, o0 + j, c00);
      storeQuadF16(out, o1 + j, c01);
      storeQuadF16(out, o2 + j, c02);
      storeQuadF16(out, o3 + j, c03);
      storeQuadF16(out, o0 + j + 4, c10);
      storeQuadF16(out, o1 + j + 4, c11);
      storeQuadF16(out, o2 + j + 4, c12);
      storeQuadF16(out, o3 + j + 4, c13);
      j += 8;
    }
    while j < n {
      let mut acc0 = F32x4.splat(0.0);
      let mut acc1 = F32x4.splat(0.0);
      let mut acc2 = F32x4.splat(0.0);
      let mut acc3 = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        let bv0 = bw.loadF32x4Unchecked(p * n + j);
        let bv1 = bw.loadF32x4Unchecked((p + 1) * n + j);
        let bv2 = bw.loadF32x4Unchecked((p + 2) * n + j);
        let bv3 = bw.loadF32x4Unchecked((p + 3) * n + j);
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p) * 4) * bv0;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 1) * 4) * bv1;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 2) * 4) * bv2;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 3) * 4) * bv3;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p) * 4) * bv0;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 1) * 4) * bv1;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 2) * 4) * bv2;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 3) * 4) * bv3;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p) * 4) * bv0;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 1) * 4) * bv1;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 2) * 4) * bv2;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 3) * 4) * bv3;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p) * 4) * bv0;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 1) * 4) * bv1;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 2) * 4) * bv2;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 3) * 4) * bv3;
        p += 4;
      }
      storeQuadF16(out, o0 + j, acc0);
      storeQuadF16(out, o1 + j, acc1);
      storeQuadF16(out, o2 + j, acc2);
      storeQuadF16(out, o3 + j, acc3);
      j += 4;
    }
    ip += 4;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < n {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        acc = acc + abw.loadF32x4Unchecked((aBase + p) * 4) * bw.loadF32x4Unchecked(p * n + j);
        p += 1;
      }
      storeQuadF16(out, oBase + j, acc);
      j += 4;
    }
    ir += 1;
  }
  let mut i2 = 0;
  while i2 < m {
    let aBase = i2 * k;
    let oBase = i2 * n;
    let mut j2 = n / 4 * 4;
    while j2 < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + abw[(aBase + p) * 4] * bw[p * n + j2];
        p += 1;
      }
      out.setUnchecked(oBase + j2, f16.fromF32(acc));
      j2 += 1;
    }
    i2 += 1;
  }
}

fn gemmF16BcastK2(mut out: Slice[f16], a: Slice[f16], b: Slice[f16], m: i32, n: i32, k: i32) -> unit {
  let region: Array[f32] = Array.new(m * k * 4 + k * n, 0.0);
  let w: Slice[f32] = region[0..m * k * 4 + k * n];
  let abw: Slice[f32] = w[0..m * k * 4];
  let bw: Slice[f32] = w[m * k * 4..m * k * 4 + k * n];
  decodeBcastF16(a, b, m, k, n, abw, bw);
  let k8 = k / 8 * 8;
  let mut ip = 0;
  while ip + 4 <= m {
    let a0 = ip * k;
    let a1 = a0 + k;
    let a2 = a1 + k;
    let a3 = a2 + k;
    let o0 = ip * n;
    let o1 = o0 + n;
    let o2 = o1 + n;
    let o3 = o2 + n;
    let mut j = 0;
    while j < n {
      let mut acc0 = F32x4.splat(0.0);
      let mut acc1 = F32x4.splat(0.0);
      let mut acc2 = F32x4.splat(0.0);
      let mut acc3 = F32x4.splat(0.0);
      let mut p = 0;
      while p < k8 {
        let bv0 = bw.loadF32x4Unchecked(p * n + j);
        let bv1 = bw.loadF32x4Unchecked((p + 1) * n + j);
        let bv2 = bw.loadF32x4Unchecked((p + 2) * n + j);
        let bv3 = bw.loadF32x4Unchecked((p + 3) * n + j);
        let bv4 = bw.loadF32x4Unchecked((p + 4) * n + j);
        let bv5 = bw.loadF32x4Unchecked((p + 5) * n + j);
        let bv6 = bw.loadF32x4Unchecked((p + 6) * n + j);
        let bv7 = bw.loadF32x4Unchecked((p + 7) * n + j);
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p) * 4) * bv0;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 1) * 4) * bv1;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 2) * 4) * bv2;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 3) * 4) * bv3;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 4) * 4) * bv4;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 5) * 4) * bv5;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 6) * 4) * bv6;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 7) * 4) * bv7;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p) * 4) * bv0;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 1) * 4) * bv1;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 2) * 4) * bv2;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 3) * 4) * bv3;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 4) * 4) * bv4;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 5) * 4) * bv5;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 6) * 4) * bv6;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 7) * 4) * bv7;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p) * 4) * bv0;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 1) * 4) * bv1;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 2) * 4) * bv2;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 3) * 4) * bv3;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 4) * 4) * bv4;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 5) * 4) * bv5;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 6) * 4) * bv6;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 7) * 4) * bv7;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p) * 4) * bv0;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 1) * 4) * bv1;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 2) * 4) * bv2;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 3) * 4) * bv3;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 4) * 4) * bv4;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 5) * 4) * bv5;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 6) * 4) * bv6;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 7) * 4) * bv7;
        p += 8;
      }
      while p < k {
        let bv = bw.loadF32x4Unchecked(p * n + j);
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p) * 4) * bv;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p) * 4) * bv;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p) * 4) * bv;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p) * 4) * bv;
        p += 1;
      }
      storeQuadF16(out, o0 + j, acc0);
      storeQuadF16(out, o1 + j, acc1);
      storeQuadF16(out, o2 + j, acc2);
      storeQuadF16(out, o3 + j, acc3);
      j += 4;
    }
    ip += 4;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < n {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        acc = acc + abw.loadF32x4Unchecked((aBase + p) * 4) * bw.loadF32x4Unchecked(p * n + j);
        p += 1;
      }
      storeQuadF16(out, oBase + j, acc);
      j += 4;
    }
    ir += 1;
  }
  let mut i2 = 0;
  while i2 < m {
    let aBase = i2 * k;
    let oBase = i2 * n;
    let mut j2 = n / 4 * 4;
    while j2 < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + abw[(aBase + p) * 4] * bw[p * n + j2];
        p += 1;
      }
      out.setUnchecked(oBase + j2, f16.fromF32(acc));
      j2 += 1;
    }
    i2 += 1;
  }
}
// The J2 multiply over a caller-decoded broadcast scratch — the probe
// arm rides it to time the multiply and the stores alone.
fn gemmF16MulFrom(mut out: Slice[f16], abw: Slice[f32], bw: Slice[f32], m: i32, n: i32, k: i32) -> unit {
  let nVec = n / 8 * 8;
  let mut ip = 0;
  while ip + 4 <= m {
    let a0 = ip * k;
    let a1 = a0 + k;
    let a2 = a1 + k;
    let a3 = a2 + k;
    let o0 = ip * n;
    let o1 = o0 + n;
    let o2 = o1 + n;
    let o3 = o2 + n;
    let mut j = 0;
    while j < nVec {
      let mut c00 = F32x4.splat(0.0);
      let mut c01 = F32x4.splat(0.0);
      let mut c02 = F32x4.splat(0.0);
      let mut c03 = F32x4.splat(0.0);
      let mut c10 = F32x4.splat(0.0);
      let mut c11 = F32x4.splat(0.0);
      let mut c12 = F32x4.splat(0.0);
      let mut c13 = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        let av0 = abw.loadF32x4Unchecked((a0 + p) * 4);
        let av1 = abw.loadF32x4Unchecked((a0 + p + 1) * 4);
        let av2 = abw.loadF32x4Unchecked((a0 + p + 2) * 4);
        let av3 = abw.loadF32x4Unchecked((a0 + p + 3) * 4);
        let av4 = abw.loadF32x4Unchecked((a1 + p) * 4);
        let av5 = abw.loadF32x4Unchecked((a1 + p + 1) * 4);
        let av6 = abw.loadF32x4Unchecked((a1 + p + 2) * 4);
        let av7 = abw.loadF32x4Unchecked((a1 + p + 3) * 4);
        let av8 = abw.loadF32x4Unchecked((a2 + p) * 4);
        let av9 = abw.loadF32x4Unchecked((a2 + p + 1) * 4);
        let av10 = abw.loadF32x4Unchecked((a2 + p + 2) * 4);
        let av11 = abw.loadF32x4Unchecked((a2 + p + 3) * 4);
        let av12 = abw.loadF32x4Unchecked((a3 + p) * 4);
        let av13 = abw.loadF32x4Unchecked((a3 + p + 1) * 4);
        let av14 = abw.loadF32x4Unchecked((a3 + p + 2) * 4);
        let av15 = abw.loadF32x4Unchecked((a3 + p + 3) * 4);
        let b00 = bw.loadF32x4Unchecked(p * n + j);
        let b01 = bw.loadF32x4Unchecked((p + 1) * n + j);
        let b02 = bw.loadF32x4Unchecked((p + 2) * n + j);
        let b03 = bw.loadF32x4Unchecked((p + 3) * n + j);
        let b10 = bw.loadF32x4Unchecked(p * n + j + 4);
        let b11 = bw.loadF32x4Unchecked((p + 1) * n + j + 4);
        let b12 = bw.loadF32x4Unchecked((p + 2) * n + j + 4);
        let b13 = bw.loadF32x4Unchecked((p + 3) * n + j + 4);
        c00 = c00 + av0 * b00;
        c00 = c00 + av1 * b01;
        c00 = c00 + av2 * b02;
        c00 = c00 + av3 * b03;
        c01 = c01 + av4 * b00;
        c01 = c01 + av5 * b01;
        c01 = c01 + av6 * b02;
        c01 = c01 + av7 * b03;
        c02 = c02 + av8 * b00;
        c02 = c02 + av9 * b01;
        c02 = c02 + av10 * b02;
        c02 = c02 + av11 * b03;
        c03 = c03 + av12 * b00;
        c03 = c03 + av13 * b01;
        c03 = c03 + av14 * b02;
        c03 = c03 + av15 * b03;
        c10 = c10 + av0 * b10;
        c10 = c10 + av1 * b11;
        c10 = c10 + av2 * b12;
        c10 = c10 + av3 * b13;
        c11 = c11 + av4 * b10;
        c11 = c11 + av5 * b11;
        c11 = c11 + av6 * b12;
        c11 = c11 + av7 * b13;
        c12 = c12 + av8 * b10;
        c12 = c12 + av9 * b11;
        c12 = c12 + av10 * b12;
        c12 = c12 + av11 * b13;
        c13 = c13 + av12 * b10;
        c13 = c13 + av13 * b11;
        c13 = c13 + av14 * b12;
        c13 = c13 + av15 * b13;
        p += 4;
      }
      storeQuadF16(out, o0 + j, c00);
      storeQuadF16(out, o1 + j, c01);
      storeQuadF16(out, o2 + j, c02);
      storeQuadF16(out, o3 + j, c03);
      storeQuadF16(out, o0 + j + 4, c10);
      storeQuadF16(out, o1 + j + 4, c11);
      storeQuadF16(out, o2 + j + 4, c12);
      storeQuadF16(out, o3 + j + 4, c13);
      j += 8;
    }
    while j < n {
      let mut acc0 = F32x4.splat(0.0);
      let mut acc1 = F32x4.splat(0.0);
      let mut acc2 = F32x4.splat(0.0);
      let mut acc3 = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        let bv0 = bw.loadF32x4Unchecked(p * n + j);
        let bv1 = bw.loadF32x4Unchecked((p + 1) * n + j);
        let bv2 = bw.loadF32x4Unchecked((p + 2) * n + j);
        let bv3 = bw.loadF32x4Unchecked((p + 3) * n + j);
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p) * 4) * bv0;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 1) * 4) * bv1;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 2) * 4) * bv2;
        acc0 = acc0 + abw.loadF32x4Unchecked((a0 + p + 3) * 4) * bv3;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p) * 4) * bv0;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 1) * 4) * bv1;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 2) * 4) * bv2;
        acc1 = acc1 + abw.loadF32x4Unchecked((a1 + p + 3) * 4) * bv3;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p) * 4) * bv0;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 1) * 4) * bv1;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 2) * 4) * bv2;
        acc2 = acc2 + abw.loadF32x4Unchecked((a2 + p + 3) * 4) * bv3;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p) * 4) * bv0;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 1) * 4) * bv1;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 2) * 4) * bv2;
        acc3 = acc3 + abw.loadF32x4Unchecked((a3 + p + 3) * 4) * bv3;
        p += 4;
      }
      storeQuadF16(out, o0 + j, acc0);
      storeQuadF16(out, o1 + j, acc1);
      storeQuadF16(out, o2 + j, acc2);
      storeQuadF16(out, o3 + j, acc3);
      j += 4;
    }
    ip += 4;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < n {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < k {
        acc = acc + abw.loadF32x4Unchecked((aBase + p) * 4) * bw.loadF32x4Unchecked(p * n + j);
        p += 1;
      }
      storeQuadF16(out, oBase + j, acc);
      j += 4;
    }
    ir += 1;
  }
  let mut i2 = 0;
  while i2 < m {
    let aBase = i2 * k;
    let oBase = i2 * n;
    let mut j2 = n / 4 * 4;
    while j2 < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + abw[(aBase + p) * 4] * bw[p * n + j2];
        p += 1;
      }
      out.setUnchecked(oBase + j2, f16.fromF32(acc));
      j2 += 1;
    }
    i2 += 1;
  }
}
`;

/** The integer variant helpers: the byte-shuffle B pack and the dot
 * walks over it, i8 spelled (i16 rides the same masks through the raw
 * 16-bit loads). The record layout is the shipped pack's own — the dot
 * lanes consume the same values — so the integers are the shipped walk's
 * wrapping chain exactly. */
const INT_HELPERS = `
fn packVecI8(b: Slice[byte], k: i32, n: i32, ldb: i32, mut pw: Slice[byte], quadsAll: i32, nPairs: i32, groups: i32) -> unit {
  let mut q = 0;
  while q < quadsAll {
    let rowB = q * 4 * ldb;
    let mut g = 0;
    while g < groups {
      let jBase = g * 8;
      let w0 = b.load8x8SUnchecked(rowB + jBase).bits().asI8x16();
      let w1 = b.load8x8SUnchecked((q * 4 + 1) * ldb + jBase).bits().asI8x16();
      let w2 = b.load8x8SUnchecked((q * 4 + 2) * ldb + jBase).bits().asI8x16();
      let w3 = b.load8x8SUnchecked((q * 4 + 3) * ldb + jBase).bits().asI8x16();
      let h0 = w0.shuffle(w1, 0, 1, 16, 17, 0, 0, 0, 0, 2, 3, 18, 19, 0, 0, 0, 0);
      let h0b = w2.shuffle(w3, 0, 1, 16, 17, 0, 0, 0, 0, 2, 3, 18, 19, 0, 0, 0, 0);
      let r0 = h0.shuffle(h0b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      let h1 = w0.shuffle(w1, 4, 5, 20, 21, 0, 0, 0, 0, 6, 7, 22, 23, 0, 0, 0, 0);
      let h1b = w2.shuffle(w3, 4, 5, 20, 21, 0, 0, 0, 0, 6, 7, 22, 23, 0, 0, 0, 0);
      let r1 = h1.shuffle(h1b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      let h2 = w0.shuffle(w1, 8, 9, 24, 25, 0, 0, 0, 0, 10, 11, 26, 27, 0, 0, 0, 0);
      let h2b = w2.shuffle(w3, 8, 9, 24, 25, 0, 0, 0, 0, 10, 11, 26, 27, 0, 0, 0, 0);
      let r2 = h2.shuffle(h2b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      let h3 = w0.shuffle(w1, 12, 13, 28, 29, 0, 0, 0, 0, 14, 15, 30, 31, 0, 0, 0, 0);
      let h3b = w2.shuffle(w3, 12, 13, 28, 29, 0, 0, 0, 0, 14, 15, 30, 31, 0, 0, 0, 0);
      let r3 = h3.shuffle(h3b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      pw.storeI8x16Unchecked((g * 4 * quadsAll + q) * 16, r0);
      pw.storeI8x16Unchecked(((g * 4 + 1) * quadsAll + q) * 16, r1);
      pw.storeI8x16Unchecked(((g * 4 + 2) * quadsAll + q) * 16, r2);
      pw.storeI8x16Unchecked(((g * 4 + 3) * quadsAll + q) * 16, r3);
      g += 1;
    }
    q += 1;
  }
  let mut p = 0;
  while p < (quadsAll * 4) {
    let qq = p >> 2;
    let lane = (p & 3) << 1;
    let rowBase = p * ldb;
    let mut t = groups * 4;
    while t < nPairs {
      let base = (t * quadsAll + qq) * 16;
      pw.storeI16(base + lane, b.loadI8(rowBase + t * 2) as i16);
      pw.storeI16(base + lane + 8, b.loadI8(rowBase + t * 2 + 1) as i16);
      t += 1;
    }
    p += 1;
  }
}

// The three integer variants. Each builds the same pack (the vector
// network over full 8-column groups, the scalar builder beside it for
// the pair remainder), then runs its own dot shape: gemmI8Pack the
// shipped two-pair loop with the last quad held back; gemmI8PackFull
// the same loop over a 16-byte-padded copy of A so every quad rides the
// dots; gemmI8PackFull4 that walk at four pairs a step. The odd pair
// and the odd last column keep the shipped scalar chains (dead at the
// ladder's 64x64x64 shape, spelled for coverage).
fn gemmI8Pack(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let quads = if quadsAll > 0 { quadsAll - 1 } else { 0 };
  let kDot = quads * 4;
  let nPairs = n / 2;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecI8(b, k, n, k, pw, quadsAll, nPairs, groups);
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    let nPairs2 = nPairs / 2 * 2;
    while t < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quads {
        let a8 = a.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accA.lane(0) + accA.lane(1);
      let mut acc1 = accA.lane(2) + accA.lane(3);
      let mut acc2 = accB.lane(0) + accB.lane(1);
      let mut acc3 = accB.lane(2) + accB.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + t * 2);
        acc1 = acc1 + av * b.loadI8(p * k + t * 2 + 1);
        acc2 = acc2 + av * b.loadI8(p * k + t * 2 + 2);
        acc3 = acc3 + av * b.loadI8(p * k + t * 2 + 3);
        p += 1;
      }
      out.storeI8(oRow + t * 2, acc0 as i8);
      out.storeI8(oRow + t * 2 + 1, acc1 as i8);
      out.storeI8(oRow + t * 2 + 2, acc2 as i8);
      out.storeI8(oRow + t * 2 + 3, acc3 as i8);
      t += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quads {
        let a8 = a.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accV.lane(0) + accV.lane(1);
      let mut acc1 = accV.lane(2) + accV.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + tp * 2);
        acc1 = acc1 + av * b.loadI8(p * k + tp * 2 + 1);
        p += 1;
      }
      out.storeI8(oRow + tp * 2, acc0 as i8);
      out.storeI8(oRow + tp * 2 + 1, acc1 as i8);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(p * k + nPairs * 2);
        p += 1;
      }
      out.storeI8(oRow + nPairs * 2, acc as i8);
    }
    i += 1;
  }
}

fn gemmI8PackFull(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecI8(b, k, n, k, pw, quadsAll, nPairs, groups);
  // A rides a 16-byte-padded copy: the last quad's eight-byte load at
  // the last row stays inside the scratch, so the dots cover every quad
  // and only the k-mod-4 cells keep the scalar chain.
  let bytesA = m * k;
  let padCells = bytesA + 16;
  let padA: Array[byte] = Array.new(padCells, 0byte);
  let mut apw: Slice[byte] = padA[0..padCells];
  let mut cb = 0;
  while cb + 16 <= bytesA {
    apw.storeI8x16Unchecked(cb, a.loadI8x16Unchecked(cb));
    cb += 16;
  }
  while cb < bytesA {
    apw.storeU8Unchecked(cb, a.loadU8Unchecked(cb));
    cb += 1;
  }
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    let nPairs2 = nPairs / 2 * 2;
    while t < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accA.lane(0) + accA.lane(1);
      let mut acc1 = accA.lane(2) + accA.lane(3);
      let mut acc2 = accB.lane(0) + accB.lane(1);
      let mut acc3 = accB.lane(2) + accB.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + t * 2);
        acc1 = acc1 + av * b.loadI8(p * k + t * 2 + 1);
        acc2 = acc2 + av * b.loadI8(p * k + t * 2 + 2);
        acc3 = acc3 + av * b.loadI8(p * k + t * 2 + 3);
        p += 1;
      }
      out.storeI8(oRow + t * 2, acc0 as i8);
      out.storeI8(oRow + t * 2 + 1, acc1 as i8);
      out.storeI8(oRow + t * 2 + 2, acc2 as i8);
      out.storeI8(oRow + t * 2 + 3, acc3 as i8);
      t += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accV.lane(0) + accV.lane(1);
      let mut acc1 = accV.lane(2) + accV.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + tp * 2);
        acc1 = acc1 + av * b.loadI8(p * k + tp * 2 + 1);
        p += 1;
      }
      out.storeI8(oRow + tp * 2, acc0 as i8);
      out.storeI8(oRow + tp * 2 + 1, acc1 as i8);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(p * k + nPairs * 2);
        p += 1;
      }
      out.storeI8(oRow + nPairs * 2, acc as i8);
    }
    i += 1;
  }
}

fn gemmI8PackFull4(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let steps = nPairs / 4 * 4;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecI8(b, k, n, k, pw, quadsAll, nPairs, groups);
  let bytesA = m * k;
  let padCells = bytesA + 16;
  let padA: Array[byte] = Array.new(padCells, 0byte);
  let mut apw: Slice[byte] = padA[0..padCells];
  let mut cb = 0;
  while cb + 16 <= bytesA {
    apw.storeI8x16Unchecked(cb, a.loadI8x16Unchecked(cb));
    cb += 16;
  }
  while cb < bytesA {
    apw.storeU8Unchecked(cb, a.loadU8Unchecked(cb));
    cb += 1;
  }
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    while t < steps {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 3) * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accA.lane(0) + accA.lane(1);
      let mut acc1 = accA.lane(2) + accA.lane(3);
      let mut acc2 = accB.lane(0) + accB.lane(1);
      let mut acc3 = accB.lane(2) + accB.lane(3);
      let mut acc4 = accC.lane(0) + accC.lane(1);
      let mut acc5 = accC.lane(2) + accC.lane(3);
      let mut acc6 = accD.lane(0) + accD.lane(1);
      let mut acc7 = accD.lane(2) + accD.lane(3);
      let mut p = kDot;
      while p < k {
        let av = apw.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + t * 2);
        acc1 = acc1 + av * b.loadI8(p * k + t * 2 + 1);
        acc2 = acc2 + av * b.loadI8(p * k + t * 2 + 2);
        acc3 = acc3 + av * b.loadI8(p * k + t * 2 + 3);
        acc4 = acc4 + av * b.loadI8(p * k + t * 2 + 4);
        acc5 = acc5 + av * b.loadI8(p * k + t * 2 + 5);
        acc6 = acc6 + av * b.loadI8(p * k + t * 2 + 6);
        acc7 = acc7 + av * b.loadI8(p * k + t * 2 + 7);
        p += 1;
      }
      out.storeI8(oRow + t * 2, acc0 as i8);
      out.storeI8(oRow + t * 2 + 1, acc1 as i8);
      out.storeI8(oRow + t * 2 + 2, acc2 as i8);
      out.storeI8(oRow + t * 2 + 3, acc3 as i8);
      out.storeI8(oRow + t * 2 + 4, acc4 as i8);
      out.storeI8(oRow + t * 2 + 5, acc5 as i8);
      out.storeI8(oRow + t * 2 + 6, acc6 as i8);
      out.storeI8(oRow + t * 2 + 7, acc7 as i8);
      t += 4;
    }
    let mut t2 = steps;
    let nPairs2 = nPairs / 2 * 2;
    while t2 < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t2 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t2 + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accA.lane(0) + accA.lane(1);
      let mut acc1 = accA.lane(2) + accA.lane(3);
      let mut acc2 = accB.lane(0) + accB.lane(1);
      let mut acc3 = accB.lane(2) + accB.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + t2 * 2);
        acc1 = acc1 + av * b.loadI8(p * k + t2 * 2 + 1);
        acc2 = acc2 + av * b.loadI8(p * k + t2 * 2 + 2);
        acc3 = acc3 + av * b.loadI8(p * k + t2 * 2 + 3);
        p += 1;
      }
      out.storeI8(oRow + t2 * 2, acc0 as i8);
      out.storeI8(oRow + t2 * 2 + 1, acc1 as i8);
      out.storeI8(oRow + t2 * 2 + 2, acc2 as i8);
      out.storeI8(oRow + t2 * 2 + 3, acc3 as i8);
      t2 += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accV.lane(0) + accV.lane(1);
      let mut acc1 = accV.lane(2) + accV.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + tp * 2);
        acc1 = acc1 + av * b.loadI8(p * k + tp * 2 + 1);
        p += 1;
      }
      out.storeI8(oRow + tp * 2, acc0 as i8);
      out.storeI8(oRow + tp * 2 + 1, acc1 as i8);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(p * k + nPairs * 2);
        p += 1;
      }
      out.storeI8(oRow + nPairs * 2, acc as i8);
    }
    i += 1;
  }
}
// The Full4 multiply over a caller-prepared padded A and pack — the
// probe arm rides it to time the dots and the stores alone.
fn gemmI8MulFull4From(mut out: Slice[byte], apw: Slice[byte], b: Slice[byte], pw: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let quadsAll = k / 4 * 4 / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let steps = nPairs / 4 * 4;
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    while t < steps {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 3) * quadsAll + q) * 16));
        q += 1;
      }
      let mut acc0 = accA.lane(0) + accA.lane(1);
      let mut acc1 = accA.lane(2) + accA.lane(3);
      let mut acc2 = accB.lane(0) + accB.lane(1);
      let mut acc3 = accB.lane(2) + accB.lane(3);
      let mut acc4 = accC.lane(0) + accC.lane(1);
      let mut acc5 = accC.lane(2) + accC.lane(3);
      let mut acc6 = accD.lane(0) + accD.lane(1);
      let mut acc7 = accD.lane(2) + accD.lane(3);
      let mut p = kDot;
      while p < k {
        let av = apw.loadI8(aRow + p);
        acc0 = acc0 + av * b.loadI8(p * k + t * 2);
        acc1 = acc1 + av * b.loadI8(p * k + t * 2 + 1);
        acc2 = acc2 + av * b.loadI8(p * k + t * 2 + 2);
        acc3 = acc3 + av * b.loadI8(p * k + t * 2 + 3);
        acc4 = acc4 + av * b.loadI8(p * k + t * 2 + 4);
        acc5 = acc5 + av * b.loadI8(p * k + t * 2 + 5);
        acc6 = acc6 + av * b.loadI8(p * k + t * 2 + 6);
        acc7 = acc7 + av * b.loadI8(p * k + t * 2 + 7);
        p += 1;
      }
      out.storeI8(oRow + t * 2, acc0 as i8);
      out.storeI8(oRow + t * 2 + 1, acc1 as i8);
      out.storeI8(oRow + t * 2 + 2, acc2 as i8);
      out.storeI8(oRow + t * 2 + 3, acc3 as i8);
      out.storeI8(oRow + t * 2 + 4, acc4 as i8);
      out.storeI8(oRow + t * 2 + 5, acc5 as i8);
      out.storeI8(oRow + t * 2 + 6, acc6 as i8);
      out.storeI8(oRow + t * 2 + 7, acc7 as i8);
      t += 4;
    }
    i += 1;
  }
}

// The deeper integer shapes: gemmI8PackFull8 walks eight column pairs a
// dot step (one duplicated A vector serves sixteen dots);
// gemmI8PackFullQ4 loads A sixteen bytes a time (four quads) and walks
// eight pairs a step inside the chunk.
fn gemmI8PackFull8(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let steps = nPairs / 8 * 8;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecI8(b, k, n, k, pw, quadsAll, nPairs, groups);
  let bytesA = m * k;
  let padCells = bytesA + 16;
  let padA: Array[byte] = Array.new(padCells, 0byte);
  let mut apw: Slice[byte] = padA[0..padCells];
  let mut cb = 0;
  while cb + 16 <= bytesA {
    apw.storeI8x16Unchecked(cb, a.loadI8x16Unchecked(cb));
    cb += 16;
  }
  while cb < bytesA {
    apw.storeU8Unchecked(cb, a.loadU8Unchecked(cb));
    cb += 1;
  }
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    while t < steps {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut accE = I32x4.splat(0);
      let mut accF = I32x4.splat(0);
      let mut accG = I32x4.splat(0);
      let mut accH = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 3) * quadsAll + q) * 16));
        accE = accE + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 4) * quadsAll + q) * 16));
        accF = accF + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 5) * quadsAll + q) * 16));
        accG = accG + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 6) * quadsAll + q) * 16));
        accH = accH + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 7) * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accA.lane(0) + accA.lane(1);
      let mut c1 = accA.lane(2) + accA.lane(3);
      let mut c2 = accB.lane(0) + accB.lane(1);
      let mut c3 = accB.lane(2) + accB.lane(3);
      let mut c4 = accC.lane(0) + accC.lane(1);
      let mut c5 = accC.lane(2) + accC.lane(3);
      let mut c6 = accD.lane(0) + accD.lane(1);
      let mut c7 = accD.lane(2) + accD.lane(3);
      let mut c8 = accE.lane(0) + accE.lane(1);
      let mut c9 = accE.lane(2) + accE.lane(3);
      let mut c10 = accF.lane(0) + accF.lane(1);
      let mut c11 = accF.lane(2) + accF.lane(3);
      let mut c12 = accG.lane(0) + accG.lane(1);
      let mut c13 = accG.lane(2) + accG.lane(3);
      let mut c14 = accH.lane(0) + accH.lane(1);
      let mut c15 = accH.lane(2) + accH.lane(3);
      let mut p = kDot;
      while p < k {
        let av = apw.loadI8(aRow + p);
        c0 = c0 + av * b.loadI8(p * k + t * 2);
        c1 = c1 + av * b.loadI8(p * k + t * 2 + 1);
        c2 = c2 + av * b.loadI8(p * k + t * 2 + 2);
        c3 = c3 + av * b.loadI8(p * k + t * 2 + 3);
        c4 = c4 + av * b.loadI8(p * k + t * 2 + 4);
        c5 = c5 + av * b.loadI8(p * k + t * 2 + 5);
        c6 = c6 + av * b.loadI8(p * k + t * 2 + 6);
        c7 = c7 + av * b.loadI8(p * k + t * 2 + 7);
        c8 = c8 + av * b.loadI8(p * k + t * 2 + 8);
        c9 = c9 + av * b.loadI8(p * k + t * 2 + 9);
        c10 = c10 + av * b.loadI8(p * k + t * 2 + 10);
        c11 = c11 + av * b.loadI8(p * k + t * 2 + 11);
        c12 = c12 + av * b.loadI8(p * k + t * 2 + 12);
        c13 = c13 + av * b.loadI8(p * k + t * 2 + 13);
        c14 = c14 + av * b.loadI8(p * k + t * 2 + 14);
        c15 = c15 + av * b.loadI8(p * k + t * 2 + 15);
        p += 1;
      }
      out.storeI8(oRow + t * 2, c0 as i8);
      out.storeI8(oRow + t * 2 + 1, c1 as i8);
      out.storeI8(oRow + t * 2 + 2, c2 as i8);
      out.storeI8(oRow + t * 2 + 3, c3 as i8);
      out.storeI8(oRow + t * 2 + 4, c4 as i8);
      out.storeI8(oRow + t * 2 + 5, c5 as i8);
      out.storeI8(oRow + t * 2 + 6, c6 as i8);
      out.storeI8(oRow + t * 2 + 7, c7 as i8);
      out.storeI8(oRow + t * 2 + 8, c8 as i8);
      out.storeI8(oRow + t * 2 + 9, c9 as i8);
      out.storeI8(oRow + t * 2 + 10, c10 as i8);
      out.storeI8(oRow + t * 2 + 11, c11 as i8);
      out.storeI8(oRow + t * 2 + 12, c12 as i8);
      out.storeI8(oRow + t * 2 + 13, c13 as i8);
      out.storeI8(oRow + t * 2 + 14, c14 as i8);
      out.storeI8(oRow + t * 2 + 15, c15 as i8);
      t += 8;
    }
    let mut t4 = steps;
    let steps4 = nPairs / 4 * 4;
    while t4 < steps4 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t4 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 3) * quadsAll + q) * 16));
        q += 1;
      }
      let c0 = accA.lane(0) + accA.lane(1);
      let c1 = accA.lane(2) + accA.lane(3);
      let c2 = accB.lane(0) + accB.lane(1);
      let c3 = accB.lane(2) + accB.lane(3);
      let c4 = accC.lane(0) + accC.lane(1);
      let c5 = accC.lane(2) + accC.lane(3);
      let c6 = accD.lane(0) + accD.lane(1);
      let c7 = accD.lane(2) + accD.lane(3);
      out.storeI8(oRow + t4 * 2, c0 as i8);
      out.storeI8(oRow + t4 * 2 + 1, c1 as i8);
      out.storeI8(oRow + t4 * 2 + 2, c2 as i8);
      out.storeI8(oRow + t4 * 2 + 3, c3 as i8);
      out.storeI8(oRow + t4 * 2 + 4, c4 as i8);
      out.storeI8(oRow + t4 * 2 + 5, c5 as i8);
      out.storeI8(oRow + t4 * 2 + 6, c6 as i8);
      out.storeI8(oRow + t4 * 2 + 7, c7 as i8);
      t4 += 4;
    }
    let mut t2 = steps4;
    let nPairs2 = nPairs / 2 * 2;
    while t2 < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t2 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t2 + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let c0 = accA.lane(0) + accA.lane(1);
      let c1 = accA.lane(2) + accA.lane(3);
      let c2 = accB.lane(0) + accB.lane(1);
      let c3 = accB.lane(2) + accB.lane(3);
      out.storeI8(oRow + t2 * 2, c0 as i8);
      out.storeI8(oRow + t2 * 2 + 1, c1 as i8);
      out.storeI8(oRow + t2 * 2 + 2, c2 as i8);
      out.storeI8(oRow + t2 * 2 + 3, c3 as i8);
      t2 += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let c0 = accV.lane(0) + accV.lane(1);
      let c1 = accV.lane(2) + accV.lane(3);
      out.storeI8(oRow + tp * 2, c0 as i8);
      out.storeI8(oRow + tp * 2 + 1, c1 as i8);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(p * k + nPairs * 2);
        p += 1;
      }
      out.storeI8(oRow + nPairs * 2, acc as i8);
    }
    i += 1;
  }
}

fn gemmI8PackFullQ4(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let steps = nPairs / 8 * 8;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecI8(b, k, n, k, pw, quadsAll, nPairs, groups);
  let bytesA = m * k;
  let padCells = bytesA + 16;
  let padA: Array[byte] = Array.new(padCells, 0byte);
  let mut apw: Slice[byte] = padA[0..padCells];
  let mut cb = 0;
  while cb + 16 <= bytesA {
    apw.storeI8x16Unchecked(cb, a.loadI8x16Unchecked(cb));
    cb += 16;
  }
  while cb < bytesA {
    apw.storeU8Unchecked(cb, a.loadU8Unchecked(cb));
    cb += 1;
  }
  let chunks = quadsAll / 4;
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    while t < steps {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut accE = I32x4.splat(0);
      let mut accF = I32x4.splat(0);
      let mut accG = I32x4.splat(0);
      let mut accH = I32x4.splat(0);
      let mut c = 0;
      while c < chunks {
        let a16 = apw.loadI8x16Unchecked(aRow + c * 16).bits().asI8x16();
        let d0 = a16.shuffle(a16, 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        let d1 = a16.shuffle(a16, 8, 9, 10, 11, 12, 13, 14, 15, 8, 9, 10, 11, 12, 13, 14, 15).bits().asI16x8();
        let d2 = a16.shuffle(a16, 16, 17, 18, 19, 20, 21, 22, 23, 16, 17, 18, 19, 20, 21, 22, 23).bits().asI16x8();
        let d3 = a16.shuffle(a16, 24, 25, 26, 27, 28, 29, 30, 31, 24, 25, 26, 27, 28, 29, 30, 31).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked((t * quadsAll + c * 4) * 16));
        accB = accB + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 1) * quadsAll + c * 4) * 16));
        accC = accC + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 2) * quadsAll + c * 4) * 16));
        accD = accD + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 3) * quadsAll + c * 4) * 16));
        accE = accE + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 4) * quadsAll + c * 4) * 16));
        accF = accF + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 5) * quadsAll + c * 4) * 16));
        accG = accG + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 6) * quadsAll + c * 4) * 16));
        accH = accH + I32x4.dotI16x8S(d0, pw.loadI16x8Unchecked(((t + 7) * quadsAll + c * 4) * 16));
        accA = accA + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked((t * quadsAll + c * 4 + 1) * 16));
        accB = accB + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 1) * quadsAll + c * 4 + 1) * 16));
        accC = accC + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 2) * quadsAll + c * 4 + 1) * 16));
        accD = accD + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 3) * quadsAll + c * 4 + 1) * 16));
        accE = accE + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 4) * quadsAll + c * 4 + 1) * 16));
        accF = accF + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 5) * quadsAll + c * 4 + 1) * 16));
        accG = accG + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 6) * quadsAll + c * 4 + 1) * 16));
        accH = accH + I32x4.dotI16x8S(d1, pw.loadI16x8Unchecked(((t + 7) * quadsAll + c * 4 + 1) * 16));
        accA = accA + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked((t * quadsAll + c * 4 + 2) * 16));
        accB = accB + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 1) * quadsAll + c * 4 + 2) * 16));
        accC = accC + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 2) * quadsAll + c * 4 + 2) * 16));
        accD = accD + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 3) * quadsAll + c * 4 + 2) * 16));
        accE = accE + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 4) * quadsAll + c * 4 + 2) * 16));
        accF = accF + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 5) * quadsAll + c * 4 + 2) * 16));
        accG = accG + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 6) * quadsAll + c * 4 + 2) * 16));
        accH = accH + I32x4.dotI16x8S(d2, pw.loadI16x8Unchecked(((t + 7) * quadsAll + c * 4 + 2) * 16));
        accA = accA + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked((t * quadsAll + c * 4 + 3) * 16));
        accB = accB + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 1) * quadsAll + c * 4 + 3) * 16));
        accC = accC + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 2) * quadsAll + c * 4 + 3) * 16));
        accD = accD + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 3) * quadsAll + c * 4 + 3) * 16));
        accE = accE + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 4) * quadsAll + c * 4 + 3) * 16));
        accF = accF + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 5) * quadsAll + c * 4 + 3) * 16));
        accG = accG + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 6) * quadsAll + c * 4 + 3) * 16));
        accH = accH + I32x4.dotI16x8S(d3, pw.loadI16x8Unchecked(((t + 7) * quadsAll + c * 4 + 3) * 16));
        c += 1;
      }
      let c0 = accA.lane(0) + accA.lane(1);
      let c1 = accA.lane(2) + accA.lane(3);
      let c2 = accB.lane(0) + accB.lane(1);
      let c3 = accB.lane(2) + accB.lane(3);
      let c4 = accC.lane(0) + accC.lane(1);
      let c5 = accC.lane(2) + accC.lane(3);
      let c6 = accD.lane(0) + accD.lane(1);
      let c7 = accD.lane(2) + accD.lane(3);
      let c8 = accE.lane(0) + accE.lane(1);
      let c9 = accE.lane(2) + accE.lane(3);
      let c10 = accF.lane(0) + accF.lane(1);
      let c11 = accF.lane(2) + accF.lane(3);
      let c12 = accG.lane(0) + accG.lane(1);
      let c13 = accG.lane(2) + accG.lane(3);
      let c14 = accH.lane(0) + accH.lane(1);
      let c15 = accH.lane(2) + accH.lane(3);
      out.storeI8(oRow + t * 2, c0 as i8);
      out.storeI8(oRow + t * 2 + 1, c1 as i8);
      out.storeI8(oRow + t * 2 + 2, c2 as i8);
      out.storeI8(oRow + t * 2 + 3, c3 as i8);
      out.storeI8(oRow + t * 2 + 4, c4 as i8);
      out.storeI8(oRow + t * 2 + 5, c5 as i8);
      out.storeI8(oRow + t * 2 + 6, c6 as i8);
      out.storeI8(oRow + t * 2 + 7, c7 as i8);
      out.storeI8(oRow + t * 2 + 8, c8 as i8);
      out.storeI8(oRow + t * 2 + 9, c9 as i8);
      out.storeI8(oRow + t * 2 + 10, c10 as i8);
      out.storeI8(oRow + t * 2 + 11, c11 as i8);
      out.storeI8(oRow + t * 2 + 12, c12 as i8);
      out.storeI8(oRow + t * 2 + 13, c13 as i8);
      out.storeI8(oRow + t * 2 + 14, c14 as i8);
      out.storeI8(oRow + t * 2 + 15, c15 as i8);
      t += 8;
    }
    let mut t4 = steps;
    let steps4 = nPairs / 4 * 4;
    while t4 < steps4 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t4 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 3) * quadsAll + q) * 16));
        q += 1;
      }
      let c0 = accA.lane(0) + accA.lane(1);
      let c1 = accA.lane(2) + accA.lane(3);
      let c2 = accB.lane(0) + accB.lane(1);
      let c3 = accB.lane(2) + accB.lane(3);
      let c4 = accC.lane(0) + accC.lane(1);
      let c5 = accC.lane(2) + accC.lane(3);
      let c6 = accD.lane(0) + accD.lane(1);
      let c7 = accD.lane(2) + accD.lane(3);
      out.storeI8(oRow + t4 * 2, c0 as i8);
      out.storeI8(oRow + t4 * 2 + 1, c1 as i8);
      out.storeI8(oRow + t4 * 2 + 2, c2 as i8);
      out.storeI8(oRow + t4 * 2 + 3, c3 as i8);
      out.storeI8(oRow + t4 * 2 + 4, c4 as i8);
      out.storeI8(oRow + t4 * 2 + 5, c5 as i8);
      out.storeI8(oRow + t4 * 2 + 6, c6 as i8);
      out.storeI8(oRow + t4 * 2 + 7, c7 as i8);
      t4 += 4;
    }
    let mut t2 = steps4;
    let nPairs2 = nPairs / 2 * 2;
    while t2 < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t2 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t2 + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let c0 = accA.lane(0) + accA.lane(1);
      let c1 = accA.lane(2) + accA.lane(3);
      let c2 = accB.lane(0) + accB.lane(1);
      let c3 = accB.lane(2) + accB.lane(3);
      out.storeI8(oRow + t2 * 2, c0 as i8);
      out.storeI8(oRow + t2 * 2 + 1, c1 as i8);
      out.storeI8(oRow + t2 * 2 + 2, c2 as i8);
      out.storeI8(oRow + t2 * 2 + 3, c3 as i8);
      t2 += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = apw.load8x8SUnchecked(aRow + q * 4);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let c0 = accV.lane(0) + accV.lane(1);
      let c1 = accV.lane(2) + accV.lane(3);
      out.storeI8(oRow + tp * 2, c0 as i8);
      out.storeI8(oRow + tp * 2 + 1, c1 as i8);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(p * k + nPairs * 2);
        p += 1;
      }
      out.storeI8(oRow + nPairs * 2, acc as i8);
    }
    i += 1;
  }
}
import "kernels/smallint";

// The generic-width integer walk (the library's own SmallInt generics):
// one pack builder and two dot shapes instantiated for i8 and i16 — the
// widths differ only in the byte scaling the trait members carry. The
// pack record layout and the dot lane consumption are the shipped walk's
// own, so the integers stay the scalar wrapping chain exactly.
fn packVecG[T: smallint.SmallInt](b: Slice[byte], k: i32, n: i32, ldb: i32, mut pw: Slice[byte], quadsAll: i32, nPairs: i32, groups: i32) -> unit {
  let wB = T.BYTES;
  let mut q = 0;
  while q < quadsAll {
    let rowB = q * 4 * ldb;
    let mut g = 0;
    while g < groups {
      let jBase = g * 8;
      let w0 = T.loadWide(b, (rowB + jBase) * wB).bits().asI8x16();
      let w1 = T.loadWide(b, ((q * 4 + 1) * ldb + jBase) * wB).bits().asI8x16();
      let w2 = T.loadWide(b, ((q * 4 + 2) * ldb + jBase) * wB).bits().asI8x16();
      let w3 = T.loadWide(b, ((q * 4 + 3) * ldb + jBase) * wB).bits().asI8x16();
      let h0 = w0.shuffle(w1, 0, 1, 16, 17, 0, 0, 0, 0, 2, 3, 18, 19, 0, 0, 0, 0);
      let h0b = w2.shuffle(w3, 0, 1, 16, 17, 0, 0, 0, 0, 2, 3, 18, 19, 0, 0, 0, 0);
      let r0 = h0.shuffle(h0b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      let h1 = w0.shuffle(w1, 4, 5, 20, 21, 0, 0, 0, 0, 6, 7, 22, 23, 0, 0, 0, 0);
      let h1b = w2.shuffle(w3, 4, 5, 20, 21, 0, 0, 0, 0, 6, 7, 22, 23, 0, 0, 0, 0);
      let r1 = h1.shuffle(h1b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      let h2 = w0.shuffle(w1, 8, 9, 24, 25, 0, 0, 0, 0, 10, 11, 26, 27, 0, 0, 0, 0);
      let h2b = w2.shuffle(w3, 8, 9, 24, 25, 0, 0, 0, 0, 10, 11, 26, 27, 0, 0, 0, 0);
      let r2 = h2.shuffle(h2b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      let h3 = w0.shuffle(w1, 12, 13, 28, 29, 0, 0, 0, 0, 14, 15, 30, 31, 0, 0, 0, 0);
      let h3b = w2.shuffle(w3, 12, 13, 28, 29, 0, 0, 0, 0, 14, 15, 30, 31, 0, 0, 0, 0);
      let r3 = h3.shuffle(h3b, 0, 1, 2, 3, 16, 17, 18, 19, 8, 9, 10, 11, 24, 25, 26, 27);
      pw.storeI8x16Unchecked((g * 4 * quadsAll + q) * 16, r0);
      pw.storeI8x16Unchecked(((g * 4 + 1) * quadsAll + q) * 16, r1);
      pw.storeI8x16Unchecked(((g * 4 + 2) * quadsAll + q) * 16, r2);
      pw.storeI8x16Unchecked(((g * 4 + 3) * quadsAll + q) * 16, r3);
      g += 1;
    }
    q += 1;
  }
  let mut p = 0;
  while p < (quadsAll * 4) {
    let qq = p >> 2;
    let lane = (p & 3) << 1;
    let rowBase = p * ldb;
    let mut t = groups * 4;
    while t < nPairs {
      let base = (t * quadsAll + qq) * 16;
      pw.storeI16(base + lane, T.loadSmall(b, rowBase + t * 2) as i16);
      pw.storeI16(base + lane + 8, T.loadSmall(b, rowBase + t * 2 + 1) as i16);
      t += 1;
    }
    p += 1;
  }
}

fn gemmPackFull4G[T: smallint.SmallInt](mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let wB = T.BYTES;
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let steps = nPairs / 4 * 4;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecG[T](b, k, n, k, pw, quadsAll, nPairs, groups);
  let bytesA = m * k * wB;
  let padCells = bytesA + 16;
  let padA: Array[byte] = Array.new(padCells, 0byte);
  let mut apw: Slice[byte] = padA[0..padCells];
  let mut cb = 0;
  while cb + 16 <= bytesA {
    apw.storeI8x16Unchecked(cb, a.loadI8x16Unchecked(cb));
    cb += 16;
  }
  while cb < bytesA {
    apw.storeU8Unchecked(cb, a.loadU8Unchecked(cb));
    cb += 1;
  }
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let oRow = i * n;
    let mut t = 0;
    while t < steps {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = T.loadWide(apw, (aRow + q * 4) * wB);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 3) * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accA.lane(0) + accA.lane(1);
      let mut c1 = accA.lane(2) + accA.lane(3);
      let mut c2 = accB.lane(0) + accB.lane(1);
      let mut c3 = accB.lane(2) + accB.lane(3);
      let mut c4 = accC.lane(0) + accC.lane(1);
      let mut c5 = accC.lane(2) + accC.lane(3);
      let mut c6 = accD.lane(0) + accD.lane(1);
      let mut c7 = accD.lane(2) + accD.lane(3);
      let mut p = kDot;
      while p < k {
        let av = T.loadSmall(apw, aRow + p);
        c0 = c0 + av * T.loadSmall(b, p * k + t * 2);
        c1 = c1 + av * T.loadSmall(b, p * k + t * 2 + 1);
        c2 = c2 + av * T.loadSmall(b, p * k + t * 2 + 2);
        c3 = c3 + av * T.loadSmall(b, p * k + t * 2 + 3);
        c4 = c4 + av * T.loadSmall(b, p * k + t * 2 + 4);
        c5 = c5 + av * T.loadSmall(b, p * k + t * 2 + 5);
        c6 = c6 + av * T.loadSmall(b, p * k + t * 2 + 6);
        c7 = c7 + av * T.loadSmall(b, p * k + t * 2 + 7);
        p += 1;
      }
      T.storeSmall(out, oRow + t * 2, c0);
      T.storeSmall(out, oRow + t * 2 + 1, c1);
      T.storeSmall(out, oRow + t * 2 + 2, c2);
      T.storeSmall(out, oRow + t * 2 + 3, c3);
      T.storeSmall(out, oRow + t * 2 + 4, c4);
      T.storeSmall(out, oRow + t * 2 + 5, c5);
      T.storeSmall(out, oRow + t * 2 + 6, c6);
      T.storeSmall(out, oRow + t * 2 + 7, c7);
      t += 4;
    }
    let mut t2 = steps;
    let nPairs2 = nPairs / 2 * 2;
    while t2 < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = T.loadWide(apw, (aRow + q * 4) * wB);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t2 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t2 + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accA.lane(0) + accA.lane(1);
      let mut c1 = accA.lane(2) + accA.lane(3);
      let mut c2 = accB.lane(0) + accB.lane(1);
      let mut c3 = accB.lane(2) + accB.lane(3);
      let mut p = kDot;
      while p < k {
        let av = T.loadSmall(apw, aRow + p);
        c0 = c0 + av * T.loadSmall(b, p * k + t2 * 2);
        c1 = c1 + av * T.loadSmall(b, p * k + t2 * 2 + 1);
        c2 = c2 + av * T.loadSmall(b, p * k + t2 * 2 + 2);
        c3 = c3 + av * T.loadSmall(b, p * k + t2 * 2 + 3);
        p += 1;
      }
      T.storeSmall(out, oRow + t2 * 2, c0);
      T.storeSmall(out, oRow + t2 * 2 + 1, c1);
      T.storeSmall(out, oRow + t2 * 2 + 2, c2);
      T.storeSmall(out, oRow + t2 * 2 + 3, c3);
      t2 += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let a8 = T.loadWide(apw, (aRow + q * 4) * wB);
        let aDup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7).bits().asI16x8();
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accV.lane(0) + accV.lane(1);
      let mut c1 = accV.lane(2) + accV.lane(3);
      let mut p = kDot;
      while p < k {
        let av = T.loadSmall(apw, aRow + p);
        c0 = c0 + av * T.loadSmall(b, p * k + tp * 2);
        c1 = c1 + av * T.loadSmall(b, p * k + tp * 2 + 1);
        p += 1;
      }
      T.storeSmall(out, oRow + tp * 2, c0);
      T.storeSmall(out, oRow + tp * 2 + 1, c1);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + T.loadSmall(a, aRow + p) * T.loadSmall(b, p * k + nPairs * 2);
        p += 1;
      }
      T.storeSmall(out, oRow + nPairs * 2, acc);
    }
    i += 1;
  }
}

// gemmI8PackFullD8: the pad stores each quad's cells already duplicated
// (the pad-build does the byte shuffle once per quad), so the hot loop
// is one pad load and eight dots per k quad — no shuffle at all.
fn gemmI8PackFullD8(mut out: Slice[byte], a: Slice[byte], b: Slice[byte], m: i32, n: i32, k: i32) -> unit {
  let kVec = k / 4 * 4;
  let quadsAll = kVec / 4;
  let kDot = quadsAll * 4;
  let nPairs = n / 2;
  let steps = nPairs / 8 * 8;
  let groups = n / 8;
  let packCells = nPairs * quadsAll * 16;
  let pack: Array[byte] = Array.new(packCells, 0byte);
  let pw: Slice[byte] = pack[0..packCells];
  packVecI8(b, k, n, k, pw, quadsAll, nPairs, groups);
  let padCells = m * quadsAll * 16;
  let padA: Array[byte] = Array.new(padCells, 0byte);
  let mut apw: Slice[byte] = padA[0..padCells];
  // the duplicated-quads pad: rows 0..m-2 ride the wide load (the last
  // quad's eight bytes reach into the next row, the duplicate never
  // selects them); the last row's held-back-last-quad rides the scalar
  // four-cell spelling so no load leaves the buffer.
  let mut i = 0;
  while i < m {
    let aRow = i * k;
    let padRow = i * quadsAll * 16;
    let lastRow = i == m - 1;
    let fullQuads = if lastRow { quadsAll - 1 } else { quadsAll };
    let mut q = 0;
    while q < fullQuads {
      let a8 = a.load8x8SUnchecked(aRow + q * 4);
      let dup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7);
      apw.storeI8x16Unchecked(padRow + q * 16, dup);
      q += 1;
    }
    if lastRow && quadsAll > 0 {
      let q = quadsAll - 1;
      let c0 = a.loadI8(aRow + q * 4) as i16 as i32;
      let c1 = a.loadI8(aRow + q * 4 + 1) as i16 as i32;
      let c2 = a.loadI8(aRow + q * 4 + 2) as i16 as i32;
      let c3 = a.loadI8(aRow + q * 4 + 3) as i16 as i32;
      let z = I16x8.splat(0);
      let a8 = z.withLane(0, c0).withLane(1, c1).withLane(2, c2).withLane(3, c3);
      let dup = a8.bits().asI8x16().shuffle(a8.bits().asI8x16(), 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7);
      apw.storeI8x16Unchecked(padRow + q * 16, dup);
    }
    i += 1;
  }
  let mut ir = 0;
  while ir < m {
    let aRow = ir * k;
    let padRow = ir * quadsAll * 16;
    let oRow = ir * n;
    let mut t = 0;
    while t < steps {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut accE = I32x4.splat(0);
      let mut accF = I32x4.splat(0);
      let mut accG = I32x4.splat(0);
      let mut accH = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let aDup = apw.loadI16x8Unchecked(padRow + q * 16);
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 3) * quadsAll + q) * 16));
        accE = accE + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 4) * quadsAll + q) * 16));
        accF = accF + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 5) * quadsAll + q) * 16));
        accG = accG + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 6) * quadsAll + q) * 16));
        accH = accH + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t + 7) * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accA.lane(0) + accA.lane(1);
      let mut c1 = accA.lane(2) + accA.lane(3);
      let mut c2 = accB.lane(0) + accB.lane(1);
      let mut c3 = accB.lane(2) + accB.lane(3);
      let mut c4 = accC.lane(0) + accC.lane(1);
      let mut c5 = accC.lane(2) + accC.lane(3);
      let mut c6 = accD.lane(0) + accD.lane(1);
      let mut c7 = accD.lane(2) + accD.lane(3);
      let mut c8 = accE.lane(0) + accE.lane(1);
      let mut c9 = accE.lane(2) + accE.lane(3);
      let mut c10 = accF.lane(0) + accF.lane(1);
      let mut c11 = accF.lane(2) + accF.lane(3);
      let mut c12 = accG.lane(0) + accG.lane(1);
      let mut c13 = accG.lane(2) + accG.lane(3);
      let mut c14 = accH.lane(0) + accH.lane(1);
      let mut c15 = accH.lane(2) + accH.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        c0 = c0 + av * b.loadI8(p * k + t * 2);
        c1 = c1 + av * b.loadI8(p * k + t * 2 + 1);
        c2 = c2 + av * b.loadI8(p * k + t * 2 + 2);
        c3 = c3 + av * b.loadI8(p * k + t * 2 + 3);
        c4 = c4 + av * b.loadI8(p * k + t * 2 + 4);
        c5 = c5 + av * b.loadI8(p * k + t * 2 + 5);
        c6 = c6 + av * b.loadI8(p * k + t * 2 + 6);
        c7 = c7 + av * b.loadI8(p * k + t * 2 + 7);
        c8 = c8 + av * b.loadI8(p * k + t * 2 + 8);
        c9 = c9 + av * b.loadI8(p * k + t * 2 + 9);
        c10 = c10 + av * b.loadI8(p * k + t * 2 + 10);
        c11 = c11 + av * b.loadI8(p * k + t * 2 + 11);
        c12 = c12 + av * b.loadI8(p * k + t * 2 + 12);
        c13 = c13 + av * b.loadI8(p * k + t * 2 + 13);
        c14 = c14 + av * b.loadI8(p * k + t * 2 + 14);
        c15 = c15 + av * b.loadI8(p * k + t * 2 + 15);
        p += 1;
      }
      out.storeI8(oRow + t * 2, c0 as i8);
      out.storeI8(oRow + t * 2 + 1, c1 as i8);
      out.storeI8(oRow + t * 2 + 2, c2 as i8);
      out.storeI8(oRow + t * 2 + 3, c3 as i8);
      out.storeI8(oRow + t * 2 + 4, c4 as i8);
      out.storeI8(oRow + t * 2 + 5, c5 as i8);
      out.storeI8(oRow + t * 2 + 6, c6 as i8);
      out.storeI8(oRow + t * 2 + 7, c7 as i8);
      out.storeI8(oRow + t * 2 + 8, c8 as i8);
      out.storeI8(oRow + t * 2 + 9, c9 as i8);
      out.storeI8(oRow + t * 2 + 10, c10 as i8);
      out.storeI8(oRow + t * 2 + 11, c11 as i8);
      out.storeI8(oRow + t * 2 + 12, c12 as i8);
      out.storeI8(oRow + t * 2 + 13, c13 as i8);
      out.storeI8(oRow + t * 2 + 14, c14 as i8);
      out.storeI8(oRow + t * 2 + 15, c15 as i8);
      t += 8;
    }
    let mut t4 = steps;
    let steps4 = nPairs / 4 * 4;
    while t4 < steps4 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut accC = I32x4.splat(0);
      let mut accD = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let aDup = apw.loadI16x8Unchecked(padRow + q * 16);
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t4 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 1) * quadsAll + q) * 16));
        accC = accC + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 2) * quadsAll + q) * 16));
        accD = accD + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t4 + 3) * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accA.lane(0) + accA.lane(1);
      let mut c1 = accA.lane(2) + accA.lane(3);
      let mut c2 = accB.lane(0) + accB.lane(1);
      let mut c3 = accB.lane(2) + accB.lane(3);
      let mut c4 = accC.lane(0) + accC.lane(1);
      let mut c5 = accC.lane(2) + accC.lane(3);
      let mut c6 = accD.lane(0) + accD.lane(1);
      let mut c7 = accD.lane(2) + accD.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        c0 = c0 + av * b.loadI8(p * k + t4 * 2);
        c1 = c1 + av * b.loadI8(p * k + t4 * 2 + 1);
        c2 = c2 + av * b.loadI8(p * k + t4 * 2 + 2);
        c3 = c3 + av * b.loadI8(p * k + t4 * 2 + 3);
        c4 = c4 + av * b.loadI8(p * k + t4 * 2 + 4);
        c5 = c5 + av * b.loadI8(p * k + t4 * 2 + 5);
        c6 = c6 + av * b.loadI8(p * k + t4 * 2 + 6);
        c7 = c7 + av * b.loadI8(p * k + t4 * 2 + 7);
        p += 1;
      }
      out.storeI8(oRow + t4 * 2, c0 as i8);
      out.storeI8(oRow + t4 * 2 + 1, c1 as i8);
      out.storeI8(oRow + t4 * 2 + 2, c2 as i8);
      out.storeI8(oRow + t4 * 2 + 3, c3 as i8);
      out.storeI8(oRow + t4 * 2 + 4, c4 as i8);
      out.storeI8(oRow + t4 * 2 + 5, c5 as i8);
      out.storeI8(oRow + t4 * 2 + 6, c6 as i8);
      out.storeI8(oRow + t4 * 2 + 7, c7 as i8);
      t4 += 4;
    }
    let mut t2 = steps4;
    let nPairs2 = nPairs / 2 * 2;
    while t2 < nPairs2 {
      let mut accA = I32x4.splat(0);
      let mut accB = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let aDup = apw.loadI16x8Unchecked(padRow + q * 16);
        accA = accA + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((t2 * quadsAll + q) * 16));
        accB = accB + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked(((t2 + 1) * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accA.lane(0) + accA.lane(1);
      let mut c1 = accA.lane(2) + accA.lane(3);
      let mut c2 = accB.lane(0) + accB.lane(1);
      let mut c3 = accB.lane(2) + accB.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        c0 = c0 + av * b.loadI8(p * k + t2 * 2);
        c1 = c1 + av * b.loadI8(p * k + t2 * 2 + 1);
        c2 = c2 + av * b.loadI8(p * k + t2 * 2 + 2);
        c3 = c3 + av * b.loadI8(p * k + t2 * 2 + 3);
        p += 1;
      }
      out.storeI8(oRow + t2 * 2, c0 as i8);
      out.storeI8(oRow + t2 * 2 + 1, c1 as i8);
      out.storeI8(oRow + t2 * 2 + 2, c2 as i8);
      out.storeI8(oRow + t2 * 2 + 3, c3 as i8);
      t2 += 2;
    }
    if nPairs2 < nPairs {
      let tp = nPairs2;
      let mut accV = I32x4.splat(0);
      let mut q = 0;
      while q < quadsAll {
        let aDup = apw.loadI16x8Unchecked(padRow + q * 16);
        accV = accV + I32x4.dotI16x8S(aDup, pw.loadI16x8Unchecked((tp * quadsAll + q) * 16));
        q += 1;
      }
      let mut c0 = accV.lane(0) + accV.lane(1);
      let mut c1 = accV.lane(2) + accV.lane(3);
      let mut p = kDot;
      while p < k {
        let av = a.loadI8(aRow + p);
        c0 = c0 + av * b.loadI8(p * k + tp * 2);
        c1 = c1 + av * b.loadI8(p * k + tp * 2 + 1);
        p += 1;
      }
      out.storeI8(oRow + tp * 2, c0 as i8);
      out.storeI8(oRow + tp * 2 + 1, c1 as i8);
    }
    if nPairs * 2 < n {
      let mut acc = 0;
      let mut p = 0;
      while p < k {
        acc = acc + a.loadI8(aRow + p) * b.loadI8(p * k + nPairs * 2);
        p += 1;
      }
      out.storeI8(oRow + nPairs * 2, acc as i8);
    }
    ir += 1;
  }
}
`;

// ---------------------------------------------------------------- shapes --

const F16_INIT = [
  `let m = ${M};`,
  `let k = ${K};`,
  `let n = ${N};`,
  "let aH: Array[f16] = Array.new(m * k, f16.fromF32(1.25));",
  "let bH: Array[f16] = Array.new(k * n, f16.fromF32(0.5));",
  "let mut z: Array[f16] = Array.new(m * n, f16.fromF32(0.0));",
  "let aw = aH[0..m * k];",
  "let bw = bH[0..k * n];",
  "let mut zw = z[0..m * n];",
];

const F16_SUM = [
  "let mut ci = 0;",
  "while ci < m * n {",
  "  ck = ck + (zw[ci].toBits() as i64);",
  "  ci += 1;",
  "}",
];

const I8_INIT = [
  `let m = ${M};`,
  `let k = ${K};`,
  `let n = ${N};`,
  "let aH: Array[byte] = Array.new(m * k, 1byte);",
  "let bH: Array[byte] = Array.new(k * n, 1byte);",
  "let mut z: Array[byte] = Array.new(m * n, 0byte);",
  "let aw = aH[0..m * k];",
  "let bw = bH[0..k * n];",
  "let mut zw = z[0..m * n];",
];

const I8_SUM = [
  "let mut ci = 0;",
  "while ci < m * n {",
  "  ck = ck + (zw[ci] as i64);",
  "  ci += 1;",
  "}",
];

const I16_INIT = [
  `let m = ${M};`,
  `let k = ${K};`,
  `let n = ${N};`,
  "let mut aH: Array[byte] = Array.new(m * k * 2, 0byte);",
  "let mut bH: Array[byte] = Array.new(k * n * 2, 0byte);",
  "let mut ei = 0;",
  "while ei < m * k {",
  "  aH.storeI16(ei * 2, 3 as i16);",
  "  ei += 1;",
  "}",
  "ei = 0;",
  "while ei < k * n {",
  "  bH.storeI16(ei * 2, 5 as i16);",
  "  ei += 1;",
  "}",
  "let mut z: Array[byte] = Array.new(m * n * 2, 0byte);",
  "let aw = aH[0..m * k * 2];",
  "let bw = bH[0..k * n * 2];",
  "let mut zw = z[0..m * n * 2];",
];

const I16_SUM = [
  "let mut ci = 0;",
  "while ci < m * n * 2 {",
  "  ck = ck + (zw[ci] as i64);",
  "  ci += 1;",
  "}",
];

const F32_INIT = [
  `let m = ${M};`,
  `let k = ${K};`,
  `let n = ${N};`,
  "let a32: Array[f32] = Array.new(m * k, 1.25);",
  "let b32: Array[f32] = Array.new(k * n, 0.5);",
  "let mut z32: Array[f32] = Array.new(m * n, 0.0);",
];

const F32_SUM = [
  "let mut ci = 0;",
  "while ci < m * n {",
  "  ck = ck + (z32[ci].toBits() as i64);",
  "  ci += 1;",
  "}",
];

// ---------------------------------------------------------------- pieces --

/** One shape's arm map: arm name -> { imports, helper, pass, }. */
function shapeArms(name) {
  if (name === "f16") {
    return {
      seat: {
        imports: ['import "kernels/mixed";'],
        pass: ["mixed.gemmF16Into(zw, aw, bw, m, n, k, k, n, n, 0, 0);"],
      },
      bcast: {
        imports: [],
        helper: FLOAT_HELPERS,
        pass: ["gemmF16Bcast(zw, aw, bw, m, n, k);"],
      },
      bcastJ2: {
        imports: [],
        helper: FLOAT_HELPERS,
        pass: ["gemmF16BcastJ2(zw, aw, bw, m, n, k);"],
      },
      bcastK2: {
        imports: [],
        helper: FLOAT_HELPERS,
        pass: ["gemmF16BcastK2(zw, aw, bw, m, n, k);"],
      },
      init: F16_INIT,
      sum: F16_SUM,
      censusCk: "84934656",
    };
  }
  if (name === "i8") {
    return {
      seat: {
        imports: ['import "kernels/mixed";'],
        pass: ["mixed.gemmI8Into(zw, aw, bw, m, n, k, k, n, n, 0, 0);"],
      },
      ipack: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8Pack(zw, aw, bw, m, n, k);"],
      },
      ipackFull: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8PackFull(zw, aw, bw, m, n, k);"],
      },
      ipackFull4: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8PackFull4(zw, aw, bw, m, n, k);"],
      },
      ipackFull8: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8PackFull8(zw, aw, bw, m, n, k);"],
      },
      ipackG4: {
        imports: ['import "kernels/smallint";'],
        helper: INT_HELPERS,
        pass: ["gemmPackFull4G[i8](zw, aw, bw, m, n, k);"],
      },
      ipackFullQ4: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8PackFullQ4(zw, aw, bw, m, n, k);"],
      },
      ipackFullD8: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8PackFullD8(zw, aw, bw, m, n, k);"],
      },
      init: I8_INIT,
      sum: I8_SUM,
      censusCk: "262144",
    };
  }
  if (name === "f16mul") {
    // The multiply-and-store probe: the broadcast scratch is decoded
    // ONCE in the init, the timed pass rides the J2 multiply from that
    // scratch, and the checksum is the census row's own (the multiply
    // overwrites z identically every pass).
    return {
      mulFromB: {
        imports: [],
        helper: FLOAT_HELPERS,
        pass: ["gemmF16MulFrom(zw, abw2, bw2, m, n, k);"],
      },
      init: [
        ...F16_INIT,
        "let region2: Array[f32] = Array.new(m * k * 4 + k * n, 0.0);",
        "let w2: Slice[f32] = region2[0..m * k * 4 + k * n];",
        "let mut abw2: Slice[f32] = w2[0..m * k * 4];",
        "let mut bw2: Slice[f32] = w2[m * k * 4..m * k * 4 + k * n];",
        "decodeBcastF16(aw, bw, m, k, n, abw2, bw2);",
      ],
      sum: F16_SUM,
      censusCk: "84934656",
    };
  }
  if (name === "f16dec") {
    // The decode probe: the timed pass is the broadcast decode itself;
    // the checksum rides the scratch bits (the shape's own group).
    return {
      decOnly: {
        imports: [],
        helper: FLOAT_HELPERS,
        pass: ["decodeBcastF16(aw, bw, m, k, n, abw2, bw2);"],
      },
      init: [
        ...F16_INIT,
        "let region2: Array[f32] = Array.new(m * k * 4 + k * n, 0.0);",
        "let w2: Slice[f32] = region2[0..m * k * 4 + k * n];",
        "let mut abw2: Slice[f32] = w2[0..m * k * 4];",
        "let mut bw2: Slice[f32] = w2[m * k * 4..m * k * 4 + k * n];",
      ],
      sum: [
        "let mut ci2 = 0;",
        "while ci2 < m * k * 4 + k * n {",
        "  ck = ck + (w2[ci2].toBits() as i64);",
        "  ci2 += 1;",
        "}",
      ],
      censusCk: null,
    };
  }
  if (name === "i8mul") {
    // The dots-and-stores probe: the pack and the padded A copy are
    // built once in the init, the timed pass rides the Full4 multiply,
    // the checksum is the census row's own.
    return {
      mulFromI: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["gemmI8MulFull4From(zw, apw2, bw, pw2, m, n, k);"],
      },
      init: [
        ...I8_INIT,
        "let kVec2 = k / 4 * 4;",
        "let quadsAll2 = kVec2 / 4;",
        "let nPairs2 = n / 2;",
        "let groups2 = n / 8;",
        "let packCells2 = nPairs2 * quadsAll2 * 16;",
        "let pack2: Array[byte] = Array.new(packCells2, 0byte);",
        "let mut pw2: Slice[byte] = pack2[0..packCells2];",
        "packVecI8(bw, k, n, k, pw2, quadsAll2, nPairs2, groups2);",
        "let bytesA2 = m * k;",
        "let padA2: Array[byte] = Array.new(bytesA2 + 16, 0byte);",
        "let mut apw2: Slice[byte] = padA2[0..bytesA2 + 16];",
        "let mut cb2 = 0;",
        "while cb2 + 16 <= bytesA2 {",
        "  apw2.storeI8x16Unchecked(cb2, aw.loadI8x16Unchecked(cb2));",
        "  cb2 += 16;",
        "}",
        "while cb2 < bytesA2 {",
        "  apw2.storeU8Unchecked(cb2, aw.loadU8Unchecked(cb2));",
        "  cb2 += 1;",
        "}",
      ],
      sum: I8_SUM,
      censusCk: "262144",
    };
  }
  if (name === "i8dec") {
    // The pack probe: the timed pass is the vector pack itself; the
    // checksum rides the pack bytes (the shape's own group).
    return {
      packOnly: {
        imports: [],
        helper: INT_HELPERS,
        pass: ["packVecI8(bw, k, n, k, pw2, quadsAll2, nPairs2, groups2);"],
      },
      init: [
        ...I8_INIT,
        "let kVec2 = k / 4 * 4;",
        "let quadsAll2 = kVec2 / 4;",
        "let nPairs2 = n / 2;",
        "let groups2 = n / 8;",
        "let packCells2 = nPairs2 * quadsAll2 * 16;",
        "let pack2: Array[byte] = Array.new(packCells2, 0byte);",
        "let mut pw2: Slice[byte] = pack2[0..packCells2];",
      ],
      sum: [
        "let mut ci2 = 0;",
        "while ci2 < packCells2 {",
        "  ck = ck + (pw2[ci2] as i64);",
        "  ci2 += 1;",
        "}",
      ],
      censusCk: null,
    };
  }
  if (name === "i16") {
    return {
      seat: {
        imports: ['import "kernels/mixed";'],
        pass: ["mixed.gemmI16Into(zw, aw, bw, m, n, k, k, n, n, 0, 0);"],
      },
      packFull4: {
        imports: ['import "kernels/smallint";'],
        helper: INT_HELPERS,
        pass: ["gemmPackFull4G[i16](zw, aw, bw, m, n, k);"],
      },
      init: I16_INIT,
      sum: I16_SUM,
      censusCk: "798720",
    };
  }
  // f32ref
  return {
    seat: {
      imports: ['import "kernels/gemm";'],
      pass: ["gemm.matmulIntoF32(z32, a32, b32, m, k, n);"],
    },
    init: F32_INIT,
    sum: F32_SUM,
    censusCk: null,
  };
}

// ------------------------------------------------------------- compile --

function compileFor(source, name, opts) {
  const project = compiler.compileProject(source, {
    path: `/numerics/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
    ...(opts !== undefined && Object.keys(opts).length > 0 ? opts : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics
        .map((d) => `${d.code}: ${d.message}`)
        .join("; ")}`,
    );
  }
  return project.result.wasm;
}

// ---------------------------------------------------------------- legs --

async function takeV8(name, armMap, pieces, reps, rounds) {
  const grid = {};
  let group = pieces.censusCk === null ? null : `ck=${pieces.censusCk}`;
  for (const [armName, arm] of Object.entries(armMap)) {
    const source = plainDriverSource({
      imports: arm.imports ?? [],
      helper: arm.helper,
      init: pieces.init,
      passBody: [arm.pass],
      sumLines: pieces.sum,
    }).replace(/\$\{reps\}/g, String(reps));
    const inst = await instantiateArmV8(compileFor(source, `${name}-v8-${armName}`));
    inst.run();
    const line = inst.lastLine();
    if (group !== null && line !== group) {
      throw new Error(`${name}/${armName}: arms disagree — ${line} vs ${group}`);
    }
    if (pieces.censusCk !== null && line !== `ck=${pieces.censusCk}`) {
      throw new Error(`${name}/${armName}: checksum left the census row's own — ${line}`);
    }
    group = line;
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${name}/${armName}: ${live} live objects`);
    grid[armName] = { run: inst.run };
  }
  const names = Object.keys(grid);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundRows = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < rounds && attempts < rounds * 3) {
    attempts += 1;
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) ms[n] = grid[n].run();
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    if (!poisoned) healthy += 1;
    roundRows.push({ round: attempts, cal: Number(cal.ratio.toFixed(3)), poisoned, ms });
  }
  return { group, minMs: mins, rounds: roundRows, healthyRounds: healthy, attempts };
}

async function takeWasmtime(name, armMap, pieces, reps, argv, rounds) {
  const wasm = {};
  let group = pieces.censusCk === null ? null : pieces.censusCk;
  for (const [armName, arm] of Object.entries(armMap)) {
    const source = clockedDriverSource({
      imports: arm.imports ?? [],
      helper: arm.helper,
      init: pieces.init,
      passBody: [arm.pass],
      sumLines: pieces.sum,
    }).replace(/\$\{reps\}/g, String(reps));
    wasm[armName] = compileFor(source, `${name}-wt-${armName}`);
  }
  const mins = Object.fromEntries(Object.keys(wasm).map((n) => [n, Infinity]));
  const roundRows = [];
  for (let round = 1; round <= rounds; round++) {
    const rot = (round - 1) % Object.keys(wasm).length;
    const names = [...Object.keys(wasm).slice(rot), ...Object.keys(wasm).slice(0, rot)];
    const ms = {};
    for (const n of names) {
      const r = runClockedWasmtime(argv, wasm[n], `${name}-${n}-r${round}`);
      if (group !== null && r.ck !== group) {
        throw new Error(`${name}/${n} (wasmtime): arms disagree — ck=${r.ck} vs ${group}`);
      }
      group = r.ck;
      ms[n] = r.ms;
      mins[n] = Math.min(mins[n], r.ms);
    }
    roundRows.push({ round, ms });
  }
  return { group, minMs: mins, rounds: roundRows };
}

// ---------------------------------------------------------------- main --

const loadStart = os.loadavg();
const wasmtimeVersion = SKIP_WASMTIME ? null : detectWasmtime();
const shapes = {};

for (const name of ["f16", "f16mul", "f16dec", "i8", "i8mul", "i8dec", "i16", "f32ref"]) {
  const pieces = shapeArms(name);
  const armMap = Object.fromEntries(
    Object.entries(pieces).filter(([k, v]) => typeof v === "object" && v !== null && v.pass),
  );
  const entry = { reps: REPS_V8 };
  entry.v8 = await takeV8(name, armMap, pieces, entry.reps, ROUNDS);
  if (wasmtimeVersion !== null) {
    entry.wasmtime = {
      ...(await takeWasmtime(name, armMap, pieces, REPS_WASMTIME, ["wasmtime", "run"], WT_ROUNDS)),
      reps: REPS_WASMTIME,
    };
  }
  shapes[name] = entry;
  const fmt = (x) => (typeof x === "number" ? x.toFixed(4) : String(x));
  const v = entry.v8.minMs;
  const vLine = Object.entries(v)
    .map(([k, ms]) => `${k}=${fmt(ms)}`)
    .join(" ");
  console.log(`${name} v8: ${vLine}`);
  if (entry.wasmtime) {
    const wt = entry.wasmtime.minMs;
    const wtLine = Object.entries(wt)
      .map(([k, ms]) => `${k}=${fmt(ms)}`)
      .join(" ");
    console.log(`${name} wasmtime: ${wtLine}`);
  }
}

const stamp = new Date().toISOString().slice(0, 10);
const record = {
  schema: "rho-numerics-ab/1",
  record: "mixedgemm-ladder",
  date: stamp,
  what: "the mixed-precision GEMM's cure ladder — the float broadcast-decode walk (f16 spelled; bf16/f8 inherit the shape) and the integer shuffle-pack + full-quad dot walk (i8 spelled; i16 rides the same masks) against the shipped library calls, the f32 baseline in the same process",
  machine: {
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpu: os.cpus()[0]?.model ?? "unknown",
  },
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  laws: {
    timing:
      "calibrated interleaved min-of-rounds: warm-ups, then healthy rounds with the order rotated per round and one calibration reading per round; a round whose calibration ratio passes the burst bar is named poisoned while its samples still ride the min",
    exactness:
      "every arm prints one checksum line and every arm of a shape must agree byte-identically — and equal the census row's own checksum at this shape — before any timing; live objects read 0 after every V8 run",
  },
  wasmtime: wasmtimeVersion === null ? "absent (the wasmtime leg skipped; the record names it)" : wasmtimeVersion,
  runner:
    "python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 2400 -- node lab/mixedgemm-ladder.mjs",
  shapes,
};

const outIdx = process.argv.indexOf("--out");
const outArg = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;
const destPath = outArg !== undefined ? resolve(outArg) : resolve(RESULTS, `mixedgemm-ladder-${stamp}.json`);
writeFileSync(destPath, `${JSON.stringify(record, null, 1)}\n`);
console.log(`record written to ${destPath}`);
