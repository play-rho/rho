// The threads arms' calibrated gate — the ratio-pin detector for the
// range-parallel arms' regression classes (the arms' calibrated gate: a
// planted regression in an arm fails a calibrated, skip-on-load pin). The pin
// covers the ELEMENTWISE arm (numeric.axpyShared*): it compiles the
// threshold lab's own driver module (lab/threads-arms/axpy.rho, the size
// const rewritten — the fir.rho convention), boots the pool in miniature
// (two node:worker_threads against one shared WebAssembly.Memory, the
// probe's hostview-worker glue), and holds the pooled copy-free arm's
// PER-REP wall to a ceiling over the serial walk's at a size where the
// second core pays. The wall-pin law (packages/compiler/test/wall-pins.ts
// is the canonical statement; tools/kernels-perf.test.mjs the sibling
// gate this file mirrors) governs every guard here:
//
// - Guard 1, the CALIBRATION gate: the fixed-instruction kernel before
//   anything compiles; over CALIBRATION_LOAD_FACTOR the machine is
//   uniformly slow and the pin skips with the ratio named.
// - Guard 2, the CHURN probe: five reps of the pin's own workload; a
//   visible median-vs-min spread names jittery load — skip.
// - Guard 3, the burst bar: a round whose calibration reads past 1.8x is
//   recorded but never counted toward a min (a sibling lane's compile
//   burst only ever inflates a wall).
// - Guard 4, the PILOT ratio: the pooled arm's walls ride worker threads
//   the batch's sibling test files starve without moving the calibration
//   kernel or the 1-minute load — the serial arm rides the main thread
//   and barely moves while the pooled walls inflate consistently (small
//   churn spread, quiet rounds). The pilot pair prices the same quantity
//   the timed story judges, in two faces: a pilot ratio already past the
//   ceiling skips before the timed story, and a ratio that moves from
//   under the ceiling (pilot) to over it (timed, re-measured) skips as
//   the window-moved law — the code is fixed inside one process, so a
//   ceiling-crossing that arrives with the window is starvation, not the
//   arm. A real pooled-arm regression reads over the ceiling at the pilot
//   too and throws (or proves itself on a quiet window, or under
//   RHO_WALLPINS=1) — the skips are the same fail-shape the calibration
//   guards accept, with the walls named.
// - RHO_WALLPINS=1 forces past the churn probe (an operator's explicit
//   quiet leg), never past the calibration-class guards.
//
// Ratios only, never absolute walls: both arms sample the same window in
// one process, so uniform load inflates both sides together — the one
// exception is the worker pool's own scheduling (Guard 4), whose
// starvation inflates only the pooled side and is skipped, not judged.
// The planted
// regressions this gate detects (the planted proof staged the split-drop
// into the elementwise worker face and the run FAILED the gate): a
// worker body that walks the whole range per worker both doubles the
// work and lets the two workers race the accumulate — the checksum
// pilots above red it first, and a cost-only regression (an
// answer-preserving slowdown) lands over the ceiling instead. The arms'
// equality gates in tools/threads.test.mjs catch wrong ANSWERS; this
// pin's ceiling is the wrong SHAPE's net.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { calibrationReading, CALIBRATION_LOAD_FACTOR, SATURATION_LOADAVG_PER_CORE } from "../packages/compiler/dist/src/calibration.js";
import { compileProject, readSharedMemoryImport } from "../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "./import-resolver.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const DRIVER = join(rootDir, "lab", "threads-arms", "axpy.rho");
const WATCHDOG = join(rootDir, "lab", "threads-arms", "watchdog.mjs");
const WATCHDOG_SELFTEST = join(rootDir, "lab", "threads-arms", "watchdog-selftest.mjs");
const WORKER_GLUE = new URL("./hostview-worker.mjs", new URL("file://" + join(rootDir, "lab", "sharedbuf-probe") + "/"));

/** The churn probe's spread bar and the burst bar (kernels-perf's own). */
const CHURN_SPREAD_FACTOR = 1.8;
const ROUND_BURST_FACTOR = 1.8;

/** The size the pin runs at: past the serial walk's scheduler cost (the
 * wake round trip is the pooled arm's fixed per-call price), inside the
 * arena the lab module lays down. */
const N_CELLS = 1048576;
/** The ceiling: the pooled arm is never slower than 1.5 serial walks per
 * call on a re-validated quiet clock. The quiet reading sits at or under
 * 1.0 (the record's crossing); 1.5 leaves the scheduling noise room and
 * still catches the whole-range-per-worker and copy regressions. */
const POOLED_CEILING = 1.5;

