// The chunked data-parallel probe harness (the Parallelism lever's
// phase 2): measures the chunked data-parallel lane — workers processing
// disjoint slices of f32 data through the 4 KiB shared region, the region
// being the only bytes that cross a thread — against the serial loop, and
// records the committed A/B under lab/results/.
//
//   node lab/threads-parallel/run.mjs                    # table to stdout, nothing written
//   node lab/threads-parallel/run.mjs --out <record>     # write the JSON record (and the
//                                                # .quiet.json sidecar when quiet)
//
// Method — the house one (lab/notes/wall-measurement-recipe.md): one untimed
// pilot spawn per variant (also the functional leg: the printed checksum is
// held against the JavaScript replicas below), then 3 warm-up spawns and 9
// timed spawns (min reported), then a churn re-check of 3 further spawns
// whose min must stay within 1.5x of the batch min. Each timed unit is one
// `rho run` process on a prebuilt module: the compile is out of the timed
// unit; the process spawn (~100 ms, measured separately as spawn_baseline)
// is inside it and cancels in the within-record ratios, which are the ONLY
// claims this record makes — the machine carrying ten concurrent jobs is
// rarely quiet, so the record names its load and the calibration and leaves absolute walls to a
// quiet re-take (the ledger row's retake plan).
//
// Exactness legs, all through the real pipeline and pool:
//   map    — the pooled run's checksum must equal the serial program's for
//            the same constants (elementwise map, bit-exact), and itself
//            run to run;
//   reduce — the pooled total legitimately differs from the serial loop's
//            (different association), so the replica here recomputes each
//            program's EXACT association — serial: element order; pooled:
//            per-worker slices in chunk order folded in worker-id order —
//            and requires bit equality, run to run and across the batch.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";
import {
  CALIBRATION_LOAD_FACTOR,
  calibrationReading,
} from "../../packages/compiler/dist/src/calibration.js";
import { compileProject, readSharedMemoryImport } from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const QUIET_LOADAVG_1M = 1.5;

const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 ? resolve(process.argv[outArg + 1]) : undefined;

// ------------------------------------------------------- the variants --

// Each variant rewrites the probe's const functions (the fir.rho
// size-function convention) into a temp project and compiles it once.
const VARIANTS = [
  { family: "map", pool: 0, niter: 1, reps: 30 },
  { family: "map", pool: 2, niter: 1, reps: 30 },
  { family: "map", pool: 4, niter: 1, reps: 30 },
  { family: "map", pool: 0, niter: 16, reps: 30 },
  { family: "map", pool: 2, niter: 16, reps: 30 },
  { family: "map", pool: 4, niter: 16, reps: 30 },
  { family: "map", pool: 0, niter: 128, reps: 12 },
  { family: "map", pool: 2, niter: 128, reps: 12 },
  { family: "map", pool: 4, niter: 128, reps: 12 },
  { family: "reduce", pool: 0, reps: 30 },
  { family: "reduce", pool: 2, reps: 30 },
  { family: "reduce", pool: 4, reps: 30 },
];

function rewriteConsts(source, variant) {
  // Each rewrite applies to the ACCUMULATED source — a chain over the
  // original would let the last rewrite silently discard the earlier ones
  // (the first measurement run's parallel niter variants ran the niter=1
  // kernel exactly this way; the exactness leg caught it).
  const setFn = (src, name, value) => {
    const re = new RegExp(`fn ${name}\\(\\) -> i32 \\{\\n  \\d+\\n\\}`);
    if (!re.test(src)) throw new Error(`run.mjs: the ${name}() const shape moved in the probe source`);
    return src.replace(re, `fn ${name}() -> i32 {\n  ${value}\n}`);
  };
  let out = setFn(source, "reps", variant.reps);
  if (variant.family === "map") out = setFn(out, "niter", variant.niter);
  if (variant.pool > 0) out = setFn(out, "workers", variant.pool);
  return out;
}

