#!/usr/bin/env node
/**
 * The mixed-precision GEMM's float-row decomposition
 * (lab/results/mixedgemm-decomp-<date>.json).
 *
 * The band's walls block (lab/results/mixedgemm-ab.json) attributes the
 * float rows' 1.50-2.03 fractions to the accumulate-then-store contract:
 * the pinned p-ascending f32 chain (no fma), the kernels/convert lane
 * ladders at every decode and encode, and the narrow stores. The phase
 * probes behind that attribution rode the broadcast layout (decOnly,
 * mulFromB in lab/results/mixedgemm-ladder-2027-01-02.json), so the
 * decode and multiply shares it names are layout-mixed estimates. This
 * probe decomposes the SHIPPED walk's own phases at its own compact
 * layout, per dtype, per engine:
 *
 *   seat        the shipped library call (the anchor, the census checksum)
 *   decCompact  the shipped decode pass verbatim (two decodeRun calls at
 *               the contiguous shape) into pre-built scratch — the
 *               checksum rides the scratch bits
 *   mulCompact  the shipped MAC verbatim (tile + remainders, compact A
 *               splats, strided B quads, the row's lane encode at the
 *               stores) over pre-decoded scratch — the census checksum
 *   allocOnly   the scratch region's Array.new + windows + release, the
 *               decode-once shape's own allocation, one read so the
 *               region stays live
 *   storeOnly   the store walk alone: the exact pre-computed f32 answers
 *               narrowed through the row's lane encode into the stored
 *               output — the census checksum
 *   mulWide     the shipped MAC arithmetic with wide f32 stores — the
 *               narrow-store tax inside the multiply, by difference (the
 *               checksum rides the wide answers' bits)
 *   fusedB      the fusion lever the contract allows: B decoded ON THE
 *               FLY inside the MAC (the decode is exact per cell, the
 *               chain order untouched — the census checksum holds), A
 *               from the compact scratch — the store-then-reload of the
 *               decoded B block traded for a per-panel re-decode
 *   f32ref      the same-shape f32 gemm kernel, the fraction's denominator
 *
 * The sum law: seat ~= allocOnly + decCompact + mulCompact within the
 * take's noise (every component is the shipped walk's own code at this
 * shape; the residual names the wrapper checks and the layout deltas).
 * The fusion verdict reads off fusedB directly: the contract allows the
 * fusion (identical bits), the arithmetic prices it.
 *
 * The laws are the numerics harness's: one timed run = one main() call =
 * the fixed fill + reps passes + one checksum line; arms whose program
 * output is the stored C must agree byte-identically with the census
 * row's own checksum before any timing; live objects 0 after every V8
 * run; calibrated interleaved min-of-rounds with the arms rotated per
 * round; the wasmtime leg rotates clocked spawns.
 *
 * Run, through the memory-bounded runner:
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 2400 -- node lab/mixedgemm-decomp.mjs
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

// ------------------------------------------------------------ the dtypes --

/** Per-dtype pieces: the stored type, the codecs the shipped walk rides,
 * the census checksum the C-output arms must print. The fills are the
 * constant-fill exactness law's own (1.25/0.5 decode exactly; 64 * 0.625
 * = 40 stores exactly), so the checksums equal the census rows'. */
const DTYPES = {
  f16: {
    store: "f16",
    zero: "f16.fromF32(0.0)",
    aFill: "f16.fromF32(1.25)",
    bFill: "f16.fromF32(0.5)",
    decRun: "convert.f16ToF32Into",
    decLanes: "convert.decodeF16Lanes",
    encLanes: "convert.encodeF16Lanes",
    gather:
      "fn gatherQuad(src: Slice[f16], i: i32) -> I32x4 {\n" +
      "  let h = I32x4.splat(src.getUnchecked(i).toBits());\n" +
      "  let h1 = h.withLane(1, src.getUnchecked(i + 1).toBits());\n" +
      "  let h2 = h1.withLane(2, src.getUnchecked(i + 2).toBits());\n" +
      "  return h2.withLane(3, src.getUnchecked(i + 3).toBits());\n" +
      "}",
    decCell: (x) => `${x}.toF32()`,
    encCell: (x) => `f16.fromF32(${x})`,
    storeSet: (x) => `f16.fromBits(${x})`,
    censusCk: "84934656",
    seatCall: "mixed.gemmF16Into",
  },
  bf16: {
    store: "bf16",
    zero: "bf16.fromF32(0.0)",
    aFill: "bf16.fromF32(1.25)",
    bFill: "bf16.fromF32(0.5)",
    decRun: "convert.bf16ToF32Into",
    decLanes: "convert.decodeBf16Lanes",
    encLanes: "convert.encodeBf16Lanes",
    gather:
      "fn gatherQuad(src: Slice[bf16], i: i32) -> I32x4 {\n" +
      "  let h = I32x4.splat(src.getUnchecked(i).toBits());\n" +
      "  let h1 = h.withLane(1, src.getUnchecked(i + 1).toBits());\n" +
      "  let h2 = h1.withLane(2, src.getUnchecked(i + 2).toBits());\n" +
      "  return h2.withLane(3, src.getUnchecked(i + 3).toBits());\n" +
      "}",
    decCell: (x) => `${x}.toF32()`,
    encCell: (x) => `bf16.fromF32(${x})`,
    storeSet: (x) => `bf16.fromBits(${x})`,
    censusCk: "69337088",
    seatCall: "mixed.gemmBf16Into",
  },
  f8e4m3: {
    store: "byte",
    zero: "0byte",
    aFill: "convert.encodeF8e4m3(1.25)",
    bFill: "convert.encodeF8e4m3(0.5)",
    decRun: "convert.f8e4m3ToF32Into",
    decLanes: "convert.decodeF8e4m3Lanes",
    encLanes: "convert.encodeF8e4m3Lanes",
    gather:
      "fn gatherQuad(src: Slice[byte], i: i32) -> I32x4 {\n" +
      "  let p = I32x4.splat(src.loadU8Unchecked(i) as i32);\n" +
      "  let p1 = p.withLane(1, src.loadU8Unchecked(i + 1) as i32);\n" +
      "  let p2 = p1.withLane(2, src.loadU8Unchecked(i + 2) as i32);\n" +
      "  return p2.withLane(3, src.loadU8Unchecked(i + 3) as i32);\n" +
      "}",
    decCell: (x) => `convert.decodeF8e4m3(${x})`,
    encCell: (x) => `convert.encodeF8e4m3(${x})`,
    storeSet: (x) => `${x} as byte`,
    censusCk: "401408",
    seatCall: "mixed.gemmF8e4m3Into",
  },
  f8e5m2: {
    store: "byte",
    zero: "0byte",
    aFill: "convert.encodeF8e5m2(1.25)",
    bFill: "convert.encodeF8e5m2(0.5)",
    decRun: "convert.f8e5m2ToF32Into",
    decLanes: "convert.decodeF8e5m2Lanes",
    encLanes: "convert.encodeF8e5m2Lanes",
    gather:
      "fn gatherQuad(src: Slice[byte], i: i32) -> I32x4 {\n" +
      "  let p = I32x4.splat(src.loadU8Unchecked(i) as i32);\n" +
      "  let p1 = p.withLane(1, src.loadU8Unchecked(i + 1) as i32);\n" +
      "  let p2 = p1.withLane(2, src.loadU8Unchecked(i + 2) as i32);\n" +
      "  return p2.withLane(3, src.loadU8Unchecked(i + 3) as i32);\n" +
      "}",
    decCell: (x) => `convert.decodeF8e5m2(${x})`,
    encCell: (x) => `convert.encodeF8e5m2(${x})`,
    storeSet: (x) => `${x} as byte`,
    censusCk: "331776",
    seatCall: "mixed.gemmF8e5m2Into",
  },
};

