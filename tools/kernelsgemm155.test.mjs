import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  compileProject,
  instantiateRho,
  readRhoAbi,
} from "../packages/compiler/dist/src/index.js";
import {
  calibrationReading,
  CALIBRATION_LOAD_FACTOR,
  SATURATION_LOADAVG_PER_CORE,
} from "../packages/compiler/dist/src/calibration.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";

/**
 * The gemm155 lane's pins: @rho-libs/kernels' matmul capability pair (the
 * blocked register-tiled vector walk under #[cfg(simd)], the plain scalar
 * i-k-j walk under #[cfg(not(simd))]) held to its two laws on the fast
 * suite.
 *
 * 1. The both-builds agreement: one driver over the vector arm's paths
 *    (whole panels, the m/k/n remainder shapes, several column blocks, the
 *    k == 0 empty sums, the extras-keep law) compiled under the default
 *    build and under `features: []` answers byte-identical stdout — the
 *    arms are bit-identical by construction and the run proves it through
 *    the real pipeline. The ABI recordings ride beside it: the default
 *    build's module records the simd tier, the no-features build records
 *    none (the recording follows the bytes).
 *
 * 2. The perf gate: the declared minimum speedup of the vector walk over
 *    kernels' own SIMD-off baseline (the same call under `features: []`,
 *    which runs the scalar arm) at the 64^3 f32 shape, measured as an
 *    interleaved back-to-back A/B with the repo's calibration kernel
 *    guarding every window (test/wall-pins.ts's pattern). The gate fails on
 *    a planted regression — a dead vector arm collapses the ratio to ~1 and
 *    the assertion names the numbers — and skips cleanly with the named
 *    reason when the calibration reads the machine loaded. Ratios from the
 *    interleaved windows are the claim; no absolute wall is ever asserted.
 *
 * The full three-way records (nn's hand arm and the plain triple loop
 * beside these two, both engines, the size sweep) live in
 * lab/results/kernelsgemm155.json, measured by lab/kernelsgemm155-ab.mjs.
 */

const TESTS_DIR = fileURLToPath(new URL("../tests/kernels/", import.meta.url));
const resolveImport = diskResolver();

/** The declared minimum the gate holds: the vector walk answers at least
 * this many times over the SIMD-off baseline at 64^3 f32 (the record's
 * declared-minimum gate; the measured run lands far above it). */
const DECLARED_MIN_SPEEDUP = 2.5;

/** The A/B counting basis: warm-ups, then min-of-N interleaved rounds with
 * one calibration reading between rounds, the order rotated per round. */
const GATE_ROUNDS = 3;
const GATE_WARMUPS = 2;

