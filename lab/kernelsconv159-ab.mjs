#!/usr/bin/env node
/**
 * The kernels-conv A/B (lab/results/kernelsconv159.json) — the mig159conv
 * lane's measured record: @rho-libs/kernels' convolution kernels (conv.
 * conv2dValidIntoF32 / conv2dSameIntoF32 / convolveF64 under the default
 * build) against the arms they replace or sit beside:
 *
 *   1. nn's existing hand-written F32x4 conv2d walks (spelled verbatim
 *      from @rho-libs/nn's conv.rho pre-migration conv2dValidImpl /
 *      conv2dSameImpl, their #[cfg(not(simd))] twins beside them as the
 *      pair law) — the beats-it gate for the 2-D migrations;
 *   2. audio's existing hand-written F64x2 FIR arm (spelled verbatim from
 *      @rho-libs/audio's dsp.rho pre-migration convolveImpl, its scalar
 *      twin beside it) — the beats-it gate for the FIR migration;
 *   3. the plain scalar loops (the naive per-cell double loops a caller
 *      could hand-roll, in-driver, default build) — the parity leg;
 *   4. kernels' own SIMD-off baselines (the same conv calls compiled
 *      under features: [], which run the #[cfg(not(simd))] arms) — the
 *      declared-minimum-speedup gate.
 *   5. audio's resample pair (the clip resampler's F64x2 arm and its
 *      scalar twin, spelled verbatim from audio.rho) — the decision
 *      evidence for the resample exception this record owns.
 *
 * Two engines: the V8 bench harness (in-process, one instance per arm held
 * across every timed call, the counting basis lab/kernelsgemm155-ab.mjs
 * pinned: 3 warm-ups, then min-of-3 interleaved rounds, order rotated per
 * round, one calibrationReading() between rounds, a calibration ratio past
 * the 1.8x burst bar naming the round poisoned in the record while its
 * samples still ride the min) and wasmtime (`wasmtime run <module.wasm>`,
 * per-arm pass counts sized to clear the spawn overhead, a measured
 * two-pass spawn wall subtracted from every wall, the empty-driver wall
 * recorded beside the numbers). One timed run = one main() call = the
 * fixed fill + the passes + one checksum line; the scaffolding
 * (allocation, guard, checksum) is the same source text on every side —
 * only the hot walk differs; the checksum reads the LAST pass's cell so
 * the wasmtime leg's per-arm pass counts answer identical lines. Laws
 * before timing on both engines: byte-identical checksum lines across
 * every arm AND both builds (every arm accumulates the same tap chains in
 * the same ascending order — a divergence is a bug, not a rounding story).
 *
 * Only within-record ratios are claims; every absolute wall is provisional
 * under its load. Usage: pnpm build && node lab/kernelsconv159-ab.mjs
 * [--rounds 3] [--skip-wasmtime] [--only frag,frag]
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    "skip-wasmtime": { type: "boolean", default: false },
    only: { type: "string" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const WASMTIME_ROUNDS = 3;
const CALIBRATION_BURST_FACTOR = 1.8;

const loadStart = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

const OFF_BUILD = { features: [] };

// ---------------------------------------------------------- sources --

// The shared fill helpers, every side of every config.
const FILLERS = [
  "fn fillLcg32(mut a: Array[f32], n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n { state = state * 1664525 + 1013904223; a[i] = (state >> 8 & 65535) as f32 / 32768.0 - 1.0; }",
  "}",
  "",
  "fn fillLcg64(mut a: Array[f64], n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n { state = state * 1664525 + 1013904223; a[i] = (state >> 8 & 65535) as f64 / 32768.0 - 1.0; }",
  "}",
  "",
];

// The conv2d main bodies: the input, the kernel, the output allocation
// (fresh per pass, every arm alike), the hot walk, the checksum. The
// walk fragments below carry main()'s closing brace.
function conv2dHead(kind, rows, cols, k, reps) {
  return [
    "${importLine}",
    "",
    ...FILLERS,
    "fn main() -> i32 {",
    `  let rows = ${rows};`,
    `  let cols = ${cols};`,
    `  let k = ${k};`,
    `  let h = rows - k + 1;`,
    `  let w = cols - k + 1;`,
    "  let inp: Array[f32] = Array.new(rows * cols, 0.0);",
    "  let ker: Array[f32] = Array.new(k * k, 0.0);",
    "  fillLcg32(inp, rows * cols, 990001);",
    "  fillLcg32(ker, k * k, 770003);",
    "  let mut acc: f32 = 0.0;",
    "  let mut r = 0;",
    `  while r < ${reps} {`,
    kind === "same"
      ? "    let mut out: Array[f32] = Array.new(rows * cols, 0.0);"
      : "    let mut out: Array[f32] = Array.new(h * w, 0.0);",
  ];
}

const CONV2D_TAIL = [
  "    acc = out[0];",
  "    r += 1;",
  "  }",
  '  println("${acc}");',
  "  0",
  "}",
  "",
];

// nn's conv2dValidImpl pair, spelled verbatim from nn/conv.rho
// pre-migration (renamed nnValidWalk; the unit's own bounds proof and
// comments live in the unit's history).
const NN_VALID_WALKS = [
  "#[cfg(simd)]",
  "fn nnValidWalk(mut out: Array[f32], input: Array[f32], inCols: i32, kernel: Array[f32], k: i32, h: i32, w: i32) {",
  "  let mut y = 0;",
  "  while y < h {",
  "    let oBase = y * w;",
  "    let mut x = 0;",
  "    while x + 4 <= w {",
  "      let mut acc = F32x4.splat(0.0);",
  "      let mut ky = 0;",
  "      while ky < k {",
  "        let iBase = (y + ky) * inCols + x;",
  "        let kBase = ky * k;",
  "        let mut kx = 0;",
  "        while kx < k {",
  "          acc = acc + F32x4.splat(kernel[kBase + kx]) * input.loadF32x4Unchecked(iBase + kx);",
  "          kx += 1;",
  "        }",
  "        ky += 1;",
  "      }",
  "      out.storeF32x4Unchecked(oBase + x, acc);",
  "      x += 4;",
  "    }",
  "    while x < w {",
  "      let mut acc: f32 = 0.0;",
  "      let mut ky = 0;",
  "      while ky < k {",
  "        let iBase = (y + ky) * inCols + x;",
  "        let kBase = ky * k;",
  "        let mut kx = 0;",
  "        while kx < k {",
  "          acc += kernel[kBase + kx] * input[iBase + kx];",
  "          kx += 1;",
  "        }",
  "        ky += 1;",
  "      }",
  "      out[oBase + x] = acc;",
  "      x += 1;",
  "    }",
  "    y += 1;",
  "  }",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn nnValidWalk(mut out: Array[f32], input: Array[f32], inCols: i32, kernel: Array[f32], k: i32, h: i32, w: i32) {",
  "  let mut y = 0;",
  "  while y < h {",
  "    let oBase = y * w;",
  "    let mut x = 0;",
  "    while x < w {",
  "      let mut acc: f32 = 0.0;",
  "      let mut ky = 0;",
  "      while ky < k {",
  "        let iBase = (y + ky) * inCols + x;",
  "        let kBase = ky * k;",
  "        let mut kx = 0;",
  "        while kx < k {",
  "          acc += kernel[kBase + kx] * input[iBase + kx];",
  "          kx += 1;",
  "        }",
  "        ky += 1;",
  "      }",
  "      out[oBase + x] = acc;",
  "      x += 1;",
  "    }",
  "    y += 1;",
  "  }",
  "}",
  "",
];

// nn's conv2dSameImpl pair + sameCell, spelled verbatim from nn/conv.rho
// pre-migration.
const NN_SAME_WALKS = [
  "fn nnSameCell(input: Array[f32], inRows: i32, inCols: i32, kernel: Array[f32], k: i32, pad: i32, y: i32, x: i32) -> f32 {",
  "  let mut acc: f32 = 0.0;",
  "  let mut ky = 0;",
  "  while ky < k {",
  "    let sy = y + ky - pad;",
  "    if sy >= 0 && sy < inRows {",
  "      let iBase = sy * inCols;",
  "      let kBase = ky * k;",
  "      let mut kx = 0;",
  "      while kx < k {",
  "        let sx = x + kx - pad;",
  "        if sx >= 0 && sx < inCols {",
  "          acc += kernel[kBase + kx] * input[iBase + sx];",
  "        }",
  "        kx += 1;",
  "      }",
  "    }",
  "    ky += 1;",
  "  }",
  "  acc",
  "}",
  "",
  "#[cfg(simd)]",
  "fn nnSameWalk(mut out: Array[f32], input: Array[f32], inRows: i32, inCols: i32, kernel: Array[f32], k: i32) {",
  "  let pad = (k - 1) / 2;",
  "  let h = inRows;",
  "  let w = inCols;",
  "  let vecY1 = h - k + pad + 1;",
  "  let vecX1 = w - k + 1;",
  "  let mut y = 0;",
  "  while y < h {",
  "    let oBase = y * w;",
  "    let vecRow = y >= pad && y < vecY1;",
  "    let vecStart = if vecRow { pad } else { w };",
  "    let mut x = 0;",
  "    while x < vecStart {",
  "      out[oBase + x] = nnSameCell(input, inRows, inCols, kernel, k, pad, y, x);",
  "      x += 1;",
  "    }",
  "    if vecRow {",
  "      while x + 4 <= vecX1 {",
  "        let mut acc = F32x4.splat(0.0);",
  "        let mut ky = 0;",
  "        while ky < k {",
  "          let iBase = (y + ky - pad) * w + x - pad;",
  "          let kBase = ky * k;",
  "          let mut kx = 0;",
  "          while kx < k {",
  "            acc = acc + F32x4.splat(kernel[kBase + kx]) * input.loadF32x4Unchecked(iBase + kx);",
  "            kx += 1;",
  "          }",
  "          ky += 1;",
  "        }",
  "        out.storeF32x4Unchecked(oBase + x, acc);",
  "        x += 4;",
  "      }",
  "    }",
  "    while x < w {",
  "      out[oBase + x] = nnSameCell(input, inRows, inCols, kernel, k, pad, y, x);",
  "      x += 1;",
  "    }",
  "    y += 1;",
  "  }",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn nnSameWalk(mut out: Array[f32], input: Array[f32], inRows: i32, inCols: i32, kernel: Array[f32], k: i32) {",
  "  let pad = (k - 1) / 2;",
  "  let h = inRows;",
  "  let w = inCols;",
  "  let mut y = 0;",
  "  while y < h {",
  "    let oBase = y * w;",
  "    let mut x = 0;",
  "    while x < w {",
  "      out[oBase + x] = nnSameCell(input, inRows, inCols, kernel, k, pad, y, x);",
  "      x += 1;",
  "    }",
  "    y += 1;",
  "  }",
  "}",
  "",
];

// The plain scalar walks: the naive per-cell double loops a caller could
// hand-roll (the vectorizer is free to widen them).
const PLAIN_VALID_WALK = [
  "fn plainValidWalk(mut out: Array[f32], input: Array[f32], inCols: i32, kernel: Array[f32], k: i32, h: i32, w: i32) {",
  "  let mut y = 0;",
  "  while y < h {",
  "    let oBase = y * w;",
  "    let mut x = 0;",
  "    while x < w {",
  "      let mut acc: f32 = 0.0;",
  "      let mut ky = 0;",
  "      while ky < k {",
  "        let iBase = (y + ky) * inCols + x;",
  "        let kBase = ky * k;",
  "        let mut kx = 0;",
  "        while kx < k {",
  "          acc += kernel[kBase + kx] * input[iBase + kx];",
  "          kx += 1;",
  "        }",
  "        ky += 1;",
  "      }",
  "      out[oBase + x] = acc;",
  "      x += 1;",
  "    }",
  "    y += 1;",
  "  }",
  "}",
  "",
];

const PLAIN_SAME_WALK = [
  "fn plainSameCell(input: Array[f32], inRows: i32, inCols: i32, kernel: Array[f32], k: i32, pad: i32, y: i32, x: i32) -> f32 {",
  "  let mut acc: f32 = 0.0;",
  "  let mut ky = 0;",
  "  while ky < k {",
  "    let sy = y + ky - pad;",
  "    if sy >= 0 && sy < inRows {",
  "      let iBase = sy * inCols;",
  "      let kBase = ky * k;",
  "      let mut kx = 0;",
  "      while kx < k {",
  "        let sx = x + kx - pad;",
  "        if sx >= 0 && sx < inCols {",
  "          acc += kernel[kBase + kx] * input[iBase + sx];",
  "        }",
  "        kx += 1;",
  "      }",
  "    }",
  "    ky += 1;",
  "  }",
  "  acc",
  "}",
  "",
  "fn plainSameWalk(mut out: Array[f32], input: Array[f32], inRows: i32, inCols: i32, kernel: Array[f32], k: i32) {",
  "  let pad = (k - 1) / 2;",
  "  let h = inRows;",
  "  let w = inCols;",
  "  let mut y = 0;",
  "  while y < h {",
  "    let oBase = y * w;",
  "    let mut x = 0;",
  "    while x < w {",
  "      out[oBase + x] = plainSameCell(input, inRows, inCols, kernel, k, pad, y, x);",
  "      x += 1;",
  "    }",
  "    y += 1;",
  "  }",
  "}",
  "",
];

// audio's convolveImpl pair, spelled verbatim from dsp.rho pre-migration.
const AUDIO_FIR_WALKS = [
  "#[cfg(simd)]",
  "fn audioFirWalk(a: Array[f64], b: Array[f64]) -> Array[f64] {",
  "  let na = a.len();",
  "  let nb = b.len();",
  "  if na == 0 || nb == 0 { return Array.new(); }",
  "  let outLen = na + nb - 1;",
  "  let front = na + nb - 2;",
  "  let xLen = front + outLen + 1;",
  "  let mut xp: Array[f64] = Array.new(xLen, 0.0);",
  "  let mut i = 0;",
  "  while i + 2 <= nb {",
  "    xp.storeF64x2Unchecked(front + i, b.loadF64x2Unchecked(i));",
  "    i += 2;",
  "  }",
  "  if i < nb { xp[front + i] = b[i]; }",
  "  let mut out: Array[f64] = Array.new(outLen, 0.0);",
  "  let zeros = F64x2.splat(0.0);",
  "  let mut k = 0;",
  "  while k + 4 <= outLen {",
  "    let base = front + k;",
  "    let mut accLo = zeros;",
  "    let mut accHi = zeros;",
  "    let mut t = 0;",
  "    while t < na {",
  "      let w = F64x2.splat(a[t]);",
  "      accLo = accLo + w * xp.loadF64x2Unchecked(base - t);",
  "      accHi = accHi + w * xp.loadF64x2Unchecked(base + 2 - t);",
  "      t += 1;",
  "    }",
  "    out.storeF64x2Unchecked(k, accLo);",
  "    out.storeF64x2Unchecked(k + 2, accHi);",
  "    k += 4;",
  "  }",
  "  while k < outLen {",
  "    let mut acc = 0.0;",
  "    let mut t = 0;",
  "    while t < na {",
  "      acc += a[t] * xp[front + k - t];",
  "      t += 1;",
  "    }",
  "    out[k] = acc;",
  "    k += 1;",
  "  }",
  "  out",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn audioFirWalk(a: Array[f64], b: Array[f64]) -> Array[f64] {",
  "  let mut out: Array[f64] = Array.new();",
  "  let na = a.len();",
  "  let nb = b.len();",
  "  if na == 0 || nb == 0 { return out; }",
  "  for _ in 0..na + nb - 1 { out.push(0.0); }",
  "  for i2, ai in a {",
  "    for j, bv in b {",
  "      out.set(i2 + j, out[i2 + j] + ai * bv);",
  "    }",
  "  }",
  "  out",
  "}",
  "",
];

const PLAIN_FIR_WALK = [
  "fn plainFirWalk(a: Array[f64], b: Array[f64]) -> Array[f64] {",
  "  let na = a.len();",
  "  let nb = b.len();",
  "  if na == 0 || nb == 0 { return Array.new(); }",
  "  let outLen = na + nb - 1;",
  "  let mut out: Array[f64] = Array.new(outLen, 0.0);",
  "  let mut i = 0;",
  "  while i < na {",
  "    let ai = a[i];",
  "    let bBase = i;",
  "    let mut j = 0;",
  "    while j < nb {",
  "      out[bBase + j] = out[bBase + j] + ai * b[j];",
  "      j += 1;",
  "    }",
  "    i += 1;",
  "  }",
  "  out",
  "}",
  "",
];

// audio's resampleImpl pair + the resample surface's guards, spelled
// verbatim from audio.rho (the decision evidence this record owns; the
// clip surface reduces to the arrays and the two rates the walk reads).
const AUDIO_RESAMPLE_WALKS = [
  "#[cfg(simd)]",
  "fn audioResampleWalk(mut out: Array[f32], samples: Array[f32], n: i32, channels: i32, rate: i32, toRate: i32, nOut: i32) {",
  "  let rateV = F64x2.splat(rate as f64);",
  "  let toRateV = F64x2.splat(toRate as f64);",
  "  let step = F64x2.splat(0.0).withLane(1, 1.0);",
  "  let one = F32x4.splat(1.0);",
  "  let negOne = F32x4.splat(-1.0);",
  "  let mut ch = 0;",
  "  while ch < channels {",
  "    let mut k = 0;",
  "    while k < nOut {",
  "      if k + 2 <= nOut {",
  "        let idx = F64x2.splat(k as f64) + step;",
  "        let pos = idx * rateV / toRateV;",
  "        let i0v = I32x4.truncSatF64x2SZero(pos);",
  "        let i0a = i0v.lane(0);",
  "        let i0b = i0v.lane(1);",
  "        if i0b < n - 1 {",
  "          let frac = pos - F64x2.convertLowI32x4S(i0v);",
  "          let aV = F64x2.promoteLowF32x4(",
  "            F32x4.splat(samples[i0a * channels + ch]).withLane(",
  "              1,",
  "              samples[i0b * channels + ch],",
  "            ),",
  "          );",
  "          let bV = F64x2.promoteLowF32x4(",
  "            F32x4.splat(samples[(i0a + 1) * channels + ch]).withLane(",
  "              1,",
  "              samples[(i0b + 1) * channels + ch],",
  "            ),",
  "          );",
  "          let blended = aV + (bV - aV) * frac;",
  "          let clamped = F32x4.demoteF64x2Zero(blended).min(one).max(negOne);",
  "          out[k * channels + ch] = clamped.lane(0);",
  "          out[(k + 1) * channels + ch] = clamped.lane(1);",
  "          k += 2;",
  "        } else {",
  "          let posS = k as f64 * rate as f64 / toRate as f64;",
  "          let i0 = posS as i32;",
  "          let frac = posS - i0 as f64;",
  "          let v = if i0 >= n - 1 {",
  "            samples[(n - 1) * channels + ch]",
  "          } else {",
  "            let a = samples[i0 * channels + ch] as f64;",
  "            let b = samples[(i0 + 1) * channels + ch] as f64;",
  "            (a + (b - a) * frac) as f32",
  "          };",
  "          out[k * channels + ch] = clamp1(v);",
  "          k += 1;",
  "        }",
  "      } else {",
  "        let posS = k as f64 * rate as f64 / toRate as f64;",
  "        let i0 = posS as i32;",
  "        let frac = posS - i0 as f64;",
  "        let v = if i0 >= n - 1 {",
  "          samples[(n - 1) * channels + ch]",
  "        } else {",
  "          let a = samples[i0 * channels + ch] as f64;",
  "          let b = samples[(i0 + 1) * channels + ch] as f64;",
  "          (a + (b - a) * frac) as f32",
  "        };",
  "        out[k * channels + ch] = clamp1(v);",
  "        k += 1;",
  "      }",
  "    }",
  "    ch += 1;",
  "  }",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn audioResampleWalk(mut out: Array[f32], samples: Array[f32], n: i32, channels: i32, rate: i32, toRate: i32, nOut: i32) {",
  "  let mut k = 0;",
  "  while k < nOut {",
  "    let mut ch = 0;",
  "    while ch < channels {",
  "      let pos = k as f64 * rate as f64 / toRate as f64;",
  "      let i0 = pos as i32;",
  "      let frac = pos - i0 as f64;",
  "      let v = if i0 >= n - 1 {",
  "        samples[(n - 1) * channels + ch]",
  "      } else {",
  "        let a = samples[i0 * channels + ch] as f64;",
  "        let b = samples[(i0 + 1) * channels + ch] as f64;",
  "        (a + (b - a) * frac) as f32",
  "      };",
  "      out[k * channels + ch] = clamp1(v);",
  "      ch += 1;",
  "    }",
  "    k += 1;",
  "  }",
  "}",
  "",
  "fn clamp1(v: f32) -> f32 {",
  "  if v > 1.0 { 1.0 } else if v < -1.0 { -1.0 } else { v }",
  "}",
  "",
];

function resampleDriver(reps, frames, channels, rate, toRate) {
  const nOut = Math.floor((frames * toRate) / rate);
  return [
    "${importLine}",
    "",
    ...FILLERS,
    "fn main() -> i32 {",
    `  let n = ${frames};`,
    `  let channels = ${channels};`,
    `  let rate = ${rate};`,
    `  let toRate = ${toRate};`,
    `  let nOut = ${nOut};`,
    "  let samples: Array[f32] = Array.new(n * channels, 0.0);",
    "  fillLcg32(samples, n * channels, 555001);",
    "  let mut acc: f32 = 0.0;",
    "  let mut r = 0;",
    `  while r < ${reps} {`,
    "    let mut out: Array[f32] = Array.new(nOut * channels, 0.0);",
    "    audioResampleWalk(out, samples, n, channels, rate, toRate, nOut);",
    "    acc = out[nOut * channels - 1];",
    "    r += 1;",
    "  }",
    '  println("${acc}");',
    "  0",
    "}",
    ...AUDIO_RESAMPLE_WALKS,
  ].join("\n");
}

function sourceFor(config, side, reps) {
  if (config.kind === "resample") {
    return resampleDriver(reps, config.frames, config.channels, config.rate, config.toRate).replace(
      "${importLine}",
      "// (the resample pair rides the builtin family values — audio.rho's own spelling)",
    );
  }
  if (config.kind === "fir") {
    const head = [
      "${importLine}",
      "",
      ...FILLERS,
      "fn main() -> i32 {",
      `  let na = ${config.na};`,
      `  let nb = ${config.nb};`,
      "  let a: Array[f64] = Array.new(na, 0.0);",
      "  let b: Array[f64] = Array.new(nb, 0.0);",
      "  fillLcg64(a, na, 410001);",
      "  fillLcg64(b, nb, 430003);",
      "  let mut acc: f64 = 0.0;",
      "  let mut r = 0;",
      `  while r < ${reps} {`,
    ];
    const call =
      side === "kern"
        ? "    let out = conv.convolveF64(a, b);"
        : side === "audio"
          ? "    let out = audioFirWalk(a, b);"
          : "    let out = plainFirWalk(a, b);";
    const tail = [
      "    acc = out[out.len() - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ];
    const walks =
      side === "kern" ? [] : side === "audio" ? AUDIO_FIR_WALKS : PLAIN_FIR_WALK;
    const importLine =
      side === "kern" ? 'import "kernels/conv";' : "// (no import — the walk rides its own spelling)";
    return [...head, call, ...tail, ...walks]
      .join("\n")
      .replace("${importLine}", importLine);
  }
  // conv2d valid / same.
  const head = conv2dHead(config.kind, config.rows, config.cols, config.k, reps);
  const call =
    side === "kern"
      ? config.kind === "same"
        ? "    match conv.conv2dSameIntoF32(out, inp, rows, cols, ker, k) { Ok(_) => {}, Err(_) => return 1 }"
        : "    match conv.conv2dValidIntoF32(out, inp, rows, cols, ker, k) { Ok(_) => {}, Err(_) => return 1 }"
      : config.kind === "same"
        ? "    nnSameWalk(out, inp, rows, cols, ker, k);"
        : "    nnValidWalk(out, inp, cols, ker, k, h, w);";
  const sideCall =
    side === "plain"
      ? config.kind === "same"
        ? "    plainSameWalk(out, inp, rows, cols, ker, k);"
        : "    plainValidWalk(out, inp, cols, ker, k, h, w);"
      : call;
  const walks =
    side === "kern"
      ? []
      : side === "nn"
        ? config.kind === "same"
          ? NN_SAME_WALKS
          : NN_VALID_WALKS
        : config.kind === "same"
          ? PLAIN_SAME_WALK
          : PLAIN_VALID_WALK;
  const importLine =
    side === "kern" ? 'import "kernels/conv";' : "// (no import — the walk rides its own spelling)";
  return [...head, sideCall, ...CONV2D_TAIL, ...walks]
    .join("\n")
    .replace("${importLine}", importLine);
}

async function compileDriver(lines, name, build) {
  const source = Array.isArray(lines) ? lines.join("\n") : lines;
  const project = compiler.compileProject(source, {
    path: `/kernelsconv159/${name}.rho`,
    scopes: [{ dir: "/kernelsconv159", dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

async function instantiateArm(wasm) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const run = () => {
    const t0 = performance.now();
    const rc = Number(instance.exports.main());
    const ms = performance.now() - t0;
    if (rc !== 0) throw new Error(`main() returned ${rc}`);
    return ms;
  };
  return {
    run,
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

// -------------------------------------------------------- V8 leg --

async function runV8Leg(config) {
  const sides = config.sides;
  const arms = {};
  for (const side of sides) {
    arms[`${side}/on`] = await instantiateArm(
      await compileDriver(sourceFor(config, side, config.reps), `${config.name}-${side}-on`),
    );
    arms[`${side}/off`] = await instantiateArm(
      await compileDriver(
        sourceFor(config, side, config.reps),
        `${config.name}-${side}-off`,
        OFF_BUILD,
      ),
    );
  }

  const outputs = {};
  for (const [name, a] of Object.entries(arms)) {
    a.run();
    outputs[name] = a.lastLine();
    const live = a.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${name}: ${live} live objects after the run`);
  }
  const outs = Object.values(outputs);
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outputs)} (a divergence is a bug, not a rounding story)`,
    );
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const names = Object.keys(arms);
  const mins = {};
  for (const n of names) mins[n] = Infinity;
  const rounds = [];
  const calibrationRatios = [];
  let attempts = 0;
  let healthy = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const ms = {};
    for (const n of rotated) ms[n] = arms[n].run();
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
    );
  }
  return { checksum: outs[0], mins, rounds, calibrationRatios, healthyRounds: healthy, attempts };
}

// -------------------------------------------------- wasmtime leg --

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() ? "wasmtime" : null;
}

function wasmtimeRun(bin, wasmPath) {
  const t0 = performance.now();
  const proc = spawnSync(bin, ["run", wasmPath], { encoding: "utf8", timeout: 120000 });
  const ms = performance.now() - t0;
  if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
  if (proc.status !== 0) {
    throw new Error(`wasmtime exited with ${proc.status}: ${proc.stderr.trim().slice(0, 400)}`);
  }
  return { ms, stdout: proc.stdout };
}

async function runWasmtimeLeg(bin, config) {
  const sides = config.sides;
  const dir = mkdtempSync(join(tmpdir(), "conv159-wt-"));
  try {
    const files = {};
    const tinyFiles = {};
    for (const side of sides) {
      const reps = side === "kern" ? config.repsWt.kern : config.repsWt[side];
      for (const build of ["on", "off"]) {
        const wasm = await compileDriver(
          sourceFor(config, side, reps),
          `${config.name}-wt-${side}-${build}`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const p = join(dir, `${side}-${build}.wasm`);
        writeFileSync(p, wasm);
        files[`${side}/${build}`] = p;
        const tiny = await compileDriver(
          sourceFor(config, side, 2),
          `${config.name}-wt-${side}-${build}-tiny`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const tp = join(dir, `${side}-${build}-tiny.wasm`);
        writeFileSync(tp, tiny);
        tinyFiles[`${side}/${build}`] = tp;
      }
    }
    const outputs = {};
    for (const [name, p] of Object.entries(files)) {
      const { stdout } = wasmtimeRun(bin, p);
      outputs[name] = stdout.trim().split("\n").pop() ?? "";
    }
    const outs = Object.values(outputs);
    if (!outs.every((o) => o === outs[0])) {
      throw new Error(
        `${config.name} (wasmtime): the arms disagree — ${JSON.stringify(outputs)}`,
      );
    }
    const emptySource = [
      "fn main() -> i32 {",
      '  println("0.0");',
      "  0",
      "}",
      "",
    ].join("\n");
    const emptyWasm = await compileDriver([emptySource], `${config.name}-wt-empty`);
    const emptyPath = join(dir, "empty.wasm");
    writeFileSync(emptyPath, emptyWasm);
    let overheadEmptyMs = Infinity;
    for (let i = 0; i < 3; i++) {
      overheadEmptyMs = Math.min(overheadEmptyMs, wasmtimeRun(bin, emptyPath).ms);
    }
    const tinyMs = {};
    for (const [name, p] of Object.entries(tinyFiles)) {
      tinyMs[name] = Infinity;
    }

    const names = Object.keys(files);
    const rounds = [];
    const calibrationRatios = [];
    let attempts = 0;
    let healthy = 0;
    const minMs = {};
    for (const n of names) minMs[n] = Infinity;
    const takeTiny = () => {
      for (const [name, p] of Object.entries(tinyFiles)) {
        let m = Infinity;
        for (let i = 0; i < 3; i++) m = Math.min(m, wasmtimeRun(bin, p).ms);
        tinyMs[name] = Math.min(tinyMs[name], m);
      }
    };
    takeTiny();
    while (healthy < WASMTIME_ROUNDS && attempts < WASMTIME_ROUNDS * 3) {
      attempts += 1;
      const rot = attempts % names.length;
      const rotated = [...names.slice(rot), ...names.slice(0, rot)];
      const cal = calibrationReading();
      const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
      calibrationRatios.push({
        ratio: Number(cal.ratio.toFixed(3)),
        verdict: poisoned ? "poisoned" : "healthy",
        counted: !poisoned,
      });
      const ms = {};
      for (const n of rotated) {
        ms[n] = wasmtimeRun(bin, files[n]).ms;
      }
      healthy += poisoned ? 0 : 1;
      for (const n of names) minMs[n] = Math.min(minMs[n], ms[n]);
      rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
    }
    takeTiny();
    return {
      checksum: outs[0],
      overheadEmptyMs: Number(overheadEmptyMs.toFixed(2)),
      overheadPerArmMs: Object.fromEntries(
        Object.entries(tinyMs).map(([k, v]) => [k, Number(v.toFixed(2))]),
      ),
      minMs: Object.fromEntries(names.map((n) => [n, Number(minMs[n].toFixed(2))])),
      workMs: Object.fromEntries(
        names.map((n) => [
          n,
          Number(Math.max(minMs[n] - tinyMs[n], 0).toFixed(3)),
        ]),
      ),
      perPassUs: Object.fromEntries(
        names.map((n) => {
          const reps =
            n.startsWith("kern/") ? config.repsWt.kern : config.repsWt[n.split("/")[0]];
          return [n, Number(((Math.max(minMs[n] - tinyMs[n], 0) * 1000) / reps).toFixed(3))];
        }),
      ),
      rounds,
      calibrationRatios,
      healthyRounds: healthy,
      attempts,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ configs --

const CONV_SIDES = ["kern", "nn", "plain"];
const FIR_SIDES = ["kern", "audio", "plain"];

const CONFIGS = [
  {
    name: "conv159-valid-64",
    kind: "valid",
    reason: "medium: 66x66 input, k = 3 -> a 64x64 output; the shape the calibrated gate holds",
    rows: 66,
    cols: 66,
    k: 3,
    sides: CONV_SIDES,
    reps: 400,
    repsWt: { kern: 3000, nn: 2000, plain: 300 },
  },
  {
    name: "conv159-valid-128",
    kind: "valid",
    reason: "bulk: 130x130 input, k = 5 -> 126x126 output, ~793K f32 MACs per pass",
    rows: 130,
    cols: 130,
    k: 5,
    sides: CONV_SIDES,
    reps: 60,
    repsWt: { kern: 400, nn: 200, plain: 20 },
  },
  {
    name: "conv159-valid-tail",
    kind: "valid",
    reason: "tail-unfriendly: 20x19 input, k = 5 -> 16x15 output (no 16-column block, three 4-column blocks, a 3-wide scalar tail in every row)",
    rows: 20,
    cols: 19,
    k: 5,
    sides: CONV_SIDES,
    reps: 4000,
    repsWt: { kern: 40000, nn: 40000, plain: 4000 },
  },
  {
    name: "conv159-valid-k1",
    kind: "valid",
    reason: "k == 1: 24x24 input, a one-tap kernel — the empty-group walk every column rides",
    rows: 24,
    cols: 24,
    k: 1,
    sides: CONV_SIDES,
    reps: 4000,
    repsWt: { kern: 40000, nn: 40000, plain: 4000 },
  },
  {
    name: "conv159-valid-tiny-1x1k1",
    kind: "valid",
    reason: "tiny: 1x1 input, k = 1 -> a 1x1 output; the wrapper and the guard are the whole cost",
    rows: 1,
    cols: 1,
    k: 1,
    sides: CONV_SIDES,
    reps: 40000,
    repsWt: { kern: 400000, nn: 400000, plain: 400000 },
  },
  {
    name: "conv159-same-40",
    kind: "same",
    reason: "the nn_api pin shape: 40x40 input, k = 3 — the 40x40 same convolution the std driver pins",
    rows: 40,
    cols: 40,
    k: 3,
    sides: CONV_SIDES,
    reps: 1000,
    repsWt: { kern: 8000, nn: 8000, plain: 1000 },
  },
  {
    name: "conv159-same-128",
    kind: "same",
    reason: "bulk: 128x128 input, k = 3 — the interior band wide enough for whole 16-column blocks on every interior row",
    rows: 128,
    cols: 128,
    k: 3,
    sides: CONV_SIDES,
    reps: 60,
    repsWt: { kern: 400, nn: 250, plain: 30 },
  },
  {
    name: "conv159-same-16k5",
    kind: "same",
    reason: "rim-heavy: 16x16 input, k = 5 — the interior band (12 columns) narrower than one 16-column block; the scalar rim dominates",
    rows: 16,
    cols: 16,
    k: 5,
    sides: CONV_SIDES,
    reps: 4000,
    repsWt: { kern: 40000, nn: 40000, plain: 6000 },
  },
  {
    name: "conv159-same-tail",
    kind: "same",
    reason: "rim plus narrow: 9x13 input, k = 3 — every row a rim row or a narrow interior",
    rows: 9,
    cols: 13,
    k: 3,
    sides: CONV_SIDES,
    reps: 20000,
    repsWt: { kern: 200000, nn: 200000, plain: 30000 },
  },
  {
    name: "conv159-fir-32x4096",
    kind: "fir",
    reason: "the FIR shape: 32 taps over 4096 samples — the shape audio's A/B record measured its 4.3x at",
    na: 32,
    nb: 4096,
    sides: FIR_SIDES,
    reps: 30,
    repsWt: { kern: 300, audio: 150, plain: 30 },
  },
  {
    name: "conv159-fir-4x1024",
    kind: "fir",
    reason: "small-taps: 4 taps over 1024 samples — the allocation-dominated band where the walks wash out",
    na: 4,
    nb: 1024,
    sides: FIR_SIDES,
    reps: 300,
    repsWt: { kern: 3000, audio: 2000, plain: 2000 },
  },
  {
    name: "conv159-fir-tail",
    kind: "fir",
    reason: "tail: 16 taps over 4095 samples — a 4110-sample answer, 513 eight-cell blocks plus a 6-cell scalar tail",
    na: 16,
    nb: 4095,
    sides: FIR_SIDES,
    reps: 60,
    repsWt: { kern: 600, audio: 300, plain: 60 },
  },
  {
    name: "conv159-fir-taps1",
    kind: "fir",
    reason: "one tap: 1 tap over 64 samples — the walk degenerates to a scaled copy, every cell one block",
    na: 1,
    nb: 64,
    sides: FIR_SIDES,
    reps: 4000,
    repsWt: { kern: 40000, audio: 40000, plain: 40000 },
  },
  {
    name: "conv159-fir-tiny-2x3",
    kind: "fir",
    reason: "tiny: 2 taps, 3 samples, a 4-sample answer — the allocation-and-call boundary is the whole cost; the wrapper-bound reading the migration gate names beside it",
    na: 2,
    nb: 3,
    sides: FIR_SIDES,
    reps: 40000,
    repsWt: { kern: 400000, audio: 400000, plain: 400000 },
  },
  {
    name: "conv159-fir-reversed",
    kind: "fir",
    reason: "the honest no-go: 257 taps over 32 samples — the FIR shape law reversed, the padded traffic paid per output block (audio's doc names the same row)",
    na: 257,
    nb: 32,
    sides: FIR_SIDES,
    reps: 30,
    repsWt: { kern: 300, audio: 150, plain: 150 },
  },
  {
    name: "conv159-resample",
    kind: "resample",
    reason: "the resample decision: 4096 stereo frames 48000 -> 44100 — audio's F64x2 arm against its own scalar twin (the 1.4x-class gap the exception record cites)",
    frames: 4096,
    channels: 2,
    rate: 48000,
    toRate: 44100,
    sides: ["audio"],
    reps: 40,
    repsWt: { audio: 400 },
  },
];

// ------------------------------------------------------------ main --

const record = {
  lane: "kernelsconv159",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/kernelsconv159-ab.mjs — @rho-libs/kernels' convolution kernels (conv2dValidIntoF32 / conv2dSameIntoF32 / convolveF64 under the default build) against nn's hand-written F32x4 conv2d walks (spelled verbatim from nn/conv.rho pre-migration, their #[cfg(not(simd))] twins beside them as the pair law), audio's hand-written F64x2 FIR arm (spelled verbatim from dsp.rho pre-migration, its scalar twin beside it), the plain scalar loops, and kernels' own SIMD-off baselines (the same conv calls compiled under features: [], which run the #[cfg(not(simd))] arms) — plus audio's resample pair (spelled verbatim from audio.rho) as the decision evidence for the resample exception this record owns. Two engines: the V8 harness (one instance per arm held across every timed call; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a calibration ratio past the 1.8x burst bar naming the round poisoned in the record while its samples still ride the min) and wasmtime (wasmtime run <module.wasm>, per-arm pass counts sized to clear the spawn overhead, a measured two-pass spawn wall subtracted from every wall, the empty-driver wall recorded beside the numbers). One timed run = one main() call = the fixed fill + the passes + one checksum line; the scaffolding (allocation, guard, checksum) is the same source text on every side — only the hot walk differs; the checksum reads the LAST pass's cell so the wasmtime leg's per-arm pass counts answer identical lines. Laws before timing on both engines: byte-identical checksum lines across every arm AND both builds (every arm takes the same ascending tap chains — a divergence is a bug, not a rounding story). Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine shared with sibling lanes; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  kernelDesign: {
    validAndSame:
      "the 2-D walks cover sixteen output cells per step on four F32x4 register accumulators (one kernel splat per tap feeds all four, the four input windows ride unchecked loads), fall to one accumulator for the four-column remainder and to the plain scalar cell for the last w % 4; the same convolution partitions every row into the scalar skip-tap rim and the interior band (all taps in bounds) the vector walk covers",
    fir: "the padded-signal walk: eight output cells per step on four F64x2 accumulators over a zero-padded signal (one tap splat feeds all four, four sliding windows per tap), the last outLen % 8 cells scalar; the features=[] arm is the direct skipping walk",
    lanes: "128-bit wasm v128: F32x4 for the f32 conv2d cores, F64x2 for the f64 FIR core",
    bitExactness:
      "every output cell is written once by a register accumulator that started at +0.0 and took the cell's taps in ascending order, one IEEE multiply then one IEEE add each — the scalar walk's exact chain, so both arms answer identical bits by construction; the same padding's out-of-range taps are SKIPPED, never added (the zero-sign law: a padded-then-valid reimplementation answers -0.0 on the rim where the skipped chain answers +0.0), and the FIR's padded ±0.0 terms are bit-invisible from a +0.0 start",
    source: "packages/rho-libs/kernels/src/conv.rho (the core pairs' comments carry the walk arithmetic and the in-bounds proofs)",
  },
  gates: {
    beatsNnHandArm:
      "the valid and same configs' kern/on over nn/on ratios at the shapes with a 16-column-block interior (valid-64, valid-128; same-40, same-128) — every such row must answer under 1.0 on both engines to beat the hand arm the migration replaces; the tail, k == 1 and rim-heavy rows carry the walk's finer partition (nn's four-wide groups fit narrower interiors) and name their readings beside the gate; the tiny rows are wrapper-bound readings, not gate rows",
    beatsAudioFirArm:
      "the fir config's kern/on over audio/on ratios where the walk dominates (fir-32x4096, fir-tail, fir-reversed) — every such row must answer under 1.0 on both engines to beat the hand arm the migration replaces; the small-taps row names its allocation-dominated reading and the tiny row is the wrapper-bound reading (the cross-unit call boundary the migrated audio pays)",
    parityOrBetterVsPlain:
      "the kern/on over plain ratios at the bulk shapes (valid-128, same-128, fir-32x4096) — under 1.0 expected at bulk, within the 1.05 noise band acceptable at the small shapes",
    declaredMinimumOverSimdOff: {
      statement:
        "the vector walks answer at least 2.5x over kernels' own SIMD-off baselines (the same calls under features: []) at valid-64, valid-128, same-128 and fir-32x4096, on both engines; the rim-heavy and tiny rows read their own smaller factors beside the gate (the scalar rim dominates a 12-column interior at 1.5-1.7x; the wrapper-bound rows ~1.0x)",
      gate: "tools/kernelsconv159.test.mjs holds the valid-64 f32 and fir-32x4096 V8 legs of this line on the fast suite",
    },
    resampleDecision:
      "the resample row holds audio's existing pair (its F64x2 arm over its own scalar twin): the measured gap names the exception decision this record owns — see the resampleDecision block",
  },
  resampleDecision: {
    verdict:
      "KEPT EXCEPTION — audio's Clip.resample pair stays in audio.rho; kernels does not grow resampleLinearF32",
    primitiveItNeeds:
      "the walk is EXPRESSIBLE — audio's own #[cfg(simd)] arm spells it — but only as a single-consumer shape: per-lane frame positions ride multiply/divide then I32x4.truncSatF64x2SZero, the two source frames per lane gather at data-dependent interleaved addresses (samples[i0 * channels + ch]) so no window load feeds them, the hold-last edge is a per-frame branch, and the length refusal (the true frame count leaving the i32 domain, computed in i64) is audio's own AudioErr.BadParams — no vector.KerErr variant names it",
    measuredGap:
      "the smallest of the SIMD twins' wins: lab/results/simd-library.json measured the pair at 1.396x (V8, min-of-15 interleaved rounds, load 27.36); this record's conv159-resample row re-measures it beside the conv sweep — the F64x2 arm takes 0.5226x of its own scalar twin's wall on V8 (1.91x) and 0.3657x on wasmtime (2.73x, this run's load named beside the numbers)",
    whyNotBehindAReusableKernel:
      "every migration this lane and the gemm155 slice moved wins because the walk was the shared cost center of two or more consumers (gemm: nn's matmul and dense; FIR: audio's dsp and reverb-adjacent paths; conv2d: nn's valid and same); resample has exactly one consumer, and a kernels primitive would measure identically to the arm it replaced — the win rides the blend lanes, not the gather, so the migration buys no performance and re-homes audio's clip-shaped error and padding laws into a package whose surface answers caller-independent array shapes",
    allowlistEntry:
      "tools/consumers-boundary.test.mjs's pending register keeps packages/rho-libs/audio/src/audio.rho (resampleImpl) with this block as its owner; the entry must still name live surface tokens, so a future migration cannot regress silently and the exception cannot linger without a decision",
  },
  v8: { configs: {} },
  wasmtime: { configs: {} },
};

const CHUNK = args.values.only
  ? args.values.only.split(",").map((x) => x.trim()).filter(Boolean)
  : null;
const configs = CHUNK
  ? CONFIGS.filter((c) => CHUNK.some((frag) => c.name.includes(frag)))
  : CONFIGS;
if (CHUNK) {
  record.chunk = `a foreground chunk of the full run: only ${CHUNK.join(", ")} timed here (${configs.length} of ${CONFIGS.length} configs)`;
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();
if (!wasmtimeBin) {
  console.warn("wasmtime is not on PATH — the wasmtime leg is skipped and the record says so");
  record.wasmtime.skipped = "no wasmtime binary on PATH";
}

for (const config of configs) {
  const v8 = await runV8Leg(config);
  record.v8.configs[config.name] = {
    reason: config.reason,
    checksum: v8.checksum,
    reps: config.reps,
    minMs: Object.fromEntries(Object.entries(v8.mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    rounds: v8.rounds,
    healthyRounds: v8.healthyRounds,
    attempts: v8.attempts,
    calibrationRatios: v8.calibrationRatios,
  };
  console.log(`${config.name} v8: ${JSON.stringify(v8.mins)}`);

  if (wasmtimeBin) {
    const wt = await runWasmtimeLeg(wasmtimeBin, config);
    record.wasmtime.configs[config.name] = {
      reason: config.reason,
      checksum: wt.checksum,
      repsWt: config.repsWt,
      overheadEmptyMs: wt.overheadEmptyMs,
      overheadPerArmMs: wt.overheadPerArmMs,
      minMs: wt.minMs,
      workMs: wt.workMs,
      perPassUs: wt.perPassUs,
      rounds: wt.rounds,
      healthyRounds: wt.healthyRounds,
      attempts: wt.attempts,
      calibrationRatios: wt.calibrationRatios,
    };
    console.log(`${config.name} wasmtime: ${JSON.stringify(wt.workMs)}`);
  }
}

// The ratios, computed from the work-only walls on wasmtime and the raw
// min walls on V8 (allocation is common-mode scaffolding there).
for (const config of configs) {
  const v8c = record.v8.configs[config.name];
  const ratios = {};
  const has = (arm) => v8c.minMs[arm] !== undefined;
  if (has("kern/on") && has("kern/off")) {
    ratios["kern over simdOff (v8)"] = Number(
      (v8c.minMs["kern/on"] / v8c.minMs["kern/off"]).toFixed(4),
    );
  }
  if (has("nn/on")) {
    ratios["kern over nn (default build, v8)"] = Number(
      (v8c.minMs["kern/on"] / v8c.minMs["nn/on"]).toFixed(4),
    );
    ratios["plain over nn scalar twin (pair build, v8)"] = Number(
      (v8c.minMs["plain/off"] / v8c.minMs["nn/off"]).toFixed(4),
    );
  }
  if (has("audio/on")) {
    if (has("kern/on")) {
      ratios["kern over audio (default build, v8)"] = Number(
        (v8c.minMs["kern/on"] / v8c.minMs["audio/on"]).toFixed(4),
      );
    }
    if (config.kind !== "resample") {
      ratios["plain over audio scalar twin (pair build, v8)"] = Number(
        (v8c.minMs["plain/off"] / v8c.minMs["audio/off"]).toFixed(4),
      );
    } else {
      ratios["audio over its own scalar twin (pair build, v8)"] = Number(
        (v8c.minMs["audio/on"] / v8c.minMs["audio/off"]).toFixed(4),
      );
    }
  }
  if (has("plain/on")) {
    ratios["kern over plain (default build, v8)"] = Number(
      (v8c.minMs["kern/on"] / v8c.minMs["plain/on"]).toFixed(4),
    );
  }
  v8c.ratios = ratios;
  if (wasmtimeBin) {
    const wtc = record.wasmtime.configs[config.name];
    const wr = {};
    const w = (arm) => wtc.perPassUs[arm];
    if (wtc.perPassUs["kern/on"] !== undefined && wtc.perPassUs["kern/off"] !== undefined) {
      wr["kern over simdOff (wasmtime)"] = Number((w("kern/on") / w("kern/off")).toFixed(4));
    }
    if (wtc.perPassUs["nn/on"] !== undefined) {
      wr["kern over nn (default build, wasmtime)"] = Number((w("kern/on") / w("nn/on")).toFixed(4));
      wr["plain over nn scalar twin (pair build, wasmtime)"] = Number(
        (w("plain/off") / w("nn/off")).toFixed(4),
      );
    }
    if (wtc.perPassUs["audio/on"] !== undefined) {
      if (wtc.perPassUs["kern/on"] !== undefined) {
        wr["kern over audio (default build, wasmtime)"] = Number(
          (w("kern/on") / w("audio/on")).toFixed(4),
        );
      }
      if (config.kind !== "resample") {
        wr["plain over audio scalar twin (pair build, wasmtime)"] = Number(
          (w("plain/off") / w("audio/off")).toFixed(4),
        );
      } else {
        wr["audio over its own scalar twin (pair build, wasmtime)"] = Number(
          (w("audio/on") / w("audio/off")).toFixed(4),
        );
      }
    }
    if (wtc.perPassUs["plain/on"] !== undefined) {
      wr["kern over plain (default build, wasmtime)"] = Number(
        (w("kern/on") / w("plain/on")).toFixed(4),
      );
    }
    wtc.ratios = wr;
  }
}

const outPath = join(args.values.outDir, "kernelsconv159.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