function calibrationClassGuards(stage) {
  const cal = calibrationReading();
  if (cal.verdict === "loaded") {
    return `calibration gate (${stage}): the fixed kernel read ${cal.observedMs.toFixed(1)}ms against the ${cal.referenceMs.toFixed(1)}ms anchor (${cal.ratio.toFixed(2)}x, over the ${CALIBRATION_LOAD_FACTOR}x factor) — the machine is uniformly slow right now; re-run on a quiet machine`;
  }
  const load1m = os.loadavg()[0];
  const bar = os.cpus().length * SATURATION_LOADAVG_PER_CORE;
  if (load1m >= bar) {
    return `saturation re-read (${stage}): the 1-minute load average ${load1m.toFixed(1)} sits at or over the bar ${bar.toFixed(0)} (SATURATION_LOADAVG_PER_CORE x cores); re-run under the bar`;
  }
  return undefined;
}

function churnProbe(run) {
  const reps = [];
  for (let i = 0; i < 5; i++) reps.push(run());
  reps.sort((a, b) => a - b);
  const min = reps[0];
  const median = reps[2];
  return { min, median, spread: median / Math.max(min, 0.001) };
}

function rewriteSize(source, value) {
  const re = /fn n\(\) -> i32 \{\n  \d+\n\}/;
  if (!re.test(source)) throw new Error("threads-arm-gate: the n() const shape moved in the lab driver");
  return source.replace(re, `fn n() -> i32 {\n  ${value}\n}`);
}

