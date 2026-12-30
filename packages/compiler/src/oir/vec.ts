/**
 * The element-wise loop vectorizer on the structured-SSA substrate —
 * the pipeline's only vectorizer
 * (spec/internals/optimization-ir.md, decision 4, step 7). This module is
 * the pass's LEGALITY half moved onto the declared analyses; the op
 * vocabulary and the emission shapes it spells are the shared vectorizer
 * law it reads from `./veclanes.js` (the lane tables, the flavor/carrier
 * classifiers, the budgets, the window-call spellings), so every body op
 * maps onto exactly the same lane surface and every refusal names exactly
 * the same reason text.
 *
 * THE SHAPE OF THE PASS. Per function: the candidate gate first — a body
 * with no `while` has no target and skips the conversion whole (the hoist
 * step's gate; the form's loop tree is empty for such a body, so the
 * rewrite's sites/tree zip could only run zero iterations, and skipping
 * is byte-identical) — then `lowerToOir` converts the body; a
 * function whose conversion bails KEEPS ITS ORIGINAL BODY and the pass
 * declines it — the bail reason is counted in the returned census, and no
 * second vectorizer exists (the fallback retirement: the substrate is the
 * only optimizer). On the form, every `while` became a loop of the tree
 * (no function declines for a loop), and each loop is judged by the
 * substrate queries:
 *
 * - THE COUNTING LAW comes from the loop tree, not from a cond spelling:
 *   the loop's condition names one carried value (a header block
 *   argument) with coefficient 1 and offset 0, ascending under `lt`;
 *   every latch hands that value `v + 1`; the enter edge seeds it with an
 *   i32 constant (`0 <= seed < NUM_LIMIT`) and the counter's own row
 *   holds that seed at the loop. The bound is the condition's other side
 *   — a value stable through the loop (defined outside the loop's frame,
 *   dominating the header — dominance, re-derived by nothing). A bound
 *   whose def is a `rho_array_len`/`rho_bytes_len` call on a receiver X
 *   rides the length law (`end == len(X)` at loop entry; the length's
 *   stability from the read to the loop is the call-free region — no
 *   call, no store through a possibly-aliasing reference between the len
 *   call and the loop's condition, the scan the legacy pass re-derived by
 *   walking the stretch by hand); a bound whose def is a slice view's len
 *   word (the `groupGet` member 2 of a view value) rides the slice law;
 *   any other stable value is the trip count alone (the parameter-bound
 *   law: every receiver then carries its own range conjunct).
 * - THE UNIT-STRIDE LAW comes from the def-use graph: every element
 *   access's index is an affine form over THE induction with coefficient
 *   exactly 1 — the counter exactly, or plus one base (a non-negative
 *   i32 constant, or a loop-invariant non-heap i32 value). A coefficient
 *   of 0 (a constant index) or any other coefficient (a counter multiple,
 *   a second induction — the linear chase answers undefined there)
 *   refuses.
 * - THE DEPENDENCE LAW replaces the legacy shape matcher's same-index
 *   assumption. For every (memory-write, memory-op) pair — store against
 *   load, and store against store, the pair class the legacy alignment
 *   law did not state — whose receivers are not PROVEN distinct: the
 *   dependence distance is the write site's offset minus the read site's
 *   offset. Distance 0 (same phase) is dependence-free under the
 *   loads-before-stores body order; distance a multiple of the window
 *   step replays the scalar's element chain window for window and takes
 *   one runtime alignment conjunct `(w - r) mod step == 0` in the main
 *   condition (statically folded when both offsets are constants: a
 *   provably misaligned pair refuses, a provably aligned pair needs no
 *   guard). Receivers are proven distinct by the storage-root chase
 *   (through the heap-copy plumbing to the allocation a value names);
 *   two distinct statically-known births never alias, everything else —
 *   parameters, call results, anything whose birth the walk cannot name
 *   — may alias, and a may-alias pair must state its distance or the
 *   loop stays scalar. A slice view site's phase is its own start word:
 *   a pair across two views (or across a view and a plain receiver)
 *   states the start difference as its distance — one runtime alignment
 *   conjunct the prelude reads off the view words — and never takes the
 *   birth proof (two views of one array are distinct objects over
 *   overlapping cells, so no birth chase may clear them); the per-view
 *   range conjuncts (`i + step <= len(V)`, the view's own len word)
 *   keep every executed window inside its own view.
 * - THE RANGE LAW emits, per widened receiver, one hoisted length read in
 *   the prelude and one `i + step <= len(Y)` conjunct in the main
 *   condition (an offset receiver's conjunct widens to
 *   `i + step <= len(Y) - base`, gated by `base >= 0` for a runtime
 *   base) — every window the main loop executes is in range for every
 *   receiver by its own conjunct, aliased or not. The bound's own
 *   receiver X is exempt exactly when the bound is a proven length read
 *   of X's storage (or the bound view's own len word) and X's sites are
 *   exact-counter; every other receiver pays its conjunct. The legacy
 *   build chase and the stretch-guard discharge were OPTIMIZATIONS OF
 *   THIS LAW (conjuncts a proof made unnecessary); the substrate pass
 *   emits the conjunct instead of carrying those proofs — the fired
 *   shapes are the same, the main condition carries more terms, and the
 *   A/B record names the difference. The legal scalar fallback (the
 *   original loop, moved whole) is ALWAYS the tail: a trip any conjunct
 *   cuts short hands the rest to the original checked accesses, which
 *   trap exactly where the scalar traps.
 * - THE BODY LAW is structural: the loop's body is one straight-line
 *   block chain (one latch edge, no breaks, no continue, no nested
 *   control), all loads before all stores, nothing carried across
 *   iterations but the counter's step and — under the reduction
 *   widening — the one accumulator (a header argument whose latch
 *   hand-off is one REDUCIBLE binop of itself and the iteration's image
 *   root; the exact-order chain the pre-rewrite pass spelled, lane
 *   extracts chained onto the accumulator in the scalar order). A `switch` in the
 *   body whose condition is the counter's affine form is the fixed-array
 *   frame-slot dispatch shape; the walk recognizes it whole (the
 *   frame-slot windows: member reads assembled into one v128, the lane
 *   ops, lane extracts scattered back, the original loop re-based as the
 *   tail — the compile-time trip count needs no length proof), and a
 *   sub-shape the window vocabulary cannot spell refuses with the
 *   walk's own laws (`body shape`, `trap parity`, `size budget`,
 *   `fix element`); any other nested shape refuses with `body shape`.
 *
 * THE EMISSION targets the structured MIR body the pass runs in (the
 * pre-insert window: rc-insert, the hoist, the strength reduction and the
 * unroll all read ordinary std/simd code after it). The plan is keyed by
 * SSA values; the emitted instructions read MIR slots through THE ENV
 * BRIDGE — the loop's enter edge carries the slot-to-value map
 * snapshotted at the loop entry, so for every planned value the map
 * names a MIR slot that holds exactly that value at the splice point
 * (heap-copy plumbing chases to the row the copy names). The main loop
 * is a fresh `while` spelled exactly as the hand-spelled std/simd shape
 * (window calls, v128 lane ops, the conjunct chain, `i += step`),
 * spliced before the original loop, which moves whole into the tail
 * slot.
 *
 * THE REMARKS ride the on-request report (`VectorizeRemark`): every
 * candidate loop's decision lands there, vectorized loops with
 * width/family/shape, refused loops with the reason. A loop's first
 * refusal is its record; the pass never double-reports one loop. The
 * recognition walk names every refusal it takes; the one refusal outside
 * it is the rewrite's own defensive bail (`emission bail` — unreachable
 * while the walk's plan invariants hold, recorded honestly should it ever
 * fire).
 *
 * THE CHECKED-SLICE GUARD CHAIN (the record's former staged gap, cured
 * at the walk): the LEGALIZED loop spelling over slice views keeps each
 * access's bounds check inline — the unchecked accessor call beside one
 * guard `if` whose exit arm is the runtime trap and whose fall-through
 * arm is the next body block — and that multi-block body is the shape
 * the flat-body law refused (`body shape`). The walk now names the
 * guard chain whole: the access calls plan off their own site pattern,
 * the guard computations mark as the sites' plumbing (the checks stay
 * only in the tail, where the original loop moves whole), and the
 * windows the main loop spells ride the range conjuncts instead — every
 * executed window is in range by its own conjunct, so no window ever
 * reaches a guard the scalar spelling carried. The word reads ride the
 * reference the access block reloaded (a loadLocal of the view row);
 * the copy names the source's row, so the stability and slot laws read
 * the root.
 *
 * Deterministic like every pass: same IR in, same IR out.
 */

import { isOverflowCheckedBinop, type IrBinOp, type IrFunc, type IrInstr, type IrLocal, type IrModule } from "../ir.js";
import { bodyBearsWhile, lowerToOir, OirBail, dominates } from "./form.js";
import type { OirBlock, OirFunc, OirInstr, OirTerm, OirValue } from "./form.js";
import { loopTreeOf } from "./looptree.js";
import type { LoopTree, OirLoop } from "./looptree.js";
import {
  byteUniformConst,
  carrierOf,
  defaultFamOf,
  flavorOfGet,
  flavorOfSet,
  isLaneShift,
  laneOpOf,
  laneUnopOf,
  LENGTH_PRESERVING,
  loopSpan,
  newTempLocal,
  REDUCIBLE,
  scalarWasmOf,
  MAX_BODY,
  MAX_VECTORIZES_PER_FUNC,
  NUM_LIMIT,
  type CountPlan,
  type Flavor,
  type LaneFam,
  type VectorizeRemark,
} from "./veclanes.js";

/* ------------------------------------------------------------------ */
/* The plan                                                            */
/* ------------------------------------------------------------------ */

/**
 * The address base one site's window rides: the exact counter, the
 * counter plus one value the offset law proved loop-invariant (a
 * non-negative i32 constant, or a loop-invariant non-heap i32 value),
 * or — THE COMPUTED BASE — the counter plus one chain the loop body
 * spells inline (`i * n` under `a[i * n + t]`, the reduction walks'
 * addressing) whose every leaf is loop-stable: the rewrite hoists the
 * chain into a fresh prelude temp and the site's windows read the temp
 * the way they read a hoisted base local. The value is the SSA identity
 * (the alias and invariance queries read it); `key` is the chain's
 * structural serialization (distinct chains dedup by it — one
 * materialized temp per distinct chain); `slot` is the env-bridged MIR
 * slot the emission loads.
 */
type SiteBase =
  | { kind: "exact" }
  | { kind: "const"; value: number }
  | { kind: "local"; value: OirValue; slot: number }
  | { kind: "computed"; value: OirValue; key: string }
  | { kind: "view"; value: OirValue; slot: number };

/** Whether two site bases name the same window phase. */
function sameBase(a: SiteBase, b: SiteBase): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "const" && b.kind === "const") return a.value === b.value;
  if (a.kind === "local" && b.kind === "local") return a.value === b.value;
  if (a.kind === "computed" && b.kind === "computed") return a.key === b.key;
  if (a.kind === "view" && b.kind === "view") return a.value === b.value;
  return true; // both exact
}

/**
 * What the recognizer decided about one scalar value the main loop
 * consumes: the window load of a get's result, a splat of a constant, a
 * splat of a loop-invariant scalar value, or the result of a lane op.
 * Keyed by the SSA value the scalar producer defined.
 */
type VectorPlan =
  | { kind: "load"; call: OirInstr; span: { start: number; end: number } | undefined; recvValue: OirValue; recvSlot: number; viewValue?: OirValue; viewSlot?: number; base: SiteBase }
  | {
      /** A fixed-array dispatch read (THE FIXED-ARRAY WINDOWS): the value
       * is member `memberBase + i` of the group row's frame slots — the
       * image assembles from `step` member reads per window (splat of lane
       * 0, one replace-lane per further lane); no memory window exists or
       * is needed. */
      kind: "fixLoad";
      groupSlot: number;
      memberBase: number;
      flavor: Flavor;
    }
  | { kind: "splatConst"; wasm: "f32" | "f64" | "i32" | "i64"; value: number | bigint }
  | { kind: "splatLocal"; slot: number }
  | {
      kind: "op";
      instr: OirInstr;
      /** The narrowed spelling (binop or unop) the lane map reads. */
      raw: Extract<IrInstr, { k: "binop" | "unop" }>;
      count?: CountPlan;
      /** The operand values the images read, resolved to their planned
       * roots in body order (binop: [lhs, rhs] or [lhs] for a shift;
       * unop: [src]). */
      operands: OirValue[];
    };

/** One widened receiver's range conjunct: the hoisted length read's MIR
 * slot (a view's len word rides a `groupGet` of member 2, spelled at
 * emission; `view` names that shape), the carrier's len helper for a
 * plain receiver, and the offset the conjunct widens by — a constant, a
 * hoisted base local's slot, or a computed chain (the emission resolves
 * the chain's key to the materialized prelude temp). */
interface MinBoundEntry {
  slot: number;
  view: boolean;
  lenFunc: "rho_array_len" | "rho_bytes_len";
  base?: { kind: "const"; value: number } | { kind: "local"; slot: number } | { kind: "computed"; key: string };
}

/** One materialized computed base chain: the body-spelled binop tree
 * over the leaves' env-bridged slots and constants, keyed by the
 * structural serialization the sites dedup on. The rewrite emits one
 * fresh prelude temp per distinct key and every naming site's windows
 * read it. */
interface ComputedChain {
  key: string;
  root: ChainNode;
}

/** One node of a computed base chain: a pure i32 binop over two
 * operands, each a constant, an env-bridged MIR slot (the prelude reads
 * the leaf there), or a nested node (emitted depth-first into its own
 * temp). `value` is the node's own SSA value — the marking pre-pass
 * names its def as the site's plumbing (the rewrite re-emits the chain
 * from the prelude temp; the body's own copies stay scalar in the
 * tail). */
interface ChainNode {
  op: string;
  lhs: ChainArg;
  rhs: ChainArg;
  value: OirValue;
}

type ChainArg =
  | { kind: "const"; value: number }
  | { kind: "slot"; slot: number }
  | { kind: "node"; node: ChainNode };

/** One candidate loop's full rewrite plan. */
interface OirVecPlan {
  loop: OirLoop;
  /** The original MIR `while` node (the tail, moved whole) and the list
   * the splice splices. */
  mirNode: Extract<IrInstr, { k: "while" }>;
  list: IrInstr[];
  fnName: string;
  /** The counter's MIR slot (the induction's carried row). */
  kSlot: number;
  /** The MIR slot holding the bound at the splice point. */
  endSlot: number;
  /** The bound spelled as the literal itself (a condition-region const the
   * entry env never bridged): the rewrite's main condition spells this
   * value instead of loading `endSlot`. Undefined = load `endSlot`. */
  endConst?: number | undefined;
  /** The counter's compile-time seed. */
  start: number;
  /** Elements per window: 4 (4-byte slots), 2 (8-byte slots), 16 (the
   * byte-packed carriers). */
  step: number;
  flavor: Flavor;
  fam: LaneFam;
  /** The lane op names the body mapped onto (the remark's family). */
  ops: string[];
  shape: "map" | "reduce" | "copy";
  vectors: Map<OirValue, VectorPlan>;
  stores: {
    recvValue: OirValue;
    recvSlot: number;
    viewValue?: OirValue;
    viewSlot?: number;
    value: OirValue;
    span: { start: number; end: number } | undefined;
    carrier: "array" | "bytes";
    /** The fixed-array frame-slot spelling: the store scatters the image
     * back with lane extracts + `groupSet`s at member memberBase + i. */
    fix?: { groupSlot: number; memberBase: number } | undefined;
    base: SiteBase;
  }[];
  /** The runtime window-alignment conjuncts (the dependence law). */
  align: { w: SiteBase; r: SiteBase }[];
  /** THE FIXED-ARRAY WINDOWS: the compile-time trip bound and the row
   * plumbing the rewrite replays. Present only on the fixed-array
   * candidates — the windows spell member reads and scatters over the
   * frame slots (no window calls, no runtime conjuncts), and the carriers
   * the scalar loop refreshed every iteration are re-stored once after the
   * windows so the re-based tail and the reads after the loop see the row
   * the scalar left. */
  fix?: { bound: number; carriers: IrInstr[] } | undefined;
  /** THE COMPUTED BASE's chains, keyed by the structural serialization
   * the sites dedup on — the rewrite materializes one fresh prelude temp
   * per distinct key. */
  computed: Map<string, ComputedChain>;
  minBound: MinBoundEntry[];
  reduce: { accSlot: number; root: OirValue; op: string; wasm: "f32" | "f64" | "i32" | "i64" } | undefined;
}

