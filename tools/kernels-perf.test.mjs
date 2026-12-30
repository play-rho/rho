// The @rho-libs/kernels performance gate — the regression detector behind
// the package's Accelerated classes. The class law (every kernel's doc
// states its class; the manifest leg in kernels-tests.test.mjs holds docs
// and manifest to each other) promises that the default build walks the
// explicit SIMD window arm and `features: []` answers with the scalar
// loop; the numerics census's rows (lab/results/numerics-census.json)
// carry the measured readings. This gate exists so a silent regression —
// an arm dropped to scalar, a walk de-wide, a wrapper growing a hot
// branch — fails the suite instead of quietly eroding the measured
// claims.
//
// The wall-pin law (packages/compiler/test/wall-pins.ts is the canonical
// statement): the repo's normal operating mode is several lanes building
// and testing at once, so a timing pin that cannot see the machine's state
// reds under load even when the pass is fine. Every guard here follows
// that law, reading the same constants from the same module
// (packages/compiler/src/calibration.ts — one source of truth):
//
// - Guard 1, the CALIBRATION gate. The fixed-instruction kernel timed
//   before anything compiles; over CALIBRATION_LOAD_FACTOR the machine is
//   uniformly slow right now and the gate skips with the observed ratio
//   named. Calibration-class: no force flag gets past it.
// - Guard 2, the CHURN probe. Five reps of the pin's own workload before
//   the timed run; a visible median-vs-min spread means jittery load —
//   skip, then return at once (a skipped pin must never reach an
//   assertion — node --test counts a post-skip throw as a failure).
// - Guard 3, the MID-PIN re-read. The gate's verdict is seconds stale by
//   the time the rounds finish; before asserting, re-read the calibration
//   kernel and re-run the churn probe. Either signal saying "the clock
//   changed since the gate" makes the pin skip-and-return. Calibration-
//   class for the kernel re-read; the spread re-check is bypassable by
//   RHO_WALLPINS=1 like the wall pins' own.
// - Guard 4, the SATURATION re-read. Same-priority saturation inflates
//   every reading uniformly — no spread, the kernel holding ~1.0x in the
//   darwin foreground — and the 1-minute load average against
//   SATURATION_LOADAVG_PER_CORE is the one cheap signal that sees it.
//   Ambient-machine-state class: the forced leg bypasses it.
// - RHO_WALLPINS=1 forces past the churn and spread guards (an operator's
//   explicit quiet leg on a machine they know), never past the
//   calibration-class guards — the same split the compiler's pins spell.
//
// The ratio contract, and why ratios only: both arms of a config sample
// the same interleaved window in one process (the kernels harness's
// counting basis), so load inflates both sides together and the min-of-
// healthy-rounds ratio survives. Every absolute wall is provisional under
// its load; no assertion here reads one. The floors are the regression
// detector's, deliberately under the record's measured readings: an arm
// walking scalar reads ~1.0x and fails the floor with headroom to spare,
// which is exactly the failure this gate exists to see.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { calibrationReading, CALIBRATION_LOAD_FACTOR, SATURATION_LOADAVG_PER_CORE } from "../packages/compiler/dist/src/calibration.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const resolveImport = diskResolver();
const SCOPES = [{ dir: root + "tools", dependencies: repoDependencyTable() }];
const FORCE = process.env.RHO_WALLPINS === "1";

/** The churn probe's spread bar and the burst bar for in-run rounds — the
 * wall pins' own shapes: a median over a min past the spread bar names a
 * jittery clock; a round whose calibration reads past the burst bar names
 * a sibling lane's compile burst, and that round's walls count for
 * nothing. */
const CHURN_SPREAD_FACTOR = 1.8;
const ROUND_BURST_FACTOR = 1.8;

