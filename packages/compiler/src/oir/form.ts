/**
 * The optimization IR: structured SSA with explicit block arguments, built
 * one MIR function body at a time (spec/internals/optimization-ir.md,
 * decisions 1 and 2). This module is the form itself: the construction
 * (`lowerToOir`), the dominance and use-def queries the dataflow passes
 * consume, and nothing else — the declared-law rewrites live in fold.ts,
 * the materialization back to MIR in legalize.ts, the pipeline pass in
 * constprop.ts.
 *
 * The laws the construction declares, clause by clause (the record's
 * decision 3, at step 2's modeled surface):
 *
 * - Ownership: heap-typed slot traffic (`dup`, `drop`, heap
 *   `loadLocal`/`storeLocal`/`declareLocal`, and every call's heap
 *   arguments) materializes VERBATIM — the form never reorders,
 *   duplicates or deletes a move, a bump or a release, so the RC
 *   discipline of the input body is exactly the RC discipline of the
 *   legalized body (`verifyRcBalance` re-checks it after the pass, like
 *   after every IR pass). Scalar slot plumbing
 *   (`loadLocal`/`storeLocal`/`declareLocal` over a non-heap slot)
 *   dissolves into def-use edges: a slot read becomes a direct data
 *   dependency on the value that wrote it, which is the whole point of
 *   the form — copy propagation stops being a pass and becomes the
 *   representation.
 * - Effects: only the declared-pure ops take part in rewrites — `binop`
 *   (never the trapping division/remainder shapes, never an
 *   overflow-checked spelling, never a narrow-masked result), `unop`,
 *   `convert`, `convertInt`, `reinterpret`, over non-heap operands only.
 *   Everything else is opaque to the rewrites and passes through once,
 *   in order.
 * - Traps: the modeled surface carries none — a trapping shape (division,
 *   remainder, an overflow check) is neither folded nor commoned (the
 *   fold and GVN tables refuse it), so a trap's path and record are the
 *   input body's own.
 * - Float and order: float arithmetic folds only by the fold table's
 *   finiteness law (every operand and the result finite; `-1.0 * 0.0`
 *   folds to `-0.0`; a NaN operand never folds through) and the
 *   order-sensitive float ops (`div`, `fmin`, `fmax`, `copysign`) never
 *   common (the NaN-payload law keeps every float answer bit-for-bit).
 * - Bails: conversion is all-or-nothing per function. The remaining
 *   refusals are the function-level machinery the form cannot see (an
 *   extern has no body; the guarded-defer replays reference the body
 *   from outside it) and the invariant laws (a slot read with no
 *   incoming definition on a heap or group row — a plain scalar row's
 *   read is the wasm local's zero-init, modeled; a block argument
 *   missing on an edge; a loop join without its header argument; an
 *   instruction kind the modeled surface does not carry). Everything
 *   else the language lowers — `if`/`while`/`switch`/`blockScope` with
 *   block arguments, the break/continue/leave edges, the loop-carried
 *   borrowed receivers, a condition region's nested control, the
 *   value-struct `mut self` writeback channel, the labeled
 *   break/continue flag protocol, the dead tail after a fully diverged
 *   construct — converts, and no function declines for any of it (the
 *   census over the whole corpus holds zero declines, any reason). No
 *   partial conversion ever reaches legalization.
 *
 * Round-trip law: `legalizeOir(lowerToOir(fn))` re-materializes a
 * structured MIR body that answers identically — same stdout, same exit,
 * same leaks, same traps — through the REAL `emitWasm`, with fresh block
 * -argument slots appended to the local list. Byte identity is NOT the
 * law (the dissolved scalar plumbing alone changes the spelling); the
 * semantic parity plus the RC balance re-check is. The law is IDEMPOTENT
 * over the construction's own output: every substrate pass converts
 * MIR -> structured SSA -> legalized MIR, so the SECOND conversion of an
 * already-converted body — the composition every two-pass pipeline
 * spells — must answer as the once-converted one. Three spellings the
 * first legalize emits (and the lowerer spells beside them) demanded
 * their own clauses: a zero-init read's hand-off spells the row copy
 * (the value's meaning is "read the row itself"; only the declared-
 * uninitialized slot's undef stores stay skipped), the read-synthesis
 * law keys on the current block's structural reachability (a total
 * match's zero-edge join deadens the dead tail it feeds — the chain of
 * joins fed only by unreachable joins — never the live continuations
 * the walk returns to), and a declared-uninitialized SCALAR row's live
 * read is the zero-init read (a scalar declare materializes nothing; a
 * heap or group read before any write still refuses). The twice
 * -converted pins live in oir-constprop.test.ts's twice-converted
 * describe; the differential gate over the whole corpus is the
 * acceptance line.
 *
 * The construction, the dominance computation and every walk over the
 * form are ITERATIVE — an explicit frame stack, never one JS frame per
 * nesting level. Lowered match arms nest one `if` per arm and the soak
 * pins hold 20000-arm matches and 60000-deep inline trees: a recursive
 * form threw `RangeError` past ~6500 levels, and a `RangeError` is NOT
 * an `OirBail` — it would kill the compile instead of declining the
 * function.
 */

import { IrFunc, IrInstr, IrLocal } from "../ir.js";
import { groupTypeMembers, isGuardedSpanRowType, type WasmVal } from "../types.js";
import { walkInstrs, writerOf } from "../irwalk.js";

/** Thrown by the construction on any shape the modeled surface does not carry.
 * `reason` is the stable census key the pass's per-reason bail tally reads. */
export class OirBail extends Error {
  constructor(
    readonly reason: string,
    detail?: string,
  ) {
    super(detail === undefined ? reason : `${reason}: ${detail}`);
  }
}

/** Does the body (nested control included) carry a `while`? The step-2
 * pass's surface-law pre-scan — see `oirConstprop` for the law and its
 * measured evidence: the construction models the loop (this form's own
 * shape evidence and the migration's steps 3-6 stand on it), but the
 * production pass declines it while the downstream loop passes still
 * read the lowerer's loop spelling. */
export function bodyBearsWhile(body: IrInstr[]): boolean {
  let found = false;
  walkInstrs(body, (instr) => {
    if (instr.k === "while") found = true;
  });
  return found;
}

/* ------------------------------------------------------------------ */
/* The form                                                            */
/* ------------------------------------------------------------------ */

/** One SSA value: a def. `slot` is the MIR slot its legalized form
 * lives in — its defining instruction's own destination for instruction
 * values, a fresh slot for block arguments. Block arguments carry
 * `carriedSlot`: the MIR slot whose value they hold. */
export interface OirValue {
  id: number;
  kind: "instr" | "param" | "undef";
  /** The owning block (the def's home). */
  block: OirBlock;
  slot: number;
  type: WasmVal;
  heap: boolean;
  /** Block arguments only: the MIR slot whose value the argument carries. */
  carriedSlot?: number;
  instr?: OirInstr;
  /** The zero-init reads only (a scalar slot read with no incoming
   * definition — see `readSlot`): the value's meaning IS "read the row
   * itself", so a hand-off spelling this value across an edge must spell
   * the row copy, not skip the store the way the declared-uninitialized
   * slot's undef does. The dead-walk syntheses and the declared-uninit
   * declares leave the mark off — their stores stay skipped. */
  zeroInit?: true;
}

/** One SSA instruction: a MIR instruction whose operand slots became
 * value edges. `raw` carries the original instruction verbatim; the
 * legalizer patches only the operand slots. `dead` marks a rewrite's
 * victim (a folded or commoned pure op) that legalization skips. */
export interface OirInstr {
  id: number;
  k: IrInstr["k"];
  raw: IrInstr;
  operands: OirValue[];
  dst: OirValue | null;
  /** A `call`'s extra-results writeback value (`raw.dst2`), when the site
   * carries one. The write is invisible to the single-`dst` shape, so it
   * rides its own value: the slot is the raw's own `dst2` row, the value
   * materializes verbatim with the instruction. */
  dst2?: OirValue;
  /** A step-hook call's slot-to-row pairs (`raw.debugStep` sites only):
   * the conversion env at the site, flattened `[slot, row, ...]` — the
   * row each source binding's value lives in at this point of the
   * converted body. The materializer copies it onto the emitted call so
   * the emitter spills the LIVE rows into the frame's shadow block: the
   * metadata's lowering-era slots go stale the moment the row spread
   * hands a carried binding across block arguments (the debugger's park
   * read the pre-loop values forever without it). */
  debugStepRows?: number[];
  block: OirBlock;
  dead: boolean;
}

/** One CFG edge: the predecessor's terminator hands `args` (parallel to
 * the successor's `params`) across; `env` is the slot-to-value map the
 * predecessor's side of the edge sees, snapshotted when the edge was
 * registered — a `PEnv` node, the persistent environment's immutable
 * record (see its note: the snapshots share their ancestry, so an edge
 * registration copies nothing). `flow` records why the edge exists — the
 * legalizer reads it back into the structured spelling. */
export interface OirEdge {
  pred: OirBlock;
  succ: OirBlock;
  env: PEnv;
  args: OirValue[];
  flow: "fall" | "enter" | "latch" | "brk" | "continue" | "leave" | "case";
  /** A brk edge's hand-offs into the loop's carrier slots: one store of
   * the brk path's own value into the header argument's row, for every
   * slot the loop's exit reads whose brk value differs from the carrier.
   * The values are references so the rewrites (GVN among them) keep the
   * stores' operands current; the legalize spells them right before the
   * brk — exactly where the legacy spelling writes a break arm's
   * hand-off. */
  spill?: Array<{ dst: OirValue; src: OirValue }>;
}

export type OirEnter =
  | {
      kind: "while";
      header: OirBlock;
      /** The loop's body chain (the branch continuation installs it). */
      bodyChain: OirBlock[];
      /** The block holding the loop's own branch — the header itself for
       * a flat condition, the condition region's last block otherwise.
       * The branch continuation patches it in once the condition's walk
       * has named its end block. */
      branch?: OirBlock;
      /** The condition region's chain, last block = the branch. The
       * legalizer spells the `while`'s `condInstrs` from it. */
      condChain?: OirBlock[];
    }
  | { kind: "scope"; bodyChain: OirBlock[] };

export type OirTerm =
  | { k: "jump"; edge: OirEdge; enter?: OirEnter }
  | {
      k: "branch";
      shape: "if";
      cond: OirValue;
      t: OirEdge;
      f: OirEdge;
      thenChain: OirBlock[];
      elseChain: OirBlock[];
    }
  | {
      k: "branch";
      shape: "while";
      cond: OirValue;
      t: OirEdge;
      f: OirEdge;
      bodyChain: OirBlock[];
      /** The loop's header — the block the enter edge targets and the
       * latch returns to. For a flat condition this is the branch block
       * itself; for a condition carrying nested control it is the first
       * block of the condition region (the branch block ends it). */
      header: OirBlock;
      /** The condition region's own chain, last block = the branch block:
       * every block the condition's walk created, in materialization
       * order. The legalizer spells the `while`'s `condInstrs` from it. */
      condChain: OirBlock[];
    }
  | {
      k: "branch";
      shape: "switch";
      cond: OirValue;
      base: number;
      /** One edge per arm, cases in tag order then the fallback — the
       * dispatch's multi-way branch, the seal's block arguments carrying
       * the arms' disagreeing values to the join. */
      edges: OirEdge[];
      caseChains: OirBlock[][];
      fallbackChain: OirBlock[];
    }
  | { k: "return"; val: OirValue | null }
  | { k: "unreachable" };

export interface OirBlock {
  id: number;
  label: string;
  instrs: OirInstr[];
  term: OirTerm | null;
  /** The block arguments (the phi equivalent), in order. */
  params: OirValue[];
  edgesIn: OirEdge[];
  /** The slot map this block hands forward (a sealed join adopts it). */
  envOut: PEnv | null;
  /** Structural reachability, maintained as the walk builds: the entry
   * starts reachable and an edge from a reachable block marks the
   * successor. The walk's read law keys on it — a read the CURRENT block
   * cannot receive (no reachable inflow) synthesizes its value instead of
   * refusing, because nothing there executes; the dead tail after a
   * fully diverged construct (a total match's residual drop/return
   * spelling — every arm returned and the join took no edge) and the
   * chains of fall edges out of unreachable joins spell through it. A
   * live continuation — the scope's cont after its body's `leaveBlock`,
   * the code past a sealed join — has a reachable inflow and reads
   * defined values, so a builder-wide sticky dead flag can never
   * substitute: it stayed on across live continuations and spelled every
   * later LIVE hand-off of the function as skipped (the twice-converted
   * bodies met exactly that shape). */
  reachable: boolean;
}

export interface OirFunc {
  entry: OirBlock;
  /** The function body's chain — the block sequence the walk continues
   * through (joins, loop exits and scope continuations append here). */
  entryChain: OirBlock[];
  blocks: OirBlock[];
  /** Every value, in creation order. */
  values: OirValue[];
  /** The MIR local table the construction read (params included). */
  locals: IrLocal[];
  /** Immediate dominators, keyed by block id (entry maps to itself). */
  idom: Map<number, OirBlock>;
  /** Dominator-tree children, keyed by block id. */
  domChildren: Map<number, OirBlock[]>;
  /**
   * The instrumented build's step-site spill rows: the rows the sites'
   * slot-to-row snapshots name for the frame's spillable locals (the
   * bindings — the metadata's non-temp slots), collected while the
   * conversion stamped the pairs. The optimizer's treatments read this as
   * the step sites' own use set — the spill each site spells reads these
   * rows at the park, so a row here may not lose its definition (the
   * DCE/GVN may not kill it, the legalizer's carrier re-homing may not
   * retarget it, the emitter's write-once folds may not defer its store).
   * Absent on every body without step sites — every release build — so
   * the guards that consult it are inert there.
   */
  stepSpillRows?: Set<number>;
}

/* ------------------------------------------------------------------ */
/* The persistent environment                                          */
/* ------------------------------------------------------------------ */

