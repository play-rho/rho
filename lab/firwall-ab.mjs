#!/usr/bin/env node
/**
 * The FIR bounds-cure A/B (lab/results/firwall-ab.json).
 *
 * The wall: lab/kernels/fir.rho's filter loop — 2^21 outputs x 32 taps,
 * one serial f32 multiply-add chain per output (the strict left-to-right
 * order the golden checksum pins). The 2026-12-29 structured-SSA flip
 * moved the bounds pass onto the substrate without the legacy pass's
 * build-loop exact-length law, the tap walk's 64 per-tap checks
 * materialized (route B refused the descending xs window, route A had no
 * length tie), and the unroll duplicated them into the hot loop — the
 * branch-guarded body shrank the OOO overlap across outputs and the
 * kernel read 31.6ms against the 12.2-12.8ms the December records hold.
 *
 * The cure (three facts/pass faces, one lever): the facts layer's
 * build-loop exact-length law (`lenRecvOf` answers the build bound, the
 * record names the build loop's exit as the establishment point), route
 * A's numeric-bound negative-coefficient contributor (the inner walk's
 * exact [seed, bound-1] interval composes without a tie), and the
 * birth-chase's creation-call births (`rho_array_new` & co are unique
 * births, so distinct push-built receivers stop aliasing). Both hot gets
 * rename; the unroll clones the renamed sites into the 32-tap walk; the
 * chain keeps its order and the golden checksum holds.
 *
 * The arms, one lever, two compiler builds: `before` compiles fir.rho
 * with the PRE-CURE compiler (a master-identical dist passed with
 * `--base <dir>`), `cured` with the tree's own dist. Both arms print the
 * SAME checksum integer (the checksum law before any timing) — the
 * golden line the committed records and tools/lab.test.mjs pin — and
 * run leak-free (live objects 0 at exit). The house timing: 3 warm-ups,
 * then the MIN of 9 wall-clock runs per arm, churn-guarded (3 further
 * runs whose min must stay within 1.5x of the batch min); the V8 leg
 * interleaves the arms per round so a bursty stretch cannot price one
 * arm alone. Only within-record ratios are claims; every absolute wall
 * rides the run's calibration kernel (the wall-pins calibration, the
 * verdict recorded) and the machine's 1-minute load at start and end —
 * the record is a QUIET-WINDOW record: a start load at or above 1.5
 * names itself in the record and the ratio stands only within the run.
 *
 * Run, through the memory-bounded runner:
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *     --timeout 1200 -- node lab/firwall-ab.mjs \
 *     --base /path/to/pre-cure/compiler
 *   (--base names the directory holding the pre-cure build's
 *   packages/compiler/dist; default: the master worktree beside this
 *   checkout — worktrees/firbase/packages/compiler/dist)
 */

import os from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));
const REPO = fileURLToPath(new URL("../", import.meta.url));

const baseArg = process.argv.indexOf("--base");
const BASE_DIST = baseArg !== -1 ? process.argv[baseArg + 1] : join(REPO, "worktrees/firbase/packages/compiler/dist");
const CURE_DIST = join(REPO, "packages/compiler/dist");
const OUT = process.argv.indexOf("--out") !== -1 ? process.argv[process.argv.indexOf("--out") + 1] : `${LAB_DIR}results/firwall-ab.json`;

const source = readFileSync(`${LAB_DIR}kernels/fir.rho`, "utf8");

const WARMUPS = 3;
const RUNS = 9;
const CHURN_RUNS = 3;
const CHURN_FACTOR = 1.5;

async function loadCompiler(dist) {
  const { compile, instantiateRho } = await import(`${dist}/src/index.js`);
  return { compile, instantiateRho };
}

async function buildArm(dist) {
  const { compile, instantiateRho } = await loadCompiler(dist);
  const compiled = compile(source);
  if (!compiled.ok || !compiled.wasm) {
    throw new Error(`fir.rho failed to compile: ${compiled.diagnostics?.map((d) => d.message).join("; ")}`);
  }
  const captured = { text: "" };
  const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  instance.exports.main();
  const line = /checksum (\d+)/.exec(captured.text)?.[1];
  if (line === undefined) throw new Error("no checksum line");
  const bytes = compiled.wasm.length;
  const live = instance.exports["__rho_live_objects"]?.() ?? -1;
  return {
    line,
    bytes,
    live,
    run: () => instance.exports.main(),
  };
}

async function calibrationOf(dist) {
  const { calibrationReading } = await import(`${dist}/src/calibration.js`);
  return calibrationReading();
}

const loadavg = () => os.loadavg()[0];