/**
 * One classified fixed-array dispatch site (THE FIXED-ARRAY WINDOWS). The
 * value-struct frame-slot element access spells one index `switch` per
 * site; the construction spells the MIR `switch` as the multi-way branch
 * term and the legalized body routes the case values through the join's
 * block arguments, so the recognition reads the CASE CHAINS: case k is one
 * block whose member op is the `groupGet` (or `groupSet`) at member
 * `memberBase + k` over the group row, optionally followed by the row's
 * carrier plumbing (storeLocal chains the legalization re-spells per
 * iteration), and every case jumps the same join.
 */
interface FixDispatch {
  kind: "load" | "store";
  /** The cases' common successor — the join block the continuation reads. */
  join: OirBlock;
  /** The receiver row's MIR slot (the frame slots the windows address). */
  groupSlot: number;
  /** Case 0's member; case k rides `memberBase + k`. */
  memberBase: number;
  /** The member word's wasm (the element width the windows speak). */
  wasm: "f32" | "f64" | "i32" | "i64";
  /** A load's result value (the get's own dst — the image's root). */
  elem: OirValue | undefined;
  /** A store's value operand, uniform across the cases. */
  value: OirValue | undefined;
  caseCount: number;
  /** The cases' identical carrier suffix (storeLocal plumbing), in order. */
  suffix: IrInstr[];
  /** The case blocks (the phi routing's edges read them). */
  caseBlocks: OirBlock[];
  /** Each case's member read's own result value (the phi routing's
   * per-case hand-off). */
  caseElems: (OirValue | undefined)[];
  /** The case instrs total (the size budget's count). */
  caseInstrs: number;
}

/** The element flavor a fixed-array member's wasm word speaks. */
function fixFlavorOf(wasm: string): Flavor | undefined {
  return wasm === "f32" ? "f32" : wasm === "f64" ? "f64" : wasm === "i64" ? "i64" : wasm === "i32" ? "i32" : undefined;
}

/**
 * The value a bodyChain join's block argument carries: a param of a join
 * inside the loop's body chain whose EVERY incoming edge hands the same
 * value — the dispatch plumbing routes one value across the case edges.
 */
function uniformArgOnChain(tree: LoopTree, loop: OirLoop, v: OirValue): OirValue | undefined {
  if (v.kind !== "param") return undefined;
  const blk = v.block;
  if (blk === loop.header) return undefined;
  if (!tree.inBodyChain(loop, blk)) return undefined;
  const idx = blk.params.indexOf(v);
  if (idx < 0) return undefined;
  let u: OirValue | undefined = undefined;
  for (const e of blk.edgesIn) {
    const a = e.args[idx];
    if (a === undefined) return undefined;
    if (u === undefined) u = a;
    else if (u !== a) return undefined;
  }
  return u;
}

/** The value behind the dispatch plumbing's routing, chased to its root. */
function chaseUniformOnChain(tree: LoopTree, loop: OirLoop, v: OirValue): OirValue {
  for (let depth = 0; depth < 8; depth++) {
    const u = uniformArgOnChain(tree, loop, v);
    if (u === undefined) return v;
    v = u;
  }
  return v;
}

/**
 * Whether a latch hand-off's def is the dispatch plumbing's copy chain —
 * loadLocal/storeLocal links rooting at a param, a case member op or a
 * constant — never at a computation (the one accumulator owns the only
 * binop hand-off). The fixed-array carriers ride the header through these.
 */
function isCopyChainHandOff(argDef: OirInstr | undefined): boolean {
  let cur = argDef;
  for (let depth = 0; depth < 16; depth++) {
    if (cur === undefined) return true; // a param rides in
    const k = cur.raw.k;
    if (k === "loadLocal" || k === "storeLocal") {
      const src = cur.operands[0];
      if (src === undefined) return false;
      cur = defOf(src);
      continue;
    }
    return k === "groupGet" || k === "groupSet" || k === "const";
  }
  return false;
}

/**
 * THE CHECKED-SLICE GUARD CHAIN: the legalized spelling of a body whose
 * element accesses ride slice views keeps each access's bounds check
 * inline — the unchecked accessor call beside one guard `if` whose exit
 * arm is the runtime's trap and whose fall-through arm is the next body
 * block. The whole chain is one straight-line computation with guard
 * side-exits: no break, no continue, no join, the latch at the end. The
 * walk plans the access calls off their own site pattern, marks the
 * guard computations as plumbing (they stay only in the tail, where the
 * original loop moves whole), and the windows the main loop spells ride
 * the range conjuncts instead — every executed window is in range by its
 * own conjunct, so no window ever reaches a guard the scalar spelling
 * carried. Returns the chain's blocks, or `body shape` — the flat-body
 * law's own legacy text — for a multi-block body the shape cannot name.
 */
function classifyGuardChain(loop: OirLoop): OirBlock[] | string {
  const chain = loop.bodyChain;
  for (let bi = 0; bi < chain.length; bi++) {
    const b = chain[bi]!;
    const t = b.term;
    if (bi === chain.length - 1) {
      // The last block ends at the latch — a jump to the header. A guard
      // arm here would leave the counter's step conditional, so anything
      // but the latch jump refuses.
      if (t === null || t.k !== "jump" || t.edge.succ !== loop.header || t.edge.flow !== "latch") {
        return "body shape";
      }
      continue;
    }
    // The guard block: one `if` whose exit arm is the trap and whose
    // fall-through arm is the next chain block. A multi-block body the
    // shape cannot name is nested control — the flat-body law's own
    // refusal text names it (the same law, the legacy text the record
    // reads on both engines).
    if (t === null || t.k !== "branch" || t.shape !== "if") return "body shape";
    if (t.thenChain.length !== 1 || t.elseChain.length !== 1) return "body shape";
    const trap = t.thenChain[0]!;
    if (trap.term === null || trap.term.k !== "unreachable") return "body shape";
    for (const s of trap.instrs) {
      if (s.raw.k !== "call" || s.raw.func !== "__rho_trap") return "body shape";
    }
    const fall = t.elseChain[0]!;
    const ft = fall.term;
    if (ft === null || ft.k !== "jump" || ft.edge.succ !== chain[bi + 1] || ft.edge.flow !== "fall") {
      return "body shape";
    }
  }
  return chain;
}

/**
 * The instruction defs transitively reachable from `roots` through the
 * def-use edges (the operands' own defs), into `into`. The guard-chain
 * plumbing marking reads it both ways: the defs the branch conditions
 * reach and the defs the planned values reach, the difference being the
 * guards' own computations.
 */
function reachableDefs(roots: OirValue[], into: Set<OirInstr>): void {
  const stack = [...roots];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const v = stack.pop()!;
    if (seen.has(v.id)) continue;
    seen.add(v.id);
    const d = defOf(v);
    if (d === undefined) continue;
    into.add(d);
    for (const o of d.operands) stack.push(o);
  }
}

/* ------------------------------------------------------------------ */
/* The pass                                                            */
/* ------------------------------------------------------------------ */

/** The vectorizer step's conversion split (the census's entry shape, the
 * other substrate passes' own): the functions whose judgment ran on the
 * form, the ones whose conversion declined, and every distinct bail
 * reason with its count — the census law: every reason names itself. */
export interface OirVecCensus {
  /** Functions whose judgment ran on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion declined (the original body kept whole). */
  bailedFuncs: number;
  /** The per-reason bail tally (reason code -> function count). */
  bailReasons: Record<string, number>;
}

/**
 * Vectorize every module function on the substrate. A function whose
 * conversion declines keeps its original body untouched — the pass
 * skips it and the census names the reason; there is no second
 * vectorizer (the fallback retirement). The caller gates on the SIMD
 * tier (an off-tier build is untouched, byte for byte). The returned
 * split is the census's entry for this step.
 */
export function vectorizeOnOir(module: IrModule, report?: VectorizeRemark[]): OirVecCensus {
  const census: OirVecCensus = { oirFuncs: 0, bailedFuncs: 0, bailReasons: {} };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    // The candidate gate (the hoist step's own gate; unroll's candidate
    // shape check is the same move): a body with no `while` cannot give
    // the pass a target. The rewrite zips the MIR while sites against the
    // form's loop tree, and the construction creates loop blocks only at
    // `while` visits — a no-`while` body converts to an empty tree, the
    // zip runs zero iterations, no plan can fire and the body is left
    // untouched — so the conversion this gate skips was provably spent on
    // a no-op, and skipping it is byte-identical. The skipped function was
    // never judged on the form, so it counts nowhere in the split (the
    // same shape the unroll step's candidate gate takes).
    if (!bodyBearsWhile(fn.body)) continue; // no loop: the vectorizer has no target
    let oir: OirFunc;
    try {
      oir = lowerToOir(fn);
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      // The decline law: keep the original body whole and count the
      // reason — never a half-converted shape, never a second walk.
      census.bailReasons[err.reason] = (census.bailReasons[err.reason] ?? 0) + 1;
      census.bailedFuncs++;
      continue;
    }
    vectorizeFuncOnOir(fn, oir, report);
    census.oirFuncs++;
  }
  return census;
}

/** One MIR `while` node with the list it sits in (the splice target). */
interface MirWhileSite {
  list: IrInstr[];
  node: Extract<IrInstr, { k: "while" }>;
}

/** The function's `while` nodes, pre-order (the order the construction
 * visited them, which is the loop tree's creation order). The walk rides
 * an explicit frame stack (the rc.ts WalkFrame pattern the other
 * deep-body walks hold): the recursive spelling overflowed the compiler
 * stack on a 20000-arm match inside a loop — the lowered arms nest one
 * `if` per arm, so the input depth grows with the arm count (the same
 * shape the bounds elision's walk cured). The frame machine visits in
 * exactly the recursive order: each frame consumes its list in sequence,
 * a construct's children push in reverse so the LIFO processes them in
 * source order (a `while`'s condition region before its body). */
function mirWhileSites(instrs: IrInstr[], list: IrInstr[], out: MirWhileSite[]): void {
  const stack: { instrs: IrInstr[]; list: IrInstr[]; i: number }[] = [{ instrs, list, i: 0 }];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    if (fr.i >= fr.instrs.length) {
      stack.pop();
      continue;
    }
    const ins = fr.instrs[fr.i++]!;
    if (ins.k === "while") {
      out.push({ list: fr.list, node: ins });
      stack.push({ instrs: ins.body, list: ins.body, i: 0 });
      stack.push({ instrs: ins.condInstrs, list: ins.condInstrs, i: 0 });
    } else if (ins.k === "if") {
      stack.push({ instrs: ins.else, list: ins.else, i: 0 });
      stack.push({ instrs: ins.then, list: ins.then, i: 0 });
    } else if (ins.k === "switch") {
      for (let c = ins.cases.length - 1; c >= 0; c--) {
        const cs = ins.cases[c]!;
        stack.push({ instrs: cs.body, list: cs.body, i: 0 });
      }
      stack.push({ instrs: ins.fallback, list: ins.fallback, i: 0 });
    } else if (ins.k === "blockScope") {
      stack.push({ instrs: ins.body, list: ins.body, i: 0 });
    }
  }
}