function compileGemmDriver(source, name, build) {
  const project = compileProject(source, {
    path: join(TESTS_DIR, `${name}.rho`),
    resolve: resolveImport,
    scopes: [{ dir: TESTS_DIR.replace(/[/\\]+$/, ""), dependencies: repoDependencyTable() }],
    ...(build !== undefined ? { build } : {}),
  });
  assert.equal(
    project.result.ok,
    true,
    `${name} failed to compile:\n${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
  );
  return project;
}

async function runDriver(project) {
  const stdout = { text: "" };
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const rc = instance.exports.main();
  assert.equal(rc, 0, "the driver's main must answer 0");
  assert.equal(instance.exports.__rho_live_objects(), 0, "the run must leak nothing");
  return stdout.text;
}

// The both-builds driver: the shapes the vector arm's paths need, one
// checksum line per shape so a divergence names its shape. The f64 and f32
// products accumulate k ascending in both arms, so every line must be
// byte-identical across builds — a divergence is a bug, not a rounding
// story.
const BOTH_BUILDS_DRIVER = [
  'import "kernels/gemm";',
  "",
  "fn fillLcg64(mut a: Array[f64], n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n {",
  "    state = state * 1664525 + 1013904223;",
  "    a[i] = (state >> 8 & 65535) as f64 / 32768.0 - 1.0;",
  "  }",
  "}",
  "",
  "fn fillLcg32(mut a: Array[f32], n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n {",
  "    state = state * 1664525 + 1013904223;",
  "    a[i] = (state >> 8 & 65535) as f32 / 32768.0 - 1.0;",
  "  }",
  "}",
  "",
  "fn sum64(a: Array[f64]) -> f64 {",
  "  let mut s = 0.0;",
  "  for i in 0..a.len() {",
  "    s += a[i];",
  "  }",
  "  s",
  "}",
  "",
  "fn sum32(a: Array[f32]) -> f64 {",
  "  let mut s = 0.0;",
  "  for i in 0..a.len() {",
  "    s += a[i] as f64;",
  "  }",
  "  s",
  "}",
  "",
  "fn shape64(m: i32, k: i32, n: i32, seed: i32) -> f64 {",
  "  let mut a: Array[f64] = Array.new(m * k, 0.0);",
  "  let mut b: Array[f64] = Array.new(k * n, 0.0);",
  "  fillLcg64(a, m * k, seed);",
  "  fillLcg64(b, k * n, seed + 7);",
  "  match gemm.matmul(a, b, m, k, n) {",
  "    Ok(c) => sum64(c),",
  "    Err(_) => -1.0,",
  "  }",
  "}",
  "",
  "fn shape32(m: i32, k: i32, n: i32, seed: i32) -> f64 {",
  "  let mut a: Array[f32] = Array.new(m * k, 0.0);",
  "  let mut b: Array[f32] = Array.new(k * n, 0.0);",
  "  fillLcg32(a, m * k, seed);",
  "  fillLcg32(b, k * n, seed + 7);",
  "  match gemm.matmulF32(a, b, m, k, n) {",
  "    Ok(c) => sum32(c),",
  "    Err(_) => -1.0,",
  "  }",
  "}",
  "",
  "fn main() -> i32 {",
  "  // Whole panels, every remainder at once, several column blocks.",
  '  println("f64 64: ${shape64(64, 64, 64, 1000)}");',
  '  println("f64 remainders: ${shape64(63, 65, 7, 2000)}");',
  '  println("f64 blocks: ${shape64(20, 128, 100, 3000)}");',
  '  println("f32 64: ${shape32(64, 64, 64, 4000)}");',
  '  println("f32 remainders: ${shape32(33, 17, 9, 5000)}");',
  '  println("f32 blocks: ${shape32(20, 128, 100, 6000)}");',
  "  // The k == 0 empty sums and the extras-keep law.",
  "  let z: Array[f64] = [1.0, 2.0];",
  "  let w: Array[f64] = [3.0, 4.0];",
  "  let mut out: Array[f64] = [9.5, 9.5, 9.5, 9.5, 9.5, 9.5];",
  "  match gemm.matmulInto(out, z, w, 2, 0, 2) {",
  "    Ok(_) => {},",
  "    Err(_) => return 1,",
  "  }",
  '  println("k0: ${sum64(out)}");',
  "  0",
  "}",
  "",
].join("\n");

describe("gemm155: the matmul capability pair (kernels/gemm)", () => {
  it("the vector arm and the scalar arm answer identical bits under both builds", async () => {
    const accel = compileGemmDriver(BOTH_BUILDS_DRIVER, "gemm155-both-accel");
    const base = compileGemmDriver(BOTH_BUILDS_DRIVER, "gemm155-both-base", {
      features: [],
    });
    // The ABI recordings follow the bytes: the default build's module
    // needs the simd tier, the no-features build records none.
    assert.deepEqual(readRhoAbi(accel.result.wasm).features, ["simd"]);
    assert.deepEqual(readRhoAbi(base.result.wasm).features, []);
    const accelOut = await runDriver(accel);
    const baseOut = await runDriver(base);
    assert.equal(
      accelOut,
      baseOut,
      "the builds disagree — the arms are bit-identical by construction, so this is a bug, not a rounding story",
    );
  });

  it("the vector walk holds its declared minimum over the SIMD-off baseline at 64^3 f32", async (t) => {
    // The gate's own A/B: the same driver under the default build and under
    // features: [], interleaved back to back, calibrated per round.
    const driver = [
      'import "kernels/gemm";',
      "",
      "fn main() -> i32 {",
      "  let m = 64;",
      "  let kk = 64;",
      "  let n = 64;",
      "  let a: Array[f32] = Array.new(m * kk, 1.25);",
      "  let b: Array[f32] = Array.new(kk * n, 0.5);",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < 60 {",
      "    let mut out: Array[f32] = Array.new(m * n, 0.0);",
      "    match gemm.matmulIntoF32(out, a, b, m, kk, n) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    acc = out[m * n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ].join("\n");

    const accel = compileGemmDriver(driver, "gemm155-gate-accel");
    const base = compileGemmDriver(driver, "gemm155-gate-base", { features: [] });

    const makeArm = async (project) => {
      const stdout = { text: "" };
      const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      });
      return {
        run: () => {
          const t0 = performance.now();
          const rc = Number(instance.exports.main());
          const ms = performance.now() - t0;
          if (rc !== 0) throw new Error(`main() returned ${rc}`);
          return ms;
        },
        lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
      };
    };
    const on = await makeArm(accel);
    const off = await makeArm(base);

    // The laws before timing: byte-identical checksum lines (the arms are
    // bit-identical by construction).
    on.run();
    off.run();
    assert.equal(
      on.lastLine(),
      off.lastLine(),
      "the gate's arms disagree — a divergence is a bug, not a rounding story",
    );

    // The load guards, before any timing: the calibration kernel reads the
    // clock's bias and the saturation bar reads the machine. Either one
    // past its boundary skips the pin with the named reason — a bound that
    // breaches on a loaded machine is a false red by construction.
    const loadAvg1m = osMod.loadavg()[0];
    const saturationBar = SATURATION_LOADAVG_PER_CORE * osMod.cpus().length;
    if (loadAvg1m >= saturationBar) {
      t.skip(`the 1-minute load average ${loadAvg1m.toFixed(2)} sits at or over the saturation bar ${saturationBar.toFixed(0)} — the pin skips (a saturated machine biases every wall the same way and kills runners; see the calibration module's header)`);
      return;
    }
    const cal0 = calibrationReading();
    if (cal0.verdict !== "healthy") {
      t.skip(`the calibration kernel read ${cal0.observedMs.toFixed(1)}ms against the ${cal0.referenceMs.toFixed(1)}ms quiet anchor (ratio ${cal0.ratio.toFixed(2)}x over the ${CALIBRATION_LOAD_FACTOR}x bar) — the machine is uniformly slow right now and the pin skips`);
      return;
    }

    for (let w = 0; w < GATE_WARMUPS; w++) {
      on.run();
      off.run();
    }
    const mins = { on: Infinity, off: Infinity };
    let poisonedRounds = 0;
    for (let round = 0; round < GATE_ROUNDS; round++) {
      const cal = calibrationReading();
      const poisoned = cal.ratio > 1.8;
      if (poisoned) poisonedRounds += 1;
      // Rotate the order so no side systematically rides the freshest slice
      // of a load burst; the min rides every round's samples (a burst only
      // ever inflates a wall).
      const order = round % 2 === 0 ? ["on", "off"] : ["off", "on"];
      for (const side of order) {
        const ms = side === "on" ? on.run() : off.run();
        mins[side] = Math.min(mins[side], ms);
      }
    }

    // Re-validate the clock immediately before asserting (the verdicts are
    // seconds stale by then); a loaded re-read skips, a healthy re-read
    // lets a breach throw.
    const calEnd = calibrationReading();
    const speedup = mins.off / mins.on;
    if (speedup < DECLARED_MIN_SPEEDUP) {
      if (calEnd.verdict !== "healthy") {
        t.skip(`the gate read ${speedup.toFixed(2)}x against its ${DECLARED_MIN_SPEEDUP}x floor, but the closing calibration read ${calEnd.observedMs.toFixed(1)}ms (ratio ${calEnd.ratio.toFixed(2)}x) — the machine went uniformly slow mid-gate and the pin skips rather than answer a misbiased clock`);
        return;
      }
      assert.ok(
        speedup >= DECLARED_MIN_SPEEDUP,
        `the vector walk answered ${speedup.toFixed(3)}x over the SIMD-off baseline against the declared minimum ${DECLARED_MIN_SPEEDUP}x (min on ${mins.on.toFixed(3)}ms, min off ${mins.off.toFixed(3)}ms, ${poisonedRounds} poisoned calibration windows) — the vector arm is dead or slower than its scalar twin; see lab/results/kernelsgemm155.json for the recorded run`,
      );
    }
    assert.ok(
      speedup >= 1.0,
      `the vector walk must not be slower than the SIMD-off baseline it replaces (read ${speedup.toFixed(3)}x)`,
    );
  });
});