// ------------------------------------------------------- the rho helpers --

/** The shared per-dtype helper block: the store/decode/storeQuad/storeCell
 * faces of the row's own laws, then the three phase walks — every one the
 * shipped walk's own code at the contiguous shape (the decode pass's two
 * decodeRun calls, the MAC's tile + remainder walk, the store walk), the
 * fusion lever's walk beside. */
function helperBlock(d) {
  const storeSetQuad = [0, 1, 2, 3]
    .map((l) => `  out.setUnchecked(i + ${l}, ${d.storeSet(`pats.lane(${l})`)});`)
    .join("\n");
  return `
import "kernels/convert";

${d.gather}

fn decRun(dst: Slice[f32], src: Slice[${d.store}]) -> unit {
  ${d.decRun}(dst, src);
}

fn tileColsOf(k: i32) -> i32 {
  let mut cols = 8192 / k;
  cols = cols / 4 * 4;
  if cols < 16 {
    16
  } else {
    cols
  }
}

fn decCell(w: Slice[${d.store}], i: i32) -> f32 {
  return ${d.decCell("w.getUnchecked(i)")};
}

fn storeQuadFn(mut out: Slice[${d.store}], i: i32, v: F32x4) -> unit {
  let pats = ${d.encLanes}(v);
${storeSetQuad}
}

fn storeCellFn(mut out: Slice[${d.store}], i: i32, v: f32) -> unit {
  out.setUnchecked(i, ${d.encCell("v")});
}

// The shipped decode pass at the contiguous shape: two decodeRun calls.
fn decodePhase(a: Slice[${d.store}], b: Slice[${d.store}], awS: Slice[f32], bwS: Slice[f32], ak: i32, kn: i32) -> unit {
  decRun(awS[0..ak], a[0..ak]);
  decRun(bwS[0..kn], b[0..kn]);
}

// The shipped MAC verbatim (mmMixedFloatTile's multiply: the four-row
// register tile, the column blocking, the compact-A splats, the strided B
// quads, the row's lane encode at the full quads and the scalar store at
// the tails — every cell its own p-ascending f32 chain).
fn mulCompactPhase(mut zw: Slice[${d.store}], awS: Slice[f32], bwS: Slice[f32], m: i32, n: i32, k: i32) -> unit {
  let tileCols = tileColsOf(k);
  let nVec = n / 4 * 4;
  let kVec = k / 4 * 4;
  let mut jb = 0;
  while jb < nVec {
    let je = if jb + tileCols < nVec { jb + tileCols } else { nVec };
    let mut i = 0;
    while i + 4 <= m {
      let a0 = i * k;
      let a1 = a0 + k;
      let a2 = a1 + k;
      let a3 = a2 + k;
      let o0 = i * n;
      let o1 = o0 + n;
      let o2 = o1 + n;
      let o3 = o2 + n;
      let mut j = jb;
      while j < je {
        let mut acc0 = F32x4.splat(0.0);
        let mut acc1 = F32x4.splat(0.0);
        let mut acc2 = F32x4.splat(0.0);
        let mut acc3 = F32x4.splat(0.0);
        let mut p = 0;
        while p < kVec {
          let av0 = awS.loadF32x4Unchecked(a0 + p);
          let av1 = awS.loadF32x4Unchecked(a1 + p);
          let av2 = awS.loadF32x4Unchecked(a2 + p);
          let av3 = awS.loadF32x4Unchecked(a3 + p);
          let bv0 = bwS.loadF32x4Unchecked(p * n + j);
          let bv1 = bwS.loadF32x4Unchecked((p + 1) * n + j);
          let bv2 = bwS.loadF32x4Unchecked((p + 2) * n + j);
          let bv3 = bwS.loadF32x4Unchecked((p + 3) * n + j);
          acc0 = acc0 + F32x4.splat(av0.lane(0)) * bv0;
          acc0 = acc0 + F32x4.splat(av0.lane(1)) * bv1;
          acc0 = acc0 + F32x4.splat(av0.lane(2)) * bv2;
          acc0 = acc0 + F32x4.splat(av0.lane(3)) * bv3;
          acc1 = acc1 + F32x4.splat(av1.lane(0)) * bv0;
          acc1 = acc1 + F32x4.splat(av1.lane(1)) * bv1;
          acc1 = acc1 + F32x4.splat(av1.lane(2)) * bv2;
          acc1 = acc1 + F32x4.splat(av1.lane(3)) * bv3;
          acc2 = acc2 + F32x4.splat(av2.lane(0)) * bv0;
          acc2 = acc2 + F32x4.splat(av2.lane(1)) * bv1;
          acc2 = acc2 + F32x4.splat(av2.lane(2)) * bv2;
          acc2 = acc2 + F32x4.splat(av2.lane(3)) * bv3;
          acc3 = acc3 + F32x4.splat(av3.lane(0)) * bv0;
          acc3 = acc3 + F32x4.splat(av3.lane(1)) * bv1;
          acc3 = acc3 + F32x4.splat(av3.lane(2)) * bv2;
          acc3 = acc3 + F32x4.splat(av3.lane(3)) * bv3;
          p += 4;
        }
        while p < k {
          let bv = bwS.loadF32x4Unchecked(p * n + j);
          acc0 = acc0 + F32x4.splat(awS[a0 + p]) * bv;
          acc1 = acc1 + F32x4.splat(awS[a1 + p]) * bv;
          acc2 = acc2 + F32x4.splat(awS[a2 + p]) * bv;
          acc3 = acc3 + F32x4.splat(awS[a3 + p]) * bv;
          p += 1;
        }
        storeQuadFn(zw, o0 + j, acc0);
        storeQuadFn(zw, o1 + j, acc1);
        storeQuadFn(zw, o2 + j, acc2);
        storeQuadFn(zw, o3 + j, acc3);
        j += 4;
      }
      i += 4;
    }
    jb += tileCols;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < nVec {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < kVec {
        let av = awS.loadF32x4Unchecked(aBase + p);
        acc = acc + F32x4.splat(av.lane(0)) * bwS.loadF32x4Unchecked(p * n + j);
        acc = acc + F32x4.splat(av.lane(1)) * bwS.loadF32x4Unchecked((p + 1) * n + j);
        acc = acc + F32x4.splat(av.lane(2)) * bwS.loadF32x4Unchecked((p + 2) * n + j);
        acc = acc + F32x4.splat(av.lane(3)) * bwS.loadF32x4Unchecked((p + 3) * n + j);
        p += 4;
      }
      while p < k {
        acc = acc + F32x4.splat(awS[aBase + p]) * bwS.loadF32x4Unchecked(p * n + j);
        p += 1;
      }
      storeQuadFn(zw, oBase + j, acc);
      j += 4;
    }
    let mut j2 = nVec;
    while j2 < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + awS[aBase + p] * bwS[p * n + j2];
        p += 1;
      }
      storeCellFn(zw, oBase + j2, acc);
      j2 += 1;
    }
    ir += 1;
  }
  let mut i2 = m / 4 * 4;
  while i2 < m {
    let aBase = i2 * k;
    let oBase = i2 * n;
    let mut j = nVec;
    while j < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + awS[aBase + p] * bwS[p * n + j];
        p += 1;
      }
      storeCellFn(zw, oBase + j, acc);
      j += 1;
    }
    i2 += 1;
  }
}

// The shipped MAC arithmetic with wide f32 stores — the multiply's
// narrow-store tax priced by difference against mulCompactPhase. The
// chain arithmetic is untouched; only the store face differs.
fn mulWidePhase(mut co: Slice[f32], awS: Slice[f32], bwS: Slice[f32], m: i32, n: i32, k: i32) -> unit {
  let tileCols = tileColsOf(k);
  let nVec = n / 4 * 4;
  let kVec = k / 4 * 4;
  let mut jb = 0;
  while jb < nVec {
    let je = if jb + tileCols < nVec { jb + tileCols } else { nVec };
    let mut i = 0;
    while i + 4 <= m {
      let a0 = i * k;
      let a1 = a0 + k;
      let a2 = a1 + k;
      let a3 = a2 + k;
      let o0 = i * n;
      let o1 = o0 + n;
      let o2 = o1 + n;
      let o3 = o2 + n;
      let mut j = jb;
      while j < je {
        let mut acc0 = F32x4.splat(0.0);
        let mut acc1 = F32x4.splat(0.0);
        let mut acc2 = F32x4.splat(0.0);
        let mut acc3 = F32x4.splat(0.0);
        let mut p = 0;
        while p < kVec {
          let av0 = awS.loadF32x4Unchecked(a0 + p);
          let av1 = awS.loadF32x4Unchecked(a1 + p);
          let av2 = awS.loadF32x4Unchecked(a2 + p);
          let av3 = awS.loadF32x4Unchecked(a3 + p);
          let bv0 = bwS.loadF32x4Unchecked(p * n + j);
          let bv1 = bwS.loadF32x4Unchecked((p + 1) * n + j);
          let bv2 = bwS.loadF32x4Unchecked((p + 2) * n + j);
          let bv3 = bwS.loadF32x4Unchecked((p + 3) * n + j);
          acc0 = acc0 + F32x4.splat(av0.lane(0)) * bv0;
          acc0 = acc0 + F32x4.splat(av0.lane(1)) * bv1;
          acc0 = acc0 + F32x4.splat(av0.lane(2)) * bv2;
          acc0 = acc0 + F32x4.splat(av0.lane(3)) * bv3;
          acc1 = acc1 + F32x4.splat(av1.lane(0)) * bv0;
          acc1 = acc1 + F32x4.splat(av1.lane(1)) * bv1;
          acc1 = acc1 + F32x4.splat(av1.lane(2)) * bv2;
          acc1 = acc1 + F32x4.splat(av1.lane(3)) * bv3;
          acc2 = acc2 + F32x4.splat(av2.lane(0)) * bv0;
          acc2 = acc2 + F32x4.splat(av2.lane(1)) * bv1;
          acc2 = acc2 + F32x4.splat(av2.lane(2)) * bv2;
          acc2 = acc2 + F32x4.splat(av2.lane(3)) * bv3;
          acc3 = acc3 + F32x4.splat(av3.lane(0)) * bv0;
          acc3 = acc3 + F32x4.splat(av3.lane(1)) * bv1;
          acc3 = acc3 + F32x4.splat(av3.lane(2)) * bv2;
          acc3 = acc3 + F32x4.splat(av3.lane(3)) * bv3;
          p += 4;
        }
        while p < k {
          let bv = bwS.loadF32x4Unchecked(p * n + j);
          acc0 = acc0 + F32x4.splat(awS[a0 + p]) * bv;
          acc1 = acc1 + F32x4.splat(awS[a1 + p]) * bv;
          acc2 = acc2 + F32x4.splat(awS[a2 + p]) * bv;
          acc3 = acc3 + F32x4.splat(awS[a3 + p]) * bv;
          p += 1;
        }
        co.storeF32x4Unchecked(o0 + j, acc0);
        co.storeF32x4Unchecked(o1 + j, acc1);
        co.storeF32x4Unchecked(o2 + j, acc2);
        co.storeF32x4Unchecked(o3 + j, acc3);
        j += 4;
      }
      i += 4;
    }
    jb += tileCols;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < nVec {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < kVec {
        let av = awS.loadF32x4Unchecked(aBase + p);
        acc = acc + F32x4.splat(av.lane(0)) * bwS.loadF32x4Unchecked(p * n + j);
        acc = acc + F32x4.splat(av.lane(1)) * bwS.loadF32x4Unchecked((p + 1) * n + j);
        acc = acc + F32x4.splat(av.lane(2)) * bwS.loadF32x4Unchecked((p + 2) * n + j);
        acc = acc + F32x4.splat(av.lane(3)) * bwS.loadF32x4Unchecked((p + 3) * n + j);
        p += 4;
      }
      while p < k {
        acc = acc + F32x4.splat(awS[aBase + p]) * bwS.loadF32x4Unchecked(p * n + j);
        p += 1;
      }
      co.storeF32x4Unchecked(oBase + j, acc);
      j += 4;
    }
    ir += 1;
  }
  let mut i2 = m / 4 * 4;
  while i2 < m {
    let aBase = i2 * k;
    let oBase = i2 * n;
    let mut j = nVec;
    while j < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + awS[aBase + p] * bwS[p * n + j];
        p += 1;
      }
      co[oBase + j] = acc;
      j += 1;
    }
    i2 += 1;
  }
}

// The store walk alone: the exact f32 answers narrowed through the row's
// lane encode into the stored output (the shipped walk's store faces, the
// MAC absent).
fn storeOnlyPhase(mut zw: Slice[${d.store}], co: Slice[f32], m: i32, n: i32) -> unit {
  let nVec = n / 4 * 4;
  let mut i = 0;
  while i < m {
    let o = i * n;
    let mut j = 0;
    while j < nVec {
      storeQuadFn(zw, o + j, co.loadF32x4Unchecked(o + j));
      j += 4;
    }
    while j < n {
      storeCellFn(zw, o + j, co[o + j]);
      j += 1;
    }
    i += 1;
  }
}

// The fusion lever the contract allows: B decoded on the fly inside the
// MAC (the decode is exact per cell and the chain order untouched, so the
// bits are the shipped walk's own), A from the compact scratch. The
// store-then-reload of the decoded B block trades for a per-panel
// re-decode of every B quad — m / 4 decode ladders per cell instead of
// one.
fn fusedBPhase(mut zw: Slice[${d.store}], b: Slice[${d.store}], awS: Slice[f32], m: i32, n: i32, k: i32) -> unit {
  let nVec = n / 4 * 4;
  let kVec = k / 4 * 4;
  let mut i = 0;
  while i + 4 <= m {
    let a0 = i * k;
    let a1 = a0 + k;
    let a2 = a1 + k;
    let a3 = a2 + k;
    let o0 = i * n;
    let o1 = o0 + n;
    let o2 = o1 + n;
    let o3 = o2 + n;
    let mut j = 0;
    while j < nVec {
      let mut acc0 = F32x4.splat(0.0);
      let mut acc1 = F32x4.splat(0.0);
      let mut acc2 = F32x4.splat(0.0);
      let mut acc3 = F32x4.splat(0.0);
      let mut p = 0;
      while p < kVec {
        let av0 = awS.loadF32x4Unchecked(a0 + p);
        let av1 = awS.loadF32x4Unchecked(a1 + p);
        let av2 = awS.loadF32x4Unchecked(a2 + p);
        let av3 = awS.loadF32x4Unchecked(a3 + p);
        let bv0 = ${d.decLanes}(gatherQuad(b, p * n + j));
        let bv1 = ${d.decLanes}(gatherQuad(b, (p + 1) * n + j));
        let bv2 = ${d.decLanes}(gatherQuad(b, (p + 2) * n + j));
        let bv3 = ${d.decLanes}(gatherQuad(b, (p + 3) * n + j));
        acc0 = acc0 + F32x4.splat(av0.lane(0)) * bv0;
        acc0 = acc0 + F32x4.splat(av0.lane(1)) * bv1;
        acc0 = acc0 + F32x4.splat(av0.lane(2)) * bv2;
        acc0 = acc0 + F32x4.splat(av0.lane(3)) * bv3;
        acc1 = acc1 + F32x4.splat(av1.lane(0)) * bv0;
        acc1 = acc1 + F32x4.splat(av1.lane(1)) * bv1;
        acc1 = acc1 + F32x4.splat(av1.lane(2)) * bv2;
        acc1 = acc1 + F32x4.splat(av1.lane(3)) * bv3;
        acc2 = acc2 + F32x4.splat(av2.lane(0)) * bv0;
        acc2 = acc2 + F32x4.splat(av2.lane(1)) * bv1;
        acc2 = acc2 + F32x4.splat(av2.lane(2)) * bv2;
        acc2 = acc2 + F32x4.splat(av2.lane(3)) * bv3;
        acc3 = acc3 + F32x4.splat(av3.lane(0)) * bv0;
        acc3 = acc3 + F32x4.splat(av3.lane(1)) * bv1;
        acc3 = acc3 + F32x4.splat(av3.lane(2)) * bv2;
        acc3 = acc3 + F32x4.splat(av3.lane(3)) * bv3;
        p += 4;
      }
      while p < k {
        let bv = F32x4.splat(decCell(b, p * n + j))
          .withLane(1, decCell(b, p * n + j + 1))
          .withLane(2, decCell(b, p * n + j + 2))
          .withLane(3, decCell(b, p * n + j + 3));
        acc0 = acc0 + F32x4.splat(awS[a0 + p]) * bv;
        acc1 = acc1 + F32x4.splat(awS[a1 + p]) * bv;
        acc2 = acc2 + F32x4.splat(awS[a2 + p]) * bv;
        acc3 = acc3 + F32x4.splat(awS[a3 + p]) * bv;
        p += 1;
      }
      storeQuadFn(zw, o0 + j, acc0);
      storeQuadFn(zw, o1 + j, acc1);
      storeQuadFn(zw, o2 + j, acc2);
      storeQuadFn(zw, o3 + j, acc3);
      j += 4;
    }
    let mut j2 = nVec;
    while j2 < n {
      let mut acc0: f32 = 0.0;
      let mut acc1: f32 = 0.0;
      let mut acc2: f32 = 0.0;
      let mut acc3: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc0 = acc0 + awS[a0 + p] * decCell(b, p * n + j2);
        acc1 = acc1 + awS[a1 + p] * decCell(b, p * n + j2);
        acc2 = acc2 + awS[a2 + p] * decCell(b, p * n + j2);
        acc3 = acc3 + awS[a3 + p] * decCell(b, p * n + j2);
        p += 1;
      }
      storeCellFn(zw, o0 + j2, acc0);
      storeCellFn(zw, o1 + j2, acc1);
      storeCellFn(zw, o2 + j2, acc2);
      storeCellFn(zw, o3 + j2, acc3);
      j2 += 1;
    }
    i += 4;
  }
  let mut ir = m / 4 * 4;
  while ir < m {
    let aBase = ir * k;
    let oBase = ir * n;
    let mut j = 0;
    while j < nVec {
      let mut acc = F32x4.splat(0.0);
      let mut p = 0;
      while p < kVec {
        let av = awS.loadF32x4Unchecked(aBase + p);
        let bv0 = ${d.decLanes}(gatherQuad(b, p * n + j));
        let bv1 = ${d.decLanes}(gatherQuad(b, (p + 1) * n + j));
        let bv2 = ${d.decLanes}(gatherQuad(b, (p + 2) * n + j));
        let bv3 = ${d.decLanes}(gatherQuad(b, (p + 3) * n + j));
        acc = acc + F32x4.splat(av.lane(0)) * bv0;
        acc = acc + F32x4.splat(av.lane(1)) * bv1;
        acc = acc + F32x4.splat(av.lane(2)) * bv2;
        acc = acc + F32x4.splat(av.lane(3)) * bv3;
        p += 4;
      }
      while p < k {
        let bv = F32x4.splat(decCell(b, p * n + j))
          .withLane(1, decCell(b, p * n + j + 1))
          .withLane(2, decCell(b, p * n + j + 2))
          .withLane(3, decCell(b, p * n + j + 3));
        acc = acc + F32x4.splat(awS[aBase + p]) * bv;
        p += 1;
      }
      storeQuadFn(zw, oBase + j, acc);
      j += 4;
    }
    let mut j2 = nVec;
    while j2 < n {
      let mut acc: f32 = 0.0;
      let mut p = 0;
      while p < k {
        acc = acc + awS[aBase + p] * decCell(b, p * n + j2);
        p += 1;
      }
      storeCellFn(zw, oBase + j2, acc);
      j2 += 1;
    }
    ir += 1;
  }
}
`;
}