/**
 * The walk's slot-to-value environment is PERSISTENT with structural
 * sharing, because a plain `Map` copied whole at every edge registration,
 * arm install, arm-end record and join adoption makes the conversion
 * quadratic: the env holds one entry per slot ever defined on the path (a
 * long body defines a slot per temporary, so the env grows with the
 * body), and a body with C control constructs copies it C times —
 * O(body x constructs) map entries per function, in time and in memory
 * (the gate probe's profile: registerEdge 25%, seal 21%, runAfter 19%,
 * buildScope 12%, GC 17%).
 *
 * The walk mutates a small pending overlay; freezing the overlay into the
 * chain is the snapshot, an O(1)-ish cons of one chunk. Every recorded
 * environment (an edge's `env`, a join's `envOut`, an arm-end record) is
 * an immutable node sharing its ancestry, so an edge registration copies
 * nothing: registering two edges of one branch shares one node, and a
 * join whose edges agree adopts the shared node outright. Joins resolve
 * only the DELTA each edge carries since the construct's fork point
 * (`entriesSince`) — the slots no edge redefined agree through the shared
 * ancestry without ever being enumerated, which is what keeps the seal
 * off the body-length factor. Deep chains flatten their ancestry into a
 * path-copying slot trie, so a read stays cheap and the flattened tries
 * themselves share structure across flattens.
 *
 * The observable behavior is unchanged by the sharing: the recorded
 * environments answer the same reads, and `flat()` — the one
 * materialization iteration consumers see — comes out in FIRST-DEFINITION
 * order (each slot at the position of its first write in the walk), the
 * order a plain map's own iteration gives. The order is load-bearing for
 * one reader: the vectorizer's env-bridge fallback scan picks the first
 * slot holding a value, and the first-defined row is the value's origin
 * row (before its later dissolved copies). The sequence is stamped at the
 * first `envWrite` per slot (`envFirstSeq`, reset per converted function)
 * and `flat()` sorts on it.
 */

const ENV_DELETED = Symbol("oir.env-deleted");
/** The row-cell mark: a slot whose value is path-dependent at this join —
 * defined (or still held) on some incoming paths, consumed or never
 * written on the others. The env entry carries no value; the mark names
 * the MIR row as the truth (the materialized reads spell the row itself,
 * which holds the writing paths' stores — exactly the MIR semantics, the
 * same law a scalar row's zero-init read carries). A read at a mark
 * synthesizes the row-cell value instead of refusing; a row with no
 * entry and no mark on ANY path still refuses (the decision-1 net: a
 * never-defined heap or group read is a bug, not a cell). */
const ENV_ROWCELL = Symbol("oir.env-rowcell");
type EnvVal = OirValue | typeof ENV_DELETED | typeof ENV_ROWCELL;

/** A frozen write chunk: the overlay one snapshot froze. */
type EnvChunk = Map<number, EnvVal>;

const ENV_TRIE_WIDTH = 32;
const ENV_TRIE_MASK = ENV_TRIE_WIDTH - 1;
const ENV_TRIE_SHIFT = 5;
/** Frozen chunks a chain node holds before the ancestry flattens. */
const ENV_CHAIN_WIDTH = 8;

/** One leaf of the slot trie (a leaf carries its key: the split path needs it). */
class EnvLeaf {
  constructor(
    readonly key: number,
    readonly val: EnvVal,
  ) {}
}

class EnvBranch {
  constructor(readonly slots: (EnvBranch | EnvLeaf | undefined)[]) {}
}

function trieGet(n: EnvBranch | EnvLeaf | undefined, key: number): EnvVal | undefined {
  let cur = n;
  let shift = 0;
  while (cur !== undefined) {
    if (cur instanceof EnvLeaf) return cur.key === key ? cur.val : undefined;
    cur = cur.slots[(key >>> shift) & ENV_TRIE_MASK];
    shift += ENV_TRIE_SHIFT;
  }
  return undefined;
}

/** The digits of both keys collide this deep: split one level further down. */
function trieSplit(e: EnvLeaf, key: number, shift: number, leaf: EnvLeaf): EnvBranch {
  const iE = (e.key >>> shift) & ENV_TRIE_MASK;
  const iN = (key >>> shift) & ENV_TRIE_MASK;
  if (iE !== iN) {
    const slots: (EnvBranch | EnvLeaf | undefined)[] = new Array(ENV_TRIE_WIDTH).fill(undefined);
    slots[iE] = e;
    slots[iN] = leaf;
    return new EnvBranch(slots);
  }
  const slots: (EnvBranch | EnvLeaf | undefined)[] = new Array(ENV_TRIE_WIDTH).fill(undefined);
  slots[iN] = trieSplit(e, key, shift + ENV_TRIE_SHIFT, leaf);
  return new EnvBranch(slots);
}

/** Path-copying set: returns the new root, shares every untouched branch. */
function trieSet(
  n: EnvBranch | EnvLeaf | undefined,
  key: number,
  shift: number,
  leaf: EnvLeaf,
): EnvBranch | EnvLeaf {
  if (n === undefined) return leaf;
  if (n instanceof EnvLeaf) return n.key === key ? leaf : trieSplit(n, key, shift, leaf);
  const slots = n.slots.slice();
  const i = (key >>> shift) & ENV_TRIE_MASK;
  slots[i] = trieSet(n.slots[i], key, shift + ENV_TRIE_SHIFT, leaf);
  return new EnvBranch(slots);
}

function trieForEach(n: EnvBranch | EnvLeaf | undefined, fn: (key: number, val: EnvVal) => void): void {
  if (n === undefined) return;
  if (n instanceof EnvLeaf) {
    fn(n.key, n.val);
    return;
  }
  for (const s of n.slots) trieForEach(s, fn);
}

/** How many joins fell back to the whole-env union scan because an edge's
 * environment did not descend from the construct's fork point. The delta
 * seal's completeness rides the ancestry, so the tally is a validation
 * surface: it must hold 0 over the corpus and the suites. */
let penvFallbackTally = 0;

/** The fallback tally's reader (the probes and the tests assert 0). */
export function penvAncestryFallbacks(): number {
  return penvFallbackTally;
}

/** The slot's first-definition sequence in the current walk — the order
 * the old plain-Map environments iterated in (first insertion wins the
 * position; overwrites keep it). Stamped at the first write per slot;
 * reset per converted function (the Builder's constructor clears it —
 * the compiler walks one function at a time). */
let envSeqCounter = 0;
const envFirstSeq = new Map<number, number>();

function envSeqOf(slot: number): number {
  let s = envFirstSeq.get(slot);
  if (s === undefined) {
    s = envSeqCounter++;
    envFirstSeq.set(slot, s);
  }
  return s;
}

/**
 * One recorded environment: an immutable node of the delta chain. `get`
 * walks the node's own frozen chunks newest-first, then either the node's
 * flattened ancestry trie or the parent node, so a read costs a couple of
 * hash probes no matter how long the body. Snapshot capture (`envSnap`
 * on the builder) conses one chunk; a chain of `ENV_CHAIN_WIDTH` chunks
 * flattens its ancestry into a trie whose path copies share every
 * untouched branch, so flattens never rebuild the whole map either. The
 * node is read-only by construction — the only way to "change" a recorded
 * environment is `withEntries`, which returns a new node sharing this
 * one's ancestry.
 */
class PEnv {
  static readonly EMPTY = new PEnv(null, [], null);

  private constructor(
    readonly parent: PEnv | null,
    readonly chunks: EnvChunk[],
    /** The ancestry trie — set only on a flatten node, where it covers the
     * parent chain's content completely (chunks included). */
    readonly trie: EnvBranch | EnvLeaf | null,
  ) {
    this.flatCache = null;
    this.unorderedCache = null;
    this.valueSlotCache = undefined;
  }

  get(key: number): OirValue | undefined {
    let n: PEnv | null = this;
    while (n !== null) {
      const chunks = n.chunks;
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i]!;
        if (c.has(key)) {
          const v = c.get(key)!;
          return v === ENV_DELETED || v === ENV_ROWCELL ? undefined : v;
        }
      }
      if (n.trie !== null) {
        const v = trieGet(n.trie, key);
        return v === undefined || v === ENV_DELETED || v === ENV_ROWCELL ? undefined : v;
      }
      n = n.parent;
    }
    return undefined;
  }

  has(key: number): boolean {
    return this.get(key) !== undefined;
  }

  /** The raw mark this environment carries for `key`: ENV_ROWCELL or
   * ENV_DELETED when the nearest entry is that mark, undefined for a value
   * or an absent slot. Both marks are observable — the read path consults
   * them to re-derive the row instead of refusing. */
  markOf(key: number): typeof ENV_ROWCELL | typeof ENV_DELETED | undefined {
    let n: PEnv | null = this;
    while (n !== null) {
      const chunks = n.chunks;
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i]!;
        if (c.has(key)) {
          const v = c.get(key)!;
          return v === ENV_ROWCELL || v === ENV_DELETED ? v : undefined;
        }
      }
      if (n.trie !== null) {
        const v = trieGet(n.trie, key);
        return v === ENV_ROWCELL || v === ENV_DELETED ? v : undefined;
      }
      n = n.parent;
    }
    return undefined;
  }

  /** Whether the nearest entry for `key` is the delete marker — the path
   * held a value and consumed it (a move's source, a call argument's
   * hand-off, an earlier release). Only the drop path consults it: a
   * whole-row release of a consumed row is the row's own null-cell
   * release (see the drop case), while a value read of the same state
   * still refuses. */
  consumedOf(key: number): boolean {
    let n: PEnv | null = this;
    while (n !== null) {
      const chunks = n.chunks;
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i]!;
        if (c.has(key)) return c.get(key) === ENV_DELETED;
      }
      if (n.trie !== null) return trieGet(n.trie, key) === ENV_DELETED;
      n = n.parent;
    }
    return false;
  }

  /** The chain state with one more frozen chunk. The chunk is ADOPTED
   * (not copied) — the caller hands over a map it discards. */
  consedChunk(chunk: EnvChunk): PEnv {
    if (chunk.size === 0) return this;
    const chunks = [...this.chunks, chunk];
    if (chunks.length > ENV_CHAIN_WIDTH) {
      // Flatten: the new node's trie carries this node's whole ancestry,
      // so reads below stop here and the chain never grows past the width.
      return new PEnv(this, [chunk], flattenTrieOf(this));
    }
    return new PEnv(this, chunks, null);
  }

  /** This environment with `entries` applied (values may be the delete
   * marker). Pure: the receiver is untouched. */
  withEntries(entries: Iterable<[number, EnvVal]>): PEnv {
    const c: EnvChunk = new Map();
    for (const [k, v] of entries) c.set(k, v);
    if (c.size === 0) return this;
    return this.consedChunk(c);
  }

  /** The writes this environment carries relative to `base` — the slots
   * every path through it redefined, consumed or added since the fork.
   * Returns null when `base` is not an ancestor (the caller's fallback:
   * the whole-env union scan). The walk is oldest-first, so later writes
   * win in the merged map exactly as the live overlay's would. */
  entriesSince(base: PEnv): Map<number, EnvVal> | null {
    const layers: EnvChunk[][] = [];
    let n: PEnv | null = this;
    let found = false;
    while (n !== null) {
      if (n === base) {
        found = true;
        break;
      }
      if (n.chunks.length > 0) layers.push(n.chunks);
      n = n.parent;
    }
    if (!found) return null;
    const out = new Map<number, EnvVal>();
    for (let i = layers.length - 1; i >= 0; i--) {
      for (const c of layers[i]!) for (const [k, v] of c) out.set(k, v);
    }
    return out;
  }

  /** The whole environment as a plain map (memoized), in whatever order
   * the trie/chunk walk yields — NO first-definition sort. Private: the
   * consumers that only index or group the content (the reverse bridge
   * index below) walk it once and resolve their own ordering; only the
   * first-definition-order consumers pay the comparator's sort (flat()). */
  private flatUnordered(): Map<number, OirValue> {
    let m = this.unorderedCache;
    if (m !== null) return m;
    const content = new Map<number, OirValue>();
    if (this.trie !== null) {
      trieForEach(this.trie, (k, v) => {
        if (v !== ENV_DELETED && v !== ENV_ROWCELL) content.set(k, v);
      });
    } else if (this.parent !== null) {
      for (const [k, v] of this.parent.flatUnordered()) content.set(k, v);
    }
    for (const c of this.chunks) {
      for (const [k, v] of c) {
        if (v === ENV_DELETED || v === ENV_ROWCELL) content.delete(k);
        else content.set(k, v);
      }
    }
    m = content;
    this.unorderedCache = m;
    return m;
  }

  /** The whole environment as a plain map (iteration support; memoized),
   * in FIRST-DEFINITION order — see the class note: the vectorizer's
   * fallback scan picks the first slot holding a value, and first-defined
   * is what the old insertion-ordered maps picked. */
  flat(): Map<number, OirValue> {
    let m = this.flatCache;
    if (m !== null) return m;
    const content = this.flatUnordered();
    const entries = [...content];
    for (const [k] of entries) envSeqOf(k); // pre-stamp before the comparator reads
    entries.sort((a, b) => envSeqOf(a[0]) - envSeqOf(b[0]));
    m = new Map(entries);
    this.flatCache = m;
    return m;
  }

  /** The first-defined slot whose row holds `v`: the exact answer the
   * vectorizer's env-bridge scan names (its fallback's first hit, in
   * flat()'s first-definition order — the stamps are unique per slot, so
   * "first in the sort" and "smallest stamp" are the same slot), answered
   * from one linear index walk instead of a whole-environment scan per
   * lookup. Memoized on the node: the env is immutable, so the map never
   * goes stale, and env nodes two loops share answer from one build.
   * Absent = undefined. */
  firstSlotOfValue(v: OirValue): number | undefined {
    let m = this.valueSlotCache;
    if (m === undefined) {
      m = new Map<OirValue, number>();
      const seqs = new Map<number, number>();
      for (const [slot, val] of this.flatUnordered()) {
        const cur = m.get(val);
        if (cur === undefined) {
          m.set(val, slot);
          seqs.set(slot, envSeqOf(slot));
        } else {
          const s = envSeqOf(slot);
          if (s < seqs.get(cur)!) {
            m.set(val, slot);
            seqs.set(slot, s);
          }
        }
      }
      this.valueSlotCache = m;
    }
    return m.get(v);
  }

  /** A standalone environment over a plain map (the fallback seal's
   * builder). */
  static fromMap(m: Map<number, OirValue>): PEnv {
    let t: EnvBranch | EnvLeaf | undefined;
    for (const [k, v] of m) t = trieSet(t, k, 0, new EnvLeaf(k, v));
    return new PEnv(null, [], t ?? null);
  }

  /* Iteration support (the vectorizer's env-bridge fallback scan and the
   * seals' completeness nets): the memoized flat map's iterators, in
   * slot-ascending order. The hot paths never materialize it. */

  get size(): number {
    return this.flat().size;
  }

  keys(): MapIterator<number> {
    return this.flat().keys();
  }

  [Symbol.iterator](): MapIterator<[number, OirValue]> {
    return this.flat()[Symbol.iterator]();
  }

  private flatCache: Map<number, OirValue> | null;
  private unorderedCache: Map<number, OirValue> | null;
  private valueSlotCache: Map<OirValue, number> | undefined;
}

/** The trie covering `n`'s full content (its chunks and its ancestry),
 * sharing any trie an ancestor flatten already built. */