function vectorizeFuncOnOir(fn: IrFunc, oir: OirFunc, report: VectorizeRemark[] | undefined): void {
  const tree = loopTreeOf(oir);
  const sites: MirWhileSite[] = [];
  mirWhileSites(fn.body, fn.body, sites);
  // The tree's loops are in block-creation order, which is the same
  // pre-order the construction visits the `while` nodes in (it creates a
  // loop's blocks at the visit). A defensive count check keeps the zip
  // honest; on a mismatch (unreachable while the two orders agree) the
  // function's body stays untouched rather than mis-spliced — the loop
  // walk below would read past the sites list, so the early return is
  // the safe direction.
  if (sites.length !== tree.loops.length) {
    return;
  }
  const plans: OirVecPlan[] = [];
  for (let i = 0; i < tree.loops.length; i++) {
    const loop = tree.loops[i]!;
    const site = sites[i]!;
    const plan = recognize(fn, oir, tree, loop, site.node, site.list, fn.name, report);
    if (plan !== undefined) plans.push(plan);
  }
  // One walk collects every candidate's plan; the rewrites then apply by
  // node identity (positions re-found per rewrite), so a rewrite's own
  // fresh nodes are never re-recognized.
  let applied = 0;
  for (const plan of plans) {
    if (applied >= MAX_VECTORIZES_PER_FUNC) {
      if (report !== undefined) {
        report.push({ fn: plan.fnName, span: loopSpan(plan.mirNode), vectorized: false, reason: "family budget" });
      }
      continue;
    }
    const pos = plan.list.indexOf(plan.mirNode);
    if (pos < 0) continue; // unreachable: loops never leave their list
    const emitted = emitRewrite(fn, plan);
    // The emission bail — emitRewrite handing the original loop back
    // alone — is unreachable today (the walk plans every image before the
    // rewrite spells them), but the record stays honest if it ever fires:
    // a bailed loop stays scalar, its remark names the bail, and the plan
    // consumes no budget slot. The discriminator is exact: every success
    // path returns at least one FRESH while node (the main loop or the
    // re-based tail), so a lone list holding the original node is the
    // bail and nothing else.
    if (emitted.length === 1 && emitted[0] === plan.mirNode) {
      if (report !== undefined) {
        report.push({ fn: plan.fnName, span: loopSpan(plan.mirNode), vectorized: false, reason: "emission bail" });
      }
      continue;
    }
    plan.list.splice(pos, 1, ...emitted);
    applied++;
    if (report !== undefined) {
      report.push({
        fn: plan.fnName,
        span: loopSpan(plan.mirNode),
        vectorized: true,
        width: plan.step,
        family: plan.ops.length > 0 ? `${plan.fam} ${plan.ops.join(",")}` : plan.fam,
        shape: plan.shape,
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* The substrate queries (the legality half)                           */
/* ------------------------------------------------------------------ */

/** The value's def, when it is an instruction. */
function defOf(v: OirValue): OirInstr | undefined {
  return v.kind === "instr" ? v.instr : undefined;
}

/** The local-table row a value's MIR spelling reads: a block argument's
 * row is the carried slot's (its own fresh slot gains its table row only
 * at legalization); every other value's row is its own slot's. */
function rowOf(fn: IrFunc, v: OirValue): IrLocal | undefined {
  return fn.locals[v.carriedSlot ?? v.slot];
}

/**
 * The i32 constant a constant-producing value spells. The substrate's
 * scalar plumbing is dissolved, so a constant IS its `const` def — no
 * write-once chase exists to re-derive.
 */
function numericOf(v: OirValue): number | undefined {
  const def = defOf(v);
  if (def === undefined) return undefined;
  const raw = def.raw;
  if (raw.k === "const" && raw.wasm === "i32") {
    const n = Number(raw.value);
    return Number.isInteger(n) ? n : undefined;
  }
  return undefined;
}

interface RecognizeCtx {
  fn: IrFunc;
  oir: OirFunc;
  tree: LoopTree;
  loop: OirLoop;
  /** The MIR slot that holds `v` at the splice point (the env bridge). */
  slotAtLoop(v: OirValue): number | undefined;
  /** Whether `v` is stable through the loop: defined outside the loop's
   * frame, dominating the header (or a function/enclosing parameter). */
  stableThroughLoop(v: OirValue): boolean;
  /** The value's storage birth, when statically known. */
  storageRoot(v: OirValue): OirInstr | undefined;
  /** THE COMPUTED BASE's admission: the write-once pure i32 chain the
   * body spells under an access index, whose leaves are loop-stable —
   * undefined unless the chain qualifies. */
  computedBaseOf(v: OirValue): ComputedChain | undefined;
}

/**
 * The value's storage birth: the allocation the value names, chased
 * through the copy plumbing. `alloc*` and the fresh-object constructors
 * (the fill/new families) are unique births — two different sites never
 * name the same object. A parameter, a call result of any other kind, or
 * anything else answers undefined (may alias).
 */
function storageRootOf(v: OirValue, depth = 0): OirInstr | undefined {
  if (depth > 16) return undefined;
  if (v.kind !== "instr") return undefined; // a parameter's birth is never named
  const def = v.instr;
  if (def === undefined) return undefined;
  switch (def.raw.k) {
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "enumInit":
    case "groupInit":
      return def;
    case "call": {
      // The fresh-object constructors: each call site allocates. (The
      // rewrites never common a call — only the declared-pure ops
      // common — so two sites are two objects.)
      if (
        /^rho_array_fill_val/.test(def.raw.func) ||
        /^rho_array_new/.test(def.raw.func) ||
        /^rho_bytes_new/.test(def.raw.func) ||
        def.raw.func === "__rho_bytes_fill_new"
      ) {
        return def;
      }
      return undefined;
    }
    case "loadLocal":
    case "dup": {
      // Copy plumbing: the copy names the source's object.
      const src = def.operands[0];
      return src !== undefined ? storageRootOf(src, depth + 1) : undefined;
    }
    case "declareLocal": {
      // A heap row's declaration copies the reference: same object.
      if (def.operands.length === 0) return undefined;
      const src = def.operands[0];
      return src !== undefined ? storageRootOf(src, depth + 1) : undefined;
    }
    default:
      return undefined;
  }
}

/** False only when both values' births are statically known and differ. */
function noAlias(a: OirValue, b: OirValue, ctx: RecognizeCtx): boolean {
  const ra = ctx.storageRoot(a);
  if (ra === undefined) return false;
  const rb = ctx.storageRoot(b);
  if (rb === undefined) return false;
  return ra !== rb;
}

/**
 * The index's affine decomposition over the loop's induction:
 * `index = coef * counter + (const | local | 0)`. Undefined = not
 * affine over the form the offset law reads (a second induction, an
 * index whose one side is not a dominating invariant).
 */
type IndexForm = { coef: number; constBase?: number; localValue?: OirValue };

function indexFormOf(v: OirValue, counter: OirValue, depth = 0): IndexForm | undefined {
  if (depth > 8) return undefined;
  if (v === counter) return { coef: 1 };
  const def = defOf(v);
  if (def === undefined) {
    // A parameter or a carried value read directly: a lone base.
    return { coef: 0, localValue: v };
  }
  const raw = def.raw;
  if (raw.k === "const" && raw.wasm === "i32") {
    const n = Number(raw.value);
    if (!Number.isInteger(n)) return undefined;
    return { coef: 0, constBase: n };
  }
  if (raw.k === "binop" && (raw.wasm === "i32" || raw.wasm === "i64")) {
    const a = def.operands[0];
    const b = def.operands[1];
    if (a === undefined || b === undefined) return undefined;
    const fa = indexFormOf(a, counter, depth + 1);
    const fb = indexFormOf(b, counter, depth + 1);
    if (fa === undefined || fb === undefined) return undefined;
    if (raw.op === "add") {
      if (fa.localValue !== undefined && fb.localValue !== undefined) return undefined;
      return {
        coef: fa.coef + fb.coef,
        ...(fa.constBase !== undefined || fb.constBase !== undefined
          ? { constBase: (fa.constBase ?? 0) + (fb.constBase ?? 0) }
          : {}),
        ...(fa.localValue !== undefined
          ? { localValue: fa.localValue }
          : fb.localValue !== undefined
            ? { localValue: fb.localValue }
            : {}),
      };
    }
    if (raw.op === "sub") {
      if (fb.localValue !== undefined) return undefined; // local minus local: not a base form
      return {
        coef: fa.coef - fb.coef,
        ...(fa.constBase !== undefined || fb.constBase !== undefined
          ? { constBase: (fa.constBase ?? 0) - (fb.constBase ?? 0) }
          : {}),
        ...(fa.localValue !== undefined ? { localValue: fa.localValue } : {}),
      };
    }
  }
  // Any other def (a dominating computed value): a lone base candidate —
  // the caller checks the invariance law and names the refusal.
  return { coef: 0, localValue: v };
}

/** The base one site's index rides, with the offset law's refusals. */
function siteBaseOf(form: IndexForm, ctx: RecognizeCtx): { base: SiteBase; reason?: undefined } | { base?: undefined; reason: string } {
  if (form.coef !== 1) {
    // A constant index or a counter multiple: not the unit-stride walk.
    return { reason: "access index is not the counter" };
  }
  if (form.localValue === undefined) {
    const base = form.constBase ?? 0;
    if (base < 0) return { reason: "negative constant offset" };
    if (base === 0) return { base: { kind: "exact" } };
    return { base: { kind: "const", value: base } };
  }
  const base = form.localValue;
  if (!ctx.stableThroughLoop(base)) {
    // THE COMPUTED BASE: a chain the body spells inline admits when its
    // every leaf is loop-stable — the rewrite hoists it; anything else
    // written in the subtree stays refused (a base that changes per
    // iteration has no hoisted value).
    const chain = ctx.computedBaseOf(base);
    if (chain === undefined) return { reason: "offset base is not invariant" };
    return { base: { kind: "computed", value: base, key: chain.key } };
  }
  const l = rowOf(ctx.fn, base);
  if (l === undefined || l.heap || l.wasm !== "i32") return { reason: "offset base is not invariant" };
  const slot = ctx.slotAtLoop(base);
  if (slot === undefined) return { reason: "offset base is not invariant" };
  return { base: { kind: "local", value: base, slot } };
}

/** The heap-element law on the OIR form: a recognized element site whose
 * heap flag (a trailing const operand) must be absent or the constant 0
 * — a non-zero flag names reference elements the window cannot move
 * (the scalar twin owns and releases each element; the window moves four
 * reference words with no RC traffic). */
function heapElementFreeOir(call: OirInstr): boolean {
  const raw = call.raw;
  if (raw.k !== "call") return true;
  const flagIdx = /^rho_array_set/.test(raw.func) ? 3 : /^rho_array_get/.test(raw.func) ? 2 : -1;
  if (flagIdx < 0) return true; // the bytes accessors carry no flag
  const flag = call.operands[flagIdx];
  if (flag === undefined) return true;
  return numericOf(flag) === 0;
}

/** One recognized plain memory site (the dependence pairs read them). */
interface MemSite {
  call: OirInstr;
  flavor: Flavor;
  carrier: "array" | "bytes";
  recvValue: OirValue;
  recvSlot: number;
  base: SiteBase;
}

function recognize(
  fn: IrFunc,
  oir: OirFunc,
  tree: LoopTree,
  loop: OirLoop,
  mirNode: Extract<IrInstr, { k: "while" }>,
  list: IrInstr[],
  fnName: string,
  report: VectorizeRemark[] | undefined,
): OirVecPlan | undefined {
  /** Record a refusal's reason (on request) and stay scalar. One loop's
   * first refusal is its record — never a double report. */
  let failed = false;
  const fail = (reason: string): undefined => {
    if (report !== undefined && !failed) {
      failed = true;
      report.push({ fn: fnName, span: loopSpan(mirNode), vectorized: false, reason });
    }
    return undefined;
  };

  // -- the env bridge: the MIR slot holding a value at the splice point.
  const env = loop.enterEdge.env;
  const slotAtLoop = (v: OirValue, depth = 0): number | undefined => {
    if (depth > 16) return undefined;
    if (env.get(v.slot) === v) return v.slot;
    // Heap-copy plumbing: the copy names its source's row.
    const def = defOf(v);
    if (def !== undefined && def.raw.k === "loadLocal") {
      const src = def.operands[0];
      if (src !== undefined) return slotAtLoop(src, depth + 1);
    }
    // The fallback: the first-defined slot holding v — the env's own
    // reverse index (form.ts's firstSlotOfValue), which names the one slot
    // the per-miss whole-environment scan named, from one linear walk
    // per env node instead of a scan per lookup.
    return env.firstSlotOfValue(v);
  };

  // -- stability: defined outside the loop's frame, dominating the
  //    header (a function or enclosing-loop parameter rides its row). A
  //    param of a block inside this loop's own body chain is a JOIN
  //    argument — a per-iteration value the loop's entry never held.
  const stableThroughLoop = (v: OirValue): boolean => {
    if (v.kind === "param") return v.block !== loop.header && !tree.inBodyChain(loop, v.block);
    if (v.kind === "undef") return false;
    const def = defOf(v);
    if (def === undefined) {
      // A function parameter (the construction seeds it as a def-less
      // instruction value in the entry block): the entry dominates every
      // header, and the operand's own identity proves the row is not
      // carried by THIS loop (a body write would have made the reads
      // name this loop's own header argument instead).
      return true;
    }
    const b = def.block;
    if (tree.inConditionRegion(loop, b) || tree.inBodyFrame(loop, b)) return false;
    return dominates(oir, b, loop.header);
  };

  const ctx: RecognizeCtx = { fn, oir, tree, loop, slotAtLoop, stableThroughLoop, storageRoot: storageRootOf, computedBaseOf };

  /** The view a slice-word read names: the word's receiver chased through
   * the reference-copy plumbing (the legalized spelling reloads the view
   * row per access block — a loadLocal whose source is the loop-stable
   * view value). The copy names the source's row, so the stability and
   * slot laws read the root. */
  const chaseViewCopy = (v: OirValue, depth = 0): OirValue => {
    if (depth > 16) return v;
    const def = defOf(v);
    if (def !== undefined && def.raw.k === "loadLocal") {
      const src = def.operands[0];
      if (src !== undefined) return chaseViewCopy(src, depth + 1);
    }
    return v;
  };

  // -- THE COMPUTED BASE's admission: an offset base the body spells
  //    inline (`i * n` under `a[i * n + t]` — the reduction walks'
  //    addressing) admits as a write-once pure i32 binop chain whose
  //    leaves are all loop-stable (a parameter, an enclosing value, a
  //    constant), no division or remainder (trap parity: a chain's trap
  //    must stay per-iteration), no overflow-stamped op (the debug
  //    check stays with the loop). Exactness: every leaf reads the same
  //    value at the prelude as it would inside the loop — nothing in the
  //    subtree writes it (the stability law) — so the recomputed base is
  //    the scalar's own, bit for bit. Distinct chains dedup by
  //    structure across sites; the plan carries one chain per distinct
  //    key and the rewrite materializes it into one fresh prelude temp
  //    that every naming site's windows read.
  const computedChains = new Map<string, ComputedChain>();
  const chainKeyOf = (n: ChainNode): string =>
    `(${n.op} ${chainArgKeyOf(n.lhs)} ${chainArgKeyOf(n.rhs)})`;
  function chainArgKeyOf(a: ChainArg): string {
    if (a.kind === "const") return `c${a.value}`;
    if (a.kind === "slot") return `s${a.slot}`;
    return chainKeyOf(a.node);
  }
  function buildChainArg(a: OirValue | undefined, depth: number): ChainArg | undefined {
    if (a === undefined) return undefined;
    const c = numericOf(a);
    if (c !== undefined) return { kind: "const", value: c };
    if (stableThroughLoop(a)) {
      const l = rowOf(fn, a);
      if (l === undefined || l.heap || l.wasm !== "i32") return undefined;
      const slot = slotAtLoop(a);
      if (slot === undefined) return undefined;
      return { kind: "slot", slot };
    }
    const nested = buildChain(a, depth + 1);
    return nested === undefined ? undefined : { kind: "node", node: nested };
  }
  function buildChain(v: OirValue, depth: number): ChainNode | undefined {
    if (depth > 4) return undefined;
    const def = defOf(v);
    if (def === undefined) return undefined;
    const raw = def.raw;
    if (raw.k !== "binop" || raw.wasm !== "i32") return undefined;
    if (!tree.inBodyFrame(loop, def.block)) return undefined;
    if (raw.op === "div" || raw.op === "rem") return undefined; // trap parity
    if (isOverflowCheckedBinop(raw)) return undefined; // the stamped check stays with the loop
    const lhs = buildChainArg(def.operands[0], depth);
    if (lhs === undefined) return undefined;
    const rhs = buildChainArg(def.operands[1], depth);
    if (rhs === undefined) return undefined;
    return { op: raw.op, lhs, rhs, value: v };
  }
  function computedBaseOf(v: OirValue): ComputedChain | undefined {
    const root = buildChain(v, 0);
    if (root === undefined) return undefined;
    const key = chainKeyOf(root);
    const hit = computedChains.get(key);
    if (hit !== undefined) return hit;
    const chain: ComputedChain = { key, root };
    computedChains.set(key, chain);
    return chain;
  }
  /** The chain's node defs join the site's plumbing set (the rewrite
   * re-emits the chain from the prelude temp; the body's own copies are
   * never planned as window ops). */
  function markChainDefs(node: ChainNode): void {
    const def = defOf(node.value);
    if (def !== undefined) plumbing.add(def);
    if (node.lhs.kind === "node") markChainDefs(node.lhs.node);
    if (node.rhs.kind === "node") markChainDefs(node.rhs.node);
  }

  // -- the counting law (from the loop tree, not a cond spelling). -----
  if (loop.latchEdges.length !== 1 || loop.latchEdges[0]!.flow !== "latch") return fail("not a counting loop");
  if (loop.brkEdges.length > 0) return fail("body shape"); // an early exit leaves the map shape
  const latch = loop.latchEdges[0]!;
  const term = loop.branch.term;
  if (term === null || term.k !== "branch" || term.shape !== "while") return fail("not a counting loop");
  const condDef = defOf(term.cond);
  if (condDef === undefined || condDef.raw.k !== "binop") return fail("not a counting loop");
  const cmp = condDef.raw;
  if (cmp.wasm !== "i32" || (cmp.op !== "lt" && cmp.op !== "gt")) return fail("not a counting loop");
  const lhs = condDef.operands[0];
  const rhs = condDef.operands[1];
  if (lhs === undefined || rhs === undefined) return fail("not a counting loop");
  const counter = cmp.op === "lt" ? lhs : rhs;
  const boundValue = cmp.op === "lt" ? rhs : lhs;
  if (counter.kind !== "param" || counter.block !== loop.header) return fail("not a counting loop");
  // The step: the one latch hands the counter `counter + 1`.
  const counterIdx = loop.header.params.indexOf(counter);
  if (counterIdx < 0) return fail("not a counting loop"); // unreachable
  const stepArg = latch.args[counterIdx];
  if (stepArg === undefined) return fail("not a counting loop");
  const stepDef = defOf(stepArg);
  if (stepDef === undefined || stepDef.raw.k !== "binop" || stepDef.raw.op !== "add" || stepDef.raw.wasm !== "i32") {
    return fail("step is not +1");
  }
  const stepOther = stepDef.operands[0] === counter ? stepDef.operands[1] : stepDef.operands[1] === counter ? stepDef.operands[0] : undefined;
  if (stepOther === undefined || numericOf(stepOther) !== 1) return fail("step is not +1");
  // The seed: the enter edge's hand-off, an i32 constant, and the
  // counter's own row holds it at the loop.
  const seedArg = loop.enterEdge.args[counterIdx];
  if (seedArg === undefined) return fail("counter start is not a constant");
  const seed = numericOf(seedArg);
  if (seed === undefined || seed < 0 || seed >= NUM_LIMIT) return fail("counter start is not a constant");
  const kSlot = counter.carriedSlot!;
  if (env.get(kSlot) !== seedArg) return fail("counter start is not a constant");

  // -- THE FIXED-ARRAY WINDOWS: the dispatch classification. The value-
  //    struct frame-slot element access spells one index `switch` per
  //    site; the re-spelled body carries the dispatch as the multi-way
  //    branch term and routes the case values through the join's block
  //    arguments, so the recognition reads the case chains' own structure
  //    — the member arithmetic and the receiver row's shape — never a
  //    name list.
  const fixDispatches: FixDispatch[] = [];
  const dispatchByTerm = new Map<OirTerm, FixDispatch>();
  let sawForeignSwitch = false;
  /** The row a dispatch case's member op reads or writes: the env-bridged
   * slot when the row's value is the loop entry's, the carried slot when
   * the row rides the loop (a body the dispatch writes carries its row as
   * a block argument whose `carriedSlot` IS the row local the windows and
   * the re-based tail both spell). */
  const fixRowSlotOf = (v: OirValue): number | undefined => {
    const direct = slotAtLoop(v);
    if (direct !== undefined) return direct;
    if (v.kind === "param") return v.carriedSlot ?? v.slot;
    return undefined;
  };
  const classifyFixSwitch = (t: Extract<OirTerm, { k: "branch"; shape: "switch" }>): FixDispatch | string => {
    if (t.caseChains.length === 0) return "body shape";
    let kind: "load" | "store" | undefined;
    let groupSlot = -1;
    let memberBase = -1;
    let wasm: string | undefined;
    let elem: OirValue | undefined;
    let value: OirValue | undefined;
    let join: OirBlock | undefined;
    let suffix: IrInstr[] | undefined;
    const caseBlocks: OirBlock[] = [];
    const caseElems: (OirValue | undefined)[] = [];
    let caseInstrs = 0;
    for (let ci = 0; ci < t.caseChains.length; ci++) {
      const chain = t.caseChains[ci]!;
      if (chain.length !== 1) return "body shape"; // nested control in an arm
      const cb = chain[0]!;
      const jt = cb.term;
      if (jt === null || jt.k !== "jump") return "body shape";
      if (join === undefined) join = jt.edge.succ;
      else if (jt.edge.succ !== join) return "body shape"; // the arms must meet one join
      caseBlocks.push(cb);
      // Split the case: the one member op, then the row's storeLocal
      // plumbing (the legalization's carrier chain — identical across the
      // cases, replayed by the rewrite).
      let op: OirInstr | undefined;
      const suf: IrInstr[] = [];
      for (const s of cb.instrs) {
        if (op === undefined && (s.raw.k === "groupGet" || s.raw.k === "groupSet")) {
          op = s;
          continue;
        }
        if (s.raw.k !== "storeLocal") return "body shape"; // a compound element: stays scalar
        suf.push(s.raw);
      }
      if (op === undefined) return "body shape";
      const raw = op.raw;
      caseInstrs += cb.instrs.length;
      caseElems.push(op.dst ?? undefined);
      if (raw.k === "groupGet") {
        if (kind === undefined) kind = "load";
        else if (kind !== "load") return "body shape";
        if (raw.dstMember !== undefined) return "body shape";
        if (elem === undefined) {
          elem = op.dst ?? undefined;
          const gSlot = fixRowSlotOf(op.operands[0]!);
          if (gSlot === undefined) return "body shape";
          groupSlot = gSlot;
          memberBase = raw.member - ci;
          wasm = raw.wasm;
        } else {
          const gSlot = fixRowSlotOf(op.operands[0]!);
          if (gSlot !== groupSlot || raw.member !== memberBase + ci || raw.wasm !== wasm) return "body shape";
        }
      } else if (raw.k === "groupSet") {
        if (kind === undefined) kind = "store";
        else if (kind !== "store") return "body shape";
        if (groupSlot < 0) {
          groupSlot = raw.dst;
          memberBase = raw.member - ci;
          value = op.operands[0] ?? undefined;
          wasm = raw.wasm;
        } else if (raw.dst !== groupSlot || raw.member !== memberBase + ci || op.operands[0] !== value || raw.wasm !== wasm) {
          return "body shape";
        }
      } else {
        return "body shape";
      }
      // The cases must spell identical plumbing (the replay takes the
      // first case's suffix as every iteration's).
      const sufKey = (r: IrInstr): string => (r.k === "storeLocal" ? `${r.dst}:${r.src}:${r.wasm}` : "?");
      if (suffix === undefined) suffix = suf;
      else if (suf.length !== suffix.length || suf.some((s, i) => sufKey(s) !== sufKey(suffix![i]!))) {
        return "body shape";
      }
    }
    // The receiver: a non-heap group row (the frame slots a widening can
    // address member-wise; a heap row is a pointer, never this shape).
    const rl = fn.locals[groupSlot];
    if (rl === undefined || rl.heap || rl.type.kind !== "struct") return "body shape";
    // A non-scalar member word has no lane word for the assembly to speak.
    const fl = fixFlavorOf(wasm!);
    if (fl === undefined) return "fix element";
    return {
      kind: kind!,
      join: join!,
      groupSlot,
      memberBase,
      wasm: wasm as "f32" | "f64" | "i32" | "i64",
      elem,
      value,
      caseCount: t.caseChains.length,
      suffix: suffix!,
      caseBlocks,
      caseElems,
      caseInstrs,
    };
  };
  for (const b of loop.bodyChain) {
    const t = b.term;
    if (t === null || t.k !== "branch" || t.shape !== "switch") continue;
    const condForm = indexFormOf(t.cond, counter);
    const counterCond =
      condForm !== undefined &&
      condForm.coef === 1 &&
      condForm.constBase === undefined &&
      condForm.localValue === undefined;
    if (t.base !== 0 || !counterCond) {
      sawForeignSwitch = true; // a match lowering or a shifted dispatch: never the fix shape
      continue;
    }
    const cls = classifyFixSwitch(t);
    if (typeof cls === "string") return fail(cls);
    fixDispatches.push(cls);
    dispatchByTerm.set(t, cls);
  }
  const sawFixSite = fixDispatches.length > 0;
  if (sawFixSite) {
    // The alias law in body order: a load dispatch after a store dispatch
    // reads what the same iteration wrote — the same law the plain sites
    // keep.
    let sawFixSet = false;
    for (const d of fixDispatches) {
      if (d.kind === "store") sawFixSet = true;
      else if (sawFixSet) return fail("alias");
    }
    if (sawForeignSwitch) return fail("body shape"); // a dispatch site beside other control
  }
  // The flat-body law for the memory-window candidates: nested control is
  // not a flat body (the dispatch scan above names the fixed-array shape's
  // own multi-block chains; the guard-chain classification below names the
  // checked-slice spelling's own; anything else stays scalar).
  let guardChain: OirBlock[] | undefined;
  if (!sawFixSite) {
    if (loop.bodyChain.length > 1) {
      const cls = classifyGuardChain(loop);
      if (typeof cls === "string") return fail(cls);
      guardChain = cls;
    } else if (loop.bodyChain.length !== 1) {
      return fail("body shape"); // unreachable: a chain is never empty
    }
  }

  // -- the bound: on the fixed-array candidates the compile-time trip
  //    count the dispatch windows measure (the receivers' lengths live in
  //    their types; there is no runtime length proof for this shape to
  //    take); on every other candidate, stable through the loop, then one
  //    of the three laws.
  let fixBound: number | undefined;
  if (sawFixSite) {
    const asConst = numericOf(boundValue);
    if (asConst === undefined || asConst < 0 || asConst >= NUM_LIMIT) return fail("body shape");
    fixBound = asConst;
  }
  const boundDef = defOf(boundValue);
  let x: OirValue | undefined; // the bound's own receiver (a length read's / the bound view)
  let xRoot: OirInstr | undefined;
  let boundIsLen = false;
  let boundOverBytes = false;
  let sliceViewValue: OirValue | undefined;
  let sliceViewSlot: number | undefined;
  let boundSlot: number | undefined;
  /** The bound spelled as the literal itself (a condition-region const the
   * env never bridged): the rewrite spells this value into its own main
   * condition instead of loading a slot the original cond region owns. */
  let endConst: number | undefined;
  if (!sawFixSite) {
    // A literal bound is stable by value wherever the construction spelled
    // it — the condition region re-evaluates the same literal every
    // iteration, and no rebind is even expressible. Any other bound def
    // must dominate the loop the old way.
    if (!stableThroughLoop(boundValue) && numericOf(boundValue) === undefined) return fail("bound is not a length");
    if (boundDef !== undefined && boundDef.raw.k === "call" && boundDef.raw.args.length === 1) {
      const lenName = /^rho_(array|bytes)_len(_unchecked)?(_b|_borrow)?$/.exec(boundDef.raw.func);
      if (lenName !== null) {
        const recv = boundDef.operands[0]!;
        const l = rowOf(fn, recv);
        if (l === undefined || !l.heap || l.wasm !== "i32") return fail("bound receiver is unstable");
        if (!stableThroughLoop(recv)) return fail("bound receiver is unstable");
        // The length's stability from the read to the loop: the call-free
        // region — no call and no store through a possibly-aliasing
        // reference between the len call and the loop's own condition.
        const firstCond = loop.header.instrs.find((s) => !s.dead);
        if (firstCond !== undefined && !callFreeBetweenOnForm(oir, boundDef, firstCond)) return fail("bounds");
        x = recv;
        xRoot = ctx.storageRoot(recv);
        boundIsLen = true;
        boundOverBytes = lenName[1] === "bytes";
      }
    }
    if (!boundIsLen && boundDef !== undefined && boundDef.raw.k === "groupGet" && boundDef.raw.member === 2 && boundDef.raw.wasm === "i32") {
      // The slice-window bound: the view's own len word (read off the
      // reference the block reloaded — the copy chase names the root).
      const view = chaseViewCopy(boundDef.operands[0]!);
      const l = rowOf(fn, view);
      if (l === undefined || l.heap || l.wasm !== "i32") return fail("bound receiver is unstable");
      if (!stableThroughLoop(view)) return fail("bound receiver is unstable");
      const vSlot = slotAtLoop(view);
      if (vSlot === undefined) return fail("bound receiver is unstable");
      sliceViewValue = view;
      sliceViewSlot = vSlot;
      x = view;
      xRoot = undefined;
    }
    boundSlot = slotAtLoop(boundValue);
    if (!boundIsLen && sliceViewValue === undefined) {
      // The parameter-bound law: the bound is only a trip count. A const
      // bound must sit in the numeric headroom; any other stable value
      // rides as-is (the tail keeps the original condition, so a trip the
      // conjuncts cut short traps exactly where the scalar traps). A const
      // the env never bridged (the condition region's own spelling) rides
      // as the literal the rewrite spells.
      const asConst = numericOf(boundValue);
      if (asConst !== undefined && (asConst < 0 || asConst >= NUM_LIMIT)) return fail("bound is not a length");
      if (boundSlot === undefined) {
        if (asConst === undefined) return fail("bound is not a length");
        endConst = asConst;
      }
    }
    if (boundSlot === undefined) {
      if (endConst === undefined) return fail("bound is not a length");
      boundSlot = kSlot; // the placeholder the literal replaces in the rewrite
    }
  } else {
    boundSlot = kSlot; // unused on the fixed-array windows (no runtime bound read)
  }

  // -- the flat body's carried values: the counter's step and, under the
  //    reduction widening, the one accumulator. Every OTHER header
  //    argument's latch hand-off must be the identity (unchanged).
  let reduce:
    | { accSlot: number; root: OirValue; op: string; wasm: "f32" | "f64" | "i32" | "i64" }
    | undefined;
  for (const p of loop.header.params) {
    if (p === counter) continue;
    const idx = loop.header.params.indexOf(p);
    const arg = latch.args[idx];
    if (arg === undefined) return fail("body shape");
    if (arg === p) continue; // unchanged across the iteration
    const argDef = defOf(arg);
    if (sawFixSite && isCopyChainHandOff(argDef)) {
      // THE FIXED-ARRAY CARRIERS: the dispatch plumbing's row copies ride
      // the header as block arguments (the legalization re-spelled the
      // lowerer's write-once temps into the loop's carried rows). The
      // rewrite replays their stores after the windows, so the header
      // carrier itself needs no hand-off law — any copy-chain hand-off
      // admits.
      continue;
    }
    if (argDef === undefined || argDef.raw.k !== "binop") return fail("body shape");
    const bin = argDef.raw;
    const lhsIsAcc = argDef.operands[0] === p;
    const rhsIsAcc = argDef.operands[1] === p;
    if (lhsIsAcc === rhsIsAcc) return fail("body shape"); // not the one-side accumulate shape
    if (isOverflowCheckedBinop(bin)) return fail("trap parity");
    if (bin.op === "div" || bin.op === "rem") {
      if (bin.wasm === "i32" || bin.wasm === "i64") return fail("integer division");
      return fail("unsupported op");
    }
    if (REDUCIBLE.get(bin.op)?.has(bin.wasm) !== true) return fail("unsupported op");
    if (p.heap || (bin.wasm !== "f32" && bin.wasm !== "f64" && bin.wasm !== "i32" && bin.wasm !== "i64")) {
      return fail("body shape");
    }
    const row = rowOf(fn, p);
    if (row === undefined || row.wasm !== bin.wasm) return fail("body shape");
    if (reduce !== undefined) return fail("body shape"); // one accumulator
    reduce = { accSlot: p.carriedSlot!, root: lhsIsAcc ? argDef.operands[1]! : argDef.operands[0]!, op: bin.op, wasm: bin.wasm };
  }
  if (reduce !== undefined) {
    // The root normalizes through the dispatch plumbing's param routing
    // (the join arguments carry the same value the case op defined).
    reduce.root = chaseUniformOnChain(tree, loop, reduce.root);
  }

  // -- the body walk. ---------------------------------------------------
  const bodyBlock = loop.bodyChain[0]!;
  if (sawFixSite) {
    // The same budget the memory-window candidates keep: the rewrite
    // spells the windows fresh and moves the original loop whole as the
    // tail, so the count is the chain's own instructions (a dispatch is
    // the ONE term the construction spells it as — its case bodies ride
    // the member reads the windows replace, never re-emitted).
    let fixInstrs = 0;
    for (const b of loop.bodyChain) {
      fixInstrs += b.instrs.length + (b.term !== null && b.term.k === "branch" && b.term.shape === "switch" ? 1 : 0);
    }
    if (fixInstrs + 1 > MAX_BODY) return fail("size budget");
  } else if (guardChain !== undefined) {
    // The rewrite spells the windows fresh and moves the original loop
    // (guard blocks included) whole as the tail — the chain's own
    // instruction count is the measure, as the fixed-array path's is.
    let chainInstrs = 0;
    for (const b of loop.bodyChain) chainInstrs += b.instrs.length;
    if (chainInstrs + 1 > MAX_BODY) return fail("size budget");
  } else {
    if (bodyBlock.instrs.length + 1 > MAX_BODY) return fail("size budget"); // the rewrite duplicates the body
  }

  // The consumed set: every value some surviving instruction reads, plus
  // the latch hand-offs' own operands (the step, the accumulator's root).
  const used = new Set<OirValue>();
  const usedSrc = sawFixSite || guardChain !== undefined ? loop.bodyChain : [bodyBlock];
  for (const b of usedSrc) {
    for (const s of b.instrs) {
      for (const o of s.operands) used.add(o);
    }
  }
  for (const a of latch.args) {
    const d = defOf(a);
    if (d !== undefined) for (const o of d.operands) used.add(o);
  }
  // THE FIXED-ARRAY DISPATCH CASES: the case blocks sit beside the body
  // chain (the loop tree keeps them out of it), so their reads never reach
  // the consumed set above — a store case's set names the op the windows
  // spell, and an op the cases read is exactly as consumed as one the flat
  // body reads. Every case's own operands count.
  for (const d of fixDispatches) {
    for (const cb of d.caseBlocks) {
      for (const s of cb.instrs) {
        for (const o of s.operands) used.add(o);
      }
    }
  }

  const vectors = new Map<OirValue, VectorPlan>();
  const stores: OirVecPlan["stores"] = [];
  const opsSeen = new Set<string>();
  let famSeen: LaneFam | undefined = undefined;
  let sawSet = false;
  /** The slice sites' plumbing and the sites' index binops: marked
   * before the walk, skipped by it (the rewrite re-emits them). */
  const plumbing = new Set<OirInstr>();
  const plainSites: MemSite[] = [];
  /** The slice-window sites (the dependence pairs read them beside the
   * plain sites — a view site's phase is its own start word). */
  const sliceSites: MemSite[] = [];

  /** The window image plan of one scalar operand value: a planned
   * load/op, a constant splat, or an invariant scalar splat. */
  const operandPlanOf = (operand: OirValue, flavor: Flavor, fam: LaneFam): OirValue | undefined => {
    // The dispatch plumbing's param routing: a bodyChain join argument
    // carried uniformly IS the value the cases handed (the fixed-array
    // shapes route every member read and computed value this way).
    const v = chaseUniformOnChain(tree, loop, operand);
    if (vectors.has(v)) return v;
    if (v.kind === "undef") return undefined;
    const def = defOf(v);
    if (def !== undefined) {
      const raw = def.raw;
      if (raw.k === "const") {
        if (flavor === "bytes") {
          if (raw.wasm !== "i32") return undefined;
          // The i32x4 word family keeps the byte-uniform mask law; the
          // i8x16 wrap family takes any i32 constant — the splat's low
          // byte IS the addend, and `(a + k) mod 256` is exactly the
          // scalar byte op's wrap.
          if (fam === "i32x4" && !byteUniformConst(Number(raw.value))) return undefined;
        } else if (
          (flavor === "f32" && raw.wasm !== "f32") ||
          (flavor === "f64" && raw.wasm !== "f64") ||
          (flavor === "i64" && raw.wasm !== "i64") ||
          (flavor === "i32" && raw.wasm !== "i32")
        ) {
          return undefined;
        }
        vectors.set(v, {
          kind: "splatConst",
          wasm: raw.wasm === "f32" || raw.wasm === "f64" || raw.wasm === "i64" ? raw.wasm : "i32",
          value: raw.value,
        });
        return v;
      }
    }
    // An invariant scalar value (a parameter or a dominating def): the
    // splat reads its env-bridged slot.
    if (!v.heap && stableThroughLoop(v)) {
      const wantWasm = flavor === "f32" ? "f32" : flavor === "f64" ? "f64" : flavor === "i64" ? "i64" : "i32";
      const row = rowOf(fn, v);
      if (row === undefined || row.heap || row.wasm !== wantWasm) return undefined;
      const slot = slotAtLoop(v);
      if (slot === undefined) return undefined;
      vectors.set(v, { kind: "splatLocal", slot });
      return v;
    }
    return undefined;
  };

  /** The scalar i32 count a lane shift takes, or undefined = refuse. */
  const countPlanOf = (v: OirValue, flavor: Flavor): CountPlan | undefined => {
    const def = defOf(v);
    if (def !== undefined) {
      const raw = def.raw;
      if (raw.k === "const" && (raw.wasm === "i32" || raw.wasm === "i64")) {
        if (raw.wasm === "i64") {
          // The lane instruction takes the count modulo 64 as an i32, so
          // the const plans as its own mod-64 residue.
          const b = BigInt(raw.value);
          return { kind: "countConst", wasm: "i32", value: Number(((b % 64n) + 64n) % 64n) };
        }
        if (flavor === "bytes") {
          const n = Number(raw.value);
          if (!Number.isInteger(n)) return undefined;
          if ((n & 31) >= 8) return undefined;
        }
        return { kind: "countConst", wasm: "i32", value: raw.value };
      }
    }
    if (flavor === "bytes") return undefined; // the count law needs the constant
    if (!v.heap && stableThroughLoop(v)) {
      const row = rowOf(fn, v);
      if (row === undefined || row.heap || (row.wasm !== "i32" && row.wasm !== "i64")) return undefined;
      const slot = slotAtLoop(v);
      if (slot === undefined) return undefined;
      return row.wasm === "i64" ? { kind: "countLocal", local: slot, wrap: true } : { kind: "countLocal", local: slot };
    }
    return undefined;
  };

  /** The flavor an op's window must carry, from the loads it
   * (transitively) reads. Undefined = no load underneath. The lookup
   * chases the dispatch plumbing's param routing, and the fixed-array
   * dispatch reads carry their member's own flavor. */
  const flavorFromOperands = (op: OirInstr): Flavor | undefined => {
    const stack = [...op.operands];
    const seen = new Set<number>();
    while (stack.length > 0) {
      const v = chaseUniformOnChain(tree, loop, stack.pop()!);
      if (seen.has(v.id)) continue;
      seen.add(v.id);
      const plan = vectors.get(v);
      if (plan === undefined) continue;
      if (plan.kind === "load") {
        const f = flavorOfGet(plan.call.raw as Extract<IrInstr, { k: "call" }>);
        if (f !== undefined) return f;
        continue;
      }
      if (plan.kind === "fixLoad") return plan.flavor;
      if (plan.kind === "op") stack.push(...plan.operands);
    }
    return undefined;
  };

  /** The plain receiver a site's receiver operand names: the heap-copy
   * plumbing chases to the row the copy names (the storage the loop
   * reads). */
  const recvRootValueOf = (v: OirValue, depth = 0): OirValue => {
    if (depth > 16) return v;
    const def = defOf(v);
    if (def !== undefined && def.raw.k === "loadLocal") {
      const src = def.operands[0];
      if (src !== undefined) return recvRootValueOf(src, depth + 1);
    }
    return v;
  };

  /** The slice-window site pattern: the receiver operand is the view's
   * owner word (`groupGet(V, 0)`), the index the absolute address
   * `start + counter` (`groupGet(V, 1)` plus the counter's affine
   * form). `record` marks the plumbing and registers the view; the
   * marking pre-pass runs it with record=false (no remarks, no
   * registration). */
  const sliceSiteOf = (
    call: OirInstr,
    record: boolean,
  ):
    | { view: OirValue; viewSlot: number; plumbingInstrs: OirInstr[] }
    | undefined => {
    if (call.operands.length < 2) return undefined;
    const recvDef = defOf(call.operands[0]!);
    if (recvDef === undefined || recvDef.raw.k !== "groupGet" || recvDef.raw.member !== 0) return undefined;
    // The word reads ride the reference the access block reloaded (a
    // loadLocal of the view row spelled inside the body) — the copy names
    // the source's row, so the stability and slot laws read the ROOT,
    // while the word-shape check reads the copy the block itself spelled.
    const viewCopy = recvDef.operands[0]!;
    const view = chaseViewCopy(viewCopy);
    const l = rowOf(fn, view);
    if (l === undefined || l.heap || l.wasm !== "i32") return undefined;
    const refuse = (reason: string): undefined => {
      if (record) fail(reason);
      return undefined;
    };
    if (!stableThroughLoop(view)) return refuse("bound receiver is unstable");
    const vSlot = slotAtLoop(view);
    if (vSlot === undefined) return refuse("bound receiver is unstable");
    const addrDef = defOf(call.operands[1]!);
    if (addrDef === undefined || addrDef.raw.k !== "binop" || addrDef.raw.op !== "add" || addrDef.raw.wasm !== "i32") {
      return undefined;
    }
    const isStartWord = (v: OirValue): boolean => {
      const d = defOf(v);
      return d !== undefined && d.raw.k === "groupGet" && d.raw.member === 1 && d.operands[0] === viewCopy;
    };
    const a = addrDef.operands[0]!;
    const b = addrDef.operands[1]!;
    const counterSide = isStartWord(a) ? b : isStartWord(b) ? a : undefined;
    if (counterSide === undefined) return undefined;
    const form = indexFormOf(counterSide, counter);
    if (form === undefined || form.coef !== 1 || form.localValue !== undefined || (form.constBase ?? 0) !== 0) {
      return refuse("access index is not the counter");
    }
    const startDef = defOf(isStartWord(a) ? a : b);
    const plumbingInstrs = startDef !== undefined ? [recvDef, addrDef, startDef] : [recvDef, addrDef];
    if (record) {
      for (const p of plumbingInstrs) plumbing.add(p);
    }
    return { view, viewSlot: vSlot, plumbingInstrs };
  };

  // -- the marking pre-pass: run the slice pattern and the plain index
  //    forms over the body's calls in order so the plumbing instructions
  //    are known before the walk (producers precede their calls in the
  //    flat body — and in a guard chain's blocks). No reasons recorded
  //    here — the walk's own recognition names them.
  const walkBlocks = guardChain !== undefined ? loop.bodyChain : [bodyBlock];
  for (const wb of walkBlocks) {
    for (const s of wb.instrs) {
      if (s.raw.k !== "call") continue;
      const gf = flavorOfGet(s.raw);
      const sf = flavorOfSet(s.raw);
      if (gf === undefined && sf === undefined) continue;
      const sliceHit = sliceSiteOf(s, false);
      if (sliceHit !== undefined) {
        // The slice site's own plumbing (the owner/start word reads and
        // the address add) is the rewrite's re-spelled addressing — the
        // walk must neither plan nor refuse it. (The record=true call at
        // the walk marks too, but a guard chain's groupGets precede the
        // call in block order — the plumbing must be known first.)
        for (const p of sliceHit.plumbingInstrs) plumbing.add(p);
        continue;
      }
      if (s.operands.length < 2) continue;
      const idxDef = defOf(s.operands[1]!);
      if (idxDef !== undefined && idxDef.raw.k === "binop") plumbing.add(idxDef);
      // THE COMPUTED BASE: an inline chain under the index (`i * n` under
      // `a[i * n + t]`) is the site's plumbing too — the rewrite re-emits
      // the chain from the materialized prelude temp, so the body's own
      // copies stay scalar in the tail and the walk never plans them as
      // window ops. The admission's own nodes mark (the same chain the
      // base law proved), never a wider sweep.
      const form = indexFormOf(s.operands[1]!, counter);
      if (form !== undefined && form.coef === 1 && form.localValue !== undefined && !stableThroughLoop(form.localValue)) {
        const chain = computedBaseOf(form.localValue);
        if (chain !== undefined) markChainDefs(chain.root);
      }
    }
  }
  if (guardChain !== undefined) {
    // THE GUARD PLUMBING: the defs the guard conditions reach are the
    // checks' own computations (the len-word reads, the comparisons, the
    // disjunctions) — the windows replace them and the tail carries
    // them, so the walk must neither plan nor refuse them. A def the
    // planned values also reach is dataflow, never plumbing: the
    // difference of the two reachability sets marks exactly the checks.
    const guardRoots: OirValue[] = [];
    for (const b of loop.bodyChain) {
      const t = b.term;
      if (t !== null && t.k === "branch" && t.shape === "if") guardRoots.push(t.cond);
    }
    const guardReach = new Set<OirInstr>();
    reachableDefs(guardRoots, guardReach);
    const planRoots: OirValue[] = [];
    for (const b of loop.bodyChain) {
      for (const s of b.instrs) {
        if (s.raw.k !== "call") continue;
        if (flavorOfGet(s.raw) === undefined && flavorOfSet(s.raw) === undefined) continue;
        if (sliceSiteOf(s, false) === undefined) continue;
        for (const o of s.operands) planRoots.push(o);
      }
    }
    const planReach = new Set<OirInstr>();
    reachableDefs(planRoots, planReach);
    for (const d of guardReach) {
      if (!planReach.has(d)) plumbing.add(d);
    }
  }

  /** One body instruction's plan — shared by the flat walk and the
   * fixed-array walk (the calls and the lane ops plan identically).
   * Returns false when it refused (the reason is already recorded). */
  const planBodyInstr = (s: OirInstr): boolean => {
    if (plumbing.has(s)) return true; // a site's own plumbing: re-emitted by the rewrite
    const raw = s.raw;
    switch (raw.k) {
      case "call": {
        const getFlavor = flavorOfGet(raw);
        const setFlavor = flavorOfSet(raw);
        if (getFlavor === undefined && setFlavor === undefined) {
          fail("unsupported call");
          return false;
        }
        if (!heapElementFreeOir(s)) {
          fail("heap element");
          return false;
        }
        // The slice-window pattern first: (owner, start + counter)
        // through the view's own words.
        const sliceHit = sliceSiteOf(s, true);
        if (sliceHit !== undefined) {
          // The view phase: the window's absolute address rides the
          // view's own start word (loop-stable, prelude-resolvable) —
          // the dependence law's distance between two views is their
          // start difference.
          const viewBase: SiteBase = { kind: "view", value: sliceHit.view, slot: sliceHit.viewSlot };
          if (getFlavor !== undefined) {
            if (sawSet) {
              fail("alias"); // a get after a set refuses
              return false;
            }
            if (s.dst === null) {
              fail("body shape");
              return false;
            }
            vectors.set(s.dst, {
              kind: "load",
              call: s,
              span: raw.span,
              recvValue: sliceHit.view,
              recvSlot: sliceHit.viewSlot,
              viewValue: sliceHit.view,
              viewSlot: sliceHit.viewSlot,
              base: viewBase,
            });
            sliceSites.push({ call: s, flavor: getFlavor, carrier: "array", recvValue: sliceHit.view, recvSlot: sliceHit.viewSlot, base: viewBase });
            return true;
          }
          sawSet = true;
          const value = operandPlanOf(s.operands[2]!, setFlavor!, famSeen ?? defaultFamOf(setFlavor!));
          if (value === undefined) {
            fail("operand shape");
            return false;
          }
          stores.push({
            recvValue: sliceHit.view,
            recvSlot: sliceHit.viewSlot,
            viewValue: sliceHit.view,
            viewSlot: sliceHit.viewSlot,
            value,
            span: raw.span,
            carrier: carrierOf(raw),
            base: viewBase,
          });
          sliceSites.push({ call: s, flavor: setFlavor!, carrier: carrierOf(raw), recvValue: sliceHit.view, recvSlot: sliceHit.viewSlot, base: viewBase });
          return true;
        }
        // The plain memory site: receiver, index, flavor, carrier.
        if (s.operands.length < 2) {
          fail("unsupported call");
          return false;
        }
        const recvNamed = recvRootValueOf(s.operands[0]!);
        const l = rowOf(fn, recvNamed);
        if (l === undefined || !l.heap || l.wasm !== "i32") {
          fail("body shape");
          return false;
        }
        if (!stableThroughLoop(recvNamed)) {
          fail("body shape");
          return false;
        }
        const recvSlot = slotAtLoop(recvNamed);
        if (recvSlot === undefined) {
          fail("body shape");
          return false;
        }
        const idxForm = indexFormOf(s.operands[1]!, counter);
        if (idxForm === undefined) {
          fail("access index is not the counter");
          return false;
        }
        const site = siteBaseOf(idxForm, ctx);
        if (site.reason !== undefined) {
          fail(site.reason);
          return false;
        }
        if (getFlavor !== undefined) {
          if (sawSet) {
            fail("alias"); // a get after a set refuses
            return false;
          }
          if (s.dst === null) {
            fail("body shape");
            return false;
          }
          vectors.set(s.dst, { kind: "load", call: s, span: raw.span, recvValue: recvNamed, recvSlot, base: site.base });
          plainSites.push({ call: s, flavor: getFlavor, carrier: carrierOf(raw), recvValue: recvNamed, recvSlot, base: site.base });
          return true;
        }
        sawSet = true;
        const value = operandPlanOf(s.operands[2]!, setFlavor!, famSeen ?? defaultFamOf(setFlavor!));
        if (value === undefined) {
          fail("operand shape");
          return false;
        }
        stores.push({
          recvValue: recvNamed,
          recvSlot,
          value,
          span: raw.span,
          carrier: carrierOf(raw),
          base: site.base,
        });
        plainSites.push({ call: s, flavor: setFlavor!, carrier: carrierOf(raw), recvValue: recvNamed, recvSlot, base: site.base });
        return true;
      }
      case "switch":
        // A switch instruction in a body block's own list is unreachable
        // (the construction spells it as the block's term — the dispatch
        // walks read it there).
        fail("body shape");
        return false;
      case "binop":
      case "unop": {
        // An op nobody consumes is dead pure computation — it stays
        // scalar in the tail; the main loop's dataflow carries only
        // consumed values.
        if (s.dst === null || !used.has(s.dst)) return true;
        const flavor = flavorFromOperands(s);
        if (flavor === undefined) {
          fail("operand shape"); // no load underneath
          return false;
        }
        if (raw.k === "binop") {
          // The debug build stamps source-level + - * with an overflow
          // check site; the stamped op must keep its per-iteration check.
          if (isOverflowCheckedBinop(raw)) {
            fail("trap parity");
            return false;
          }
          // The narrow law: a masked op's per-element mask must be the
          // lane op's own law (the Bytes windows' i8x16 wrap ops mask at
          // 8 bits by construction; every other mask refuses — the
          // word-slot narrow arrays mask each op at production, and a
          // rewrite that stored the unmasked 32-bit words would read
          // back values the scalar twin never produced).
          if (raw.mask !== undefined && !(flavor === "bytes" && raw.mask.bits === 8)) {
            fail("narrow mask");
            return false;
          }
          // Division and remainder have no per-lane twin that traps in
          // parity.
          if (raw.op === "div" || raw.op === "rem") {
            if (raw.wasm === "i32" || raw.wasm === "i64") {
              fail("integer division");
              return false;
            }
          }
          const mapped = laneOpOf(raw.op, raw.wasm, flavor);
          if (mapped === undefined) {
            fail("unsupported op");
            return false;
          }
          // One lane family per candidate.
          if (famSeen === undefined) famSeen = mapped.fam;
          else if (famSeen !== mapped.fam) {
            fail("mixed families");
            return false;
          }
          opsSeen.add(mapped.lane);
          if (isLaneShift(mapped.lane)) {
            const lhs = operandPlanOf(s.operands[0]!, flavor, famSeen!);
            if (lhs === undefined) {
              fail("operand shape");
              return false;
            }
            const count = countPlanOf(s.operands[1]!, flavor);
            if (count === undefined) {
              fail("shift count");
              return false;
            }
            vectors.set(s.dst, { kind: "op", instr: s, raw, count, operands: [lhs] });
          } else {
            const lhs = operandPlanOf(s.operands[0]!, flavor, famSeen!);
            const rhs = operandPlanOf(s.operands[1]!, flavor, famSeen!);
            if (lhs === undefined || rhs === undefined) {
              fail("operand shape");
              return false;
            }
            vectors.set(s.dst, { kind: "op", instr: s, raw, operands: [lhs, rhs] });
          }
        } else {
          const mapped = laneUnopOf(raw.op, raw.wasm, flavor);
          if (mapped === undefined) {
            fail("unsupported op");
            return false;
          }
          if (famSeen === undefined) famSeen = mapped.fam;
          else if (famSeen !== mapped.fam) {
            fail("mixed families");
            return false;
          }
          opsSeen.add(mapped.lane);
          const src = operandPlanOf(s.operands[0]!, flavor, famSeen!);
          if (src === undefined) {
            fail("operand shape");
            return false;
          }
          vectors.set(s.dst, { kind: "op", instr: s, raw, operands: [src] });
        }
        return true;
      }
      case "groupGet":
      case "groupSet":
        // The slice sites' plumbing skipped above; anything else is a
        // member walk the window vocabulary cannot spell.
        fail("body shape");
        return false;
      case "convert":
      case "convertInt":
      case "reinterpret":
        // A widening or reinterpretation between the window and the op:
        // no lane twin exists in the vocabulary.
        fail("unsupported op");
        return false;
      case "loadLocal":
      case "const":
        // Heap-copy and literal plumbing: each reader's operand walk
        // validates its own chain.
        return true;
      default:
        fail("body shape");
        return false;
    }
  };

  /** THE FIXED-ARRAY CARRIERS: the row plumbing the walk collects (the
   * case suffixes' storeLocal chains and the joins' own), replayed
   * verbatim by the rewrite after the windows. */
  const fixCarriers: IrInstr[] = [];
  const fixLoadRoots: OirValue[] = [];
  if (sawFixSite) {
    // THE FIXED-ARRAY BODY WALK: the chain's instrs plan like the flat
    // body's (the lane ops live in the joins between the dispatches), the
    // dispatches plan off their terms, and the row plumbing collects.
    for (const b of loop.bodyChain) {
      for (const s of b.instrs) {
        if (s.raw.k === "storeLocal") {
          fixCarriers.push(s.raw);
          continue;
        }
        if (!planBodyInstr(s)) return undefined;
      }
      const t = b.term;
      if (t === null) {
        fail("body shape");
        return undefined;
      }
      if (t.k === "jump") continue; // the last join's latch
      if (t.k !== "branch" || t.shape !== "switch") {
        fail("body shape"); // nested control beside a dispatch site
        return undefined;
      }
      const d = dispatchByTerm.get(t);
      if (d === undefined) {
        fail("body shape");
        return undefined;
      }
      const dFlavor = fixFlavorOf(d.wasm)!;
      if (d.kind === "load") {
        if (sawSet) {
          fail("alias");
          return undefined;
        }
        if (d.elem === undefined) {
          fail("body shape");
          return undefined;
        }
        const plan: VectorPlan = { kind: "fixLoad", groupSlot: d.groupSlot, memberBase: d.memberBase, flavor: dFlavor };
        vectors.set(d.elem, plan);
        fixLoadRoots.push(d.elem);
        // The join's block arguments ARE the read's consumers' view of it:
        // a phi param whose every CASE edge hands that case's own get (the
        // dispatch's phi routing) names this image — key it so the ops and
        // stores that read the routing plan the read. The image itself
        // assembles from the member words, never from the phi.
        const caseEdges: { block: OirBlock; dst: OirValue }[] = [];
        {
          let ok = true;
          for (let ci = 0; ci < d.caseCount; ci++) {
            const cb = d.caseBlocks[ci]!;
            const e = d.join.edgesIn.find((edge) => edge.pred === cb);
            const g = d.caseElems[ci];
            if (e === undefined || g === undefined) {
              ok = false;
              break;
            }
            caseEdges.push({ block: cb, dst: g });
          }
          if (ok) {
            for (let idx = 0; idx < d.join.params.length; idx++) {
              const p = d.join.params[idx]!;
              let isPhi = true;
              for (const ce of caseEdges) {
                const e = d.join.edgesIn.find((edge) => edge.pred === ce.block)!;
                if (e.args[idx] !== ce.dst) {
                  isPhi = false;
                  break;
                }
              }
              if (isPhi) vectors.set(p, plan);
            }
          }
        }
        continue;
      }
      sawSet = true;
      const value = operandPlanOf(d.value!, dFlavor, famSeen ?? defaultFamOf(dFlavor));
      if (value === undefined) {
        fail("operand shape");
        return undefined;
      }
      // The dispatch's own carrier suffix runs before the join's stores
      // (the replay order is the iteration's execution order).
      fixCarriers.push(...d.suffix);
      stores.push({
        recvValue: d.value!,
        recvSlot: d.groupSlot,
        value,
        span: undefined,
        carrier: "array",
        fix: { groupSlot: d.groupSlot, memberBase: d.memberBase },
        base: { kind: "exact" },
      });
    }
  } else {
    for (const wb of walkBlocks) {
      for (const s of wb.instrs) {
        if (!planBodyInstr(s)) return undefined;
      }
    }
  }

  // The reduction's validations: no stores, and the root plans to a
  // window. The map shapes need at least one store and some computation
  // to widen.
  if (reduce !== undefined) {
    if (stores.length > 0) return fail("body shape");
    if (!vectors.has(reduce.root)) return fail("operand shape");
  } else {
    if (stores.length === 0) return fail("body shape");
  }
  const hasLoad = [...vectors.values()].some((v) => v.kind === "load" || v.kind === "fixLoad");
  const hasOp = [...vectors.values()].some((v) => v.kind === "op");
  if (!hasLoad && !hasOp) return fail("body shape"); // pure per-iteration stores carry no computation to widen

  // -- one window family per candidate: EVERY load's flavor must agree
  //    (the flavor rides the loads — the fixed-array dispatch reads carry
  //    their member's own wasm word; a pure-constant candidate takes the
  //    sets' — recovered below).
  let flavor: Flavor | undefined;
  for (const plan of vectors.values()) {
    if (plan.kind === "fixLoad") {
      if (flavor === undefined) flavor = plan.flavor;
      else if (flavor !== plan.flavor) return fail("mixed families");
      continue;
    }
    if (plan.kind !== "load") continue;
    const f = flavorOfGet(plan.call.raw as Extract<IrInstr, { k: "call" }>);
    if (f === undefined) return fail("unsupported call");
    if (flavor === undefined) flavor = f;
    else if (flavor !== f) return fail("mixed families");
  }
  if (flavor === undefined) {
    for (const st of plainSites) {
      const f = flavorOfSet(st.call.raw as Extract<IrInstr, { k: "call" }>);
      if (f !== undefined) {
        flavor = f;
        break;
      }
    }
  }
  if (flavor === undefined) return fail("unsupported call");
  // The stores ride the same family as the loads: a store site's own
  // flavor is the per-element narrowing the scalar spelling applies, and
  // only its own family's window widens it. An i32 load feeding a Bytes
  // store (the i32-to-byte store coercion at `pixels[k] = words[k]`) has
  // no lane twin — a window over the load's family at the store's
  // receiver writes wide words at the wrong stride and runs past the
  // byte buffer. Every carrier mix stays legal WITHIN a flavor; a
  // cross-flavor mix refuses here and the scalar tail keeps the loop.
  for (const st of plainSites) {
    const sf = flavorOfSet(st.call.raw as Extract<IrInstr, { k: "call" }>);
    if (sf !== undefined && sf !== flavor) return fail("mixed families");
  }
  // A Bytes-bound candidate's sites are byte sites by construction; the
  // belt keeps the direction named.
  if (boundOverBytes && flavor !== "bytes") return fail("mixed families");
  // The byte reduction: the byte window's lanes are packed 4-byte groups
  // — chaining them onto the accumulator would reorder the elements.
  if (reduce !== undefined && flavor === "bytes") return fail("reassociation");

  const step = flavor === "bytes" ? 16 : flavor === "f64" || flavor === "i64" ? 2 : 4;

  // -- the dependence pairs (THE ALIGNMENT LAW, store-load AND
  //    store-store): every (write, op) pair whose bases are not provably
  //    the same value and whose receivers are not proven distinct.
  //    Constant pairs fold: a provably misaligned pair refuses, a
  //    provably aligned pair needs no guard. Runtime pairs take one
  //    conjunct `(w - r) mod step == 0` in the main condition. A view
  //    site's phase is its own start word, so a pair across two views
  //    (or across a view and a plain receiver) states the start
  //    difference as its distance — never proven distinct by births
  //    (two views of one array are distinct objects over overlapping
  //    cells), always stated.
  const align: OirVecPlan["align"] = [];
  if (!sawFixSite) {
    const allSites = [...plainSites, ...sliceSites];
    const writeSites = allSites.filter((st) => flavorOfSet(st.call.raw as Extract<IrInstr, { k: "call" }>) !== undefined);
    const readSites = allSites.filter((st) => flavorOfGet(st.call.raw as Extract<IrInstr, { k: "call" }>) !== undefined);
    const constValueOf = (b: SiteBase): number | undefined => (b.kind === "const" ? b.value : b.kind === "exact" ? 0 : undefined);
    const pairs: { w: SiteBase; r: SiteBase }[] = [];
    const seen = new Set<string>();
    const consider = (
      w: SiteBase,
      r: SiteBase,
      wRecv: OirValue,
      rRecv: OirValue,
    ): { reason: string } | undefined => {
      if (sameBase(w, r)) return undefined;
      // A view base may overlap any other receiver's cells whatever the
      // births say (two views of one array are distinct objects): the
      // distance path states the pair.
      if (w.kind !== "view" && r.kind !== "view" && noAlias(wRecv, rRecv, ctx)) return undefined; // proven distinct: no dependence
      const wv = constValueOf(w);
      const rv = constValueOf(r);
      if (wv !== undefined && rv !== undefined) {
        const d = (((wv - rv) % step) + step) % step;
        if (d !== 0) return { reason: "offset alignment" };
        return undefined;
      }
      const key = `${phaseKey(w)}>${phaseKey(r)}`;
      if (seen.has(key)) return undefined;
      seen.add(key);
      pairs.push({ w, r });
      return undefined;
    };
    for (const ws of writeSites) {
      for (const rs of readSites) {
        const refusal = consider(ws.base, rs.base, ws.recvValue, rs.recvValue);
        if (refusal !== undefined) return fail(refusal.reason);
      }
      // Store-store pairs: two write streams whose windows overlap
      // mid-window would interleave differently than the scalar's
      // element order — the same distance law the read pairs state.
      for (const os of writeSites) {
        if (os === ws) continue;
        const refusal = consider(ws.base, os.base, ws.recvValue, os.recvValue);
        if (refusal !== undefined) return fail(refusal.reason);
      }
    }
    align.push(...pairs);
  }

  // -- the receivers: X plus every widened receiver. The range law gives
  //    each (receiver, base) pair a hoisted length read and a conjunct —
  //    one base per receiver on the store shapes (the same-base law
  //    enforced it), and PER DISTINCT BASE on the store-free reductions
  //    (`a[i*n+t]` beside `a[j*n+t]`: two conjuncts on one receiver,
  //    each carrying its window's range). X is exempt exactly when the
  //    bound is a proven length read of X's storage (or X is the bound
  //    view) and the pair's sites are exact-counter. The fixed-array
  //    candidates take none of it: their receivers' lengths live in the
  //    types (the dispatch range law above is the whole proof).
  const minBound: MinBoundEntry[] = [];
  if (!sawFixSite) {
    /** (receiver, base) pair -> the entry's inputs */
    const recvInfo = new Map<OirValue, { slot: number; view: boolean; carrier: "array" | "bytes" }>();
    const note = (recv: OirValue, slot: number, view: boolean, carrier: "array" | "bytes"): void => {
      if (!recvInfo.has(recv)) recvInfo.set(recv, { slot, view, carrier });
    };
    for (const p of vectors.values()) {
      if (p.kind !== "load") continue;
      note(p.recvValue, p.recvSlot, p.viewSlot !== undefined, p.viewSlot !== undefined ? "array" : carrierOf(p.call.raw as Extract<IrInstr, { k: "call" }>));
    }
    for (const st of stores) {
      note(st.recvValue, st.recvSlot, st.viewSlot !== undefined, st.viewSlot !== undefined ? "array" : st.carrier);
    }
    const seenPair = new Set<string>();
    const pairs: { recv: OirValue; base: SiteBase }[] = [];
    for (const p of vectors.values()) {
      if (p.kind !== "load") continue;
      if (p.viewSlot !== undefined) continue; // the slice views ride the bound
      const key = `${p.recvValue.id}:${phaseKey(p.base)}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      pairs.push({ recv: p.recvValue, base: p.base });
    }
    for (const st of stores) {
      if (st.viewSlot !== undefined) continue; // the slice views ride the bound
      const key = `${st.recvValue.id}:${phaseKey(st.base)}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      pairs.push({ recv: st.recvValue, base: st.base });
    }
    for (const [recv, info] of recvInfo) {
      if (info.view) {
        // The slice views ride the loop's own end (their len word is the
        // bound's own proof); one entry per view receiver.
        if (recv === x || (xRoot !== undefined && x !== undefined && storageRootEq(recv, x, ctx))) continue;
        minBound.push({ slot: info.slot, view: true, lenFunc: "rho_array_len" });
      }
    }
    for (const pair of pairs) {
      const { recv, base } = pair;
      if (base.kind === "view") continue; // unreachable: the pair lists skip the slice sites
      const info = recvInfo.get(recv)!;
      // X's own proof — `end == len(X)` at loop entry — covers only its
      // exact-index windows; an offset site on the bound's own receiver
      // takes the widened conjunct like any other offset receiver. The
      // body's receiver names a heap copy of X's row; the storage-root
      // comparison names the same object.
      const sameAsX = recv === x || (xRoot !== undefined && x !== undefined && storageRootEq(recv, x, ctx));
      if (sameAsX && base.kind === "exact") continue;
      if (base.kind !== "exact") {
        minBound.push({
          slot: info.slot,
          view: false,
          lenFunc: info.carrier === "bytes" ? "rho_bytes_len" : "rho_array_len",
          base:
            base.kind === "const"
              ? { kind: "const", value: base.value }
              : base.kind === "local"
                ? { kind: "local", slot: base.slot }
                : { kind: "computed", key: base.key },
        });
        continue;
      }
      minBound.push({ slot: info.slot, view: false, lenFunc: info.carrier === "bytes" ? "rho_bytes_len" : "rho_array_len" });
    }
  }

  const fam: LaneFam = famSeen ?? defaultFamOf(flavor);
  const shape: OirVecPlan["shape"] = reduce !== undefined ? "reduce" : opsSeen.size > 0 ? "map" : "copy";

  if (sawFixSite) {
    // THE FIXED-ARRAY CONFIRMATIONS: every widened site must be a frame-
    // slot dispatch (the plain array/Bytes sites lean on runtime lengths
    // this shape does not prove — one rewrite cannot carry both shapes);
    // every widened read must be consumed (an op image, a store's value,
    // or the reduction's root — a dead read has no image to contribute);
    // the dispatch range law keeps the fallback unreachable (the scalar
    // loop traps iff some dispatch index reaches a case count, so
    // `start + bound` at or below every case count is the no-trap proof
    // the widening bets on); and a trip shorter than one window has
    // nothing to widen. Consumption counts by PLAN (a read's image is one
    // object however the plumbing keys it).
    for (const p of vectors.values()) {
      if (p.kind === "load") return fail("body shape");
    }
    for (const st of stores) {
      if (st.fix === undefined) return fail("body shape");
    }
    const consumed = new Set<VectorPlan>();
    const noteConsume = (v: OirValue): void => {
      const p = vectors.get(v);
      if (p !== undefined) consumed.add(p);
    };
    if (reduce !== undefined) noteConsume(reduce.root);
    for (const p of vectors.values()) {
      if (p.kind !== "op") continue;
      for (const o of p.operands) noteConsume(o);
    }
    for (const st of stores) noteConsume(st.value);
    for (const v of fixLoadRoots) {
      const p = vectors.get(v);
      if (p === undefined || !consumed.has(p)) return fail("body shape");
    }
    const minCases = Math.min(...fixDispatches.map((d) => d.caseCount));
    if (seed + fixBound! > minCases) return fail("trap parity");
    if (fixBound! - seed < step) return fail("size budget");
  }

  return {
    loop,
    mirNode,
    list,
    fnName,
    kSlot,
    endSlot: boundSlot,
    ...(endConst !== undefined ? { endConst } : {}),
    start: seed,
    step,
    flavor,
    fam,
    ops: [...opsSeen],
    shape,
    vectors,
    stores,
    align,
    computed: computedChains,
    minBound,
    ...(sawFixSite ? { fix: { bound: fixBound!, carriers: fixCarriers } } : {}),
    reduce,
  };
}

/** Whether two values name the same storage birth (both known). */
function storageRootEq(a: OirValue, b: OirValue, ctx: RecognizeCtx): boolean {
  const ra = ctx.storageRoot(a);
  if (ra === undefined) return false;
  const rb = ctx.storageRoot(b);
  if (rb === undefined) return false;
  return ra === rb;
}

/** A base key for the pair dedupe: the phase a site rides. */
function phaseKey(b: SiteBase): string {
  if (b.kind === "exact") return "exact";
  if (b.kind === "const") return `c${b.value}`;
  if (b.kind === "computed") return `k${b.key}`;
  return `v${b.value.id}`;
}

/** One plain receiver's site base (its sites all share one base — the
 * same-base law already refused the mismatch). */
/**
 * The facts layer's call-free region, read directly off the form (no
 * module-wide face needed for this one query): no call and no store
 * through a possibly-aliasing reference intervenes between `a` and `b`.
 * `a` must dominate `b`'s block; the reachable-without-b walk
 * over-approximates the interval (a block that cannot reach `b` does not
 * intervene but is scanned anyway) — conservative, never unsound.
 */
function callFreeBetweenOnForm(oir: OirFunc, a: OirInstr, b: OirInstr): boolean {
  // What can move a length between the len read and the loop: a call of
  // any kind (a push, a pop, a user call) and destructive field writes —
  // EXCEPT the length reads, the length-preserving element accessors and
  // the std/simd window twins, the FRESH-object constructors (a new
  // object is length-neutral for every existing one), the runtime's
  // noreturn trap, and the pre-sized builder's one post-loop length
  // write at the length word (offset 12 — the store the source ordered
  // before the len read that bounds the fill loop over it).
  const lengthMoving = (s: OirInstr): boolean => {
    if (s.dead) return false;
    switch (s.raw.k) {
      case "call": {
        const f = s.raw.func;
        if (f === "__rho_trap") return false;
        if (/^rho_(array|bytes)_len/.test(f)) return false;
        if (
          /^rho_array_fill_val/.test(f) ||
          /^rho_array_new/.test(f) ||
          /^rho_bytes_new/.test(f) ||
          f === "__rho_bytes_fill_new"
        ) {
          return false;
        }
        if (LENGTH_PRESERVING.test(f)) return false;
        return true;
      }
      case "callIndirect":
        return true;
      case "storeField":
        return s.raw.offset !== 12;
      case "dropField":
        return true;
      case "groupSet":
        return true;
      default:
        return false;
    }
  };
  if (a.block === b.block) {
    let between = false;
    for (const s of a.block.instrs) {
      if (s === a) {
        between = true;
        continue;
      }
      if (s === b) return between;
      if (between && lengthMoving(s)) return false;
    }
    return false;
  }
  if (!dominates(oir, a.block, b.block)) return false;
  const seen = new Set<number>([b.block.id]);
  const stack: OirBlock[] = [];
  const pushBlocks = (edges: { succ: OirBlock }[]): void => {
    for (const e of edges) {
      if (seen.has(e.succ.id)) continue;
      seen.add(e.succ.id);
      stack.push(e.succ);
    }
  };
  let pastA = false;
  for (const s of a.block.instrs) {
    if (s === a) {
      pastA = true;
      continue;
    }
    if (pastA && lengthMoving(s)) return false;
  }
  pushBlocks(termEdges(a.block));
  while (stack.length > 0) {
    const block = stack.pop()!;
    for (const s of block.instrs) {
      if (lengthMoving(s)) return false;
    }
    pushBlocks(termEdges(block));
  }
  for (const s of b.block.instrs) {
    if (s === b) return true;
    if (lengthMoving(s)) return false;
  }
  return true;
}

function termEdges(block: OirBlock): { succ: OirBlock }[] {
  const t = block.term;
  if (t === null) return [];
  if (t.k === "jump") return [t.edge];
  if (t.k === "branch") {
    if (t.shape === "switch") return t.edges;
    return [t.t, t.f];
  }
  return [];
}

/* ------------------------------------------------------------------ */
/* The rewrite (the emission half)                                     */
/* ------------------------------------------------------------------ */

/** Attach a source span only when there is one (exactOptionalPropertyTypes). */
function withSpan(instr: IrInstr, span: { start: number; end: number } | undefined): IrInstr {
  if (span === undefined) return instr;
  return { ...instr, span } as IrInstr;
}

/**
 * The rewrite: the windowed main loop (step 4 over the 4-byte slots, 2
 * over the 8-byte slots, 16 over the byte-packed carriers) plus the
 * original scalar body as the tail. The main loop emits exactly the
 * hand-spelled std/simd shape; the tail MOVES the original body (the
 * original loop node re-spliced), so the tail's check profile, spans and
 * debug stamps are the original loop's own. The plan's values reach the
 * emitted instructions through the env bridge's slots.
 */
function emitRewrite(fn: IrFunc, plan: OirVecPlan): IrInstr[] {
  if (plan.fix !== undefined) return emitFixRewrite(fn, plan);
  const { kSlot, endSlot, step, flavor, fam, vectors, stores, align, minBound, reduce } = plan;
  const lanes = fam;
  const loadName = `rho_simd_${flavor === "bytes" ? "bytes_" : ""}load_${lanes}_unchecked`;
  const storeName = `rho_simd_${flavor === "bytes" ? "bytes_" : ""}store_${lanes}_unchecked`;
  const newLocal = (name: string, wasm: "i32" | "f32" | "f64" | "i64" | "v128"): number => newTempLocal(fn, name, wasm);

  const prelude: IrInstr[] = [];

  // -- THE COMPUTED BASE's materialization: one fresh prelude temp per
  //    distinct chain (the template key dedups across sites), emitted
  //    depth-first from the leaves' env-bridged slots and constants.
  //    Every naming site's windows read the temp the way they read a
  //    hoisted base local, and the alignment and range conjuncts read it
  //    the same way — so this runs FIRST, before the blocks below
  //    resolve their base sides.
  const computedSlots = new Map<string, number>();
  if (plan.computed.size > 0) {
    const nodeSlots = new Map<ChainNode, number>();
    const argTemp = (a: ChainArg): number => {
      if (a.kind === "const") {
        const t = newLocal("$vec.cb", "i32");
        prelude.push({ k: "const", dst: t, wasm: "i32", value: a.value });
        return t;
      }
      if (a.kind === "slot") {
        const t = newLocal("$vec.cb", "i32");
        prelude.push({ k: "loadLocal", dst: t, src: a.slot, wasm: "i32" });
        return t;
      }
      const hit = nodeSlots.get(a.node);
      if (hit !== undefined) return hit;
      const l = argTemp(a.node.lhs);
      const r = argTemp(a.node.rhs);
      const t = newLocal("$vec.cb", "i32");
      prelude.push({ k: "binop", dst: t, op: a.node.op as IrBinOp, wasm: "i32", lhs: l, rhs: r });
      nodeSlots.set(a.node, t);
      return t;
    };
    for (const chain of plan.computed.values()) {
      computedSlots.set(chain.key, argTemp({ kind: "node", node: chain.root }));
    }
  }
  /** The MIR slot a base side reads: a hoisted base local's own row, or
   * the computed chain's materialized prelude temp. */
  const baseSlotOf = (b: { kind: "local"; slot: number } | { kind: "computed"; key: string }): number =>
    b.kind === "local" ? b.slot : computedSlots.get(b.key)!;

  // -- the window-alignment prelude: one conjunct per (write, op) pair,
  //    `(w - r) mod step == 0`, computed once here and ANDed into the
  //    main condition below. Aligned phases replay the scalar's element
  //    chain exactly (aliased receivers included); a misaligned pair
  //    fails the conjunct at the first iteration and the main loop
  //    leaves the whole trip to the tail. Each base side resolves to its
  //    phase constant: a hoisted base local's slot load, the computed
  //    chain's materialized temp, or — THE VIEW PHASE — the view's own
  //    start word (a member read of the view the loop entry holds; the
  //    word is loop-stable, so the prelude read is the scalar's own).
  let alignCond: number | undefined;
  if (align.length > 0) {
    const maskT = newLocal("$vec.al", "i32");
    prelude.push({ k: "const", dst: maskT, wasm: "i32", value: step - 1 });
    const zeroT = newLocal("$vec.al", "i32");
    prelude.push({ k: "const", dst: zeroT, wasm: "i32", value: 0 });
    const phaseOf = (b: SiteBase): { k: "const"; value: number } | { k: "temp"; slot: number } => {
      if (b.kind === "const") return { k: "const", value: b.value };
      if (b.kind === "exact") return { k: "const", value: 0 };
      if (b.kind === "view") {
        const t = newLocal("$vec.v", "i32");
        prelude.push({ k: "groupGet", dst: t, src: b.slot, member: 1, wasm: "i32" });
        return { k: "temp", slot: t };
      }
      return { k: "temp", slot: baseSlotOf(b) };
    };
    for (const pair of align) {
      const loadOf = (slot: number): number => {
        const t = newLocal("$vec.b", "i32");
        prelude.push({ k: "loadLocal", dst: t, src: slot, wasm: "i32" });
        return t;
      };
      const constOf = (v: number): number => {
        const t = newLocal("$vec.b", "i32");
        prelude.push({ k: "const", dst: t, wasm: "i32", value: v });
        return t;
      };
      const wP = phaseOf(pair.w);
      const rP = phaseOf(pair.r);
      if (wP.k === "const" && rP.k === "const") {
        continue; // both sides fold to constants: statically checked at plan time
      }
      const wT = wP.k === "const" ? constOf(wP.value) : loadOf(wP.slot);
      const rT = rP.k === "const" ? constOf(rP.value) : loadOf(rP.slot);
      const dT = newLocal("$vec.al2", "i32");
      prelude.push({ k: "binop", dst: dT, op: "sub", wasm: "i32", lhs: wT, rhs: rT });
      const mT = newLocal("$vec.al3", "i32");
      prelude.push({ k: "binop", dst: mT, op: "and", wasm: "i32", lhs: dT, rhs: maskT });
      const eT = newLocal("$vec.al4", "i32");
      prelude.push({ k: "binop", dst: eT, op: "eq", wasm: "i32", lhs: mT, rhs: zeroT });
      if (alignCond === undefined) {
        alignCond = eT;
      } else {
        const aT = newLocal("$vec.al4", "i32");
        prelude.push({ k: "binop", dst: aT, op: "and", wasm: "i32", lhs: alignCond, rhs: eT });
        alignCond = aT;
      }
    }
  }

  // -- the min-bound prelude: one length read per widened receiver,
  //    spliced before the main loop. A plain receiver's read is its own
  //    carrier's len call; a slice view's is a `groupGet` of its
  //    member-2 word. An offset receiver widens its conjunct: the
  //    prelude also computes `d = len - base` and, for a runtime base,
  //    `ok = base >= 0`.
  const boundSlots: { n: number; d?: number; ok?: number }[] = [];
  for (const recv of minBound) {
    const nT = newLocal("$vec.n", "i32");
    if (recv.view) {
      prelude.push({ k: "groupGet", dst: nT, src: recv.slot, member: 2, wasm: "i32" });
    } else {
      const rT = newLocal("$vec.r", "i32");
      prelude.push({ k: "loadLocal", dst: rT, src: recv.slot, wasm: "i32" });
      prelude.push({ k: "call", dst: nT, func: recv.lenFunc, args: [rT] });
    }
    const entry: { n: number; d?: number; ok?: number } = { n: nT };
    if (recv.base !== undefined) {
      const bT = newLocal("$vec.b", "i32");
      if (recv.base.kind === "const") {
        prelude.push({ k: "const", dst: bT, wasm: "i32", value: recv.base.value });
      } else {
        prelude.push({ k: "loadLocal", dst: bT, src: baseSlotOf(recv.base), wasm: "i32" });
        const zT = newLocal("$vec.z", "i32");
        const okT = newLocal("$vec.ok", "i32");
        prelude.push({ k: "const", dst: zT, wasm: "i32", value: 0 });
        prelude.push({ k: "binop", dst: okT, op: "ge", wasm: "i32", lhs: bT, rhs: zT });
        entry.ok = okT;
      }
      const dT = newLocal("$vec.d", "i32");
      prelude.push({ k: "binop", dst: dT, op: "sub", wasm: "i32", lhs: nT, rhs: bT });
      entry.d = dT;
    }
    boundSlots.push(entry);
  }

  const body: IrInstr[] = [];
  /** The v128 slot each planned value's image landed in (memoized —
   * shared operands emit their producers once). */
  const images = new Map<OirValue, number>();

  /** The receiver/index arg temps a window call takes (the hand shape's
   * loadLocal plumbing). An offset site's index is `base + counter` —
   * the same binop the scalar body computed, re-emitted over the base
   * the offset law proved invariant. */
  const recvIdxArgs = (recvSlot: number, base: SiteBase): [number, number] => {
    const rT = newLocal("$vec.r", "i32");
    body.push({ k: "loadLocal", dst: rT, src: recvSlot, wasm: "i32" });
    if (base.kind === "exact") {
      const iT = newLocal("$vec.i", "i32");
      body.push({ k: "loadLocal", dst: iT, src: kSlot, wasm: "i32" });
      return [rT, iT];
    }
    const bT = newLocal("$vec.b", "i32");
    // A view base never reaches here (a view site spells its own
    // addressing through the view words); the last branch is the type's
    // exhaustiveness arm, and its zero const never executes.
    const baseInstr: IrInstr =
      base.kind === "local" || base.kind === "computed"
        ? { k: "loadLocal", dst: bT, src: baseSlotOf(base), wasm: "i32" }
        : base.kind === "const"
          ? { k: "const", dst: bT, wasm: "i32", value: base.value }
          : { k: "const", dst: bT, wasm: "i32", value: 0 };
    body.push(baseInstr);
    const iT = newLocal("$vec.i", "i32");
    body.push({ k: "loadLocal", dst: iT, src: kSlot, wasm: "i32" });
    const aT = newLocal("$vec.a", "i32");
    body.push({ k: "binop", dst: aT, op: "add", wasm: "i32", lhs: bT, rhs: iT });
    return [rT, aT];
  };

  /** The slice-view address temps a view window call takes: the view's
   * own owner/start words (member reads) and the absolute element/byte
   * index `start + counter`. */
  const viewIdxArgs = (viewSlot: number): [number, number] => {
    const rT = newLocal("$vec.r", "i32");
    const sT = newLocal("$vec.s", "i32");
    const iT = newLocal("$vec.i", "i32");
    const aT = newLocal("$vec.a", "i32");
    body.push({ k: "groupGet", dst: rT, src: viewSlot, member: 0, wasm: "i32" });
    body.push({ k: "groupGet", dst: sT, src: viewSlot, member: 1, wasm: "i32" });
    body.push({ k: "loadLocal", dst: iT, src: kSlot, wasm: "i32" });
    body.push({ k: "binop", dst: aT, op: "add", wasm: "i32", lhs: sT, rhs: iT });
    return [rT, aT];
  };

  const imageOf = (v: OirValue): number | undefined => {
    const cached = images.get(v);
    if (cached !== undefined) return cached;
    const p = vectors.get(v);
    if (p === undefined) return undefined;
    let out: number | undefined;
    switch (p.kind) {
      case "load": {
        out = newLocal("$vec.load", "v128");
        if (p.viewSlot !== undefined) {
          const [rT, aT] = viewIdxArgs(p.viewSlot);
          body.push(withSpan({ k: "call", dst: out, func: loadName, args: [rT, aT], borrowRecv: true }, p.span));
        } else {
          const [rT, aT] = recvIdxArgs(p.recvSlot, p.base);
          body.push(withSpan({ k: "call", dst: out, func: loadName, args: [rT, aT] }, p.span));
        }
        break;
      }
      case "splatConst": {
        const cT = newLocal("$vec.c", p.wasm);
        body.push({ k: "const", dst: cT, wasm: p.wasm, value: p.value });
        out = newLocal("$vec.splat", "v128");
        body.push({ k: "simdSplat", dst: out, src: cT, lanes });
        break;
      }
      case "splatLocal": {
        out = newLocal("$vec.splat", "v128");
        body.push({ k: "simdSplat", dst: out, src: p.slot, lanes });
        break;
      }
      case "op": {
        const ins = p.raw;
        if (ins.k === "binop") {
          const lane = laneOpOf(ins.op, ins.wasm, flavor)!;
          const l = imageOf(p.operands[0]!);
          if (l === undefined) return undefined;
          out = newLocal("$vec.op", "v128");
          const count = p.count;
          if (count !== undefined && count.kind === "countConst") {
            const cT = newLocal("$vec.c", "i32");
            body.push({ k: "const", dst: cT, wasm: "i32", value: count.value });
            body.push({ k: "binop", dst: out, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
          } else if (count !== undefined && count.kind === "countLocal") {
            const cT = count.wrap === true ? newLocal("$vec.c", "i32") : count.local;
            if (count.wrap === true) {
              body.push({ k: "convertInt", dst: cT, src: count.local, to: "i32" });
            }
            body.push({ k: "binop", dst: out, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
          } else {
            const r = imageOf(p.operands[1]!);
            if (r === undefined) return undefined;
            body.push({ k: "binop", dst: out, op: lane.lane as never, wasm: "v128", lhs: l, rhs: r });
          }
        } else {
          const s = imageOf(p.operands[0]!);
          if (s === undefined) return undefined;
          const lane = laneUnopOf(ins.op, ins.wasm, flavor)!.lane;
          out = newLocal("$vec.op", "v128");
          body.push({ k: "unop", dst: out, op: lane as never, wasm: "v128", src: s });
        }
        break;
      }
    }
    images.set(v, out!);
    return out;
  };

  // -- the window loads first, then the lane ops (vectors preserves the
  //    body's producer order), then the window stores — or, in the
  //    reduction shape, the image's lane extracts chained onto the
  //    accumulator in the scalar order.
  for (const [v, p] of vectors) {
    if (p.kind !== "load") continue;
    if (imageOf(v) === undefined) return [plan.mirNode]; // unreachable
  }
  for (const [v, p] of vectors) {
    if (p.kind !== "op") continue;
    if (imageOf(v) === undefined) return [plan.mirNode]; // unreachable
  }
  if (reduce !== undefined) {
    const v = imageOf(reduce.root);
    if (v === undefined) return [plan.mirNode]; // unreachable
    // acc op l0 op l1 op ... — exactly the scalar loop's order of
    // operations, so the accumulation is bit-identical for every op the
    // REDUCIBLE table admits (the order is the scalar's own). The lane
    // count is two over the 8-byte slots and four over the 4-byte slots.
    const scalarWasm = scalarWasmOf(flavor);
    const laneCount = reduce.wasm === "f64" || reduce.wasm === "i64" ? 2 : 4;
    let sum = reduce.accSlot;
    for (let lane = 0; lane < laneCount; lane++) {
      const lT = newLocal("$vec.lane", scalarWasm);
      body.push({ k: "simdExtractLane", dst: lT, src: v, lane, lanes });
      const sT = newLocal("$vec.sum", scalarWasm);
      body.push({ k: "binop", dst: sT, op: reduce.op as never, wasm: reduce.wasm, lhs: sum, rhs: lT });
      sum = sT;
    }
    body.push({ k: "storeLocal", dst: reduce.accSlot, src: sum, wasm: reduce.wasm });
  } else {
    for (const store of stores) {
      const v = imageOf(store.value);
      if (v === undefined) return [plan.mirNode]; // unreachable
      if (store.viewSlot !== undefined) {
        const [rT, aT] = viewIdxArgs(store.viewSlot);
        body.push(withSpan({ k: "call", func: storeName, args: [rT, aT, v], borrowRecv: true }, store.span));
      } else {
        const [rT, aT] = recvIdxArgs(store.recvSlot, store.base);
        body.push(withSpan({ k: "call", func: storeName, args: [rT, aT, v] }, store.span));
      }
    }
  }

  // -- the step: k += step.
  {
    const aT = newLocal("$vec.k", "i32");
    const sT = newLocal("$vec.s", "i32");
    const sumT = newLocal("$vec.k2", "i32");
    body.push({ k: "loadLocal", dst: aT, src: kSlot, wasm: "i32" });
    body.push({ k: "const", dst: sT, wasm: "i32", value: step });
    body.push({ k: "binop", dst: sumT, op: "add", wasm: "i32", lhs: aT, rhs: sT });
    body.push({ k: "storeLocal", dst: kSlot, src: sumT, wasm: "i32" });
  }

  // -- the main loop: while k + step <= end (&& k + step <= len(Y) -
  //    base for every min-bound receiver — the range law's conjuncts —
  //    and, when any (write, op) pair took the alignment law, the pairs'
  //    `mod step == 0` conjunct). The conjuncts chain onto the bound
  //    comparison with `and`.
  const kT = newLocal("$vec.k", "i32");
  const stepT = newLocal("$vec.s", "i32");
  const sumT = newLocal("$vec.k3", "i32");
  const endT = newLocal("$vec.n", "i32");
  let cond = newLocal("$vec.c", "i32");
  const endWord: IrInstr =
    plan.endConst !== undefined
      ? { k: "const", dst: endT, wasm: "i32", value: plan.endConst }
      : { k: "loadLocal", dst: endT, src: endSlot, wasm: "i32" };
  const condInstrs: IrInstr[] = [
    { k: "loadLocal", dst: kT, src: kSlot, wasm: "i32" },
    { k: "const", dst: stepT, wasm: "i32", value: step },
    { k: "binop", dst: sumT, op: "add", wasm: "i32", lhs: kT, rhs: stepT },
    endWord,
    { k: "binop", dst: cond, op: "le", wasm: "i32", lhs: sumT, rhs: endT },
  ];
  for (const bs of boundSlots) {
    const cmpT = newLocal("$vec.n", "i32");
    const cT = newLocal("$vec.c2", "i32");
    condInstrs.push({ k: "loadLocal", dst: cmpT, src: bs.d !== undefined ? bs.d : bs.n, wasm: "i32" });
    condInstrs.push({ k: "binop", dst: cT, op: "le", wasm: "i32", lhs: sumT, rhs: cmpT });
    let tail: number = cT;
    if (bs.ok !== undefined) {
      const oT = newLocal("$vec.n", "i32");
      const okC = newLocal("$vec.c2", "i32");
      condInstrs.push({ k: "loadLocal", dst: oT, src: bs.ok, wasm: "i32" });
      condInstrs.push({ k: "binop", dst: okC, op: "and", wasm: "i32", lhs: cT, rhs: oT });
      tail = okC;
    }
    const andT = newLocal("$vec.c", "i32");
    condInstrs.push({ k: "binop", dst: andT, op: "and", wasm: "i32", lhs: cond, rhs: tail });
    cond = andT;
  }
  if (alignCond !== undefined) {
    const aT = newLocal("$vec.n", "i32");
    const aC = newLocal("$vec.c2", "i32");
    condInstrs.push({ k: "loadLocal", dst: aT, src: alignCond, wasm: "i32" });
    condInstrs.push({ k: "binop", dst: aC, op: "and", wasm: "i32", lhs: cond, rhs: aT });
    cond = aC;
  }
  const main: Extract<IrInstr, { k: "while" }> = {
    k: "while",
    condInstrs,
    cond,
    body,
  };

  // -- the tail: the original loop, moved whole (its own cond, body and
  //    +1 step — exactly the scalar semantics for the elements the
  //    windows do not cover).
  const tail: Extract<IrInstr, { k: "while" }> = {
    k: "while",
    condInstrs: plan.mirNode.condInstrs,
    cond: plan.mirNode.cond,
    body: plan.mirNode.body,
  };
  return [...prelude, main, tail];
}

/**
 * THE FIXED-ARRAY WINDOWS' rewrite: the loop is replaced by straight-line
 * windows over the frame slots plus the original loop as the re-based
 * tail. One window per `step` members: the window's image assembles from
 * `step` member reads (the splat of lane 0, one replace-lane per further
 * lane — the assembly IS the window load, because a value-struct receiver
 * has no memory to load from and the compile-time trip count needs no
 * runtime bounds), the body's lane ops ride the images exactly as the loop
 * shapes spell them, and the stores scatter the image back with lane
 * extracts + `groupSet`s. The reduction chains each window's lanes onto
 * the accumulator in the scalar order, window after window — the same
 * exact-order law the loop shapes keep, bit-identical for every op the
 * REDUCIBLE table admits. The scalar loop's carrier plumbing (the row
 * copies the legalization re-spelled into the body) is replayed verbatim
 * after the windows — the windows spell direct `groupSet`s, and the tail
 * and the reads after the loop must see the row the scalar left. The tail
 * is the original loop moved whole, re-based at `start + windows * step`:
 * its dispatches and check profile stay the scalar's own for the elements
 * the windows do not cover, and the counter's post-loop value stays the
 * bound, exactly as the scalar left it.
 */
function emitFixRewrite(fn: IrFunc, plan: OirVecPlan): IrInstr[] {
  const fix = plan.fix!;
  const { kSlot, step, flavor, fam, vectors, stores, reduce, start } = plan;
  const lanes = fam;
  const scalarWasm = scalarWasmOf(flavor);
  const windows = Math.floor((fix.bound - start) / step);
  const newLocal = (name: string, wasm: "i32" | "f32" | "f64" | "i64" | "v128"): number => newTempLocal(fn, name, wasm);
  const out: IrInstr[] = [];

  for (let w = 0; w < windows; w++) {
    const base = start + w * step;
    /** The v128 slot each planned value's image landed in for THIS window
     * (fresh per window: the member reads differ). */
    const images = new Map<OirValue, number>();

    const imageOf = (v: OirValue): number | undefined => {
      const cached = images.get(v);
      if (cached !== undefined) return cached;
      const p = vectors.get(v);
      if (p === undefined) return undefined;
      let img: number | undefined;
      switch (p.kind) {
        case "fixLoad": {
          // The assembly: step member reads, the splat of lane 0, one
          // replace-lane per further lane.
          const laneTs: number[] = [];
          for (let j = 0; j < step; j++) {
            const laneT = newLocal("$vec.fl", scalarWasm);
            out.push({ k: "groupGet", dst: laneT, src: p.groupSlot, member: p.memberBase + base + j, wasm: scalarWasm });
            laneTs.push(laneT);
          }
          let acc = newLocal("$vec.fv", "v128");
          out.push({ k: "simdSplat", dst: acc, src: laneTs[0]!, lanes });
          for (let j = 1; j < step; j++) {
            const next = newLocal("$vec.fv", "v128");
            out.push({ k: "simdReplaceLane", dst: next, src: acc, value: laneTs[j]!, lane: j, lanes });
            acc = next;
          }
          img = acc;
          break;
        }
        case "splatConst": {
          const cT = newLocal("$vec.c", p.wasm);
          out.push({ k: "const", dst: cT, wasm: p.wasm, value: p.value });
          img = newLocal("$vec.splat", "v128");
          out.push({ k: "simdSplat", dst: img, src: cT, lanes });
          break;
        }
        case "splatLocal": {
          img = newLocal("$vec.splat", "v128");
          out.push({ k: "simdSplat", dst: img, src: p.slot, lanes });
          break;
        }
        case "op": {
          const ins = p.raw;
          if (ins.k === "binop") {
            const lane = laneOpOf(ins.op, ins.wasm, flavor)!;
            const l = imageOf(p.operands[0]!);
            if (l === undefined) return undefined;
            img = newLocal("$vec.op", "v128");
            const count = p.count;
            if (count !== undefined && count.kind === "countConst") {
              const cT = newLocal("$vec.c", "i32");
              out.push({ k: "const", dst: cT, wasm: "i32", value: count.value });
              out.push({ k: "binop", dst: img, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
            } else if (count !== undefined && count.kind === "countLocal") {
              const cT = count.wrap === true ? newLocal("$vec.c", "i32") : count.local;
              if (count.wrap === true) {
                out.push({ k: "convertInt", dst: cT, src: count.local, to: "i32" });
              }
              out.push({ k: "binop", dst: img, op: lane.lane as never, wasm: "v128", lhs: l, rhs: cT });
            } else {
              const r = imageOf(p.operands[1]!);
              if (r === undefined) return undefined;
              out.push({ k: "binop", dst: img, op: lane.lane as never, wasm: "v128", lhs: l, rhs: r });
            }
          } else {
            const s = imageOf(p.operands[0]!);
            if (s === undefined) return undefined;
            const lane = laneUnopOf(ins.op, ins.wasm, flavor)!.lane;
            img = newLocal("$vec.op", "v128");
            out.push({ k: "unop", dst: img, op: lane as never, wasm: "v128", src: s });
          }
          break;
        }
        default:
          // A memory-window plan cannot reach the fix rewrite (those
          // candidates take emitRewrite at the function's top).
          return undefined;
      }
      images.set(v, img!);
      return img;
    };

    // The window loads first, then the lane ops (the vectors map preserves
    // the body's producer order), then the stores — or, in the reduction
    // shape, the image's lane extracts chained onto the accumulator in the
    // scalar order.
    for (const [v, p] of vectors) {
      if (p.kind !== "fixLoad") continue;
      if (imageOf(v) === undefined) return [plan.mirNode]; // unreachable
    }
    for (const [v, p] of vectors) {
      if (p.kind !== "op") continue;
      if (imageOf(v) === undefined) return [plan.mirNode]; // unreachable
    }
    if (reduce !== undefined) {
      const v = imageOf(reduce.root);
      if (v === undefined) return [plan.mirNode]; // unreachable
      // acc op l0 op l1 ... — exactly the scalar loop's order of operations
      // within the window, and the accumulator's row hands the chain to
      // the next window: window after window, one scalar sequence.
      let sum = reduce.accSlot;
      for (let lane = 0; lane < step; lane++) {
        const lT = newLocal("$vec.lane", scalarWasm);
        out.push({ k: "simdExtractLane", dst: lT, src: v, lane, lanes });
        const sT = newLocal("$vec.sum", reduce.wasm);
        out.push({ k: "binop", dst: sT, op: reduce.op as never, wasm: reduce.wasm, lhs: sum, rhs: lT });
        sum = sT;
      }
      out.push({ k: "storeLocal", dst: reduce.accSlot, src: sum, wasm: reduce.wasm });
    } else {
      for (const store of stores) {
        const v = imageOf(store.value);
        if (v === undefined) return [plan.mirNode]; // unreachable
        const fb = store.fix!;
        for (let j = 0; j < step; j++) {
          const laneT = newLocal("$vec.fl", scalarWasm);
          out.push({ k: "simdExtractLane", dst: laneT, src: v, lane: j, lanes });
          out.push({ k: "groupSet", dst: fb.groupSlot, member: fb.memberBase + base + j, src: laneT, wasm: scalarWasm });
        }
      }
    }
  }

  // The carriers: the row plumbing the scalar loop refreshed every
  // iteration (the case suffixes' storeLocal chains and the joins' own),
  // replayed verbatim — the windows spelled direct `groupSet`s the
  // plumbing never sees, and the tail's body and the reads after the loop
  // name the carrier rows.
  for (const c of fix.carriers) {
    out.push({ ...c } as IrInstr);
  }

  // The tail: the original loop, moved whole and re-based past the windows
  // (its own cond, body and +1 step — exactly the scalar semantics for the
  // elements the windows do not cover).
  if (windows > 0) {
    const rT = newLocal("$vec.fr", "i32");
    out.push({ k: "const", dst: rT, wasm: "i32", value: start + windows * step });
    out.push({ k: "storeLocal", dst: kSlot, src: rT, wasm: "i32" });
  }
  const tail: Extract<IrInstr, { k: "while" }> = {
    k: "while",
    condInstrs: plan.mirNode.condInstrs,
    cond: plan.mirNode.cond,
    body: plan.mirNode.body,
  };
  return [...out, tail];
}
