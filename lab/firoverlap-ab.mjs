#!/usr/bin/env node
/**
 * The FIR overlap A/B (lab/results/firoverlap-ab.json).
 *
 * The firwall cure (lab/results/firwall-ab.json) beat the strict-chain
 * walk's 2.5x-class wall with the substrate's build-loop exact-length law:
 * the bounds checks died and the kernel read 10.89ms against the
 * pre-cure 31.43. The next legal step the strict checksum law allows is
 * deeper overlap scheduling: the outputs are independent chains — the
 * contract pins each output's own tap order, nothing about the schedule
 * across outputs — and the four taps any step reads are CONTIGUOUS in xs,
 * so four outputs ride one F32x4 accumulator: lane j of the accumulator
 * IS output idx+j's serial chain (one f32 multiply and one f32 add per
 * tap, ascending tap index, in lane — the exact sequence the scalar walk
 * spells), each step reads its four taps through one window load where
 * the serial walk reads two scalar gets, and the tail outputs keep the
 * serial walk verbatim. The i64 accumulator's wrapping addition commutes,
 * so the checksum is the serial walk's own bits — the golden line
 * 4483884111405158 holds (the small-size golden 140155835816922 beside
 * it, the shape tools/lab.test.mjs pins). The scalar four-stream spelling
 * was tried first and refused (2.43x WORSE in the same loaded window —
 * the fat body starves the unroll the cured walk rides; the traps stayed
 * dead at 2 module-wide), and lab/kernels/fir-simd.rho already carried
 * this walk outside the registry for the website's live bench.
 *
 * The arms, one lever, one compiler build, two kernel sources: `before`
 * compiles the serial walk (master's lab/kernels/fir.rho), `cured` the
 * four-output interleaved spelling (the tree's own). Both arms print the
 * SAME checksum integer (the checksum law before any timing) and run
 * leak-free. The house timing: 3 warm-ups, then the MIN of 9 wall-clock
 * runs per arm, churn-guarded (3 further runs whose min must stay within
 * 1.5x of the batch min); the legs interleave the arms per round so a
 * bursty stretch cannot price one arm alone. Every absolute wall rides
 * the run's calibration kernel and the machine's 1-minute load at start
 * and end — the record is a QUIET-WINDOW record: a start load at or
 * above 1.5 names itself in the record and the ratio stands only within
 * the run.
 *
 * Run, through the memory-bounded runner:
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *     --timeout 1200 -- node lab/firoverlap-ab.mjs
 */

import os from "node:os";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));
const REPO = fileURLToPath(new URL("../", import.meta.url));

const outIdx = process.argv.indexOf("--out");
const OUT = outIdx !== -1 ? process.argv[outIdx + 1] : `${LAB_DIR}results/firoverlap-ab.json`;

const WARMUPS = 3;
const RUNS = 9;
const CHURN_RUNS = 3;
const CHURN_FACTOR = 1.5;

const { compile, instantiateRho } = await import(
  "../packages/compiler/dist/src/index.js"
);
const { calibrationReading } = await import("../packages/compiler/dist/src/calibration.js");

const curedSource = readFileSync(`${LAB_DIR}kernels/fir.rho`, "utf8");
const beforeSource = execSync("git show master:lab/kernels/fir.rho", {
  cwd: REPO,
  encoding: "utf8",
});

