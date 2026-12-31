import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { compile } from "../src/index.js";
import { buildPipeline, pipelineConfigOf, PIPELINE_PASSES } from "../src/pipeline.js";
import { passDevFromEnv } from "../src/pipeline-dev.js";

/**
 * The flip's removed-surface pins (spec/internals/optimization-ir.md,
 * the flip decision): the optimizer's engine configuration is GONE, not
 * defaulted. `optPipeline` was internal configuration of the pass
 * manager during the gated migration — never a CLI flag, never a
 * manifest key, never an environment variable — and there is one
 * pipeline, so the field, its override-bag entry and its
 * "oir" value leave the surface entirely. These pins refuse each
 * spelling a caller might still reach for:
 *
 * - the seven legacy pass names resolve to no descriptor (the
 *   substrate steps are the pipeline's only constprop, bounds, hoist,
 *   strength, unroll, LCG rewrite and vectorizer);
 * - the override bag carries no engine key (a `switches` spelling is a
 *   TS-level type error and an inert runtime key);
 * - the compile options carry no engine field — a caller passing one
 *   (a stale lab script, a JS caller TS cannot check) compiles
 *   IDENTICALLY to one that does not, which is the refusal that
 *   matters: the key selects nothing;
 * - no environment spelling reaches the engine switch: a shell carrying
 *   `RHO_OPT_PIPELINE=oir` leaves the compile byte-identical and the dev
 *   controller unset (the compiler's only env reads are pipeline-dev.ts's
 *   two instrumentation switches, both defaulting off);
 * - `--opt none` never changed: the scalar oracle's bytes are exactly
 *   the lowering-plus-RC module both engines were debugged against.
 */

describe("the flip's removed surface", () => {
  it("the seven legacy pass files stay deleted from src/", () => {
    // The flip deleted the seven legacy pass files from src/ (the
    // substrate's oir/ drivers are the pipeline's only spellings —
    // spec/internals/optimization-ir.md, Decision 6), and the fallback
    // retirement (Decision 7) then deleted the per-function MIR bail
    // treatments the flip had first kept beside them — a bail keeps the
    // original body, so neither spelling of a second engine survives: a
    // legacy pass file OR a mir* treatment file returning to src/ is a
    // resurrection this pin fails on. The pin reads the SOURCE tree: run
    // compiled (`node --test dist/test/*.test.js`) the source root is
    // two levels above this file, run from the test sources one — each
    // layout makes one spelling the real src/ path, and the `.ts`
    // spelling never collides with a compiled `dist/src/*.js` file.
    for (const rel of ["../../src", "../src"]) {
      for (const legacy of ["constprop", "bounds", "hoist", "strength", "unroll", "lcgunroll", "vec"]) {
        assert.equal(
          existsSync(new URL(`${rel}/${legacy}.ts`, import.meta.url)),
          false,
          `the legacy pass file '${rel}/${legacy}.ts' must stay deleted (the substrate's oir/${legacy}.ts driver is the pipeline's only spelling of the step)`,
        );
        assert.equal(
          existsSync(new URL(`${rel}/oir/mir${legacy}.ts`, import.meta.url)),
          false,
          `the retired MIR treatment 'src/oir/mir${legacy}.ts' must stay deleted (the fallback retirement: a bail keeps the original body)`,
        );
      }
    }
  });

  it("the seven legacy pass names resolve to no descriptor", () => {
    const names = PIPELINE_PASSES.map((p) => p.name);
    for (const legacy of ["constprop", "bounds", "lcgunroll", "vectorize", "unroll", "hoist", "strength"]) {
      assert.equal(names.includes(legacy), false, `the legacy pass '${legacy}' is gone from the registry`);
    }
    // Exactly one substrate step per former legacy pass — the names the
    // traces and remarks key on.
    for (const moved of ["oir-constprop", "oir-bounds", "oir-hoist", "oir-strength", "oir-lcgunroll", "oir-unroll", "oir-vectorize"]) {
      assert.equal(names.filter((n) => n === moved).length, 1, `'${moved}' appears exactly once`);
    }
  });

  it("the resolved pipeline is engine-free: every gate reads the level, the tier and the switches", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    const speed = names(pipelineConfigOf({ opt: "speed" }));
    // The engine spellings an old caller might pass are inert keys, so
    // both resolutions are identical.
    const withStaleKey = names(pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } as never }));
    assert.deepEqual(withStaleKey, speed, "a stale engine spelling in the override bag selects nothing");
  });

  it("a compile options object carrying the removed field compiles identically to one that does not", () => {
    const source = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 1.5);
  let mut b: Array[f32] = Array.new(64, 2.5);
  let mut c: Array[f32] = Array.new(64, 0.0);
  let n = a.len();
  let mut i = 0;
  while i < n { c.set(i, a.get(i) + b.get(i)); i += 1; }
  print(c.get(0));
  0
}`;
    const plain = compile(source, { opt: "speed" });
    assert.equal(plain.ok, true);
    // The stale spelling rides the object like any unknown key: TS
    // refuses it at compile time; a JS caller gets the same bytes,
    // because the field selects nothing anymore.
    const stale = compile(source, { opt: "speed", optPipeline: "oir" } as never);
    assert.equal(stale.ok, true);
    assert.equal(Buffer.from(plain.wasm!).equals(Buffer.from(stale.wasm!)), true, "the removed field changes nothing");
  });

  it("no environment spelling reaches the engine switch: RHO_OPT_PIPELINE=oir compiles identically to an unset one", () => {
    const source = `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 64 { s += i; i += 1; }
  print(s);
  0
}`;
    const plain = compile(source, { opt: "speed" });
    assert.equal(plain.ok, true);
    // The environment refusal the header names: the compiler's only env
    // reads are pipeline-dev.ts's two instrumentation switches
    // (RHO_PIPELINE_TRACE / RHO_PIPELINE_VERIFY_EACH, both defaulting
    // off), so a shell carrying the removed switch's name configures
    // nothing — the compile is byte-identical to one without it and no
    // dev controller rises. A future re-addition of an env-driven engine
    // selection reds here: the substrate's bytes are the only face, and
    // a second pipeline cannot reproduce them.
    const prior = process.env.RHO_OPT_PIPELINE;
    process.env.RHO_OPT_PIPELINE = "oir";
    try {
      const selected = compile(source, { opt: "speed" });
      assert.equal(selected.ok, true);
      assert.equal(
        Buffer.from(plain.wasm!).equals(Buffer.from(selected.wasm!)),
        true,
        "RHO_OPT_PIPELINE=oir must stay inert — the one pipeline has no environment spelling to reach",
      );
      assert.equal(
        passDevFromEnv(),
        undefined,
        "the removed switch's env name must configure no instrumentation either",
      );
    } finally {
      if (prior === undefined) delete process.env.RHO_OPT_PIPELINE;
      else process.env.RHO_OPT_PIPELINE = prior;
    }
  });

  it("--opt none never changed: the scalar oracle's module stands", () => {
    const source = `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 10 { s += i * i; i += 1; }
  print(s);
  0
}`;
    const none = compile(source, { opt: "none" });
    assert.equal(none.ok, true);
    // No optimizing pass ran: the folded constant the speed build
    // prints stays computed by the loop here.
    const names = buildPipeline(pipelineConfigOf({ opt: "none" })).map((p) => p.name);
    assert.equal(names.includes("oir-constprop"), false);
    assert.equal(names.includes("rc-insert"), true);
  });
});
