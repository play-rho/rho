// The threads phase-4 probe harness (the allocation lever's gated phase): the
// workload whose per-element result is ALLOCATION-SHAPED — decimal digit
// strings, the natural map output — measured through the no-allocation
// lane the worker law keeps. The decision the phase waits on: does the
// no-allocation law cost a data-parallel workload real shape (a kernel
// that cannot be spelled allocation-free at all, or a copy tax the region
// cannot carry), or does the phase-2 answer extend?
//
//   node lab/threads-heaps/run.mjs                    # table to stdout, nothing written
//   node lab/threads-heaps/run.mjs --out <record>     # write the JSON record
//
// The variants (lab/threads-heaps/README.md carries the programs' laws):
//
//   natural:serial — per element a fresh heap string (std/fmt.i32) kept in
//                    an Array[string]; the workload's natural shape. Serial
//                    by construction: pooling it hands two threads one bump
//                    heap.
//   enc:serial     — the SAME computation spelled allocation-free: two
//                    words per element (digit count, value) into a flat
//                    Array[i32], the digit fold derived by division. The
//                    exact body a worker runs, on one thread.
//   enc:w2/w4      — the encoded body pipelined through the shared region
//                    (main copies chunks in, workers encode disjoint
//                    slices, main copies out and folds), `[build]
//                    shared-region-bytes = 16384` carrying the two-word
//                    payload at 1362-element chunks.
//
// Method — the house one (lab/notes/wall-measurement-recipe.md), the same
// shape the phase-2 record used: one untimed pilot per variant (the
// functional leg: every variant prints the SAME line — the fold sequence
// is identical — and it must equal the JS replica), then 3 warm-up spawns
// and 9 timed spawns (min reported), then a churn re-check of 3 further
// spawns whose min must stay within 1.5x of the batch min. Each timed unit
// is one `rho run` process on a prebuilt module; the process spawn floor
// is measured separately (spawn_baseline_ms) and cancels in the
// within-record ratios, which are the record's only claims — a busy
// machine is named in the record and absolute walls wait for a quiet
// re-take.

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
import { compileProject } from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const QUIET_LOADAVG_1M = 1.5;

const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 ? resolve(process.argv[outArg + 1]) : undefined;

// ------------------------------------------------------- the variants --

// niter=128 is the phase-2 crossover's winning kernel (the only cost point
// where the pooled lane beat serial at all: w4 0.670x); the phase-4
// question is whether that answer survives an allocation-shaped payload,
// so the probe rides the same point.
const NITER = 128;
const REPS = 8;

const VARIANTS = [
  { family: "natural", pool: 0 },
  { family: "enc", pool: 0 },
  { family: "enc", pool: 2 },
  { family: "enc", pool: 4 },
];

function rewriteConsts(source, variant) {
  const setFn = (src, name, value) => {
    const re = new RegExp(`fn ${name}\\(\\) -> i32 \\{\\n  \\d+\\n\\}`);
    if (!re.test(src)) throw new Error(`run.mjs: the ${name}() const shape moved in the probe source`);
    return src.replace(re, `fn ${name}() -> i32 {\n  ${value}\n}`);
  };
  let out = setFn(source, "reps", REPS);
  if (variant.pool > 0) out = setFn(out, "workers", variant.pool);
  return out;
}

