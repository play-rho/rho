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
  CALIBRATION_REFERENCE_MS,
  DEV_CLASS_BAND_LOW_MS,
  DEV_CLASS_BAND_HIGH_MS,
  readsOutsideDevClassBand,
  devClassBandSkipMessage,
} from "../packages/compiler/dist/src/calibration.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";

/**
 * The kernelsgemm gate's pins: @rho-libs/kernels' matmul capability pair (the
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
 * The measured readings — the call against its SIMD-off twin, the plain
 * triple loop and the JS twin, on both engines — live in the numerics
 * census's gemm rows (lab/results/numerics-census.json).
 */

const TESTS_DIR = fileURLToPath(new URL("../tests/kernels/", import.meta.url));
const resolveImport = diskResolver();

/** The declared minimum the gate holds: the vector walk answers at least
 * this many times over the SIMD-off baseline at 64^3 f32 (the record's
 * declared-minimum gate; the measured run lands far above it). */
const DECLARED_MIN_SPEEDUP = 2.5;

/** The operator's force flag: RHO_WALLPINS=1 reads past every spread-class
 * guard, this file's dev-class band sweep included — on the hosted class
 * the pin may then red, which is honest (the operator asked). */
const FORCE = process.env.RHO_WALLPINS === "1";

/** The dev-class band sweep the breach path consults: a machine class
 * whose calibration windows all read healthy (inside the 2.5x load bar)
 * can still compress a ratio floor below its bar — the same hosted
 * compression shape that answered the conv FIR walk's 2.2x floor at
 * 2.159x with 0 poisoned windows — so a ratio read off a machine class
 * the floor was never measured on is not an answer. ANY window whose
 * absolute kernel wall leaves the dev-class band skips the gate; a green
 * gain never consults the sweep, and an in-band breach still answers
 * through the assert. */
function hostedBandSkipReason(calibrationRatios, forced) {
  if (forced) return undefined;
  for (const entry of calibrationRatios) {
    const wallMs = entry.ratio * CALIBRATION_REFERENCE_MS;
    if (readsOutsideDevClassBand(wallMs)) return devClassBandSkipMessage(wallMs);
  }
  return undefined;
}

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

