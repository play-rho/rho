/**
 * The loop tree over the structured-SSA form: one query object per
 * converted function answering the loop-shape questions the dataflow
 * passes read — which loop a header names, where its exits, latches and
 * breaks are, which values the loop carries (the header's block
 * arguments — the inductions and accumulators), and how the loops nest.
 *
 * The construction already built the skeleton (every `while`'s branch
 * term names its header, condition region, body chain and exit); this
 * module indexes it once per function and answers by block identity, so
 * a pass never re-derives the loop shape from the CFG. Loop NESTS come
 * from the dominator chain: a loop's parent is the first enclosing
 * loop's branch region on its header's dominator chain — the walk from
 * a header up its immediate-dominator chain necessarily passes through
 * the enclosing loop's region blocks before the entry, and the first
 * member of another loop's region is that loop (the innermost one), so
 * the tree falls out of the dominance the construction computed.
 */

import type { OirBlock, OirEdge, OirFunc, OirValue } from "./form.js";

/** One loop of the tree: the shape one `while` spelled. */
export interface OirLoop {
  /** The block the enter edge targets and every latch returns to — the
   * condition region's first block (the branch block itself for a flat
   * condition). */
  header: OirBlock;
  /** The block holding the loop's own branch. */
  branch: OirBlock;
  /** The condition region's chain, last block = the branch. */
  condChain: OirBlock[];
  /** The body's first block and the whole body chain. */
  bodyHead: OirBlock;
  bodyChain: OirBlock[];
  /** The loop's exit block (the branch's false target). */
  exit: OirBlock;
  /** The false edge (the fall-through exit). */
  exitEdge: OirEdge;
  /** The body's edges back to the header: the natural latch plus every
   * `continue`. */
  latchEdges: OirEdge[];
  /** The break edges into the exit block (the structured `break`s). */
  brkEdges: OirEdge[];
  /** The enter edge (the pre-loop hand-off). */
  enterEdge: OirEdge;
  /** The header's block arguments — the loop-carried values, the
   * inductions and accumulators among them. */
  carried: OirValue[];
  /** The innermost enclosing loop, undefined at the top level. */
  parent: OirLoop | undefined;
  /** The loops nested directly inside this one, in creation order. */
  children: OirLoop[];
}

export interface LoopTree {
  /** Every loop, in creation (block) order — outer before inner when a
   * loop's header precedes its child's. */
  loops: OirLoop[];
  /** The loop whose header is `header`. */
  loopOf(header: OirBlock): OirLoop | undefined;
  /** Whether the block belongs to the loop's own region — the condition
   * region, the body chain, the exit and every nested construct's
   * skeleton the region walk reaches (the query is broader than the
   * name's condition arm: a body block answers true, so a caller asking
   * whether the block RUNS inside one iteration composes this with
   * `inBodyFrame`, and a caller asking whether the block could sit on
   * the loop's per-iteration paths needs no second query). */
  inConditionRegion(loop: OirLoop, block: OirBlock): boolean;
  /** Whether the block belongs to the loop's body chain (directly — the
   * chain's own blocks, nested loops' regions excluded). */
  inBodyChain(loop: OirLoop, block: OirBlock): boolean;
  /** Whether the block runs inside ONE iteration of the loop's body — the
   * body chain plus every nested construct's chains (an `if`'s arms, a
   * scope's body, a nested loop's whole skeleton). The per-iteration
   * membership the RC homing reads: a value joined here dies with the
   * iteration. */
  inBodyFrame(loop: OirLoop, block: OirBlock): boolean;
  /** The body frames ordered innermost-first (ascending set size — the
   * nesting proxy). The homing walk takes the first frame containing the
   * join, which is the innermost loop whose iteration the join runs in. */
  bodyFrameSets: [OirLoop, Set<number>][];
  /** The loop's frame blocks — every block whose answer to
   * `inConditionRegion` or `inBodyFrame` is true, the loop's own exit
   * excluded (it runs after its accesses) — in BLOCK ORDER, the same
   * order a scan over `oir.blocks` filtered by that membership produces.
   * Precomputed once per tree (one pass over the blocks distributing each
   * block to its loops' frames, off the sets the tree's own walks built),
   * so a per-loop scan reads the frame's blocks directly: linear in the
   * frame, never O(blocks) per loop over the whole form. */
  frameBlocksOf(loop: OirLoop): OirBlock[];
  /** The frame's block-id set (the same membership `frameBlocksOf`
   * spells, for the callers that test by id). */
  frameIdsOf(loop: OirLoop): Set<number>;
}