function flattenTrieOf(n: PEnv): EnvBranch | EnvLeaf {
  let t: EnvBranch | EnvLeaf | undefined = n.trie ?? undefined;
  if (t === undefined && n.parent !== null) t = flattenTrieOf(n.parent);
  for (const c of n.chunks) {
    for (const [k, v] of c) t = trieSet(t, k, 0, new EnvLeaf(k, v));
  }
  return t!;
}

/* ------------------------------------------------------------------ */
/* Construction: structured MIR -> SSA blocks with block arguments     */
/* ------------------------------------------------------------------ */

interface LoopCtx {
  header: OirBlock;
  exit: OirBlock;
}

/** The write target slot of any instruction, when it writes one — the
 * complete table (the shared `writerOf` covers the pass-local subset the
 * legacy walks matched; the construction's carried-slot discovery and
 * the facts layer need every kind). `dst2` names the call's extra-results
 * writeback row, a second written slot of the same site. */
export function instrWriter(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "constAddr":
    case "loadStaticString":
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "binop":
    case "unop":
    case "simdSplat":
    case "simdExtractLane":
    case "simdReplaceLane":
    case "simdBitSelect":
    case "simdShuffle":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "loadPacked":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "enumInit":
    case "groupInit":
    case "groupGet":
    case "groupSet":
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
      return instr.dst ?? instr.dst2;
    case "callIndirect":
      return instr.dst;
    default:
      return undefined;
  }
}

/* The walk's frames. One frame = one flat instruction list under
 * construction, with the builder state to install when it becomes the
 * stack's top (arms, loop bodies, condition regions, scope bodies) and
 * the post-walk continuation that closes the construct's flow. The
 * install applies exactly once (the frame's first visit); a frame the
 * machine returns to after its children completed resumes with the
 * builder's live state — which the children's continuations set up. */
interface Frame {
  instrs: IrInstr[];
  i: number;
  install: {
    env: PEnv;
    cur: OirBlock;
    chain: OirBlock[];
    closed: boolean;
    pushLoop?: LoopCtx;
    pushScope?: OirBlock;
  } | null;
  after: After;
  /** The chain walked into a `__rho_trap` call: the runtime never
   * returns, so the rest of this frame's list is dead and the chain's end
   * contributes NO edge (a switch fallback's trap arm must not
   * become a join inflow whose env lacks the arms' defined slots). */
  dead?: boolean;
}

type After =
  | { k: "none" }
  | { k: "closeFall"; join: OirBlock; armEnds?: PEnv[] }
  | {
      k: "ifJoin";
      join: OirBlock;
      envAt: PEnv;
      chain: OirBlock[];
      /** Every arm's end env, in completion order — an arm that diverged
       * (a `return`, a `break`) contributed its env at the divergence, the
       * shape an all-arms-diverge join merges so the walk past the join
       * reads defined slots (the join itself is unreachable; the merge is
       * a spelling convenience, never a reachable value). */
      armEnds: PEnv[];
    }
  | {
      k: "switchJoin";
      join: OirBlock;
      headEnv: PEnv;
      chain: OirBlock[];
      armEnds: PEnv[];
    }
  | { k: "scopeEnd"; cont: OirBlock; savedChain: OirBlock[]; base: PEnv }
  | {
      k: "whileBranch";
      raw: Extract<IrInstr, { k: "while" }>;
      header: OirBlock;
      bodyHead: OirBlock;
      exit: OirBlock;
      entryEnv: PEnv;
      savedChain: OirBlock[];
    }
  | {
      k: "whileEnd";
      header: OirBlock;
      exit: OirBlock;
      entryEnv: PEnv;
      /** The condition region's end env — the fork point the exit's edges
       * descend from (the false edge carries it directly, the brk edges
       * descend through the body). The exit's delta seal reads the edges'
       * writes since it. */
      branchEnv: PEnv;
      savedChain: OirBlock[];
    };

class Builder {
  blocks: OirBlock[] = [];
  values: OirValue[] = [];
  /** The working environment: the frozen persistent node (the state every
   * recorded edge env shares) plus the pending overlay the walk mutates.
   * A snapshot freezes the overlay into the chain — see the PEnv note. */
  private envNode: PEnv = PEnv.EMPTY;
  private envOver: Map<number, EnvVal> = new Map();
  cur: OirBlock;
  chain: OirBlock[];
  loops: LoopCtx[] = [];
  scopes: OirBlock[] = [];
  closed = false;
  idom: Map<number, OirBlock> = new Map();
  domChildren: Map<number, OirBlock[]> = new Map();
  private vid = 0;
  private iid = 0;
  private fresh = 0;
  private stack: Frame[] = [];
  /** The step sites' spill rows, collected while the site calls' snapshots
   * stamp (see OirFunc.stepSpillRows). Undefined until the first site. */
  stepSpillRows: Set<number> | undefined = undefined;

  constructor(
    readonly slotTypes: Map<number, IrLocal>,
    readonly freshBase: number,
  ) {
    // The first-definition sequence is per converted function (the
    // compiler walks one function at a time).
    envFirstSeq.clear();
    envSeqCounter = 0;
    this.cur = this.newBlock("entry", true);
    this.chain = [this.cur];
  }

  /* The working environment's four verbs. All reads go through `envRead`
   * (overlay first, then the frozen chain); writes and consumes land in
   * the overlay; `envSnap` freezes the overlay into the persistent chain
   * and returns the node to record (an edge env, an arm install, an
   * arm-end record). Snapshots with an empty overlay return the node
   * itself, so consecutive captures share one object — a branch's two
   * edges, a switch's every case edge, an if's both arm installs all
   * carry the SAME node, which is what lets a join adopt it outright. */

  envRead(slot: number): OirValue | undefined {
    const v = this.envOver.get(slot);
    if (v !== undefined) return v === ENV_DELETED || v === ENV_ROWCELL ? undefined : v;
    return this.envNode.get(slot);
  }

  /** The mark for `slot` in the working environment: whether the nearest
   * entry (overlay first, then the frozen chain) is the row-cell mark or
   * the delete marker. The read path consults it when the value read came
   * back undefined — either mark turns the read into the row's own cell
   * read instead of the refusal. */
  envMark(slot: number): ReturnType<PEnv["markOf"]> {
    const v = this.envOver.get(slot);
    if (v !== undefined) return v === ENV_ROWCELL || v === ENV_DELETED ? v : undefined;
    return this.envNode.markOf(slot);
  }

  /** Whether the working environment's nearest entry for `slot` is the
   * delete marker (the consumed state — see `PEnv.consumedOf`). The drop
   * path consults it after the value read came back empty. */
  private envConsumed(slot: number): boolean {
    const v = this.envOver.get(slot);
    if (v !== undefined) return v === ENV_DELETED;
    return this.envNode.consumedOf(slot);
  }

  /** The whole-row release read (the `drop` law): a release of a consumed
   * row reads the row's zeroed cell — the null-cell release — while every
   * other state rides `readSlot` unchanged (see the drop case for the
   * full law; the guarded `dropGuarded` carries its own broader null-safe
   * read). */
  private releaseRead(slot: number): OirValue {
    if (this.envRead(slot) === undefined && this.envConsumed(slot)) {
      return this.deadValue(slot, true);
    }
    return this.readSlot(slot);
  }

  envWrite(slot: number, v: OirValue): void {
    envSeqOf(slot); // stamp the slot's first-definition position (the class note)
    this.envOver.set(slot, v);
  }

  /** A consumed slot stops being a value (a move's source, a dropped row). */
  envConsume(slot: number): void {
    this.envOver.set(slot, ENV_DELETED);
  }

  /** Freeze the pending overlay into the chain; the returned node is the
   * immutable record of the current state. */
  envSnap(): PEnv {
    if (this.envOver.size === 0) return this.envNode;
    const node = this.envNode.consedChunk(this.envOver);
    this.envOver = new Map();
    this.envNode = node;
    return node;
  }

  /** Replace the working environment wholesale (a join's adoption, a
   * frame's install). The overlay discards: the joined state is the
   * record. */
  envAdopt(node: PEnv): void {
    this.envNode = node;
    this.envOver = new Map();
  }

  /** The whole working environment (the frozen node plus the pending
   * overlay) as a plain map in first-definition order — the step-hook
   * stamp's view: the slot-to-row pairs the debug materializer consumes. */
  envEntries(): Map<number, OirValue> {
    const m = new Map(this.envNode.flat());
    for (const [slot, v] of this.envOver) {
      if (v === ENV_DELETED || v === ENV_ROWCELL) m.delete(slot);
      else m.set(slot, v);
    }
    return m;
  }

  newBlock(label: string, reachable = false): OirBlock {
    const b: OirBlock = {
      id: this.blocks.length,
      label,
      instrs: [],
      term: null,
      params: [],
      edgesIn: [],
      envOut: null,
      reachable,
    };
    this.blocks.push(b);
    return b;
  }

  newValue(block: OirBlock, slot: number, type: WasmVal, heap: boolean, kind: OirValue["kind"]): OirValue {
    const v: OirValue = { id: this.vid++, kind, block, slot, type, heap };
    this.values.push(v);
    return v;
  }

  /** The local table row for a slot (params included). */
  slotType(slot: number): IrLocal {
    const l = this.slotTypes.get(slot);
    if (l === undefined) throw new OirBail("slot-not-in-table", `slot ${slot} is not in the local table`);
    return l;
  }

  /**
   * Is the CURRENT BLOCK unreachable — every path into it diverged (each
   * arm of a construct returned, broke out or trapped, or the construct's
   * join took no edge at all), so nothing here executes and the residual
   * spelling may read slots the arms consumed — the tail drop of a
   * scrutinee dup after a total match, the return of a result carrier no
   * arm wrote. A read at such a position synthesizes an undefined value
   * (or tolerates the declared-uninitialized one) instead of refusing the
   * function: the read never runs, and the legalizer re-spells the raw
   * instruction verbatim either way, so the materialized body is the body
   * the lowerer spelled. The state keys on the block's structural
   * reachability (see OirBlock.reachable — the entry starts reachable, an
   * edge from a reachable block marks the successor, and an unreachable
   * block's own out-edges never mark), so a live continuation — the
   * scope's cont after its body's `leaveBlock`, the code past a sealed
   * join — reads defined values, and a builder-wide sticky dead flag can
   * never substitute for it: a sticky flag stayed on across live
   * continuations and spelled every later LIVE hand-off of the function
   * as skipped (the twice-converted bodies met exactly that shape). Live
   * reads (before any construct fully diverged) still refuse exactly as
   * the record's bail law states.
   */
  private get spellDead(): boolean {
    return !this.cur.reachable;
  }

  /** Read a slot through the environment — the def-use edge. */
  readSlot(slot: number): OirValue {
    const v = this.envRead(slot);
    if (v === undefined) {
      if (this.spellDead) return this.deadValue(slot);
      // The join marks: a join whose incoming paths disagree left a mark
      // instead of a value, and either mark makes the read re-derive the
      // row — the materialized instruction spells the row itself, which
      // holds the writing paths' stores and nothing on the paths that
      // never wrote it — exactly the MIR semantics, the same law the
      // scalar zero-init read carries. The row-cell mark is the partial
      // move: the row held (or written) on some paths, consumed or never
      // written on the others (the post-RC bodies meet it on every
      // partial-move join: the release drop of a binding one arm moved
      // and the sibling arm kept reads the row on the keep path only).
      // The delete marker is the same disagreement one step later — the
      // one-walk env resolved the row consumed on every path it saw,
      // while the MIR still names the row (the release drop whose row the
      // finer ownership walk held maybe at this point, a read the
      // insert-side blessing guarantees names a live word on the paths
      // that run it); the row's own cell is the exact spelling either
      // way. The value node is an undefined one (never folded, never
      // commoned, unique per read), marked `zeroInit` so hand-offs spell
      // the row copy.
      if (this.envMark(slot) !== undefined) return this.deadValue(slot, true);
      // The wasm local's zero-init read. A row that is not a heap slot
      // starts every execution at the wasm zero — the lowerer's labeled
      // break/continue flag spells its `flag != 0` test before the flag's
      // first store and relies on exactly that — so a read with no
      // incoming definition on a non-heap row is well-defined, not a
      // refused shape. The scalar rows met it first; the guarded inline
      // enum's group rows joined them when the inline layout made the
      // group a set of plain non-heap words (a tag word beside its member
      // words, every one a wasm local) — the row's reads under the match
      // arms' tag guard read those words either way. The value node is an
      // undefined one (never folded, never commoned, unique per read),
      // marked `zeroInit`: the construction proves no write precedes the
      // read on this path, but a loop's next iteration may carry a row
      // the one-walk env does not model, and the materialized code reads
      // the row itself — the mark keeps the legalizer spelling the row
      // across hand-offs too, where an unmarked undef's stores stay
      // skipped. A HEAP row's read before any write has no defined
      // meaning — that read still refuses the function (the record's
      // bail law, decision 1).
      const l = this.slotTypes.get(slot);
      if (l !== undefined && !l.heap) {
        return this.deadValue(slot, true);
      }
      throw new OirBail("read-undefined", `slot ${slot} read with no incoming definition`);
    }
    if (v.kind === "undef") {
      if (this.spellDead) {
        this.cellSlots.add(slot);
        return v;
      }
      // A non-heap row's declared-uninitialized read is the zero-init
      // read too: the wasm local starts every execution at zero and a
      // non-heap declare materializes nothing, so the row holds the zero
      // until a store writes it — the same law a read with no env entry
      // carries. (The twice-converted bodies reach this shape where the
      // first legalize spells carriers the lowerer declared without an
      // initializer; the guarded inline enum's group rows reach it under
      // their match arms' tag guard.) A HEAP row's read before any write
      // has no defined meaning — that read still refuses the function
      // (the record's bail law, decision 1).
      const l = this.slotTypes.get(slot);
      if (l !== undefined && !l.heap) {
        return this.deadValue(slot, true);
      }
      throw new OirBail("read-before-write", `slot ${slot} read before any write`);
    }
    return v;
  }

  /**
   * The cell-semantic slots: every slot a read synthesized as undefined.
   * Such a read spells the row itself — and the row's writes dissolve
   * when they are plain scalar plumbing, so a dissolved write to a cell
   * slot must materialize again or the row the read spells holds nothing
   * (the flag protocol's `flag = 1` before the labeled break, the reset
   * before the brk). `materializeCellWrites` runs once after the walk.
   */
  private cellSlots = new Set<number>();

  /** The dissolved scalar writes, recorded for the cell fixup: every
   * `loadLocal`/`storeLocal`/`declareLocal` the walk dissolved into a
   * value edge, with the position it would have occupied. */
  private dissolvedWrites: { raw: IrInstr; dst: number; value: OirValue; block: OirBlock; at: number }[] = [];

