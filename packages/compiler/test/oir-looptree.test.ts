import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { oirFacts } from "../src/oir/facts.js";
import { loopTreeOf } from "../src/oir/looptree.js";
import type { OirLoop } from "../src/oir/looptree.js";

/**
 * The loop tree's pins (oir/looptree.ts). The pass-driven suites (hoist,
 * strength, unroll, bounds, vec) exercise the tree through their own
 * rewrites; nothing held the INDEX itself to its documented answers —
 * the shape questions every one of those passes reads. These pins drive
 * `loopTreeOf` over real compiled functions and hold:
 *
 * - the construction's answers for the flat shape: one loop per `while`,
 *   the header the enter edge targets and every latch returns to, the
 *   branch holding the loop's own condition, the carried values the
 *   header's block arguments name, `loopOf` answering the header and
 *   refusing everything else;
 * - the edge flows the exits and re-entries spell: a `continue` adds a
 *   continue edge beside the natural latch, a `break` adds a brk edge
 *   into the exit, two breaks add two;
 * - the membership laws the passes compose: `inBodyChain` answers the
 *   direct chain only (a nested loop's skeleton excluded),
 *   `inBodyFrame` the whole iteration (the nested loop's skeleton
 *   included), `inConditionRegion` the loop's own frame — and the
 *   passes' combined predicate (region-or-frame) covers every block
 *   that runs inside the loop;
 * - the nest out of the dominator chain: an inner loop's parent is the
 *   enclosing loop, the frames ascend innermost-first;
 * - the edge shapes the audit named: a loop inside an `if` arm, a
 *   condition carrying nested control (the condition region grows, the
 *   header leaves the branch block), a zero-trip empty body (nothing
 *   carried, nothing executed, the run exact and leak-free), a
 *   function with no loop (an empty tree), and a labeled `continue`
 *   and `break` crossing loop levels (every re-entry edge lands on its
 *   header, every exit edge on its exit, and the run answers the hand
 *   computation exactly).
 */

/** Compile at speed and answer the main function's loop tree. */
function treeOf(source: string): ReturnType<typeof loopTreeOf> {
  const result = compile(source, { opt: "speed" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const facts = oirFacts(result.ir!);
  const main = result.ir!.funcs.find((f) => f.name === "main")!;
  const form = facts.formOf(main);
  assert.ok(form !== undefined, "main converts");
  return loopTreeOf(form);
}

/** Compile, run main to completion (or trap), answer the run's face. */
async function runMain(source: string): Promise<{ ended: "returned" | "trap"; out: string; live: number }> {
  const result = compile(source, { opt: "speed" });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    out += t;
  });
  let ended: "returned" | "trap" = "returned";
  try {
    (instance.exports["main"] as () => unknown)();
  } catch {
    ended = "trap";
  }
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { ended, out, live };
}

/** One loop's edge summary: every latch/continue edge ends on the header,
 * every brk edge ends on the exit — the construction's own targets. */
function assertEdgeTargets(loop: OirLoop): void {
  for (const e of loop.latchEdges) {
    assert.equal(e.succ, loop.header, "a latch or continue edge returns to the header");
    assert.ok(e.flow === "latch" || e.flow === "continue", `a re-entry edge's flow is latch or continue, got ${e.flow}`);
  }
  for (const e of loop.brkEdges) {
    assert.equal(e.succ, loop.exit, "a brk edge lands on the loop's exit");
    assert.equal(e.flow, "brk", "a brk edge's flow is brk");
  }
}

const FLAT_COUNTING = `fn main() -> i32 {
  let mut i = 0;
  while i < 5 { i += 1; }
  print(i);
  0
}`;

const WITH_CONTINUE = `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  while i < 6 {
    if i == 2 { i += 1; continue; }
    s += i;
    i += 1;
  }
  print(s);
  0
}`;

const WITH_TWO_BREAKS = `fn main() -> i32 {
  let mut i = 0;
  while i < 8 {
    if i == 2 { break; }
    if i == 5 { break; }
    print(i);
    i += 1;
  }
  0
}`;

const NESTED_LOOPS = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  let mut total = 0;
  let mut i = 0;
  while i < 10 {
    if i == 3 { i += 1; continue; }
    if i == 8 { break; }
    let mut j = 0;
    while j < 2 {
      a.set(j, j);
      if j == 1 && i == 5 { break; }
      j += 1;
    }
    total += i;
    i += 1;
  }
  print(total);
  0
}`;

const LOOP_IN_IF = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(4, 3);
  let mut s = 0;
  if a.get(0) > 0 {
    let mut i = 0;
    while i < 4 { print(a.get(i)); s += 1; i += 1; }
  }
  print(s);
  0
}`;

