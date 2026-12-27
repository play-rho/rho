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
 * The kernelsbytes155 lane's pins: @rho-libs/kernels' byte-string window
 * kernels (kernels/bytes — the fill/copy/add walks, the RGB plane pair and
 * the saturating pack, each an explicit `#[cfg(simd)]` window walk beside
 * its `#[cfg(not(simd))]` scalar twin) held to their two laws on the fast
 * suite, in the shape tools/kernelsgemm155.test.mjs pins the matmul pair.
 *
 * 1. The both-builds agreement: one driver over every accelerated walk's
 *    paths (whole 16-byte groups, the scalar tails, single-pixel and
 *    sub-group remainders, the saturating corners) compiled under the
 *    default build and under `features: []` answers byte-identical stdout
 *    — the arms are byte-identical by construction (integer lanes carry no
 *    rounding; the SWAR add's carry identity is per byte) and the run
 *    proves it through the real pipeline. The ABI recordings ride beside
 *    it: the default build's module records the simd tier, the
 *    no-features build records none (the recording follows the bytes).
 *
 * 2. The perf gate: the declared minimum speedup of the window walks over
 *    the same calls under `features: []` (which run the scalar arms) at
 *    two representative shapes — the SWAR byte add at 4096 bytes (the PNG
 *    defilter's row width class) and the RGB plane deinterleave at 4096
 *    pixels (the image converts' row width class) — measured as
 *    interleaved back-to-back A/Bs with the repo's calibration kernel
 *    guarding every window (test/wall-pins.ts's pattern). A gate fails on
 *    a planted regression — a dead window arm collapses the ratio to ~1
 *    and the assertion names the numbers — and skips cleanly with the
 *    named reason when the calibration or the saturation bar reads the
 *    machine loaded. Ratios from the interleaved windows are the claim; no
 *    absolute wall is ever asserted.
 *
 * The full three-way records (the window walk against the plain naive byte
 * loop and the SIMD-off baseline, both engines, the size sweep including
 * the tail shapes) live in lab/results/kernelsbytes155.json, measured by
 * lab/kernelsbytes155-ab.mjs.
 */

const TESTS_DIR = fileURLToPath(new URL("../tests/kernels/", import.meta.url));
const resolveImport = diskResolver();

/** The declared minima the gates hold: deliberately under the record's
 * measured readings (the floors are the regression detector's — a dead
 * window arm reads ~1.0x and fails with headroom to spare). */
const DECLARED_MIN = { add4096: 2.0, deinterleave4096: 1.5 };

/** The A/B counting basis: warm-ups, then min-of-N interleaved rounds with
 * one calibration reading between rounds, the order rotated per round. */
const GATE_ROUNDS = 3;
const GATE_WARMUPS = 2;

function compileBytesDriver(source, name, build) {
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

// The both-builds driver: every accelerated walk's paths, one checksum
// line per shape so a divergence names its shape. Every op's answer is a
// byte (or an exact integer sum of bytes) under both arms, so every line
// must be byte-identical across builds — a divergence is a bug, not a
// rounding story.
const BOTH_BUILDS_DRIVER = [
  'import "kernels/bytes";',
  "",
  "fn fillLcg(mut b: Bytes, n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n {",
  "    state = state * 1664525 + 1013904223;",
  "    b[i] = state >> 8 & 255;",
  "  }",
  "}",
  "",
  "fn byteSum(b: Bytes) -> i64 {",
  "  let mut acc: i64 = 0;",
  "  for i in 0..b.len() {",
  "    acc += b[i] as i64;",
  "  }",
  "  acc",
  "}",
  "",
  "fn main() -> i32 {",
  "  // Whole 16-byte groups, group edges, the scalar tails, singletons.",
  "  let sizes: Array[i32] = [0, 1, 15, 16, 17, 33, 255, 4095, 4096];",
  "  let mut k = 0;",
  "  while k < sizes.len() {",
  "    let n = sizes[k];",
  "    let mut src: Bytes = Bytes.new(n, 0byte);",
  "    fillLcg(src, n, 1000 + n);",
  "    let mut src2: Bytes = Bytes.new(n, 0byte);",
  "    fillLcg(src2, n, 1000 + n);",
  "    let mut prev: Bytes = Bytes.new(n, 0byte);",
  "    fillLcg(prev, n, 2000 + n);",
  "    let mut dst: Bytes = Bytes.new(n, 0byte);",
  "    bytes.fillInto(dst, 0x5a);",
  '    println("fill ${n}: ${byteSum(dst)}");',
  "    match bytes.copyInto(dst, src[0..n]) {",
  "      Ok(_) => {},",
  "      Err(_) => return 1,",
  "    }",
  '    println("copy ${n}: ${byteSum(dst)}");',
  "    match bytes.addInto(dst, prev) {",
  "      Ok(_) => {},",
  "      Err(_) => return 1,",
  "    }",
  '    println("add ${n}: ${byteSum(dst)}");',
  "    let px = n / 3;",
  "    let mut r: Bytes = Bytes.new(px, 0byte);",
  "    let mut g: Bytes = Bytes.new(px, 0byte);",
  "    let mut b: Bytes = Bytes.new(px, 0byte);",
  "    match bytes.deinterleave3Into(r, g, b, src2, px) {",
  "      Ok(_) => {},",
  "      Err(_) => return 1,",
  "    }",
  '    println("split ${px}: ${byteSum(r) + byteSum(g) + byteSum(b)}");',
  "    match bytes.interleave3Into(dst, r, g, b, px) {",
  "      Ok(_) => {},",
  "      Err(_) => return 1,",
  "    }",
  '    println("join ${px}: ${byteSum(dst)}");',
  "    let mut vals: Array[i32] = Array.new(n, 0);",
  "    let mut vi = 0;",
  "    let mut vseed = 4000 + n;",
  "    while vi < n {",
  "      vseed = vseed * 1664525 + 1013904223;",
  "      vals[vi] = (vseed >> 12 & 511) - 256;",
  "      vi += 1;",
  "    }",
  "    match bytes.packInto(dst, vals) {",
  "      Ok(_) => {},",
  "      Err(_) => return 1,",
  "    }",
  '    println("pack ${n}: ${byteSum(dst)}");',
  "    k += 1;",
  "  }",
  "  // The saturating corners and the low-eight-bits wrap.",
  '  println("corners: ${bytes.fill(3, 300)[2]}");',
  "  let mut wrapRow: Bytes = Bytes.new(2, 200byte);",
  "  let wrapUp: Bytes = Bytes.new(2, 100byte);",
  "  match bytes.addInto(wrapRow, wrapUp) {",
  "    Ok(_) => {},",
  "    Err(_) => return 1,",
  "  }",
  '  println("wrap: ${wrapRow[1]}");',
  "  0",
  "}",
  "",
].join("\n");

// One gate shape: name, the reps per timed call, the declared minimum.
const GATES = [
  {
    name: "add-4096",
    min: DECLARED_MIN.add4096,
    driver: (reps) =>
      [
        'import "kernels/bytes";',
        "",
        "fn main() -> i32 {",
        "  let n = 4096;",
        "  let mut cur: Bytes = Bytes.new(n, 0byte);",
        "  let prev: Bytes = Bytes.new(n, 130byte);",
        "  let mut acc: i64 = 0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    match bytes.addInto(cur, prev) {",
        "      Ok(_) => {},",
        "      Err(_) => return 1,",
        "    }",
        "    acc += cur[r & 4095] as i64;",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ].join("\n"),
    reps: 2000,
  },
  {
    name: "deinterleave-4096",
    min: DECLARED_MIN.deinterleave4096,
    driver: (reps) =>
      [
        'import "kernels/bytes";',
        "",
        "fn main() -> i32 {",
        "  let px = 4096;",
        "  let src: Bytes = Bytes.new(px * 3, 7byte);",
        "  let r: Bytes = Bytes.new(px, 0byte);",
        "  let g: Bytes = Bytes.new(px, 0byte);",
        "  let b: Bytes = Bytes.new(px, 0byte);",
        "  let mut acc: i64 = 0;",
        "  let mut r2 = 0;",
        "  while r2 < ${reps} {",
        "    match bytes.deinterleave3Into(r, g, b, src, px) {",
        "      Ok(_) => {},",
        "      Err(_) => return 1,",
        "    }",
        "    acc += r[r2 & 4095] as i64 + g[r2 & 4095] as i64;",
        "    r2 += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ].join("\n"),
    reps: 300,
  },
];

describe("kernelsbytes155: the byte-string window kernels (kernels/bytes)", () => {
  it("the window walks and the scalar arms answer identical bytes under both builds", async () => {
    const accel = compileBytesDriver(BOTH_BUILDS_DRIVER, "bytes155-both-accel");
    const base = compileBytesDriver(BOTH_BUILDS_DRIVER, "bytes155-both-base", {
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
      "the builds disagree — the arms are byte-identical by construction, so this is a bug, not a rounding story",
    );
  });

  for (const gate of GATES) {
    it(`the window walk holds its declared minimum over the scalar arm at ${gate.name}`, async (t) => {
      // The gate's own A/B: the same driver under the default build and
      // under features: [], interleaved back to back, calibrated per round.
      const driver = gate.driver("${reps}").replace("${reps}", String(gate.reps));
      const accel = compileBytesDriver(driver, `bytes155-gate-${gate.name}-accel`);
      const base = compileBytesDriver(driver, `bytes155-gate-${gate.name}-base`, {
        features: [],
      });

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

      // The laws before timing: byte-identical checksum lines (the arms
      // are byte-identical by construction).
      on.run();
      off.run();
      assert.equal(
        on.lastLine(),
        off.lastLine(),
        "the gate's arms disagree — a divergence is a bug, not a rounding story",
      );

      // The load guards, before any timing: the calibration kernel reads
      // the clock's bias and the saturation bar reads the machine. Either
      // one past its boundary skips the pin with the named reason — a
      // bound that breaches on a loaded machine is a false red by
      // construction.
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
        // Rotate the order so no side systematically rides the freshest
        // slice of a load burst; the min rides every round's samples (a
        // burst only ever inflates a wall).
        const order = round % 2 === 0 ? ["on", "off"] : ["off", "on"];
        for (const side of order) {
          const ms = side === "on" ? on.run() : off.run();
          mins[side] = Math.min(mins[side], ms);
        }
      }

      // Re-validate the clock immediately before asserting (the verdicts
      // are seconds stale by then); a loaded re-read skips, a healthy
      // re-read lets a breach throw.
      const calEnd = calibrationReading();
      const speedup = mins.off / mins.on;
      if (speedup < gate.min) {
        if (calEnd.verdict !== "healthy") {
          t.skip(`the gate read ${speedup.toFixed(2)}x against its ${gate.min}x floor, but the closing calibration read ${calEnd.observedMs.toFixed(1)}ms (ratio ${calEnd.ratio.toFixed(2)}x) — the machine went uniformly slow mid-gate and the pin skips rather than answer a misbiased clock`);
          return;
        }
        assert.ok(
          speedup >= gate.min,
          `the window walk answered ${speedup.toFixed(3)}x over the scalar arm against the declared minimum ${gate.min}x (min on ${mins.on.toFixed(3)}ms, min off ${mins.off.toFixed(3)}ms, ${poisonedRounds} poisoned calibration windows) — the window arm is dead or slower than its scalar twin; see lab/results/kernelsbytes155.json for the recorded run`,
        );
      }
      assert.ok(
        speedup >= 1.0,
        `the window walk must not be slower than the scalar arm it replaces (read ${speedup.toFixed(3)}x)`,
      );
    });
  }
});