/** The init and sum pieces per dtype: the census fill, the scratch and
 * wide-answer arrays every probe arm pre-builds. */
function piecesFor(tag, d) {
  const mk = M, kk = K, nn = N;
  const init = [
    `let m = ${mk};`,
    `let k = ${kk};`,
    `let n = ${nn};`,
    `let aH: Array[${d.store}] = Array.new(m * k, ${d.aFill});`,
    `let bH: Array[${d.store}] = Array.new(k * n, ${d.bFill});`,
    `let mut z: Array[${d.store}] = Array.new(m * n, ${d.zero});`,
    "let aw = aH[0..m * k];",
    "let bw = bH[0..k * n];",
    "let mut zw = z[0..m * n];",
    // The pre-built scratch every probe arm reads (built once, untimed).
    "let regionS: Array[f32] = Array.new(m * k + k * n, 0.0);",
    "let wS: Slice[f32] = regionS[0..m * k + k * n];",
    "let mut awS: Slice[f32] = wS[0..m * k];",
    "let mut bwS: Slice[f32] = wS[m * k..m * k + k * n];",
    "decodePhase(aw, bw, awS, bwS, m * k, k * n);",
    // The wide-answer array the store probe reads (built once, untimed).
    "let coH: Array[f32] = Array.new(m * n, 0.0);",
    "let mut co: Slice[f32] = coH[0..m * n];",
    "mulWidePhase(co, awS, bwS, m, n, k);",
  ];
  const sumC = [
    "let mut ci = 0;",
    "while ci < m * n {",
    `  ck = ck + (zw[ci].toBits() as i64);`,
    "  ci += 1;",
    "}",
  ];
  const sumByte = [
    "let mut ci = 0;",
    "while ci < m * n {",
    `  ck = ck + (zw[ci] as i64);`,
    "  ci += 1;",
    "}",
  ];
  const sum = d.store === "byte" ? sumByte : sumC;
  const sumScratch = [
    "let mut ci = 0;",
    "while ci < m * k + k * n {",
    "  ck = ck + (wS[ci].toBits() as i64);",
    "  ci += 1;",
    "}",
  ];
  const sumWide = [
    "let mut ci = 0;",
    "while ci < m * n {",
    "  ck = ck + (co[ci].toBits() as i64);",
    "  ci += 1;",
    "}",
  ];
  return { init, sum, sumScratch, sumWide, censusCk: d.censusCk };
}

