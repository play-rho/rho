import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import {
  CALIBRATION_LOAD_FACTOR,
  CALIBRATION_REFERENCE_MS,
  KERNEL_CHECKSUM,
  KERNEL_ITERATIONS,
  calibrationReading,
  calibrationSkipMessage,
  churnReading,
  classifyCalibration,
  skipOnLoadedMachine,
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
