#!/usr/bin/env node
/**
 * The bounds-elision A/B (lab/results/oir-bounds-ab.json) — the measured
 * gate for the structured-SSA bounds slice: the elision's runtime win and
 * its compile-time cost, per route, through the real pipeline.
 *
 * The arms are the SAME source compiled twice — once with the default
 * legacy pipeline (the checked spelling: every element access carries the
 * compare-and-trap the lowerer spells) and once with
 * `optPipeline: "oir"` (the bounds pass proves the window and renames to
 * the unchecked twins, or spells the one-time prelude). Both modules run
 * in-process over the same fixed kernel; the printed answers must agree
 * byte-for-byte before any wall is recorded.
 *
 * The walls' laws (the same ones lab/wall-measurement-recipe.md names):
 *   1. min-of-runs per arm — a loaded machine inflates the mean, rarely
 *      the minimum;
 *   2. a fixed-kernel calibration first — a uniformly slowed machine
 *      names itself in the record and the walls there are advisory;
 *   3. stdout parity — an arm whose answer disagrees is a divergence
 *      recorded RED, never a speedup.
 *
 * Run through the memory-bounded runner:
 *   python3 tools/memwatch.py run --timeout 600 -- node lab/oir-bounds-ab.mjs
 */

import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import os from "node:os";

const ROOT = new URL("..", import.meta.url).pathname;

/** The kernels: one per proof route the bounds pass carries. Each names
 * the loop the elision owns and an iteration count big enough for the
 * removed per-element compares to show in the minimum wall. */
const KERNELS = [
  {
    label: "counting-loop (route A: the snapshot bound)",
    iters: 4_000_000,
    setup: (n) => `
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${n}, 1);
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    sum += a.get(i);
    i += 1;
  }
  print(sum);
  0
}`,
  },
  {
    label: "param-bounded loop (route B: the one-time prelude)",
    iters: 4_000_000,
    setup: (n) => `
fn fill(a: Array[i32], n: i32) -> i32 {
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    sum += a.get(i);
    i += 1;
  }
  sum
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${n}, 1);
  print(fill(a, a.len()));
  0
}`,
  },
  {
    label: "small hot inner loop (route B: the per-element tax leaves)",
    note: "this kernel is auto-vectorizable; the legacy build renames AND vectorizes (two v128 helpers in the module), while the oir engine's legalized body shape does not yet match the vectorizer's patterns (no v128 helpers) — the row's ratio measures that substrate gap, not the elision, and it is the later slices' tuning territory",
    iters: 64,
    outer: 60000,
    setup: (n, outer) => `
fn scan(a: Array[i32], n: i32) -> i32 {
  let mut s = 0;
  let mut j = 0;
  while j < n {
    s += a.get(j);
    j += 1;
  }
  s
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${n}, 1);
  let mut acc = 0;
  let mut r = 0;
  while r < ${outer} {
    acc += scan(a, a.len());
    r += 1;
  }
  print(acc);
  0
}`,
  },
  {
    label: "slice view walk (the check-group deletion)",
    iters: 4_000_000,
    setup: (n) => `
fn sliceSum(s: Slice[i32]) -> i32 {
  let mut sum = 0;
  let mut i = 0;
  let n = s.len();
  while i < n {
    sum += s[i];
    i += 1;
  }
  sum
}

fn main() -> i32 {
  let mut a: Array[i32] = Array.new(${n}, 1);
  print(sliceSum(a[0..${n}]));
  0
}`,
  },
];

/** The calibration kernel: a fixed numeric loop both arms must agree the
 * machine can run at speed; its min wall names the machine's state. */
const CALIBRATION = `
fn main() -> i32 {
  let mut x = 0;
  let mut i = 0;
  while i < 20000000 {
    x += i % 7;
    i += 1;
  }
  x
}`;

const runOnce = async (wasm) => {
  let out = "";
  const instance = await instantiateRho(wasm.slice(), (t) => {
    out += t;
  });
  const status = instance.exports["main"]();
  const live = instance.exports["__rho_live_objects"]();
  return { out, status, live };
};

const timeRuns = async (wasm, runs) => {
  const walls = [];
  let answer;
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now();
    const res = await runOnce(wasm);
    const ms = performance.now() - t0;
    walls.push(ms);
    if (answer === undefined) answer = `${res.status}:${res.out}`;
    else if (answer !== `${res.status}:${res.out}`) answer = "DIVERGED-BETWEEN-RUNS";
  }
  return { min: Math.min(...walls), answer };
};

const calibrated = await timeRuns((await compile(CALIBRATION, { opt: "speed" })).wasm, 3);
const calibration = {
  kernel: "20M-iteration add/mod loop, legacy build",
  min_ms: Math.round(calibrated.min * 100) / 100,
  note: "a machine under load inflates this; the per-kernel minima below stay comparable because both arms ride the same load",
};

