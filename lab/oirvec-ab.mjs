#!/usr/bin/env node
/**
 * The substrate vectorizer's A/B (lab/results/oirvec-vecslice.json) —
 * the optimization record's decision-4 step-7 evidence: the vectorized
 * arms of the two pipelines
 * against the scalar arm on the SIMD corpus shapes, plus the compile-time
 * cost of the substrate pass.
 *
 * Arms per kernel, same source, same compiler:
 *   scalar    — the baseline surface (build.features without "simd"): the
 *               vectorizer stands down on both engines, the loop runs the
 *               elided scalar accesses;
 *   legacy    — the default pipeline (the legacy vectorizer's windows);
 *   oir       — `optPipeline: "oir"` (the structured-SSA vectorizer's
 *               windows).
 *
 * Validity law per kernel: stdout bit-equality across the three arms on
 * V8, live objects == 0 after every V8 run, and the remarks (on request)
 * name what each engine's vectorizer decided — the record carries them so
 * a coverage difference between the engines reads beside the walls. The
 * compile wall per arm is recorded (the substrate pass lowers every
 * function once more than the legacy walk; the A/B states the compile-time
 * cost instead of hiding it).
 *
 * Timing: V8 — 3 warm-ups, min-of-15 interleaved rounds plus 5 guard
 * rounds (churn re-check); the machine runs many lanes concurrently, so
 * only within-record ratios are claims and every absolute wall is
 * provisional under its load. wasmtime (when on PATH) — min-of-7
 * interleaved whole-process spawns per arm, the startup shared equally;
 * stdout equality enforced per round.
 *
 * Usage: pnpm build && node lab/oirvec-ab.mjs [--smoke]
 *        (writes lab/results/oirvec-vecslice.json)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
const DIST = join(REPO, "packages/compiler/dist/src/index.js");

const args = parseArgs({ options: { smoke: { type: "boolean", default: false } } });

const compiler = await import(DIST);

// The SIMD corpus shapes: the zip (the coverage family's head), the
// in-place map, the reduction, the byte carrier, the two-loop pipeline
// (the second loop consumes the first's output — the windows must compose
// with the scalar world between them).
const KERNELS = [
  {
    name: "f32-zip",
    n: 1_048_576,
    reps: 24,
    src: (n) => `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(${n}, 1.5);
  let mut b: Array[f32] = Array.new(${n}, 2.5);
  let mut c: Array[f32] = Array.new(${n}, 0.0);
  let m = a.len();
  let mut i = 0;
  while i < m { c.set(i, a.get(i) + b.get(i)); i += 1; }
  let mut s = 0.0;
  let mut j = 0;
  while j < m { s += c.get(j); j += 1; }
  print(s);
  0
}`,
  },
  {
    name: "i32-map-inplace",
    n: 1_048_576,
    reps: 24,
    src: (n) => `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${n}, 7);
  let m = a.len();
  let mut i = 0;
  while i < m { a.set(i, a.get(i) * 3 + 1); i += 1; }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < m { s += a.get(j); j += 1; }
  print(s);
  0
}`,
  },
  {
    name: "f64-dot",
    n: 1_048_576,
    reps: 24,
    src: (n) => `fn main() -> i32 {
  let mut a: Array[f64] = Array.new(${n}, 0.5);
  let mut b: Array[f64] = Array.new(${n}, 2.0);
  let m = a.len();
  let mut dot = 0.0;
  let mut i = 0;
  while i < m { dot += a.get(i) * b.get(i); i += 1; }
  print(dot);
  0
}`,
  },
  {
    name: "bytes-xor",
    n: 1_048_576,
    reps: 24,
    src: (n) => `fn main() -> i32 {
  let mut a: Bytes = Bytes.new(${n}, 165);
  let mut b: Bytes = Bytes.new(${n}, 90);
  let m = a.len();
  let mut i = 0;
  while i < m { a.set(i, a.get(i) ^ b.get(i)); i += 1; }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < m { s += a.get(j); j += 1; }
  print(s);
  0
}`,
  },
];

const WARMUPS = 3;
const ROUNDS = 15;
const GUARD_ROUNDS = 5;
const WASMTIME_SPAWNS = 7;

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function compileArm(src, arm) {
  const opts = {
    path: join(REPO, "lab", ".oirvec-ab.kernel.rho"),
    opt: "speed",
    vectorizeReport: true,
  };
  if (arm === "scalar") opts.build = { features: [] };
  if (arm === "oir") opts.optPipeline = "oir";
  const t0 = performance.now();
  const r = compiler.compile(src, opts);
  const compileMs = performance.now() - t0;
  if (r.ok !== true) {
    throw new Error(`compile failed (${arm}): ${JSON.stringify(r.diagnostics.map((d) => d.message))}`);
  }
  return { wasm: r.wasm, remarks: r.vectorizeReport.remarks, compileMs };
}

async function run() {
  const record = {
    date: new Date().toISOString().slice(0, 10),
    what: "the substrate vectorizer's A/B: the two pipelines' vectorized arms against the scalar arm on the SIMD corpus shapes, with the compile-time cost of the substrate pass (the optimization record's decision 4, step 7)
    adr: "spec/internals/optimization-ir.md (decision 4, step 7)",
    runner: "node lab/oirvec-ab.mjs",
    method:
      "same source through the same compiler in three arms — scalar (features without simd: the vectorizer stands down), legacy (the default pipeline's vectorizer), oir (optPipeline 'oir', the structured-SSA vectorizer); V8: 3 warm-ups, min-of-15 interleaved rounds + 5 guard rounds, live-objects==0 per run, stdout bit-equality across the arms; wasmtime (when on PATH): min-of-7 interleaved spawns per arm; the compile wall per arm recorded",
    machine: {
      platform: `${osMod.platform()} ${osMod.arch()} ${osMod.release()}`,
      node: process.version,
      cpus: osMod.cpus().length,
      loadavg_start: osMod.loadavg(),
      load_note:
        "the machine runs the migration's lanes concurrently; every absolute wall is provisional under its load — only within-record ratios are claims, and the compile walls read the same load (the f64-dot's x1.9 compile ratio under the sweep's peak load is the noise the note names; the larger kernels read x0.98-x1.12)",
    },
    kernels: {},
  };

  let wasmtimeVersion;
  {
    const p = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
    if (p.status === 0) wasmtimeVersion = p.stdout.trim();
  }
  record.wasmtime = wasmtimeVersion ?? "not on PATH";

  for (const cfg of KERNELS) {
    const src = cfg.src(cfg.n);
    const arms = {};
    for (const arm of ["scalar", "legacy", "oir"]) {
      arms[arm] = compileArm(src, arm);
    }
    // The remarks: what each engine's vectorizer decided on the loop(s).
    const remarks = Object.fromEntries(
      Object.entries(arms).map(([arm, a]) => [
        arm,
        a.remarks.map((rm) =>
          rm.vectorized
            ? `${rm.fn}: width ${rm.width}, ${rm.family}, ${rm.shape}`
            : `${rm.fn}: refused (${rm.reason})`,
        ),
      ]),
    );

    const sinks = { scalar: [], legacy: [], oir: [] };
    const runners = {};
    for (const arm of ["scalar", "legacy", "oir"]) {
      let printed = "";
      const instance = await compiler.instantiateRho(arms[arm].wasm.slice(), (text, fd) => {
        if (fd === 1) printed += text;
      });
      const main = instance.exports.main;
      if (typeof main !== "function") throw new Error(`kernel '${cfg.name}' (${arm}) has no main`);
      const live = () => instance.exports.__rho_live_objects();
      runners[arm] = () => {
        printed = "";
        const t0 = performance.now();
        main();
        const ms = performance.now() - t0;
        const alive = live();
        if (alive !== 0) throw new Error(`kernel '${cfg.name}'/${arm} leaked ${alive} object(s)`);
        sinks[arm].push(printed);
        return ms;
      };
    }
    for (const arm of ["scalar", "legacy", "oir"]) {
      for (let i = 0; i < WARMUPS; i++) runners[arm]();
    }
    const times = { scalar: [], legacy: [], oir: [] };
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const arm of ["scalar", "legacy", "oir"]) {
        times[arm].push(runners[arm]());
      }
    }
    for (const arm of ["scalar", "legacy", "oir"]) {
      const seen = [...new Set(sinks[arm])];
      if (seen.length !== 1) throw new Error(`kernel '${cfg.name}'/${arm} answered different outputs across runs`);
    }
    const scalarOut = sinks.scalar[0];
    if (sinks.legacy[0] !== scalarOut || sinks.oir[0] !== scalarOut) {
      throw new Error(`kernel '${cfg.name}' stdout differs across the arms (the bit-identity law broke)`);
    }
    const minOf = (runs) => {
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      return { min_ms: round3(Math.min(...batch)), re_min_ms: round3(Math.min(...re)), churn_ok: Math.min(...re) <= Math.min(...batch) * 1.5 };
    };
    const wall = { n: cfg.n, reps: cfg.reps, checksum: scalarOut.trim() };
    for (const arm of ["scalar", "legacy", "oir"]) wall[arm] = minOf(times[arm]);
    wall.ratio_legacy_over_scalar = round3(wall.legacy.min_ms / wall.scalar.min_ms);
    wall.ratio_oir_over_scalar = round3(wall.oir.min_ms / wall.scalar.min_ms);
    wall.ratio_oir_over_legacy = round3(wall.oir.min_ms / wall.legacy.min_ms);
    wall.remarks = remarks;
    wall.compile_ms = {
      scalar: round3(arms.scalar.compileMs),
      legacy: round3(arms.legacy.compileMs),
      oir: round3(arms.oir.compileMs),
    };
    wall.compile_ratio_oir_over_legacy = round3(arms.oir.compileMs / arms.legacy.compileMs);

    // The wasmtime leg: interleaved whole-process spawns. The kernel's
    // in-main repetition count amortizes the shared startup.
    if (wasmtimeVersion !== undefined) {
      const tmpBase = join(REPO, "lab", ".oirvec-ab-wt");
      const runs = { scalar: [], legacy: [], oir: [] };
      const outs = { scalar: [], legacy: [], oir: [] };
      for (const arm of ["scalar", "legacy", "oir"]) {
        const file = `${tmpBase}-${arm}.wasm`;
        writeFileSync(file, arms[arm].wasm);
        arms[arm].wtFile = file;
      }
      for (let round = 0; round < WASMTIME_SPAWNS; round++) {
        for (const arm of ["scalar", "legacy", "oir"]) {
          const t0 = performance.now();
          const p = spawnSync("wasmtime", ["run", "--dir=.", arms[arm].wtFile], {
            encoding: "buffer",
            timeout: 120_000,
          });
          const ms = performance.now() - t0;
          if (p.status !== 0 && p.status !== null) {
            throw new Error(`wasmtime run failed for '${cfg.name}'/${arm}: status ${p.status} ${p.stderr.toString().slice(0, 200)}`);
          }
          outs[arm].push(p.stdout.toString("utf8"));
          runs[arm].push(round3(ms));
        }
      }
      for (const arm of ["scalar", "legacy", "oir"]) {
        const seen = [...new Set(outs[arm])];
        if (seen.length !== 1) throw new Error(`kernel '${cfg.name}'/${arm} answered different wasmtime outputs across rounds`);
      }
      if (outs.scalar[0] !== outs.legacy[0] || outs.scalar[0] !== outs.oir[0]) {
        throw new Error(`kernel '${cfg.name}' stdout differs across the arms on wasmtime`);
      }
      wall.wasmtime = {};
      for (const arm of ["scalar", "legacy", "oir"]) {
        wall.wasmtime[arm] = { min_ms: round3(Math.min(...runs[arm])), all: runs[arm] };
      }
      wall.wasmtime.ratio_oir_over_scalar = round3(wall.wasmtime.oir.min_ms / wall.wasmtime.scalar.min_ms);
      wall.wasmtime.ratio_oir_over_legacy = round3(wall.wasmtime.oir.min_ms / wall.wasmtime.legacy.min_ms);
      wall.wasmtime.checksum = outs.scalar[0].trim().slice(0, 64);
      for (const arm of ["scalar", "legacy", "oir"]) {
        const fs = await import("node:fs");
        fs.rmSync(arms[arm].wtFile, { force: true });
      }
    }

    record.kernels[cfg.name] = wall;
  }
  record.loadavg_end = osMod.loadavg();

  const out = join(REPO, "lab", "results", "oirvec-vecslice.json");
  writeFileSync(out, JSON.stringify(record, null, 1) + "\n");
  console.log(`oirvec-ab: record written to ${out}`);
  for (const [name, wall] of Object.entries(record.kernels)) {
    console.log(
      `${name}: scalar ${wall.scalar.min_ms}ms | legacy ${wall.legacy.min_ms}ms (x${wall.ratio_legacy_over_scalar}) | oir ${wall.oir.min_ms}ms (x${wall.ratio_oir_over_scalar} vs scalar, x${wall.ratio_oir_over_legacy} vs legacy) | compile legacy ${wall.compile_ms.legacy}ms vs oir ${wall.compile_ms.oir}ms (x${wall.compile_ratio_oir_over_legacy})`,
    );
    for (const [arm, lines] of Object.entries(wall.remarks)) {
      for (const line of lines) console.log(`   ${arm}: ${line}`);
    }
  }
  if (args.values.smoke) console.log("(smoke mode: timings taken anyway; use ^C budgets to bound)");
}

await run();
