import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRACE_STACK_COUNT,
  TRAP_KIND_STACK,
  TRAP_RECORD_ADDR,
  readRhoAbi,
} from "../src/index.js";

/**
 * The tail-call tier's codegen (`features: ["tail-call"]`, the proposal's
 * `return_call`): a lowered tail call the RC pass left as an adjacent
 * `call` + `return` pair — `return f(...)` / a trailing call — emits the
 * proposal's opcode instead of call-then-return, so the caller's frame
 * does not survive the call. The laws pinned here:
 *
 * - the OFF build keeps the plain bytes and the depth wall: a mutual tail
 *   cycle the tail-recursion pass DISQUALIFIED (one non-tail cross edge —
 *   the anchor probe) stays one frame per link, traps at the configured
 *   stack budget, and its module records no tier at all;
 * - the declared tier turns exactly that shape into a constant-depth
 *   chain: a run of 2,000,000 alternating tail calls completes where the
 *   off build traps, with the same answer, zero live objects, and the
 *   `tail-call` tier recorded in the `rho_abi` section — and a deep
 *   heap-RESULT chain crosses every tail frame with the returned object
 *   released exactly once;
 * - results are bit-identical across the gate at depths both builds run;
 * - the honest wall: fn-value and trait-object tail dispatches keep the
 *   plain bytes on both sides of the gate — every lowered dispatch holds
 *   at least one owned reference alive at the tail (the let-bound value's
 *   own release, or the method receiver's), so its release always sits
 *   between the dispatch and the return and the adjacency match never
 *   fires — and a declared tier whose program has no eligible tail site
 *   records nothing (the per-byte recording law, like simd's v128 mark);
 * - the qualified mutual cycle stays the tail-recursion pass's trampoline
 *   under both builds: same answers at depth, the tier adding nothing.
 */

/** The disqualified mutual tail cycle: the anchor probe makes odd -> even a non-tail edge, so the SCC rewrite declines it. */
const disqCycle = (n: number): string => `
fn even(n: i64) -> bool {
  if n == 0 { true } else { return odd(n - 1); }
}
fn odd(n: i64) -> bool {
  if n == 0 { false } else {
    let anchor = even(0);
    if n < 0 && anchor { return false; }
    return even(n - 1);
  }
}
fn main() -> i32 { if even(${n}) { 1 } else { 0 } }
`;

/** A cycle of the same disqualified shape whose members return unit. */
const disqUnitCycle = (n: number): string => `
fn even(n: i64) -> unit {
  if n == 0 { return; }
  return odd(n - 1);
}
fn odd(n: i64) -> unit {
  if n == 0 { return; }
  let anchor = even(0);
  return even(n - 1);
}
fn main() -> i32 { even(${n}); 1 }
`;

/** A heap-RESULT chain over the same disqualified shape: the returned object crosses every tail frame. */
const heapChain = (n: number): string => `
fn mk(n: i64) -> string {
  if n == 0 { return "s\${n}"; }
  return mk2(n - 1);
}
fn mk2(n: i64) -> string {
  if n == 0 { return "t\${n}"; }
  let anchor = mk(0) == "";
  return mk(n - 1);
}
fn main() -> i32 {
  let r = mk(${n});
  if r == "t0" { 1 } else { 0 }
}
`;

/** A cycle dispatched through fn VALUES — the shape the tail-recursion pass can never take, and (under today's lowering) the tail form cannot either. */
const fnValueCycle = (n: number): string => `
fn a(n: i64) -> i64 {
  if n == 0 { return 42; }
  let next: (i64) -> i64 = b;
  return next(n - 1);
}
fn b(n: i64) -> i64 {
  if n == 0 { return 42; }
  let next: (i64) -> i64 = a;
  return next(n - 1);
}
fn main() -> i32 { if a(${n}) == 42 { 1 } else { 0 } }
`;