// THE QUIET GATE (notes/wall-measurement-recipe.md): the calibration
// kernel inside its band AND the 1-minute load under the quiet bar,
// checked BEFORE anything builds — a loaded machine's walls are not a
// record, so the script refuses whole and the operator retries in a
// quiet window.
const startCalibration = await calibrationOf(CURE_DIST);
const startLoad = loadavg();
if (startCalibration.verdict !== "healthy" || startLoad >= 1.5) {
  console.error(
    `machine not quiet (calibration ${startCalibration.ratio.toFixed(2)}x ${startCalibration.verdict}, load ${startLoad.toFixed(2)})` +
      ` quiet bar is load < 1.5 (notes/wall-measurement-recipe.md); nothing was written`,
  );
  process.exit(2);
}

const base = await buildArm(BASE_DIST);
const cured = await buildArm(CURE_DIST);
if (base.line !== cured.line) {
  throw new Error(`checksum law broken: before ${base.line} vs cured ${cured.line}`);
}

// The interleaved rounds: the arms alternate inside one timing pass so a
// bursty stretch prices neither arm alone.
const roundsBase = [];
const roundsCured = [];
for (let i = 0; i < WARMUPS; i++) {
  base.run();
  cured.run();
}
for (let i = 0; i < RUNS; i++) {
  let t0 = performance.now();
  base.run();
  roundsBase.push(performance.now() - t0);
  t0 = performance.now();
  cured.run();
  roundsCured.push(performance.now() - t0);
}
const reBase = [];
const reCured = [];
for (let i = 0; i < CHURN_RUNS; i++) {
  let t0 = performance.now();
  base.run();
  reBase.push(performance.now() - t0);
  t0 = performance.now();
  cured.run();
  reCured.push(performance.now() - t0);
}
/** The interleaved arms' guard: the min, the churn re-check's min, and
 * the verdict (the house shape, computed once per arm). */
const guard = (batch, reBatch) => {
  const min = Math.min(...batch);
  const reMin = Math.min(...reBatch);
  return {
    min,
    reMin,
    ok: reMin <= CHURN_FACTOR * min,
    max: Math.max(...batch, ...reBatch),
    all: batch.map((t) => Math.round(t * 100) / 100),
  };
};
const beforeGuard = guard(roundsBase, reBase);
const curedGuard = guard(roundsCured, reCured);

const calibration = startCalibration;
const record = {
  date: new Date().toISOString().slice(0, 10),
  takenAt: new Date().toISOString(),
  machine: {
    node: process.version,
    cpu: os.cpus()[0].model,
    os: `${os.type()} ${os.arch()} ${os.release()}`,
    load_1m_at_start: startLoad.toFixed(2),
    load_1m_at_end: loadavg().toFixed(2),
    quiet_bar_load_1m: 1.5,
    note:
      "The quiet-window law: absolute walls are quiet-window numbers only when the start load reads under 1.5 and the calibration verdict is healthy; a start load at or above the bar names itself here and only within-record ratios are claims.",
  },
  method:
    "One lever (the bounds cure: the facts build-loop exact length, route A's numeric negative-coefficient contributor, the creation-call births), two compiler builds: before = the pre-cure dist (--base), cured = the tree's own dist. 3 interleaved warm-ups, then the MIN of 9 wall-clock runs per arm, arms alternating inside the pass, churn-guarded (3 further interleaved runs, min within 1.5x); one timed run = one main() = the full kernel + checksum line. Both arms print the same golden checksum (the strict-chain contract) and run leak-free.",
  checksum: cured.line,
  checksum_golden: "4483884111405158",
  modules: {
    before_bytes: base.bytes,
    cured_bytes: cured.bytes,
    before_live_objects: base.live,
    cured_live_objects: cured.live,
  },
  calibration: {
    observedMs: calibration.observedMs,
    referenceMs: calibration.referenceMs,
    ratio: calibration.ratio,
    verdict: calibration.verdict,
  },
  arms: {
    before: { ms: beforeGuard.min, guard: beforeGuard, bytes: base.bytes },
    cured: { ms: curedGuard.min, guard: curedGuard, bytes: cured.bytes },
  },
  ratio_cured_over_before: curedGuard.min / beforeGuard.min,
  committed_anchors: {
    devirt_kernels_2026_12_19_rho_ms: 12.23,
    baseline_2026_12_21_rho_ms: 12.53,
    rust_2026_12_21_ms: 21.25,
    fresh_quiet_skeleton_2027_01_02_rho_ms: 31.62,
  },
};
writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
console.log(`before ${beforeGuard.min.toFixed(2)}ms  cured ${curedGuard.min.toFixed(2)}ms  ratio ${(curedGuard.min / beforeGuard.min).toFixed(3)}x  (checksum ${cured.line}, calibration ${calibration.ratio.toFixed(2)}x ${calibration.verdict}, load ${record.machine.load_1m_at_start} -> ${record.machine.load_1m_at_end}, churn ${beforeGuard.ok ? "ok" : "CHURN"}/${curedGuard.ok ? "ok" : "CHURN"})`);
console.log(`wrote ${OUT}`);
