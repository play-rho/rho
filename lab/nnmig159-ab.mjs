#!/usr/bin/env node
/**
 * The nn consumers-migration record (lab/results/nnmig159.json) — the
 * nnmig159 lane's consumer A/B: the MIGRATED paths (the real
 * @rho-libs/nn public API, whose bodies are calls into @rho-libs/kernels'
 * public cores since the migration) against the OLD hand arms they
 * replaced, spelled verbatim from the pre-migration unit sources (the
 * #[cfg(simd)] F32x4 walks and their #[cfg(not(simd))] scalar twins)
 * around the same public-call shape (shape checks, fresh-output
 * construction and call boundary inside the timed call).
 *
 * Two record halves share the counting basis:
 *
 *   - the matmul half (the `matmul*` configs): Matrix.matmul and
 *     Matrix.matmulBlocked against the pre-migration nn/product.rho
 *     pairs, on both engines;
 *   - the op half (the `ew-`/`opt-`/`bwd-` configs): the elementwise
 *     family, the two SGD steps and denseBackward against the
 *     pre-migration nn/elementwise.rho, nn/optim.rho and nn/backward.rho
 *     pairs. This is the post-migration shape the kernelcons nn rows
 *     anticipated: kernelcons.json's nn rows time the bare hand walk
 *     against the bare kernels call; these rows time the whole public
 *     call — nn's own wrapper (shape guards, fresh Matrix) plus the
 *     kernels call it now spells — against the whole pre-migration
 *     public call.
 *
 * The comparison is consumer-level BY DESIGN. Laws before timing on both
 * engines: byte-identical checksum lines across every arm AND both builds
 * (a divergence is a bug, not a rounding story) and zero live objects
 * after every V8 run. Timing: 3 warm-ups, then min-of-3 interleaved
 * rounds, order rotated per round, one calibrationReading() between
 * rounds, a calibration ratio past the 1.8x burst bar naming the round
 * poisoned in the record while its samples still ride the min. Only
 * within-record ratios are claims, every absolute wall is provisional
 * under its load.
 *
 * Usage: pnpm build && node lab/nnmig159-ab.mjs [--rounds 3]
 *   [--skip-wasmtime] [--only nnmig159-ew,nnmig159-opt]
 *   [--merge-into nnmig159.json]
 */

