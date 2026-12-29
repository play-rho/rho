import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, lowerCheckedForTest } from "../src/index.js";
import { pipelineConfigOf, runPassPipeline, type PassDescriptor } from "../src/pipeline.js";
import { createPassDev, dumpIr, checkIrShape, passDevFromEnv } from "../src/pipeline-dev.js";
import type { IrModule } from "../src/ir.js";

/**
 * The pass pipeline's developer instrumentation (pipeline-dev.ts): timing,
 * changed-shape summaries, the remark stream, the IR dumps and verify-each.
 * Every switch is off by default and the production compile builds no
 * controller (the zero-cost-off law lives in runPassPipeline); these tests
 * drive the structured controller directly. The env spellings ride the same
 * controller (passDevFromEnv); the byte-identity gate proves the switches
 * change no bytes (tools/byteidentity.test.mjs).
 */

/** The vectorizer-active shape the vec tests pin (one loop vectorizes at speed). */
const VEC_ZIP = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}`;

/**
 * A program with real RC traffic: the concat call consumes its operand temps,
 * so the consuming-call clone plant breaks the balance reliably (the same
 * plant rc-verify.test.ts's use-after-move branch crafts).
 */
const RC_SOURCE = `fn main() -> i32 { let s = "x" + "y"; return s.len(); }`;

/**
 * The plant: a pass that clones the module's first consuming call before the
 * frame-end cleanups — the operand temps are already consumed by the
 * original, so the module stops balancing.
 */
function consumingCallClone(name: string): PassDescriptor {
  return {
    name,
    phase: "post-insert",
    dialect: "post-insert",
    run: (ctx) => {
      const body = ctx.module.funcs[0]!.body;
      const call = body.find(
        (i): i is Extract<import("../src/ir.js").IrInstr, { k: "call" }> =>
          i.k === "call" && i.func === "rho_str_concat",
      );
      assert.ok(call !== undefined, "the plant needs a consuming call");
      const dropAt = body.findIndex((i) => i.k === "drop");
      body.splice(dropAt < 0 ? body.length : dropAt, 0, structuredClone(call));
    },
  };
}

function loweredOf(source: string): IrModule {
  const checked = check(source);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  return lowerCheckedForTest(checked);
}

describe("pass dev: timing, changed summaries, remark stream", () => {
  it("each ran pass gets a record; the rewrites' deltas show in the kind counts", () => {
    const dev = createPassDev({ timing: true, changed: true });
    runPassPipeline(loweredOf(VEC_ZIP), pipelineConfigOf({ opt: "speed" }), undefined, dev);
    assert.ok(dev.report.passes.length >= 20, "every ran pass carries a record");
    const insert = dev.report.passes.find((r) => r.name === "rc-insert");
    assert.ok(insert !== undefined, "the insertion ran");
    assert.ok((insert.ms ?? -1) >= 0, "the record carries its wall time");
    assert.ok(
      (insert.changed?.length ?? 0) > 0,
      "the insertion rewrites the module, so the kind deltas are non-empty",
    );
    assert.ok(
      dev.report.passes.some((r) => r.name === "oir-vectorize" && (r.changed?.length ?? 0) > 0),
      "the vectorizer's rewrite shows too (the shape vectorizes at speed)",
    );
  });

  it("the remark stream carries the vectorizer's pass-level summary", () => {
    const dev = createPassDev({ timing: true });
    const config = pipelineConfigOf({ opt: "speed", vectorizeReport: true });
    runPassPipeline(loweredOf(VEC_ZIP), config, undefined, dev);
    const vectorize = dev.report.passes.find((r) => r.name === "oir-vectorize");
    assert.ok(vectorize !== undefined, "the vectorizer ran (the SIMD tier is on)");
    assert.deepEqual(
      vectorize.remarks,
      ["vectorized 1 loop(s), 0 stayed scalar"],
      "the pass-level summary rides the stream; the per-loop detail rides the report",
    );
    assert.equal(config.vectorizeRemarks?.filter((r) => r.vectorized).length, 1);
  });

  it("the IR dump names every function and instruction kind", () => {
    const dump = dumpIr(loweredOf(VEC_ZIP));
    assert.match(dump, /fn main \[/, "the function header carries the name and the local count");
    assert.match(dump, /\bwhile\b/, "the loop appears");
    assert.match(dump, /"dst":\d+/, "the instruction bodies are the JSON shapes");
  });

  it("no controller, no records: the manager pays nothing when the switches are off", () => {
    const outputs = runPassPipeline(loweredOf(VEC_ZIP), pipelineConfigOf({ opt: "speed" }));
    assert.equal(outputs.rcVerify?.ok, true, "the plain run holds the balance");
  });

  it("passDevFromEnv builds a controller only when a switch asked", () => {
    // The env is absent in the test runner: the controller must be undefined
    // (the production compile's zero-cost-off law, spelled through the env).
    assert.equal(passDevFromEnv(), undefined, "no env switches, no controller");
  });
});

describe("pass dev: verify-each", () => {
  /** A read-only pass: the shape checks run after it and must hold. */
  const bystander: PassDescriptor = {
    name: "test-bystander",
    phase: "pre-insert",
    dialect: "any",
    mutating: false,
    run: () => {},
  };

  it("the shape invariants hold on the shipped pipeline at speed", () => {
    const dev = createPassDev({ verifyEach: true });
    const outputs = runPassPipeline(loweredOf(VEC_ZIP), pipelineConfigOf({ opt: "speed" }), undefined, dev);
    assert.equal(outputs.rcVerify?.ok, true);
    assert.ok(dev.report.passes.length >= 20, "the whole pipeline ran under the checks");
  });

  it("a planted bad splice is caught by the shape check, naming the pass", () => {
    const planted: PassDescriptor = {
      name: "planted-splice-bug",
      phase: "pre-insert",
      dialect: "any",
      run: (ctx) => {
        // The bug: a detached instruction list (the shape check's hole law).
        (ctx.module.funcs[0]!.body as unknown as unknown[]).push(undefined);
      },
    };
    const dev = createPassDev({ verifyEach: true });
    assert.throws(
      () => runPassPipeline(loweredOf(RC_SOURCE), pipelineConfigOf({ opt: "speed" }), [planted], dev),
      /verify-each: pass 'planted-splice-bug' failed the shape check/,
      "the check must name the pass that broke the shape",
    );
  });

  it("a planted balance break is caught after insertion, naming the pass", () => {
    const dev = createPassDev({ verifyEach: true });
    assert.throws(
      () =>
        runPassPipeline(
          loweredOf(RC_SOURCE),
          pipelineConfigOf({ opt: "speed" }),
          [consumingCallClone("planted-balance-bug")],
          dev,
        ),
      /verify-each: pass 'planted-balance-bug' left the module RC-unbalanced/,
      "the balance check must name the pass that broke it",
    );
  });

  it("a read-only pass trips no check: the invariants hold over untouched IR", () => {
    const dev = createPassDev({ verifyEach: true });
    const outputs = runPassPipeline(loweredOf(RC_SOURCE), pipelineConfigOf({ opt: "speed" }), [bystander], dev);
    assert.equal(outputs.rcVerify?.ok, true);
  });

  it("the checks off, the same planted bug reaches the shipped verifier's verdict instead", () => {
    // No verify-each: no throw mid-pipeline — the shipped final verifier is
    // the verdict (its failure branch is the E0900 tripwire). Verify-each's
    // value is the narrowing, not a different law.
    const outputs = runPassPipeline(
      loweredOf(RC_SOURCE),
      pipelineConfigOf({ opt: "speed" }),
      [consumingCallClone("planted-balance-bug")],
    );
    assert.equal(outputs.rcVerify?.ok, false, "the shipped verifier still catches the bug at the verify phase");
  });
});

describe("pass dev: the shape check standalone", () => {
  it("a lowered module holds the invariants; a hole is named", () => {
    const ir = loweredOf(RC_SOURCE);
    assert.equal(checkIrShape(ir), undefined, "the lowering's output holds the shape laws");
    (ir.funcs[0]!.body as unknown as unknown[]).push(undefined);
    assert.match(checkIrShape(ir) ?? "", /a hole in the instruction list/);
  });
});