// ---------------------------------------------------------------- shapes --

function shapeArms(tag, d) {
  const pieces = piecesFor(tag, d);
  const helper = helperBlock(d);
  const allocInit = [
    ...pieces.init,
    "let mut sink: f32 = 0.0;",
  ];
  const allocSum = ["ck = ck + (sink.toBits() as i64);"];
  return {
    seat: {
      arms: {
        seat: {
          imports: ['import "kernels/mixed";'],
          helper,
          pass: [`${d.seatCall}(zw, aw, bw, m, n, k, k, n, n, 0, 0);`],
        },
      },
      init: pieces.init,
      sum: pieces.sum,
      censusCk: pieces.censusCk,
    },
    decCompact: {
      arms: {
        decCompact: { imports: [], helper, pass: ["decodePhase(aw, bw, awS, bwS, m * k, k * n);"] },
      },
      init: pieces.init,
      sum: pieces.sumScratch,
      censusCk: null,
    },
    decAlloc: {
      arms: {
        decAlloc: {
          imports: [],
          helper,
          pass: [
            "let region: Array[f32] = Array.new(m * k + k * n, 0.0);",
            "let wl: Slice[f32] = region[0..m * k + k * n];",
            "let awl: Slice[f32] = wl[0..m * k];",
            "let bwl: Slice[f32] = wl[m * k..m * k + k * n];",
            "decRun(awl[0..m * k], aw[0..m * k]);",
            "decRun(bwl[0..k * n], bw[0..k * n]);",
            "sink = sink + awl[0] + bwl[k * n - 1];",
          ],
        },
      },
      init: allocInit,
      sum: allocSum,
      censusCk: null,
    },
    mulCompact: {
      arms: {
        mulCompact: { imports: [], helper, pass: ["mulCompactPhase(zw, awS, bwS, m, n, k);"] },
      },
      init: pieces.init,
      sum: pieces.sum,
      censusCk: pieces.censusCk,
    },
    allocOnly: {
      arms: {
        allocOnly: {
          imports: [],
          helper,
          pass: [
            "let region: Array[f32] = Array.new(m * k + k * n, 0.0);",
            "let w: Slice[f32] = region[0..m * k + k * n];",
            "let awl: Slice[f32] = w[0..m * k];",
            "let bwl: Slice[f32] = w[m * k..m * k + k * n];",
            "sink = sink + awl[m * k - 1] + bwl[k * n - 1];",
          ],
        },
      },
      init: allocInit,
      sum: allocSum,
      censusCk: null,
    },
    storeOnly: {
      arms: {
        storeOnly: { imports: [], helper, pass: ["storeOnlyPhase(zw, co, m, n);"] },
      },
      init: pieces.init,
      sum: pieces.sum,
      censusCk: pieces.censusCk,
    },
    mulWide: {
      arms: {
        mulWide: { imports: [], helper, pass: ["mulWidePhase(co, awS, bwS, m, n, k);"] },
      },
      init: pieces.init,
      sum: pieces.sumWide,
      censusCk: null,
    },
    fusedB: {
      arms: {
        fusedB: { imports: [], helper, pass: ["fusedBPhase(zw, bw, awS, m, n, k);"] },
      },
      init: pieces.init,
      sum: pieces.sum,
      censusCk: pieces.censusCk,
    },
  };
}