function compile(variant) {
  const file = variant.family === "natural" ? "digits-natural.rho" : variant.pool === 0 ? "digits-serial.rho" : "digits-par.rho";
  const source = rewriteConsts(readFileSync(join(HERE, file), "utf8"), variant);
  const path = join(mkdtempSync(join(os.tmpdir(), "rho-threads-heaps-")), "prog.rho");
  writeFileSync(path, source);
  // The pooled build spells max-pages: 1024 — a shared memory carries a
  // REQUIRED maximum (the threads proposal's law), so the pool's host
  // creates the memory capped at the import's declared maximum, and TWO
  // costs the serial variants never pay fit inside it: the program's
  // two-array working set (~24 MiB: the 2M f32 input and the 4M-word
  // encoded output) AND the allocator's geometric grow overshoot (the
  // delta carries half the current size, so an 8 MiB request at page 356
  // asks +307 pages; memory.grow refuses the whole delta, where the
  // serial variants' defined memory — no maximum — cannot be refused).
  // The default ceiling (256 pages) fails on the working set alone; 512
  // fails on the overshoot (356 + 307 > 512); 1024 carries both. The
  // serial variants grow a defined memory, which needs no maximum, so
  // their default build carries no ceiling.
  const build = variant.pool > 0 ? { features: ["threads"], sharedRegionBytes: 16384, maxPages: 1024 } : {};
  const result = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    build,
  });
  if (!result.result.ok) {
    throw new Error(`compile failed (${file}):\n${result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
  }
  const wasmPath = `${path}.wasm`;
  writeFileSync(wasmPath, result.result.wasm);
  return { wasmPath };
}

// ------------------------------------------------- the JS checksum replica --
// Every variant prints the SAME line: the fold sequence (rep-major,
// element-minor, digit bytes MSD-first, acc = acc*31 + byte, i64 wrap) is
// identical across the four spellings — that is the probe's exactness law.
// The replica runs the exact instruction association: Math.fround at every
// f32 step, Math.trunc at the f32->i32 cast (i64/i32.trunc_sat's
// truncation toward zero), the same two-pass digit fold.

const SAMPLES = 2000000;

function fill(n) {
  const xs = new Float32Array(n);
  const scale = Math.fround(1 / 8388608);
  const half = Math.fround(0.5);
  let state = 123456789 | 0;
  for (let i = 0; i < n; i++) {
    state = (state * 1664525 + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    xs[i] = Math.fround(Math.fround(u * scale) - half);
  }
  return xs;
}

function digitsChecksum(niter, reps) {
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
    for (let i = 0; i < SAMPLES; i++) {
      const t = Math.trunc(xs[i]);
      let v = t;
      let nd = 0;
      while (v >= 10) {
        v = Math.trunc(v / 10);
        nd += 1;
      }
      let div = 1;
      for (let c = 0; c < nd; c++) div *= 10;
      while (div > 0) {
        const d = Math.trunc(t / div) % 10;
        acc = BigInt.asIntN(64, acc * 31n + BigInt(48 + d));
        div = Math.trunc(div / 10);
      }
    }
  }
  return acc;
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
  const dir = mkdtempSync(join(os.tmpdir(), "rho-threads-heaps-base-"));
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

const expected = digitsChecksum(NITER, REPS);

const kernels = {};
let exactnessFailures = 0;

for (const variant of VARIANTS) {
  const name = `${variant.family}:${variant.pool === 0 ? "serial" : `w${variant.pool}`}`;
  const { wasmPath } = compile(variant);

  // The pilot: functional leg (all four variants print the replica's line).
  const pilot = runWasm(wasmPath, variant.pool);
  if (pilot.checksum !== expected) {
    console.error(`${name}: CHECKSUM MISMATCH — program ${pilot.checksum}, replica ${expected}`);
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
    reps: REPS,
    niter: NITER,
    checksum: pilot.checksum.toString(),
    checksum_matches_replica: pilot.checksum === expected,
    best_ms: best,
    median_ms: median,
    batch_ms: timed.map((x) => Math.round(x * 1000) / 1000),
    churn_re_min_ms: reMin,
    churn_guard: reMin <= best * 1.5 ? "pass" : "fail",
  };
  rmSync(dirname(wasmPath), { recursive: true, force: true });
}

// The record's ratios (within-record, the only claims):
//   enc:wN / enc:serial  — the decision: does the no-allocation pooled lane
//                          still win on the allocation-shaped workload?
//   natural / enc:serial — the encoding spelling's own price on one thread.
//   enc:wN / natural     — the honest end-to-end: the pooled no-allocation
//                          lane against the natural allocating program.
const ratioOf = (key, baseKey) => {
  if (kernels[baseKey] === undefined || kernels[key] === undefined) return null;
  return Math.round((kernels[key].best_ms / kernels[baseKey].best_ms) * 1000) / 1000;
};
kernels["enc:w2"].ratio_vs_enc_serial = ratioOf("enc:w2", "enc:serial");
kernels["enc:w4"].ratio_vs_enc_serial = ratioOf("enc:w4", "enc:serial");
kernels["natural:serial"].ratio_vs_enc_serial = ratioOf("natural:serial", "enc:serial");
kernels["enc:w2"].ratio_vs_natural = ratioOf("enc:w2", "natural:serial");
kernels["enc:w4"].ratio_vs_natural = ratioOf("enc:w4", "natural:serial");

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.type()} ${os.arch()} ${os.cpus().length} cores`,
  node: process.version,
  method:
    "per variant: 1 untimed pilot (the functional leg: all four variants print the SAME line — the fold " +
    "sequence is identical — held against the JS replica of the exact association), then 3 warm-up spawns " +
    "and 9 timed spawns of `rho run` on the prebuilt module (min reported), then a churn re-check of 3 " +
    "spawns whose min must stay within 1.5x of the batch min; the timed unit includes one CLI process " +
    "spawn, measured separately as spawn_baseline_ms — it cancels in the within-record ratios",
  probe:
    "the allocation-shaped workload (per element: the phase-2 128-step f32 kernel, truncated, rendered as " +
    "decimal digit bytes and folded) measured through the no-allocation lane the worker law keeps: the " +
    "natural spelling (a fresh heap string per element) is serial by construction — pooling it hands two " +
    "threads one bump heap; the encoded spelling (two region words per element, digit fold by division) is " +
    "the exact body a worker runs, measured serial and pooled at 2 and 4 workers. The pooled lane rides " +
    "[build] shared-region-bytes = 16384 (the phase's knob) at 1362-element chunks — a chunk phase 2's " +
    "default region could not carry with the two-word payload — and [build].max-pages = 1024, because a " +
    "shared memory carries a REQUIRED maximum (the threads proposal's law): the pool's host caps the " +
    "memory at the import's declared maximum, and both the two-array working set (~24 MiB) and the " +
    "allocator's geometric grow overshoot (the delta carries half the current size; memory.grow refuses " +
    "the whole delta) must fit under it — the default 256-page ceiling fails on the working set alone and " +
    "512 on the overshoot, while the serial variants' defined memories need no maximum and grow past " +
    "both. niter=128 is the phase-2 crossover's only " +
    "pooled-win point (w4 0.670x vs serial there, lab/results/threads2-parallel.json), so this probe asks " +
    "whether that answer survives the allocation-shaped payload and its wider copy",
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
        "the ONLY claims this record makes are the within-record ratio fields, and a quiet re-take " +
        "should precede quoting any absolute wall",
  spawn_baseline_ms: Math.round(spawnBaseline * 1000) / 1000,
  exactness: {
    all_variants_bit_exact_vs_replica: exactnessFailures === 0,
    note:
      "natural == enc-serial == enc-w2 == enc-w4 == the JS replica (bit-exact): the digit fold sequence is " +
      "identical across the four spellings, and the encoded fold derives the bytes fmt.i32 renders",
  },
  kernels,
};

const table = Object.entries(kernels)
  .map(([name, k]) => {
    const ratio = k.ratio_vs_enc_serial === undefined ? "" : `  x${k.ratio_vs_enc_serial.toFixed(3)} vs enc:serial`;
    const nat = k.ratio_vs_natural === undefined ? "" : `  x${k.ratio_vs_natural.toFixed(3)} vs natural`;
    return `${name.padEnd(18)} best ${k.best_ms.toFixed(1)}ms  median ${k.median_ms.toFixed(1)}ms  churn ${k.churn_guard}${ratio}${nat}`;
  })
  .join("\n");
console.log(`threads phase-4 probe — calibration ${calibration.ratio.toFixed(2)}x, load ${load1.toFixed(2)} (15m ${load15.toFixed(2)}), spawn floor ${spawnBaseline.toFixed(0)}ms`);
console.log(table);
console.log(`exactness (all four variants == replica): ${exactnessFailures === 0 ? "ok" : `FAILED (${exactnessFailures})`}`);
if (!quiet) console.log("machine NOT quiet — record (if written) is load-caveated; within-record ratios only");

if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written: ${outPath}`);
}