/** Index one converted function's loops. */
export function loopTreeOf(oir: OirFunc): LoopTree {
  const byHeader = new Map<number, OirLoop>();
  const loops: OirLoop[] = [];
  for (const b of oir.blocks) {
    const t = b.term;
    if (t === null || t.k !== "branch" || t.shape !== "while") continue;
    const header = t.header;
    const enterEdge = header.edgesIn.find((e) => e.flow === "enter");
    if (enterEdge === undefined) continue;
    const loop: OirLoop = {
      header,
      branch: b,
      condChain: t.condChain,
      bodyHead: t.bodyChain[0] ?? b,
      bodyChain: t.bodyChain,
      exit: t.f.succ,
      exitEdge: t.f,
      latchEdges: header.edgesIn.filter((e) => e.flow === "latch" || e.flow === "continue"),
      brkEdges: t.f.succ.edgesIn.filter((e) => e.flow === "brk"),
      enterEdge,
      carried: header.params,
      parent: undefined,
      children: [],
    };
    loops.push(loop);
    byHeader.set(header.id, loop);
  }
  // The nests: a loop's parent is the first enclosing loop's region on
  // its header's dominator chain. Regions index the member blocks so the
  // membership test is a set lookup per chain step. The region walk is an
  // explicit stack like every other substrate walk (the same recursion law
  // the construction obeys): a lowered match nests one `if` per arm and
  // the loop unswitching doubles the skeleton, so a recursive form
  // overflowed the compiler stack on the unrolled copies (the unroll
  // suite's RangeError).
  const regions = new Map<OirLoop, Set<number>>();
  for (const loop of loops) {
    const ids = new Set<number>();
    const stack: OirBlock[] = [];
    const push = (blocks: OirBlock[]): void => {
      for (let i = blocks.length - 1; i >= 0; i--) stack.push(blocks[i]!);
    };
    push(loop.condChain);
    push(loop.bodyChain);
    while (stack.length > 0) {
      const b = stack.pop()!;
      if (ids.has(b.id)) continue;
      ids.add(b.id);
      const t = b.term;
      if (t === null) continue;
      if (t.k === "branch") {
        if (t.shape === "if") {
          push(t.thenChain);
          push(t.elseChain);
        } else if (t.shape === "switch") {
          for (const c of t.caseChains) push(c);
          push(t.fallbackChain);
        } else {
          push(t.condChain);
          push(t.bodyChain);
        }
      } else if (t.k === "jump" && t.enter !== undefined) {
        push(t.enter.bodyChain);
      }
    }
    ids.add(loop.exit.id);
    regions.set(loop, ids);
  }
  for (const loop of loops) {
    let cur: OirBlock | undefined = oir.idom.get(loop.header.id);
    let parent: OirLoop | undefined;
    while (cur !== undefined && cur !== oir.entry) {
      for (const other of loops) {
        if (other === loop) continue;
        if (regions.get(other)?.has(cur!.id)) {
          parent = other;
          break;
        }
      }
      if (parent !== undefined) break;
      cur = oir.idom.get(cur.id);
    }
    loop.parent = parent;
    if (parent !== undefined) parent.children.push(loop);
  }
  const bodyChains = new Map<OirLoop, Set<number>>(
    loops.map((l) => [l, new Set(l.bodyChain.map((b) => b.id))]),
  );
  // The body FRAMES: the body chain plus every nested construct's chains,
  // nested loops' skeletons included (a join inside a nested loop still
  // executes inside the outer loop's iteration). The nested loop's own
  // body head is a finer home for iteration-local values, so the
  // innermost-loop rule in the caller walks the sets smallest first. The
  // same explicit-stack walk the region set above runs.
  const bodyFrames = new Map<OirLoop, Set<number>>();
  for (const loop of loops) {
    const ids = new Set<number>();
    const stack: OirBlock[] = [];
    const push = (blocks: OirBlock[]): void => {
      for (let i = blocks.length - 1; i >= 0; i--) stack.push(blocks[i]!);
    };
    push(loop.bodyChain);
    while (stack.length > 0) {
      const b = stack.pop()!;
      if (ids.has(b.id)) continue;
      ids.add(b.id);
      const t = b.term;
      if (t === null) continue;
      if (t.k === "branch") {
        if (t.shape === "if") {
          push(t.thenChain);
          push(t.elseChain);
        } else if (t.shape === "switch") {
          for (const c of t.caseChains) push(c);
          push(t.fallbackChain);
        } else {
          push(t.condChain);
          push(t.bodyChain);
        }
      } else if (t.k === "jump" && t.enter !== undefined) {
        // A nested loop's HEADER block runs inside the enclosing loop's
        // iteration: its header join's home is this frame (the RC homing
        // law — a carrier the source declared in this iteration's scope
        // dies with the iteration). The nested condition region's other
        // blocks stay out: a condition-region join keeps its outer home
        // (the carry law — the condition re-runs per iteration).
        if (t.enter.kind === "while") push([t.enter.header]);
        push(t.enter.bodyChain);
      }
    }
    ids.add(loop.exit.id);
    bodyFrames.set(loop, ids);
  }
  const regionSets = regions;
  const bodyFrameSets = [...bodyFrames.entries()].sort((a, b) => a[1].size - b[1].size);

  // The per-loop frames, precomputed: the frame is the condition region ∪
  // the body frame minus the loop's own exit (the exact membership the
  // passes' frame scans spell). One distribution pass off the sets the
  // walks above already built — each block lands in every loop whose frame
  // contains it — then one pass over the blocks in block order fills each
  // loop's list, so the per-loop lists carry the scans' own block order.
  const frameBlockLists = new Map<OirLoop, OirBlock[]>();
  const frameIdSets = new Map<OirLoop, Set<number>>();
  {
    const loopsByFrameBlock = new Map<number, OirLoop[]>();
    for (const loop of loops) {
      const region = regionSets.get(loop)!;
      const frame = bodyFrames.get(loop)!;
      const exitId = loop.exit.id;
      for (const id of region.keys()) {
        if (id === exitId) continue;
        let list = loopsByFrameBlock.get(id);
        if (list === undefined) loopsByFrameBlock.set(id, (list = []));
        list.push(loop);
      }
      for (const id of frame.keys()) {
        if (id === exitId || region.has(id)) continue;
        let list = loopsByFrameBlock.get(id);
        if (list === undefined) loopsByFrameBlock.set(id, (list = []));
        list.push(loop);
      }
    }
    for (const b of oir.blocks) {
      const owners = loopsByFrameBlock.get(b.id);
      if (owners === undefined) continue;
      for (const loop of owners) {
        let list = frameBlockLists.get(loop);
        if (list === undefined) frameBlockLists.set(loop, (list = []));
        list.push(b);
      }
    }
    for (const [loop, list] of frameBlockLists) {
      frameIdSets.set(loop, new Set(list.map((b) => b.id)));
    }
  }

  return {
    loops,
    loopOf: (header) => byHeader.get(header.id),
    inConditionRegion: (loop, block) => regionSets.get(loop)?.has(block.id) ?? false,
    inBodyChain: (loop, block) => bodyChains.get(loop)?.has(block.id) ?? false,
    inBodyFrame: (loop, block) => bodyFrames.get(loop)?.has(block.id) ?? false,
    bodyFrameSets,
    frameBlocksOf: (loop) => frameBlockLists.get(loop) ?? [],
    frameIdsOf: (loop) => frameIdSets.get(loop) ?? new Set(),
  };
}
