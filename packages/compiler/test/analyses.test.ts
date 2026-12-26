import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, lowerCheckedForTest, compile } from "../src/index.js";
import { AnalysisCache, computeWriteFacts } from "../src/analyses.js";
import { pipelineConfigOf, runPassPipeline, type PassDescriptor } from "../src/pipeline.js";
import type { IrModule } from "../src/ir.js";

/**
 * The shared analyses (analyses.ts): the cache answers a repeated ask from
 * the facts it computed once, and the pass manager's invalidation law drops
 * every cached fact after every mutating pass — a fact computed before a
 * rewrite may name instructions the rewrite moved or deleted. The migrating
 * passes' behavior holds byte-identical through the fixture
 * (tools/byteidentity.test.mjs); these tests pin the cache mechanics.
 */

/** The module's first function, for the direct cache asks. */
function firstFnOf(source: string) {
  const checked = check(source);
  assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
  const ir = lowerCheckedForTest(checked);
  return { ir, fn: ir.funcs[0]! };
}

describe("analysis cache", () => {
  it("a repeated ask answers from the facts computed once", () => {
    const { fn } = firstFnOf(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  a.set(0, 3);
  a.get(0)
}`);
    const cache = new AnalysisCache();
    let computes = 0;
    const ask = () => cache.forFn(fn, "write-facts", () => (computes++, computeWriteFacts(fn)));
    const first = ask();
    const second = ask();
    assert.equal(computes, 1, "the second ask must be a cache hit, not a recompute");
    assert.equal(second, first, "the hit must be the same facts object");
    assert.equal(first.producerOf.size > 0, true, "the module writes locals, so facts carry producers");
  });

  it("invalidateAll drops every fact: the next ask recomputes", () => {
    const { fn } = firstFnOf(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  a.set(0, 3);
  a.get(0)
}`);
    const cache = new AnalysisCache();
    let computes = 0;
    const ask = () => cache.forFn(fn, "write-facts", () => (computes++, computeWriteFacts(fn)));
    ask();
    cache.invalidateAll();
    ask();
    assert.equal(computes, 2, "the invalidation must force the recompute");
  });

  it("facts computed before a mutation are stale — the manager's invalidation is what keeps them honest", () => {
    const { ir, fn } = firstFnOf(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  a.set(0, 3);
  a.get(0)
}`);
    const cache = new AnalysisCache();
    const before = cache.forFn(fn, "write-facts", () => computeWriteFacts(fn));
    const writes = before.counts.filter((c) => c > 0).length;
    // Mutate the function the way a rewrite pass would: one more write lands
    // in the body. The cached facts still name the pre-mutation shape.
    fn.body.push({ k: "const", value: 1, wasm: "i32", dst: 0 } as never);
    const stale = cache.forFn(fn, "write-facts", () => computeWriteFacts(fn));
    assert.equal(stale, before, "the cache must still hand the pre-mutation facts back");
    assert.equal(stale.counts.filter((c) => c > 0).length, writes);
    cache.invalidateAll();
    const fresh = cache.forFn(fn, "write-facts", () => computeWriteFacts(fn));
    assert.notEqual(fresh, before, "after the invalidation the ask must compute against the mutated module");
  });
});

describe("the manager's invalidation law", () => {
  /** The reader's compute counter — reset per test. */
  let observed: { computes: number } | undefined;
  /** A read-only pass that asks the cache once per run. */
  const reader = (name: string): PassDescriptor => ({
    name,
    phase: "compose",
    dialect: "any",
    mutating: false,
    run: (ctx) => {
      ctx.analyses.forModule("probe", () => (observed!.computes++, true));
    },
  });
  /**
   * A mutating pass at the compose phase — the pipeline's tail, after the
   * balance verifier ran, so nothing downstream walks the instruction it
   * pushes. The mutation is a real `const` shape naming an existing local.
   */
  const mutator: PassDescriptor = {
    name: "test-mutator",
    phase: "compose",
    dialect: "any",
    run: (ctx) => {
      const fn = ctx.module.funcs[0]!;
      fn.body.push({ k: "const", value: 0, wasm: "i32", dst: 0 } as never);
    },
  };

  it("two read-only readers with no mutation between them share one compute", () => {
    observed = { computes: 0 };
    const ir: IrModule = lowerCheckedForTest(check(`fn main() -> i32 { 7 }`));
    runPassPipeline(ir, pipelineConfigOf({ opt: "none" }), [reader("probe-a"), reader("probe-b")]);
    assert.equal(observed.computes, 1, "read-only passes must not invalidate: the second reader hits the cache");
  });

  it("a mutating pass between two readers forces the recompute", () => {
    observed = { computes: 0 };
    const ir: IrModule = lowerCheckedForTest(check(`fn main() -> i32 { 7 }`));
    runPassPipeline(ir, pipelineConfigOf({ opt: "none" }), [
      reader("probe-a"),
      mutator,
      reader("probe-b"),
    ]);
    assert.equal(observed.computes, 2, "the mutating pass must drop the cache: the second reader recomputes");
  });

  it("a built-in mutating pass invalidates too: readers across rc-insert do not share facts", () => {
    // rc-insert sits between a pre-insert reader and a post-insert reader in
    // the none-level pipeline (the phase sort lands the extras around it);
    // its rewrite mutates, so the second reader must compute fresh.
    observed = { computes: 0 };
    const preReader: PassDescriptor = { ...reader("probe-pre"), phase: "pre-insert" };
    const postReader: PassDescriptor = { ...reader("probe-post"), phase: "post-insert" };
    const ir: IrModule = lowerCheckedForTest(check(`fn main() -> i32 { 7 }`));
    runPassPipeline(ir, pipelineConfigOf({ opt: "none" }), [preReader, postReader]);
    assert.equal(observed.computes, 2, "rc-insert's rewrite must invalidate the pre-insert reader's facts");
  });
});