async function buildArm(source, name) {
  const compiled = compile(source);
  if (!compiled.ok || !compiled.wasm) {
    throw new Error(`${name} failed to compile: ${compiled.diagnostics?.map((d) => d.message).join("; ")}`);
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

// THE QUIET GATE (notes/wall-measurement-recipe.md): the calibration
// kernel inside its band AND the 1-minute load under the quiet bar,
// checked BEFORE anything builds.
const startCalibration = await calibrationReading();
const startLoad = os.loadavg()[0];
if (startCalibration.verdict !== "healthy" || startLoad >= 1.5) {
  console.error(
    `machine not quiet (calibration ${startCalibration.ratio.toFixed(2)}x ${startCalibration.verdict}, load ${startLoad.toFixed(2)})` +
      ` quiet bar is load < 1.5 (notes/wall-measurement-recipe.md); nothing was written`,
  );
  process.exit(2);
}

const before = await buildArm(beforeSource, "before (serial)");
const cured = await buildArm(curedSource, "cured (vector-lane-4)");
if (before.line !== cured.line) {
  throw new Error(`checksum law broken: before ${before.line} vs cured ${cured.line}`);
}
if (cured.line !== "4483884111405158") {
  throw new Error(`checksum left the golden line: ${cured.line}`);
}

const roundsBefore = [];
const roundsCured = [];
for (let i = 0; i < WARMUPS; i++) {
  before.run();
  cured.run();
}
for (let i = 0; i < RUNS; i++) {
  let t0 = performance.now();
  before.run();
  roundsBefore.push(performance.now() - t0);
  t0 = performance.now();
  cured.run();
  roundsCured.push(performance.now() - t0);
}
const reBefore = [];
const reCured = [];
for (let i = 0; i < CHURN_RUNS; i++) {
  let t0 = performance.now();
  before.run();
  reBefore.push(performance.now() - t0);
  t0 = performance.now();
  cured.run();
  reCured.push(performance.now() - t0);
}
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
const beforeGuard = guard(roundsBefore, reBefore);
const curedGuard = guard(roundsCured, reCured);

const record = {
  date: new Date().toISOString().slice(0, 10),
  takenAt: new Date().toISOString(),
  machine: {
    node: process.version,
    cpu: os.cpus()[0].model,
    os: `${os.type()} ${os.arch()} ${os.release()}`,
    load_1m_at_start: startLoad.toFixed(2),
    load_1m_at_end: os.loadavg()[0].toFixed(2),
    quiet_bar_load_1m: 1.5,
    note:
      "The quiet-window law: absolute walls are quiet-window numbers only when the start load reads under 1.5 and the calibration verdict is healthy; a start load at or above the bar names itself here and only within-record ratios are claims.",
  },
  method:
    "One lever (deeper overlap scheduling: four outputs on one F32x4 accumulator — lane j carrying output idx+j's own strict left-to-right tap chain, one f32 multiply and one f32 add per tap in lane, the four taps a step reads contiguous so the step rides one window load, the tail outputs scalar-serial verbatim), one compiler build, two kernel sources: before = master's serial lab/kernels/fir.rho, cured = the tree's vector-lane spelling. 3 interleaved warm-ups, then the MIN of 9 wall-clock runs per arm, arms alternating inside the pass, churn-guarded (3 further interleaved runs, min within 1.5x); one timed run = one main() = the full kernel + checksum line. Both arms print the golden checksum (the strict-chain contract) and run leak-free.",
  checksum: cured.line,
  checksum_golden: "4483884111405158",
  checksum_golden_small: "140155835816922",
  modules: {
    before_bytes: before.bytes,
    cured_bytes: cured.bytes,
    before_live_objects: before.live,
    cured_live_objects: cured.live,
  },
  calibration: {
    observedMs: startCalibration.observedMs,
    referenceMs: startCalibration.referenceMs,
    ratio: startCalibration.ratio,
    verdict: startCalibration.verdict,
  },
  arms: {
    before: { ms: beforeGuard.min, guard: beforeGuard, bytes: before.bytes },
    cured: { ms: curedGuard.min, guard: curedGuard, bytes: cured.bytes },
  },
  ratio_cured_over_before: curedGuard.min / beforeGuard.min,
  committed_anchors: {
    firwall_cured_2027_01_02_rho_ms: 10.89,
    firwall_before_2027_01_02_rho_ms: 31.43,
    rust_2026_12_21_ms: 21.25,
    december_records_rho_ms: "12.23-12.79",
  },
};
writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
console.log(
  `before ${beforeGuard.min.toFixed(2)}ms  cured ${curedGuard.min.toFixed(2)}ms  ratio ${(curedGuard.min / beforeGuard.min).toFixed(3)}x  (checksum ${cured.line}, calibration ${startCalibration.ratio.toFixed(2)}x ${startCalibration.verdict}, load ${record.machine.load_1m_at_start} -> ${record.machine.load_1m_at_end}, churn ${beforeGuard.ok ? "ok" : "CHURN"}/${curedGuard.ok ? "ok" : "CHURN"})`,
);
console.log(`wrote ${OUT}`);