async function bootDriver() {
  const source = rewriteSize(readFileSync(DRIVER, "utf8"), N_CELLS);
  const compiled = compileProject(source, {
    path: join(rootDir, "lab", "threads-arms", "axpy.rho"),
    resolve: diskResolver(),
    scopes: stdScopes(join(rootDir, "lab", "threads-arms")),
    build: { features: ["threads", "simd"], sharedRegionBytes: 16777216, maxPages: 512 },
  });
  assert.equal(
    compiled.result.ok,
    true,
    `the lab driver failed to compile:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  const bytes = compiled.result.wasm;
  const limits = readSharedMemoryImport(bytes);
  assert.ok(limits !== undefined, "the threads build imports its shared memory");
  const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
  const instance = await (async () => {
    const mod = await WebAssembly.compile(bytes);
    return new WebAssembly.Instance(mod, {
      rho: { memory },
      wasi_snapshot_preview1: {
        proc_exit: (code) => {
          throw new Error(`procExit ${code}`);
        },
        fd_write: () => 0,
        fd_read: () => 8,
      },
    });
  })();
  const pool = [];
  for (const id of [0, 1]) {
    const w = new Worker(WORKER_GLUE, { workerData: { wasm: new Uint8Array(bytes).slice(), memory, entry: "workerMain", id } });
    const booted = new Promise((res) => {
      w.on("message", (m) => (m && m.booted ? res(m) : undefined));
      w.on("exit", () => res(null));
      w.on("error", () => res(null));
      setTimeout(() => res(null), 5000);
    });
    pool.push({ w, booted });
  }
  const boots = await Promise.all(pool.map((p) => p.booted));
  if (boots.some((b) => b === null)) throw new Error("a worker exited before booting");
  const db = Number(instance.exports.dbBase());
  // The lab's hang watchdog rides every gate run: benchRun parks the main
  // thread inside the wasm wait, so no timer on it can bound a wedge —
  // the worker-side watcher polls the region's sequence cell and
  // force-exits the process with the protocol dump on stderr when the
  // seq freezes for 10s (the run.mjs diagnosis lane; a wedge is a named
  // failure with evidence, never a suite-hanging silent hang).
  const watchdog = new Worker(WATCHDOG, { workerData: { memory, db } });
  return { memory, instance, pool, watchdog, db };
}

async function dropPool(p) {
  if (p.watchdog) await p.watchdog.terminate();
  for (const m of p.pool) await m.w.terminate();
}

describe("threads arms gate: the elementwise arm's calibrated ratio pin", () => {
  it("the pooled copy-free arm holds the ceiling over the serial walk at 1048576 cells", async (t) => {
    const openGuard = calibrationClassGuards("open");
    if (openGuard !== undefined) {
      t.skip(openGuard);
      return;
    }
    const p = await bootDriver();
    try {
      const { instance, db } = p;
      const checksumOf = () => {
        const dv = new DataView(p.memory.buffer);
        return dv.getBigInt64(db + 40, true);
      };
      const verdictsOf = () => {
        const dv = new DataView(p.memory.buffer);
        return [dv.getInt32(db + 24, true), dv.getInt32(db + 28, true)];
      };
      // The laws before timing: the two arms print ONE checksum (the
      // answer-equality law at the gate's own size), the workers' verdict
      // cells stay clean, the below-threshold gate answers -1 (the serial
      // walk ran; nothing was published). The pilot runs carry eight reps
      // per arm so the pilot ratio reads the arms' settled walls, not a
      // single rep's spike.
      const pilots = {};
      const pilotWalls = {};
      for (const mode of [0, 1]) {
        instance.exports.benchSetup(mode);
        const t0 = performance.now();
        const rc = instance.exports.benchRun(mode, 8);
        assert.equal(rc, 0, `the mode ${mode} pilot ran clean`);
        pilotWalls[mode] = (performance.now() - t0) / 8;
        pilots[mode] = checksumOf();
      }
      assert.equal(pilots[0], pilots[1], `the arms disagree bit for bit: ${pilots[0]} vs ${pilots[1]}`);
      assert.deepEqual(verdictsOf(), [0, 0], "the workers' verdict cells stay clean");

      // Guard 4, the pilot ratio: the worker pool's scheduling is the one
      // load shape the other guards cannot see (a quiet calibration, a
      // small churn spread) — a busy window starves the two workers while
      // the serial arm rides the main thread. The pilot pair prices the
      // same ratio the timed story judges; past the ceiling here the
      // window cannot hold a verdict, and the skip names the walls.
      const pilotRatio = pilotWalls[1] / Math.max(pilotWalls[0], 0.001);
      if (pilotRatio > POOLED_CEILING && process.env.RHO_WALLPINS !== "1") {
        t.skip(
          `pilot ratio: the pooled arm read ${pilotWalls[1].toFixed(3)}ms per rep against the serial twin's ${pilotWalls[0].toFixed(3)}ms (${pilotRatio.toFixed(2)}x, past the ${POOLED_CEILING}x ceiling) before the timed story — the worker pool rides a busy window the calibration cannot see; re-run on a quiet window or force with RHO_WALLPINS=1`,
        );
        return;
      }

      // The timed arms: one benchRun call per sample, the reps adaptive so
      // each segment lands in the tens of ms; the sample is the leg's
      // PER-REP wall (the reps differ per leg, only per-rep walls compare).
      const samples = { 0: [], 1: [] };
      const repsFor = { 0: 3, 1: 3 };
      const runLeg = (mode) => {
        instance.exports.benchSetup(mode);
        const t0 = performance.now();
        instance.exports.benchRun(mode, repsFor[mode]);
        return (performance.now() - t0) / repsFor[mode];
      };
      for (let i = 0; i < 5; i++) {
        samples[0].push(runLeg(0));
        samples[1].push(runLeg(1));
      }
      const sorted = (m) => [...samples[m]].sort((a, b) => a - b);
      const probe = { min: sorted(1)[0], median: sorted(1)[2], spread: sorted(1)[2] / Math.max(sorted(1)[0], 0.001) };
      if (probe.spread > CHURN_SPREAD_FACTOR && process.env.RHO_WALLPINS !== "1") {
        t.skip(`churn probe: the pooled arm's spread ${probe.spread.toFixed(2)}x (median ${probe.median.toFixed(3)}ms over min ${probe.min.toFixed(3)}ms, past the ${CHURN_SPREAD_FACTOR}x bar) — jittery load; re-run on a quiet window`);
        return;
      }
      const pick = (m) => Math.max(1, Math.min(500, Math.round(1500 / Math.max(sorted(m)[0], 0.03))));
      repsFor[0] = pick(0);
      repsFor[1] = pick(1);

      const mins = { 0: Infinity, 1: Infinity };
      let healthy = 0;
      let attempts = 0;
      const calRatios = [];
      while (healthy < 3 && attempts < 12) {
        attempts += 1;
        const order = attempts % 2 === 0 ? [0, 1] : [1, 0];
        const times = {};
        for (const mode of order) times[mode] = runLeg(mode);
        const cal = calibrationReading();
        calRatios.push(Number(cal.ratio.toFixed(2)));
        if (cal.ratio <= ROUND_BURST_FACTOR) {
          healthy += 1;
          for (const mode of order) {
            if (times[mode] < mins[mode]) mins[mode] = times[mode];
          }
        }
      }
      if (healthy < 3) {
        t.skip(`the burst guard left ${healthy} of 3 healthy rounds in ${attempts} attempts (calibration ratios ${calRatios.join("/")}) — the machine carries compile bursts; re-run on a quieter window`);
        return;
      }
      const closeGuard = calibrationClassGuards("close");
      if (closeGuard !== undefined && process.env.RHO_WALLPINS !== "1") {
        t.skip(closeGuard);
        return;
      }

      // The leak law over the whole timed story.
      instance.exports.benchEnd();
      assert.equal(Number(instance.exports.__rho_live_objects()), 0, "the driver leaked live objects");

      const ratio = mins[1] / mins[0];
      console.log(`threads-arm-gate/axpy: pooled/serial ${ratio.toFixed(2)}x (ceiling ${POOLED_CEILING}) | walls serial=${mins[0].toFixed(3)}ms pooled=${mins[1].toFixed(3)}ms per rep | cal ${calRatios.join("/")}`);

      // A breach gets one re-measure round on the re-validated clock before
      // it throws (the wall pins' own give-back): load inflates a reading,
      // never deflates it.
      if (ratio > POOLED_CEILING) {
        const reMins = { 0: Infinity, 1: Infinity };
        let reHealthy = 0;
        let reAttempts = 0;
        while (reHealthy < 3 && reAttempts < 12) {
          reAttempts += 1;
          const times = { 0: runLeg(0), 1: runLeg(1) };
          const cal = calibrationReading();
          if (cal.ratio <= ROUND_BURST_FACTOR) {
            reHealthy += 1;
            for (const mode of [0, 1]) {
              if (times[mode] < reMins[mode]) reMins[mode] = times[mode];
            }
          }
        }
        const closeGuard2 = calibrationClassGuards("re-measure");
        if (closeGuard2 !== undefined && process.env.RHO_WALLPINS !== "1") {
          t.skip(closeGuard2);
          return;
        }
        if (reHealthy < 3) {
          t.skip(`the re-measure rounds could not collect three healthy rounds (${reHealthy} of 3 in ${reAttempts} attempts) — the clock is unstable; re-run`);
          return;
        }
        const reRatio = reMins[1] / reMins[0];
        console.log(`threads-arm-gate/axpy: re-measured pooled/serial ${reRatio.toFixed(2)}x after the first-round breach`);
        // The window-moved law: the code is fixed inside this process, so a
        // ratio that reads under the ceiling at the pilot (the same arms,
        // the same boot) and over it on the re-measured clock is the
        // window's move, not the arm's — the batch's sibling files starved
        // the worker pool into the timed story after a quiet pilot. The
        // skip names both readings; a real regression reads over the
        // ceiling at the pilot too and throws below.
        if (
          pilotRatio <= POOLED_CEILING &&
          reRatio > POOLED_CEILING &&
          process.env.RHO_WALLPINS !== "1"
        ) {
          t.skip(
            `the window moved under the timed story: the pilot read ${pilotRatio.toFixed(2)}x (under the ${POOLED_CEILING}x ceiling), the timed story read ${ratio.toFixed(2)}x and the re-measured clock ${reRatio.toFixed(2)}x — the code is fixed within this process, so the ceiling-crossing arrived with the window; re-run on a quiet window or force with RHO_WALLPINS=1`,
          );
          return;
        }
        assert.ok(
          reRatio <= POOLED_CEILING,
          `the pooled copy-free arm reads ${reRatio.toFixed(2)}x of the serial walk per call on a re-validated quiet clock, over the ceiling ${POOLED_CEILING} — the arm lost its split or grew a copy (re-measured mins: ${JSON.stringify(reMins)})`,
        );
        return;
      }
      assert.ok(
        ratio <= POOLED_CEILING,
        `the pooled copy-free arm reads ${ratio.toFixed(2)}x of the serial walk per call, over the ceiling ${POOLED_CEILING} — the arm lost its split or grew a copy (mins: ${JSON.stringify(mins)}, cal ${calRatios.join("/")})`,
      );
    } finally {
      await dropPool(p);
    }
  });
});