// ---------------------------------------------------------------- compile --

function compileFor(source, name) {
  const project = compiler.compileProject(source, {
    path: `/numerics/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics
        .map((dd) => `${dd.code}: ${dd.message}`)
        .join("; ")}`,
    );
  }
  return project.result.wasm;
}

// ------------------------------------------------------------------ legs --

async function takeV8(name, armMap, pieces, reps, rounds) {
  const grid = {};
  let group = pieces.censusCk === null ? null : `ck=${pieces.censusCk}`;
  for (const [armName, arm] of Object.entries(armMap)) {
    const source = plainDriverSource({
      imports: arm.imports ?? [],
      helper: arm.helper,
      init: pieces.init,
      passBody: Array.isArray(arm.pass) ? arm.pass : [arm.pass],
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
  const mins = Object.fromEntries(names.map((nn) => [nn, Infinity]));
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
    for (const nn of rotated) ms[nn] = grid[nn].run();
    for (const nn of names) mins[nn] = Math.min(mins[nn], ms[nn]);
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
      passBody: Array.isArray(arm.pass) ? arm.pass : [arm.pass],
      sumLines: pieces.sum,
    }).replace(/\$\{reps\}/g, String(reps));
    wasm[armName] = compileFor(source, `${name}-wt-${armName}`);
  }
  const mins = Object.fromEntries(Object.keys(wasm).map((nn) => [nn, Infinity]));
  const roundRows = [];
  for (let round = 1; round <= rounds; round++) {
    const rot = (round - 1) % Object.keys(wasm).length;
    const names = [...Object.keys(wasm).slice(rot), ...Object.keys(wasm).slice(0, rot)];
    const ms = {};
    for (const nn of names) {
      const r = runClockedWasmtime(argv, wasm[nn], `${name}-${nn}-r${round}`);
      if (group !== null && r.ck !== group) {
        throw new Error(`${name}/${nn} (wasmtime): arms disagree — ck=${r.ck} vs ${group}`);
      }
      group = r.ck;
      ms[nn] = r.ms;
      mins[nn] = Math.min(mins[nn], r.ms);
    }
    roundRows.push({ round, ms });
  }
  return { group, minMs: mins, rounds: roundRows };
}