const rows = [];
let diverged = 0;
for (const kernel of KERNELS) {
  const source = kernel.setup(kernel.iters, kernel.outer ?? 1);
  // The compile walls: interleaved min-of-3 — a single shot carries the
  // arm-order warmup bias (the second arm rides a JIT-warmed compile).
  let legacyCompileMs = Infinity;
  let oirCompileMs = Infinity;
  let legacy;
  let oir;
  for (let r = 0; r < 3; r++) {
    if (r % 2 === 0) {
      let t = performance.now();
      legacy = compile(source, { opt: "speed" });
      legacyCompileMs = Math.min(legacyCompileMs, performance.now() - t);
      t = performance.now();
      oir = compile(source, { opt: "speed", optPipeline: "oir" });
      oirCompileMs = Math.min(oirCompileMs, performance.now() - t);
    } else {
      let t = performance.now();
      oir = compile(source, { opt: "speed", optPipeline: "oir" });
      oirCompileMs = Math.min(oirCompileMs, performance.now() - t);
      t = performance.now();
      legacy = compile(source, { opt: "speed" });
      legacyCompileMs = Math.min(legacyCompileMs, performance.now() - t);
    }
  }
  if (!legacy.ok || !oir.ok) {
    rows.push({ label: kernel.label, verdict: "COMPILE-FAIL", detail: JSON.stringify(legacy.diagnostics) + " | " + JSON.stringify(oir.diagnostics) });
    diverged++;
    continue;
  }
  const RUNS = 5;
  const a = await timeRuns(legacy.wasm, RUNS);
  const b = await timeRuns(oir.wasm, RUNS);
  // A second interleaved pass guards the run order the same way: each
  // arm's minimum rides rounds of both orders.
  const a2 = await timeRuns(oir.wasm, RUNS);
  const b2 = await timeRuns(legacy.wasm, RUNS);
  a.min = Math.min(a.min, b2.min);
  b.min = Math.min(b.min, a2.min);
  const agree = a.answer === b.answer;
  if (!agree) diverged++;
  rows.push({
    label: kernel.label,
    ...(kernel.note !== undefined ? { note: kernel.note } : {}),
    iters: kernel.iters,
    answer_agrees: agree,
    answer: a.answer?.slice(0, 40),
    legacy: { min_run_ms: Math.round(a.min * 100) / 100, wasm_bytes: legacy.wasm?.length, compile_ms: Math.round(legacyCompileMs * 10) / 10 },
    oir: { min_run_ms: Math.round(b.min * 100) / 100, wasm_bytes: oir.wasm?.length, compile_ms: Math.round(oirCompileMs * 10) / 10 },
    runtime_speedup: agree ? Math.round((a.min / b.min) * 100) / 100 : undefined,
    wasm_bytes_delta: (legacy.wasm?.length ?? 0) - (oir.wasm?.length ?? 0),
    compile_overhead: Math.round(((oirCompileMs / legacyCompileMs) - 1) * 1000) / 10,
  });
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  what: "the structured-SSA bounds pass's A/B: the checked spelling (legacy pipeline) vs the proven window (optPipeline 'oir') — the per-element check removed from the loop body against the compile-time cost of the proof",
  slice: "the bounds/range elision over the structured-SSA form (spec/internals/optimization-ir.md, decision 4, migration step 3)",
  runner: "python3 tools/memwatch.py run --timeout 600 -- node lab/oir-bounds-ab.mjs",
  machine: { platform: `${os.platform()} ${os.arch()}`, node: process.version, cpus: os.cpus().length, loadavg: os.loadavg() },
  calibration,
  laws: [
    "stdout parity first: an arm pair whose printed answer disagrees is recorded, never averaged",
    "min-of-5 walls per arm — the minimum survives a loaded machine far better than the mean",
    "the compile-time overhead is wall-clock on the recorded load; the ADR's own numbers are the release-gate's re-measure",
  ],
  kernels: rows,
  diverged,
  verdict: diverged === 0 ? "GREEN — every kernel answers identically; the walls are the record" : "RED — a kernel's answers diverged",
};

mkdirSync(dirname(process.argv[2] ?? `${ROOT}lab/results/oir-bounds-ab.json`), { recursive: true });
const outPath = process.argv[2] ?? `${ROOT}lab/results/oir-bounds-ab.json`;
writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
console.log(`oir-bounds-ab: ${outPath}`);
for (const r of rows) {
  console.log(`  ${r.label}: speedup ${r.runtime_speedup ?? "n/a"}x, wasm delta ${r.wasm_bytes_delta} B, compile +${r.compile_overhead ?? "n/a"}%, agrees ${r.answer_agrees}`);
}
console.log(`  verdict: ${record.verdict}`);
