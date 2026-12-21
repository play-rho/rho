import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import os from "node:os";
import {
  CALIBRATION_LOAD_FACTOR,
  CALIBRATION_REFERENCE_MS,
  KERNEL_CHECKSUM,
  KERNEL_ITERATIONS,
  SATURATION_LOADAVG_PER_CORE,
  calibrationRecheckSkipMessage,
  calibrationReading,
  calibrationSkipMessage,
  churnReading,
  classifyCalibration,
  probeDriftedPastFloor,
  probeDriftSkipMessage,
  compileInflatedOverAnchor,
  compileInflationSkipMessage,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnMidPinChurn,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
  wallPinsForced,
} from "./wall-pins.js";

/**
 * The calibration guard's decision law, driven entirely by synthetic
 * numbers. These tests never assert wall-clock behavior: the detector's
 * job is to turn an observed kernel time and the in-source anchor into a
 * verdict and one consistent skip reason, and that mapping is pure. The
 * one wall-sensitive entry point, `calibrationReading`, is checked only
 * for internal consistency (its verdict matches the pure decision applied
 * to its own numbers) — never for how long anything took.
 */

/** A TestContext stand-in that records skip calls instead of reporting them. */
function fakeContext(): { t: TestContext; skips: string[] } {
  const skips: string[] = [];
  const t = {
    skip: async (message?: string) => {
      skips.push(message ?? "");
    },
  } as unknown as TestContext;
  return { t, skips };
}