import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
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
    // The re-take filter: `--only ew,opt` runs a subset of the configs
    // (comma-separated name substrings) so a lane refreshing the rows its
    // work touched can re-take just those, and `--merge-into
    // nnmig159.json` splices the subset back into the taken record — every
    // number in the merged file stays this harness's own output and the
    // merged record names the re-taken rows.
    only: { type: "string", default: "" },
    "merge-into": { type: "string", default: "" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const WASMTIME_ROUNDS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round (the
 * sibling lanes' compile bursts), and that round's verdict counts for
 * nothing — its samples still ride the min. */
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

// The matmul half's scaffolding (unchanged from the record's first take):
// the fixed input fill and the checksum-of-the-last-pass shape (per-pass
// value, so the wasmtime leg's per-arm pass counts still answer
// byte-identical lines). The per-rep output allocation is NOT shared text
// — it is part of the measured public-call shape on each side.
const HEAD = [
  "${importLine}",
  "",
  "fn main() -> i32 {",
  "  let m = ${m};",
  "  let kk = ${kk};",
  "  let n = ${n};",
  "  let aData: Array[f32] = Array.new(m * kk, 1.25);",
  "  let bData: Array[f32] = Array.new(kk * n, 0.5);",
  // (the side's matrix-build block splices in here — see sourceFor)
  "  let mut acc: f32 = 0.0;",
  "  let mut r = 0;",
  "  while r < ${reps} {",
];

// main()'s remainder: the per-pass checksum (the LAST pass's last cell — a
// per-pass value, so per-arm pass counts answer identical lines), the loop
// close, and the print.
const TAIL = [
  "    r += 1;",
  "  }",
  '  println("${acc}");',
  "  0",
  "}",
  "",
];

// The migrated matmul side: the real public API. The matrices adopt their
// storage through nn.ofShape (the unit's own constructor law) and each pass
// calls the method the unit offers — every shape check, fresh-output
// allocation and the kernels gemm call boundary ride inside the timed call.
const MIGRATED_BUILD = [
  "  let a = match nn.ofShape(m, kk, aData) {",
  "    Ok(v) => v,",
  "    Err(_) => return 1,",
  "  };",
  "  let b = match nn.ofShape(kk, n, bData) {",
  "    Ok(v) => v,",
  "    Err(_) => return 1,",
  "  };",
];
const MIGRATED_CALL = [
  "    let out = match a.${method}(b) {",
  "      Ok(v) => v,",
  "      Err(_) => return 1,",
  "    };",
  "    acc = out.data[m * n - 1];",
];

// The hand matmul side: the pre-migration public-call shape. The matrices
// are the plain struct literal (the fields were public then and are public
// now), and the call is a local fn spelling the pre-migration pair
// VERBATIM — shape check, built(), the walk, the Matrix construction. The
// Matrix and NnErr names of the unit stand in as M and a plain Err code;
// the walk text is character-for-character the old arm's (renamed only).
const HAND_BUILD = [
  "  let a = M { rows: m, cols: kk, data: aData };",
  "  let b = M { rows: kk, cols: n, data: bData };",
];
const HAND_CALL = [
  "    let out = match ${handFn}(a, b) {",
  "      Ok(v) => v,",
  "      Err(_) => return 1,",
  "    };",
  "    acc = out.data[m * n - 1];",
];

// The pre-migration nn/product.rho matmulImpl pair, spelled verbatim
// (renamed handMatmul; Matrix -> M, built() -> local builtM, the Err
// twin -> a plain Err(1)).
const HAND_MATMUL = [
  "struct M {",
  "  rows: i32,",
  "  cols: i32,",
  "  data: Array[f32],",
  "}",
  "",
  "fn builtM(rows: i32, cols: i32) -> M {",
  "  let mut data: Array[f32] = Array.new();",
  "  let n = rows * cols;",
  "  let mut i = 0;",
  "  while i < n {",
  "    data.push(0.0);",
  "    i += 1;",
  "  }",
  "  M { rows: rows, cols: cols, data: data }",
  "}",
  "",
  "#[cfg(simd)]",
  "fn handMatmul(a: M, b: M) -> Result[M, i32] {",
  "  if a.cols != b.rows {",
  "    return Err(1);",
  "  }",
  "  let m = a.rows;",
  "  let kk = a.cols;",
  "  let n = b.cols;",
  "  let mut out = builtM(m, n);",
  "  let mut i = 0;",
  "  while i < m {",
  "    let aBase = i * kk;",
  "    let oBase = i * n;",
  "    let mut j = 0;",
  "    while j + 4 <= n {",
  "      let mut acc = F32x4.splat(0.0);",
  "      let mut k = 0;",
  "      while k < kk {",
  "        acc = acc + F32x4.splat(a.data[aBase + k]) * b.data.loadF32x4Unchecked(k * n + j);",
  "        k += 1;",
  "      }",
  "      out.data.storeF32x4Unchecked(oBase + j, acc);",
  "      j += 4;",
  "    }",
  "    while j < n {",
  "      let mut k = 0;",
  "      while k < kk {",
  "        out.data[oBase + j] += a.data[aBase + k] * b.data[k * n + j];",
  "        k += 1;",
  "      }",
  "      j += 1;",
  "    }",
  "    i += 1;",
  "  }",
  "  Ok(out)",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn handMatmul(a: M, b: M) -> Result[M, i32] {",
  "  if a.cols != b.rows {",
  "    return Err(1);",
  "  }",
  "  let m = a.rows;",
  "  let kk = a.cols;",
  "  let n = b.cols;",
  "  let mut out = builtM(m, n);",
  "  let mut i = 0;",
  "  while i < m {",
  "    let aBase = i * kk;",
  "    let oBase = i * n;",
  "    let mut j = 0;",
  "    while j < n {",
  "      let mut k = 0;",
  "      while k < kk {",
  "        out.data[oBase + j] += a.data[aBase + k] * b.data[k * n + j];",
  "        k += 1;",
  "      }",
  "      j += 1;",
  "    }",
  "    i += 1;",
  "  }",
  "  Ok(out)",
  "}",
  "",
];

// The pre-migration nn/product.rho matmulBlockedImpl pair, spelled verbatim
// (renamed handMatmulBlocked; the same stand-ins as handMatmul).
const HAND_BLOCKED = [
  "#[cfg(simd)]",
  "fn handMatmulBlocked(a: M, b: M) -> Result[M, i32] {",
  "  if a.cols != b.rows {",
  "    return Err(1);",
  "  }",
  "  let m = a.rows;",
  "  let kk = a.cols;",
  "  let n = b.cols;",
  "  let mut out = builtM(m, n);",
  "  let bs = 32;",
  "  let mut ii = 0;",
  "  while ii < m {",
  "    let iEnd = minI(ii + bs, m);",
  "    let mut k0 = 0;",
  "    while k0 < kk {",
  "      let kEnd = minI(k0 + bs, kk);",
  "      let mut jj = 0;",
  "      while jj < n {",
  "        let jEnd = minI(jj + bs, n);",
  "        let mut i = ii;",
  "        while i < iEnd {",
  "          let oBase = i * n;",
  "          let aBase = i * kk;",
  "          let mut k = k0;",
  "          while k < kEnd {",
  "            let aik = a.data[aBase + k];",
  "            let aikV = F32x4.splat(aik);",
  "            let bBase = k * n;",
  "            let mut j = jj;",
  "            while j + 4 <= jEnd {",
  "              let acc = out.data.loadF32x4Unchecked(oBase + j) +",
  "                aikV * b.data.loadF32x4Unchecked(bBase + j);",
  "              out.data.storeF32x4Unchecked(oBase + j, acc);",
  "              j += 4;",
  "            }",
  "            while j < jEnd {",
  "              out.data[oBase + j] += aik * b.data[bBase + j];",
  "              j += 1;",
  "            }",
  "            k += 1;",
  "          }",
  "          i += 1;",
  "        }",
  "        jj += bs;",
  "      }",
  "      k0 += bs;",
  "    }",
  "    ii += bs;",
  "  }",
  "  Ok(out)",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn handMatmulBlocked(a: M, b: M) -> Result[M, i32] {",
  "  if a.cols != b.rows {",
  "    return Err(1);",
  "  }",
  "  let m = a.rows;",
  "  let kk = a.cols;",
  "  let n = b.cols;",
  "  let mut out = builtM(m, n);",
  "  let bs = 32;",
  "  let mut ii = 0;",
  "  while ii < m {",
  "    let iEnd = minI(ii + bs, m);",
  "    let mut k0 = 0;",
  "    while k0 < kk {",
  "      let kEnd = minI(k0 + bs, kk);",
  "      let mut jj = 0;",
  "      while jj < n {",
  "        let jEnd = minI(jj + bs, n);",
  "        let mut i = ii;",
  "        while i < iEnd {",
  "          let oBase = i * n;",
  "          let aBase = i * kk;",
  "          let mut k = k0;",
  "          while k < kEnd {",
  "            let aik = a.data[aBase + k];",
  "            let bBase = k * n;",
  "            let mut j = jj;",
  "            while j < jEnd {",
  "              out.data[oBase + j] += aik * b.data[bBase + j];",
  "              j += 1;",
  "            }",
  "            k += 1;",
  "          }",
  "          i += 1;",
  "        }",
  "        jj += bs;",
  "      }",
  "      k0 += bs;",
  "    }",
  "    ii += bs;",
  "  }",
  "  Ok(out)",
  "}",
  "",
  "fn minI(a: i32, b: i32) -> i32 {",
  "  if a < b {",
  "    a",
  "  } else {",
  "    b",
  "  }",
  "}",
  "",
];

// ----------------------------------------------------- op-half sources --

// The op half's scaffolding: the same fixed-fill and per-pass checksum
// shape, the fills the kernelcons nn rows used (a = 1.25, b = 0.5, the
// scale k = 0.75; p = 0.5, g = 0.125, v = 0.25, mu = 0.9, lr = 0.01), the
// checksum the LAST cell of the pass's primary answer (a per-pass value).
// Both sides build their matrices ONCE before the loop — the timed call is
// the op call only, on both sides.
function opHead(builds) {
  return [
    'import "nn/nn";',
    "",
    "fn main() -> i32 {",
    ...builds,
    "  let mut acc: f32 = 0.0;",
    "  let mut r = 0;",
    "  while r < ${reps} {",
  ];
}

// The migrated op side: the real public call, its Result unwrapped where
// the API answers one, the checksum the primary answer's last cell.

// The per-config op specs: the migrated call text, the hand call text, the
// verbatim hand walks, and the fills. The sides share everything but the
// call and the walks, so the checksum law holds by construction.
const NN_HELPER_FNS = [
  "fn builtM(rows: i32, cols: i32) -> nn.Matrix {",
  "  let mut data: Array[f32] = Array.new();",
  "  let n = rows * cols;",
  "  let mut i = 0;",
  "  while i < n {",
  "    data.push(0.0);",
  "    i += 1;",
  "  }",
  "  nn.Matrix { rows: rows, cols: cols, data: data }",
  "}",
  "",
  "fn sameShapeM(a: nn.Matrix, b: nn.Matrix) -> bool {",
  "  a.rows == b.rows && a.cols == b.cols",
  "}",
  "",
];

// The pre-migration nn/elementwise.rho binary-map arms, verbatim over
// nn.Matrix (the Err twins spelled plain). The #[cfg(simd)] arms are what
// the default build ran, the twins what features: [] ran. One generator,
// the operator spelled once — add and hadamard are the same walk.
function handBinaryArm(fnName, op) {
  return [
    "#[cfg(simd)]",
    `fn ${fnName}(a: nn.Matrix, b: nn.Matrix) -> Result[nn.Matrix, i32] {`,
    "  if !sameShapeM(a, b) {",
    "    return Err(1);",
    "  }",
    "  let mut out = builtM(a.rows, a.cols);",
    "  let n = a.rows * a.cols;",
    "  let mut i = 0;",
    "  while i + 4 <= n {",
    `    out.data.storeF32x4Unchecked(i, a.data.loadF32x4Unchecked(i) ${op} b.data.loadF32x4Unchecked(i));`,
    "    i += 4;",
    "  }",
    "  while i < n {",
    `    out.data[i] = a.data[i] ${op} b.data[i];`,
    "    i += 1;",
    "  }",
    "  Ok(out)",
    "}",
    "",
    "#[cfg(not(simd))]",
    `fn ${fnName}(a: nn.Matrix, b: nn.Matrix) -> Result[nn.Matrix, i32] {`,
    "  if !sameShapeM(a, b) {",
    "    return Err(1);",
    "  }",
    "  let mut out = builtM(a.rows, a.cols);",
    "  let n = a.rows * a.cols;",
    "  let mut i = 0;",
    "  while i < n {",
    `    out.data[i] = a.data[i] ${op} b.data[i];`,
    "    i += 1;",
    "  }",
    "  Ok(out)",
    "}",
    "",
  ];
}

const HAND_ADD_WALK = [...NN_HELPER_FNS, ...handBinaryArm("handAdd", "+")];
const HAND_HADAMARD_WALK = [...NN_HELPER_FNS, ...handBinaryArm("handHadamard", "*")];

const HAND_SCALE = [
  ...NN_HELPER_FNS,
  "#[cfg(simd)]",
  "fn handScale(m: nn.Matrix, k: f32) -> nn.Matrix {",
  "  let mut out = builtM(m.rows, m.cols);",
  "  let n = m.rows * m.cols;",
  "  let kv = F32x4.splat(k);",
  "  let mut i = 0;",
  "  while i + 4 <= n {",
  "    out.data.storeF32x4Unchecked(i, m.data.loadF32x4Unchecked(i) * kv);",
  "    i += 4;",
  "  }",
  "  while i < n {",
  "    out.data[i] = m.data[i] * k;",
  "    i += 1;",
  "  }",
  "  out",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn handScale(m: nn.Matrix, k: f32) -> nn.Matrix {",
  "  let mut out = builtM(m.rows, m.cols);",
  "  let n = m.rows * m.cols;",
  "  let mut i = 0;",
  "  while i < n {",
  "    out.data[i] = m.data[i] * k;",
  "    i += 1;",
  "  }",
  "  out",
  "}",
  "",
];

// The pre-migration nn/optim.rho pairs, verbatim.
const HAND_SGD = [
  ...NN_HELPER_FNS,
  "#[cfg(simd)]",
  "fn handSgdStep(param: nn.Matrix, grad: nn.Matrix, lr: f32) -> Result[nn.Matrix, i32] {",
  "  if !sameShapeM(param, grad) {",
  "    return Err(1);",
  "  }",
  "  let mut out = builtM(param.rows, param.cols);",
  "  let n = param.rows * param.cols;",
  "  let lrV = F32x4.splat(lr);",
  "  let mut i = 0;",
  "  while i + 4 <= n {",
  "    out.data.storeF32x4Unchecked(",
  "      i,",
  "      param.data.loadF32x4Unchecked(i) - lrV * grad.data.loadF32x4Unchecked(i),",
  "    );",
  "    i += 4;",
  "  }",
  "  while i < n {",
  "    out.data[i] = param.data[i] - lr * grad.data[i];",
  "    i += 1;",
  "  }",
  "  Ok(out)",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn handSgdStep(param: nn.Matrix, grad: nn.Matrix, lr: f32) -> Result[nn.Matrix, i32] {",
  "  if !sameShapeM(param, grad) {",
  "    return Err(1);",
  "  }",
  "  let mut out = builtM(param.rows, param.cols);",
  "  let n = param.rows * param.cols;",
  "  let mut i = 0;",
  "  while i < n {",
  "    out.data[i] = param.data[i] - lr * grad.data[i];",
  "    i += 1;",
  "  }",
  "  Ok(out)",
  "}",
  "",
];

const HAND_MOMENTUM = [
  ...NN_HELPER_FNS,
  "#[cfg(simd)]",
  "fn handMomentumStep(",
  "  param: nn.Matrix,",
  "  grad: nn.Matrix,",
  "  velocity: nn.Matrix,",
  "  lr: f32,",
  "  mu: f32,",
  ") -> Result[(nn.Matrix, nn.Matrix), i32] {",
  "  if !sameShapeM(param, grad) || !sameShapeM(param, velocity) {",
  "    return Err(1);",
  "  }",
  "  let mut nextV = builtM(param.rows, param.cols);",
  "  let mut nextP = builtM(param.rows, param.cols);",
  "  let n = param.rows * param.cols;",
  "  let muV = F32x4.splat(mu);",
  "  let lrV = F32x4.splat(lr);",
  "  let mut i = 0;",
  "  while i + 4 <= n {",
  "    let vel = muV * velocity.data.loadF32x4Unchecked(i) + grad.data.loadF32x4Unchecked(i);",
  "    nextV.data.storeF32x4Unchecked(i, vel);",
  "    nextP.data.storeF32x4Unchecked(i, param.data.loadF32x4Unchecked(i) - lrV * vel);",
  "    i += 4;",
  "  }",
  "  while i < n {",
  "    let v = mu * velocity.data[i] + grad.data[i];",
  "    nextV.data[i] = v;",
  "    nextP.data[i] = param.data[i] - lr * v;",
  "    i += 1;",
  "  }",
  "  Ok((nextP, nextV))",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn handMomentumStep(",
  "  param: nn.Matrix,",
  "  grad: nn.Matrix,",
  "  velocity: nn.Matrix,",
  "  lr: f32,",
  "  mu: f32,",
  ") -> Result[(nn.Matrix, nn.Matrix), i32] {",
  "  if !sameShapeM(param, grad) || !sameShapeM(param, velocity) {",
  "    return Err(1);",
  "  }",
  "  let mut nextV = builtM(param.rows, param.cols);",
  "  let mut nextP = builtM(param.rows, param.cols);",
  "  let n = param.rows * param.cols;",
  "  let mut i = 0;",
  "  while i < n {",
  "    let v = mu * velocity.data[i] + grad.data[i];",
  "    nextV.data[i] = v;",
  "    nextP.data[i] = param.data[i] - lr * v;",
  "    i += 1;",
  "  }",
  "  Ok((nextP, nextV))",
  "}",
  "",
];

// The pre-migration nn/backward.rho denseBackwardImpl pair, verbatim over
// the REAL Matrix type — the dW and dX legs already rode the migrated
// matmul before this lane (the unit's own public method), so the hand arm
// calls it exactly as the old source did and the comparison isolates the
// db leg: the F32x4 lane walk against the migrated matmul(transpose, ones)
// shape, everything else identical text.
const HAND_DENSE_BACKWARD = [
  "#[cfg(simd)]",
  "fn handDenseBackward(",
  "  input: nn.Matrix,",
  "  weights: nn.Matrix,",
  "  gradOut: nn.Matrix,",
  ") -> Result[(nn.Matrix, Array[f32], nn.Matrix), i32] {",
  "  if weights.rows != input.cols {",
  "    return Err(1);",
  "  }",
  "  if gradOut.rows != input.rows || gradOut.cols != weights.cols {",
  "    return Err(2);",
  "  }",
  "  let dW = match input.transpose().matmul(gradOut) {",
  "    Ok(v) => v,",
  "    Err(_) => return Err(3),",
  "  };",
  "  let mut db: Array[f32] = Array.new();",
  "  let cols = gradOut.cols;",
  "  let rows = gradOut.rows;",
  "  let mut j = 0;",
  "  while j + 4 <= cols {",
  "    let mut acc = F32x4.splat(0.0);",
  "    let mut idx = j;",
  "    let mut r = 0;",
  "    while r < rows {",
  "      acc = acc + gradOut.data.loadF32x4Unchecked(idx);",
  "      idx += cols;",
  "      r += 1;",
  "    }",
  "    db.push(acc.lane(0));",
  "    db.push(acc.lane(1));",
  "    db.push(acc.lane(2));",
  "    db.push(acc.lane(3));",
  "    j += 4;",
  "  }",
  "  while j < cols {",
  "    let mut acc: f32 = 0.0;",
  "    let mut r = 0;",
  "    while r < rows {",
  "      acc += gradOut.data[r * cols + j];",
  "      r += 1;",
  "    }",
  "    db.push(acc);",
  "    j += 1;",
  "  }",
  "  let dX = match gradOut.matmul(weights.transpose()) {",
  "    Ok(v) => v,",
  "    Err(_) => return Err(4),",
  "  };",
  "  Ok((dW, db, dX))",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn handDenseBackward(",
  "  input: nn.Matrix,",
  "  weights: nn.Matrix,",
  "  gradOut: nn.Matrix,",
  ") -> Result[(nn.Matrix, Array[f32], nn.Matrix), i32] {",
  "  if weights.rows != input.cols {",
  "    return Err(1);",
  "  }",
  "  if gradOut.rows != input.rows || gradOut.cols != weights.cols {",
  "    return Err(2);",
  "  }",
  "  let dW = match input.transpose().matmul(gradOut) {",
  "    Ok(v) => v,",
  "    Err(_) => return Err(3),",
  "  };",
  "  let mut db: Array[f32] = Array.new();",
  "  let cols = gradOut.cols;",
  "  let rows = gradOut.rows;",
  "  let mut j = 0;",
  "  while j < cols {",
  "    let mut acc: f32 = 0.0;",
  "    let mut r = 0;",
  "    while r < rows {",
  "      acc += gradOut.data[r * cols + j];",
  "      r += 1;",
  "    }",
  "    db.push(acc);",
  "    j += 1;",
  "  }",
  "  let dX = match gradOut.matmul(weights.transpose()) {",
  "    Ok(v) => v,",
  "    Err(_) => return Err(4),",
  "  };",
  "  Ok((dW, db, dX))",
  "}",
  "",
];

// The op config list: the kernelcons nn rows' shapes (4096 cells, the 2050
// tail) at the public-call level, plus the momentum step, the plain step,
// the hadamard, and denseBackward at a training batch shape. `reps` is the
// V8 leg's pass count; `repsWt` the wasmtime leg's per-arm pass counts,
// sized to clear the spawn overhead.
const OPS_CONFIGS = [
  {
    name: "nnmig159-ew-add-4096",
    reason:
      "elementwise add at the kernelcons nn-add-4096 shape (64x64): the migrated public call (shape guard + vectorf32.add + fresh Matrix) against the pre-migration addImpl pair around the same call shape",
    kind: "op",
    builds: [
      "  let n = 4096;",
      "  let a = match nn.ofShape(64, 64, Array.new(4096, 1.25)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let b = match nn.ofShape(64, 64, Array.new(4096, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: [
      "    let out = match a.add(b) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    hand: [
      "    let out = match handAdd(a, b) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    walks: [HAND_ADD_WALK],
    reps: 1500,
    repsWt: { migrated: 150000, hand: 100000 },
  },
  {
    name: "nnmig159-ew-add-2050",
    reason:
      "the tail shape the kernelcons nn-add-2050 row holds (41x50 = 2050 = 4*512 + 2): the pre-migration stride-4 walk paid its scalar tail, the kernels call walks one loop",
    kind: "op",
    builds: [
      "  let n = 2050;",
      "  let a = match nn.ofShape(41, 50, Array.new(2050, 1.25)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let b = match nn.ofShape(41, 50, Array.new(2050, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: [
      "    let out = match a.add(b) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    hand: [
      "    let out = match handAdd(a, b) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    walks: [HAND_ADD_WALK],
    reps: 2000,
    repsWt: { migrated: 150000, hand: 100000 },
  },
  {
    name: "nnmig159-ew-scale-4096",
    reason:
      "the scale at the kernelcons nn-scale-4096 shape (64x64): the migrated public call (vectorf32.scale) against the pre-migration scaleImpl pair",
    kind: "op",
    builds: [
      "  let n = 4096;",
      "  let a = match nn.ofShape(64, 64, Array.new(4096, 1.25)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: ["    let out = a.scale(0.75);", "    acc = out.data[n - 1];"],
    hand: ["    let out = handScale(a, 0.75);", "    acc = out.data[n - 1];"],
    walks: [HAND_SCALE],
    reps: 1500,
    repsWt: { migrated: 150000, hand: 100000 },
  },
  {
    name: "nnmig159-ew-hadamard-4096",
    reason:
      "the Hadamard product (64x64) — sub and hadamard are add's own shape and ride it: the migrated public call (vectorf32.mul) against the pre-migration hadamardImpl pair",
    kind: "op",
    builds: [
      "  let n = 4096;",
      "  let a = match nn.ofShape(64, 64, Array.new(4096, 1.25)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let b = match nn.ofShape(64, 64, Array.new(4096, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: [
      "    let out = match a.hadamard(b) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    hand: [
      "    let out = match handHadamard(a, b) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    walks: [HAND_HADAMARD_WALK],
    reps: 1500,
    repsWt: { migrated: 150000, hand: 100000 },
  },
  {
    name: "nnmig159-opt-sgd-4096",
    reason:
      "the plain SGD step (64x64, lr 0.01): the migrated public call (axpy with alpha = -lr) against the pre-migration sgdStepImpl pair",
    kind: "op",
    builds: [
      "  let n = 4096;",
      "  let p = match nn.ofShape(64, 64, Array.new(4096, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let g = match nn.ofShape(64, 64, Array.new(4096, 0.125)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: [
      "    let out = match p.sgdStep(g, 0.01) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    hand: [
      "    let out = match handSgdStep(p, g, 0.01) {",
      "      Ok(v) => v,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = out.data[n - 1];",
    ],
    walks: [HAND_SGD],
    reps: 1500,
    repsWt: { migrated: 150000, hand: 100000 },
  },
  {
    name: "nnmig159-opt-momentum-4096",
    reason:
      "the momentum step at the kernelcons nn-sgd-momentum-4096 shape (64x64, mu 0.9 lr 0.01): the migrated public call (two chained axpy passes) against the pre-migration fused walk",
    kind: "op",
    builds: [
      "  let n = 4096;",
      "  let p = match nn.ofShape(64, 64, Array.new(4096, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let g = match nn.ofShape(64, 64, Array.new(4096, 0.125)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let v = match nn.ofShape(64, 64, Array.new(4096, 0.25)) {",
      "    Ok(m) => m,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: [
      "    let pair = match p.sgdMomentumStep(g, v, 0.01, 0.9) {",
      "      Ok(x) => x,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = pair.0.data[n - 1];",
    ],
    hand: [
      "    let pair = match handMomentumStep(p, g, v, 0.01, 0.9) {",
      "      Ok(x) => x,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = pair.0.data[n - 1];",
    ],
    walks: [HAND_MOMENTUM],
    reps: 1000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-bwd-dense-16",
    reason:
      "denseBackward at a training batch shape (input 64x32, weights 32x16, upstream 64x16): the migrated three-leg call (db as transpose(dY) x ones) against the pre-migration pair whose dW/dX legs already rode the migrated matmul — the comparison isolates the db leg",
    kind: "op",
    builds: [
      "  let x = match nn.ofShape(64, 32, Array.new(64 * 32, 1.25)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let w = match nn.ofShape(32, 16, Array.new(32 * 16, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
      "  let gy = match nn.ofShape(64, 16, Array.new(64 * 16, 0.5)) {",
      "    Ok(v) => v,",
      "    Err(_) => return 1,",
      "  };",
    ],
    migrated: [
      "    let triple = match x.denseBackward(w, gy) {",
      "      Ok(t) => t,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = triple.2.data[64 * 32 - 1];",
    ],
    hand: [
      "    let triple = match handDenseBackward(x, w, gy) {",
      "      Ok(t) => t,",
      "      Err(_) => return 1,",
      "    };",
      "    acc = triple.2.data[64 * 32 - 1];",
    ],
    walks: [HAND_DENSE_BACKWARD],
    reps: 400,
    repsWt: { migrated: 8000, hand: 4000 },
  },
];

// The matmul config list (the record's first half — the shapes nn's own
// tests, examples and bench records use). `blocked: true` runs the second
// pair beside the plain one.
const MATMUL_CONFIGS = [
  {
    name: "nnmig159-api-sq3",
    reason:
      "nn_api.rho's square pin shape: gridM(3,3) x gridM(3,3) — one row panel, one scalar column tail",
    kind: "matmul",
    m: 3,
    kk: 3,
    n: 3,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-api-ns",
    reason:
      "nn_api.rho's non-square pin shape: gridM(2,3) x gridM(3,4) — a remainder row panel, all-vector columns",
    kind: "matmul",
    m: 2,
    kk: 3,
    n: 4,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-api-rowcol",
    reason:
      "nn_api.rho's single-row pin shape: gridM(1,3) x gridM(3,2) — m % 4 and n % 4 tails both walk",
    kind: "matmul",
    m: 1,
    kk: 3,
    n: 2,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-api-blocked",
    reason:
      "nn_api.rho's blocked-twin shape: gridM(5,7) x gridM(7,6) — both pairs timed (the driver pins the twins bit-equal here)",
    kind: "matmul",
    m: 5,
    kk: 7,
    n: 6,
    blocked: true,
    reps: 4000,
    repsWt: { migrated: 80000, hand: 40000 },
  },
  {
    name: "nnmig159-mlp-dense",
    reason:
      "mlp-xor.rho's first dense layer: the 4x2 input against the 2x2 layer — the example the site showcases",
    kind: "matmul",
    m: 4,
    kk: 2,
    n: 2,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-scale-tile",
    reason:
      "nn_scale_api.rho's second tile: gridM(40,33) x gridM(33,37) — every blocked dimension splits; both pairs timed",
    kind: "matmul",
    m: 40,
    kk: 33,
    n: 37,
    blocked: true,
    reps: 1200,
    repsWt: { migrated: 24000, hand: 12000 },
  },
  {
    name: "nnmig159-bench-64",
    reason:
      "the 64x64x64 consumer shape the kernelcons and ndarray records bench — both pairs timed",
    kind: "matmul",
    m: 64,
    kk: 64,
    n: 64,
    blocked: true,
    reps: 150,
    repsWt: { migrated: 6000, hand: 1200 },
  },
];

const ALL_CONFIGS = [...MATMUL_CONFIGS, ...OPS_CONFIGS];

function fill(s, vars) {
  let out = s;
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll("${" + k + "}", String(v));
  return out;
}

function fillLines(lines, vars) {
  return lines.map((l) => fill(l, vars));
}

/** The per-side source text: the config's head + the side's per-pass call +
 * TAIL + the hand walk definitions, the same input fill and checksum
 * everywhere, only the public-call shape differing. */
function sourceFor(config, arm, reps) {
  const repsFilled = String(reps);
  if (config.kind === "op") {
    const migrated = arm.startsWith("migrated");
    const callLines = migrated ? config.migrated : config.hand;
    const walks = migrated ? [] : config.walks;
    return [
      ...fillLines([...opHead(config.builds), ...callLines, ...TAIL], { reps: repsFilled }),
      ...walks.flat(),
    ];
  }
  const base = { m: config.m, kk: config.kk, n: config.n, reps: repsFilled };
  const blocked = arm.startsWith("migratedBlocked") || arm.startsWith("handBlocked");
  let importLine;
  let matrixBuild;
  let call;
  let walks = [];
  if (arm.startsWith("migrated")) {
    importLine = 'import "nn/nn";';
    matrixBuild = MIGRATED_BUILD;
    call = fillLines(MIGRATED_CALL, { method: blocked ? "matmulBlocked" : "matmul" });
  } else {
    importLine = "// (no import — the hand arms ride the pre-migration builtin walk, spelled verbatim)";
    matrixBuild = HAND_BUILD;
    call = fillLines(HAND_CALL, { handFn: blocked ? "handMatmulBlocked" : "handMatmul" });
    walks = [HAND_MATMUL, ...(blocked ? [HAND_BLOCKED] : [])].flat();
  }
  return [
    fillLines(HEAD, { ...base, importLine }),
    matrixBuild,
    call,
    TAIL,
    ...walks,
  ].flat();
}

async function compileDriver(lines, name, build) {
  const source = lines.join("\n");
  const project = compiler.compileProject(source, {
    path: `/nnmig159/${name}.rho`,
    scopes: [{ dir: "/nnmig159", dependencies: repoDependencyTable() }],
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

/** One instance PER ARM, held across every timed call (a fresh instance per
 * run measures Liftoff alone). The stdout sink accumulates every main()
 * call's line; the checksum law reads the LAST line. */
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
  const sides = ["migrated", "hand"];
  const pairs = config.kind === "matmul" && config.blocked ? ["", "Blocked"] : [""];
  const arms = {};
  for (const side of sides) {
    for (const pair of pairs) {
      const name = `${side}${pair}`;
      arms[`${name}/on`] = await instantiateArm(
        await compileDriver(sourceFor(config, name, config.reps), `${config.name}-${name}-on`),
      );
      arms[`${name}/off`] = await instantiateArm(
        await compileDriver(
          sourceFor(config, name, config.reps),
          `${config.name}-${name}-off`,
          OFF_BUILD,
        ),
      );
    }
  }

  // The laws first: every arm prints the byte-identical checksum line and
  // leaks nothing — across sides AND builds.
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
  const sides = ["migrated", "hand"];
  const pairs = config.kind === "matmul" && config.blocked ? ["", "Blocked"] : [""];
  const armNames = [];
  for (const side of sides) {
    for (const pair of pairs) armNames.push(`${side}${pair}`);
  }
  // Per-arm pass counts (the config's repsWt table): each arm's work is
  // sized to clear the spawn overhead; the checksum is a per-pass value so
  // the arms still answer byte-identical lines.
  const dir = mkdtempSync(join(tmpdir(), "nnmig159-wt-"));
  try {
    const files = {};
    const tinyFiles = {};
    for (const name of armNames) {
      const cls = name.startsWith("migrated") ? "migrated" : "hand";
      const reps = config.repsWt[cls];
      for (const build of ["on", "off"]) {
        const wasm = await compileDriver(
          sourceFor(config, name, reps),
          `${config.name}-wt-${name}-${build}`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const p = join(dir, `${name}-${build}.wasm`);
        writeFileSync(p, wasm);
        files[`${name}/${build}`] = p;
        // The same arm at two passes: its spawn wall is that module's own
        // compile+startup cost (wasmtime compiles on every spawn, and the
        // migrated-side modules carry the nn and kernels units, so a shared
        // empty-module overhead would mischarge them). The per-arm work
        // number is wall(reps) - wall(reps=2), same module, same compile.
        const tiny = await compileDriver(
          sourceFor(config, name, 2),
          `${config.name}-wt-${name}-${build}-tiny`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const tp = join(dir, `${name}-${build}-tiny.wasm`);
        writeFileSync(tp, tiny);
        tinyFiles[`${name}/${build}`] = tp;
      }
    }
    // The checksum law before timing: byte-identical stdout across every
    // arm and build.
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
    // Per-arm spawn overhead: the min of three tiny (two-pass) walls, taken
    // BEFORE and again AFTER the timed rounds — a load burst can only
    // inflate a spawn wall, so the min over both windows is the honest
    // floor for the subtraction.
    const names = Object.keys(files);
    const rounds = [];
    const calibrationRatios = [];
    let attempts = 0;
    let healthy = 0;
    const minMs = {};
    for (const n of names) minMs[n] = Infinity;
    const tinyMs = {};
    for (const n of Object.keys(tinyFiles)) tinyMs[n] = Infinity;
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
      // The wasmtime legs run per-arm pass counts (sized to clear the spawn
      // overhead), so the comparable number is the per-pass wall — the
      // ratios below are computed from these.
      perPassUs: Object.fromEntries(
        names.map((n) => {
          const cls = n.startsWith("migrated") ? "migrated" : "hand";
          return [n, Number(((Math.max(minMs[n] - tinyMs[n], 0) * 1000) / config.repsWt[cls]).toFixed(3))];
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

// ------------------------------------------------------------ main --

const record = {
  lane: "nnmig159",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/nnmig159-ab.mjs — the nn consumers-migration lane's consumer record, two halves on one counting basis. The matmul half: the migrated paths (Matrix.matmul / Matrix.matmulBlocked, one call into kernels/gemm's matmulF32 since that migration) against the OLD hand arms they replaced, spelled verbatim from the pre-migration nn/product.rho capability pairs (the register-tiled vector walk and its scalar twin). The op half (the elementwise/optimizer/backward migration's post-take — the shape the kernelcons nn rows anticipated): the migrated paths (Matrix.add / sub / hadamard / scale, sgdStep, sgdMomentumStep, denseBackward — one call each into kernels' public vectorf32 elementwise cores, axpy with alpha = -lr for the plain step, two chained axpy passes reading the already-written velocity' for the momentum step, and the migrated matmul for all three denseBackward legs, db as transpose(dY) x ones) against the OLD hand arms spelled verbatim from the pre-migration nn/elementwise.rho, nn/optim.rho and nn/backward.rho capability pairs — at the whole public-call level (nn's own shape guards, fresh-output construction and the kernels call boundary inside the timed call, both sides alike). Both engines: the V8 harness (one instance per arm held across every timed call; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a calibration ratio past the 1.8x burst bar naming the round poisoned in the record while its samples still ride the min) and wasmtime (wasmtime run <module.wasm>, per-arm pass counts sized to clear the spawn overhead, each arm's own two-pass spawn wall subtracted, the same interleaved-rounds-and-calibration counting). One timed run = one main() call = the fixed fill + the passes + one checksum line; the checksum reads the LAST pass's primary answer's last cell (a per-pass value, so the wasmtime leg's per-arm pass counts answer identical lines). Laws before timing on both engines: byte-identical checksum lines across every arm AND both builds (a divergence is a bug, not a rounding story — the bit-law probe tests/nnmig159/probes/bitlaw.test.rho holds every equivalence on adversarial inputs: signed zeros, infinities, subnormals, NaNs) and zero live objects after every V8 run. Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine shared with sibling lanes; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  gate: {
    statement:
      "the matmul half's gate stands as its take recorded it (parity-or-better required of the migrated paths against the old hand arms on both engines at every shape where the product is a measured cost center — the api-blocked, scale-tile and bench-64 configs — where the kernel already beat the hand walk standalone; the three one-panel pin shapes and mlp-dense carry the shared kernel's fixed per-call boundary premium, named as the measured miss it is). The op half's rows are the post-migration consumer record the kernelcons nn rows anticipated: the migrated op rides the same vector walk the hand arm spelled (the capability pair moved into the kernel verbatim), so the honest reading is the whole-call boundary premium beside the pair-build GAIN — under features = [] the migrated side answers with the kernels scalar core while the hand side ran the unit's own scalar twin, and both must stay the same bits. No threshold is carved out and no walk is re-added to the unit: a named premium on a same-bits walk is the price of one shared substrate",
    source: "the kernelcons record's parity bar, applied to the consumer-level shapes",
  },
  v8: { configs: {} },
  wasmtime: { configs: {} },
};

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();
if (!wasmtimeBin) {
  console.warn("wasmtime is not on PATH — the wasmtime leg is skipped and the record says so");
  record.wasmtime.skipped = "no wasmtime binary on PATH";
}

// The re-take filter (see --only above): a subset run re-takes only the
// named rows; `--merge-into` splices them back into the taken record.
const onlyParts = args.values.only ? args.values.only.split(",").map((s) => s.trim()).filter(Boolean) : [];
const runConfigs = onlyParts.length
  ? ALL_CONFIGS.filter((c) => onlyParts.some((s) => c.name.includes(s)))
  : ALL_CONFIGS;
if (onlyParts.length && !runConfigs.length) {
  throw new Error(`--only matched no configs: ${args.values.only}`);
}
const mergePath = args.values["merge-into"];

for (const config of runConfigs) {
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

// The consumer ratios: migrated over hand, on both engines — the default
// build (both arms ride their accelerated walk) and the features=[] pair
// (the kernels scalar arm against the unit's old scalar twin, the
// SIMD-off consumer experience) beside them.
function labelFor(config) {
  if (config.kind === "op") {
    if (config.name.includes("sgd") && !config.name.includes("momentum")) return "sgdStep";
    if (config.name.includes("momentum")) return "sgdMomentumStep";
    if (config.name.includes("dense")) return "denseBackward";
    if (config.name.includes("scale")) return "scale";
    if (config.name.includes("hadamard")) return "hadamard";
    return "add";
  }
  return null;
}

for (const config of runConfigs) {
  const v8c = record.v8.configs[config.name];
  const ratios = {};
  const label = labelFor(config);
  if (config.kind === "matmul") {
    const pairs = config.blocked ? ["", "Blocked"] : [""];
    for (const pair of pairs) {
      const mig = `migrated${pair}`;
      const hand = `hand${pair}`;
      const name = pair === "" ? "matmul" : "matmulBlocked";
      ratios[`migrated ${name} over hand (default build, v8)`] = Number(
        (v8c.minMs[`${mig}/on`] / v8c.minMs[`${hand}/on`]).toFixed(4),
      );
      ratios[`migrated ${name} over hand (features=[], v8)`] = Number(
        (v8c.minMs[`${mig}/off`] / v8c.minMs[`${hand}/off`]).toFixed(4),
      );
    }
  } else {
    ratios[`migrated ${label} over hand (default build, v8)`] = Number(
      (v8c.minMs["migrated/on"] / v8c.minMs["hand/on"]).toFixed(4),
    );
    ratios[`migrated ${label} over hand (features=[], v8)`] = Number(
      (v8c.minMs["migrated/off"] / v8c.minMs["hand/off"]).toFixed(4),
    );
  }
  v8c.ratios = ratios;
  if (wasmtimeBin && record.wasmtime.configs[config.name]) {
    const wtc = record.wasmtime.configs[config.name];
    const wr = {};
    if (config.kind === "matmul") {
      const pairs = config.blocked ? ["", "Blocked"] : [""];
      for (const pair of pairs) {
        const mig = `migrated${pair}`;
        const hand = `hand${pair}`;
        const name = pair === "" ? "matmul" : "matmulBlocked";
        wr[`migrated ${name} over hand (default build, wasmtime)`] = Number(
          (wtc.perPassUs[`${mig}/on`] / wtc.perPassUs[`${hand}/on`]).toFixed(4),
        );
        wr[`migrated ${name} over hand (features=[], wasmtime)`] = Number(
          (wtc.perPassUs[`${mig}/off`] / wtc.perPassUs[`${hand}/off`]).toFixed(4),
        );
      }
    } else {
      wr[`migrated ${label} over hand (default build, wasmtime)`] = Number(
        (wtc.perPassUs["migrated/on"] / wtc.perPassUs["hand/on"]).toFixed(4),
      );
      wr[`migrated ${label} over hand (features=[], wasmtime)`] = Number(
        (wtc.perPassUs["migrated/off"] / wtc.perPassUs["hand/off"]).toFixed(4),
      );
    }
    wtc.ratios = wr;
  }
}

const outPath = join(args.values.outDir, mergePath ?? "nnmig159.json");
if (mergePath) {
  const old = JSON.parse(readFileSync(join(args.values.outDir, mergePath), "utf8"));
  for (const [name, entry] of Object.entries(record.v8.configs)) {
    old.v8.configs[name] = entry;
  }
  for (const [name, entry] of Object.entries(record.wasmtime.configs)) {
    old.wasmtime.configs[name] = entry;
  }
  // The re-taken rows ACCUMULATE across merges: a chunk-assembled record
  // (one foreground chunk per config, the background-QoS law) splices many
  // subsets, and the block names every row any pass took beside the load
  // each pass named.
  const previous = old.retaken ?? { rows: [] };
  const rows = [...new Set([...(previous.rows ?? []), ...Object.keys(record.v8.configs)])];
  old.retaken = {
    date: new Date().toISOString().slice(0, 10),
    rows,
    note: "these rows were re-taken by --only passes of lab/nnmig159-ab.mjs against the current package sources and spliced back — every number in this file remains that harness's own output under its per-config calibration guard; the op rows are the post-migration shape (migrated = the public API riding kernels, hand = the pre-migration pairs verbatim)",
    loadAverageAtRetakeStart: loadStart.map((v) => v.toFixed(2)).join(" "),
    loadAverageAtRetakeEnd: osMod.loadavg().map((v) => v.toFixed(2)).join(" "),
  };
  writeFileSync(outPath, `${JSON.stringify(old, null, 2)}\n`);
  console.log(`wrote ${outPath} (merged ${Object.keys(record.v8.configs).length} re-taken rows)`);
} else {
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${outPath}`);
}
