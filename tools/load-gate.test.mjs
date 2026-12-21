// The load gate's decision law, driven entirely by synthetic numbers — the
// same discipline as the compiler's wall-pin guard tests
// (packages/compiler/test/wall-pins.test.ts): the gate's job is to turn an
// observed calibration verdict and one load sample into a verdict and one
// consistent skip reason, and that mapping is pure. The one wall-sensitive
// entry point, `loadGateSkip`, is checked only for shape (false, or a
// non-empty named reason) — never for how long anything took.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { CALIBRATION_LOAD_FACTOR, SATURATION_LOADAVG_PER_CORE } from "../packages/compiler/dist/src/calibration.js";
import { loadGateDecision, loadGateSkip } from "./load-gate.mjs";

/** A healthy calibration reading in calibrationReading's shape. */
const healthy = { verdict: "healthy", observedMs: 8.2, referenceMs: 8.0, ratio: 1.02 };

/** A uniformly slow machine's reading: 5x over the anchor, past the factor. */
const loaded = { verdict: "loaded", observedMs: 40.0, referenceMs: 8.0, ratio: 5.0 };

const cores = os.availableParallelism();
const bar = SATURATION_LOADAVG_PER_CORE * cores;

describe("the load gate's decision law (synthetic inputs, no wall clock)", () => {
  it("the bar it enforces is the shared saturation constant, the wall pins' guard 5's own", () => {
    // One constant in calibration.ts, read by both gates, so the boundary
    // cannot drift between the compiler suites and the tool legs.
    assert.equal(SATURATION_LOADAVG_PER_CORE, 10);
    assert.equal(CALIBRATION_LOAD_FACTOR, 2.5);
  });

  it("a healthy calibration under the bar runs", () => {
    assert.equal(loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: bar - 1, cores, force: false }), false);
    assert.equal(loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: 0, cores, force: true }), false);
  });

  it("a loaded calibration skips with both clocks, the ratio and the remedy named — and the force flag cannot get past it", () => {
    const reason = loadGateDecision({ calibration: loaded, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: 0, cores, force: false });
    assert.equal(typeof reason, "string");
    assert.match(reason, /uniformly slow/);
    assert.match(reason, /40\.0ms/);
    assert.match(reason, /8\.0ms/);
    assert.match(reason, /5\.0x/);
    assert.match(reason, new RegExp(`guard factor ${CALIBRATION_LOAD_FACTOR}x`));
    assert.match(reason, /RHO_LOADGATE=1 cannot force past this guard/);
    // The calibration-class guard: forcing changes nothing.
    const forced = loadGateDecision({ calibration: loaded, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: 0, cores, force: true });
    assert.equal(forced, reason);
  });

  it("a load average at the bar is already saturated; strictly under it runs", () => {
    const atBar = loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: bar, cores, force: false });
    assert.equal(typeof atBar, "string");
    assert.match(atBar, /saturated/);
    const under = loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: bar - 0.1, cores, force: false });
    assert.equal(under, false);
  });

  it("a saturated machine skips with the bar, both readings and the remedy named", () => {
    const reason = loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: bar + 48, cores, force: false });
    assert.equal(typeof reason, "string");
    assert.match(reason, /machine saturated/);
    assert.match(reason, new RegExp(`over the saturation bar ${bar}`));
    assert.match(reason, new RegExp(`${SATURATION_LOADAVG_PER_CORE}x ${cores} cores`));
    assert.match(reason, /calibration healthy at 1\.02x/);
    assert.match(reason, /RHO_LOADGATE=1 forces past the load bar, never past the calibration band/);
  });

  it("RHO_LOADGATE=1 forces past the load bar only — the calibration skip never moves", () => {
    const forced = loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: bar + 48, cores, force: true });
    assert.equal(forced, false);
    // The bar scales with the core count the caller hands it.
    const halfCores = loadGateDecision({ calibration: healthy, guardFactor: CALIBRATION_LOAD_FACTOR, loadavg1m: bar, cores: cores / 2, force: false });
    assert.equal(typeof halfCores, "string");
    assert.match(halfCores, new RegExp(`${SATURATION_LOADAVG_PER_CORE}x ${cores / 2} cores`));
  });
});

describe("the live gate (readings measured, never asserted)", () => {
  it("answers false or a non-empty named reason on this machine, whatever its state", () => {
    const skip = loadGateSkip();
    assert.ok(skip === false || (typeof skip === "string" && skip.length > 0), `expected false or a named reason, got ${JSON.stringify(skip)}`);
    if (typeof skip === "string") {
      // A skip is a named line, never a silent one: the reason carries the
      // remedy whichever guard fired.
      assert.match(skip, /RHO_LOADGATE=1/);
    }
  });
});