function withEnv(name: string, value: string | undefined, body: () => void): void {
  const saved = process.env[name];
  try {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    body();
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
}

describe("calibration decision law (synthetic inputs, no wall clock)", () => {
  it("classifies a machine at its quiet anchor as healthy with ratio 1", () => {
    const r = classifyCalibration(CALIBRATION_REFERENCE_MS, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(r.verdict, "healthy");
    assert.equal(r.ratio, 1);
  });

  it("classifies exactly at the guard factor as healthy (strictly-over boundary)", () => {
    const atFactor = CALIBRATION_REFERENCE_MS * CALIBRATION_LOAD_FACTOR;
    const r = classifyCalibration(atFactor, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(r.verdict, "healthy");
    assert.equal(r.ratio, CALIBRATION_LOAD_FACTOR);
  });

  it("classifies just over the guard factor as loaded", () => {
    const over = CALIBRATION_REFERENCE_MS * CALIBRATION_LOAD_FACTOR * 1.01;
    const r = classifyCalibration(over, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(r.verdict, "loaded");
    assert.ok(r.ratio > CALIBRATION_LOAD_FACTOR);
  });

  it("classifies the uniform-slowdown case (6x over) as loaded", () => {
    // 6x is the floor of the slowdown actually observed under a saturated,
    // same-priority machine; the guard factor is 3, so this must fire.
    const r = classifyCalibration(CALIBRATION_REFERENCE_MS * 6, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(r.verdict, "loaded");
    assert.equal(r.ratio, 6);
  });

  it("classifies a faster-than-reference machine as healthy with a sub-1 ratio", () => {
    const r = classifyCalibration(CALIBRATION_REFERENCE_MS / 2, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(r.verdict, "healthy");
    assert.equal(r.ratio, 0.5);
  });

  it("respects a synthetic reference and factor (the anchor is a parameter, not a global law)", () => {
    const r = classifyCalibration(50, 10, 4);
    assert.equal(r.verdict, "loaded");
    assert.equal(r.ratio, 5);
    assert.equal(classifyCalibration(39, 10, 4).verdict, "healthy");
    assert.equal(classifyCalibration(41, 10, 4).verdict, "loaded");
  });

  it("defaults to the in-source anchor and factor", () => {
    const r = classifyCalibration(CALIBRATION_REFERENCE_MS * (CALIBRATION_LOAD_FACTOR + 1));
    assert.equal(r.verdict, "loaded");
    assert.equal(r.referenceMs, CALIBRATION_REFERENCE_MS);
    const quiet = classifyCalibration(CALIBRATION_REFERENCE_MS);
    assert.equal(quiet.verdict, "healthy");
    assert.equal(quiet.referenceMs, CALIBRATION_REFERENCE_MS);
  });
});

describe("calibration skip reason and gate (synthetic readings)", () => {
  it("the skip message names the observed ratio, both times, the factor and the recalibration remedy", () => {
    const reading = classifyCalibration(48.1, 8.0, CALIBRATION_LOAD_FACTOR);
    const message = calibrationSkipMessage(reading);
    assert.match(message, /uniformly slow/);
    assert.match(message, /48\.1ms/);
    assert.match(message, /8\.0ms/);
    assert.match(message, /6\.0x/);
    assert.match(message, new RegExp(`guard factor ${CALIBRATION_LOAD_FACTOR}x`));
    assert.match(message, /RHO_WALLPINS=1 cannot force them past this guard/);
    assert.match(message, /re-measure CALIBRATION_REFERENCE_MS/);
  });

  it("the gate runs on for a healthy reading and never skips", () => {
    const { t, skips } = fakeContext();
    const healthy = classifyCalibration(CALIBRATION_REFERENCE_MS, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(skipOnLoadedMachine(t, healthy), false);
    assert.equal(skips.length, 0);
  });

  it("the gate skips-and-returns on a loaded reading with the consistent reason", () => {
    const { t, skips } = fakeContext();
    const loaded = classifyCalibration(CALIBRATION_REFERENCE_MS * 10, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    assert.equal(skipOnLoadedMachine(t, loaded), true);
    assert.equal(skips.length, 1);
    assert.equal(skips[0], calibrationSkipMessage(loaded));
  });

  it("RHO_WALLPINS=1 cannot force the gate past a loaded calibration", () => {
    withEnv("RHO_WALLPINS", "1", () => {
      assert.equal(wallPinsForced(), true);
      const { t, skips } = fakeContext();
      const loaded = classifyCalibration(CALIBRATION_REFERENCE_MS * 10, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
      assert.equal(skipOnLoadedMachine(t, loaded), true);
      assert.equal(skips.length, 1);
    });
  });

  it("RHO_WALLPINS=1 on a healthy calibration lets the pin run (the quiet leg as before)", () => {
    withEnv("RHO_WALLPINS", "1", () => {
      const { t, skips } = fakeContext();
      const healthy = classifyCalibration(CALIBRATION_REFERENCE_MS, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
      assert.equal(skipOnLoadedMachine(t, healthy), false);
      assert.equal(skips.length, 0);
    });
  });
});

describe("churn skip law (synthetic readings)", () => {
  const churning = { churning: true, median: 30, min: 10 };

  it("skips on visible churn unless the quiet leg forced the pin", () => {
    const { t, skips } = fakeContext();
    assert.equal(skipWallPin(t, churning), true);
    assert.equal(skips.length, 1);
    withEnv("RHO_WALLPINS", "1", () => {
      const forced = fakeContext();
      assert.equal(skipWallPin(forced.t, churning), false);
      assert.equal(forced.skips.length, 0);
    });
  });

  it("runs on when the spread is invisible", () => {
    const { t, skips } = fakeContext();
    assert.equal(skipWallPin(t, { churning: false, median: 10.2, min: 10 }), false);
    assert.equal(skips.length, 0);
  });
});

describe("mid-pin re-validation law (synthetic readings)", () => {
  it("the re-read skip message names the burst, both clocks, the factor and the forced-leg law", () => {
    const message = calibrationRecheckSkipMessage(classifyCalibration(24.0, 8.0, CALIBRATION_LOAD_FACTOR));
    assert.match(message, /mid-pin/);
    assert.match(message, /24\.0ms/);
    assert.match(message, /8\.0ms/);
    assert.match(message, /3\.0x/);
    assert.match(message, new RegExp(`guard factor ${CALIBRATION_LOAD_FACTOR}x`));
    assert.match(message, /RHO_WALLPINS=1 cannot force/);
  });

  it("guard 3 skips-and-returns on a loaded re-read — and the forced leg cannot bypass it", () => {
    const loaded = classifyCalibration(CALIBRATION_REFERENCE_MS * 5, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    const { t, skips } = fakeContext();
    assert.equal(skipOnReloadedMachine(t, loaded), true);
    assert.equal(skips.length, 1);
    assert.equal(skips[0], calibrationRecheckSkipMessage(loaded));
    withEnv("RHO_WALLPINS", "1", () => {
      const forced = fakeContext();
      assert.equal(skipOnReloadedMachine(forced.t, loaded), true);
      assert.equal(forced.skips.length, 1);
    });
  });

  it("guard 3 runs on for a healthy re-read", () => {
    const healthy = classifyCalibration(CALIBRATION_REFERENCE_MS, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR);
    const { t, skips } = fakeContext();
    assert.equal(skipOnReloadedMachine(t, healthy), false);
    assert.equal(skips.length, 0);
  });

  it("guard 4 skips-and-returns when any of the pin's own readings spreads", () => {
    const { t, skips } = fakeContext();
    assert.equal(skipOnMidPinChurn(t, [80, 81, 82], [1200, 1900, 2400]), true);
    assert.equal(skips.length, 1);
    assert.match(skips[0]!, /readings spread mid-measurement/);
    assert.match(skips[0]!, /median 1900\.0ms vs its own min 1200\.0ms/);
    assert.match(skips[0]!, /RHO_WALLPINS=1 forces them/);
  });

  it("guard 4 runs on when every reading set is tight", () => {
    const { t, skips } = fakeContext();
    assert.equal(skipOnMidPinChurn(t, [80, 81, 82], [1200, 1210, 1300]), false);
    assert.equal(skips.length, 0);
  });

  it("guard 4 ignores sets too small to spread and is bypassed by the forced leg", () => {
    const { t, skips } = fakeContext();
    assert.equal(skipOnMidPinChurn(t, [1200], [1200]), false);
    assert.equal(skips.length, 0);
    withEnv("RHO_WALLPINS", "1", () => {
      const forced = fakeContext();
      assert.equal(skipOnMidPinChurn(forced.t, [1200, 1900, 2400]), false);
      assert.equal(forced.skips.length, 0);
    });
  });
});

describe("saturation re-read law (synthetic load numbers)", () => {
  // The bar is per core, so the boundary tests compute this machine's own
  // bar from the same constants the guard uses.
  const bar = SATURATION_LOADAVG_PER_CORE * os.availableParallelism();

  it("the bar is the one the spawn-heavy legs' load gate reads, per core", () => {
    assert.equal(SATURATION_LOADAVG_PER_CORE, 10);
  });

  it("a load average over the bar skips with the machine's numbers named", () => {
    const { t, skips } = fakeContext();
    assert.equal(skipOnSaturatedMachine(t, bar + 48), true);
    assert.equal(skips.length, 1);
    assert.match(skips[0]!, /saturated/);
    assert.match(skips[0]!, new RegExp(`over the saturation bar ${bar}`));
    assert.match(skips[0]!, new RegExp(`${SATURATION_LOADAVG_PER_CORE}x ${os.availableParallelism()} cores`));
    assert.match(skips[0]!, /RHO_WALLPINS=1 forces them/);
  });

  it("exactly at the bar is already saturated; under it runs", () => {
    const atBar = fakeContext();
    assert.equal(skipOnSaturatedMachine(atBar.t, bar), true);
    assert.equal(atBar.skips.length, 1);
    const under = fakeContext();
    assert.equal(skipOnSaturatedMachine(under.t, bar - 0.1), false);
    assert.equal(under.skips.length, 0);
  });

  it("the forced leg bypasses it — ambient machine state, not clock bias", () => {
    withEnv("RHO_WALLPINS", "1", () => {
      const forced = fakeContext();
      assert.equal(skipOnSaturatedMachine(forced.t, bar + 48), false);
      assert.equal(forced.skips.length, 0);
    });
  });
});

describe("gate-floor drift law (synthetic probe numbers)", () => {
  it("a re-run strictly over floor * CHURN_FACTOR is drift; exactly at it is quiet", () => {
    const floor = 40.0;
    assert.equal(probeDriftedPastFloor(floor, floor), false);
    assert.equal(probeDriftedPastFloor(floor, floor * 1.5), false);
    assert.equal(probeDriftedPastFloor(floor, floor * 1.5 + 0.1), true);
    assert.equal(probeDriftedPastFloor(floor, floor * 3), true);
    // A faster re-run is never drift: load inflates a reading, never deflates it.
    assert.equal(probeDriftedPastFloor(floor, floor / 2), false);
  });

  it("the drift skip message names both readings and the forced-leg law", () => {
    const message = probeDriftSkipMessage(40.0, 130.0);
    assert.match(message, /130\.0ms/);
    assert.match(message, /40\.0ms/);
    assert.match(message, /gate-time floor/);
    assert.match(message, /RHO_WALLPINS=1 forces them/);
  });
});

describe("compile-anchor law (synthetic probe numbers)", () => {
  const ANCHOR = 30.0;
  const FACTOR = 3;

  it("strictly over anchor * factor is inflated; exactly at it is healthy", () => {
    assert.equal(compileInflatedOverAnchor(ANCHOR, FACTOR, ANCHOR), false);
    assert.equal(compileInflatedOverAnchor(ANCHOR, FACTOR, ANCHOR * FACTOR), false);
    assert.equal(compileInflatedOverAnchor(ANCHOR, FACTOR, ANCHOR * FACTOR + 0.1), true);
    assert.equal(compileInflatedOverAnchor(ANCHOR, FACTOR, ANCHOR * 8.4), true);
    // A probe faster than the anchor is never inflation.
    assert.equal(compileInflatedOverAnchor(ANCHOR, FACTOR, ANCHOR / 2), false);
  });

  it("the skip message names both readings, the ratio, the darwin corner and the no-force law", () => {
    const message = compileInflationSkipMessage(ANCHOR, FACTOR, 252.0);
    assert.match(message, /252\.0ms/);
    assert.match(message, /30\.0ms/);
    assert.match(message, /8\.4x/);
    assert.match(message, new RegExp(`guard factor ${FACTOR}x`));
    assert.match(message, /darwin corner/);
    assert.match(message, /no force flag bypasses this guard/);
  });
});

describe("the pre-assert re-validation kit's wiring", () => {
  // The kit composes the four guards in one order (saturation, kernel
  // re-read, readings spread, probe floor) and returns on the first that
  // fires. Each guard's decision law is synthetic-tested above; this pins
  // the composition itself on this machine's live state, whatever it is:
  // at most one skip may fire, the verdict and the recorded skips must
  // agree, and a fired reason must be one of the four guards' messages.
  const guardReasons = [
    /machine is saturated/,
    /went uniformly slow mid-pin/,
    /readings spread mid-measurement/,
    /gate's probe workload re-run reads/,
  ];

  it("at most one guard fires, and a true verdict always carries its skip", () => {
    const { t, skips } = fakeContext();
    const skip = revalidateWallPin(t, () => {}, 1.0, [5, 5, 5], [7, 7, 7]);
    assert.equal(skip, skips.length === 1);
    assert.ok(skips.length <= 1);
    if (skips.length === 1) {
      assert.ok(guardReasons.some((pattern) => pattern.test(skips[0]!)), `the skip named no guard: ${skips[0]}`);
    }
  });

  it("the forced leg runs the calibration-class re-read but not the spread checks", () => {
    withEnv("RHO_WALLPINS", "1", () => {
      const { t, skips } = fakeContext();
      const skip = revalidateWallPin(t, () => {}, 1.0, [5, 500, 5]);
      // Guard 4 would fire on [5, 500, 5] unforced; forced, only a loaded
      // machine's kernel re-read or the saturation bar may stop the pin.
      assert.equal(skip, skips.length === 1);
      if (skips.length === 1) {
        assert.doesNotMatch(skips[0]!, /readings spread mid-measurement/);
        assert.doesNotMatch(skips[0]!, /gate's probe workload re-run reads/);
      }
    });
  });
});

describe("calibrationReading internal consistency (times measured, never asserted)", () => {
  it("agrees with the pure decision applied to its own numbers and carries the anchor", () => {
    const reading = calibrationReading();
    assert.equal(reading.referenceMs, CALIBRATION_REFERENCE_MS);
    assert.ok(Number.isFinite(reading.observedMs) && reading.observedMs > 0, "the kernel rep must time to a positive finite number");
    const pure = classifyCalibration(reading.observedMs, reading.referenceMs, CALIBRATION_LOAD_FACTOR);
    assert.equal(reading.verdict, pure.verdict);
    assert.equal(reading.ratio, pure.ratio);
    // A healthy reading must sit inside the guard boundary; a loaded one outside.
    if (reading.verdict === "healthy") assert.ok(reading.ratio <= CALIBRATION_LOAD_FACTOR);
    else assert.ok(reading.ratio > CALIBRATION_LOAD_FACTOR);
  });

  it("the kernel's workload is the one the checksum and anchor describe", () => {
    // These are declarations, not measurements: the anchor's date/machine
    // annotation in wall-pins.ts names this exact iteration count, and the
    // checksum law in calibrationReading enforces the kernel still computes
    // it. Pinning the constants here fails an accidental retune loudly
    // instead of silently re-basing the reference band.
    assert.equal(KERNEL_ITERATIONS, 5_000_000);
    assert.equal(KERNEL_CHECKSUM, 240038721);
    assert.equal(CALIBRATION_REFERENCE_MS, 8.0);
    assert.equal(CALIBRATION_LOAD_FACTOR, 2.5);
  });
});
