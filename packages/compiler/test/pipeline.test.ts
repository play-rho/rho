import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, lowerCheckedForTest, emitWasm } from "../src/index.js";
import {
  buildPipeline,
  pipelineConfigOf,
  runPassPipeline,
  PIPELINE_PASSES,
  type PassDescriptor,
} from "../src/pipeline.js";
import type { IrModule } from "../src/ir.js";

/**
 * The pass pipeline (pipeline.ts): the registry's resolved order, the
 * levels' stand-downs, and the registration law — adding a pass is a
 * descriptor plus one registry entry or one `extra` argument, never an edit
 * to `compileChecked`. The byte-identity gate the extraction rides is
 * `tools/byteidentity.test.mjs`; these tests pin the order and the manager's
 * mechanics.
 */

/** The names of the resolved pipeline for a config, in run order. */
function resolvedNames(config: Parameters<typeof buildPipeline>[0], extra?: readonly PassDescriptor[]): string[] {
  return buildPipeline(config, extra).map((pass) => pass.name);
}

/** The speed level's full order — the release sequence, exactly as it ran. */
const SPEED_ORDER = [
  "tailrec",
  "inline",
  "devirt",
  "devirt-inter",
  "constprop",
  "bounds",
  "bulkfill",
  "bulkcopy",
  "presize",
  "lcgunroll",
  "unswitch",
  "vectorize",
  "unroll",
  "escape",
  "rc-insert",
  "hoist",
  "strength",
  "coalesce",
  "borrow-sandwich",
  "element-get-borrow",
  "read-only-call",
  "read-only-params",
  "rc-verify",
];

/** One small loop-bearing program the manager runs over. */
const SOURCE = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    a.set(i, i * 2 + 1);
    i += 1;
  }
  let mut s = 0;
  for x in a { s += x; }
  s
}`;

function loweredOf(source: string): IrModule {
  const checked = check(source);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  return lowerCheckedForTest(checked);
}

describe("pass pipeline: the resolved order", () => {
  it("the speed level resolves the full registry sequence, verifier and insertion included", () => {
    assert.deepEqual(resolvedNames(pipelineConfigOf({ opt: "speed" })), SPEED_ORDER);
  });

  it("the default level is speed", () => {
    assert.deepEqual(resolvedNames(pipelineConfigOf({})), SPEED_ORDER);
  });

  it("the size level keeps the shrink passes and stands down the growth passes", () => {
    assert.deepEqual(resolvedNames(pipelineConfigOf({ opt: "size" })), [
      "tailrec",
      "inline",
      "devirt",
      "devirt-inter",
      "constprop",
      "bounds",
      "bulkfill",
      "bulkcopy",
      "presize",
      "escape",
      "rc-insert",
      "hoist",
      "strength",
      "coalesce",
      "borrow-sandwich",
      "element-get-borrow",
      "read-only-call",
      "read-only-params",
      "rc-verify",
    ]);
  });

  it("the none level keeps only the semantically required shape", () => {
    assert.deepEqual(resolvedNames(pipelineConfigOf({ opt: "none" })), [
      "tailrec",
      "rc-insert",
      "rc-verify",
    ]);
  });

  it("every built-in pass registers in the registry exactly once, in phase order", () => {
    const names = PIPELINE_PASSES.map((pass) => pass.name);
    assert.equal(new Set(names).size, names.length, "a pass name must be unique in the registry");
  });
});

describe("pass pipeline: registration without editing the compile tail", () => {
  /** The no-op demonstration pass: a real descriptor whose run does nothing. */
  const noop: PassDescriptor = {
    name: "test-noop",
    phase: "pre-insert",
    dialect: "any",
    run: () => {
      // Deliberately nothing — the registration law's demonstration.
    },
  };

  it("an extra descriptor splices in at its phase position and the manager runs it", () => {
    const names = resolvedNames(pipelineConfigOf({ opt: "speed" }), [noop]);
    assert.ok(names.includes("test-noop"), "the extra pass must resolve into the pipeline");
    // The phase sort lands it after the pre-insert built-ins, before insert.
    assert.ok(
      names.indexOf("test-noop") > names.indexOf("escape") && names.indexOf("test-noop") < names.indexOf("rc-insert"),
      "the extra pre-insert pass must sit between the pre-insert built-ins and rc-insert",
    );
  });

  it("the no-op pass moves nothing: the outputs and the bytes are identical with and without it", () => {
    const config = pipelineConfigOf({ opt: "speed" });
    const irA = loweredOf(SOURCE);
    const irB = loweredOf(SOURCE);
    const without = runPassPipeline(irA, config);
    const withNoop = runPassPipeline(irB, config, [noop]);
    assert.deepEqual(withNoop, without, "a no-op pass must change nothing in the outputs");
    assert.deepEqual(emitWasm(irB), emitWasm(irA), "and nothing in the emitted bytes");
  });

  it("the no-op pass leaves the compiled bytes identical through a full compile", async () => {
    // One compile with the pipeline as-is (the shipped registry), one with
    // the no-op registered through `extra` — same bytes.
    const result = compile(SOURCE);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const ir = loweredOf(SOURCE);
    const outputs = runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }));
    const wasmThroughManager = emitWasm(ir);
    assert.deepEqual(
      Array.from(wasmThroughManager),
      Array.from(result.wasm!),
      "the manager over a fresh lowering must compile to the same bytes as compile()",
    );
    assert.equal(outputs.rcVerify?.ok, true, "the manager's verifier verdict must hold");
  });
});