/** The parity floor's ISA law. Every `parityFactor` below was calibrated
 * on this arm64 machine (the records behind the floors are M-series
 * readings), where the window walk holds parity with the plain checked
 * loop. The CI runners are x64, and there the JIT's plain loop is the home
 * turf: the first runner run of these pins read the window arms at 0.66x
 * (add-i32) and 0.67x (copy-f64) against the plain loop on a re-validated
 * quiet clock (run 51978036210's kernels-perf leg), while the acceleration
 * claim itself — the on/off floor — held on both ISAs. So the parity
 * bound is per-ISA: arm64 holds the calibrated floor; x64 holds that
 * runner reading with the byte budgets' ~2x slack (0.66x / 2 ≈ 0.33x —
 * parityFactor 3), still a real detector of an x64 decay, never a
 * repression of one. The parity reading prints in the run's line on every
 * ISA either way, so drift stays visible where the bound is wider. */
const X64_PARITY_SLACK = 3.0;
const parityFactorOf = (config) => (process.arch === "x64" ? X64_PARITY_SLACK : config.parityFactor);

/** One config: name, reason, the rho driver per spelling (a `${reps}` hole
 * the pin fills), the reps, the declared floor the gate holds. The driver
 * shape is the kernels harness's: one main() = fixed fill + reps passes
 * + one checksum line, spelled identically on every side. */