/** A tail dispatch through a trait object's method — the owned-box dispatch. */
const dynCycle = (n: number): string => `
trait Step {
  fn step(self, n: i64) -> i64;
}
struct OddStep { anchor: i64 }
impl Step for OddStep {
  fn step(self, n: i64) -> i64 {
    if n == 0 { return 42; }
    let even = OddStep { anchor: 0 } as dyn Step;
    return even.step(n - 1);
  }
}
fn main() -> i32 {
  let s = OddStep { anchor: 0 } as dyn Step;
  if s.step(${n}) == 42 { 1 } else { 0 }
}
`;

/** The qualified mutual cycle: every intra-SCC edge is a tail call, so the tail-recursion pass owns it (the trampoline). */
const qualifiedCycle = (n: number): string => `
fn ev(n: i64) -> bool {
  if n == 0 { true } else { return od(n - 1); }
}
fn od(n: i64) -> bool {
  if n == 0 { false } else { return ev(n - 1); }
}
fn main() -> i32 { if ev(${n}) { 1 } else { 0 } }
`;

interface Run {
  exit: number | bigint;
}

async function runMain(source: string, features: string[], build?: Record<string, unknown>): Promise<Run> {
  const result = compile(source, { build: { features, ...build } });
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const exit = main();
  assert.equal(live(), 0, "every heap object must be released after main");
  return { exit };
}

function compileOk(source: string, features: string[], build?: Record<string, unknown>): Uint8Array<ArrayBufferLike> {
  const result = compile(source, { build: { features, ...build } });
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  assert.ok(result.wasm, "expected wasm output");
  return result.wasm!;
}

/** Run main expecting the stack-budget trap, and prove the trap record says kind 4. */
async function runTrapped(source: string, features: string[]): Promise<void> {
  // A small budget makes the trap fire early: the depth-bound run must hit
  // the configured wall, not churn through millions of honest frames first.
  const result = compile(source, { build: { features, stackBudget: 16384 } });
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  assert.throws(() => (instance.exports["main"] as () => unknown)(), /unreachable|RuntimeError/);
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_STACK, "the trap is the stack-budget check");
}

const BASE = ["simd"];
const TIER = ["simd", "tail-call"];