  /** A fresh undefined value for one slot, in the current (dead) block. A
   * fresh value per read: two dead reads never common, and neither ever
   * carries a def the fold could fold through. The slot joins the cell
   * set — its dissolved writes materialize after the walk. The zero-init
   * reads (a live scalar read with no incoming definition, the
   * declared-uninitialized one included) mark the value `zeroInit` — its
   * hand-offs spell the row copy (see the mark's doc). */
  private deadValue(slot: number, zeroInit?: true): OirValue {
    const l = this.slotType(slot);
    this.cellSlots.add(slot);
    const v = this.newValue(this.cur, slot, l.wasm === "none" ? "i32" : l.wasm, l.heap, "undef");
    if (zeroInit) v.zeroInit = true;
    return v;
  }

  /** The cell fixup: re-materialize every dissolved write to a slot some
   * read synthesized as undefined. The instruction lands at the exact
   * position the dissolve occupied (the walk's stream order), spelling
   * the original raw with the form's own operand patch — the row the
   * synthesized reads spell now holds what the original body's stores
   * put there, on every path that runs them. Per block the insertions
   * apply newest position first, so the recorded indices stay valid. */
  materializeCellWrites(): void {
    const chosen = this.dissolvedWrites
      .filter((rec) => this.cellSlots.has(rec.dst))
      .sort((a, b) => a.block.id - b.block.id || b.at - a.at);
    for (const rec of chosen) {
      const l = this.slotTypes.get(rec.dst);
      if (l === undefined) continue; // unreachable: the dissolve checked the row
      const dst = this.newValue(rec.block, rec.dst, l.wasm === "none" ? "i32" : l.wasm, l.heap, "instr");
      const s: OirInstr = {
        id: this.iid++,
        k: rec.raw.k,
        raw: rec.raw,
        operands: [rec.value],
        dst,
        block: rec.block,
        dead: false,
      };
      dst.instr = s;
      rec.block.instrs.splice(rec.at, 0, s);
    }
  }

  /** A block argument for `slot`, living in a fresh MIR slot. */
  newParam(block: OirBlock, slot: number): OirValue {
    const l = this.slotType(slot);
    // A borrowed receiver's slot is initialized to its borrowed state by
    // rc-insert off its own table row; the fresh block-argument row copies
    // that state (legalize's row spread keeps the mark), so the edge
    // stores into it are the same non-owning rebinds the original row's
    // would be — the borrowed view is carried, never owned, and the
    // frame end releases nothing.
    const width: WasmVal = l.wasm === "none" ? "i32" : l.wasm;
    const p = this.newValue(block, this.freshBase + this.fresh++, width, l.heap, "param");
    p.carriedSlot = slot;
    block.params.push(p);
    return p;
  }

  /** The walk's driver: the frame stack over the function body. Every
   * construct's flow closes in its own frame's continuation, so no walk
   * ever recurses. The read-synthesis mode keys on the current block's
   * structural reachability (see `spellDead`), so a dead tail's state
   * never leaks past the live continuation the walk resumes at. */
  run(instrs: IrInstr[]): void {
    this.stack = [{ instrs, i: 0, install: null, after: { k: "none" } }];
    while (this.stack.length > 0) {
      const fr = this.stack[this.stack.length - 1]!;
      if (fr.install !== null) {
        const inst = fr.install;
        fr.install = null;
        this.envAdopt(inst.env);
        this.cur = inst.cur;
        this.chain = inst.chain;
        this.closed = inst.closed;
        if (inst.pushLoop !== undefined) this.loops.push(inst.pushLoop);
        if (inst.pushScope !== undefined) this.scopes.push(inst.pushScope);
      }
      if (fr.i >= fr.instrs.length) {
        this.stack.pop();
        this.runAfter(fr.after);
        continue;
      }
      const raw = fr.instrs[fr.i++]!;
      if (fr.dead) continue; // the chain trapped: the rest is dead
      switch (raw.k) {
        case "if":
          this.buildIf(raw);
          break;
        case "while":
          this.buildWhile(raw);
          break;
        case "switch":
          this.buildSwitch(raw);
          break;
        case "blockScope":
          this.buildScope(raw);
          break;
        case "return": {
          this.advanceIfClosed();
          const val = raw.src !== undefined ? this.readSlot(raw.src) : null;
          this.cur.term = { k: "return", val };
          this.closed = true;
          fr.dead = true;
          break;
        }
        case "brk": {
          this.advanceIfClosed();
          const loop = this.loops[this.loops.length - 1];
          if (loop === undefined) throw new OirBail("brk-outside-loop", "break outside a loop");
          this.closeJump(loop.exit, "brk");
          fr.dead = true;
          break;
        }
        case "continue": {
          this.advanceIfClosed();
          const loop = this.loops[this.loops.length - 1];
          if (loop === undefined) throw new OirBail("continue-outside-loop", "continue outside a loop");
          this.closeJump(loop.header, "continue");
          fr.dead = true;
          break;
        }
        case "leaveBlock": {
          this.advanceIfClosed();
          const cont = this.scopes[this.scopes.length - 1];
          if (cont === undefined) throw new OirBail("leave-outside-scope", "leaveBlock outside a blockScope");
          this.closeJump(cont, "leave");
          fr.dead = true;
          break;
        }
        case "unreachable": {
          this.advanceIfClosed();
          this.cur.term = { k: "unreachable" };
          this.closed = true;
          fr.dead = true;
          break;
        }
        default:
          this.leaf(raw);
          break;
      }
    }
  }

  /** A frame's post-walk continuation: the construct's flow closes here,
   * with the builder state the walk left behind. */
  private runAfter(after: After): void {
    switch (after.k) {
      case "none":
        return;
      case "closeFall": {
        after.armEnds?.push(this.envSnap());
        if (this.closed) return;
        const edge = this.registerEdge(this.cur, after.join, "fall");
        this.cur.term = { k: "jump", edge };
        this.closed = true;
        return;
      }
      case "ifJoin": {
        this.cur = after.join;
        this.chain = after.chain;
        if (after.join.edgesIn.length === 0) {
          // Every arm's flow left the construct (a `return` in each): the
          // join is unreachable and takes no block arguments, but the walk
          // past it still reads slots — the merged arm-end env keeps those
          // reads on defined values, and the reads it cannot keep (the
          // arms consumed the slot) ride the dead walk's synthesis: the
          // lowerer's residual tail never executes. The join takes no
          // reachable inflow, so the residual's reads synthesize by the
          // block's own reachability — and the walk's continuations hand
          // control to blocks whose inflows decide their own liveness.
          const merged = this.sealDiverged(after.join, after.armEnds, after.envAt);
          this.closed = false;
          this.envAdopt(merged);
          return;
        }
        this.seal(after.join, after.envAt);
        this.closed = false;
        this.envAdopt(after.join.envOut ?? after.envAt);
        return;
      }
      case "switchJoin": {
        this.cur = after.join;
        this.chain = after.chain;
        if (after.join.edgesIn.length === 0) {
          // Every case's flow left the construct: the join is unreachable
          // (see the ifJoin note — the dead walk takes the residual
          // reads).
          const merged = this.sealDiverged(after.join, after.armEnds, after.headEnv);
          this.closed = false;
          this.envAdopt(merged);
          return;
        }
        this.seal(after.join, after.headEnv);
        this.closed = false;
        this.envAdopt(after.join.envOut ?? after.headEnv);
        return;
      }
      case "scopeEnd": {
        this.scopes.pop();
        // The body's own flow may already have left (a `leaveBlock`, a
        // `return`, a `brk` ended the last block): the continuation seals
        // from the edges that actually arrived. Closing another jump here
        // would hang a phantom leave edge off a dead block — the spelling
        // would repeat the edge's hand-off stores after the terminator.
        if (!this.closed) this.closeJump(after.cont, "leave");
        this.cur = after.cont;
        this.chain = after.savedChain;
        this.closed = false;
        this.seal(after.cont, after.base);
        // A continuation no edge reached (the body's every path left) is
        // the dead walk's third door: the lowerer's residual spelling
        // after the scope reads slots the body consumed — its block keeps
        // no reachable inflow and the reads synthesize. A continuation
        // WITH edges is live: the cont's inflow is the body's own leave,
        // from a block the body's walk kept reachable, so the residual
        // reads defined values and the dead tail never leaks past it.
        this.envAdopt(after.cont.envOut ?? this.envSnap());
        return;
      }
      case "whileBranch": {
        // The condition region's walk is in: the branch lands on the block
        // the walk ended in (the header itself for a flat condition, the
        // region's last block otherwise). The region's chain is the
        // branch's `condChain` — the legalizer spells the `while`'s
        // condition from it — and the enter edge's record carries both,
        // patched in here now that the walk has named its end block.
        this.advanceIfClosed();
        const branchBlock = this.cur;
        const condChain = this.chain;
        const cond = this.readSlot(after.raw.cond);
        const headerEnv = this.envSnap();
        const t: OirEdge = { pred: branchBlock, succ: after.bodyHead, env: headerEnv, args: [], flow: "fall" };
        const f: OirEdge = { pred: branchBlock, succ: after.exit, env: headerEnv, args: [], flow: "fall" };
        after.bodyHead.edgesIn.push(t);
        after.exit.edgesIn.push(f);
        if (branchBlock.reachable) {
          after.bodyHead.reachable = true;
          after.exit.reachable = true;
        }
        // ONE array for the body chain: the term records it, the body
        // frame's walk appends to it, the enter's record carries it.
        const bodyChain: OirBlock[] = [after.bodyHead];
        branchBlock.term = {
          k: "branch",
          shape: "while",
          cond,
          t,
          f,
          bodyChain,
          header: after.header,
          condChain,
        };
        for (const e of after.header.edgesIn) {
          if (e.flow !== "enter") continue;
          const pt = e.pred.term;
          if (pt !== null && pt.k === "jump" && pt.enter?.kind === "while" && pt.enter.header === after.header) {
            pt.enter.branch = branchBlock;
            pt.enter.condChain = condChain;
            pt.enter.bodyChain = bodyChain;
          }
        }
        this.closed = true;
        // The body, inside the loop context (brk/continue resolve to it).
        // The end frame sits below the body frame: when the body's walk
        // completes, the end's continuation closes the loop.
        this.stack.push(
          {
            instrs: [],
            i: 0,
            install: null,
            after: {
              k: "whileEnd",
              header: after.header,
              exit: after.exit,
              entryEnv: after.entryEnv,
              branchEnv: headerEnv,
              savedChain: after.savedChain,
            },
          },
          {
            instrs: after.raw.body,
            i: 0,
            install: {
              env: headerEnv,
              cur: after.bodyHead,
              chain: bodyChain,
              closed: false,
              pushLoop: { header: after.header, exit: after.exit },
            },
            after: { k: "none" },
          },
        );
        return;
      }
      case "whileEnd": {
        this.loops.pop();
        // The body's own flow may already have left: a trailing `continue`
        // closed its own back edge, a trailing `brk`/`return` left the loop
        // entirely (no latch exists). Closing another jump here would hang
        // a phantom latch off a dead block.
        if (!this.closed) this.closeJump(after.header, "latch");
        // The back edges are in: fill the header's argument lists, then the
        // exit joins the false edge with every brk edge.
        this.sealPrecreated(after.header, after.entryEnv);
        // A body that can break joins the exit block from the false edge AND
        // every brk edge. The false edge's hand-off has no path-local
        // spelling position in structured MIR — the instructions after the
        // `while` run on brk exits too, so stores placed there would clobber
        // the break arms' own hand-offs. The exit therefore takes NO block
        // arguments: every value the exit reads routes through a loop
        // carrier slot — the header's argument for the slot, whose row the
        // enter/latch stores already maintain on the non-brk paths — and
        // each brk edge records a spill of its own value into that carrier
        // right before the brk. A slot the loop does not carry (the body
        // writes it only on brk paths) gains a trivial carrier argument so
        // a dedicated row exists to spill into.
        const brkEdges = after.exit.edgesIn.filter((e) => e.flow === "brk");
        if (brkEdges.length > 0) {
          // The slots that can disagree across the exit's edges are exactly
          // the edges' writes since the branch env — the shared ancestry
          // (the pre-loop and condition-region state) agrees by identity.
          const slots = new Set<number>();
          let fellBack = false;
          for (const e of after.exit.edgesIn) {
            const d = e.env.entriesSince(after.branchEnv);
            if (d === null) {
              fellBack = true;
              break;
            }
            for (const s of d.keys()) slots.add(s);
          }
          if (fellBack) {
            penvFallbackTally++;
            for (const e of after.exit.edgesIn) for (const s of e.env.keys()) slots.add(s);
          }
          for (const slot of slots) {
            const vals = after.exit.edgesIn.map((e) => e.env.get(slot));
            if (vals.some((v) => v === undefined)) continue; // the seal's own law judges these
            const distinct = new Set(vals.map((v) => v!.id));
            if (distinct.size < 2) continue;
            let carrier = after.header.params.find((p) => p.carriedSlot === slot);
            if (carrier === undefined) {
              carrier = this.newParam(after.header, slot);
              after.header.envOut = after.header.envOut!.withEntries([[slot, carrier]]);
              this.fillArgs(after.header);
            }
            for (const e of after.exit.edgesIn) {
              const own = e.env.get(slot)!;
              e.env = (e.env as PEnv).withEntries([[slot, carrier]]);
              if (e.flow !== "brk" || own.id === carrier.id) continue;
              (e.spill ??= []).push({ dst: carrier, src: own });
            }
          }
        }
        this.cur = after.exit;
        this.seal(after.exit, after.branchEnv);
        this.chain = after.savedChain;
        this.closed = false;
        this.envAdopt(after.exit.envOut ?? after.entryEnv);
        return;
      }
    }
  }