const CONDITIONAL_CONDITION = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(6, 4);
  let mut i = 0;
  let mut s = 0;
  while i < 6 && a.get(i) > 0 {
    s += 1;
    i += 1;
  }
  print(s);
  0
}`;

const EMPTY_ZERO_TRIP = `fn main() -> i32 {
  let mut i = 0;
  while i < 0 {}
  print(i);
  0
}`;

const NO_LOOP = `fn id(x: i32) -> i32 { return x; }
fn main() -> i32 {
  print(id(7));
  0
}`;

const LABELED_LEVELS = `fn main() -> i32 {
  let mut s = 0;
  let mut i = 0;
  outer: while i < 4 {
    i += 1;
    let mut j = 0;
    while j < 4 {
      if j == 2 { s += 10; j += 1; continue outer; }
      if i == 3 && j == 1 { break outer; }
      s += 1;
      j += 1;
    }
  }
  print(s);
  0
}`;

describe("oir-looptree: the construction's answers", () => {
  it("a flat counting loop: one loop, the header is the branch, the latch returns", () => {
    const tree = treeOf(FLAT_COUNTING);
    assert.equal(tree.loops.length, 1, "one while spells one loop");
    const loop = tree.loops[0]!;
    assert.equal(loop.header, loop.branch, "a flat condition's branch block is the header");
    assert.equal(loop.condChain.length, 1, "the condition region is the branch alone");
    assert.equal(loop.condChain[0], loop.header, "the condition chain holds the header");
    assert.equal(loop.bodyHead, loop.bodyChain[0], "the body head is the chain's first block");
    assert.equal(loop.latchEdges.length, 1, "the natural latch alone");
    assert.equal(loop.brkEdges.length, 0, "no break spells no brk edge");
    assert.equal(loop.enterEdge.flow, "enter", "the pre-loop hand-off rides the enter edge");
    assert.equal(loop.enterEdge.succ, loop.header, "the enter edge targets the header");
    assert.ok(loop.carried.length >= 1, "the counter rides the header's block arguments");
    assert.equal(tree.loopOf(loop.header), loop, "loopOf answers the header's own loop");
    assert.equal(tree.loopOf(loop.exit), undefined, "loopOf refuses the exit block");
    assert.equal(loop.parent, undefined, "a top-level loop has no parent");
    assert.deepEqual(loop.children, [], "a flat loop has no children");
    assertEdgeTargets(loop);
  });

  it("a continue adds a continue edge beside the natural latch", () => {
    const tree = treeOf(WITH_CONTINUE);
    assert.equal(tree.loops.length, 1);
    const loop = tree.loops[0]!;
    assert.equal(loop.latchEdges.length, 2, "the natural latch and the continue edge");
    assert.deepEqual(
      loop.latchEdges.map((e) => e.flow).sort(),
      ["continue", "latch"],
      "one edge of each flow",
    );
    assertEdgeTargets(loop);
  });

  it("two breaks spell two brk edges into the exit", () => {
    const tree = treeOf(WITH_TWO_BREAKS);
    assert.equal(tree.loops.length, 1);
    const loop = tree.loops[0]!;
    assert.equal(loop.brkEdges.length, 2, "each break spells its own edge");
    assertEdgeTargets(loop);
    assert.equal(loop.latchEdges.length, 1, "the natural latch alone");
  });

  it("a condition carrying a call grows the condition region: the header leaves the branch", async () => {
    const tree = treeOf(CONDITIONAL_CONDITION);
    assert.equal(tree.loops.length, 1);
    const loop = tree.loops[0]!;
    assert.equal(loop.condChain.length, 2, "the conjunct's call splits the condition region");
    assert.equal(loop.header, loop.condChain[0], "the header is the region's first block");
    assert.equal(loop.branch, loop.condChain[loop.condChain.length - 1], "the branch ends the region");
    assert.notEqual(loop.header, loop.branch, "the header and the branch are distinct blocks");
    assertEdgeTargets(loop);
    const run = await runMain(CONDITIONAL_CONDITION);
    assert.equal(run.ended, "returned");
    assert.equal(run.out, "6", "the conjunct walk reads every positive element then stops at six");
    assert.equal(run.live, 0);
  });
});

describe("oir-looptree: the membership laws", () => {
  it("the nested loop's skeleton: excluded from the body chain, inside the body frame", () => {
    const tree = treeOf(NESTED_LOOPS);
    assert.equal(tree.loops.length, 2, "the outer and the inner");
    const outer = tree.loops.find((l) => l.children.length > 0)!;
    const inner = tree.loops.find((l) => l.parent !== undefined)!;
    assert.equal(inner.parent, outer, "the inner's parent is the outer");
    assert.ok(outer.children.includes(inner), "the outer names the inner among its children");
    assert.equal(tree.inBodyChain(outer, inner.header), false, "the inner's header is not the outer's direct body chain");
    assert.equal(tree.inBodyFrame(outer, inner.header), true, "the inner's header runs inside the outer's iteration");
    assert.equal(tree.inBodyFrame(outer, inner.branch), true, "the inner's whole skeleton rides the outer's frame");
    assert.equal(tree.inBodyChain(outer, outer.bodyHead), true, "the outer's own body head rides its chain");
    assert.equal(tree.inConditionRegion(outer, outer.branch), true, "the branch rides the loop's own frame");
    // The combined predicate every consumer spells (region-or-frame) covers
    // the whole loop: condition machinery, body chain and nested skeleton.
    for (const b of [outer.header, outer.branch, outer.bodyHead, inner.header, inner.branch, inner.bodyHead]) {
      assert.equal(
        tree.inConditionRegion(outer, b) || tree.inBodyFrame(outer, b),
        true,
        "every block that runs inside the loop answers the combined predicate",
      );
    }
    // The exit block: outside the direct body chain, inside the frame the
    // iteration's joins read (the frames' own law the RC homing walks).
    assert.equal(tree.inBodyChain(outer, outer.exit), false, "the exit block is not the body chain");
    assert.equal(tree.inBodyFrame(outer, outer.exit), true, "the exit block rides the frame");
  });

  it("the body frames ascend innermost-first", () => {
    const tree = treeOf(NESTED_LOOPS);
    assert.ok(tree.bodyFrameSets.length >= 2, "both loops carry a frame");
    const sizes = tree.bodyFrameSets.map(([, ids]) => ids.size);
    for (let i = 1; i < sizes.length; i++) {
      assert.ok(sizes[i - 1]! <= sizes[i]!, "the frames are ordered by ascending set size");
    }
    const innermost = tree.bodyFrameSets[0]![0];
    assert.ok(innermost.parent !== undefined, "the smallest frame is the inner loop's");
  });
});

describe("oir-looptree: the edge shapes", () => {
  it("a loop inside an if arm: top-level in the tree, the arm's blocks outside", () => {
    const tree = treeOf(LOOP_IN_IF);
    assert.equal(tree.loops.length, 1, "the conditional loop is found");
    const loop = tree.loops[0]!;
    assert.equal(loop.parent, undefined, "an if arm does not nest the loop");
    assertEdgeTargets(loop);
  });

  it("a zero-trip loop with an empty body: nothing carried, nothing executed, exact run", async () => {
    const tree = treeOf(EMPTY_ZERO_TRIP);
    assert.equal(tree.loops.length, 1);
    const loop = tree.loops[0]!;
    assert.equal(loop.carried.length, 0, "an empty body carries nothing through the header");
    assert.equal(loop.bodyChain.length, 1, "the body is one block");
    assert.equal(loop.bodyChain[0]!.instrs.length, 0, "the body block spells no instruction");
    assert.equal(tree.inBodyChain(loop, loop.bodyChain[0]!), true, "the empty body block is the body chain");
    assertEdgeTargets(loop);
    const run = await runMain(EMPTY_ZERO_TRIP);
    assert.equal(run.ended, "returned", "the zero-trip loop terminates");
    assert.equal(run.out, "0", "the counter is never stepped");
    assert.equal(run.live, 0);
  });

  it("a function with no loop answers an empty tree", () => {
    const tree = treeOf(NO_LOOP);
    assert.equal(tree.loops.length, 0, "no while spells no loop");
    assert.equal(tree.bodyFrameSets.length, 0, "no loop names no frame");
  });

  it("a labeled continue and break cross loop levels: every edge lands on its target, the run exact", async () => {
    const tree = treeOf(LABELED_LEVELS);
    assert.equal(tree.loops.length, 2, "the outer and the inner");
    const outer = tree.loops.find((l) => l.children.length > 0)!;
    const inner = tree.loops.find((l) => l.parent !== undefined)!;
    assert.equal(inner.parent, outer);
    // The labeled continue re-enters the OUTER loop: its re-entry edge
    // carries the continue flow and lands on the outer's header.
    assert.ok(
      outer.latchEdges.some((e) => e.flow === "continue"),
      "the labeled continue rides the outer loop's re-entry edges",
    );
    assert.ok(outer.brkEdges.length >= 1, "the labeled break leaves through the outer's brk edges");
    for (const loop of [outer, inner]) assertEdgeTargets(loop);
    // The run: hand-computed — two full inner walks (each pays 1+1 then
    // +10 at the labeled continue), the third walk pays one +1 at j == 0
    // and the labeled break fires at i == 3, j == 1: 12 + 12 + 1 = 25.
    const run = await runMain(LABELED_LEVELS);
    assert.equal(run.ended, "returned", "the labeled exits terminate the walk");
    assert.equal(run.out, "25", "the labeled continue and break answer the hand computation");
    assert.equal(run.live, 0);
  });
});