describe("kernelsgemm: the matmul capability pair (kernels/gemm)", () => {
  it("the vector arm and the scalar arm answer identical bits under both builds", async () => {
    const accel = compileGemmDriver(BOTH_BUILDS_DRIVER, "gemm-both-accel");
    const base = compileGemmDriver(BOTH_BUILDS_DRIVER, "gemm-both-base", {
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

    const accel = compileGemmDriver(driver, "gemm-gate-accel");
    const base = compileGemmDriver(driver, "gemm-gate-base", { features: [] });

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
    // Every calibration window the take reads, for the breach path's
    // dev-class band sweep (the hostedguard's honest keying: the class is
    // judged by its own windows' absolute walls, not by the verdicts).
    const windowRatios = [cal0.ratio];

    for (let w = 0; w < GATE_WARMUPS; w++) {
      on.run();
      off.run();
    }
    const mins = { on: Infinity, off: Infinity };
    let poisonedRounds = 0;
    for (let round = 0; round < GATE_ROUNDS; round++) {
      const cal = calibrationReading();
      windowRatios.push(cal.ratio);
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
      // The breach survived every ratio-side guard: consult the dev-class
      // band sweep before answering — a ratio read off a machine class
      // the floor was never measured on is not an answer (the conv FIR
      // walk's hosted face answered 2.159x against its 2.2x floor with 0
      // poisoned windows and a healthy closing calibration; the same
      // class that red the parity plant at 0.90x and the vec-refusal
      // floor at 0.820).
      windowRatios.push(calEnd.ratio);
      const band = hostedBandSkipReason(windowRatios, FORCE);
      if (band !== undefined) {
        t.skip(band);
        return;
      }
      assert.ok(
        speedup >= DECLARED_MIN_SPEEDUP,
        `the vector walk answered ${speedup.toFixed(3)}x over the SIMD-off baseline against the declared minimum ${DECLARED_MIN_SPEEDUP}x (min on ${mins.on.toFixed(3)}ms, min off ${mins.off.toFixed(3)}ms, ${poisonedRounds} poisoned calibration windows) — the vector arm is dead or slower than its scalar twin; see the numerics census's gemm rows for the recorded readings`,
      );
    }
    assert.ok(
      speedup >= 1.0,
      `the vector walk must not be slower than the SIMD-off baseline it replaces (read ${speedup.toFixed(3)}x)`,
    );
  });
});

describe("kernelsgemm: the declared minimum's dev-class band guard (the speedup floor is a dev-class measurement)", () => {
  // The gate's ratio floor is a machine-class reading: the hosted x64
  // legs answered the conv FIR walk's floor at 2.159x with 0 poisoned
  // calibration windows and a healthy closing calibration — both arms
  // fast, the benefit squeezed — the same compression shape the parity
  // plant (0.90x vs 1.10) and the vec-refusal floor (0.820 vs 0.80)
  // recorded before their band guards landed, and the gemm gate rides
  // the same interleaved A/B harness one hosted variance away from the
  // same face. The breach path therefore consults the same dev-class
  // band sweep the numerics and vec-refusal pins carry — the same
  // constants riding the same anchor (DEV_CLASS_BAND_LOW_MS/HIGH_MS at
  // [0.80x, 1.15x] x CALIBRATION_REFERENCE_MS = [6.4, 9.2]ms, so the
  // anchor's one-line re-measure law moves these edges with the
  // floors'), the same any-window-out skip naming the offending wall
  // and the band, and RHO_WALLPINS=1 forcing past uniformly. These
  // units drive the sweep with planted readings, so the decision is
  // red-proofed without faking a machine: recorded dev windows keep the
  // gate answering (the real ratio assertion stays live), planted
  // out-of-band windows skip with the reason naming themselves, and the
  // force flag reads past on the same planted readings.
  it("the edges ride the same anchor the floors' do (the one-line re-measure law moves them)", () => {
    assert.equal(DEV_CLASS_BAND_LOW_MS, CALIBRATION_REFERENCE_MS * 0.8);
    assert.equal(DEV_CLASS_BAND_HIGH_MS, CALIBRATION_REFERENCE_MS * 1.15);
    assert.equal(CALIBRATION_REFERENCE_MS, 8);
  });

  it("every recorded dev-class window keeps the gate answering (the real ratio assertion stays live)", () => {
    // The recorded dev-class population (the numerics floors' records'
    // calibration walls): the sweep answers none of them, so a dev-class
    // breach falls through to the assert and answers honestly — and a
    // green gain never consults the sweep at all. On the dev class the
    // gate answers, never skips.
    const devWalls = [7.9556, 8.03, 8.1687, 8.4, 8.45];
    for (const wallMs of devWalls) {
      assert.equal(readsOutsideDevClassBand(wallMs), false, `${wallMs}ms is a recorded dev-class wall and must not skip the gate`);
    }
    assert.equal(hostedBandSkipReason(devWalls.map((m) => ({ ratio: m / CALIBRATION_REFERENCE_MS })), false), undefined);
  });

  it("the planted hosted-class compression skips the gate's breach naming the wall and the band", () => {
    // The hosted leg's windows ride 0.99-1.23x of the anchor; the 1.23x
    // tail (9.84ms) leaves the dev band — the compression shape that
    // squeezed the conv FIR walk's ratio under its floor.
    const reason = hostedBandSkipReason([{ ratio: 0.99 }, { ratio: 1.23 }], false);
    assert.match(reason, /9\.8ms against the dev-class band 6\.4\.\.9\.2ms/);
    assert.match(reason, /the hosted runner compresses the benefit ratios/);
    assert.match(reason, /RHO_WALLPINS=1 forces past/);
  });

  it("a planted fast-core wall outside the low edge skips the gate the same way", () => {
    const reason = hostedBandSkipReason([{ ratio: 0.75 }], false);
    assert.match(reason, /6\.0ms against the dev-class band 6\.4\.\.9\.2ms/);
  });

  it("the edges read in-band and strictly outside reads out (the house boundary)", () => {
    assert.equal(readsOutsideDevClassBand(6.4), false);
    assert.equal(readsOutsideDevClassBand(9.2), false);
    assert.equal(readsOutsideDevClassBand(6.39), true);
    assert.equal(readsOutsideDevClassBand(9.21), true);
  });

  it("the force flag reads past the gate's band guard on the same planted readings", () => {
    assert.equal(hostedBandSkipReason([{ ratio: 1.23 }, { ratio: 0.75 }], true), undefined);
  });
});
