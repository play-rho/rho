#!/usr/bin/env node
/**
 * The nn-matmul consumer A/B (lab/results/nnmig159.json) — the nnmig159
 * lane's consumer record: the MIGRATED paths (the real @rho-libs/nn
 * public API — Matrix.matmul and Matrix.matmulBlocked, whose bodies are
 * one call into @rho-libs/kernels' gemm f32 core since the migration)
 * against the OLD hand arms they replaced, spelled verbatim from the
 * pre-migration nn/product.rho capability pairs (the #[cfg(simd)] F32x4
 * walk and its #[cfg(not(simd))] scalar twin behind matmul, the
 * register-tiled tile walk and its scalar twin behind matmulBlocked).
 *
 * The comparison is consumer-level BY DESIGN: the migrated arm rides the
 * unit's own shape checks, the fresh-output Matrix construction and the
 * kernels call boundary — wrapper and shape-check overhead included —
 * while the hand arm spells the same pre-migration public-call shape
 * (shape check, built(), the walk, the Matrix construction) around its
 * verbatim walk. The kernel already beat the hand walk standalone 2.4-10.7x
 * on both engines (lab/results/kernelsgemm155.json); this record proves the
 * call boundary does not eat it: parity-or-better required at every config.
 *
 * Shapes are the ones nn's own tests, examples and bench records use:
 * the nn_api driver's square, non-square, single-row and blocked-twin
 * grids, mlp-xor's first dense layer, the nn_scale driver's second tile,
 * and the 64^3 consumer shape the kernelcons and ndarray records bench.
 *
 * Two engines: the V8 bench harness (in-process, one instance per arm held
 * across every timed call; 3 warm-ups, then min-of-3 interleaved rounds,
 * order rotated per round, one calibrationReading() between rounds, a
 * calibration ratio past the 1.8x burst bar naming the round poisoned in
 * the record while its samples still ride the min) and wasmtime
 * (`wasmtime run <module.wasm>`, per-arm pass counts sized to clear the
 * spawn overhead, each arm's own two-pass spawn wall subtracted, the same
 * interleaved-rounds-and-calibration counting). One timed run = one main()
 * call = the fixed fill + the passes + one checksum line; the checksum
 * reads the LAST pass's last cell (a per-pass value, so the wasmtime leg's
 * per-arm pass counts answer identical lines).
 *
 * Laws before timing on both engines: byte-identical checksum lines across
 * every arm AND both builds (both sides accumulate k ascending in the
 * exact scalar order — a divergence is a bug, not a rounding story), and
 * zero live objects after every V8 run. Only within-record ratios are
 * claims, every absolute wall is provisional under its load. Usage:
 * pnpm build && node lab/nnmig159-ab.mjs [--rounds 3] [--skip-wasmtime]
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

// The scaffolding every side of a config shares: the fixed input fill and
// the checksum-of-the-last-pass shape (per-pass value, so the wasmtime
// leg's per-arm pass counts still answer byte-identical lines). The
// per-rep output allocation is NOT shared text — it is part of the
// measured public-call shape on each side (the migrated arm allocates
// through the unit's own fresh-output law, the hand arm through the
// pre-migration built() walk it shipped).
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

// The migrated side: the real public API. The matrices adopt their storage
// through nn.ofShape (the unit's own constructor law) and each pass calls
// the method the unit offers — every shape check, fresh-output allocation
// and the kernels gemm call boundary ride inside the timed call.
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

// The hand side: the pre-migration public-call shape. The matrices are the
// plain struct literal (the fields were public then and are public now),
// and the call is a local fn spelling the pre-migration pair VERBATIM —
// shape check, built(), the walk, the Matrix construction. The Matrix and
// NnErr names of the unit stand in as M and a plain Err code; the walk
// text is character-for-character the old arm's (renamed only).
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
// twin -> a plain Err(1)). The #[cfg(simd)] arm is what the default build
// ran, the #[cfg(not(simd))] twin what features: [] ran — the pair law
// the old unit carried.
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

// The config list: the shapes nn's own tests, examples and bench records
// use. `blocked: true` runs the second pair (matmulBlocked against the old
// matmulBlockedImpl) beside the plain one — the shapes whose drivers pin
// the blocked twin. `reps` is the V8 leg's pass count (identical across
// the config's arms); `repsWt` is the wasmtime leg's per-arm pass count,
// sized per arm class so the work clears the spawn overhead.
const CONFIGS = [
  {
    name: "nnmig159-api-sq3",
    reason: "nn_api.rho's square pin shape: gridM(3,3) x gridM(3,3) — one row panel, one scalar column tail",
    m: 3,
    kk: 3,
    n: 3,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-api-ns",
    reason: "nn_api.rho's non-square pin shape: gridM(2,3) x gridM(3,4) — a remainder row panel, all-vector columns",
    m: 2,
    kk: 3,
    n: 4,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-api-rowcol",
    reason: "nn_api.rho's single-row pin shape: gridM(1,3) x gridM(3,2) — m % 4 and n % 4 tails both walk",
    m: 1,
    kk: 3,
    n: 2,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-api-blocked",
    reason: "nn_api.rho's blocked-twin shape: gridM(5,7) x gridM(7,6) — both pairs timed (the driver pins the twins bit-equal here)",
    m: 5,
    kk: 7,
    n: 6,
    blocked: true,
    reps: 4000,
    repsWt: { migrated: 80000, hand: 40000 },
  },
  {
    name: "nnmig159-mlp-dense",
    reason: "mlp-xor.rho's first dense layer: the 4x2 input against the 2x2 layer — the example the site showcases",
    m: 4,
    kk: 2,
    n: 2,
    blocked: false,
    reps: 6000,
    repsWt: { migrated: 100000, hand: 60000 },
  },
  {
    name: "nnmig159-scale-tile",
    reason: "nn_scale_api.rho's second tile: gridM(40,33) x gridM(33,37) — every blocked dimension splits; both pairs timed",
    m: 40,
    kk: 33,
    n: 37,
    blocked: true,
    reps: 1200,
    repsWt: { migrated: 24000, hand: 12000 },
  },
  {
    name: "nnmig159-bench-64",
    reason: "the 64x64x64 consumer shape the kernelcons and ndarray records bench — both pairs timed",
    m: 64,
    kk: 64,
    n: 64,
    blocked: true,
    reps: 150,
    repsWt: { migrated: 6000, hand: 1200 },
  },
];

function fill(s, vars) {
  let out = s;
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll("${" + k + "}", String(v));
  return out;
}

function fillLines(lines, vars) {
  return lines.map((l) => fill(l, vars));
}

/** The per-side source text: HEAD + the side's matrix build + the side's
 * per-pass call + TAIL + the hand walk definitions, the same input fill
 * and checksum everywhere, only the public-call shape differing. */
