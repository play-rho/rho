/**
 * The engine matrix's fast leg: the wasm feature probes answered by the
 * engines this machine has, with the clean skips the repo's engine legs
 * live by. The grid docs/engine-matrix.md publishes is THIS grid — the
 * probes are the glue's own bytes (the compiler's tier table), so a cell
 * here is what the glue's refusal law acts on. The corpus half of the
 * matrix — the same programs running bit-identically under every engine —
 * is tools/wasmparity.mjs's sweep; this leg owns the FEATURE half.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  probeableFeatures,
  nodeProbeGrid,
  wasmtimeOnPath,
  wasmtimeProbeGrid,
} from "./enginematrix.mjs";
import { WASM_FEATURES, wasmFeatureProbe } from "../packages/compiler/dist/src/index.js";

describe("engine matrix: the feature probe grid", () => {
  it("the probe table carries a row for every canonical tier, six of them probeable", () => {
    assert.deepEqual(WASM_FEATURES, [
      "simd",
      "relaxed-simd",
      "threads",
      "tail-call",
      "exception-handling",
      "memory64",
      "js-promise-integration",
    ]);
    assert.deepEqual(probeableFeatures(), [
      "simd",
      "relaxed-simd",
      "threads",
      "tail-call",
      "exception-handling",
      "memory64",
    ]);
    // The reserved import-shaped tier has no row value: the probe step
    // passes it through and the engine answers at instantiate.
    assert.equal(wasmFeatureProbe("js-promise-integration"), undefined);
  });

  it("the Node engine answers every probeable tier yes (the repo's engines)", () => {
    // V8 shipped every probeable feature years before the repo's floor, the
    // exception-handling proposal included (the floor record's node row);
    // a red here is a real signal — the machine's engine is below the
    // documented matrix row, not a flaky test.
    const row = nodeProbeGrid();
    assert.deepEqual(row.probes, {
      simd: true,
      "relaxed-simd": true,
      threads: true,
      "tail-call": true,
      "exception-handling": true,
      memory64: true,
    });
  });

  it("the wasmtime engine answers the same grid when one is on PATH", { skip: !wasmtimeOnPath() ? "no wasmtime on PATH" : false }, () => {
    const row = wasmtimeProbeGrid();
    // wasmtime is the reference runtime the parity sweep names; the same
    // engines that run the corpus carry every probeable tier the toolchain
    // can record — exception-handling included, since the toolchain pin
    // moved to wasmtime v52.0.1 (the ci.yml digest pin): its first CI leg
    // red-ed this cell's stale NO by validating where the pin said false
    // (run 51924678881). The floor record stays honest beside the row:
    // plain wasmtime 40 refuses the probe's bytes (the landscape floor is
    // 47, so older installs still refuse), and THAT floor is why the panic
    // mode's default stays abort (lab/results/exception-handling.json
    // carries both readings and what remains of its recheck law).
    assert.deepEqual(row.probes, {
      simd: true,
      "relaxed-simd": true,
      threads: true,
      "tail-call": true,
      "exception-handling": true,
      memory64: true,
    });
  });
});