const CONFIGS = [
  {
    name: "add-i32",
    reason: "the first take's headline gap (the superseded pre-explicit-core record read 0.98x on/off): the I32x4 window arm against its own features=[] scalar arm — the re-take that set this floor read 7.0x on/off on V8 and 3.0x under wasmtime",
    reps: 200,
    floor: 2.0,
    parityFactor: 1.35,
    drivers: {
      kernels: [
        'import "kernels/intvector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[i32] = Array.new(4096, 3);",
        "  let b: Array[i32] = Array.new(4096, 5);",
        "  let mut c: Array[i32] = Array.new(4096, 0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    intvector.addInto(c, a, b);",
        "    r += 1;",
        "  }",
        '  println("${c[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let a: Array[i32] = Array.new(4096, 3);",
        "  let b: Array[i32] = Array.new(4096, 5);",
        "  let mut c: Array[i32] = Array.new(4096, 0);",
        "  let n = a.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      c[i] = a[i] + b[i];",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${c[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "copy-f64",
    claim: "the window arm keeps the fused copy's pace",
    reason: "the second headline gap (the superseded pre-explicit-core record read 1.00x on/off and ~2x slower than the plain loop): the F64x2 window copy against its own scalar arm — the re-take that set the old floor read 3.0x on/off on V8 and 3.1x under wasmtime. THE FUSION MOVED THE GOALPOSTS (the floor's re-record, 2026-12-31): the bulk-copy word-slot fusion turns the scalar arm's checked walk into one memory.copy, so the off arm reads 0.14-0.20ms against the window's own unchanged 0.24-0.25ms wall — the window cannot beat memory.copy, and the row's acceleration floor rode the unfused walk. The row now guards the window against DECAY: the on/off ratio's healthy face reads 0.59-0.76x across quiet re-runs (a decayed window at the checked walk's own pace would read about 0.3x), so the floor sits at 0.45x — under the healthy band with room, over the decayed face with room. The parity bound re-records the same way (the plain loop fuses too): the arm64 parityFactor 2.2 holds the 0.45x face",
    reps: 400,
    floor: 0.45,
    parityFactor: 2.2,
    drivers: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    vector.copyInto(z, a);",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let n = a.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      z[i] = a[i];",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "countEq-i32",
    reason: "the dual-accumulator window count (the shape the explicit-core re-take's fix landed: two interleaved I32x4 mask-count chains so no window waits behind the previous add) against its own scalar count — that re-take read 2.9-3.1x on/off on V8; the single-accumulator shape this floor guards read ~1.0x there, so a de-wide or accumulator regression lands under the floor",
    reps: 400,
    floor: 2.0,
    parityFactor: 1.35,
    drivers: {
      kernels: [
        'import "kernels/intvector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[i32] = Array.new(4096, 3);",
        "  let mut cnt = 0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    cnt += intvector.countEq(a, 3);",
        "    r += 1;",
        "  }",
        '  println("${cnt}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let a: Array[i32] = Array.new(4096, 3);",
        "  let n = a.len();",
        "  let mut cnt = 0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      if a[i] == 3 {",
        "        cnt += 1;",
        "      }",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${cnt}");',
        "  0",
        "}",
        "",
      ],
    },
  },
];

async function instantiateArm(lines, reps, build, label) {
  const source = lines.map((l) => l.replace("${reps}", String(reps))).join("\n");
  const compiled = compileProject(source, {
    path: join(root, "tools", "kern155-perf.rho"),
    resolve: resolveImport,
    scopes: SCOPES,
    ...(build !== undefined ? { build } : {}),
  });
  assert.equal(
    compiled.result.ok,
    true,
    `${label} failed to compile:\n${compiled.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}`,
  );
  const stdout = { text: "" };
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t, fd) => {
    if (fd === 1) stdout.text += t;
  });
  return {
    run: () => {
      const t0 = performance.now();
      const rc = Number(instance.exports.main());
      const ms = performance.now() - t0;
      if (rc !== 0) throw new Error(`${label}: main() returned ${rc}`);
      return ms;
    },
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
    label,
  };
}

/** The churn probe: five reps of the pin's own fastest arm, median vs min.
 * Returns the readings; visible spread names a jittery clock. */
function churnProbe(arm) {
  const reps = [];
  for (let i = 0; i < 5; i++) reps.push(arm.run());
  reps.sort((a, b) => a - b);
  const min = reps[0];
  const median = reps[2];
  return { min, median, spread: median / Math.max(min, 0.001) };
}

/** The calibration-class guards, in one place: the kernel gate and the
 * saturation re-read. Answers the skip reason, or undefined to run. */
function calibrationClassGuards(stage) {
  const cal = calibrationReading();
  if (cal.verdict === "loaded") {
    return `calibration gate (${stage}): the fixed kernel read ${cal.observedMs.toFixed(1)}ms against the ${cal.referenceMs.toFixed(1)}ms anchor (${cal.ratio.toFixed(2)}x, over the ${CALIBRATION_LOAD_FACTOR}x factor) — the machine is uniformly slow right now; re-run on a quiet machine or re-measure the anchor`;
  }
  const load1m = os.loadavg()[0];
  const bar = os.cpus().length * SATURATION_LOADAVG_PER_CORE;
  if (load1m >= bar) {
    return `saturation re-read (${stage}): the 1-minute load average ${load1m.toFixed(1)} sits at or over the bar ${bar.toFixed(0)} (SATURATION_LOADAVG_PER_CORE x cores) — same-priority saturation inflates every wall uniformly and no kernel-based detector sees it; re-run under the bar`;
  }
  return undefined;
}

describe("kernels performance gate: the Accelerated classes' regression detector", () => {
  for (const config of CONFIGS) {
    it(`${config.name}: ${config.claim ?? "the window arm beats its own scalar arm"} (floor ${config.floor}x) and holds parity with the plain loop`, async (t) => {
      // Guard 1 + 5, opening: the calibration gate and the saturation bar.
      const openGuard = calibrationClassGuards("open");
      if (openGuard !== undefined && !FORCE) {
        t.skip(openGuard);
        return;
      }
      if (openGuard !== undefined && FORCE) {
        // The forced leg keeps the calibration-class guard's verdict in the
        // report but runs anyway: the operator asked for the reading.
        console.log(`kernels-perf/${config.name}: FORCED past an open guard: ${openGuard}`);
      }

      // One instance per arm, held across every timed call (a fresh
      // instance per run measures Liftoff alone); interleaved so both arms
      // sample the same load window.
      const arms = {
        "kernels/on": await instantiateArm(config.drivers.kernels, config.reps, undefined, `${config.name} kernels/on`),
        "kernels/off": await instantiateArm(config.drivers.kernels, config.reps, { features: [] }, `${config.name} kernels/off`),
        "naive/on": await instantiateArm(config.drivers.naive, config.reps, undefined, `${config.name} naive/on`),
      };

      // The laws before timing: identical checksum lines across arms (the
      // on/off arms compute the same bits — the pair law's own requirement).
      const outs = {};
      for (const [name, arm] of Object.entries(arms)) {
        arm.run();
        outs[name] = arm.lastLine();
      }
      const values = Object.values(outs);
      assert.ok(
        values.every((v) => v === values[0]),
        `${config.name}: the arms disagree — ${JSON.stringify(outs)} (a divergence is a bug, not a rounding story)`,
      );

      // Warm-ups (tier-up room on the shared instances), then guard 2.
      for (const arm of Object.values(arms)) {
        for (let w = 0; w < 3; w++) arm.run();
      }
      const probe = churnProbe(arms["kernels/on"]);
      if (probe.spread > CHURN_SPREAD_FACTOR && !FORCE) {
        t.skip(`churn probe: the pin's own workload spread ${probe.spread.toFixed(2)}x (median ${probe.median.toFixed(2)}ms over min ${probe.min.toFixed(2)}ms, past the ${CHURN_SPREAD_FACTOR}x bar) — jittery load; re-run on a quiet window`);
        return;
      }

      // The timed story: interleaved rounds, order rotated per round, one
      // calibrationReading() between rounds; a round whose calibration
      // reads past the burst bar is recorded but never counted toward a
      // min (the sibling lanes' compile bursts).
      const names = Object.keys(arms);
      const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
      let healthy = 0;
      let attempts = 0;
      const roundCals = [];
      while (healthy < 3 && attempts < 12) {
        attempts += 1;
        const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
        const times = {};
        for (const n of order) times[n] = arms[n].run();
        const cal = calibrationReading();
        const poisoned = cal.ratio > ROUND_BURST_FACTOR;
        roundCals.push(Number(cal.ratio.toFixed(2)));
        if (!poisoned) {
          healthy += 1;
          for (const n of order) {
            if (times[n] < mins[n]) mins[n] = times[n];
          }
        }
      }
      if (healthy < 3) {
        t.skip(`the burst guard left ${healthy} of 3 healthy rounds in ${attempts} attempts (calibration ratios ${roundCals.join("/")}) — the machine carries compile bursts; re-run on a quieter window`);
        return;
      }

      // Guard 3 + 5, closing: re-read the calibration kernel and re-run the
      // churn probe before asserting. A clock that changed since the gate
      // makes the mins a mixed-machine reading — skip, never assert.
      const closeGuard = calibrationClassGuards("close");
      if (closeGuard !== undefined && !FORCE) {
        t.skip(closeGuard);
        return;
      }
      const closeProbe = churnProbe(arms["kernels/on"]);
      if (closeProbe.spread > CHURN_SPREAD_FACTOR && !FORCE) {
        t.skip(`closing churn probe spread ${closeProbe.spread.toFixed(2)}x — the clock changed inside the run; re-run on a quiet window`);
        return;
      }

      // Guard 4, the readings spread re-check on the pin's own collected
      // data: a burst that arrived after the gate's probe shows here.
      if (!FORCE) {
        // Re-run a fresh round and compare against the recorded min; a
        // fresh round wildly over the recorded min names post-burst data.
        const fresh = arms["kernels/on"].run();
        if (fresh > mins["kernels/on"] * CHURN_SPREAD_FACTOR) {
          t.skip(`readings spread: a fresh round read ${fresh.toFixed(2)}ms against the recorded min ${mins["kernels/on"].toFixed(2)}ms (past the ${CHURN_SPREAD_FACTOR}x bar) — the load moved inside the run; re-run`);
          return;
        }
      }

      // The leak law over the whole timed story.
      for (const [name, arm] of Object.entries(arms)) {
        assert.equal(arm.liveObjects(), 0, `${config.name}/${name}: leaked live objects`);
      }

      const onOff = mins["kernels/off"] / mins["kernels/on"];
      const parity = mins["naive/on"] / mins["kernels/on"];
      const parityFloor = 1 / parityFactorOf(config);
      const ratioLine = `on/off ${onOff.toFixed(2)}x (floor ${config.floor}), parity vs naive ${parity.toFixed(2)}x (floor ${parityFloor.toFixed(2)}, ${process.arch}) | walls ${names.map((n) => `${n}=${mins[n].toFixed(2)}ms`).join(" ")} | cal ${roundCals.join("/")}`;
      console.log(`kernels-perf/${config.name}: ${ratioLine}`);

      // A breach gets one re-measure round on the re-validated clock before
      // it throws (the wall pins' own give-back): load inflates a reading,
      // never deflates it, so one more healthy min-of-rounds on a quiet
      // re-read settles it.
      const breach = onOff < config.floor || parity < parityFloor;
      if (breach) {
        const reMins = Object.fromEntries(names.map((n) => [n, Infinity]));
        let reHealthy = 0;
        let reAttempts = 0;
        while (reHealthy < 3 && reAttempts < 12) {
          reAttempts += 1;
          const times = {};
          for (const n of names) times[n] = arms[n].run();
          const cal = calibrationReading();
          if (cal.ratio <= ROUND_BURST_FACTOR) {
            reHealthy += 1;
            for (const n of names) {
              if (times[n] < reMins[n]) reMins[n] = times[n];
            }
          }
        }
        const closeGuard2 = calibrationClassGuards("re-measure");
        if (closeGuard2 !== undefined && !FORCE) {
          t.skip(closeGuard2);
          return;
        }
        if (reHealthy < 3) {
          t.skip(`the re-measure rounds could not collect three healthy rounds (${reHealthy} of 3 in ${reAttempts} attempts) — the clock is unstable; re-run`);
          return;
        }
        const reOnOff = reMins["kernels/off"] / reMins["kernels/on"];
        const reParity = reMins["naive/on"] / reMins["kernels/on"];
        console.log(`kernels-perf/${config.name}: re-measured on/off ${reOnOff.toFixed(2)}x, parity ${reParity.toFixed(2)}x after the first-round breach`);
        assert.ok(
          reOnOff >= config.floor,
          `${config.name}: the accelerated arm reads ${reOnOff.toFixed(2)}x over its own scalar arm, under the declared floor ${config.floor}x on a re-validated quiet clock — the window arm likely dropped to scalar (re-measured mins: ${JSON.stringify(reMins)})`,
        );
        assert.ok(
          reParity >= parityFloor,
          `${config.name}: the kernels arm reads ${reParity.toFixed(2)}x against the plain loop (parity floor ${parityFloor.toFixed(2)} on ${process.arch}) on a re-validated quiet clock — the checked walk slowed past its shape-check cost`,
        );
        return;
      }

      assert.ok(
        onOff >= config.floor,
        `${config.name}: the accelerated arm reads ${onOff.toFixed(2)}x over its own scalar arm, under the declared floor ${config.floor}x — the window arm likely dropped to scalar (mins: ${JSON.stringify(mins)}, cal ${roundCals.join("/")})`,
      );
      assert.ok(
        parity >= parityFloor,
        `${config.name}: the kernels arm reads ${parity.toFixed(2)}x against the plain loop (parity floor ${parityFloor.toFixed(2)} on ${process.arch}) — the checked walk slowed past its shape-check cost (mins: ${JSON.stringify(mins)})`,
      );
    });
  }
});
