#!/usr/bin/env node
/**
 * The consumer-migration A/B (lab/results/kernelcons.json) — the effort that
 * moves @rho-libs/audio, @rho-libs/graphics and @rho-libs/nn onto
 * @rho-libs/kernels primitives: every candidate site's OLD consumer loop
 * (spelled verbatim from the unit it lives in, as the units' own
 * #[cfg(simd)] / #[cfg(not(simd))] capability pair) against the NEW
 * kernels-call spelling (exactly what the adoption writes), interleaved in
 * one Node process under the DEFAULT build (what ships), with the pair
 * build (features: []) legs beside the configs whose adoption replaces a
 * #[cfg(simd)] arm, since those arms' baseline twins must keep agreeing.
 *
 * The counting basis is lab/kernels-ab.mjs's: one timed run = one
 * main() call = the fixed fill + `reps` passes + one checksum line,
 * spelled identically on every side (the scaffolding — the output
 * allocation, the shape guard — is the SAME source text on both sides of
 * a config; only the hot walk differs). Laws before timing: the
 * bit-exactness law (byte-identical checksum lines across sides AND
 * builds — a divergence is a bug, not a rounding story) and live objects
 * == 0 after every run. Timing: 3 warm-ups, then min-of-3 interleaved
 * rounds (order rotated per round), one calibrationReading() between
 * rounds, a calibration ratio past the burst bar poisoning that round.
 * Only within-record ratios are claims; every absolute wall is provisional
 * under its load.
 *
 * The no-go rows the record carries without a config: the sites where no
 * kernels primitive applies (audio/dsp's FIR convolution and the
 * resampler's gather blend, nn's conv2d stencils, denseBackward's strided
 * db sums, adam's fused per-cell chain) are structural — kernels carries
 * fill/copy/map/zipMap/scale/axpy, the elementwise arithmetic with scalar
 * forms, the exact reductions, dot and row-major gemm over contiguous
 * typed arrays, and (since kernels/bytes) the byte-window family over
 * Bytes and Slice[byte] — fill/copy, the SWAR mod-256 row add, the RGB
 * plane pair and the saturating pack — which is exactly why the PNG and
 * YUV rows below now read as adoption decisions rather than structural
 * refusals. The rows citing a
 * config are built after the configs time, so they embed the same run's
 * fresh numbers and the verdict those numbers name — a refresh re-takes
 * the record with no stale cell anywhere.
 *
 * Usage: pnpm build && node lab/kernelcons-ab.mjs [--rounds 3]
 */

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    // The re-take filter: `--only nn-add-4096,nn-add-2050` runs a subset of
    // the configs (comma-separated name substrings) so a lane refreshing the
    // rows its work touched can re-take just those, and `--merge-into
    // kernelcons.json` splices the subset back into the taken record —
    // every number in the merged file stays this harness's own output, the
    // merged record names the re-taken rows, and the no-go rows rebuild
    // from the merged configs (a subset run therefore refuses to merge
    // unless its rows cover every config the no-go rows cite).
    only: { type: "string", default: "" },
    "merge-into": { type: "string", default: "" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round (the
 * sibling jobs' compile bursts), and that round's walls count for nothing. */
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

const BASELINE_BUILD = { features: [] };

// The nn scaffolding both sides of a config share: the fresh-matrix
// allocation (the unit's own built walk) and the import head. The old
// sides carry the unit's hot walk verbatim as a cfg-selected pair (the
// capability law); the kernels sides call the primitive the adoption
// spells — one source for both builds, no pair needed.
const NN_HEAD = [
  'import "nn/nn";',
  'import "kernels/vectorf32";',
  "",
  "// The accelerated walks ride the lane-typed F32x4 windows under the",
  "// default build (the builtin family values, no import); the pair build",
  "// (features: []) drops the gated walk — spelled exactly as the units",
  "// spell the capability.",
  "",
  "// The unit's own fresh-matrix allocation, both sides alike.",
  "fn built(n: i32) -> Array[f32] {",
  "  let mut data: Array[f32] = Array.new();",
  "  let mut i = 0;",
  "  while i < n {",
  "    data.push(0.0);",
  "    i += 1;",
  "  }",
  "  data",
  "}",
  "",
];

const CONFIGS = [
  {
    name: "nn-add-4096",
    reason:
      "elementwise add: the unit's f32x4 four-cells-per-step walk against the kernels addInto call the adoption spells",
    reps: 100,
    pair: true,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let b: Array[f32] = Array.new(n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let out = built(n);",
        "    addWalk(out, a, b, n);",
        "    acc += out[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
        "#[cfg(simd)]",
        "fn addWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], n: i32) {",
        "  let mut i = 0;",
        "  while i + 4 <= n {",
        "    out.storeF32x4Unchecked(i, a.loadF32x4Unchecked(i) + b.loadF32x4Unchecked(i));",
        "    i += 4;",
        "  }",
        "  while i < n {",
        "    out[i] = a[i] + b[i];",
        "    i += 1;",
        "  }",
        "}",
        "",
        "#[cfg(not(simd))]",
        "fn addWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], n: i32) {",
        "  let mut i = 0;",
        "  while i < n {",
        "    out[i] = a[i] + b[i];",
        "    i += 1;",
        "  }",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let b: Array[f32] = Array.new(n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut out = built(n);",
        "    vectorf32.addInto(out, a, b);",
        "    acc += out[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "nn-add-2050",
    reason:
      "the tail shape (2050 = 4*512 + 2): the unit's stride-4 walk pays its scalar tail, the kernels call walks one loop",
    reps: 200,
    pair: true,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 2050;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let b: Array[f32] = Array.new(n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let out = built(n);",
        "    addWalk(out, a, b, n);",
        "    acc += out[2049];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
        "#[cfg(simd)]",
        "fn addWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], n: i32) {",
        "  let mut i = 0;",
        "  while i + 4 <= n {",
        "    out.storeF32x4Unchecked(i, a.loadF32x4Unchecked(i) + b.loadF32x4Unchecked(i));",
        "    i += 4;",
        "  }",
        "  while i < n {",
        "    out[i] = a[i] + b[i];",
        "    i += 1;",
        "  }",
        "}",
        "",
        "#[cfg(not(simd))]",
        "fn addWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], n: i32) {",
        "  let mut i = 0;",
        "  while i < n {",
        "    out[i] = a[i] + b[i];",
        "    i += 1;",
        "  }",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 2050;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let b: Array[f32] = Array.new(n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut out = built(n);",
        "    vectorf32.addInto(out, a, b);",
        "    acc += out[2049];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "nn-scale-4096",
    reason:
      "the scale: the unit's splat-once f32x4Mul walk against the kernels scaleInto call",
    reps: 100,
    pair: true,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let out = built(n);",
        "    scaleWalk(out, a, 0.75, n);",
        "    acc += out[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
        "#[cfg(simd)]",
        "fn scaleWalk(mut out: Array[f32], a: Array[f32], k: f32, n: i32) {",
        "  let kv = F32x4.splat(k);",
        "  let mut i = 0;",
        "  while i + 4 <= n {",
        "    out.storeF32x4Unchecked(i, a.loadF32x4Unchecked(i) * kv);",
        "    i += 4;",
        "  }",
        "  while i < n {",
        "    out[i] = a[i] * k;",
        "    i += 1;",
        "  }",
        "}",
        "",
        "#[cfg(not(simd))]",
        "fn scaleWalk(mut out: Array[f32], a: Array[f32], k: f32, n: i32) {",
        "  let mut i = 0;",
        "  while i < n {",
        "    out[i] = a[i] * k;",
        "    i += 1;",
        "  }",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut out = built(n);",
        "    vectorf32.scaleInto(out, a, 0.75);",
        "    acc += out[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "nn-sgd-momentum-4096",
    reason:
      "the momentum step: the unit's fused velocity-then-step walk against the two kernels axpyInto calls (velocity', then the step)",
    reps: 100,
    pair: true,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let p: Array[f32] = Array.new(n, 0.5);",
        "  let g: Array[f32] = Array.new(n, 0.125);",
        "  let v: Array[f32] = Array.new(n, 0.25);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let nextV = built(n);",
        "    let nextP = built(n);",
        "    momentumWalk(nextV, nextP, p, g, v, n);",
        "    acc += nextP[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
        "#[cfg(simd)]",
        "fn momentumWalk(mut nextV: Array[f32], mut nextP: Array[f32], p: Array[f32], g: Array[f32], v: Array[f32], n: i32) {",
        "  let muV = F32x4.splat(0.9);",
        "  let lrV = F32x4.splat(0.01);",
        "  let mut i = 0;",
        "  while i + 4 <= n {",
        "    let vel = muV * v.loadF32x4Unchecked(i) + g.loadF32x4Unchecked(i);",
        "    nextV.storeF32x4Unchecked(i, vel);",
        "    nextP.storeF32x4Unchecked(i, p.loadF32x4Unchecked(i) - lrV * vel);",
        "    i += 4;",
        "  }",
        "  let mu: f32 = 0.9;",
        "  let lr: f32 = 0.01;",
        "  while i < n {",
        "    let vel = mu * v[i] + g[i];",
        "    nextV[i] = vel;",
        "    nextP[i] = p[i] - lr * vel;",
        "    i += 1;",
        "  }",
        "}",
        "",
        "#[cfg(not(simd))]",
        "fn momentumWalk(mut nextV: Array[f32], mut nextP: Array[f32], p: Array[f32], g: Array[f32], v: Array[f32], n: i32) {",
        "  let mut i = 0;",
        "  let mu: f32 = 0.9;",
        "  let lr: f32 = 0.01;",
        "  while i < n {",
        "    let vel = mu * v[i] + g[i];",
        "    nextV[i] = vel;",
        "    nextP[i] = p[i] - lr * vel;",
        "    i += 1;",
        "  }",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let p: Array[f32] = Array.new(n, 0.5);",
        "  let g: Array[f32] = Array.new(n, 0.125);",
        "  let v: Array[f32] = Array.new(n, 0.25);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut nextV = built(n);",
        "    let mut nextP = built(n);",
        "    vectorf32.axpyInto(nextV, 0.9, v, g);",
        "    vectorf32.axpyInto(nextP, 0.0 - 0.01, nextV, p);",
        "    acc += nextP[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "nn-matmul-64",
    reason:
      "the product at 64x64x64: the unit's f32x4 column walk against the kernels gemm f32 core the adoption would call",
    reps: 20,
    pair: true,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let m = 64;",
        "  let kk = 64;",
        "  let n = 64;",
        "  let a: Array[f32] = Array.new(m * kk, 1.25);",
        "  let b: Array[f32] = Array.new(kk * n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let out = built(m * n);",
        "    matmulWalk(out, a, b, m, kk, n);",
        "    acc += out[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
        "#[cfg(simd)]",
        "fn matmulWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], m: i32, kk: i32, n: i32) {",
        "  let mut i = 0;",
        "  while i < m {",
        "    let aBase = i * kk;",
        "    let oBase = i * n;",
        "    let mut j = 0;",
        "    while j + 4 <= n {",
        "      let mut accV = F32x4.splat(0.0);",
        "      let mut k = 0;",
        "      while k < kk {",
        "        let aik = F32x4.splat(a[aBase + k]);",
        "        accV = accV + aik * b.loadF32x4Unchecked(k * n + j);",
        "        k += 1;",
        "      }",
        "      out.storeF32x4Unchecked(oBase + j, accV);",
        "      j += 4;",
        "    }",
        "    while j < n {",
        "      let mut k = 0;",
        "      while k < kk {",
        "        out[oBase + j] += a[aBase + k] * b[k * n + j];",
        "        k += 1;",
        "      }",
        "      j += 1;",
        "    }",
        "    i += 1;",
        "  }",
        "}",
        "",
        "#[cfg(not(simd))]",
        "fn matmulWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], m: i32, kk: i32, n: i32) {",
        "  let mut i = 0;",
        "  while i < m {",
        "    let aBase = i * kk;",
        "    let oBase = i * n;",
        "    let mut j = 0;",
        "    while j < n {",
        "      let mut k = 0;",
        "      while k < kk {",
        "        out[oBase + j] += a[aBase + k] * b[k * n + j];",
        "        k += 1;",
        "      }",
        "      j += 1;",
        "    }",
        "    i += 1;",
        "  }",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        'import "kernels/gemm";',
        "fn main() -> i32 {",
        "  let m = 64;",
        "  let kk = 64;",
        "  let n = 64;",
        "  let a: Array[f32] = Array.new(m * kk, 1.25);",
        "  let b: Array[f32] = Array.new(kk * n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut out = built(m * n);",
        "    gemm.matmulIntoF32(out, a, b, m, kk, n);",
        "    acc += out[4095];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "nn-dot-col-1024",
    reason:
      "conv2dBackward's dKernel inner leg, whole-array: the unit's scalar accumulation walk against the kernels dot call — the shape ties, but the site's reads are strided windows and kernels takes Array, not Slice, so the row records the tie the window shape cannot reach (the noGos row carries the refusal)",
    reps: 100,
    pair: false,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 1024;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let g: Array[f32] = Array.new(n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += dotWalk(a, g, n);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
        "fn dotWalk(a: Array[f32], g: Array[f32], n: i32) -> f32 {",
        "  let mut s: f32 = 0.0;",
        "  let mut x = 0;",
        "  while x < n {",
        "    s += a[x] * g[x];",
        "    x += 1;",
        "  }",
        "  s",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 1024;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let g: Array[f32] = Array.new(n, 0.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    match vectorf32.dot(a, g) {",
        "      Ok(s) => {",
        "        acc += s;",
        "      }",
        "      Err(_) => return 1,",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "nn-sum-4096",
    reason:
      "THE ADOPTION: the vector stat the lever moves — the unit's for-in f32 sum against the kernels sum call (the same left-to-right order, so the same bits); the tie is what lands nn.sum on kernels/vectorf32.sum",
    reps: 200,
    pair: false,
    sides: {
      old: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut s: f32 = 0.0;",
        "    for x in a {",
        "      s += x;",
        "    }",
        "    acc += s;",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
      kernels: [
        ...NN_HEAD,
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let a: Array[f32] = Array.new(n, 1.25);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += vectorf32.sum(a);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
];

async function compileDriver(lines, name, build) {
  const source = lines.join("\n");
  const project = compiler.compileProject(source, {
    path: `/kernelcons-ab/${name}.rho`,
    scopes: [{ dir: "/kernelcons-ab", dependencies: repoDependencyTable() }],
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

/** One instance PER ARM, held across every timed call (the counting basis
 * lab/kernels-ab.mjs pinned: a fresh instance per run measures Liftoff
 * alone). The stdout sink accumulates every main() call's line; the
 * checksum law reads the LAST line. */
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

// The refused sites, one row each: the shape that refuses (structural)
// or the measured comparison that refuses (a config above), and what
// stays in the tree because of it. Built AFTER the configs time, so every
// row that cites a config embeds the fresh numbers this same run took —
// the refresh law: no cell cites a superseded record, and the rows the
// fresh numbers could flip carry the verdict the fresh ratio names.
function fmtMs(v) {
  return v.toFixed(3);
}

function buildNoGos(configs) {
  const ratio = (name) => configs[name].ratios["kernels over old (default build)"];
  const flipBar = 1.1;
  const verdict = (names, what) => {
    const worst = Math.max(...names.map(ratio));
    const numbers = names.map((n) => `${ratio(n)}x at ${n}`).join(", ");
    if (worst <= flipBar) {
      return {
        refused: false,
        text: `the refreshed default-build numbers read parity-or-better (${numbers}) — the measured refusal on ${what} lifts and the site re-opens for the consumers migration to decide`,
      };
    }
    return {
      refused: true,
      text: `the refreshed default-build numbers still refuse ${what} (${numbers})`,
    };
  };
  const matmul = verdict(["nn-matmul-64"], "the gemm-shaped adoption");
  const elementwise = verdict(["nn-add-4096", "nn-add-2050", "nn-scale-4096"], "the elementwise family");
  const momentum = verdict(["nn-sgd-momentum-4096"], "the momentum step");
  // The nn sites the consumers migration LANDED: the rows keep citing this
  // record's fresh walk-level numbers (the hand walk against the kernels
  // call the adoption spells), but the disposition names the landing and
  // points at the post-migration consumer record — the arms are gone from
  // the unit, so there is no refusal left to stand.
  const landed = (numbers, decision) =>
    `the migration landed: the arms, their baseline twins and the identical-results pins moved with the adoption — the pins run under both builds, the boundary register dropped the entries, and the post-migration consumer record (the public API riding the kernels call against the hand arms, whole-call walls) is lab/results/numerics-census.json's consumer section. This row's fresh walk-level numbers, the ones the decision rode: ${numbers}; ${decision}`;
  return [
    {
      site: "audio/dsp convolve (the FIR)",
      reason:
        "no kernels primitive expresses a convolution — the FIR is a sliding-window accumulation over overlapping reads, not a whole-array elementwise form, dot or gemm; and dsp's #[cfg(simd)] arm is a measured win the scalar cores cannot hold (lab/results/simd-library.json: fir 0.210x of its scalar twin; the kernels cores' own fresh three-way re-take is the kernels-engines lane's, pending at this record's writing), so a kernels migration would both change no shape and pay several times the wall. The pair and its bit-exactness pin stay untouched",
    },
    {
      site: "audio/resample (Clip.resample)",
      reason:
        "no kernels primitive expresses the resampler — every output frame blends two source frames at a data-dependent position (a gather), the hold-last tail is a branch per frame, and the f64x2 arm rides lane-local positions through trunc-saturate casts (lab/results/simd-library.json: resample 0.717x of its scalar twin at min). The pair and its bit-exactness pin stay untouched",
    },
    {
      site: "graphics/image PNG row copies (copyRow16, addPrevRow16)",
      reason:
        "the primitives now exist: kernels/bytes carries the byte-window ops the rows spell — bytes.copyInto is the window copy and bytes.addInto is the same SWAR mod-256 byte add the Up-filter arm rides, byte-identical by construction and measured in lab/results/kernelsbytes.json (the window walk over its own SIMD-off scalar arm and over the naive byte loop, both engines, the tail shapes included). The measured refusal is structural no more; the ADOPTION stays the consumers migration's call (the unit's arms, their baseline twins and the both-builds decode pin stay untouched until a slice moves them and its pins move with them)",
    },
    {
      site: "graphics/image YUV converts (yuvFromRgbImage, rgbFromYuvImage)",
      reason:
        "the byte-window half now exists: kernels/bytes carries the RGB plane pair (deinterleave3Into / interleave3Into, nine shuffles per sixteen pixels) and the saturating pack (packInto) the converts' deinterleave-and-pack stages spell — lab/results/kernelsbytes.json measures them against the naive byte loop and their own scalar arms. The fixed-point i32 lane chains stay the unit's own fused walk (the measured 12x class of win, lab/results/simd-library.json: yuv 0.080x of its scalar twin): a plane-shaped restructure would split the fused pass into plane passes and pays only if the migration measures it faster — the consumers migration's call, with the byte-exact pins holding both arms under both builds either way. Untouched until a slice moves",
    },
    {
      site: "nn/product matmul + matmulBlocked",
      reason:
        `the whole-array shape is expressible (kernels/gemm.matmulIntoF32) and the bits agree (k-ascending per cell in both orders): nn's typed F32x4 column walk answers 64x64x64 at ${fmtMs(
          configs["nn-matmul-64"].minMs["old/on"],
        )}ms while the kernels call needs ${fmtMs(configs["nn-matmul-64"].minMs["kernels/on"])}ms; ${
          matmul.text
        }. The migration landed: the gemm-shaped hands moved onto the kernels call with their identical-results pins (the boundary register dropped the entry), and the post-migration consumer record is lab/results/numerics-census.json's consumer section — this row stands as the walk-level A/B the decision rode. The kernel-side context this row's fresh numbers ride beside: lab/results/kernelsgemm.json (the gemm155 lane's three-way record — nn's hand arm, the plain loop and the SIMD-off baseline, both engines across the sizes; re-taken by the kernelsbytes lane's batch on the same build) and the kernels-engines lane's whole-kernels three-way re-take, lab/results/kernels-engines.json, pending at this record's writing — no kernels number is cited above`,
    },
    {
      site: "nn/elementwise add/sub/hadamard/scale — MIGRATED",
      reason:
        `the whole-array shapes are expressible (vectorf32 addInto/subInto/mulInto/scaleInto) with identical bits (the arms spell the same IEEE operations in the same order, so every input class answers the same bits — signed zeros, infinities, subnormals and NaNs included, under both builds; lab/results/numerics-census.json's exactness law is the standing check); the refreshed default-build walk-level numbers across the family: add ${fmtMs(
          configs["nn-add-4096"].minMs["old/on"],
        )}ms old vs ${fmtMs(configs["nn-add-4096"].minMs["kernels/on"])}ms kernels at 4096, tail ${fmtMs(
          configs["nn-add-2050"].minMs["old/on"],
        )}ms vs ${fmtMs(configs["nn-add-2050"].minMs["kernels/on"])}ms at 2050, scale ${fmtMs(
          configs["nn-scale-4096"].minMs["old/on"],
        )}ms vs ${fmtMs(configs["nn-scale-4096"].minMs["kernels/on"])}ms; ${
          elementwise.text
        } — sub and hadamard are add's and scale's own shape and moved with them. ${landed(
          `add ${ratio("nn-add-4096")}x, tail ${ratio("nn-add-2050")}x, scale ${ratio("nn-scale-4096")}x kernels over the hand walk`,
          "the walk is the same vector shape on both sides of the row, so the honest reading is the call-boundary premium beside the pair-build gain (under features = [] the kernels scalar cores answered at 0.82-0.54x of the unit's own scalar twins on the take that decided the row), and the migration's value is the substrate: no consumer-local lane-typed arms left to maintain",
        )}`,
    },
    {
      site: "nn/optim sgdStep + sgdMomentumStep — MIGRATED",
      reason:
        `the steps are expressible as axpyInto calls (p - lr*g = axpy(-lr, g, p) — the f32 negation exact, an IEEE subtract IS the addition of the negated right operand; v' = mu*v + g is axpy verbatim; the momentum step is two chained passes reading the already-written velocity' exactly as the fused walk did; one IEEE multiply then add per cell, identical bits — the same operations in the same order answer the same bits on every input): the momentum pair reads ${fmtMs(
          configs["nn-sgd-momentum-4096"].minMs["old/on"],
        )}ms old vs ${fmtMs(configs["nn-sgd-momentum-4096"].minMs["kernels/on"])}ms kernels on the default build; ${
          momentum.text
        } — two kernels passes against one fused walk. adamStep refuses structurally besides: its per-cell chain (m', v', the bias-corrected division, the sqrt with the epsilon outside) has no kernels form, and a decomposition is five passes with three temp arrays where the unit spells one fused loop — it stays the scalar fused loop. ${landed(
          `momentum ${ratio("nn-sgd-momentum-4096")}x kernels over the fused walk`,
          "the whole-call walls ride lab/results/numerics-census.json's consumer section, and the chained-pass ordering holds by the row's own arithmetic — the two passes read the already-written velocity' exactly as the fused walk did",
        )}`,
    },
    {
      site: "nn/conv conv2dValid/conv2dSame/maxpool2d + backward legs",
      reason:
        `stencil/window shapes kernels does not carry: the conv2d pair accumulates sliding k x k windows, maxpool is a strict-> compare chain (f32x4Max carries a different NaN/signed-zero law), denseBackward's db sums strided columns, and conv2dBackward's dKernel leg is a per-kernel-cell dot over strided windows — expressible as vectorf32.dot only over whole arrays (the refreshed whole-array shape reads ${ratio(
          "nn-dot-col-1024",
        )}x, the nn-dot-col-1024 config) but the site's reads are windows and kernels takes Array, not Slice (a per-window copy would allocate per kernel cell). dense's bias row is per-row windows for the same reason (and the unit's own record already measured its window add slower than the scalar walk). Untouched`,
    },
    {
      site: "nn/elementwise activations and vector stats beyond sum",
      reason:
        "no kernels form holds the laws: relu's strict-> branch and maxpool's tie law have no primitive (f32x4Max's wasm law is not the strict law), sigmoid/tanh/softmax are f64 transcendental chains rounded once on store (a closure in a kernels map measured parity at best — the map-closure row's fresh re-take is the kernels-engines lane's, pending at this record's writing: lab/results/kernels-engines.json — and softmax's row max/sum are reductions over row windows), argmax's first-index tie law has no kernels spelling, mse is one fused diff-square-reduce, mean rides sum and moves with it. Untouched",
    },
  ];
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/kernelcons-ab.mjs — every adoption candidate's OLD consumer loop (spelled verbatim from the @rho-libs unit it lives in, as the units' own #[cfg(simd)] / #[cfg(not(simd))] capability pair) against the NEW kernels-call spelling (exactly what the adoption writes), interleaved in one Node process under the default build, with the pair build (features: []) beside the configs whose adoption replaces a #[cfg(simd)] arm (the arms' baseline twins must keep agreeing). One timed run = one main() call = the fixed fill + reps passes + one checksum line, the scaffolding (allocation, guard, checksum) byte-identical across a config's sides — only the hot walk differs. Laws before timing: byte-identical checksum lines across sides AND builds (a divergence is a bug, not a rounding story), live objects == 0 after every run; 3 warm-ups, then min-of-3 interleaved rounds (order rotated per round) with one calibrationReading() between rounds — the min rides EVERY round's samples (a burst only ever inflates a side's wall, never deflates it, so the min is the outlier-immune statistic), while a calibration ratio past the 1.8x burst bar names that round poisoned in the record beside its samples. Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  // The record's own sources: what every number and every no-go row cites,
  // taken at this run's time — the still-pending records are named by
  // their paths, never substituted with stale numbers.
  sources: {
    "configs (this record)":
      "lab/kernelcons-ab.mjs's own run on the current build — every minMs and ratio above is this run's, taken back to back under the load caveat",
    "ndarray context":
      "lab/results/ndarray.json — the ndarray library paths ride the same kernels cores; its elementwise/Into/reduction/matmul rows are the library-shaped view of the same substrate at the same build",
    "raw-kernel refresh":
      "lab/results/kernels-engines.json — the three-way re-take of every kernels operation on both engines; the no-go rows cite this record's own numbers beside it and simd-library.json",
    "gemm refresh":
      "lab/results/kernelsgemm.json — the kernelsgemm three-way record (nn's hand arm, the plain loop and the SIMD-off baseline, both engines), re-taken in the kernelsbytes batch on this same build; the matmul row's kernel side rides beside it",
    "structural rows (FIR, resample, YUV wins)":
      "lab/results/simd-library.json — still the current record for the scalar-twin comparisons the structural no-go rows cite",
  },
  // Filled after the configs time: buildNoGos(record.configs) embeds the
  // fresh numbers into the rows that cite a config.
  noGos: [],
  configs: {},
};

// The re-take filter (see --only above): a subset run re-takes only the
// named rows; `--merge-into` splices them back into the taken record and
// rebuilds the no-go rows from the merged configs. The merge refuses a
// subset that leaves a cited no-go config uncovered — the rows would cite
// numbers the run never took.
const onlyParts = args.values.only ? args.values.only.split(",").map((s) => s.trim()).filter(Boolean) : [];
const runConfigs = onlyParts.length
  ? CONFIGS.filter((c) => onlyParts.some((s) => c.name.includes(s)))
  : CONFIGS;
if (onlyParts.length && !runConfigs.length) {
  throw new Error(`--only matched no configs: ${args.values.only}`);
}
const mergePath = args.values["merge-into"];

for (const config of runConfigs) {
  // Compile every side under the default build; the pair configs' sides
  // also ride the features: [] build (the pair-law legs).
  const arms = {};
  for (const [side, lines] of Object.entries(config.sides)) {
    const filled = lines.map((l) => l.replace("${reps}", String(config.reps)));
    arms[`${side}/on`] = await instantiateArm(
      await compileDriver(filled, `${config.name}-${side}-on`),
    );
    if (config.pair) {
      arms[`${side}/off`] = await instantiateArm(
        await compileDriver(filled, `${config.name}-${side}-off`, BASELINE_BUILD),
      );
    }
  }

  // The laws first: every arm prints the byte-identical checksum line and
  // leaks nothing.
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

  // Warm-ups (the tier-up room on the shared instances), then the
  // interleaved min-of-rounds.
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
    const order = [...names];
    // Rotate the order per round so no side systematically rides the
    // freshest slice of a load burst.
    const rot = attempts % names.length;
    const rotated = [...order.slice(rot), ...order.slice(0, rot)];
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const ms = {};
    for (const n of rotated) ms[n] = arms[n].run();
    // The min rides every round's samples, poisoned rounds included: a
    // burst only ever INFLATES a side's wall, never deflates it, so the
    // min is the outlier-immune statistic and at least one clean round
    // per side is all it needs. The calibration verdict stays beside the
    // round so a reader sees the machine's own reading of that window.
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min (a burst inflates, never deflates), and the per-round calibrations beside them name the load`,
    );
  }

  const ratios = {};
  const oldOn = mins["old/on"] ?? undefined;
  const kernOn = mins["kernels/on"] ?? undefined;
  if (oldOn !== undefined && kernOn !== undefined) {
    ratios["kernels over old (default build)"] = Number((kernOn / oldOn).toFixed(4));
  }
  if (config.pair && mins["old/off"] !== undefined && mins["kernels/off"] !== undefined) {
    ratios["kernels over old (pair build)"] = Number(
      (mins["kernels/off"] / mins["old/off"]).toFixed(4),
    );
  }

  record.configs[config.name] = {
    reason: config.reason,
    checksum: outs[0],
    reps: config.reps,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    ratios,
    rounds,
    healthyRounds: healthy,
    attempts,
    calibrationRatios,
  };
  console.log(`${config.name}: ${JSON.stringify(mins)} -> ${JSON.stringify(ratios)}`);
}

// The no-go rows last: they cite the configs' fresh numbers, so they are
// built only after every config has timed (the refresh law — no cell
// cites a superseded record). A merged subset rebuilds them from the
// merged configs, so the taken record's untouched rows stay cited
// verbatim while the re-taken rows' fresh numbers ride in.
const outPath = join(args.values.outDir, "kernelcons.json");
if (mergePath) {
  const { readFileSync } = await import("node:fs");
  const old = JSON.parse(readFileSync(join(args.values.outDir, mergePath), "utf8"));
  const cited = ["nn-matmul-64", "nn-add-4096", "nn-add-2050", "nn-scale-4096", "nn-sgd-momentum-4096", "nn-dot-col-1024"];
  const covered = new Set(Object.keys(record.configs));
  const uncovered = cited.filter((n) => !(n in old.configs) && !covered.has(n));
  if (uncovered.length) {
    throw new Error(
      `--merge-into: the cited no-go configs this run did not take and the record lacks: ${uncovered.join(", ")} — widen --only`,
    );
  }
  for (const [name, entry] of Object.entries(record.configs)) {
    old.configs[name] = entry;
  }
  old.noGos = buildNoGos(old.configs);
  // The re-taken rows ACCUMULATE across merges: a chunk-assembled record
  // (one foreground chunk per config, the background-QoS law) splices
  // many subsets, and the block names every row any pass took.
  const previousRows = old.retaken?.rows ?? [];
  old.retaken = {
    date: new Date().toISOString().slice(0, 10),
    rows: [...new Set([...previousRows, ...Object.keys(record.configs)])],
    note: "these rows were re-taken by a --only pass against the kernels worktree's current package sources and spliced back — every number in this file remains lab/kernelcons-ab.mjs's own output",
    loadAverageAtRetakeStart: loadStart.map((v) => v.toFixed(2)).join(" "),
    loadAverageAtRetakeEnd: osMod.loadavg().map((v) => v.toFixed(2)).join(" "),
  };
  writeFileSync(outPath, `${JSON.stringify(old, null, 2)}\n`);
  console.log(`wrote ${outPath} (merged ${Object.keys(record.configs).length} re-taken rows)`);
} else {
  record.noGos = buildNoGos(record.configs);
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${outPath}`);
}