  /** Append one leaf instruction, dissolving scalar slot plumbing. */
  leaf(raw: IrInstr): void {
    this.advanceIfClosed();
    const push = (operands: OirValue[], dst: OirValue | null, dst2?: OirValue): OirInstr => {
      const s: OirInstr = { id: this.iid++, k: raw.k, raw, operands, dst, block: this.cur, dead: false };
      if (dst !== null) dst.instr = s;
      if (dst2 !== undefined) {
        s.dst2 = dst2;
        dst2.instr = s;
      }
      this.cur.instrs.push(s);
      return s;
    };
    /** The value an instruction's write defines: the row's own facts. */
    const dstValue = (slot: number, heapOverride?: boolean): OirValue => {
      const l = this.slotType(slot);
      const heap = heapOverride ?? l.heap;
      return this.newValue(this.cur, slot, l.wasm === "none" ? "i32" : l.wasm, heap, "instr");
    };
    /** Whether the row is one scalar word — the only shape whose plumbing
     * may dissolve into the value edge. A GROUP row (value struct, fixed
     * array, inline enum) owns its words in place: its declaration and
     * assignments copy member-wise into the row's own slots, and later
     * member writes (`groupSet` through an index) mutate that row —
     * dissolving the copy would alias two rows the program mutates
     * independently, so every group-row plumbing materializes verbatim. */
    const scalarRow = (slot: number): boolean => {
      const l = this.slotType(slot);
      return groupTypeMembers(l.type) === undefined;
    };
    /** A consumed slot stops being a value: the MIR semantics moved the
     * reference into the site (a heap call argument, a field/payload
     * constructor's source, a receiver move's initializer), so the row's
     * env entry dies with it. Keeping the entry alive would let a later
     * read — most visibly a join's block-argument hand-off — spell the
     * moved row, and the RC discipline counts that second read as a
     * use-after-move (the balancer consumed the slot at the site). A
     * borrowed read (`borrowRecv`, `borrowArgs`) consumes nothing. */
    const consume = (slot: number): void => {
      const v = this.envRead(slot);
      if (v !== undefined && v.heap) this.envConsume(slot);
    };
    switch (raw.k) {
      case "loadLocal": {
        const src = this.readSlot(raw.src);
        if (src.heap || !scalarRow(raw.dst)) {
          // Heap slot plumbing materializes verbatim (an alias copy the
          // RC discipline sees): one SSA instruction, original slots. A
          // group row's load likewise: the copy feeds the row's own words.
          const l = this.slotType(raw.dst);
          const v = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, src.heap || l.heap, "instr");
          push([src], v);
          this.envWrite(raw.dst, v);
        } else {
          // Scalar plumbing dissolves: the read IS the value. The write
          // itself is recorded for the cell fixup — a slot some read
          // synthesized as undefined gets its stores back (see
          // materializeCellWrites).
          this.dissolvedWrites.push({ raw, dst: raw.dst, value: src, block: this.cur, at: this.cur.instrs.length });
          this.envWrite(raw.dst, src);
        }
        return;
      }
      case "declareLocal": {
        if (raw.init === undefined) {
          const l = this.slotType(raw.local);
          const v = this.newValue(this.cur, raw.local, l.wasm === "none" ? "i32" : l.wasm, l.heap, "undef");
          if (l.heap || isGuardedSpanRowType(l.type)) {
            // A heap slot's uninitialized declaration is the slot's HOMING
            // record — the inliner declares every call-site carrier before
            // its region exactly so the RC pass homes it outside the
            // region's frame (the region exit's drop walk reads it). Heap
            // traffic materializes verbatim, homing included; a GUARDED
            // span row's declaration materializes too — the row's embedded
            // handle counts ride the same homing law (a dissolved record
            // would home the carrier inside the region and the region exit
            // would release the return value before the continuation reads
            // it). Only a scalar declaration dissolves (a scalar owns
            // nothing).
            push([], v);
          }
          this.envWrite(raw.local, v);
          return;
        }
        const src = this.readSlot(raw.init);
        const l = this.slotType(raw.local);
        if (src.heap || l.heap || !scalarRow(raw.local)) {
          // A heap carrier materializes (the RC pass's write); a group
          // row's declaration materializes too — the copy fills the row's
          // own words, which later member writes mutate in place. The ROW's
          // heap fact decides, not the init edge's: a binding row is heap
          // whenever its type is, and the carrier names the object the row
          // holds — owned state by the row's own reference, borrowed state
          // by the owner chain's (the field-path binder's preheader view,
          // whose init edge is the untracked borrowed read, and the
          // rc-insert-flattened owned read alike). Reading the init edge's
          // flag here dissolved exactly the field-read bindings, and every
          // loop pass that asks the receiver value "do you pin the object"
          // refused the field path's accesses the treatment a local
          // binding's register rides — the access-path tax's root.
          const v = this.newValue(this.cur, raw.local, l.wasm === "none" ? "i32" : l.wasm, l.heap || src.heap, "instr");
          push([src], v);
          this.envWrite(raw.local, v);
          // Same self-move law as the heap store: a declaration whose init
          // is the row itself re-homes the row onto itself, and the write's
          // rebinding is the consumption — consuming the same slot again
          // would leave the row undefined on this path.
          if (raw.local !== raw.init) consume(raw.init);
        } else {
          // The scalar declaration dissolves; the write is recorded for
          // the cell fixup, like every dissolved scalar write.
          this.dissolvedWrites.push({ raw, dst: raw.local, value: src, block: this.cur, at: this.cur.instrs.length });
          this.envWrite(raw.local, src);
        }
        return;
      }
      case "storeLocal": {
        const src = this.readSlot(raw.src);
        const l = this.slotType(raw.dst);
        if (l.heap) {
          // A move: the value now lives in the destination slot; the
          // source slot is consumed (a later read would be a
          // use-after-move — a shape the original body cannot contain).
          //
          // The move writes the slot's LIVE row, not necessarily the
          // slot's home row: after a loop or a join the binding's current
          // value rides the block-argument row (the exit param's), and a
          // move spelled against the home row would leave that row's old
          // value live on a row nothing drops until its homing frame's
          // end — the strong release the source-level overwrite names
          // lands after every observer between here and the frame end.
          // The weak law is the sharpest witness: `w.upgrade()` must
          // answer None once the source program overwrote the last
          // strong reference, because the strong drop disposes the block
          // the weak handle still points at. Writing the live row keeps
          // the overwrite where the source spelled it for rc-insert's
          // overwrite drop too: the row's previous value dies AT the
          // store (drop hooks, dispose walks, free-list recycling — the
          // drop-timing observables all fire in order), never at the
          // frame end. Safe because a heap move leaves the old binding
          // unreachable — the env entry is this store to rebind, and no
          // other slot names the old value (every other spelling that
          // hands a heap value on creates its own row: dup, edge args,
          // declare-with-init).
          const current = this.envRead(raw.dst);
          const liveRow = current !== undefined && current.slot !== raw.dst ? current.slot : raw.dst;
          const v = this.newValue(this.cur, liveRow, raw.wasm, true, "instr");
          push([src], v);
          this.envWrite(raw.dst, v);
          // A SELF-MOVE (`storeLocal x, x` — the legalizer's brk spills
          // spell it whenever the spilled row already lives in the carrier
          // row) re-homes the row onto itself: the write's rebinding IS the
          // source's consumption, so consuming the same slot again would
          // kill the entry the write just made and leave the row undefined
          // on this path — a state the executed body never reaches (the
          // executed row keeps its value through a store onto itself). The
          // twice-converted bodies met exactly this shape: the re-walk
          // read the brk exits' carrier as undefined, the loop-exit seal
          // took the slot from every brk edge, and the continuation's
          // re-derived read spelled the entry row — the stale pre-loop
          // value — instead of the carrier's.
          if (raw.src !== raw.dst) this.envConsume(raw.src);
        } else if (!scalarRow(raw.dst)) {
          // A group row's store materializes: the member-wise copy fills
          // the row's own words, which later member writes mutate in
          // place — dissolving it would alias two independently mutated
          // rows. The copy does not consume the source (no move).
          const v = this.newValue(this.cur, raw.dst, raw.wasm, false, "instr");
          push([src], v);
          this.envWrite(raw.dst, v);
        } else {
          // The scalar store dissolves; the write is recorded for the cell
          // fixup (a slot some read synthesized as undefined gets its
          // stores back — the flag protocol's rows among them).
          this.dissolvedWrites.push({ raw, dst: raw.dst, value: src, block: this.cur, at: this.cur.instrs.length });
          this.envWrite(raw.dst, src);
        }
        return;
      }
      case "drop": {
        // The release reads the ROW CELL, not the value. When the path has
        // already consumed the row's value — the delete marker, spelled by
        // a move's source, a call argument's hand-off, an earlier release,
        // or by the join whose incoming paths all consumed the row (the
        // marker rides that join's env out) — the release is the row's own
        // null-cell release: the emitter's move-out law zeroes the cell
        // behind every consume (`zeroIfHeap` at every spill of a consumed
        // heap row) and `rho_drop(null)` is the runtime's documented
        // no-op, so the materialized release releases nothing, exactly
        // what the executed body does. The post-RC bodies spell this on
        // every writeback reassignment: the frame-end drop of a temp every
        // path moved onward (the enum mut-call writeback's string temps —
        // the shape the bail census caught on the arc-dial corpus). The
        // zeroInit mark keeps the value never-folded, never-commoned, its
        // hand-offs spelling the row copy — the same synthesis the
        // row-cell re-derivation spells. Every other state rides
        // `readSlot` unchanged: a value read of a consumed row still
        // refuses (reading the null as a value is the use-after-move the
        // language never spells), a declared-never-stored heap row's drop
        // keeps its read-before-write refusal, and a `dropField` still
        // refuses on the consumed state too (it dereferences the object to
        // reach the field — a null object has no field to release).
        //
        // A never-written row's release keeps the drop the original body
        // spells: the pre-RC release law's maybe-unwritten rows (the
        // loop-fresh fn-frame slots' per-iteration release, spelled on the
        // body ends and brk/continue exits their first assignment does not
        // reach) ride paths where the row still holds its wasm zero — and
        // the RC op range-checks the address it reads (the string-literal
        // pool's law: every address below the heap start is a no-op), so
        // the emitted code releases nothing. The operand names the row (the
        // legalize spells the drop from it); the env stays untouched — a
        // consumed mark on a row with no definition would misdescribe the
        // later reads there are none of. A row-cell join mark keeps the
        // existing re-derive path below; a plain scalar row keeps the
        // zero-init read path below too.
        const row = this.slotTypes.get(raw.local);
        const isRow = row !== undefined && (row.heap || groupTypeMembers(row.type) !== undefined);
        if (isRow && this.envRead(raw.local) === undefined && this.envMark(raw.local) === undefined) {
          push([this.deadValue(raw.local, true)], null);
          return;
        }
        const v = this.releaseRead(raw.local);
        push([v], null);
        this.envConsume(raw.local);
        return;
      }
      case "dropGuarded": {
        // The guarded twin of `drop`, and the NULL-SAFE release form by
        // design: the op expands `rho_drop` under the variant tag's guard
        // — `(mask >> tag) & 1` — then zeroes the word, so every env
        // state reads the row's own cell and releases nothing stale. A
        // live value rides the real release; a consumed row's zeroed cell
        // (the move-out law's zero behind the delete marker) and a row
        // the path never wrote (the wasm zero — the guard expands over
        // tag zero and releases null) both spell the same null face.
        // `rho_drop(null)` is the runtime's documented no-op. The plain
        // `drop` keeps its stricter laws (the decision-1 net: a
        // never-defined heap row's read is a bug, not a cell) — the
        // guarded form's guard IS its own init check. The never-written
        // face keeps the env untouched for the same reason the plain
        // drop's does.
        if (this.envRead(raw.local) === undefined && this.envMark(raw.local) === undefined) {
          push([this.deadValue(raw.local, true)], null);
          return;
        }
        const v = this.envRead(raw.local) ?? this.deadValue(raw.local, true);
        push([v], null);
        this.envConsume(raw.local);
        return;
      }
      case "dupGuarded": {
        // The guarded inline enum's handle-word bump (rc-insert's guarded
        // twin of `dupReg`): under the variant tag's guard the call bumps
        // the pointee's count — a +0 strong-count write on the object the
        // handle names, no slot traffic in the row, no SSA value defined
        // or consumed. The whole-group form's `reg` names a guarded group
        // row every producer (loadLocal/storeLocal/declareLocal's group
        // paths) materializes verbatim — the spelling rides row identity,
        // like dupReg's. The member form (rc-insert's guarded member read,
        // spelled right after the `groupGet` it bumps) reads the SOURCE
        // group's tag word under its guard, so the source rides the
        // def-use edge like any other memory reader's base — a rehomed
        // source (the handing-block patch) patches the raw `src` exactly
        // as the `groupGet` beside it does.
        if (raw.src !== undefined) {
          push([this.readSlot(raw.src)], null);
        } else {
          push([], null);
        }
        return;
      }
      case "dropFieldGuarded": {
        // The guarded twin of `dropField`: the field's embedded group
        // releases under the field's own tag word — the release
        // dereferences the object, so the object must be live (the plain
        // `readSlot` law, no consume — the object survives its field's
        // release).
        const operands = [this.readSlot(raw.local)];
        push(operands, null);
        return;
      }
      case "const": {
        // The value carries its ROW's heapness: a heap row's const is the
        // null value the row's type names (the trampoline wrappers' $tco.seed
        // temps). The flag is the consume model's own — the call consumes its
        // heap arguments, so a heap const passed twice must refuse the GVN
        // commoning that would fold three null seeds into one consumed slot
        // (the row model then reads one row consumed three times at the call
        // — the use-after-move the balance verifier throws on). A scalar
        // const stays non-heap and commons as before.
        const l = this.slotType(raw.dst);
        const v = this.newValue(this.cur, raw.dst, raw.wasm, l.heap, "instr");
        push([], v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "dup": {
        const src = this.readSlot(raw.src);
        const l = this.slotType(raw.dst);
        const width: WasmVal = l.wasm === "none" ? "i32" : l.wasm;
        const v = this.newValue(this.cur, raw.dst, width, true, "instr");
        push([src], v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "dupGuarded": {
        // The guarded count bump: the row's own word gains the count and
        // the row keeps its value — no destination slot, no move, no
        // write. The whole-group form names the slot, the member form the
        // read's source (`src` stays owned; the freshly loaded word gains
        // the count), so the def-use edge reads that row either way.
        push([this.readSlot(raw.src ?? raw.reg)], null);
        return;
      }
      case "binop":
      case "unop":
      case "convert":
      case "convertInt":
      case "reinterpret": {
        const operands: OirValue[] = [];
        for (const slot of leafOperandSlots(raw)) operands.push(this.readSlot(slot));
        const l = this.slotType(raw.dst);
        const v = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, false, "instr");
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "call": {
        // The extra-results channel (`dst2`, the value-struct `mut self`
        // method's writeback) is a SECOND written slot of the site: its
        // group value rides the instruction verbatim (the slot is the
        // raw's own row), its SSA value dissolves reads of it like any
        // scalar write.
        const operands: OirValue[] = [];
        for (const slot of raw.args) operands.push(this.readSlot(slot));
        let dst: OirValue | null = null;
        if (raw.dst !== undefined) {
          const l = this.slotType(raw.dst);
          dst = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, l.heap, "instr");
        }
        let dst2: OirValue | undefined;
        if (raw.dst2 !== undefined) {
          const l = this.slotType(raw.dst2);
          dst2 = this.newValue(this.cur, raw.dst2, l.wasm === "none" ? "i32" : l.wasm, l.heap, "instr");
        }
        const pushed = push(operands, dst, dst2);
        if (dst !== null && raw.dst !== undefined) this.envWrite(raw.dst, dst);
        if (dst2 !== undefined && raw.dst2 !== undefined) this.envWrite(raw.dst2, dst2);
        // The step-hook site's slot-to-row snapshot: the conversion env is
        // the one place that still knows which row each source binding's
        // value lives in (the row spread's fresh block-argument rows
        // included). The materializer copies the pairs onto the emitted
        // call; the emitter spills the LIVE rows into the frame's shadow
        // block instead of the metadata's lowering-era slots, which name
        // rows the carried bindings left behind at the first loop or join.
        if (raw.debugStep !== undefined) {
          const pairs: number[] = [];
          const prev = raw.debugStepRows;
          if (prev === undefined) {
            // The first conversion spells this body: the env keys are the
            // lowering's own slots, the metadata's numbers included.
            for (const [slot, value] of this.envEntries()) pairs.push(slot, value.slot);
          } else {
            // A later conversion re-spelled the body: its env keys are the
            // PREVIOUS materialization's rows (the rows the stores wrote),
            // so each pair follows its value — the row the binding lived
            // in becomes a slot here, and the env answers where it lives
            // now. A pair whose row the env no longer names keeps it (the
            // row is still the value's home; nothing re-keyed it).
            for (let i = 0; i + 1 < prev.length; i += 2) {
              const slot = prev[i]!;
              const prevRow = prev[i + 1]!;
              const moved = this.envRead(prevRow);
              pairs.push(slot, moved !== undefined ? moved.slot : prevRow);
            }
          }
          pushed.debugStepRows = pairs;
          // The spill rows the emitter will read at this park: the pairs'
          // rows whose key slot is one of the frame's spillable locals (a
          // binding — the metadata never spills a temporary). The
          // optimizer's treatments read the set as the step sites' own
          // use set: a row here must keep its definition above the park
          // (see OirFunc.stepSpillRows).
          const named = (this.stepSpillRows ??= new Set());
          for (let i = 0; i + 1 < pairs.length; i += 2) {
            const key = this.slotTypes.get(pairs[i]!);
            if (key === undefined || key.isTemp) continue;
            named.add(pairs[i + 1]!);
          }
        }
        // The call consumes its heap arguments (the balancer's model:
        // `borrowArgs` borrows them all, `borrowRecv` borrows only the
        // receiver, the rest move into the callee).
        if (raw.borrowArgs !== true) {
          const first = raw.borrowRecv === true ? 1 : 0;
          for (let a = first; a < raw.args.length; a++) consume(raw.args[a]!);
        }
        if (raw.func === "__rho_trap") {
          // The runtime's one noreturn call. Two residual shapes follow it,
          // and each keeps the model its consumers already judge:
          //
          // The frame ENDS at the call — the check group's trap arm the
          // bounds facts' recognizer reads, the switch fallback's nothing:
          // the block closes with the `unreachable` term after the call,
          // the chain's rest contributes no edge, and the join seals from
          // the live arms only, exactly the runtime's reachability (the
          // frame-dead mark skips what the flat list still names).
          //
          // Instructions FOLLOW the call in the same frame — the match's
          // trap tail (the zero store for the match-result row the lowerer
          // spells behind the call, then the arm's own trailing control):
          // the call stays a LEAF and the walk keeps spelling the
          // residual, so the materialized body judges exactly as the MIR
          // treatment's body judged — the residual writes land in the
          // arm-end env, the arm reaches its join ALIVE (the raw's own
          // trailing `unreachable` statement terminates it inside the
          // construct that spells it, never at the join), and the balance
          // law's merges read the same states they always read. Killing
          // the frame here ate the zero store, and the residual consume of
          // the never-written row then refused the balance verifier (the
          // answerOf shapes' `local84 consumed before initialization`).
          const top = this.stack[this.stack.length - 1]!;
          if (top.i >= top.instrs.length) {
            this.cur.term = { k: "unreachable" };
            this.closed = true;
            top.dead = true;
          }
        }
        return;
      }
      case "callIndirect": {
        // The callee, its table slot and every argument are consumed by
        // the site — the consumption rides the instruction verbatim.
        const operands: OirValue[] = [this.readSlot(raw.callee), this.readSlot(raw.slot)];
        for (const slot of raw.args) operands.push(this.readSlot(slot));
        const dst = raw.dst !== undefined ? dstValue(raw.dst) : null;
        push(operands, dst);
        if (dst !== null) this.envWrite(raw.dst!, dst);
        consume(raw.callee);
        consume(raw.slot);
        for (const slot of raw.args) consume(slot);
        return;
      }
      case "constAddr":
      case "loadStaticString": {
        const v = dstValue(raw.dst);
        push([], v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "concatN": {
        const operands = raw.pieces.map((p) => this.readSlot(p));
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        // A heap piece moves into the concatenation (the scalar pieces are
        // untracked values the balancer never consumes).
        for (let i = 0; i < operands.length; i++) {
          if (operands[i]!.heap) consume(raw.pieces[i]!);
        }
        return;
      }
      case "allocStruct": {
        const operands = raw.fields.map((f) => this.readSlot(f.src));
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        for (const f of raw.fields) consume(f.src);
        return;
      }
      case "allocEnum":
      case "enumInit": {
        const operands = raw.payloads.map((p) => this.readSlot(p.src));
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        for (const p of raw.payloads) consume(p.src);
        return;
      }
      case "allocClosure": {
        const operands = raw.captures.map((c) => this.readSlot(c.src));
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        for (const c of raw.captures) consume(c.src);
        return;
      }
      case "allocDyn": {
        const operands = [this.readSlot(raw.payload)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        consume(raw.payload);
        return;
      }
      case "groupInit": {
        const operands = raw.fields.map((f) => this.readSlot(f.src));
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        for (const f of raw.fields) consume(f.src);
        return;
      }
      case "groupGet": {
        const operands = [this.readSlot(raw.src)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "groupSet": {
        const operands = [this.readSlot(raw.src)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "simdSplat":
      case "simdExtractLane": {
        const operands = [this.readSlot(raw.src)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "simdReplaceLane": {
        const operands = [this.readSlot(raw.src), this.readSlot(raw.value)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "simdBitSelect": {
        const operands = [this.readSlot(raw.a), this.readSlot(raw.b), this.readSlot(raw.mask)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "simdShuffle": {
        const operands = [this.readSlot(raw.a), this.readSlot(raw.b)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "enumTag": {
        const operands = [this.readSlot(raw.local)];
        const v = dstValue(raw.dst);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "loadField":
      case "loadPayload": {
        const operands = [this.readSlot(raw.local)];
        // The load's own ownership flag decides: a non-borrowed heap read
        // defines an owned reference (the row's own heap state agrees); a
        // borrowed read defines an UNTRACKED alias — the reference belongs
        // to the field's slot, not to this frame, so the value dissolves
        // reads like a scalar and never rides an owned carrier.
        const v = dstValue(raw.dst, raw.heap === true && raw.borrowed !== true);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "loadPacked": {
        const operands = [this.readSlot(raw.addr)];
        const v = dstValue(raw.dst, raw.heap === true);
        push(operands, v);
        this.envWrite(raw.dst, v);
        return;
      }
      case "storeField": {
        const operands = [this.readSlot(raw.local), this.readSlot(raw.src)];
        push(operands, null);
        consume(raw.src);
        return;
      }
      case "storePacked": {
        const operands = [this.readSlot(raw.addr), this.readSlot(raw.src)];
        push(operands, null);
        consume(raw.src);
        return;
      }
      case "dropField": {
        const operands = [this.readSlot(raw.local)];
        push(operands, null);
        return;
      }
      case "dropFieldGuarded": {
        // The tag-guarded twin of `dropField` (rc-insert's release of a
        // struct field's embedded guarded enum before an overwriting
        // storeField): a real read of the receiver's row, nothing consumed
        // — the storeField's own case carries the row's state forward. It
        // is only ever spelled where the receiver is allocated, so the
        // never-written refusal readSlot throws is the standing law here.
        const operands = [this.readSlot(raw.local)];
        push(operands, null);
        return;
      }
      case "closureKeepAlive": {
        const operands = [this.readSlot(raw.src)];
        push(operands, null);
        return;
      }
      case "dupReg":
        // A register bump: no slot traffic at all, the spelling verbatim.
        push([], null);
        return;
      case "dupGuarded": {
        // The tag-guarded word bump (rc-insert's guarded copy law): the
        // slot's own word gains a count under the element tag's variant
        // guard. No slot traffic in the value model — the count lives in
        // the emitted code, never in the dataflow — so the spelling rides
        // the spelling verbatim like the dupReg bump. The member form reads
        // the source group's row for the def-use edge (the expansion loads
        // the member word from src's memory); src stays owned — a member
        // read never consumes the group. A never-written row's bump is the
        // range check's no-op; the guard word is the slot's hidden state,
        // never a tracked value.
        if (raw.src !== undefined) {
          const src = this.readSlot(raw.src);
          push([src], null);
        } else {
          push([], null);
        }
        return;
      }
      default:
        throw new OirBail(`unmodeled-kind:${raw.k}`, `unsupported instruction kind '${raw.k}'`);
    }
  }

  /** A `switch`'s multi-way branch: one edge per arm (the cases in tag
   * order, then the fallback), each arm walked on its own chain like an
   * `if`'s, and the arms' disagreeing values carried to the join as the
   * seal's block arguments. */
  private buildSwitch(raw: Extract<IrInstr, { k: "switch" }>): void {
    const cond = this.readSlot(raw.cond);
    this.advanceIfClosed();
    const head = this.cur;
    const headEnv = this.envSnap();
    const join = this.newBlock("join");
    this.chain.push(join);
    const edges: OirEdge[] = [];
    const caseChains: OirBlock[][] = [];
    const caseHeads: OirBlock[] = [];
    for (let ci = 0; ci < raw.cases.length; ci++) {
      const h = this.newBlock(`case${ci}`);
      const e: OirEdge = { pred: head, succ: h, env: headEnv, args: [], flow: "case" };
      h.edgesIn.push(e);
      if (head.reachable) h.reachable = true;
      edges.push(e);
      caseHeads.push(h);
      caseChains.push([h]);
    }
    const fbHead = this.newBlock("fallback");
    const fbEdge: OirEdge = { pred: head, succ: fbHead, env: headEnv, args: [], flow: "case" };
    fbHead.edgesIn.push(fbEdge);
    if (head.reachable) fbHead.reachable = true;
    edges.push(fbEdge);
    const fallbackChain: OirBlock[] = [fbHead];
    head.term = { k: "branch", shape: "switch", cond, base: raw.base, edges, caseChains, fallbackChain };
    this.closed = true;
    const parentChain = this.chain;
    const armEnds: PEnv[] = [];
    // Push deepest-first so the LIFO pops case 0, case 1, ... the
    // fallback, then the join's seal.
    this.stack.push({
      instrs: [],
      i: 0,
      install: null,
      after: { k: "switchJoin", join, headEnv, chain: parentChain, armEnds },
    });
    this.stack.push({
      instrs: raw.fallback,
      i: 0,
      install: { env: headEnv, cur: fbHead, chain: fallbackChain, closed: false },
      after: { k: "closeFall", join, armEnds },
    });
    for (let ci = raw.cases.length - 1; ci >= 0; ci--) {
      this.stack.push({
        instrs: raw.cases[ci]!.body,
        i: 0,
        install: { env: headEnv, cur: caseHeads[ci]!, chain: caseChains[ci]!, closed: false },
        after: { k: "closeFall", join, armEnds },
      });
    }
  }

  private buildIf(raw: Extract<IrInstr, { k: "if" }>): void {
    // The condition's instructions are the flat list's own prefix —
    // already walked into the current block; the `if` names the slot.
    const cond = this.readSlot(raw.cond);
    this.advanceIfClosed();
    const head = this.cur;
    const envAt = this.envSnap();
    const join = this.newBlock("join");
    this.chain.push(join);
    const thenHead = this.newBlock("then");
    const elseHead = this.newBlock("else");
    const t: OirEdge = { pred: head, succ: thenHead, env: envAt, args: [], flow: "fall" };
    const f: OirEdge = { pred: head, succ: elseHead, env: envAt, args: [], flow: "fall" };
    thenHead.edgesIn.push(t);
    elseHead.edgesIn.push(f);
    // The chains live in ONE array each: the term records the same array
    // the arm's walk appends to, so every block the walk creates inside
    // the arm legalizes inside the arm.
    const thenChain: OirBlock[] = [thenHead];
    const elseChain: OirBlock[] = [elseHead];
    head.term = { k: "branch", shape: "if", cond, t, f, thenChain, elseChain };
    // The arms' structural reachability: the branch's own edges — an arm
    // walked from a reachable head is reachable even when it diverges.
    if (head.reachable) {
      thenHead.reachable = true;
      elseHead.reachable = true;
    }
    this.closed = true;
    const parentChain = this.chain;
    const armEnds: PEnv[] = [];
    // Push deepest-first so the LIFO pops the then arm, the else arm,
    // then the join's seal — the same order the structured walk held.
    this.stack.push({
      instrs: [],
      i: 0,
      install: null,
      after: { k: "ifJoin", join, envAt, chain: parentChain, armEnds },
    });
    this.stack.push({
      instrs: raw.else,
      i: 0,
      install: { env: envAt, cur: elseHead, chain: elseChain, closed: false },
      after: { k: "closeFall", join, armEnds },
    });
    this.stack.push({
      instrs: raw.then,
      i: 0,
      install: { env: envAt, cur: thenHead, chain: thenChain, closed: false },
      after: { k: "closeFall", join, armEnds },
    });
  }

  private buildWhile(raw: Extract<IrInstr, { k: "while" }>): void {
    // The condition's instructions walk into the condition region — a
    // chain of blocks the walk opens under the loop context, ending at
    // the block the loop's own branch lands on. A condition carrying
    // nested control (the short-circuit `&&`/`||` spelling, an inlined
    // call's early-return region) builds its own blocks inside the
    // region and the branch lands after them; nothing is orphaned,
    // because the branch never overwrites a condition block's
    // terminator — it closes the region's last block.
    this.advanceIfClosed();
    const header = this.newBlock("header");
    const bodyHead = this.newBlock("body");
    const exit = this.newBlock("exit");
    this.chain.push(exit);
    const savedChain = this.chain;
    // One array for the loop's body: the term records it, the walk below
    // appends to it.
    const bodyChain = [bodyHead];
    // The enter edge snapshots the pre-loop env: the carrier rows'
    // initial values (the edge's record IS that snapshot).
    const enterEdge = this.closeJump(header, "enter", { kind: "while", header, bodyChain });
    const entryEnv = enterEdge.env as PEnv;
    // The header: the condition's instructions run every iteration; the
    // slots the body writes are the loop-carried values — the header's
    // block arguments, pre-created so the body's reads see them.
    const carried = new Set<number>();
    walkInstrs(raw.body, (instr) => {
      const w = instrWriter(instr);
      if (w !== undefined) carried.add(w);
    });
    // The condition region runs on the header with the entry env plus the
    // carriers; its own chain starts at the header and ends at the branch
    // block (the same block here — the condition is flat). The carrier
    // arguments ride one chunk over the entry env, so the header's later
    // seals resolve them as the entry env's own deltas.
    const regionEntries: [number, OirValue][] = [];
    for (const slot of carried) {
      if (!entryEnv.has(slot)) continue;
      regionEntries.push([slot, this.newParam(header, slot)]);
    }
    const regionEnv = entryEnv.withEntries(regionEntries);
    // The condition region's walk; its continuation (the branch) installs
    // the body's frames, whose end closes the loop.
    this.stack.push({
      instrs: raw.condInstrs,
      i: 0,
      install: { env: regionEnv, cur: header, chain: [header], closed: false },
      after: { k: "whileBranch", raw, header, bodyHead, exit, entryEnv, savedChain },
    });
  }

  private buildScope(raw: Extract<IrInstr, { k: "blockScope" }>): void {
    this.advanceIfClosed();
    const cont = this.newBlock("cont");
    this.chain.push(cont);
    const bodyHead = this.newBlock("scope");
    const savedChain = this.chain;
    const scopeChain: OirBlock[] = [bodyHead];
    this.closeJump(bodyHead, "enter", { kind: "scope", bodyChain: scopeChain });
    const bodyEnv = this.envSnap();
    this.stack.push(
      {
        instrs: [],
        i: 0,
        install: null,
        after: { k: "scopeEnd", cont, savedChain, base: bodyEnv },
      },
      {
        instrs: raw.body,
        i: 0,
        install: { env: bodyEnv, cur: bodyHead, chain: scopeChain, closed: false, pushScope: cont },
        after: { k: "none" },
      },
    );
  }

  /** A terminator is about to land on a block control already left —
   * start the fresh block the structured walk continues in. */
  private advanceIfClosed(): void {
    if (this.closed) {
      this.cur = this.newBlock(this.cur.label + "x");
      this.chain.push(this.cur);
      this.closed = false;
    }
  }

  registerEdge(pred: OirBlock, succ: OirBlock, flow: OirEdge["flow"]): OirEdge {
    const edge: OirEdge = { pred, succ, env: this.envSnap(), args: [], flow };
    succ.edgesIn.push(edge);
    if (pred.reachable) succ.reachable = true;
    return edge;
  }

  /** Close the current block with a jump to `succ` (the edge is returned;
   * buildWhile reads its env as the loop's entry snapshot). */
  closeJump(succ: OirBlock, flow: OirEdge["flow"], enter?: OirEnter): OirEdge {
    this.advanceIfClosed();
    const edge = this.registerEdge(this.cur, succ, flow);
    this.cur.term = enter !== undefined ? { k: "jump", edge, enter } : { k: "jump", edge };
    this.closed = true;
    return edge;
  }

  /** Seal `block`: reconcile its incoming edges into block arguments and
   * fill every edge's argument list. `base` is the construct's fork
   * point — the environment every incoming edge descended from (an `if`'s
   * `envAt`, a switch's `headEnv`, a scope's body env, the while's branch
   * env) — so the reconciliation reads only each edge's writes SINCE it
   * (`entriesSince`): the slots no edge redefined agree through the
   * shared ancestry and are never enumerated, which is what keeps the
   * seal off the body-length factor. A block with no incoming edges
   * (every arm of its construct diverged) stays unsealed — the
   * diverged-join continuation merges the arm-end envs instead. */
  private seal(block: OirBlock, base: PEnv): void {
    if (block.envOut !== null) throw new OirBail("sealed-twice", `block ${block.label} sealed twice`);
    const edges = block.edgesIn;
    if (edges.length === 0) return;
    // The edges recorded the SAME node (no arm redefined anything): the
    // join's env IS it — shared outright, nothing to reconcile.
    const first = edges[0]!.env;
    let uniform = true;
    for (let i = 1; i < edges.length; i++) {
      if (edges[i]!.env !== first) {
        uniform = false;
        break;
      }
    }
    if (uniform) {
      block.envOut = first;
      this.fillArgs(block);
      return;
    }
    const touched = new Map<number, EnvVal>();
    for (const e of edges) {
      const d = e.env.entriesSince(base);
      if (d === null) {
        this.sealByFullUnion(block);
        return;
      }
      for (const [slot, v] of d) touched.set(slot, v);
    }
    const resolved: [number, EnvVal][] = [];
    for (const [slot] of touched) {
      const vals = edges.map((e) => e.env.get(slot));
      const missing = vals.some((v) => v === undefined);
      const present = vals.filter((v) => v !== undefined) as OirValue[];
      if (present.length === 0) {
        // Consumed on every path: the slot leaves the join's env. A slot
        // the fork base never held is dropped WITHOUT recording the delete
        // marker — an absent entry and a delete marker answer identical
        // reads (`get` maps both to undefined; `flat` drops the marker
        // anyway), so recording it buys nothing and costs a quadratic: the
        // marker rides this join's envOut chunk, the next join's
        // `entriesSince` delta re-touches it, and the next `resolved`
        // re-records it — a wide match's per-arm temp slots then march
        // through every later join's delta, O(arms) slot merges per join
        // and O(arms^2) retained chunk entries (the deep-match soak wall:
        // each join's else edge carried the earlier joins' fat resolved
        // chunks, ~12 growing slots per arm, 3.5 GiB retained at 4000
        // arms). The base-held slot's marker stays — it must shadow the
        // base's value. sealDiverged's merge already held exactly this
        // law; this is the same rule for the live join.
        if (base.get(slot) !== undefined) resolved.push([slot, ENV_DELETED]);
        continue;
      }
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) {
        if (present[0] === base.get(slot)) continue; // the shared base already holds it
        resolved.push([slot, present[0]!]);
        continue;
      }
      if (!missing) {
        // Genuinely different values across the edges: a block argument.
        resolved.push([slot, this.newParam(block, slot)]);
        continue;
      }
      // Missing on some edge, present on the others: the slot's value is
      // not uniform across the incoming paths, and spelling a hand-off
      // would need a value the missing edge does not have. The slot's env
      // entry becomes the ROW-CELL mark, and the continuation's reads
      // re-derive it: a scalar row's read with no incoming definition is
      // the wasm local's zero-init read (the flag protocol the lowerer
      // spells — `flag != 0` before the flag's first store — relies on
      // exactly that), modeled as an undefined value node the fold and
      // the GVN never assume; a heap or group row's read spells the row
      // itself, which holds the writing paths' stores — exactly the MIR
      // semantics on every path that runs the read (the post-RC bodies
      // meet this shape on every partial-move join: the release drop of a
      // binding one arm moved and the sibling arm kept reads the row on
      // the keep path only). Keeping the present value here instead would
      // bind the continuation's reads — and so the fold — to a value the
      // missing path never holds: the labeled-break flag's post-loop test
      // would fold against the break arm's store. The fork base never
      // held this slot (an arm-local temp the other edges never saw): the
      // mark would buy the same propagation quadratic the
      // consumed-on-every-path branch drops, so it is dropped the same
      // way — absent reads identically (and a base-unheld row's read
      // still refuses: no path wrote it on the way in).
      if (base.get(slot) !== undefined) resolved.push([slot, ENV_ROWCELL]);
    }
    this.fillArgs(block);
    block.envOut = base.withEntries(resolved);
  }

  /** The seal's completeness net: when an edge's environment is NOT a
   * descendant of the construct's fork point (never observed — the tally
   * exists to prove that), reconcile over the whole-env union the way the
   * pre-persistent construction did. */
  private sealByFullUnion(block: OirBlock): void {
    penvFallbackTally++;
    const slots = new Set<number>();
    for (const e of block.edgesIn) for (const s of e.env.keys()) slots.add(s);
    const out = new Map<number, OirValue>();
    for (const slot of slots) {
      const vals = block.edgesIn.map((e) => e.env.get(slot));
      const missing = vals.some((v) => v === undefined);
      const present = vals.filter((v) => v !== undefined) as OirValue[];
      if (present.length === 0) continue;
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) out.set(slot, present[0]!);
      else if (!missing) out.set(slot, this.newParam(block, slot));
    }
    this.fillArgs(block);
    block.envOut = PEnv.fromMap(out);
  }

  /** The loop header's seal: the parameters were pre-created before the
   * body walk (the body's reads had to see them); the reconciliation
   * adopts them and fills the argument lists. `base` is the entry
   * snapshot — the enter edge's own env, the ancestor every latch and
   * continue edge descends from. */
  private sealPrecreated(header: OirBlock, base: PEnv): void {
    if (header.envOut !== null) throw new OirBail("sealed-twice", `block ${header.label} sealed twice`);
    const carried = new Map<number, OirValue>();
    for (const p of header.params) carried.set(p.carriedSlot!, p);
    const touched = new Map<number, EnvVal>();
    for (const e of header.edgesIn) {
      const d = e.env.entriesSince(base);
      if (d === null) {
        this.sealPrecreatedByFullUnion(header);
        return;
      }
      for (const [slot, v] of d) touched.set(slot, v);
    }
    const resolved: [number, EnvVal][] = [];
    for (const [slot] of touched) {
      const pre = carried.get(slot);
      if (pre !== undefined) {
        resolved.push([slot, pre]);
        continue;
      }
      const vals = header.edgesIn.map((e) => e.env.get(slot));
      const present = vals.filter((v) => v !== undefined) as OirValue[];
      if (present.length === 0) {
        // Consumed on every back edge: the slot leaves the header's env.
        // The delete marker is recorded only when the entry env holds the
        // slot (the marker must shadow that value); a fork-absent slot is
        // dropped without a marker — absent and deleted read identically,
        // and the marker would ride every later seal's delta (see seal's
        // note: the wide match's marker-propagation quadratic).
        if (base.get(slot) !== undefined) resolved.push([slot, ENV_DELETED]);
        continue;
      }
      const missing = vals.some((v) => v === undefined);
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) {
        if (present[0] === base.get(slot)) continue;
        resolved.push([slot, present[0]!]);
      } else if (!missing) throw new OirBail("loop-join-no-header-arg", `slot ${slot} joins a loop without a header argument`);
      else if (!agree) {
        // A slot with no header argument whose back edges carry differing
        // values, some edge none: the hand-off is dead in the value graph.
        // Header arguments are pre-created only for slots the entry env
        // holds, and only reads bound to an argument consume a hand-off —
        // no read of this slot did (the condition region's reads run on
        // the entry env plus the arguments: a scalar read with no
        // definition there synthesized the zero-init node and spells the
        // row itself, a heap or group read refused at the condition walk
        // before the body ever built; the body's reads bound inside the
        // body walk, to their own defs or to the same synthesis). The
        // runtime value flows anyway: the materialized row reads hold
        // whatever the body's stores left, iteration over iteration,
        // exactly as the original body's row did. Dropping the hand-off
        // declines nothing — refusing here would decline a shape whose
        // extra back-edge values no value-graph node ever reads (the
        // lowerer's per-arm spellings of a body-local row, each
        // iteration's def distinct). The entry holds the ROW-CELL mark —
        // the body's later reads of the row spell the row itself, the
        // same law the live join's partial hand-off carries. As in the
        // consumed branch above: the mark is recorded only when the entry
        // env holds the slot (it must shadow that value); a fork-absent
        // slot is dropped without one — absent reads identically, and the
        // mark would ride every later seal's delta (see seal's note).
        if (base.get(slot) !== undefined) resolved.push([slot, ENV_ROWCELL]);
      } else resolved.push([slot, present[0]!]);
    }
    this.fillArgs(header);
    header.envOut = base.withEntries(resolved);
  }

  /** The precreated seal's completeness net (see `sealByFullUnion`). */
  private sealPrecreatedByFullUnion(header: OirBlock): void {
    penvFallbackTally++;
    const carried = new Map<number, OirValue>();
    for (const p of header.params) carried.set(p.carriedSlot!, p);
    const slots = new Set<number>();
    for (const e of header.edgesIn) for (const s of e.env.keys()) slots.add(s);
    const out = new Map<number, OirValue>();
    for (const slot of slots) {
      const pre = carried.get(slot);
      if (pre !== undefined) {
        out.set(slot, pre);
        continue;
      }
      const vals = header.edgesIn.map((e) => e.env.get(slot));
      const present = vals.filter((v) => v !== undefined) as OirValue[];
      if (present.length === 0) continue;
      const missing = vals.some((v) => v === undefined);
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) out.set(slot, present[0]!);
      else if (!missing) throw new OirBail("loop-join-no-header-arg", `slot ${slot} joins a loop without a header argument`);
      else if (!agree) continue;
      else out.set(slot, present[0]!);
    }
    this.fillArgs(header);
    header.envOut = PEnv.fromMap(out);
  }

  /** The diverged join's env: the merge of every arm's end env. The join
   * is unreachable (each arm's flow left it), so the merge never picks a
   * REACHABLE value — its only job is keeping the walk's continuation
   * reads on defined slots: a slot all arms agree on joins as that value,
   * a disagreement takes the first arm's, an absent slot stays absent
   * (a read of it was never defined on any path — the bail stands). The
   * merge reads the arms' deltas since `base` — the construct's fork env
   * every arm descended from — and shares the base for everything no arm
   * redefined. Returns the merged env for the continuation's adoption. */
  private sealDiverged(block: OirBlock, armEnds: PEnv[], base: PEnv): PEnv {
    if (block.envOut !== null) throw new OirBail("sealed-twice", `block ${block.label} sealed twice`);
    const deltas: (Map<number, EnvVal> | null)[] = armEnds.map((e) => e.entriesSince(base));
    if (deltas.some((d) => d === null)) {
      penvFallbackTally++;
      const out = new Map<number, OirValue>();
      for (const e of armEnds) {
        for (const [slot, v] of e.flat()) {
          if (out.has(slot)) continue;
          out.set(slot, v);
        }
      }
      const merged = PEnv.fromMap(out);
      block.envOut = merged;
      return merged;
    }
    // The slots any arm's delta touched (deleted, redefined or defined).
    const touched = new Set<number>();
    for (const d of deltas) for (const [slot] of d!) touched.add(slot);
    const pairs: [number, EnvVal][] = [];
    for (const slot of touched) {
      // The winner is the FIRST ARM whose environment holds the slot —
      // an arm's delta delete means that arm's env lacks it, and the
      // merge moves on to the next arm (whose kept or redefined value
      // still counts); a delete in every arm leaves the slot absent.
      let winner: OirValue | undefined;
      for (let i = 0; i < armEnds.length; i++) {
        const dv = deltas[i]!.get(slot);
        if (dv === ENV_DELETED || dv === ENV_ROWCELL) continue;
        if (dv !== undefined) {
          winner = dv;
          break;
        }
        const bv = base.get(slot);
        if (bv !== undefined) {
          winner = bv;
          break;
        }
      }
      if (winner === undefined) {
        // No arm holds it (every arm consumed it, or it never existed and
        // no arm defined it): the slot stays absent from the merge.
        if (base.get(slot) !== undefined) pairs.push([slot, ENV_DELETED]);
        continue;
      }
      if (winner !== base.get(slot)) pairs.push([slot, winner]);
    }
    const merged = base.withEntries(pairs);
    block.envOut = merged;
    return merged;
  }

  /** Each edge hands over one value per block argument: the edge's own
   * map's value for the slot the argument carries. */
  private fillArgs(block: OirBlock): void {
    for (const edge of block.edgesIn) {
      edge.args = block.params.map((p) => {
        const v = edge.env.get(p.carriedSlot!);
        if (v === undefined) throw new OirBail("arg-missing-on-edge", `block argument for slot ${p.carriedSlot} missing on an edge`);
        return v;
      });
    }
  }
}

/** The slot numbers a leaf instruction reads, in operand order. */
function leafOperandSlots(raw: IrInstr): number[] {
  switch (raw.k) {
    case "binop":
      return [raw.lhs, raw.rhs];
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
      return [raw.src];
    default:
      return [];
  }
}

/** Convert one MIR function body to the SSA form. Throws `OirBail` on any
 * shape the modeled surface does not carry — the caller keeps the original
 * body and the pass skips the function, the reason counted in the census
 * (after the fallback retirement there is no second treatment to hand a
 * bail to; the substrate is the only optimizer). */
export function lowerToOir(func: Pick<IrFunc, "params" | "locals" | "body"> & Partial<Pick<IrFunc, "extern" | "extraResult" | "padDefers">>): OirFunc {
  // The function-level guards: shapes whose out-of-body machinery the
  // conversion cannot see. An extern has no body; the guarded-defer
  // replays reference body slots from outside the body (the dissolution
  // would strand them). The extra-results channel (the value-struct
  // `mut self` writeback) IS modeled: the channel lives outside the body
  // entirely — the emitter reads the self row's words at every return
  // site it spells, off the row the local table already carries — and the
  // construction materializes every group-row store verbatim, so the
  // legalized body keeps the row's final members exactly as the lowerer
  // spelled them. The return term carries the declared result's value;
  // the row itself is never dissolved, never a block argument's source of
  // truth (group rows materialize), and the fold touches only scalar
  // producers the row's stores do not depend on.
  if (func.extern !== undefined) throw new OirBail("extern", "an extern declaration has no body");
  if (func.padDefers !== undefined) throw new OirBail("pad-defers", "guarded defers reference the body from outside it");
  const slotTypes = new Map<number, IrLocal>();
  let maxSlot = -1;
  for (const l of [...func.params, ...func.locals]) {
    slotTypes.set(l.index, l);
    if (l.index > maxSlot) maxSlot = l.index;
  }
  const b = new Builder(slotTypes, maxSlot + 1);
  for (const p of func.params) {
    const v = b.newValue(b.cur, p.index, p.wasm === "none" ? "i32" : p.wasm, p.heap, "instr");
    b.envWrite(p.index, v);
  }
  b.run(func.body);
  // The cell fixup, before anything reads the form: the slots some read
  // synthesized as undefined are mutable cells in the MIR's own semantics,
  // and their dissolved writes materialize again so the rows the reads
  // spell hold what the original stores put there.
  b.materializeCellWrites();
  // A fall-off tail is the unit function's own spelling: the original
  // body ends without a `return` (the emitter's epilogue does the
  // returning), so the last open block keeps NO terminator — the
  // legalized body spells the same fall-off. Materializing anything here
  // (the spike's unreachable) would turn every converted unit function
  // into a trap at its end.
  const entry = b.blocks[0]!;
  computeDominance(b, entry);
  return {
    entry,
    entryChain: b.chain,
    blocks: b.blocks,
    values: b.values,
    locals: func.locals,
    idom: b.idom,
    domChildren: b.domChildren,
    ...(b.stepSpillRows !== undefined ? { stepSpillRows: b.stepSpillRows } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Dominance (Cooper-Harvey-Kennedy over reverse postorder)            */
/* ------------------------------------------------------------------ */

function succsOf(b: OirBlock): OirBlock[] {
  if (b.term === null) return [];
  switch (b.term.k) {
    case "jump":
      return [b.term.edge.succ];
    case "branch":
      if (b.term.shape === "switch") return b.term.edges.map((e) => e.succ);
      return [b.term.t.succ, b.term.f.succ];
    default:
      return [];
  }
}

function computeDominance(b: Builder, entry: OirBlock): void {
  // The postorder over an explicit frame stack — the deep match chains
  // make a recursive dfs overflow.
  const visited = new Set<number>([entry.id]);
  const post: OirBlock[] = [];
  const frames: { block: OirBlock; succs: OirBlock[]; i: number }[] = [{ block: entry, succs: succsOf(entry), i: 0 }];
  while (frames.length > 0) {
    const fr = frames[frames.length - 1]!;
    if (fr.i >= fr.succs.length) {
      frames.pop();
      post.push(fr.block);
      continue;
    }
    const s = fr.succs[fr.i++]!;
    if (!visited.has(s.id)) {
      visited.add(s.id);
      frames.push({ block: s, succs: succsOf(s), i: 0 });
    }
  }
  const rpo = post.slice().reverse();
  const rpoIndex = new Map(rpo.map((x, i) => [x.id, i]));
  const idom = new Map<number, OirBlock>([[entry.id, entry]]);
  const intersect = (a: OirBlock, c: OirBlock): OirBlock => {
    let x = a;
    let y = c;
    while (x.id !== y.id) {
      while (rpoIndex.get(x.id)! > rpoIndex.get(y.id)!) x = idom.get(x.id)!;
      while (rpoIndex.get(y.id)! > rpoIndex.get(x.id)!) y = idom.get(y.id)!;
    }
    return x;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const x of rpo) {
      if (x.id === entry.id) continue;
      let next: OirBlock | undefined;
      for (const e of x.edgesIn) {
        if (!idom.has(e.pred.id)) continue;
        next = next === undefined ? e.pred : intersect(next, e.pred);
      }
      if (next !== undefined && idom.get(x.id) !== next) {
        idom.set(x.id, next);
        changed = true;
      }
    }
  }
  const domChildren = new Map<number, OirBlock[]>(rpo.map((x) => [x.id, []]));
  for (const [id, dom] of idom) {
    if (id === entry.id) continue;
    domChildren.get(dom.id)!.push(b.blocks[id]!);
  }
  b.idom = idom;
  b.domChildren = domChildren;
}

/** Does block `a` dominate block `b`? Walks `b`'s dominator chain up to
 * the entry (whose immediate dominator is itself, so the chain walk
 * stops there). */
export function dominates(oir: OirFunc, a: OirBlock, b: OirBlock): boolean {
  if (oir.idom.get(a.id) === undefined) return false; // `a` is unreachable
  let cur: OirBlock = b;
  for (;;) {
    if (cur === a) return true;
    if (cur === oir.entry) return false;
    const next = oir.idom.get(cur.id);
    if (next === undefined) return false;
    cur = next;
  }
}

/** The immediate dominator of a block (the entry maps to itself). */
export function immediateDominator(oir: OirFunc, b: OirBlock): OirBlock | undefined {
  return oir.idom.get(b.id);
}

/** One use of a value: an instruction operand, a branch condition, a
 * block-argument hand-off, or a return source. */
export type OirUse =
  | { kind: "operand"; instr: OirInstr; index: number }
  | { kind: "cond"; block: OirBlock }
  | { kind: "arg"; block: OirBlock; edge: OirEdge; index: number }
  | { kind: "return"; block: OirBlock };

/** Every use of a value, across the whole converted body. */
export function usesOf(oir: OirFunc, v: OirValue): OirUse[] {
  const uses: OirUse[] = [];
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (let i = 0; i < s.operands.length; i++) {
        if (s.operands[i] === v) uses.push({ kind: "operand", instr: s, index: i });
      }
      if (s.dst2 === v) uses.push({ kind: "operand", instr: s, index: -1 });
    }
    if (b.term === null) continue;
    if (b.term.k === "branch") {
      if (b.term.cond === v) uses.push({ kind: "cond", block: b });
      if (b.term.shape === "switch") {
        for (const edge of b.term.edges) {
          for (let i = 0; i < edge.args.length; i++) {
            if (edge.args[i] === v) uses.push({ kind: "arg", block: b, edge, index: i });
          }
        }
      } else {
        for (const edge of [b.term.t, b.term.f]) {
          for (let i = 0; i < edge.args.length; i++) {
            if (edge.args[i] === v) uses.push({ kind: "arg", block: b, edge, index: i });
          }
        }
      }
    }
    if (b.term.k === "jump") {
      for (let i = 0; i < b.term.edge.args.length; i++) {
        if (b.term.edge.args[i] === v) uses.push({ kind: "arg", block: b, edge: b.term.edge, index: i });
      }
    }
    if (b.term.k === "return" && b.term.val === v) uses.push({ kind: "return", block: b });
  }
  return uses;
}

/** Replace every use of `v` with `r` (a commoning rewrite's fixup). */
export function replaceUses(oir: OirFunc, v: OirValue, r: OirValue): void {
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (let i = 0; i < s.operands.length; i++) {
        if (s.operands[i] === v) s.operands[i] = r;
      }
      if (s.dst2 === v) s.dst2 = r;
    }
    if (b.term === null) continue;
    if (b.term.k === "branch") {
      if (b.term.cond === v) b.term.cond = r;
      const edges = b.term.shape === "switch" ? b.term.edges : [b.term.t, b.term.f];
      for (const edge of edges) {
        for (let i = 0; i < edge.args.length; i++) {
          if (edge.args[i] === v) edge.args[i] = r;
        }
      }
    }
    if (b.term.k === "jump") {
      for (let i = 0; i < b.term.edge.args.length; i++) {
        if (b.term.edge.args[i] === v) b.term.edge.args[i] = r;
      }
      for (const s of b.term.edge.spill ?? []) {
        if (s.src === v) s.src = r;
      }
    }
    if (b.term.k === "return" && b.term.val === v) b.term.val = r;
  }
}

/** One use record of the incremental index. */
type OirUseRecord =
  | { k: "operand"; instr: OirInstr; index: number }
  | { k: "cond"; block: OirBlock }
  | { k: "arg"; edge: OirEdge; index: number }
  | { k: "return"; block: OirBlock }
  | { k: "spill"; rec: { dst: OirValue; src: OirValue } };

/**
 * The incremental use index: every use of every value, built in one walk
 * and kept across rewrites, so commoning a value visits its OWN uses
 * instead of the whole form. replaceUses above rescans every block per
 * rewrite — O(sites x body), the quadratic the GVN's per-commons fixup
 * paid on a wide match (a 20000-arm match with a commoned expression per
 * arm scanned ~20000 instructions per commoning). The index rewrites the
 * operand/condition/hand-off positions in place and moves each rewritten
 * use record onto the replacement value's list; a use record whose
 * position no longer names the old value (a folded instruction emptied
 * its operands, a commoned one went dead) is skipped and dropped.
 */
export class OirUseIndex {
  private readonly byValue = new Map<OirValue, OirUseRecord[]>();

  constructor(oir: OirFunc) {
    const add = (v: OirValue, rec: OirUseRecord): void => {
      const list = this.byValue.get(v);
      if (list === undefined) this.byValue.set(v, [rec]);
      else list.push(rec);
    };
    for (const b of oir.blocks) {
      for (const s of b.instrs) {
        if (s.dead) continue;
        for (let i = 0; i < s.operands.length; i++) add(s.operands[i]!, { k: "operand", instr: s, index: i });
        if (s.dst2 !== undefined) add(s.dst2, { k: "operand", instr: s, index: -1 });
      }
      const t = b.term;
      if (t === null) continue;
      if (t.k === "branch") {
        add(t.cond, { k: "cond", block: b });
        const edges = t.shape === "switch" ? t.edges : [t.t, t.f];
        for (const edge of edges) {
          for (let i = 0; i < edge.args.length; i++) add(edge.args[i]!, { k: "arg", edge, index: i });
        }
      }
      if (t.k === "jump") {
        for (let i = 0; i < t.edge.args.length; i++) add(t.edge.args[i]!, { k: "arg", edge: t.edge, index: i });
        for (const rec of t.edge.spill ?? []) add(rec.src, { k: "spill", rec });
      }
      if (t.k === "return" && t.val !== null) add(t.val, { k: "return", block: b });
    }
  }

  /** Replace every use of `v` with `r`, moving the records to `r`'s list. */
  replace(v: OirValue, r: OirValue): void {
    if (v === r) return;
    const uses = this.byValue.get(v);
    if (uses === undefined) return;
    this.byValue.delete(v);
    let into = this.byValue.get(r);
    for (const u of uses) {
      let moved = true;
      switch (u.k) {
        case "operand": {
          const s = u.instr;
          if (s.dead) {
            moved = false;
            break;
          }
          if (u.index < 0) {
            if (s.dst2 !== v) {
              moved = false;
              break;
            }
            s.dst2 = r;
          } else {
            if (s.operands[u.index] !== v) {
              moved = false;
              break;
            }
            s.operands[u.index] = r;
          }
          break;
        }
        case "cond": {
          const t = u.block.term;
          if (t === null || t.k !== "branch" || t.cond !== v) {
            moved = false;
            break;
          }
          t.cond = r;
          break;
        }
        case "arg": {
          if (u.edge.args[u.index] !== v) {
            moved = false;
            break;
          }
          u.edge.args[u.index] = r;
          break;
        }
        case "return": {
          const t = u.block.term;
          if (t === null || t.k !== "return" || t.val !== v) {
            moved = false;
            break;
          }
          t.val = r;
          break;
        }
        case "spill": {
          if (u.rec.src !== v) {
            moved = false;
            break;
          }
          u.rec.src = r;
          break;
        }
      }
      if (!moved) continue;
      if (into === undefined) {
        into = [];
        this.byValue.set(r, into);
      }
      into.push(u);
    }
  }
}