// ------------------------------------------------------------------ main --

const loadStart = os.loadavg();
const wasmtimeVersion = SKIP_WASMTIME ? null : detectWasmtime();
const shapes = {};

for (const tag of ["f16", "bf16", "f8e4m3", "f8e5m2"]) {
  const d = DTYPES[tag];
  const shapesTag = shapeArms(tag, d);
  const entry = { reps: REPS_V8 };
  for (const [shapeName, pieces] of Object.entries(shapesTag)) {
    const armMap = pieces.arms;
    const v8 = await takeV8(`${tag}-${shapeName}`, armMap, pieces, entry.reps, ROUNDS);
    entry.v8 = entry.v8 ?? {};
    entry.v8[shapeName] = v8;
    let line = `${tag}/${shapeName} v8: ` + Object.entries(v8.minMs).map(([k2, ms]) => `${k2}=${ms.toFixed(4)}`).join(" ");
    if (wasmtimeVersion !== null) {
      const wt = await takeWasmtime(`${tag}-${shapeName}`, armMap, pieces, REPS_WASMTIME, ["wasmtime", "run"], WT_ROUNDS);
      entry.wasmtime = entry.wasmtime ?? {};
      entry.wasmtime[shapeName] = { ...wt, reps: REPS_WASMTIME };
      line += `  | wasmtime: ` + Object.entries(wt.minMs).map(([k2, ms]) => `${k2}=${ms.toFixed(4)}`).join(" ");
    }
    console.log(line);
  }
  shapes[tag] = entry;
}

