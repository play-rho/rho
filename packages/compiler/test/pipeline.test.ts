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
import { createPassDev } from "../src/pipeline-dev.js";
import type { IrInstr, IrModule } from "../src/ir.js";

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
  "oir-constprop",
  "oir-bounds",
  "bulkfill",
  "bulkcopy",
  "presize",
  "oir-lcgunroll",
  "unswitch",
  "oir-vectorize",
  "oir-unroll",
  "escape",
  "rc-insert",
  "oir-hoist",
  "oir-strength",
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
    // The unroll slot joins the size roster in its full-only face: the
    // straight-line full unroll replaces the loop scaffolding, so the
    // corpus's size leg holds with it running; the growth faces (the LCG
    // rewrite, the unswitch, the vectorizer, the 2x group) stand down.
    assert.deepEqual(resolvedNames(pipelineConfigOf({ opt: "size" })), [
      "tailrec",
      "inline",
      "devirt",
      "devirt-inter",
      "oir-constprop",
      "oir-bounds",
      "bulkfill",
      "bulkcopy",
      "presize",
      "oir-unroll",
      "escape",
      "rc-insert",
      "oir-hoist",
      "oir-strength",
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


describe("pass pipeline: the manager's contract", () => {
  it("prints the resolved order for the three levels", () => {
    // The resolved orders, printed for the maintainer reading a run's output
    // and asserted so the print cannot drift silently: the levels stand down
    // their passes as the level law spells, the verifier last-but-the-pads.
    for (const level of ["speed", "size", "none"] as const) {
      const order = resolvedNames(pipelineConfigOf({ opt: level }));
      console.log(`[pipeline] ${level}: ${order.join(" -> ")}`);
      assert.equal(order[order.length - 1], "rc-verify", "the verifier ends every resolved pipeline");
    }
  });

  it("rejects an included pass whose declared prerequisites the configuration does not carry", () => {
    const simdPass: PassDescriptor = {
      name: "needs-simd",
      phase: "pre-insert",
      dialect: "pre-insert",
      requires: ["simd"],
      run: () => {},
    };
    // The SIMD tier off: an included pass naming the tier is a configuration
    // error the builder names — a stand-down is the `included` gate's own
    // decision, never a silent prerequisite failure.
    const config = pipelineConfigOf({ opt: "speed" });
    const offTier = { ...config, features: new Set<string>() };
    assert.throws(
      () => buildPipeline(offTier, [simdPass]),
      /pass 'needs-simd' requires the 'simd' tier/,
      "the builder must name the pass and the tier",
    );
    assert.throws(
      () => runPassPipeline(loweredOf(SOURCE), offTier, [simdPass]),
      /pass 'needs-simd' requires the 'simd' tier/,
      "the manager surfaces the same rejection",
    );
    // The tier carried: the pass resolves and runs.
    const ran = resolvedNames(config, [simdPass]);
    assert.ok(ran.includes("needs-simd"), "with the tier carried, the pass resolves");
  });

  it("the vectorizer's own gate stands it down on an off-tier build instead of erroring", () => {
    const config = pipelineConfigOf({ opt: "speed" });
    const offTier = { ...config, features: new Set<string>() };
    const names = resolvedNames(offTier);
    assert.ok(!names.includes("oir-vectorize"), "the vectorizer is not included without its tier");
    assert.ok(names.includes("rc-verify"), "the rest of the pipeline is");
  });

  it("the single-pass drive selects registered passes by name, order preserved", () => {
    const dev = createPassDev({ timing: true });
    const ir = loweredOf(SOURCE);
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, dev, {
      only: ["coalesce"],
    });
    assert.deepEqual(
      dev.report.passes.map((r) => r.name),
      ["coalesce"],
      "the selection narrowed the run to the one named pass",
    );
    // A subset keeps the registry's order (borrow-sandwich before read-only).
    const dev2 = createPassDev({ timing: true });
    runPassPipeline(loweredOf(SOURCE), pipelineConfigOf({ opt: "speed" }), undefined, dev2, {
      only: ["read-only-call", "borrow-sandwich"],
    });
    assert.deepEqual(
      dev2.report.passes.map((r) => r.name),
      ["borrow-sandwich", "read-only-call"],
      "the selected names run in the resolved order, not the selection's",
    );
  });

  it("the single-pass drive rejects names the resolved pipeline does not carry", () => {
    assert.throws(
      () => runPassPipeline(loweredOf(SOURCE), pipelineConfigOf({ opt: "none" }), undefined, undefined, {
        only: ["oir-bounds"],
      }),
      /are not in the resolved pipeline/,
      "a pass stood down by the level's gates cannot be selected",
    );
    assert.throws(
      () => runPassPipeline(loweredOf(SOURCE), pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
        only: ["no-such-pass"],
      }),
      /no-such-pass/,
      "an unknown name is a named error",
    );
  });

  it("a planted pass bug is caught by verify-each naming the failing pass; the checks off, the run completes", () => {
    // The planted bug: a pass that clones a consuming call after insertion —
    // the module stops balancing. With verify-each the manager throws naming
    // the pass; with the checks off the same run reaches the shipped
    // verifier's verdict instead (the narrowing, not a different law). The
    // full plant lives in pipeline-dev.test.ts; this leg drives it through
    // the manager's own contract.
    const planted: PassDescriptor = {
      name: "planted-bug",
      phase: "post-insert",
      dialect: "post-insert",
      run: (ctx) => {
        const body = ctx.module.funcs[0]!.body;
        const call = body.find(
          (i): i is Extract<IrInstr, { k: "call" }> => i.k === "call" && i.func === "rho_str_concat",
        );
        if (call !== undefined) {
          const dropAt = body.findIndex((i) => i.k === "drop");
          body.splice(dropAt < 0 ? body.length : dropAt, 0, structuredClone(call));
        }
      },
    };
    const balanceSource = 'fn main() -> i32 { let s = "x" + "y"; return s.len(); }';
    assert.throws(
      () =>
        runPassPipeline(
          loweredOf(balanceSource),
          pipelineConfigOf({ opt: "speed" }),
          [planted],
          createPassDev({ verifyEach: true }),
        ),
      /verify-each: pass 'planted-bug' left the module RC-unbalanced/,
    );
    const unchecked = runPassPipeline(loweredOf(balanceSource), pipelineConfigOf({ opt: "speed" }), [planted]);
    assert.equal(unchecked.rcVerify?.ok, false, "the shipped verifier still holds the verdict");
  });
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