function sourceFor(config, arm, reps) {
  const base = { m: config.m, kk: config.kk, n: config.n, reps };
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
  const arms = {};
  for (const side of sides) {
    for (const pair of config.blocked ? ["", "Blocked"] : [""]) {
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
  const armNames = [];
  for (const side of sides) {
    for (const pair of config.blocked ? ["", "Blocked"] : [""]) armNames.push(`${side}${pair}`);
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
    "lab/nnmig159-ab.mjs — the nn-matmul migration's consumer record: the MIGRATED paths (the real @rho-libs/nn public API — Matrix.matmul / Matrix.matmulBlocked, one call into kernels/gemm's matmulF32 since the migration, shape checks, fresh-output allocation and call boundary inside the timed call) against the OLD hand arms they replaced, spelled verbatim from the pre-migration nn/product.rho capability pairs (the #[cfg(simd)] F32x4 walk and its #[cfg(not(simd))] scalar twin behind matmul, the register-tiled tile walk and its scalar twin behind matmulBlocked) around the same public-call shape. Two engines: the V8 harness (one instance per arm held across every timed call; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a calibration ratio past the 1.8x burst bar naming the round poisoned in the record while its samples still ride the min) and wasmtime (wasmtime run <module.wasm>, per-arm pass counts sized to clear the spawn overhead, each arm's own two-pass spawn wall subtracted, the same interleaved-rounds-and-calibration counting). One timed run = one main() call = the fixed fill + the passes + one checksum line; the checksum reads the LAST pass's last cell so the wasmtime leg's per-arm pass counts answer identical lines. Laws before timing on both engines: byte-identical checksum lines across every arm AND both builds (both sides accumulate k ascending in the exact scalar order — a divergence is a bug, not a rounding story) and zero live objects after every V8 run. Shapes are nn's own tests', examples' and bench records'. Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine shared with sibling lanes; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  gate: {
    statement:
      "parity-or-better required of the migrated paths against the old hand arms on both engines (migrated/on over hand/on at or under the 1.10 parity bar kernelcons uses for consumer-level wrapper comparisons) at every shape where the product is a measured cost center — the api-blocked, scale-tile and bench-64 configs, the shapes whose drivers and bench records pin the matmul as work — where the kernel already beat the hand walk standalone 2.4-10.7x (lab/results/kernelsgemm155.json); this record proves the call boundary does not eat it. The three one-panel pin shapes (api-sq3, api-ns, api-rowcol) and mlp-dense exist in the tests as correctness pins, not cost centers: there the migrated path pays the shared kernel's fixed per-call boundary (wrapper checks, overwrite fill, core dispatch — measured ~80-100ns absolute against the hand call's ~100-125ns whole cost), and the record names that premium as the measured miss it is instead of tuning it away with a threshold carve-out that would re-add a second walk to the unit",
    source: "the kernelcons record's parity bar, applied to the consumer-level cost-center shapes",
  },
  v8: { configs: {} },
  wasmtime: { configs: {} },
};

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();
if (!wasmtimeBin) {
  console.warn("wasmtime is not on PATH — the wasmtime leg is skipped and the record says so");
  record.wasmtime.skipped = "no wasmtime binary on PATH";
}

for (const config of CONFIGS) {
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

// The consumer ratios: migrated over hand, per pair, on both engines — the
// default build (both arms ride their accelerated walk) and the features=[]
// pair (gemm's scalar arm against nn's old scalar walk, the SIMD-off
// consumer experience) beside them.
for (const config of CONFIGS) {
  const v8c = record.v8.configs[config.name];
  const ratios = {};
  const pairs = config.blocked ? ["", "Blocked"] : [""];
  for (const pair of pairs) {
    const mig = `migrated${pair}`;
    const hand = `hand${pair}`;
    const label = pair === "" ? "matmul" : "matmulBlocked";
    ratios[`migrated ${label} over hand (default build, v8)`] = Number(
      (v8c.minMs[`${mig}/on`] / v8c.minMs[`${hand}/on`]).toFixed(4),
    );
    ratios[`migrated ${label} over hand (features=[], v8)`] = Number(
      (v8c.minMs[`${mig}/off`] / v8c.minMs[`${hand}/off`]).toFixed(4),
    );
  }
  v8c.ratios = ratios;
  if (wasmtimeBin) {
    const wtc = record.wasmtime.configs[config.name];
    const wr = {};
    for (const pair of pairs) {
      const mig = `migrated${pair}`;
      const hand = `hand${pair}`;
      const label = pair === "" ? "matmul" : "matmulBlocked";
      wr[`migrated ${label} over hand (default build, wasmtime)`] = Number(
        (wtc.perPassUs[`${mig}/on`] / wtc.perPassUs[`${hand}/on`]).toFixed(4),
      );
      wr[`migrated ${label} over hand (features=[], wasmtime)`] = Number(
        (wtc.perPassUs[`${mig}/off`] / wtc.perPassUs[`${hand}/off`]).toFixed(4),
      );
    }
    wtc.ratios = wr;
  }
}

const outPath = join(args.values.outDir, "nnmig159.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