// The f32 denominator in the same process windows.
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
const f32Pieces = {
  arms: {
    f32ref: {
      imports: ['import "kernels/gemm";'],
      pass: ["gemm.matmulIntoF32(z32, a32, b32, m, k, n);"],
    },
  },
  init: F32_INIT,
  sum: F32_SUM,
  censusCk: null,
};
const f32Entry = { reps: REPS_V8 };
f32Entry.v8 = await takeV8("f32ref", f32Pieces.arms, f32Pieces, REPS_V8, ROUNDS);
if (wasmtimeVersion !== null) {
  f32Entry.wasmtime = {
    ...(await takeWasmtime("f32ref", f32Pieces.arms, f32Pieces, REPS_WASMTIME, ["wasmtime", "run"], WT_ROUNDS)),
    reps: REPS_WASMTIME,
  };
}
shapes.f32ref = f32Entry;
console.log(`f32ref v8: ${Object.entries(f32Entry.v8.minMs).map(([k2, ms]) => `${k2}=${ms.toFixed(4)}`).join(" ")}`);
if (f32Entry.wasmtime) {
  console.log(`f32ref wasmtime: ${Object.entries(f32Entry.wasmtime.minMs).map(([k2, ms]) => `${k2}=${ms.toFixed(4)}`).join(" ")}`);
}