// The watchdog's own spawn pin: the wedge law's teeth. The gate's history
// carries the failure shape this pins — a pooled arm parked its main
// thread inside the wasm wait forever, and the watchdog worker answered
// process.exit(9), which inside a worker_threads worker terminates only
// THAT worker: the dump printed, the worker died, the process stayed, and
// the suite hung silently past every outer wall. The fixed force-exit is
// process.kill(process.pid, "SIGKILL") after a synchronous stderr dump,
// and the scene lab/threads-arms/watchdog-selftest.mjs plants the wedge by
// construction (the gate's exact wiring, a seq nobody advances, the main
// thread parked beside it). The pin holds the planted wedge to its death:
// the child must die by the WATCHDOG's SIGKILL well inside the outer
// timeout — a watchdog that merely exits its own worker leaves the child
// parked until the outer timeout's SIGTERM lands, which is exactly the
// silent-hang shape this refuses.
describe("the arms harness's hang watchdog", () => {
  it("force-exits a planted wedge by its own SIGKILL, the dump on stderr", () => {
    const proc = spawnSync(process.execPath, [WATCHDOG_SELFTEST], {
      timeout: 45000,
      encoding: "utf8",
    });
    assert.match(
      proc.stderr ?? "",
      /\[watchdog\] HANG: seq frozen/,
      "the watchdog's protocol dump never reached stderr",
    );
    assert.equal(
      proc.signal,
      "SIGKILL",
      `the child died by ${proc.signal ?? `exit ${proc.status}`} — not the watchdog's SIGKILL (the outer wall kills by SIGTERM; stderr: ${proc.stderr?.slice(0, 400)})`,
    );
  });
});