function compile(variant) {
  const serial = variant.pool === 0;
  const file = `${variant.family}${serial ? "" : "-par"}.rho`;
  const source = rewriteConsts(readFileSync(join(HERE, file), "utf8"), variant);
  const path = join(mkdtempSync(join(os.tmpdir(), "rho-threads-parallel-")), "prog.rho");
  writeFileSync(path, source);
  const result = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    build: { features: ["threads"] },
  });
  if (!result.result.ok) {
    throw new Error(`compile failed (${file}):\n${result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
  }
  const wasmPath = `${path}.wasm`;
  writeFileSync(wasmPath, result.result.wasm);
  return { wasmPath, checksumPath: path };
}

// ------------------------------------------------- the JS checksum replicas --
// Each replica runs the exact instruction association its rho twin runs:
// the same LCG words, Math.fround at every f32 step, f64 accumulation in
// the same order, and the same i64 wrap of the bit-pattern sums. The
// reduce replicas answer the PRINTED line directly: the pooled program
// folds once at the end, the serial program accumulates per-rep totals.

const SAMPLES = 2000000;
const REPS = 30;

function fill(n) {
  const xs = new Float32Array(n);
  const scale = Math.fround(1 / 8388608);
  const half = Math.fround(0.5);
  let state = 123456789 | 0;
  for (let i = 0; i < n; i++) {
    state = (state * 1664525 + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    // u is exact in f32; the rho expression rounds the product and the
    // subtraction, one fround each.
    xs[i] = Math.fround(Math.fround(u * scale) - half);
  }
  return xs;
}

const wrap32 = (b32) => {
  let b64 = BigInt(b32);
  if (b64 < 0n) b64 += 4294967296n;
  return b64;
};

function f32Bits(x) {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, x, true);
  return view.getInt32(0, true);
}

const f64Bits = (x) => new BigInt64Array(new Float64Array([x]).buffer)[0];

// The map checksum over all reps: niter f32 Horner steps per element, the
// i64 wrap sum of every output's raw f32 bit pattern. Both the serial and
// the pooled program print this exact value (the map is elementwise).
function mapChecksum(niter, reps) {
  const ka = Math.fround(1 + 1e-7);
  const kb = Math.fround(0.25);
  let acc = 0n;
  for (let r = 0; r < reps; r++) {
    const xs = fill(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) {
      let y = xs[i];
      for (let k = 0; k < niter; k++) y = Math.fround(Math.fround(y * ka) + kb);
      xs[i] = y;
    }
    for (let i = 0; i < SAMPLES; i++) acc += wrap32(f32Bits(xs[i]));
  }
  return acc;
}

// The serial reduce: element order, f64 accumulation, per-rep totals'
// signed bit patterns added with i64 wrap (the rho side accumulates the
// signed i64 readings too — an f64 pattern cannot widen into an unsigned
// i64 the way an f32 pattern does, so both sides stay signed).
function reduceSerialChecksum(reps) {
  let acc = 0n;
  for (let r = 0; r < reps; r++) {
    const xs = fill(SAMPLES);
    let sum = 0;
    for (let i = 0; i < SAMPLES; i++) sum += Math.fround(Math.fround(xs[i] * xs[i]));
    acc = BigInt.asIntN(64, acc + f64Bits(sum));
  }
  return acc;
}

// The pooled reduce's exact association: per worker w, the f64 partial
// accumulates over every chunk of every rep (slice of chunk c ascending),
// and the fold runs in worker-id order. Mirrors the program's
// sliceStart/sliceLen and its region CAP.
function reduceParChecksum(workers, reps) {
  const CAP = 1008;
  const chunks = Math.ceil(SAMPLES / CAP);
  const sliceStart = (count, w, id) => {
    const base = Math.trunc(count / w);
    const rem = count % w;
    return id * base + Math.min(id, rem);
  };
  const sliceLen = (count, w, id) => Math.trunc(count / w) + (id < count % w ? 1 : 0);
  const partials = new Array(workers).fill(0);
  for (let r = 0; r < reps; r++) {
    const xs = fill(SAMPLES);
    for (let c = 0; c < chunks; c++) {
      const off = c * CAP;
      const count = Math.min(CAP, SAMPLES - off);
      for (let w = 0; w < workers; w++) {
        const start = sliceStart(count, workers, w);
        const end = start + sliceLen(count, workers, w);
        let s = partials[w];
        for (let i = start; i < end; i++) s += Math.fround(Math.fround(xs[off + i] * xs[off + i]));
        partials[w] = s;
      }
    }
  }
  let total = 0;
  for (let w = 0; w < workers; w++) total += partials[w];
  return f64Bits(total);
}


// ------------------------------------------------------------ the gate --

const calibration = calibrationReading();
const load1 = os.loadavg()[0];
const load15 = os.loadavg()[2];
const quiet = calibration.verdict === "healthy" && load1 < QUIET_LOADAVG_1M;

// ------------------------------------------------------------ the run --

function runWasm(wasmPath, pool) {
  const args = pool > 0 ? ["run", "--workers", String(pool), wasmPath] : ["run", wasmPath];
  const t0 = performance.now();
  const run = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  const wall = performance.now() - t0;
  if (run.status !== 0) {
    throw new Error(`rho run failed (pool ${pool}):\n${run.stderr || run.stdout}`);
  }
  const match = /checksum (-?\d+)/.exec(run.stdout);
  if (match === null) throw new Error(`no checksum line in:\n${run.stdout}`);
  return { wall, checksum: BigInt(match[1]) };
}

const spawnBaseline = (() => {
  // One trivial module's spawn+run wall, recorded so a reader can see the
  // process floor under every number (the ratios cancel it; the record
  // states it anyway).
  const dir = mkdtempSync(join(os.tmpdir(), "rho-threads-parallel-base-"));
  const path = join(dir, "tiny.rho");
  const source = `fn main() -> i32 { 0 }\n`;
  const built = compileProject(source, { path, resolve: diskResolver(), scopes: stdScopes(dirname(path)) });
  if (!built.result.ok) throw new Error(`tiny compile failed: ${built.result.diagnostics.map((d) => d.message).join("; ")}`);
  const wasmPath = `${path}.wasm`;
  writeFileSync(wasmPath, built.result.wasm);
  const t0 = performance.now();
  const run = spawnSync(process.execPath, [CLI, "run", wasmPath], { encoding: "utf8" });
  const wall = performance.now() - t0;
  if (run.status !== 0) throw new Error(`tiny run failed: ${run.stderr}`);
  return wall;
})();

const expected = {
  map: {
    1: mapChecksum(1, 30),
    16: mapChecksum(16, 30),
    128: mapChecksum(128, 12),
  },
  reduce: {
    serial: reduceSerialChecksum(REPS),
    2: reduceParChecksum(2, REPS),
    4: reduceParChecksum(4, REPS),
  },
};

const kernels = {};
let exactnessFailures = 0;

for (const variant of VARIANTS) {
  const name = variant.family === "map"
    ? `map:${variant.pool === 0 ? "serial" : `w${variant.pool}`}:niter${variant.niter}`
    : `reduce:${variant.pool === 0 ? "serial" : `w${variant.pool}`}`;
  const { wasmPath } = compile(variant);

  // The pilot: functional leg + reps sanity (also a warm-up).
  const pilot = runWasm(wasmPath, variant.pool);
  const want = variant.family === "map"
    ? expected.map[variant.niter]
    : variant.pool === 0
      ? expected.reduce.serial
      : expected.reduce[variant.pool];
  if (pilot.checksum !== want) {
    console.error(`${name}: CHECKSUM MISMATCH — program ${pilot.checksum}, replica ${want}`);
    exactnessFailures += 1;
  }

  const batch = [];
  for (let i = 0; i < 3; i++) batch.push(runWasm(wasmPath, variant.pool).wall);
  for (let i = 0; i < 9; i++) batch.push(runWasm(wasmPath, variant.pool).wall);
  const timed = batch.slice(3);
  const best = Math.min(...timed);
  const sorted = [...timed].sort((a, b) => a - b);
  const median = sorted[4];
  const reBatch = [];
  for (let i = 0; i < 3; i++) reBatch.push(runWasm(wasmPath, variant.pool).wall);
  const reMin = Math.min(...reBatch);
  kernels[name] = {
    pool: variant.pool,
    niter: variant.niter ?? null,
    reps: variant.reps,
    checksum: pilot.checksum.toString(),
    best_ms: best,
    median_ms: median,
    batch_ms: timed.map((x) => Math.round(x * 1000) / 1000),
    churn_re_min_ms: reMin,
    churn_guard: reMin <= best * 1.5 ? "pass" : "fail",
  };
  rmSync(dirname(wasmPath), { recursive: true, force: true });
}

// The record's ratios (within-record, the only claims): pooled best over
// the serial best of the same family and constants.
const ratioOf = (key, baseKey) => {
  if (kernels[baseKey] === undefined || kernels[key] === undefined) return null;
  return Math.round((kernels[key].best_ms / kernels[baseKey].best_ms) * 1000) / 1000;
};
for (const niter of [1, 16, 128]) {
  kernels[`map:w2:niter${niter}`].ratio_vs_serial = ratioOf(`map:w2:niter${niter}`, `map:serial:niter${niter}`);
  kernels[`map:w4:niter${niter}`].ratio_vs_serial = ratioOf(`map:w4:niter${niter}`, `map:serial:niter${niter}`);
}
kernels["reduce:w2"].ratio_vs_serial = ratioOf("reduce:w2", "reduce:serial");
kernels["reduce:w4"].ratio_vs_serial = ratioOf("reduce:w4", "reduce:serial");

// The max-pages leg: the shared-memory ceiling path at twice the default —
// the module declares initial/maximum and the pool runs it exactly.
const maxPagesLeg = (() => {
  const variant = { family: "map", pool: 2, niter: 1, reps: 1 };
  const serial = variant.pool === 0;
  const file = `${variant.family}${serial ? "" : "-par"}.rho`;
  const source = rewriteConsts(readFileSync(join(HERE, file), "utf8"), variant);
  const path = join(mkdtempSync(join(os.tmpdir(), "rho-threads-parallel-max-")), "prog.rho");
  writeFileSync(path, source);
  const built = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    build: { features: ["threads"], maxPages: 512 },
  });
  if (!built.result.ok) throw new Error(`max-pages compile failed: ${built.result.diagnostics.map((d) => d.message).join("; ")}`);
  const limits = readSharedMemoryImport(built.result.wasm);
  const wasmPath = `${path}.wasm`;
  writeFileSync(wasmPath, built.result.wasm);
  const run = runWasm(wasmPath, 2);
  rmSync(dirname(wasmPath), { recursive: true, force: true });
  return {
    declared_pages: { initial: limits.initial, maximum: limits.maximum },
    checksum: run.checksum.toString(),
    checksum_matches: run.checksum === mapChecksum(1, 1),
  };
})();

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.type()} ${os.arch()} ${os.cpus().length} cores`,
  node: process.version,
  method:
    "per variant: 1 untimed pilot (the functional leg: the printed checksum is held against the JS " +
    "replica of the program's exact association), then 3 warm-up spawns and 9 timed spawns of " +
    "`rho run` on the prebuilt module (min reported), then a churn re-check of 3 spawns whose min " +
    "must stay within 1.5x of the batch min; the timed unit includes one CLI process spawn, " +
    "measured separately as spawn_baseline_ms — it cancels in the within-record ratios",
  calibration: {
    ratio: Math.round(calibration.ratio * 1000) / 1000,
    verdict: calibration.verdict,
    band: CALIBRATION_LOAD_FACTOR,
  },
  load_1m: Math.round(load1 * 100) / 100,
  load_15m: Math.round(load15 * 100) / 100,
  quiet,
  load_note: quiet
    ? "taken inside the recipe's quiet window (calibration healthy, load < 1.5)"
    : "TAKEN UNDER LOAD — the machine was busy with ten concurrent jobs (load named above, calibration reading named above); " +
        "the ONLY claims this record makes are the within-record ratio_vs_serial fields, and a quiet re-take " +
        "should precede quoting any absolute wall",
  spawn_baseline_ms: Math.round(spawnBaseline * 1000) / 1000,
  exactness: {
    map_bit_exact_vs_serial: exactnessFailures === 0,
    note:
      "map: pooled checksum == serial checksum == the JS replica (bit-exact, all niter, both pools); " +
      "reduce: pooled total == the JS replica of the worker-id-order fold, serial total == the JS replica " +
      "of the element-order loop (different associations, each bit-pinned)",
  },
  max_pages_leg: {
    ...maxPagesLeg,
    note:
      "[build].max-pages raises the shared memory's DECLARED maximum (the grow ceiling the importing " +
      "host creates the Memory with), NOT the 4 KiB shared region — the region's size is the emitter " +
      "constant SHARED_REGION_BYTES (packages/compiler/src/wasm/emit/layout.ts); this leg pins the " +
      "ceiling path at 512 pages (32 MiB) and the run's exactness under it",
  },
  kernels,
};

const table = Object.entries(kernels)
  .map(([name, k]) => {
    const ratio = k.ratio_vs_serial === undefined ? "" : `  x${k.ratio_vs_serial.toFixed(3)} vs serial`;
    return `${name.padEnd(24)} best ${k.best_ms.toFixed(1)}ms  median ${k.median_ms.toFixed(1)}ms  churn ${k.churn_guard}${ratio}`;
  })
  .join("\n");
console.log(`threads phase-2 probe — calibration ${calibration.ratio.toFixed(2)}x, load ${load1.toFixed(2)} (15m ${load15.toFixed(2)}), spawn floor ${spawnBaseline.toFixed(0)}ms`);
console.log(table);
console.log(`max-pages leg: declared ${JSON.stringify(maxPagesLeg.declared_pages)}, checksum exact: ${maxPagesLeg.checksum_matches}`);
console.log(`map exactness (pooled == serial == replica): ${exactnessFailures === 0 ? "ok" : `FAILED (${exactnessFailures})`}`);
if (!quiet) console.log("machine NOT quiet — record (if written) is load-caveated; within-record ratios only");

if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written: ${outPath}`);
  if (quiet) {
    const sidecar = {
      takenAt: new Date().toISOString(),
      calibration: { ratio: Math.round(calibration.ratio * 1000) / 1000, verdict: calibration.verdict },
      loadavg: { "1m": Math.round(load1 * 100) / 100, "15m": Math.round(load15 * 100) / 100 },
      node: process.version,
    };
    writeFileSync(`${outPath.replace(/\.json$/, "")}.quiet.json`, `${JSON.stringify(sidecar, null, 2)}\n`);
    console.log(`quiet sidecar written: ${outPath.replace(/\.json$/, "")}.quiet.json`);
  }
}
if (exactnessFailures > 0) process.exit(1);