// The decomposition arithmetic, per dtype per engine: per-pass ns and the
// fraction faces (all within-take, the same rounds).
const decomp = {};
for (const tag of ["f16", "bf16", "f8e4m3", "f8e5m2"]) {
  const row = {};
  for (const eng of ["v8", "wasmtime"]) {
    const e = shapes[tag]?.[eng];
    const f = shapes.f32ref?.[eng];
    if (!e || !f) continue;
    const reps = shapes[tag].reps ?? REPS_V8;
    const perPass = (ms, r) => (ms / r) * 1000; // us per pass
    const rV8 = eng === "v8" ? REPS_V8 : REPS_WASMTIME;
    const us = (name2) => {
      const shape = e[name2];
      const mm = shape?.minMs?.[Object.keys(shape?.minMs ?? {})[0]];
      return mm === undefined ? null : perPass(mm, rV8);
    };
    const seat = perPass(e.seat.minMs.seat, rV8);
    const dec = perPass(e.decCompact.minMs.decCompact, rV8);
    const mul = perPass(e.mulCompact.minMs.mulCompact, rV8);
    const alloc = perPass(e.allocOnly.minMs.allocOnly, rV8);
    const store = perPass(e.storeOnly.minMs.storeOnly, rV8);
    const mulWide = perPass(e.mulWide.minMs.mulWide, rV8);
    const fused = perPass(e.fusedB.minMs.fusedB, rV8);
    const f32 = perPass(f.minMs.f32ref, rV8);
    const decAlloc = perPass(e.decAlloc.minMs.decAlloc, rV8);
    row[eng] = {
      usPerPass: {
        seat: Number(seat.toFixed(2)),
        allocDiagnostic: Number(alloc.toFixed(2)),
        decodeIntoReadyScratch: Number(dec.toFixed(2)),
        allocPlusDecode: Number(decAlloc.toFixed(2)),
        multiplyAndStore: Number(mul.toFixed(2)),
        storeOnly: Number(store.toFixed(2)),
        multiplyWideStore: Number(mulWide.toFixed(2)),
        fusedB: Number(fused.toFixed(2)),
        f32ref: Number(f32.toFixed(2)),
      },
      sumAllocPlusDecodeAndMultiply: Number((decAlloc + mul).toFixed(2)),
      seatResidual: Number((seat - decAlloc - mul).toFixed(2)),
      fractionSeat: Number((seat / f32).toFixed(4)),
      fractionSum: Number(((decAlloc + mul) / f32).toFixed(4)),
      regionFillTheElisionSaves: Number((alloc - (decAlloc - dec)).toFixed(2)),
      narrowStoreTaxInMultiply: Number((mul - mulWide).toFixed(2)),
      fusedBOverSeat: Number((fused / seat).toFixed(3)),
    };
  }
  decomp[tag] = row;
}
console.log("\ndecomposition (us/pass, within-take):");
for (const [tag, row] of Object.entries(decomp)) {
  for (const [eng, v] of Object.entries(row)) {
    console.log(
      `${tag} ${eng}: seat=${v.usPerPass.seat}us = alloc+dec ${v.usPerPass.allocPlusDecode} + mul ${v.usPerPass.multiplyAndStore} (residual ${v.seatResidual}) | f32 ${v.usPerPass.f32ref} | fraction seat ${v.fractionSeat} / sum ${v.fractionSum} | fill saved ${v.regionFillTheElisionSaves} | store tax ${v.narrowStoreTaxInMultiply} | fusedB/seat ${v.fusedBOverSeat}`,
    );
  }
}

const stamp = new Date().toISOString().slice(0, 10);
const record = {
  schema: "rho-numerics-ab/1",
  record: "mixedgemm-decomp",
  date: stamp,
  what:
    "the mixed-precision GEMM's float-row decomposition — the shipped walk's own phases (alloc, decode, multiply-and-store) at its own compact layout, per dtype, per engine, against the f32 kernel in the same windows; the fusion lever the contract allows priced directly (fusedB)",
  machine: {
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpu: os.cpus()[0]?.model ?? "unknown",
  },
  loadAverageAtStart: loadStart.map((v2) => v2.toFixed(2)).join(" "),
  loadAverageAtEnd: os.loadavg().map((v2) => v2.toFixed(2)).join(" "),
  laws: {
    timing:
      "calibrated interleaved min-of-rounds: warm-ups, then healthy rounds with the order rotated per round and one calibration reading per round; a round whose calibration ratio passes the burst bar is named poisoned while its samples still ride the min",
    exactness:
      "every arm prints one checksum line; arms whose program output is the stored C must agree byte-identically with the census row's own checksum at this shape before any timing; the probe arms (decode, wide-store, alloc) carry their own groups; live objects 0 after every V8 run",
  },
  method:
    "the shipped gemm{F16,Bf16,F8e4m3,F8e5m2}Into walk decomposed at m=k=n=64 into allocOnly (the scratch Array.new + windows + release), decCompact (the shipped decode pass verbatim: two decodeRun calls at the contiguous shape) and mulCompact (the shipped MAC verbatim: tile + remainders, compact-A splats, strided B quads, the row's lane encode at the stores); storeOnly isolates the store walk, mulWide isolates the narrow-store tax inside the multiply by difference, fusedB spells the contract-legal fusion (B decoded on the fly inside the MAC, A from compact scratch) the store-then-reload question asks for; the f32 kernel rides the same windows as the denominator",
  wasmtime: wasmtimeVersion === null ? "absent (the wasmtime leg skipped; the record names it)" : wasmtimeVersion,
  runner:
    "python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 2400 -- node lab/mixedgemm-decomp.mjs",
  shapes,
  decomposition: decomp,
};

const outIdx = process.argv.indexOf("--out");
const outArg = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;
const destPath = outArg !== undefined ? resolve(outArg) : resolve(RESULTS, `mixedgemm-decomp-${stamp}.json`);
writeFileSync(destPath, `${JSON.stringify(record, null, 1)}\n`);
console.log(`record written to ${destPath}`);