describe("the tail-call tier's codegen", () => {
  it("the off build keeps the depth wall: the disqualified cycle traps at the stack budget and records no tier", async () => {
    const bytes = compileOk(disqCycle(6), BASE);
    assert.deepEqual(readRhoAbi(bytes)!.features, [], "a no-feature build records nothing");
    await runTrapped(disqCycle(1_000_000), BASE);
  });

  it("the declared tier turns the disqualified cycle into a constant-depth chain", async () => {
    const bytes = compileOk(disqCycle(6), TIER);
    assert.deepEqual(readRhoAbi(bytes)!.features, ["tail-call"], "a fired site records the tier");
    const deep = await runMain(disqCycle(2_000_000), TIER);
    assert.equal(deep.exit, 1, "2,000,000 alternating tail calls complete (2,000,000 is even)");
  });

  it("results are bit-identical across the gate at depths both builds run", async () => {
    const off = await runMain(disqCycle(200), BASE);
    const on = await runMain(disqCycle(200), TIER);
    assert.equal(off.exit, on.exit, "same answer on both sides of the gate");
    const fnOff = await runMain(fnValueCycle(200), BASE);
    const fnOn = await runMain(fnValueCycle(200), TIER);
    assert.equal(fnOff.exit, fnOn.exit, "same fn-value answer on both sides of the gate");
  });

  it("a heap result crosses every tail frame and is released exactly once", async () => {
    const bytes = compileOk(heapChain(6), TIER);
    assert.deepEqual(readRhoAbi(bytes)!.features, ["tail-call"]);
    const off = await runMain(heapChain(200), BASE);
    const on = await runMain(heapChain(200), TIER);
    assert.equal(off.exit, on.exit, "same heap answer on both sides of the gate");
    const deep = await runMain(heapChain(400_001), TIER);
    assert.equal(deep.exit, 1, "the deep chain's base case lands on mk2(0)");
  });

  it("a unit-returning disqualified cycle reaches constant depth too", async () => {
    const bytes = compileOk(disqUnitCycle(6), TIER);
    assert.deepEqual(readRhoAbi(bytes)!.features, ["tail-call"], "unit tail calls fire (no result widths to match)");
    const deep = await runMain(disqUnitCycle(2_000_000), TIER);
    assert.equal(deep.exit, 1);
    await runTrapped(disqUnitCycle(1_000_000), BASE);
  });

  it("a declared tier with no eligible tail site records nothing", async () => {
    const bytes = compileOk(
      `
fn h(x: i64) -> i64 { x + 1 }
fn main() -> i32 { (h(1) + h(2)) as i32 }
`,
      TIER,
    );
    assert.deepEqual(readRhoAbi(bytes)!.features, [], "the tier records only when a return_call byte went out");
  });

  it("fn-value tail dispatches keep the depth wall on both sides of the gate", async () => {
    const off = compileOk(fnValueCycle(6), BASE);
    const on = compileOk(fnValueCycle(6), TIER);
    assert.deepEqual(readRhoAbi(on)!.features, ["tail-call"], "the statically-known fnref thunks' own direct tail pairs fire");
    assert.ok(!Buffer.from(off).equals(Buffer.from(on)), "the dispatch sites themselves differ from the off build");
    // The dispatch edges stay plain (the let-bound value's own release sits
    // between the dispatch and the return), so the cycle still burns frames
    // per link and traps at depth on both sides.
    await runTrapped(fnValueCycle(1_000_000), BASE);
    await runTrapped(fnValueCycle(1_000_000), TIER);
  });

  it("trait-object tail dispatches keep the plain bytes on both sides of the gate", async () => {
    const off = compileOk(dynCycle(6), BASE);
    const on = compileOk(dynCycle(6), TIER);
    assert.ok(Buffer.from(off).equals(Buffer.from(on)), "no lowered dyn dispatch reaches the tail form");
  });

  it("the qualified cycle stays the tail-recursion pass's trampoline under both builds", async () => {
    const off = await runMain(qualifiedCycle(1_000_000), BASE);
    const on = await runMain(qualifiedCycle(1_000_000), TIER);
    assert.equal(off.exit, on.exit, "same answer at depth under both builds");
    const bytes = compileOk(qualifiedCycle(6), TIER);
    assert.deepEqual(readRhoAbi(bytes)!.features, [], "the trampoline's shapes belong to the loop rewrite, not the tier");
  });

  it("the debug build's shadow call stack stays exact through the tail chain", async () => {
    // Every call site pushes one entry (the caller's name and the site) and
    // every return path pops one; the tail site pops this invocation's entry
    // and pushes the tail frame's (naming the callee), so a run that ends
    // back in main reads count 0 no matter how many links it burned.
    const run = async (features: string[], depth: number) => {
      const result = compile(disqCycle(depth), { build: { features, debug: true } });
      assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`);
      const instance = await instantiateRho(result.wasm!.slice());
      const exit = (instance.exports["main"] as () => number)();
      const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
      const live = (instance.exports["__rho_live_objects"] as () => number)();
      return { exit, traceCount: view.getUint32(TRACE_STACK_COUNT, true), live };
    };
    const off = await run(BASE, 200);
    const on = await run(TIER, 200);
    assert.equal(off.exit, on.exit);
    assert.equal(off.traceCount, 0, "the plain paths' pushes and pops balance");
    assert.equal(on.traceCount, 0, "the tail form's pop-and-repush balances");
    const deep = await run(TIER, 50_000);
    assert.equal(deep.exit, 1);
    assert.equal(deep.traceCount, 0, "50,000 tail links leave the shadow stack exactly where main started");
  });
});
