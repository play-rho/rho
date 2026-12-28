/**
 * Range-analysis elision of element-access bounds checks.
 *
 * The emitter bounds-checks every array/bytes access against the collection's
 * length. Inside a loop whose shape proves the index in range, the check is
 * dead weight, so this pass renames the provably-in-bounds sites to the
 * `*_unchecked` runtime helpers — the checked helpers' bodies with only the
 * range check removed — and leaves every other site checked. Running before
 * rc-insert means the shapes below are the lowerer's; rc-insert then picks
 * borrowed variants for the renamed calls exactly as it would for checked ones
 * (see BORROW_RECEIVER in rc.ts).
 *
 * The proven shape is the canonical counting loop, in three spellings the same
 * IR produces:
 *
 *   for i in 0..a.len() { ... a.get(i) ... a.set(i, v) ... }   (for-range)
 *   let n = a.len(); let mut i = 0; while i < n { ... }        (user while)
 *   for v in a { ... }                                         (for-in, the
 *                                                               implicit get)
 *
 * Lowered, all three are a `while` whose condition is exactly
 * `counter < end`, where the counter starts at a non-negative i32 constant and
 * every write to it inside the body is `counter = counter + 1`, and where
 * `end` is produced by `rho_array_len` / `rho_bytes_len` on the receiver X —
 * the same local every elided access traces its receiver to. Then every
 * counter value during the body lies in 0..end, and `end` equals the length of
 * X's object at loop entry.
 *
 * That last clause is where the soundness work is: `end` must stay a valid
 * upper bound for X's length while the body runs. The proof is by
 * exhaustiveness, and it is deliberately strict: a loop qualifies only when
 * its body and the stretch between the length call and the loop (the "gap",
 * nested control flow included) contain NOTHING but plain scalar computation
 * and, inside the body, element reads/writes and length reads whose receiver
 * traces back to X itself. Every call that is not one of those is rejected —
 * pushes and pops would change the length; a user function, a dispatched
 * closure, a struct field store or an allocation could reach X's object
 * through an alias this pass does not track. rho has no mutable global state,
 * so a call that does not receive an alias cannot reach X — but tracking
 * aliases is exactly the complexity the strict rule buys its way out of: a
 * rebound `let b = a` can never carry the proof (a local written more than
 * once anywhere in the function is never traced through), and a boxed
 * (mutably captured) receiver reads through its cell — loadField is not a
 * traceable edge — so it always keeps its checks.
 *
 * What is deliberately NOT proven, and stays checked: indices that are not the
 * loop counter itself (`a.get(i - 1)`, `a.get(p * 4)`), bounds that are plain
 * locals rather than a length call (`while i < n` with `n` from elsewhere),
 * inclusive ranges (`<= end` would hit the index equal to the length),
 * counters that do not step by +1, and length calls in another list than the
 * loop's own (their gap is not a straight scan).
 *
 * Those refusals are exactly where the second half of the pass picks up: the
 * interval analysis below the counting-loop proof handles affine indexes over
 * inductions (`xs.get(idx - k2)` over two nested inductions,
 * `buf.get(base + 1)` over an offset local), plain-local bounds, receiver
 * lengths known from a build loop instead of a snapshot, and — on the same
 * terms as the heap shapes — condition-spelled bounds over slice receivers
 * (`while i < s.len()`: the view's len word is a condition snapshot whose
 * re-derivation the body walk protects; a slice access elides by DELETING
 * its inline check group, the same fixpoint the counting law's slice
 * deletion runs). It runs only on loops the counting-loop proof rejected,
 * so every shape above keeps the counting-loop law — and the tests pinning
 * it — untouched.
 *
 * The counting-loop law also admits a second BOUND shape: the len word of a
 * `Slice[T]` view (`groupGet` of member 2). A slice is an anonymous value
 * struct — three function-local words with no alias — so its length cannot
 * change under a call the way a heap collection's can; the scans refuse only
 * a rebinding or an in-place word write of the view binding. On such loops
 * the pass deletes the inline check group each `s[i]` lowers to (the compare
 * chain plus the trap branch) instead of renaming a call, for bare-counter
 * indexes. And both laws now share the pre-step gate the interval analysis
 * always had: a site a counter +1 step may have executed before observes
 * values up to the bound itself, so it keeps its check, and a step hidden
 * inside a nested `while` (which runs several times per outer iteration)
 * refuses the loop outright. Before that gate the counting proof renamed by
 * index identity alone and the post-step spelling
 * `while i < n { s += a.get(i); i += 1; s += a.get(i) }` read a[n] unchecked
 * where the language contract traps.
 */

import { IrFunc, IrInstr, IrModule, TRAP_KIND_INDEX_OOB } from "./ir.js";
import { isSlice } from "./types.js";
import { oirFacts } from "./oir/facts.js";
import type { OirFacts } from "./oir/facts.js";
import { userFnNamesOf, type AnalysisCache } from "./analyses.js";
import { walkInstrs } from "./irwalk.js";
import { parseUnboxedArrayHelper } from "./grouparray.js";

/** Element-access helpers the pass may rename to their `_unchecked` twins. */
const ELIDABLE: ReadonlySet<string> = new Set([
  "rho_array_get",
  "rho_array_get8",
  "rho_array_get8f",
  "rho_array_get1",
  "rho_array_set",
  "rho_array_set8",
  "rho_array_set8f",
  "rho_array_set1",
  "rho_bytes_get",
  "rho_bytes_set",
]);

/**
 * The SIMD window accesses (std/simd): length-preserving safe reads, but NOT
 * in ELIDABLE — the counting-loop proof (`counter < len`) cannot bound a
 * window (`counter + width <= len`), so a window site never renames through
 * that path. Only the interval analysis below, whose endpoint algebra folds
 * the window width into the exact comparison, may rename them.
 */
const SIMD_WINDOWS: ReadonlySet<string> = new Set(
  [
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
      `rho_simd_bytes_load_${l}`,
      `rho_simd_bytes_store_${l}`,
    ]),
    ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}`),
  ],
);

/**
 * The typed scalar loads/stores over byte storage (`rho_bytes_load_<form>` /
 * `rho_bytes_store_<form>`): length-preserving safe accesses whose window is
 * the form's own width — the counting-loop proof cannot bound
 * `counter < len` against a width past one, so they join the
 * interval-analysis set (exact at every width) and never the ELIDABLE set.
 */
const SCALAR_MEM_HELPERS: ReadonlySet<string> = new Set(
  ["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [`rho_bytes_load_${f}`, `rho_bytes_store_${f}`]),
);

/** The access width of a typed scalar helper, in bytes (undefined = not one). */
function scalarMemWidth(func: string): number | undefined {
  const base = baseNameSuffix(func);
  if (!SCALAR_MEM_HELPERS.has(base)) return undefined;
  switch (base.slice(base.lastIndexOf("_") + 1)) {
    case "i8":
    case "u8":
      return 1;
    case "i16":
    case "u16":
      return 2;
    case "i32":
    case "u32":
    case "f32":
      return 4;
    default:
      return 8; // i64, f64
  }
}

/** The bounds window of a SIMD access, in the length's own units. */
function simdWindowWidth(func: string): number | undefined {
  const scalar = scalarMemWidth(func);
  if (scalar !== undefined) return scalar;
  const base = baseNameSuffix(func);
  if (!SIMD_WINDOWS.has(base)) return undefined;
  // The extended loads cover 8 bytes; the byte-indexed windows 16; the
  // element windows their family's own count (4 f32/i32 elements, 2 f64/i64,
  // 8 f16/bf16 half-slots — the i16x8 array window).
  if (base.includes("_ext")) return 8;
  if (base.includes("bytes_")) return 16;
  if (base.includes("f64x2") || base.includes("i64x2")) return 2;
  return base.includes("i16x8") ? 8 : 4;
}

/**
 * Whether an element-access helper may rename to its `_unchecked` twin — the
 * ELIDABLE set plus the struct-array lever's `s` family: an unboxed get/set
 * (rho_array_gets<sig>) carries the same bounds check and the same argument
 * list as the scalar families, so the counting-loop proof renames it the
 * same way. The plain set stays exact-name; the s family is prefix-keyed
 * because the layout suffix rides the name.
 */
function elidable(func: string): boolean {
  if (ELIDABLE.has(func)) return true;
  return parseUnboxedArrayHelper(func) !== undefined;
}

/** Strip the rc/bounds twins' suffixes (`_b`, then `_unchecked`). */
function baseNameSuffix(func: string): string {
  let base = func;
  if (base.endsWith("_b")) base = base.slice(0, -2);
  if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
  return base;
}

/** Builtin reads that never change a collection's length: access plus len. */
const SAFE_CALLS: ReadonlySet<string> = new Set([
  ...ELIDABLE,
  ...SIMD_WINDOWS,
  ...SCALAR_MEM_HELPERS,
  "rho_array_len",
  "rho_bytes_len",
]);

/**
 * One list's visibility node in the chain of enclosing instruction lists: its
 * writers by position, and the position limit past which its producers are
 * invisible from deeper lists. Nodes link to the enclosing list's node, so a
 * chain is created once per spawned list and never mutated afterwards — deep
 * match nests (one `if` per arm) cost one O(1) node each instead of the
 * recursive form's O(depth) array copy per nesting level, and `trace` walks
 * the parent links innermost-first exactly as it walked the old array from
 * its end.
 */
interface Frame {
  map: Map<number, { pos: number; instr: IrInstr }>;
  /** Producers at positions >= this limit are invisible from deeper frames. */
  limit: number;
  /** The enclosing list's node; undefined at the function body's root. */
  parent: Frame | undefined;
  /**
   * The induction law this list's loop proved, when the list was spawned for
   * a `while` and the recognition succeeded. Set by the main walk right after
   * the node is created, so every deeper walk that chains through the node
   * (including a nested loop's own interval analysis) can resolve the outer
   * induction's interval at its sites.
   */
  loopInfo?: InductionInfo | undefined;
}

interface TraceCtx {
  /** Innermost node of the chain to trace through (undefined = no chain). */
  top: Frame | undefined;
  /** Function-wide write counts (a local written twice is never traced through). */
  counts: number[];
  /** The loop counter: exempt from the count rule on the init walk only. */
  counterExempt?: number;
}

/** The local this instruction writes, when it writes one. */
function writerOf(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadStaticString":
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "binop":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "enumInit":
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
      return instr.dst;
    default:
      return undefined;
  }
}

/**
 * Every local slot the instruction reads (any operand field naming a value
 * it consumes). Deliberately generous — a slot counted as a read that is
 * really only a container (a storeField's target local) merely makes the
 * external-reader guard below more conservative — because a missed read is
 * the dangerous direction: a deleted producer whose value someone still
 * reads leaves a garbage-fed check.
 */
function readOperandsOf(instr: IrInstr): number[] {
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "simdSplat":
    case "simdExtractLane":
      return [instr.src];
    case "simdReplaceLane":
      return [instr.src, instr.value];
    case "simdBitSelect":
      return [instr.a, instr.b, instr.mask];
    case "simdShuffle":
      return [instr.a, instr.b];
    case "declareLocal":
      return instr.init !== undefined ? [instr.init] : [];
    case "binop":
      return [instr.lhs, instr.rhs];
    case "call":
      return [...instr.args];
    case "callIndirect":
      return [instr.callee, instr.slot, ...instr.args];
    case "if":
      return [instr.cond];
    case "while":
      return [instr.cond];
    case "switch":
      return [instr.cond];
    case "groupGet":
      return [instr.src];
    case "groupSet":
      return [instr.dst, instr.src];
    case "groupInit":
      return instr.fields.map((f) => f.src);
    case "allocStruct":
      return instr.fields.map((f) => f.src);
    case "allocEnum":
    case "enumInit":
      return instr.payloads.map((p) => p.src);
    case "allocClosure":
      return instr.captures.map((c) => c.src);
    case "allocDyn":
      return [instr.payload];
    case "concatN":
      return [...instr.pieces];
    case "storeField":
      return [instr.local, instr.src];
    case "loadField":
    case "loadPayload":
    case "enumTag":
      return [instr.local];
    case "drop":
      return [instr.local];
    case "dropField":
      return [instr.local];
    case "dupReg":
      return [instr.reg];
    case "return":
      return instr.src !== undefined ? [instr.src] : [];
    default:
      return [];
  }
}

/**
 * Whether any slot in `dsts` is read outside `[start, end]` of `list`,
 * anywhere in the instruction tree rooted at `root`. Reads inside the run —
 * the run's own `if` branch reading its compares — are the run consuming
 * itself and do not count. A deleted run must pass this gate: the run's
 * results may only feed the run (the lowering's own shape) or feed nothing.
 */
function readOutside(
  root: IrInstr[],
  list: IrInstr[],
  start: number,
  end: number,
  dsts: Set<number>,
): boolean {
  const visit = (instrs: IrInstr[], isRunList: boolean, inside: boolean): boolean => {
    for (let p = 0; p < instrs.length; p++) {
      const ins = instrs[p]!;
      const inRun = inside || (isRunList && p >= start && p <= end);
      if (!inRun) {
        for (const r of readOperandsOf(ins)) {
          if (dsts.has(r)) return true;
        }
      }
      if (ins.k === "if") {
        if (visit(ins.then, ins.then === list, inRun) || visit(ins.else, ins.else === list, inRun)) return true;
      } else if (ins.k === "switch") {
        for (const c of ins.cases) {
          if (visit(c.body, c.body === list, inRun)) return true;
        }
        if (visit(ins.fallback, ins.fallback === list, inRun)) return true;
      } else if (ins.k === "while") {
        if (visit(ins.condInstrs, ins.condInstrs === list, inRun) || visit(ins.body, ins.body === list, inRun)) return true;
      } else if (ins.k === "blockScope") {
        if (visit(ins.body, ins.body === list, inRun)) return true;
      }
    }
    return false;
  };
  return visit(root, root === list, false);
}

/**
/**
 * One memoized chain-lookup outcome: what the frame walk at the heart of
 * `trace` answers for one (frame, node) pair. `found` carries the resolution
 * the walk would return (the producer's position and instruction, and the
 * frame whose map holds it — the identity the bound check's
 * `frame === entryTop` comparison reads). The two `found: false` flavors are
 * the walk's other terminations: `invisible` (a map hit past the frame's
 * limit — the walk stops and reports no producer) and `none` (the chain
 * exhausted with no producer anywhere below).
 */
type ChainLookup =
  | { found: true; pos: number; instr: IrInstr; frame: Frame }
  | { found: false; invisible: boolean };

const K_INVISIBLE: ChainLookup = { found: false, invisible: true };
const K_NONE: ChainLookup = { found: false, invisible: false };

/**
 * The chain-lookup memo: per Frame, the outcome a walk arriving at that frame
 * has already computed for a node it did not find there.
 *
 * Law (soundness). The lookup `trace` performs at each hop — the first frame
 * at-or-below F whose map holds `node` with `pos < F.limit` — is a pure
 * function of the (frame, node) pair:
 *
 * 1. The lookup reads only `map`, `limit` and `parent`, and every Frame's
 *    triple is assigned once at construction and never written again (the
 *    one post-construction Frame write in this pass, `inner.loopInfo = rec`,
 *    happens right after the node is created, before any deeper walk chains
 *    through it, and the lookup never reads `loopInfo`). Each frame's map is
 *    the flat writer map `buildMap` made from one instruction list; nothing
 *    writes to a frame map afterwards.
 * 2. Everything context-dependent in `trace` — the write-count discipline,
 *    `until`, `constOf`, the counter exemption — is applied AFTER the lookup
 *    returns and re-runs on every call, so the memo never stores a verdict
 *    that depended on it. The memo answers only "where does this chain
 *    resolve this node", for any caller, any ctx — and for any node,
 *    write-once or pooled (the pool's multi-write slots are refused by the
 *    count rule after the lookup, never by the lookup itself).
 * 3. The instruction object an outcome carries is the map's own entry, and
 *    the pass's mutations (the `_unchecked` rename of a site call's `func`,
 *    the `elided` flag, the slice check-run splices) never change which
 *    frame's map holds a node or whether that position is visible — so no
 *    outcome can go stale while its frames live. Frames die with the
 *    function walk; this WeakMap's entries die with them.
 *
 * Engagement. The memo is written at EVERY frame a walk visits and misses —
 * not keyed at the walk's starting frame (the reverted per-arm memo's
 * mistake: the scan builds one fresh all-visible head per arm and per scan,
 * so start-frame keys never repeat and the memo never engaged). The frames a
 * walk passes through on its way down are the scan's BASE frames, created
 * once per nested `if`/`while`/`switch`/`blockScope` and shared as the
 * linked-list tail of every deeper sibling arm's chain. The first probe down
 * an arm chain pins the shared suffix; every later probe from a deeper arm
 * stops at its first memoized ancestor — the same nearest-shared-ancestor
 * O(1) the constprop Layer caches buy (their law 3). On a lowered match the
 * per-site receiver probes ride exactly that chain, and this memo is what
 * turns the pass's quadratic term into a linear residual: a memo walk never
 * goes further than the bare walk would, and every entry write corresponds
 * to a visit the bare walk also made, so the memo can only remove work.
 */
const chainMemo = new WeakMap<Frame, Map<number, ChainLookup>>();

function memoPut(f: Frame, node: number, o: ChainLookup): void {
  let m = chainMemo.get(f);
  if (m === undefined) {
    m = new Map();
    chainMemo.set(f, m);
  }
  m.set(node, o);
}

/** The frames the current hop has visited and missed (trace is not reentrant). */
const memoVisited: Frame[] = [];

/**
 * Follow `local`'s copy chain (loadLocal/declareLocal edges only, through
 * locals written exactly once in the whole function — a rebound local must
 * never carry a proof). Stops when the node is `until`, when the node's own
 * producer is an i32 constant equal to `constOf`, or when the chain ends;
 * returns the stopping node with its producer and the frame that held it.
 * The counter is exempt from the write-count rule: its step writes are part
 * of the shape.
 */
function trace(
  local: number,
  ctx: TraceCtx,
  until: number | undefined,
  constOf: number | undefined,
): { node: number; producer: { pos: number; instr: IrInstr; frame: Frame } | undefined } {
  let node = local;
  for (let steps = 0; steps <= ctx.counts.length; steps++) {
    if (node === until) return { node, producer: undefined };
    let producer: { pos: number; instr: IrInstr; frame: Frame } | undefined;
    memoVisited.length = 0;
    let resolved = false;
    for (let f = ctx.top; f !== undefined; f = f.parent) {
      const hit = f.map.get(node);
      if (hit === undefined) {
        const mo = chainMemo.get(f)?.get(node);
        if (mo !== undefined) {
          // The shared suffix below this frame answered this lookup before:
          // pin the outcome at every frame this walk missed above it, then
          // take the memo's answer.
          for (const v of memoVisited) memoPut(v, node, mo);
          if (mo.found) {
            producer = { pos: mo.pos, instr: mo.instr, frame: mo.frame };
          } else if (mo.invisible) {
            return { node, producer: undefined };
          }
          resolved = true;
          break;
        }
        memoVisited.push(f);
        continue;
      }
      if (hit.pos >= f.limit) {
        for (const v of memoVisited) memoPut(v, node, K_INVISIBLE);
        return { node, producer: undefined };
      }
      producer = { pos: hit.pos, instr: hit.instr, frame: f };
      const o: ChainLookup = { found: true, pos: hit.pos, instr: hit.instr, frame: f };
      for (const v of memoVisited) memoPut(v, node, o);
      resolved = true;
      break;
    }
    if (!resolved) {
      for (const v of memoVisited) memoPut(v, node, K_NONE);
    }
    if (
      constOf !== undefined &&
      producer?.instr.k === "const" &&
      producer.instr.wasm === "i32" &&
      Number(producer.instr.value) === constOf
    ) {
      return { node, producer };
    }
    if (
      node !== ctx.counterExempt &&
      (ctx.counts[node] ?? 0) !== 1 &&
      producer !== undefined
    ) {
      return { node, producer };
    }
    const instr = producer?.instr;
    if (instr?.k === "loadLocal") {
      node = instr.src;
    } else if (instr?.k === "declareLocal" && instr.init !== undefined) {
      node = instr.init;
    } else if (instr?.k === "storeLocal") {
      // A write-once storeLocal (the inliner's parameter bindings, and any
      // one-assignment local) holds its source's value: the same copy edge
      // loadLocal/declareLocal name. The write-count gate above already
      // refused a rebound slot.
      node = instr.src;
    } else {
      return { node, producer };
    }
  }
  return { node, producer: undefined };
}

/** Does `local`'s value flow (through plain copies) from `target`? */
function tracesTo(local: number, target: number, ctx: TraceCtx): boolean {
  return trace(local, ctx, target, undefined).node === target;
}

/** Does `local`'s value flow (through plain copies) to any of `targets`? */
function tracesToAnyRoot(local: number | undefined, targets: Set<number>, ctx: TraceCtx): boolean {
  if (local === undefined) return false;
  for (const t of targets) {
    if (tracesTo(local, t, ctx)) return true;
  }
  return false;
}

/** Does `local`'s chain end at an i32 constant with value `value`? */
function tracesToConst(local: number, value: number, ctx: TraceCtx): boolean {
  const stop = trace(local, ctx, undefined, value);
  const instr = stop.producer?.instr;
  return instr?.k === "const" && instr.wasm === "i32" && Number(instr.value) === value;
}

/**
 * The pure-copy edge `instr` writes into its slot, as the chased-through slot
 * it reads — `loadLocal`, `declareLocal`-with-init, and (alias flavor only)
 * `storeLocal`. Anything else writes a computed value: opaque, undefined.
 */
function copyEdgeOf(instr: IrInstr, allowStore: boolean): number | undefined {
  if (instr.k === "loadLocal") return instr.src;
  if (instr.k === "declareLocal" && instr.init !== undefined) return instr.init;
  if (allowStore && instr.k === "storeLocal") return instr.src;
  return undefined;
}

/**
 * The slot whose value a MULTI-write local provably carries at one use — the
 * dominating pure-copy edge feeding it — or undefined when no such proof.
 * This is the one-edge resolver that lets the elision proofs see through the
 * wide-match temp pool (`lower/match.ts`'s MATCH_TEMP_POOL_MIN_ARMS): past
 * 256 arms the per-arm operand copies (`evalToTemp`'s recv/barg slots) ride
 * REUSED slots, so the copy is a multi-write local and the write-once chase
 * (`trace` / `findRoot` / `resolveLocal`) refuses it at its entry — the
 * whole loop's elision dies exactly at the pool gate. The copy itself is
 * still provable, because the write that feeds the use dominates it:
 *
 * - In the site's OWN list the dominating write is exact: the last write of
 *   the slot before the use's position, found by scanning backwards (a
 *   whole-list map would hold only the list's LAST write, which a later
 *   mint in the same list can overwrite).
 * - A PREFIX frame's map also holds the list's last write; the frame's limit
 *   keeps only writes before the inner region spawned, and such a write
 *   dominates everything inside. When the last write sits past the limit an
 *   earlier one may still dominate, but the map cannot recover it — the
 *   chain ends (undefined), exactly `trace`'s own refusal.
 * - All-visible heads (limit Infinity) name lists the own-list scan already
 *   covers or sibling regions the chain must not trust; they are skipped.
 * - The edge must be a pure copy. A copy reads its source's value AT the
 *   copy, and no write the scans refuse can sit between the dominating copy
 *   and the use — the caller's temporal proof (the pre-step gate, the
 *   condition snapshot, the read-only receiver law) is stated on the SITE
 *   and carries over to the edge.
 *
 * The resolver returns the SOURCE slot only; the caller hands it to the
 * write-once chase with its discipline intact — a multi-write source still
 * refuses there, so the added power is exactly one dominance-proven edge.
 */
function dominatingCopySource(
  local: number,
  ownList: IrInstr[] | undefined,
  ownPos: number | undefined,
  chain: Frame | undefined,
  allowStore: boolean,
): number | undefined {
  if (ownList !== undefined && ownPos !== undefined) {
    for (let p = ownPos - 1; p >= 0; p--) {
      const instr = ownList[p]!;
      if (writerOf(instr) === local) {
        // The innermost dominating write sits in the site's own list: its
        // edge is the whole answer (a copy names the source; an opaque write
        // shadows every outer frame, since writes after the site cannot feed
        // it and earlier outer writes are shadowed by this one).
        return copyEdgeOf(instr, allowStore);
      }
    }
    // No write before the site in its own list: the value comes from an
    // enclosing prefix — the site sits in a nested list (a guarded arm's
    // body) while the copy lives in the arm block above it.
  }
  for (let f = chain; f !== undefined; f = f.parent) {
    if (f.limit === Infinity) continue;
    const hit = f.map.get(local);
    if (hit === undefined) continue;
    if (hit.pos >= f.limit) return undefined;
    return copyEdgeOf(hit.instr, allowStore);
  }
  return undefined;
}

/**
 * `tracesTo`, seeing through one pooled operand copy at the site. A
 * single-write argument behaves exactly like the bare chase (the pool only
 * changes the shapes past the 256-arm gate); a multi-write argument resolves
 * its dominating copy edge and chases from the source with the discipline
 * intact. `ownList`/`ownPos` name the site's own list and position; `chain`
 * is the site's visibility chain (all-visible heads are skipped).
 */
function argTracesTo(
  arg: number,
  target: number,
  ctx: TraceCtx,
  ownList: IrInstr[] | undefined,
  ownPos: number | undefined,
  chain: Frame | undefined,
): boolean {
  // Identity: the argument names the target slot itself. Under the
  // structured-SSA spelling the moved constprop's direct-store
  // materialization leaves the counter's carrier row as the index argument
  // verbatim (multi-write: init + step, so the write-once chase below would
  // refuse it) — but naming the slot is the strongest form of the proof,
  // stronger than any copy chain, and the caller's positional laws (the
  // condition snapshot, the pre-step gate) are stated on the site and
  // independent of how the value reached it.
  if (arg === target) return true;
  if ((ctx.counts[arg] ?? 0) <= 1) return tracesTo(arg, target, ctx);
  const src = dominatingCopySource(arg, ownList, ownPos, chain, false);
  if (src === undefined) return false;
  if (src === target) return true;
  if ((ctx.counts[src] ?? 0) !== 1) return false;
  return tracesTo(src, target, ctx);
}

/**
 * `findRoot`, seeing through one pooled operand copy at the site (the alias
 * flavor: `storeLocal` edges follow, `findRoot`'s own law). Same
 * discipline split as `argTracesTo`.
 */
function argFindRoot(
  arg: number,
  roots: Set<number>,
  ctx: TraceCtx,
  ownList: IrInstr[] | undefined,
  ownPos: number | undefined,
  chain: Frame | undefined,
): number | undefined {
  if ((ctx.counts[arg] ?? 0) <= 1) return findRoot(arg, roots, ctx);
  const src = dominatingCopySource(arg, ownList, ownPos, chain, true);
  if (src === undefined) return undefined;
  return findRoot(src, roots, ctx);
}

/**
 * The entry slot for `resolveLocal` at a site's index argument: the argument
 * itself when it obeys the write-once discipline, else the dominating copy
 * edge's source (undefined when none — the caller refuses). `resolveLocal`
 * itself keeps every rule: the source it receives must be single-write or a
 * recognized induction, exactly as before.
 */
function resolveEntry(
  arg: number,
  counts: number[],
  ownList: IrInstr[] | undefined,
  ownPos: number | undefined,
  chain: Frame | undefined,
): number | undefined {
  if ((counts[arg] ?? 0) <= 1) return arg;
  return dominatingCopySource(arg, ownList, ownPos, chain, false);
}

/**
 * Per-list writer-map cache. The pass builds a map for every instruction list
 * it frames and scans, and the interval analysis walks the same lists from
 * several callers; rebuilding the map per probe was a quadratic component of
 * the prefix rescans. The list is the key; the recorded length guards the one
 * mutation this pass performs on a list — deleteSliceRuns splices check-group
 * runs out (length strictly shrinks), which rebuilds the map on the next
 * request. Renames mutate an instruction's func/elided fields only, never the
 * writer identity the map records.
 */
const buildMapCache = new WeakMap<IrInstr[], { length: number; map: Frame["map"] }>();

function buildMap(instrs: IrInstr[]): Frame["map"] {
  const cached = buildMapCache.get(instrs);
  if (cached !== undefined && cached.length === instrs.length) return cached.map;
  const map = new Map<number, { pos: number; instr: IrInstr }>();
  for (let pos = 0; pos < instrs.length; pos++) {
    const dst = writerOf(instrs[pos]!);
    if (dst !== undefined) map.set(dst, { pos, instr: instrs[pos]! });
  }
  buildMapCache.set(instrs, { length: instrs.length, map });
  return map;
}

/**
 * The i32 constant the local's single producer in `map` holds, or undefined.
 * The operands checked here are the lowering's own temporaries in the same
 * instruction list — single-write by construction — so the flat map is the
 * whole story.
 */
function constProducerOf(local: number, map: Frame["map"], chain?: Frame): number | undefined {
  for (let f: Frame | undefined = { map, limit: Infinity, parent: chain }; f !== undefined; f = f.parent) {
    const ins = f.map.get(local)?.instr;
    if (ins === undefined) continue;
    if (ins.k !== "const" || ins.wasm !== "i32") return undefined;
    const v = Number(ins.value);
    return Number.isInteger(v) ? v : undefined;
  }
  return undefined;
}

/**
 * Match the checked slice access's check group at `start`: the exact run the
 * lowerer's `emitSliceAccessParts(checked = true)` emits, from the view's len
 * word read through the trap branch —
 *
 *   groupGet lenT <- s.member 2
 *   const 0
 *   binop neg  = lt(idx, 0)
 *   binop over = ge(idx, lenT)
 *   binop bad  = or(neg, over)
 *   const TRAP_KIND_INDEX_OOB, const spanOffset, const 0, const 0
 *   if bad { call __rho_trap(kind, idx, lenT, spanOffset, 0, 0) }  (else empty)
 *
 * Everything else between the head and the `if` must be one of the listed
 * shapes with the listed operand identities (any other instruction — another
 * compare, a call — refuses), so the run is the element check and nothing
 * else: the view creation's bounds law spells seven comparisons and a
 * different operand set, the assert builtins use other trap kinds and no len
 * word read, and a division check has no groupGet at its head. One deviation
 * from the lowering's own shape is accepted: constprop's block-local GVN may
 * have folded this group's negative-index compare into an earlier group's
 * (several sites on one view lower identical `lt(counter, 0)` compares),
 * leaving a plain `loadLocal` of the shared result where the compare stood.
 * The match returns that load so the caller can prove it names the counter's
 * own test (its producer must chase to `binop lt(_, 0)` with the loaded side
 * tracing to the loop counter — the same value the proof bounds, so the
 * shared compare is exactly `counter < 0` and false at every pre-step site).
 * Whether the run may DELETE is a separate gate — nothing outside the run
 * may read anything the run writes (a shared compare result is exactly such
 * an external read, and it holds the earliest group back until the sharing
 * groups are gone). Two checks never overlap: a second groupGet inside a run
 * would refuse the outer match.
 */
function matchSliceCheckGroup(
  instrs: IrInstr[],
  start: number,
  map: Frame["map"],
  chain?: Frame,
): { end: number; idx: number; sharedNeg?: { dst: number; src: number } } | undefined {
  const head = instrs[start]!;
  if (head.k !== "groupGet" || head.member !== 2 || head.wasm !== "i32") return undefined;
  const lenT = head.dst;
  let idx: number | undefined;
  let neg = -1;
  let negRhs = -1;
  let over = -1;
  let bad = -1;
  let orLhs = -1;
  let orRhs = -1;
  let sharedNeg: { dst: number; src: number } | undefined;
  for (let j = start + 1; j < instrs.length && j - start <= 12; j++) {
    const ins = instrs[j]!;
    if (ins.k === "const") continue;
    if (ins.k === "loadLocal") {
      // The GVN-shared negative compare (see above): at most one, and only
      // when the group has no `lt` of its own.
      if (sharedNeg !== undefined || neg !== -1) return undefined;
      sharedNeg = { dst: ins.dst, src: ins.src };
      continue;
    }
    if (ins.k === "binop" && ins.wasm === "i32") {
      if (ins.op === "lt") {
        if (idx !== undefined) return undefined;
        idx = ins.lhs;
        neg = ins.dst;
        negRhs = ins.rhs;
        continue;
      }
      if (ins.op === "ge") {
        if (idx !== undefined && ins.lhs !== idx) return undefined;
        idx = ins.lhs;
        if (ins.rhs !== lenT) return undefined;
        over = ins.dst;
        continue;
      }
      if (ins.op === "or") {
        if (bad !== -1) return undefined;
        bad = ins.dst;
        orLhs = ins.lhs;
        orRhs = ins.rhs;
        continue;
      }
      return undefined;
    }
    if (ins.k !== "if") return undefined;
    if (idx === undefined || over === -1 || bad === -1) return undefined;
    if (neg === -1 && sharedNeg === undefined) {
      // The structured-SSA spelling's GVN-shared negative compare: the `or`
      // reads an earlier group's `lt(idx, 0)` row DIRECTLY — no loadLocal
      // hop (the moved constprop dissolved it). The producer lookup names
      // the row; the deletion gate re-verifies the producer's shape (an lt
      // over this idx with a zero rhs) and the fixpoint's read-outside law
      // keeps any group whose deletion would strand the shared row.
      const sharedRow = (cand: number): boolean => {
        for (let f: Frame | undefined = { map, limit: Infinity, parent: chain }; f !== undefined; f = f.parent) {
          const prod = f.map.get(cand)?.instr;
          if (prod === undefined) continue;
          return prod.k === "binop" && prod.op === "lt" && prod.wasm === "i32" && prod.lhs === idx && constProducerOf(prod.rhs, map, chain) === 0;
        }
        return false;
      };
      if (sharedRow(orLhs)) sharedNeg = { dst: orLhs, src: orLhs };
      else if (sharedRow(orRhs)) sharedNeg = { dst: orRhs, src: orRhs };
      else return undefined;
    }
    const negSide = neg !== -1 ? neg : sharedNeg!.dst;
    if ((orLhs !== negSide || orRhs !== over) && (orLhs !== over || orRhs !== negSide)) return undefined;
    // Two trap-arm spellings: the lowerer's single trap call, and the
    // structured-SSA materializer's trap call followed by `unreachable`
    // (the diverging branch made explicit).
    if (ins.else.length !== 0 || ins.then.length < 1 || ins.then.length > 2) return undefined;
    if (ins.then.length === 2 && ins.then[1]!.k !== "unreachable") return undefined;
    const t = ins.then[0]!;
    if (t.k !== "call" || t.func !== "__rho_trap" || t.args.length !== 6) return undefined;
    if (constProducerOf(t.args[0]!, map, chain) !== TRAP_KIND_INDEX_OOB) return undefined;
    if (t.args[1] !== idx || t.args[2] !== lenT) return undefined;
    if (constProducerOf(t.args[3]!, map, chain) === undefined) return undefined;
    if (constProducerOf(t.args[4]!, map, chain) !== 0 || constProducerOf(t.args[5]!, map, chain) !== 0) return undefined;
    if (neg !== -1 && constProducerOf(negRhs, map, chain) !== 0) return undefined;
    return sharedNeg !== undefined ? { end: j, idx, sharedNeg } : { end: j, idx };
  }
  return undefined;
}

export function elideBoundsChecks(
  module: IrModule,
  compoundConditions = true,
  analyses?: AnalysisCache,
  /** The subset of functions the walk may touch (the oir pipeline's
   * per-function fallback keys the legacy treatment to exactly the
   * functions its conversion bailed on — the converted ones are done).
   * Undefined walks every function, as always. */
  only?: Set<IrFunc>,
): void {
  // A user function sharing a helper's name would make a rename redirect the
  // call into user code; such a module simply keeps its checks.
  const userFns = userFnNamesOf(module, analyses);
  // The facts face: the substrate's independent range derivation cross-checks
  // every rename (factsRangeVeto below). Lazy per query — a function whose
  // conversion bails answers undefined, which vetoes nothing.
  const facts = oirFacts(module, analyses);
  for (const fn of module.funcs) {
    if (only !== undefined && !only.has(fn)) continue;
    const counts: number[] = [];
    // Length knowledge can only come from a length read, a collection
    // allocation, or a slice view (whose len word is a groupGet on a
    // slice-typed binding). A function carrying none of those has no law for
    // the interval analysis to prove: skip the whole knowledge block instead
    // of walking every loop's prefix for a state that can never seed a lens.
    // The fill constructors (`Array.new(n, v)` / `Bytes.new(n, v)` and their
    // bulk-fill twins) carry a length fact too — the allocated collection's
    // length IS their count argument.
    let hasLengthKnowledge = fn.locals.some((local) => isSlice(local.type));
    walkInstrs(fn.body, (instr) => {
      const dst = writerOf(instr);
      if (dst !== undefined) counts[dst] = (counts[dst] ?? 0) + 1;
      if (!hasLengthKnowledge && instr.k === "call") {
        const func = baseName(instr.func);
        if (
          func === "rho_array_len" ||
          func === "rho_bytes_len" ||
          func.startsWith("rho_array_new") ||
          func.startsWith("rho_bytes_new") ||
          func.startsWith("rho_array_fill_val") ||
          func.startsWith("__rho_array_fill_new") ||
          func === "__rho_bytes_fill_new"
        ) {
          hasLengthKnowledge = true;
        }
      }
    });

    /**
     * One instruction list the walk is scanning. The walk drives a stack of
     * these instead of recursing (the rc.ts WalkFrame / inline.ts
     * TransformFrame pattern): lowered match arms nest one `if` per arm, the
     * tree's depth grows with the arm count, and the recursive form threw
     * RangeError past ~6500 arms (bisected on the pre-fix build: 6500 arms
     * compiled, 6600 threw). There is no per-frame output to assemble —
     * the pass renames `call` instructions in place — so a frame carries only
     * control state and the visibility chains, and a finished frame just pops.
     *
     * Receiver-length knowledge is carried incrementally per frame: a frame
     * keeps the state after its own prefix up to knowledgeCursor, inheriting
     * a clone of its parent's state at spawnPos on first use. Each list's
     * prefix is scanned once — advancing across new instructions as queries
     * move forward — instead of rescanning 0..pos at every loop, and a child
     * frame stays state-free until a loop inside it actually needs knowledge,
     * so a deeply nested lowered match with no consuming loop pays nothing
     * for the walk (the quadratic the old per-frame rescan was written to
     * avoid). The state is lazy for the same reason: a frame only advances
     * when a query reaches it, and ancestor prefixes are caught up on demand.
     */
    interface WalkFrame {
      /** The instruction list this frame is walking. */
      instrs: IrInstr[];
      /** Index of the next instruction to process. */
      i: number;
      /** This list's writers by position (its own producer visibility). */
      map: Frame["map"];
      /** The visibility chain enclosing this list; undefined at the body. */
      chain: Frame | undefined;
      /** All-visible trace head for this list (producers anywhere within it). */
      traceTop: Frame;
      /** The frame this one spawned from; undefined at the body. */
      parentFrame: WalkFrame | undefined;
      /** This frame's spawn position in the parent's list. */
      spawnPos: number;
      /** Cached knowledge after this list's prefix up to knowledgeCursor. */
      knowledge?: KnowledgeState;
      /** Next top-level index in this list not yet applied to knowledge. */
      knowledgeCursor?: number;
    }

    /**
     * The knowledge valid at `pos` of `fr`'s list: the state accumulated by
     * every enclosing list's prefix up to this frame's spawn, then this
     * list's own prefix up to `pos`. The scan recognizes build laws in the
     * prefixes, so a later loop inherits the earlier loop's law exactly when
     * nothing in between killed it. Each frame advances its prefix scan from
     * its cursor to the requested end, so every instruction's effect is
     * applied once per frame state instead of replaying the whole prefix at
     * every loop.
     */
    const knowledgeAt = (fr: WalkFrame, pos: number): KnowledgeState => {
      // Collect the frame chain innermost-first, then walk it outermost-first:
      // each ancestor advances to the spawn position of the frame below it,
      // and a newly initialized child clones its parent's state at that point.
      const chain: WalkFrame[] = [];
      for (let frame: WalkFrame | undefined = fr; frame !== undefined; frame = frame.parentFrame) chain.push(frame);
      for (let idx = chain.length - 1; idx >= 0; idx--) {
        const frame = chain[idx]!;
        const end = idx > 0 ? chain[idx - 1]!.spawnPos : pos;
        if (frame.knowledge === undefined) {
          const parent = idx + 1 < chain.length ? chain[idx + 1]!.knowledge : undefined;
          frame.knowledge =
            parent === undefined
              ? {
                  lens: new Map(),
                  mutated: new Set(),
                  roots: new Set(),
                  fresh: new Set(),
                  epoch: 0,
                  lenReads: new Map(),
                  latestLen: new Map(),
                }
              : {
                  lens: new Map(parent.lens),
                  mutated: new Set(parent.mutated),
                  roots: new Set(parent.roots),
                  fresh: new Set(parent.fresh),
                  epoch: parent.epoch,
                  lenReads: new Map(parent.lenReads),
                  latestLen: new Map(parent.latestLen),
                };
          frame.knowledgeCursor = 0;
        }
        const from = frame.knowledgeCursor ?? 0;
        if (from < end) {
          scanPrefix(frame.instrs, from, end, frame.knowledge, counts, frame.chain, frame.traceTop, fn);
          frame.knowledgeCursor = end;
        }
      }
      return fr.knowledge!;
    };

    /**
     * Walk the function body. Children spawn in the recursive form's order
     * (condition before body, then before else — pushed reversed, since the
     * stack is LIFO), each with one fresh chain node holding this list's map
     * limited to the spawn position, so producers after a nested block never
     * flow into it. At each `while`: the counting-loop proof first (it keeps
     * its law on the shapes it accepts), then — on a bounce — the
     * interval analysis over the knowledge at the loop.
     */
    const rootMap = buildMap(fn.body);
    const stack: WalkFrame[] = [
      {
        instrs: fn.body,
        i: 0,
        map: rootMap,
        chain: undefined,
        traceTop: { map: rootMap, limit: Infinity, parent: undefined },
        parentFrame: undefined,
        spawnPos: -1,
      },
    ];
    while (stack.length > 0) {
      const fr = stack[stack.length - 1]!;
      if (fr.i >= fr.instrs.length) {
        stack.pop();
        continue;
      }
      const pos = fr.i;
      fr.i++;
      const instr = fr.instrs[pos]!;
      if (instr.k === "while") {
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        let rec = recognizeInduction(instr, fr.instrs, pos, inner, counts, fn);
        if (rec === undefined) rec = recognizeZip(instr, fr.instrs, pos, inner, counts);
        inner.loopInfo = rec;
        const completed = analyzeLoop(
          instr,
          fr.instrs,
          pos,
          inner,
          counts,
          userFns,
          compoundConditions,
          (slot) => fn.locals[slot]?.heap === true,
          facts,
          fn,
          () => knowledgeAt(fr, pos),
        );
        if (!completed && rec !== undefined && hasLengthKnowledge) {
          // The interval analysis over the knowledge at the loop. A build law
          // this loop itself matches needs no establishing here: it only
          // describes the length AFTER the loop, and a later loop's
          // knowledgeAt re-derives it while scanning the prefix. The frame's
          // cached prefix state is cloned for lens — the one map
          // analyzeLoopInterval seeds condition snapshots and bound-derived
          // length facts into; mutated, roots and fresh are read-only here.
          const knowledge = knowledgeAt(fr, pos);
          analyzeLoopInterval(instr, rec, inner, counts, userFns, {
            lens: new Map(knowledge.lens),
            mutated: knowledge.mutated,
            roots: knowledge.roots,
            fresh: knowledge.fresh,
            epoch: knowledge.epoch,
            lenReads: knowledge.lenReads,
            latestLen: knowledge.latestLen,
          }, facts, fn);
        }
        const bodyMap = buildMap(instr.body);
        const condMap = buildMap(instr.condInstrs);
        stack.push(
          {
            instrs: instr.body,
            i: 0,
            map: bodyMap,
            chain: inner,
            traceTop: { map: bodyMap, limit: Infinity, parent: fr.traceTop },
            parentFrame: fr,
            spawnPos: pos,
          },
          {
            instrs: instr.condInstrs,
            i: 0,
            map: condMap,
            chain: inner,
            traceTop: { map: condMap, limit: Infinity, parent: fr.traceTop },
            parentFrame: fr,
            spawnPos: pos,
          },
        );
      } else if (instr.k === "if") {
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        const thenMap = buildMap(instr.then);
        const elseMap = buildMap(instr.else);
        stack.push(
          {
            instrs: instr.else,
            i: 0,
            map: elseMap,
            chain: inner,
            traceTop: { map: elseMap, limit: Infinity, parent: fr.traceTop },
            parentFrame: fr,
            spawnPos: pos,
          },
          {
            instrs: instr.then,
            i: 0,
            map: thenMap,
            chain: inner,
            traceTop: { map: thenMap, limit: Infinity, parent: fr.traceTop },
            parentFrame: fr,
            spawnPos: pos,
          },
        );
      } else if (instr.k === "switch") {
        // The match dispatch's arms are branch frames like an `if`'s: each
        // sees the state at the switch (the tag's producers). The stack pops
        // the last push first, so the fallback goes deepest and the cases
        // ascend to keep arm 0 first.
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        const armFrame = (body: IrInstr[]) => {
          const map = buildMap(body);
          return {
            instrs: body,
            i: 0,
            map,
            chain: inner,
            traceTop: { map, limit: Infinity, parent: fr.traceTop },
            parentFrame: fr,
            spawnPos: pos,
          };
        };
        stack.push(armFrame(instr.fallback));
        for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push(armFrame(instr.cases[ci]!.body));
      } else if (instr.k === "blockScope") {
        // The inliner's region: straight-line for producer visibility (one
        // entry, both exits merge inside), so the body sees this list's
        // producers up to the region like an `if` branch does.
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        const bodyMap = buildMap(instr.body);
        stack.push({
          instrs: instr.body,
          i: 0,
          map: bodyMap,
          chain: inner,
          traceTop: { map: bodyMap, limit: Infinity, parent: fr.traceTop },
          parentFrame: fr,
          spawnPos: pos,
        });
      }
    }
  }
}

/**
 * The compound condition's structural half: `declareLocal r` head, the
 * comparison over direct operands (index 1) or over its two fresh loads
 * (index 3), and nothing but `if`s past it — the lowerer's short-circuit
 * spine, one `if` per `&&`/`||` operator past the first conjunct. Returns
 * the comparison's index, undefined on any other shape.
 */
function compoundConditionShape(cond: IrInstr[]): number | undefined {
  // Three spellings: the lowerer's own (a head declare, then the two
  // operand loads, then the comparison — li 3); the declare kept over a
  // direct-operand comparison (li 1); and the structured-SSA spelling
  // where the moved constprop dissolves both the head declare and the
  // operand loads into value edges, leaving the comparison first (li 0) —
  // the spine's result slot is then a block-argument carrier the arms'
  // stores write, with no declare to count.
  if (cond.length < 2) return undefined;
  if (cond[0]!.k !== "declareLocal" && cond[0]!.k !== "binop") return undefined;
  const li = cond[0]!.k === "declareLocal" ? (cond[1]!.k === "binop" ? 1 : 3) : 0;
  const cmp = cond[li];
  const spineIf = cond[li + 1];
  if (
    cmp === undefined ||
    cmp.k !== "binop" ||
    cmp.op !== "lt" ||
    cmp.wasm !== "i32" ||
    spineIf === undefined ||
    spineIf.k !== "if" ||
    spineIf.cond !== cmp.dst
  ) {
    return undefined;
  }
  if (li === 3) {
    const l1 = cond[1]!;
    const l2 = cond[2]!;
    if (l1.k !== "loadLocal" || l2.k !== "loadLocal" || cmp.lhs !== l1.dst || cmp.rhs !== l2.dst) {
      return undefined;
    }
  }
  for (let i = li + 1; i < cond.length; i++) {
    if (cond[i]!.k !== "if") return undefined;
  }
  return li;
}

/**
 * The compound condition's REST law: every instruction past the comparison is
 * a scalar spine kind, a safe read, or a call receiving no heap value, and
 * every slot the condition writes has ALL its function-wide writers inside
 * the condition — the counter's step write and the bound's producer both sit
 * outside `condInstrs`, so the confinement clause refuses them by arithmetic,
 * not by name. The call law is the gap and body scans' own (a scalar argument
 * is a copy, not a reference, so the callee cannot reach X through it; a read
 * cannot change any object), stated here because the spine re-runs at the
 * head of every iteration.
 */
function compoundConditionLaw(
  cond: IrInstr[],
  li: number,
  counts: number[],
  isHeap: (slot: number) => boolean,
): boolean {
  const writers: number[] = [];
  const count = (slot: number | undefined): void => {
    if (slot !== undefined) writers[slot] = (writers[slot] ?? 0) + 1;
  };
  const walk = (instrs: IrInstr[]): boolean => {
    for (const ins of instrs) {
      switch (ins.k) {
        case "if":
          if (!walk(ins.then) || !walk(ins.else)) return false;
          break;
        case "blockScope":
          // The inliner's splice region: straight-line by its own law, so its
          // body rides the same kinds walk as the list it sits in.
          if (!walk(ins.body)) return false;
          break;
        case "leaveBlock":
          // The blockScope's terminator: a branch to the block's end (Wasm
          // `br`) — no write, no call, nothing the law scans. Everything
          // after it in the same list is dead, and walking the dead tail
          // only ever makes the confinement clause stricter (a dead write
          // joins the inside counts, never the function-wide ones), so no
          // dead-code handling is needed beyond admitting the kind.
          break;
        case "declareLocal":
          count(ins.local);
          break;
        case "const":
        case "loadLocal":
        case "binop":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
        case "loadField":
        case "loadPayload":
        case "enumTag":
          // Reads and pure scalar computation; the result slot is a fresh
          // condition-local temp the confinement clause prices.
          count(writerOf(ins));
          break;
        case "storeLocal":
          // A write (an inlined callee's merge temp): harmless exactly when
          // every function-wide writer of the slot sits inside the condition,
          // which the confinement clause below decides — a write to the
          // counter, the bound or anything else with outside writers refuses.
          count(ins.dst);
          break;
        case "call":
          // A safe read (element access or len) or a call receiving no heap
          // value — the same law the gap and body scans carry (a scalar
          // argument is a copy, not a reference, so the callee cannot reach
          // X through it).
          if (!SAFE_CALLS.has(ins.func) && !(ins.args === undefined || ins.args.every((a) => !isHeap(a)))) {
            return false;
          }
          count(ins.dst);
          break;
        default:
          return false;
      }
    }
    return true;
  };
  for (let i = li + 1; i < cond.length; i++) {
    const ins = cond[i]!;
    if (ins.k !== "if") return false;
    if (!walk(ins.then) || !walk(ins.else)) return false;
  }
  if (li > 0) {
    const head = cond[0]!;
    if (head.k !== "declareLocal") return false;
    count(head.local);
  }
  const cmpIns = cond[li]!;
  if (cmpIns.k !== "binop") return false;
  count(cmpIns.dst);
  if (li === 3) {
    const l1 = cond[1]!;
    const l2 = cond[2]!;
    if (l1.k === "loadLocal") count(l1.dst);
    if (l2.k === "loadLocal") count(l2.dst);
  }
  for (let slot = 0; slot < writers.length; slot++) {
    const inside = writers[slot];
    if (inside === undefined) continue;
    if ((counts[slot] ?? 0) !== inside) {
      return false;
    }
  }
  return true;
}

/**
 * Match one `while` against the proven shape and, when everything holds,
 * rename its in-range element accesses to the `_unchecked` helpers.
 * `entryTop` is the visibility node of the list containing the loop: its map
 * is that list's writers, its limit the loop's position, its parent chain the
 * enclosing lists. Returns true when the loop matched the shape and the
 * rename phase ran (even when it renamed zero sites — the bare-counter law
 * is then this loop's law, and the interval analysis must not add to it);
 * false when the loop bounced, handing it to the interval analysis.
 */
/**
 * The facts cross-check: the substrate's independent range derivation
 * vetoes the rename when its answer CONTRADICTS the gate's exact proof —
 * the containment law. A sound facts interval contains every runtime
 * value, so its low end can never sit ABOVE the gate's own low end (the
 * gate's endpoints are exact algebra over attained values: the interval
 * gate's `idx.lo` and the counting gate's exact init). A numeric facts low
 * end past the gate's proves the fact unsound, and the rename refuses. The
 * other direction — a wider or symbolic facts range, a conversion bail —
 * vetoes nothing: an over-approximation is always sound, so the cross-check
 * is refuse-only and never costs a rename a correct facts layer cannot
 * refute, and never adds one the engine's own gates kept. The
 * planted-wrong-fact mutation test narrows the fact through exactly this
 * seam and the byte-level effect must name itself.
 */
function factsRangeVeto(facts: OirFacts | undefined, fn: IrFunc, site: IrInstr, gateLo: number): boolean {
  if (facts === undefined) return false;
  const oir = facts.oirOf(fn, site);
  if (oir === undefined) return false;
  const index = oir.operands[1];
  if (index === undefined) return false;
  const iv = facts.rangeOf(index);
  if (iv === undefined) return false;
  if (iv.lo.atoms.size !== 0) return false; // symbolic: contains any value
  return iv.lo.const > gateLo;
}

function analyzeLoop(
  loop: Extract<IrInstr, { k: "while" }>,
  entryList: IrInstr[],
  whilePos: number,
  entryTop: Frame,
  counts: number[],
  userFns: Set<string>,
  compoundConditions: boolean,
  isHeap: (slot: number) => boolean,
  facts: OirFacts | undefined,
  fn: IrFunc,
  guardedLens?: () => KnowledgeState,
): boolean {
  // -- condition shape: `counter < end`, in two spellings the lowerer emits --
  //
  // (a) the exact three-instruction form over two fresh loads;
  // (b) the compound short-circuit spine `counter < end && REST` — filter,
  //     take and search loops spell it (`while i < n && (limit < 0 || seen <
  //     limit)` is every std/iter terminal's fused walk). The lowerer emits
  //     `declareLocal r; binop lt(counter, end); if ...spine writing r...`
  //     (an `&&`/`||` chain nests one `if` per operator, every one reading
  //     the previous conjunct's result), so the matcher admits any length
  //     past the comparison and the spine law below prices the rest. The
  //     comparison's operands may be the spine's own loads or carrier rows
  //     read directly (the structured-SSA spelling).
  //
  // (b) the structured-SSA spelling: one comparison whose operands read the
  //     counter's and the bound's rows directly — the moved constprop
  //     dissolves the operand loads into value edges, the same shape
  //     recognizeInduction's scalarConditionRegion already validates kinds
  //     for. The slots it names are the same ones the init trace, the step
  //     scan and the site gate chase below; the law is unchanged, only the
  //     copy level between the row and the comparison is gone.
  //
  // The counting proof itself never looks at the condition again: the
  // counter's init and step writes and the bound's producer all live outside
  // `condInstrs`, and the body runs only when the whole condition held, so
  // `counter < end` at body entry is exactly the evidence the simple form
  // carried. What the REST must additionally satisfy is what the gap and
  // body scans already demand of the code around the loop, stated where the
  // condition lives: REST re-runs at the head of every iteration, so it must
  // not be able to touch the counter, the bound or the receiver. The law
  // (compoundConditionLaw) admits only the scalar spine kinds and the safe
  // reads — access and len calls, which cannot change any object — and every
  // write to a slot whose function-wide writers are not all inside the
  // condition itself refuses (the counter's step write and the bound's
  // producer both sit outside, so the confinement clause refuses them without
  // naming either). A user call refuses outright: it could reach X through an
  // alias this pass does not track, the same refusal the gap scan makes.
  const cond = loop.condInstrs;
  let counter: number;
  let endLocal: number;
  let compoundLi: number | undefined;
  if (
    cond.length === 3 &&
    cond[0]!.k === "loadLocal" &&
    cond[1]!.k === "loadLocal" &&
    cond[2]!.k === "binop" &&
    cond[2]!.op === "lt" &&
    cond[2]!.wasm === "i32" &&
    cond[2]!.lhs === cond[0]!.dst &&
    cond[2]!.rhs === cond[1]!.dst
  ) {
    counter = cond[0]!.src;
    endLocal = cond[1]!.src;
  } else if (
    cond.length === 1 &&
    cond[0]!.k === "binop" &&
    cond[0]!.op === "lt" &&
    cond[0]!.wasm === "i32"
  ) {
    counter = cond[0]!.lhs;
    endLocal = cond[0]!.rhs;
  } else {
    // The compound short-circuit spine: structure only here; the REST's law
    // (kinds, confinement, safe-call-only) runs once the receiver is known —
    // compoundConditionLaw below.
    const li = compoundConditions ? compoundConditionShape(cond) : undefined;
    if (li === undefined) { return false; }
    const cmp = cond[li]!;
    compoundLi = li;
    if (li === 3) {
      const l1 = cond[1];
      const l2 = cond[2];
      if (l1?.k !== "loadLocal" || l2?.k !== "loadLocal") return false;
      counter = l1.src;
      endLocal = l2.src;
    } else {
      if (cmp.k !== "binop") return false;
      counter = cmp.lhs;
      endLocal = cmp.rhs;
    }
  }
  const loopCtx: TraceCtx = { top: entryTop, counts, counterExempt: counter };

  // -- the counter starts at a non-negative i32 constant. --------------------
  const initProducer = trace(counter, loopCtx, undefined, undefined).producer;
  const init = initProducer?.instr;
  if (init?.k !== "const" || init.wasm !== "i32" || Number(init.value) < 0) { return false; }

  // -- the bound names the accessed receiver's length, in the loop's own ----
  //    list, before the loop. Two shapes:
  //
  //    heap (the header-length law): `rho_array_len` / `rho_bytes_len` on the
  //    receiver X. The length lives in the heap object's header, so the scans
  //    below must also prove nothing can change it (pushes, aliases).
  //
  //    slice: `groupGet` of member 2 — the len word of a `Slice[T]` view.
  //    Slice[T] is an anonymous VALUE struct: its three words are
  //    function-local copies with no alias (parameters and arguments carry
  //    copies; returns and fields are refused by the checker), so a call
  //    cannot change them and the only writers are a rebinding of the view
  //    binding (`groupInit`/`storeLocal` into the slot) or an in-place word
  //    write (`groupSet` into the slot). The slice scans refuse exactly
  //    those; every other instruction is length-neutral for a view. This is
  //    the slice half of "bounds elision over slice receivers" (the slices
  //    row's named follow-up): the check group each access lowers to is
  //    deleted outright for counter-proven indexes instead of a call rename
  //    — the slice check is inline IR, not a runtime helper.
  const endTrace = trace(endLocal, { counts, top: entryTop }, undefined, undefined);
  const endProd = endTrace.producer;
  const endIns = endProd?.instr;
  let sliceMode = false;
  let x: number;
  let boundPos: number;
  if (
    endIns?.k === "call" &&
    (endIns.func === "rho_array_len" || endIns.func === "rho_bytes_len") &&
    endIns.args.length === 1 &&
    // The producer's frame must be the innermost node itself: a length call
    // in an enclosing list has a foreign gap this pass does not scan.
    endProd!.frame === entryTop
  ) {
    x = trace(endIns.args[0]!, { counts, top: entryTop }, undefined, undefined).node;
    boundPos = endProd!.pos;
  } else {
    // Slice bound. The write-once chase stops AT the len word's slot: the
    // group shapes are not writerOf-tracked (their results are value-struct
    // words, invisible to every other law here), so `trace` returns the
    // first node whose producer it cannot find — the groupGet's result —
    // with no producer. Look that slot up in an entry-list map of the group
    // reads. The same untracked-ness is the guard: the slot must be
    // unwritten by anything the pass tracks (counts 0), and written by at
    // most one groupGet (a repeat poisons it).
    const groupReads = new Map<number, { pos: number; instr: Extract<IrInstr, { k: "groupGet" }> }>();
    for (let pos = 0; pos < entryList.length && pos < whilePos; pos++) {
      const ins = entryList[pos]!;
      if (ins.k === "groupGet" && ins.wasm === "i32" && ins.dst !== undefined) {
        const prev = groupReads.get(ins.dst);
        // A second read into the same slot makes the entry value ambiguous:
        // poison the slot (position -1 refuses below).
        groupReads.set(ins.dst, prev !== undefined ? { pos: -1, instr: prev.instr } : { pos, instr: ins });
      }
    }
    const gprod = endProd === undefined ? groupReads.get(endTrace.node) : undefined;
    if (gprod !== undefined && gprod.pos >= 0 && gprod.instr.member === 2) {
      sliceMode = true;
      x = trace(gprod.instr.src, { counts, top: entryTop }, undefined, undefined).node;
      boundPos = gprod.pos;
    } else {
      return false;
    }
  }
  // The compound spine's law, priced now that the receiver X is known (the
  // safe-call clause needs no receiver proof — a read cannot change any
  // object — but the confinement clause needs the function-wide counts and
  // the shape needs to have held at all). A bounced law bounces the loop:
  // the interval analysis skips these spines either way (its scalar-region
  // law refuses the nested ifs).
  if (compoundLi !== undefined && !compoundConditionLaw(cond, compoundLi, counts, isHeap)) {
    return false;
  }
  let unsafe = false;
  const sites: { instr: Extract<IrInstr, { k: "call" }>; top: Frame; list: IrInstr[]; path: number[]; inCond: boolean }[] = [];
  /**
   * Slice check groups eligible for deletion, collected during the body scan.
   * Each names its list, the [start, end] instruction run (the groupGet of
   * the len word through the trap `if`), the index operand, and the site's
   * instruction path for the pre-step gate below.
   */
  const sliceSites: { list: IrInstr[]; start: number; end: number; idx: number; path: number[]; top: Frame; map: Frame["map"] }[] = [];
  /**
   * Every counter +1 write's instruction path, recorded during the body
   * scan. The proof "counter < end at every body point" holds at body ENTRY
   * only: after a step the value can reach `end` (the last iteration's
   * post-step value), and a step inside a nested `while` runs more than once
   * per outer iteration, pushing the counter past `end` everywhere it has
   * visited. The rename/deletion gate therefore refuses any site a step
   * write may have executed before (lexicographic path order — the same law
   * the interval analysis states in inductionIntervalAt), and the scan
   * refuses a step write that sits inside a nested `while` outright. Before
   * this clause the gate renamed purely by index identity and these two
   * shapes could rename an out-of-range access — the post-step spelling
   * `while i < n { s += a.get(i); i += 1; s += a.get(i) }` reads a[end]
   * unchecked where the language contract (and the interval path's own twin)
   * traps.
   */
  const stepPaths: number[][] = [];

  /**
   * The exclusiveness scan, shared by the gap and the body: no rebinding of X,
   * no instruction that could run other code — any call outside the safe set
   * (push/pop mutate the length; a user function, a dispatched closure, an
   * allocation or a field store could reach X's object through an alias this
   * pass does not track), any indirect call. A safe read is one whose receiver
   * traces to X itself; anything else rejects the whole loop. Driven by an
   * explicit stack like the function-wide walk: qualifying loop bodies nest
   * too, and the early `unsafe` exit just abandons the stack.
   */
  const scan = (rootInstrs: IrInstr[], rootBase: Frame | undefined, rootInBody: boolean, inCondition = false): void => {
    interface ScanFrame {
      /** The instruction list this frame is scanning. */
      instrs: IrInstr[];
      /** Index of the next instruction to process. */
      i: number;
      /** This list's writers by position. */
      map: Frame["map"];
      /** The chain below this list's synthetic all-visible node. */
      base: Frame | undefined;
      /** This list's trace context head: its map, everything visible. */
      top: Frame;
      /** The frame this one spawned from; undefined at the scan root. */
      parent: ScanFrame | undefined;
      /** This frame's spawn position in the parent's list. */
      pos: number;
      /** Enclosing `while` nests: a counter step at depth > 0 refuses. */
      whileDepth: number;
    }
    /** The scan frame's instruction path, mirroring scanStepWrite's pathOf. */
    const pathOf = (fr: ScanFrame, localPos: number): number[] => {
      const parts = [localPos];
      for (let f = fr.parent; f !== undefined; f = f.parent) parts.push(f.pos);
      return parts.reverse();
    };
    const rootMap = buildMap(rootInstrs);
    // Whether this scan has already met a counter write. Only the gap scan
    // reads it: the structured-SSA spelling's init is a direct `storeLocal
    // counter <- const` (the legacy init was a `declareLocal` this scan never
    // saw), and the tolerance below must answer the FIRST such write only —
    // a second counter write in the gap refuses, exactly as it did when it
    // was a storeLocal under the legacy spelling too.
    let counterWriteSeen = false;
    const stack: ScanFrame[] = [
      {
        instrs: rootInstrs,
        i: 0,
        map: rootMap,
        base: rootBase,
        top: { map: rootMap, limit: Infinity, parent: rootBase },
        parent: undefined,
        pos: -1,
        whileDepth: 0,
      },
    ];
    drive: while (stack.length > 0 && !unsafe) {
      const fr = stack[stack.length - 1]!;
      if (fr.i >= fr.instrs.length) {
        stack.pop();
        continue;
      }
      const pos = fr.i;
      fr.i++;
      const instr = fr.instrs[pos]!;
      const ctx: TraceCtx = { counts, top: fr.top };
      if (instr.k === "storeLocal" && instr.dst === x) unsafe = true;
      else if (instr.k === "declareLocal" && instr.local === x) unsafe = true;
      else if (
        sliceMode &&
        (instr.k === "groupInit" || instr.k === "groupSet") &&
        tracesTo(instr.dst, x, ctx)
      ) {
        // A write into a view's words: the rebind spelling (`s = t[a..b]`
        // lowers to `groupInit` into the binding slot) or an in-place member
        // write. `tracesTo` chases the write-once copy chain from the
        // written slot to the loop's root — the bound read bottoms out at
        // the view's group temp, and the binding the sites copy from is one
        // declareLocal below it, so exact-slot equality would miss the
        // rebind. A copy whose chain to the root is broken (a multi-write
        // intermediate) refuses here — and its sites refuse the same way in
        // the collection gate, so no elision ever rides it.
        unsafe = true;
      }
      else if (sliceMode && instr.k === "groupGet" && instr.member === 2 && instr.wasm === "i32" && rootInBody) {
        // A slice check group's head: the len word read. When the receiver
        // traces to the loop's view and the following run matches the
        // lowering's check shape, this is an elision candidate — the gate
        // below decides by index identity and step position.
        if (tracesTo(instr.src, x, ctx)) {
          const m = matchSliceCheckGroup(fr.instrs, pos, fr.map, fr.top);
          if (m !== undefined) {
            sliceSites.push({ list: fr.instrs, start: pos, end: m.end, idx: m.idx, path: pathOf(fr, pos), top: fr.top, map: fr.map });
          }
        }
      } else if (!sliceMode && instr.k === "call") {
        // A safe read (element access or len — no call through these can
        // change any object, so any receiver is harmless); in the body it is
        // also a candidate site when its receiver traces to X itself. Any
        // other call is length-neutral exactly when it receives no heap
        // value: rho locals escape only through call arguments, and a scalar
        // argument is a copy, not a reference — a digit classifier over
        // `cs[i]` (the read itself a safe call one line earlier) cannot
        // reach X. A call with a heap argument keeps the loop's refusal (the
        // argument could be X's object through any chain this pass does not
        // track — an element of X's own array among them).
        if (SAFE_CALLS.has(instr.func)) {
          // The receiver gate sees through the pooled operand copy the
          // wide-match pool reuses across arms; a site on a receiver the
          // bound does not measure is collected too — the rename phase
          // admits it only when the guard length law proves `len(Y) >= end`.
          if (rootInBody && elidable(instr.func) && instr.args.length >= 2) {
            sites.push({ instr, top: fr.top, list: fr.instrs, path: pathOf(fr, pos), inCond: inCondition });
          }
        } else if (instr.args === undefined || instr.args.every((a) => !isHeap(a))) {
          // length-neutral
        } else {
          unsafe = true;
        }
      } else if (
        !sliceMode &&
        (instr.k === "callIndirect" ||
          instr.k === "allocClosure" ||
          instr.k === "allocDyn" ||
          instr.k === "allocStruct" ||
          instr.k === "allocEnum" ||
          instr.k === "concatN" ||
          instr.k === "storeField")
      ) {
        unsafe = true;
      } else if (instr.k === "storeLocal" && instr.dst === counter) {
        // Two counter-write spellings reach this clause. The LEGACY body — a
        // function whose conversion bailed keeps the storeLocal lowering —
        // steps with `binop add t; storeLocal i <- t` and inits with a
        // `declareLocal` no clause above sees, so every storeLocal here is a
        // step. The STRUCTURED-SSA spelling — the moved constprop's
        // direct-store materialization — inits with `storeLocal i <- const`
        // (the direct store of the reaching constant the init law already
        // traced) and steps with a bare `binop add dst: i` (the binop clause
        // below), so a storeLocal here is the init exactly when it carries a
        // constant and no counter write preceded it in this scan; anything
        // else refuses, the same refusal a non-step counter write always
        // made.
        //
        // Every step write must sit directly in the loop body's own list or
        // an `if` under it, never inside a nested `while`: there it runs
        // several times per outer iteration and the counter passes `end`
        // (the stepPaths record below then keeps every site the step may
        // have reached). Only body-scan writes are recorded: the gap cannot
        // hold a step write (the init law already refuses the loop when the
        // counter is written after its initialization).
        const bin = fr.map.get(instr.src)?.instr;
        if (
          !rootInBody &&
          !counterWriteSeen &&
          initProducer?.instr.k === "const" &&
          initProducer.instr.wasm === "i32" &&
          initProducer.instr.dst === instr.src
        ) {
          counterWriteSeen = true;
        } else if (bin?.k !== "binop" || bin.op !== "add" || bin.wasm !== "i32") {
          unsafe = true;
        } else if (
          !(
            (tracesToConst(bin.lhs, 1, ctx) && tracesTo(bin.rhs, counter, ctx)) ||
            (tracesTo(bin.lhs, counter, ctx) && tracesToConst(bin.rhs, 1, ctx))
          )
        ) {
          unsafe = true;
        } else if (fr.whileDepth > 0) {
          unsafe = true;
        } else if (rootInBody) {
          stepPaths.push(pathOf(fr, pos));
          counterWriteSeen = true;
        }
      } else if (instr.k === "binop" && instr.dst === counter) {
        // The structured-SSA spelling's step: the direct-store materializer
        // writes the +1 as a bare `binop add` whose dst IS the carrier slot,
        // with no storeLocal after it. The same law the storeLocal step
        // answers — add i32, one operand the constant 1, the other the
        // counter's current value (under the direct store the counter slot
        // itself is that operand, and node identity with `counter` is the
        // proof) — and the same position law: never inside a nested `while`,
        // every body position recorded for the pre-step gate. A binop
        // counter write outside the body refuses: the init law already
        // pinned the reaching value to a constant, so such a write is either
        // the reaching definition itself (refused there) or a dead shadow of
        // one.
        if (instr.op !== "add" || instr.wasm !== "i32") {
          unsafe = true;
        } else if (
          !(
            (tracesToConst(instr.lhs, 1, ctx) && tracesTo(instr.rhs, counter, ctx)) ||
            (tracesTo(instr.lhs, counter, ctx) && tracesToConst(instr.rhs, 1, ctx))
          )
        ) {
          unsafe = true;
        } else if (fr.whileDepth > 0) {
          unsafe = true;
        } else if (rootInBody) {
          stepPaths.push(pathOf(fr, pos));
        } else {
          unsafe = true;
        }
      }
      if (instr.k === "if") {
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const thenMap = buildMap(instr.then);
        const elseMap = buildMap(instr.else);
        stack.push(
          {
            instrs: instr.else,
            i: 0,
            map: elseMap,
            base,
            top: { map: elseMap, limit: Infinity, parent: base },
            parent: fr,
            pos,
            whileDepth: fr.whileDepth,
          },
          {
            instrs: instr.then,
            i: 0,
            map: thenMap,
            base,
            top: { map: thenMap, limit: Infinity, parent: base },
            parent: fr,
            pos,
            whileDepth: fr.whileDepth,
          },
        );
      } else if (instr.k === "while") {
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const condMap = buildMap(instr.condInstrs);
        const bodyMap = buildMap(instr.body);
        stack.push(
          {
            instrs: instr.body,
            i: 0,
            map: bodyMap,
            base,
            top: { map: bodyMap, limit: Infinity, parent: base },
            parent: fr,
            pos,
            whileDepth: fr.whileDepth + 1,
          },
          {
            instrs: instr.condInstrs,
            i: 0,
            map: condMap,
            base,
            top: { map: condMap, limit: Infinity, parent: base },
            parent: fr,
            pos,
            whileDepth: fr.whileDepth + 1,
          },
        );
      } else if (instr.k === "switch") {
        // The match dispatch's arms: branch frames like an `if`'s, popped in
        // arm order (the fallback pushed deepest).
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const armFrame = (body: IrInstr[]) => {
          const map = buildMap(body);
          return {
            instrs: body,
            i: 0,
            map,
            base,
            top: { map, limit: Infinity, parent: base },
            parent: fr,
            pos,
            whileDepth: fr.whileDepth,
          };
        };
        stack.push(armFrame(instr.fallback));
        for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push(armFrame(instr.cases[ci]!.body));
      } else if (instr.k === "blockScope") {
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const bodyMap = buildMap(instr.body);
        stack.push({
          instrs: instr.body,
          i: 0,
          map: bodyMap,
          base,
          top: { map: bodyMap, limit: Infinity, parent: base },
          parent: fr,
          pos,
          whileDepth: fr.whileDepth,
        });
      }
      continue drive;
    }
  };

  // -- the gap: nothing between the length read and the loop may touch X. ----
  scan(entryList.slice(boundPos + 1, whilePos), undefined, false);
  if (unsafe) { return false; }

  // -- the body: pure computation, safe reads, +1 counter steps. -------------
  scan(loop.body, entryTop, true);
  if (unsafe) { return false; }

  // -- the condition's spine: safe reads only (the law above priced the
  //    kinds); their element accesses are elision candidates exactly like the
  //    body's, with one difference the rename gate below carries: the
  //    short-circuit order evaluates the spine ONLY when the counting
  //    conjunct held for this iteration's counter, so a spine site can never
  //    observe a post-step counter value (the loop exited instead) — the
  //    pre-step gate does not apply to it.
  if (compoundLi !== undefined) {
    scan(loop.condInstrs, entryTop, true, true);
    if (unsafe) { return false; }
  }

  if (sliceMode) {
    // Delete every proven slice check group. The gates mirror the heap
    // rename loop exactly: the index must be the bare counter, and the site
    // must precede every counter step (the pre-step clause above — a
    // post-step site observes counter values up to `end`, where the check
    // MUST still fire). Deletion runs after both scans finished. This pass
    // returns `true` — the rename phase ran — and the loop's own induction
    // stays this loop's law (the interval analysis is skipped for
    // slice-bound loops: the two laws must not both fire on one loop).
    const gated: { list: IrInstr[]; start: number; end: number; map: Frame["map"]; top: Frame }[] = [];
    for (const site of sliceSites) {
      if (!tracesTo(site.idx, counter, { counts, top: site.top })) continue;
      if (stepPaths.some((sp) => lexLess(sp, site.path))) continue;
      gated.push(site);
    }
    deleteSliceRuns(loop, gated, (lhs, top) => tracesTo(lhs, counter, { counts, top }));
    return true;
  }

  // The guard length law's bound form: the loop's `end` value, as the atom
  // of the length slot it traces to. A dominating early-return guard proved
  // `len(Y) >= end` for a receiver Y the bound does not measure; a site on Y
  // whose index is the bare counter (and pre-step) is then in range by the
  // same strict comparison that bounds the counter. The facts come from the
  // prefix scanner's guard law (knowledgeAt is lazy — it runs only when a
  // site on a non-X receiver asks).
  const endForm = fAtom(endTrace.node);
  let guardedState: KnowledgeState | undefined;
  const guardProves = (arg: number, ctx: TraceCtx, list: IrInstr[], ownPos: number, top: Frame): boolean => {
    if (guardedLens === undefined) return false;
    guardedState ??= guardedLens();
    const root = argFindRoot(arg, guardedState.roots, ctx, list, ownPos, top);
    if (root === undefined) return false;
    const lens = guardedState.lens.get(root);
    if (lens === undefined) return false;
    const slack = fSub(normalizeLenForm(lens.form, guardedState), normalizeLenForm(endForm, guardedState));
    return fIsConst(slack) && slack.const >= 0;
  };

  for (const { instr, top, list, path, inCond } of sites) {
    const ctx: TraceCtx = { counts, top };
    // The receiver and index gates see through the pooled operand copy the
    // wide-match pool puts in the arm's dispatch block (one dominating
    // loadLocal right before the call; multi-write across arms).
    const ownPos = path[path.length - 1]!;
    if (!argTracesTo(instr.args[0]!, x, ctx, list, ownPos, top)) {
      if (!guardProves(instr.args[0]!, ctx, list, ownPos, top)) continue;
    }
    if (!argTracesTo(instr.args[1]!, counter, ctx, list, ownPos, top)) continue;
    if (userFns.has(`${instr.func}_unchecked`)) continue;
    if (factsRangeVeto(facts, fn, instr, Number(init.value))) continue;
    // The pre-step gate: a site a step write may have executed before
    // observes counter values up to `end` (the last iteration's post-step
    // value), where the check must still fire — it keeps its check. A
    // condition-spine site is exempt: the short-circuit order evaluates it
    // only when the counting conjunct held for this iteration's counter, and
    // at counter == end the loop exits before the spine runs, so the
    // post-step value can never reach it (its `path` names condition-list
    // positions, a different space than the step paths' anyway).
    if (!inCond && stepPaths.some((sp) => lexLess(sp, path))) continue;
    instr.func = `${instr.func}_unchecked`;
    instr.elided = true;
  }
  return true;
}

/**
 * Delete the gated slice check-group runs, iterating to the external-reader
 * fixpoint. Shared by the counting law's sliceMode deletion and the
 * interval law's slice deletion — the per-site gates differ (bare counter +
 * pre-step vs index interval), but everything after the gating is one law:
 * a run deletes only when NOTHING outside it reads anything it writes —
 * constprop's block-local GVN legitimately shares a check group's compare
 * results with a later group's (three sites on one view lower three checks
 * whose identical negative-index compares fold into one), and deleting the
 * producer would orphan the shared reader. Such sites keep their checks
 * this round; deleting the LATER groups first releases the shared results,
 * so the worklist iterates to a fixpoint and the earliest group goes in a
 * second pass. Positions of same-list sites adjust on each splice, so every
 * re-match reads the live list. `negLhsOk` is the calling law's proof that
 * a GVN-shared negative compare names a value IT bounds (the counting law:
 * the loop counter, false at every pre-step site; the interval law: the
 * recognized induction under its own numeric-low clause) — without it, a
 * run could delete its trap while a shared compare it never proved held
 * the other half of its disjunction.
 */
function deleteSliceRuns(
  loop: Extract<IrInstr, { k: "while" }>,
  gated: { list: IrInstr[]; start: number; end: number; map: Frame["map"]; top: Frame }[],
  negLhsOk: (lhs: number, top: Frame, map: Frame["map"]) => boolean,
): void {
  const runDstOf = (ins: IrInstr): number | undefined =>
    ins.k === "groupGet" ? ins.dst : writerOf(ins);
  const pending = gated.slice();
  let progressed = true;
  while (progressed && pending.length > 0) {
    progressed = false;
    for (let k = pending.length - 1; k >= 0; k--) {
      const site = pending[k]!;
      const m = matchSliceCheckGroup(site.list, site.start, site.map, site.top);
      if (m === undefined) continue;
      if (m.sharedNeg !== undefined) {
        const negProd = site.map.get(m.sharedNeg.src)?.instr;
        if (negProd?.k !== "binop" || negProd.op !== "lt" || negProd.wasm !== "i32") continue;
        if (constProducerOf(negProd.rhs, site.map, site.top) !== 0) continue;
        if (!negLhsOk(negProd.lhs, site.top, site.map)) continue;
      }
      const end = m.end;
      // The run's const writes may feed code the run does not own: the GVN
      // commons one literal across the whole function, and the structured-SSA
      // materializer re-emits the trap-kind const INSIDE the group (the
      // lowerer's own spelling kept it there too when nothing else held the
      // value). A const whose slot is read outside the run cannot delete —
      // its write would strand the reader — but the const instruction itself
      // is value-position-independent: KEEP it, delete the rest of the run.
      const kept: IrInstr[] = [];
      const dsts = new Set<number>();
      for (let p = site.start; p <= end; p++) {
        const ins = site.list[p]!;
        const d = runDstOf(ins);
        if (d === undefined) continue;
        if (ins.k === "const" && readOutside(loop.body, site.list, site.start, end, new Set([d]))) {
          kept.push(ins);
          continue;
        }
        dsts.add(d);
      }
      const outside = readOutside(loop.body, site.list, site.start, end, dsts);
      if (outside) continue;
      const count = end - site.start + 1;
      if (kept.length === 0) site.list.splice(site.start, count);
      else site.list.splice(site.start, count, ...kept);
      const removed = count - kept.length;
      for (const other of pending) {
        if (other.list === site.list && other.start > site.start) {
          other.start -= removed;
        }
      }
      pending.splice(k, 1);
      progressed = true;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Interval-based bounds-check elimination.
//
// The counting loop above renames only sites whose index is the bare counter.
// The kernels' hot indexes are arithmetic — `xs.get(idx - k2)` over two nested
// induction variables, `buf.get(base + 1)` over an affine offset local — so
// this section adds a sound interval analysis over loop-carried integer
// state. It runs ONLY on loops the counting-loop proof rejected; the shapes
// that proof accepts keep the counting-loop law, and the tests pinning it,
// untouched. Every gate below that cannot be made exact keeps the check: a
// wrong proof is silent in-sandbox UB, so when in doubt, keep the check.
//
// Induction variables. A local x is an induction of `while cond { body }`
// when cond is exactly `x < n` / `x <= n` / `n > x` / `n >= x` over two plain
// loads, every write to x in the body is the single step `x += c` /
// `x = x + c` with integer constant c >= 1, and that step write does not sit
// inside a nested `while` of the body (an `if` nesting is fine: the step
// still runs at most once per iteration). The derivation of x's body
// interval, piece by piece:
//
//   1. The emitter lowers `while` to check-then-body (the condition block
//      re-runs at the head of every iteration, and `continue` re-enters it),
//      so every BODY ENTRY observes a value passing the condition: for
//      integers, x <= n - 1 under strict `<`, and x <= n under `<=`. This
//      holds independently of `break` / `continue` / `return` — those only
//      end or re-check early, never skip the check.
//   2. The value of x at a use site deeper in the body is the entry value
//      plus c if the step may have executed before the site. The step cannot
//      have run twice (one write, never inside a nested `while`), so the
//      correction is 0 or 1 steps. "May have executed before" is decided by
//      lexicographic instruction-path order, which is conservative: a step
//      in a sibling branch of an enclosing `if` counts as "before".
//   3. x never decreases (c >= 1, single init), so every body point observes
//      x >= init_lo — regardless of skipped steps.
//
//   Body interval at a site with k = possibly-stepped-before (0 or 1):
//     strict `<`:  [init_lo + k*c, (n - 1) + k*c]
//     `<=`:        [init_lo + k*c,  n      + k*c]
//   with init_lo and n symbolic linear forms (below), so symbolic bounds
//   like `while idx < total` compose exactly.
//
//   Reversed walks (descending inductions). A local x is a DESCENDING
//   induction when the condition opens the other way — `x >= lo` / `x > lo`
//   / `lo <= x` / `lo < x` — and every write to x in the body is the single
//   step `x -= c` / `x = x - c` with integer constant c >= 1 (the mirrored
//   spelling `x += -c` lands here too, through the same constant chase).
//   The derivation mirrors clauses 1-3 exactly:
//
//   1'. Every BODY ENTRY observes a value passing the condition: for
//       integers, x >= lo under inclusive `>=`/`<=`, and x >= lo + 1 under
//       strict `>`/`<`.
//   2'. The value at a deeper site is the entry value minus k*c, k decided
//       by the same lexicographic "possibly executed before" order.
//   3'. x never increases (single init, c <= -1), so every body point
//       observes x <= init_hi.
//
//     Body interval at a site with k steps possibly executed before:
//       inclusive `>=`: [lo - k*c,      init_hi - k*c]
//       strict `>`:     [lo + 1 - k*c,  init_hi - k*c]
//   Sites after the step observe the low endpoint lo - c, which dips below
//   the condition's bound; the rename gate's numeric lower gate (below)
//   refuses those, which is exactly the sound answer: the last iteration's
//   post-step value is lo - c < lo and a use there would read out of range.
//
//   Wrap safety. rho integer arithmetic wraps at the i32 boundaries and no
//   proof may rely on values past them. The bound's runtime value b is an
//   i32, so b <= 2^31 - 1; with c = 1 the post-step value is at most b and
//   cannot wrap. With c >= 2 the post-step value can reach b - 1 + c, which
//   wraps for a bound of unknown magnitude — such combinations are refused.
//   Numeric bounds are gated to |b| + |c| <= 2^30 (ascending post-step
//   b + c and descending post-step b - c both stay inside the i32 range
//   under that headroom), and every numeric endpoint that enters a proof
//   (induction starts, steps, offset constants, fold results) is gated to
//   |v| < 2^30, so nothing used in a rename comes near a wrap boundary.
//
// Symbolic forms. An interval endpoint is a linear form sum(coef * atom) + c
// over ATOMS. An atom is a function-wide write-once local slot (or a
// parameter) whose value this analysis does not interpret; one slot holds
// one fixed runtime value, so two forms cancel an atom only when both name
// the same slot — which is exactly when they denote the same number. Locals
// written more than once (other than a recognized induction, whose values
// the loop law describes) are never interpreted. Operators compose exactly:
// add/sub by interval arithmetic (subtraction as [aLo - bHi, aHi - bLo]),
// multiplication only by an integer constant factor; any other operator
// (shifts, masks, division, floats, a nested call in the index) either
// leaves an opaque atom behind or refuses. Every step is exact algebra over
// exact values, so a computed interval endpoint EQUALS the runtime value it
// names — the comparisons below need no rounding slack.
//
// Receiver lengths. A site renames only when the receiver's length is known
// at the loop, by one of three laws. The interval proof is an addition to
// the existing safety rules (no capturing, no mutating calls, receiver
// traced to a local) — never a replacement:
//
//   Snapshot: a `rho_array_len` / `rho_bytes_len` call on the receiver. The
//     call's result IS the length at that point, so the length equals the
//     result slot's value exactly.
//   Condition snapshot: the same length call, but spelled directly in the
//     loop's condition block (`while k < a.len()`). The condition re-runs at
//     the head of every iteration, so the result slot holds the length as of
//     THIS iteration's check; the body-walk safety rules refuse every loop
//     whose body could change any length (the only calls allowed in the body
//     are element reads/writes and length reads on tracked receivers), so
//     between the check and any body site the length is unchanged, and the
//     slot's value is the length at the site exactly. The same clause makes
//     the bound side of the induction exact: every body entry observed
//     x < (the slot's value), which is the snapshot bound re-taken each
//     iteration.
//   Build loop: `let mut i = s; while i < n { ...; xs.push(v); i += 1 }`
//     with strict `<`, step exactly +1, exactly one call in the body (the
//     push), no break/continue/return, no nested control flow, and the
//     receiver fresh from `array_new`/`bytes_new` and never length-changed
//     since. Every iteration re-checks `i < n` and pushes exactly once, and
//     the loop can only exit with i >= n, so it runs exactly max(0, n - s)
//     iterations and the length afterwards equals n - s exactly (0 when
//     n <= s, since the loop then never runs).
//
//   Both mutation laws are dropped conservatively: a push/pop on the
//   receiver, a call (or indirect call, capture, field store, concat piece)
//   that receives it, or a rebinding of its local drops the knowledge; a
//   `get`/`set`/`len` — which preserve the length — keeps it.
//
//   The zip conjunction `i < a.len() && i < b.len()`: the sketch ("every
//   body entry observed BOTH comparisons true, so
//   i <= min(len(a), len(b)) - 1 and each array's own length bounds its
//   sites") is `recognizeZip` below — a structural min law
//   (either bound's length dominates the min; pre-step bare-counter sites
//   only), not a general min FORM in the fold algebra. What stays refused,
//   deliberately: a counter clamped by an `if` inside the loop
//   (path-sensitive merge; the one-step law has no path conditions), and a
//   modulo-computed index (`a.get(i % n)` needs `%` algebra plus the
//   divisor-zero trap semantics — the rem traps with a different record
//   than the bounds check, so even a proven range is not a semantics match
//   when n can be 0).
//
// Rename gate. For a site `recv.get(e)` with the receiver's length form L,
// resolve e's interval [lo, hi] and rename only when
//   - lo folds to a NUMERIC constant >= 0 (every kernel site's inductions
//     start at constants, so this holds there; a symbolic lo could hide a
//     negative index, and the build-law vacuity argument below also needs
//     the numeric lo, so symbolic lows are refused), and
//   - L - hi folds to a NUMERIC constant d >= 1 — with build-law knowledge
//     of build start s, d >= s + 1: when the build bound B exceeds s this
//     is the ordinary slack (length - 1 - index-high >= 0); when B <= s the
//     build ran zero iterations, the true length is 0, and hi <= B - s - d
//     < 0 while the numeric lo >= 0 forces the index >= 0 — the renamed code
//     cannot execute, so the proof is vacuously safe, and both cases are
//     covered by the single gate d >= s + 1 >= 1, and
//   - the induction law's wrap-headroom gates hold.
// On ANY uncertainty — an operand with unknown range, a non-affine index,
// a nested call in the index, a receiver without a length law — the site
// keeps its check.
// ═══════════════════════════════════════════════════════════════════════════

/** Coefficient and constant headroom for symbolic forms (see the section comment). */
const FORM_COEF_LIMIT = 1 << 20;
const FORM_CONST_LIMIT = 1 << 30;

/** A symbolic linear form: sum(coef * atom) + const, over write-once local slots. */
interface Form {
  atoms: Map<number, number>;
  const: number;
}

/** An interval with symbolic endpoints. All composition is exact algebra. */
interface Interval {
  lo: Form;
  hi: Form;
}

function fConst(v: number): Form {
  return { atoms: new Map(), const: v };
}

function fAtom(local: number): Form {
  return { atoms: new Map([[local, 1]]), const: 0 };
}

function fIsConst(f: Form): boolean {
  return f.atoms.size === 0;
}

function fAdd(a: Form, b: Form): Form {
  const atoms = new Map(a.atoms);
  for (const [k, v] of b.atoms) {
    const nv = (atoms.get(k) ?? 0) + v;
    if (nv === 0) {
      atoms.delete(k);
    } else {
      atoms.set(k, nv);
    }
  }
  return { atoms, const: a.const + b.const };
}

function fNeg(a: Form): Form {
  const atoms = new Map<number, number>();
  for (const [k, v] of a.atoms) atoms.set(k, -v);
  return { atoms, const: -a.const };
}

function fSub(a: Form, b: Form): Form {
  return fAdd(a, fNeg(b));
}

/**
 * Rewrite a form's heap length-read atoms to their receiver's canonical
 * read slot: within one epoch (no call or rebind since the reads) every
 * `len(...)` read of one receiver names the same runtime value, so the
 * atoms are interchangeable and the interval gate's subtraction can cancel
 * a guard's read against the bound's later read. A read from an earlier
 * epoch is left as its own atom (a length change may sit between).
 */
function normalizeLenForm(f: Form, state: KnowledgeState): Form {
  if (state.lenReads.size === 0 || f.atoms.size === 0) return f;
  let changed = false;
  const atoms = new Map<number, number>();
  for (const [slot, coef] of f.atoms) {
    let key = slot;
    const info = state.lenReads.get(slot);
    if (info !== undefined && info.epoch === state.epoch) {
      const latest = state.latestLen.get(info.root);
      if (latest !== undefined) {
        key = latest;
        if (key !== slot) changed = true;
      }
    }
    const nv = (atoms.get(key) ?? 0) + coef;
    if (nv === 0) atoms.delete(key);
    else atoms.set(key, nv);
  }
  return changed ? { atoms, const: f.const } : f;
}

/** Scale a form by an integer constant, refusing coefficients past the headroom. */
function fScale(a: Form, c: number): Form | undefined {
  if (!Number.isInteger(c) || Math.abs(c) >= FORM_COEF_LIMIT) return undefined;
  const atoms = new Map<number, number>();
  for (const [k, v] of a.atoms) {
    const nv = v * c;
    if (nv === 0) continue;
    if (Math.abs(nv) >= FORM_COEF_LIMIT) return undefined;
    atoms.set(k, nv);
  }
  const prod = a.const * c;
  if (Math.abs(prod) >= FORM_CONST_LIMIT) return undefined;
  return { atoms, const: prod };
}

/** The interval's endpoints coincide (an exact value, not a range). */
function fExact(a: Form, b: Form): boolean {
  if (a.const !== b.const || a.atoms.size !== b.atoms.size) return false;
  for (const [k, v] of a.atoms) if (b.atoms.get(k) !== v) return false;
  return true;
}

function fBoundsOk(f: Form): boolean {
  if (Math.abs(f.const) >= FORM_CONST_LIMIT) return false;
  for (const v of f.atoms.values()) if (Math.abs(v) >= FORM_COEF_LIMIT) return false;
  return true;
}

function fOffset(f: Form, off: number): Form {
  if (off === 0) return f;
  return { atoms: new Map(f.atoms), const: f.const + off };
}

function atomInterval(local: number): Interval {
  const f = fAtom(local);
  return { lo: f, hi: f };
}

/** The interval's endpoints are one numeric constant; returns its value. */
function constOf(iv: Interval): number | undefined {
  if (!fIsConst(iv.lo) || !fIsConst(iv.hi) || iv.lo.const !== iv.hi.const) return undefined;
  return iv.lo.const;
}

/**
 * One recognized induction. `entryLo` / `entryHi` are the interval's
 * endpoints at BODY ENTRY (before the iteration's step), `stepPath` is the
 * step write's instruction path rooted at the loop's body list, and
 * `bodyNode` is the visibility node shared by the loop's condition and body
 * lists — a deeper walk chains through it, and its `limit` is the first
 * element of every path rooted at this loop.
 *
 * `condLens` names every length read the condition block contains, with the
 * receiver slot each read's source traces to: each is a condition
 * snapshot (see the section comment) that `analyzeLoopInterval` seeds into
 * the knowledge map before the rename gate runs. A heap read is a
 * `rho_array_len`/`rho_bytes_len` call; a slice read is the view's len word
 * (`groupGet` of member 2) — the same word the counting law admits as a
 * bound, named `slice` here so the body walk can apply the view's own
 * invariance law (a slice's words are function-local copies: rebinds are
 * the only mutators, and every other instruction — calls included — is
 * length-neutral for a view).
 *
 * `zipMin` is set only for the zip conjunction (`k < a.len() && k < b.len()`):
 * it names the two length-snapshot slots the min bound ranges over. A zip
 * induction's interval is a MIN form the exact-fold machinery cannot
 * express, so `inductionIntervalAt` refuses it — no consumer may resolve a
 * value through a zip induction; only the zip rename gate in
 * `analyzeLoopInterval` uses the law (pre-step sites on either receiver).
 */
interface InductionInfo {
  local: number;
  step: number;
  strict: boolean;
  entryLo: Form;
  entryHi: Form;
  boundLo: Form;
  boundHi: Form;
  startForm: Form;
  bodyNode: Frame;
  stepPath: number[];
  condLens: { recv: number; lenDst: number; slice: boolean }[];
  zipMin?: number[];
}

/**
 * The use site's instruction path rooted at `node`'s list: the positions of
 * every enclosing child instruction from that list down to the site. The
 * chain nodes' limits ARE the spawn positions, so the path is read off the
 * chain. Returns undefined when the chain does not pass through `node` —
 * the use is not governed by that node's loop.
 */
function pathFromNode(top: Frame, localPos: number, node: Frame): number[] | undefined {
  const parts: number[] = [localPos];
  for (let f: Frame | undefined = top; f !== undefined; f = f.parent) {
    if (f === node) return parts.reverse();
    parts.push(f.limit);
  }
  return undefined;
}

/** Lexicographic path order: `a` before `b` means `a` may run before `b`. */
function lexLess(a: number[], b: number[]): boolean {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]!;
  }
  return a.length < b.length;
}

interface ResolveCtx {
  counts: number[];
  /** The real visibility chain at the use (spawn limits, not all-visible). */
  top: Frame;
  /**
   * The producer-visibility chain at the use: the lists INSIDE the governing
   * loop appear all-visible (their own producers feed the site), the lists
   * outside it keep their real limits (producers before the loop only).
   */
  producers: Frame;
  /** The site call's position within its own list (path anchoring). */
  sitePos: number;
}

/**
 * Producer of `local` through a visibility chain, or undefined when the
 * chain cannot name one (a producer past a spawn limit, or none).
 */
function producerOf(local: number, top: Frame): IrInstr | undefined {
  for (let f: Frame | undefined = top; f !== undefined; f = f.parent) {
    const hit = f.map.get(local);
    if (hit === undefined) continue;
    if (hit.pos >= f.limit) return undefined;
    return hit.instr;
  }
  return undefined;
}

/**
 * Chase loadLocal/declareLocal edges to an i32 constant, without the
 * write-count discipline (the operands chased here are compiler temporaries
// in the same list, single-use by construction; a cycle cannot form in a
 * write-once chain and the step bound stops anything else).
 */
function constOperand(local: number, map: Frame["map"], steps: number, chain?: Frame): number | undefined {
  const find = (slot: number): IrInstr | undefined => {
    let f: Frame | undefined = { map, limit: Infinity, parent: chain };
    for (; f !== undefined; f = f.parent) {
      const hit = f.map.get(slot);
      if (hit !== undefined) return hit.instr;
    }
    return undefined;
  };
  let node = local;
  for (let s = 0; s <= steps; s++) {
    const ins = find(node);
    if (ins === undefined) return undefined;
    if (ins.k === "const" && ins.wasm === "i32") {
      const v = Number(ins.value);
      return Number.isInteger(v) ? v : undefined;
    }
    if (ins.k === "loadLocal") {
      node = ins.src;
    } else if (ins.k === "declareLocal" && ins.init !== undefined) {
      node = ins.init;
    } else {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Resolve `local`'s exact interval at the use site. The governing-induction
 * check walks the chain innermost first — the innermost loop that declared
 * this local an induction and that contains the site in its body describes
 * the value the site observes. Anything this resolver cannot interpret
 * exactly either becomes an opaque atom (harmless: forms over it never
 * cancel unless they name the same slot, i.e. the same value) or refuses.
 */
function resolveLocal(local: number, ctx: ResolveCtx, depth: number): Interval | undefined {
  if (depth > ctx.counts.length + 8) return undefined;
  for (let f: Frame | undefined = ctx.top; f !== undefined; f = f.parent) {
    const li = f.loopInfo;
    if (li !== undefined && li.local === local) return inductionIntervalAt(li, ctx);
  }
  const written = ctx.counts[local] ?? 0;
  if (written > 1) return undefined; // several writes, several values: never interpreted
  const prod = producerOf(local, ctx.producers);
  if (prod === undefined) {
    // A parameter (or a value whose producer is invisible): an opaque atom.
    return written === 0 ? atomInterval(local) : undefined;
  }
  switch (prod.k) {
    case "const": {
      if (prod.wasm !== "i32") return undefined;
      const v = Number(prod.value);
      if (!Number.isInteger(v)) return undefined;
      const f = fConst(v);
      return { lo: f, hi: f };
    }
    case "loadLocal":
      return resolveLocal(prod.src, ctx, depth + 1);
    case "declareLocal":
      return prod.init !== undefined ? resolveLocal(prod.init, ctx, depth + 1) : undefined;
    case "storeLocal":
      return resolveLocal(prod.src, ctx, depth + 1);
    case "binop": {
      if (prod.wasm !== "i32") return atomInterval(local);
      if (prod.op === "add" || prod.op === "sub") {
        const a = resolveLocal(prod.lhs, ctx, depth + 1);
        const b = resolveLocal(prod.rhs, ctx, depth + 1);
        if (a === undefined || b === undefined) return undefined;
        // Exact interval arithmetic: subtraction composes as [aLo - bHi, aHi - bLo].
        return prod.op === "add"
          ? { lo: fAdd(a.lo, b.lo), hi: fAdd(a.hi, b.hi) }
          : { lo: fSub(a.lo, b.hi), hi: fSub(a.hi, b.lo) };
      }
      if (prod.op === "mul") {
        const a = resolveLocal(prod.lhs, ctx, depth + 1);
        const b = resolveLocal(prod.rhs, ctx, depth + 1);
        if (a === undefined || b === undefined) return undefined;
        const ca = constOf(a);
        const cb = constOf(b);
        // Multiplication by a constant factor is affine and exact; a product
        // of two unknowns is not — the result stays an opaque atom.
        let base: Interval;
        let c: number;
        if (ca !== undefined) {
          base = b;
          c = ca;
        } else if (cb !== undefined) {
          base = a;
          c = cb;
        } else {
          return atomInterval(local);
        }
        const lo = fScale(base.lo, c);
        const hi = fScale(base.hi, c);
        if (lo === undefined || hi === undefined) return undefined;
        return c >= 0 ? { lo, hi } : { lo: hi, hi: lo };
      }
      // Shifts, masks, division, comparisons: opaque results.
      return atomInterval(local);
    }
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return atomInterval(local);
    case "groupGet":
      // A value-group word read (a slice view's len/start/owner word, a
      // value struct's member): a plain read of a fixed i32 word, opaque to
      // the algebra like a loadField word. Non-i32 members refuse.
      return prod.wasm === "i32" ? atomInterval(local) : undefined;
    case "call":
      // A nested call in the index keeps its check — except the length call
      // whose result the snapshot law names (its slot IS the length value).
      if (
        (prod.func === "rho_array_len" || prod.func === "rho_bytes_len") &&
        prod.dst === local
      ) {
        return atomInterval(local);
      }
      return undefined;
    default:
      return undefined;
  }
}

/**
 * The induction's interval at a use site: the body-entry interval shifted by
 * k steps, where k is 1 exactly when the step write may have executed before
 * the site (lexicographic path order is the conservative "possibly before").
 */
function inductionIntervalAt(li: InductionInfo, ctx: ResolveCtx): Interval | undefined {
  if (li.zipMin !== undefined) return undefined; // a min bound: only the zip rename gate may use this law
  const usePath = pathFromNode(ctx.top, ctx.sitePos, li.bodyNode);
  if (usePath === undefined) return undefined; // use outside the loop body: the law does not describe it
  const off = lexLess(li.stepPath, usePath) ? li.step : 0;
  return { lo: fOffset(li.entryLo, off), hi: fOffset(li.entryHi, off) };
}

/**
 * The condition block's straight-line scalar whitelist, shared by the
 * interval law and the zip law: plain loads, constants, i32 arithmetic and
 * the two length reads may appear — anything else (an allocation, a user
 * call, a float op, the short-circuit `if` a `&&` condition lowers to)
 * could carry a side effect or a value the law never scans. The slice len
 * word read (`groupGet` of member 2) is whitelisted alongside the heap
 * length calls: it is the view's own word, a plain struct read with no side
 * effect, and the bound it feeds resolves as an exact atom below.
 */
function isLenConditionCall(ins: IrInstr): ins is Extract<IrInstr, { k: "call" }> {
  return ins.k === "call" && (ins.func === "rho_array_len" || ins.func === "rho_bytes_len");
}

function isSliceLenRead(ins: IrInstr): ins is Extract<IrInstr, { k: "groupGet" }> {
  return ins.k === "groupGet" && ins.member === 2 && ins.wasm === "i32";
}

function scalarConditionRegion(instrs: IrInstr[]): boolean {
  for (const ins of instrs) {
    if (
      ins.k !== "loadLocal" &&
      ins.k !== "const" &&
      ins.k !== "binop" &&
      !isLenConditionCall(ins) &&
      !isSliceLenRead(ins)
    ) {
      return false;
    }
    if (ins.k === "binop" && ins.wasm !== "i32") return false;
  }
  return true;
}

/** Every destination distinct within the regions — a reused temp would make
 * "which value does the comparison see?" unanswerable. */
function conditionRegionsDistinct(regions: IrInstr[][]): boolean {
  const seen = new Set<number>();
  for (const region of regions) {
    for (const ins of region) {
      const w = writerOf(ins);
      if (w === undefined) continue;
      if (seen.has(w)) return false;
      seen.add(w);
    }
  }
  return true;
}

/**
 * The induction's step write: exactly one write in the body, never inside a
 * nested `while`, returned with its containing list, position path, and the
 * visibility chains the value chases need. Shared by the interval law and
 * the zip law (strength.ts runs its own copy that must KEEP scanning after
 * the first find: a `continue` path duplicates the step, and the register
 * cannot step twice). Frames link to their spawner instead of copying path
 * arrays (a lowered 20000-arm match nests one `if` per arm — per-instruction
 * path copies would be quadratic); the path is read off the parent links
 * once, when the write is found.
 */
function scanStepWrite(
  loop: Extract<IrInstr, { k: "while" }>,
  ind: number,
  bodyNode: Frame,
): { instr: IrInstr; path: number[]; map: Frame["map"]; traceTop: Frame } | undefined {
  interface ScanFrame {
    instrs: IrInstr[];
    i: number;
    map: Frame["map"];
    traceTop: Frame;
    parent: ScanFrame | undefined;
    pos: number;
    whileDepth: number;
  }
  const pathOf = (fr: ScanFrame, localPos: number): number[] => {
    const parts: number[] = [localPos];
    for (let f = fr.parent; f !== undefined; f = f.parent) parts.push(f.pos);
    return parts.reverse();
  };
  const bodyMap = buildMap(loop.body);
  let step: { instr: IrInstr; path: number[]; map: Frame["map"]; traceTop: Frame } | undefined;
  let failed = false;
  const stack: ScanFrame[] = [
    { instrs: loop.body, i: 0, map: bodyMap, traceTop: { map: bodyMap, limit: Infinity, parent: bodyNode }, parent: undefined, pos: -1, whileDepth: 0 },
  ];
  while (stack.length > 0 && !failed) {
    const fr = stack[stack.length - 1]!;
    if (fr.i >= fr.instrs.length) {
      stack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    if (writerOf(instr) === ind) {
      if (fr.whileDepth > 0 || step !== undefined) {
        failed = true; // two writes, or one inside a nested while: not an induction
      } else {
        step = { instr, path: pathOf(fr, pos), map: fr.map, traceTop: fr.traceTop };
      }
    }
    if (instr.k === "if") {
      stack.push(
        { instrs: instr.else, i: 0, map: buildMap(instr.else), traceTop: { map: buildMap(instr.else), limit: Infinity, parent: fr.traceTop }, parent: fr, pos, whileDepth: fr.whileDepth },
        { instrs: instr.then, i: 0, map: buildMap(instr.then), traceTop: { map: buildMap(instr.then), limit: Infinity, parent: fr.traceTop }, parent: fr, pos, whileDepth: fr.whileDepth },
      );
    } else if (instr.k === "while") {
      stack.push(
        { instrs: instr.body, i: 0, map: buildMap(instr.body), traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop }, parent: fr, pos, whileDepth: fr.whileDepth + 1 },
        { instrs: instr.condInstrs, i: 0, map: buildMap(instr.condInstrs), traceTop: { map: buildMap(instr.condInstrs), limit: Infinity, parent: fr.traceTop }, parent: fr, pos, whileDepth: fr.whileDepth + 1 },
      );
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (the fallback pushed deepest).
      const armFrame = (body: IrInstr[]) => ({
        instrs: body,
        i: 0,
        map: buildMap(body),
        traceTop: { map: buildMap(body), limit: Infinity, parent: fr.traceTop },
        parent: fr,
        pos,
        whileDepth: fr.whileDepth,
      });
      stack.push(armFrame(instr.fallback));
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push(armFrame(instr.cases[ci]!.body));
    } else if (instr.k === "blockScope") {
      stack.push({ instrs: instr.body, i: 0, map: buildMap(instr.body), traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop }, parent: fr, pos, whileDepth: fr.whileDepth });
    }
  }
  return failed ? undefined : step;
}

/**
 * The constant a slot's SINGLE function-wide writer holds, when that writer
 * is an i32 `const` in an always-run region that dominates the reader's
 * loop. The structured-SSA spelling re-derives each loop's condition from
 * the substrate's rows, and the GVN commons the constant across sibling
 * loops: a fill loop's condition materializes `const 6` and the consuming
 * loop's comparison reads the same row. The enclosing-chain walk
 * (`entryProducer`) cannot see a sibling region's writer, so the bound-side
 * rule loses the exact constant and the whole derivation bounces. This
 * helper answers it soundly: one writer (write-once, so no other value can
 * ever sit in the row), the value position-independent (a const reads
 * nothing), and the writer's every enclosing region always-run relative to
 * the reader — a list prefix or a `while` CONDITION (runs at least once
 * when its loop is reached; reaching the reader's position implies reaching
 * everything walk-order-before it) — never an `if` arm, a `switch` arm, a
 * `while` BODY (zero iterations) or a guarded region. Walk order is
 * execution order over always-run regions, so writer-before-reader closes
 * the dominance argument.
 */
function constRowValue(
  slot: number,
  reader: IrInstr,
  fn: IrFunc,
): number | undefined {
  let writers = 0;
  let value: number | undefined;
  let writerIdx = -1;
  let readerIdx = -1;
  let idx = 0;
  const visit = (instrs: IrInstr[], alwaysRun: boolean): void => {
    for (const ins of instrs) {
      const here = idx++;
      if (ins === reader) readerIdx = here;
      if (writerOf(ins) === slot) {
        writers++;
        if (alwaysRun && ins.k === "const" && ins.wasm === "i32" && Number.isInteger(Number(ins.value))) {
          value = Number(ins.value);
          writerIdx = here;
        }
      }
      if (ins.k === "if") {
        visit(ins.then, false);
        visit(ins.else ?? [], false);
      } else if (ins.k === "while") {
        visit(ins.condInstrs, alwaysRun);
        visit(ins.body, false);
      } else if (ins.k === "blockScope") {
        visit(ins.body, alwaysRun);
      } else if (ins.k === "switch") {
        for (const c of ins.cases) visit(c.body, false);
        visit(ins.fallback, false);
      }
    }
  };
  visit(fn.body, true);
  if (writers !== 1 || value === undefined || readerIdx < 0 || writerIdx >= readerIdx) return undefined;
  return value;
}

/**
 * Recognize the loop's induction, per the law in the section comment.
 * Returns undefined when any clause fails — the loop then has no provable
 * induction, and its sites (if any) keep their checks.
 */
function recognizeInduction(
  loop: Extract<IrInstr, { k: "while" }>,
  entryList: IrInstr[],
  whilePos: number,
  bodyNode: Frame,
  counts: number[],
  fn: IrFunc,
): InductionInfo | undefined {
  const cond = loop.condInstrs;
  // The region's own floor is one instruction: the comparison. The
  // lowerer's spelling carries the two operand loads ahead of it (three
  // or more); the structured-SSA spelling reads the rows directly (one).
  // scalarConditionRegion below validates the kinds either way.
  if (cond.length < 1) return undefined;

  /** Producer of `slot` within one region's straight-line instructions. */
  const producerIn = (region: IrInstr[], slot: number): IrInstr | undefined => {
    for (const ins of region) {
      if (writerOf(ins) === slot) return ins;
    }
    return undefined;
  };

  // -- condition shape: straight-line scalar code ending in one i32 --------
  //    comparison; the induction side is a plain load of x, the bound side a
  //    plain load or a value computed earlier in the same block
  //    (`while k < n - 1` lowers exactly that way). The block re-runs at the
  //    head of every iteration, so the compared bound is re-derived at every
  //    check from the same write-once operands — resolving it (below) yields
  //    one exact value per run, and the exactness clause keeps the law on
  //    solid ground. Length reads are whitelisted alongside the plain loads
  //    (the condition-snapshot law in the section comment). The whitelist
  //    and the distinctness rule are the module-level helpers, shared with
  //    the zip law below.
  if (!scalarConditionRegion(cond)) return undefined;
  if (!conditionRegionsDistinct([cond])) return undefined;
  const cmpLast = cond[cond.length - 1]!;
  if (cmpLast.k !== "binop") return undefined;
  const op = cmpLast.op;
  if (op !== "lt" && op !== "gt" && op !== "le" && op !== "ge") return undefined;

  // Every length read the condition holds is a condition snapshot: collect
  // the receiver root each call's argument (or the slice read's source)
  // traces to, so the knowledge map can name the receiver's length by the
  // read's result slot (the seeding happens in analyzeLoopInterval, after
  // recognition succeeded — a bounced loop must never leave knowledge
  // behind). The trace runs through the condition's own visibility node:
  // the call's receiver argument is a condition temp (the emitter loads the
  // collection into one first), whose producer only the condition's map can
  // name; the slice read's source chases the same way down to the view
  // binding. Two reads into one slot would make the atom ambiguous (which
  // value does the comparison see?) — the heap reads' dsts are distinct by
  // conditionRegionsDistinct above, the group reads' are checked here (the
  // group shapes are invisible to writerOf, so that scan cannot see them).
  const condNode: Frame = { map: buildMap(cond), limit: Infinity, parent: bodyNode };
  const condLens: { recv: number; lenDst: number; slice: boolean }[] = [];
  const seenGroupDsts = new Set<number>();
  for (const ins of cond) {
    if (isLenConditionCall(ins) && ins.dst !== undefined) {
      const recv = trace(ins.args[0]!, { counts, top: condNode }, undefined, undefined).node;
      condLens.push({ recv, lenDst: ins.dst, slice: false });
    } else if (isSliceLenRead(ins) && ins.dst !== undefined) {
      if (seenGroupDsts.has(ins.dst)) return undefined;
      seenGroupDsts.add(ins.dst);
      const recv = trace(ins.src, { counts, top: condNode }, undefined, undefined).node;
      condLens.push({ recv, lenDst: ins.dst, slice: true });
    }
  }

  /**
   * The shared tail, run per candidate: exactly one step write with the
   * candidate's direction, the init and bound exact with wrap headroom, and
   * the body interval per the derivation. Returns undefined when any clause
   * fails.
   */
  const finish = (ind: number, boundSlot: number, descending: boolean): InductionInfo | undefined => {
    // -- exactly one step write, not inside a nested `while` -------------------
    //    (the shared scanStepWrite; see its comment for the frame layout).
    const step = scanStepWrite(loop, ind, bodyNode);
    if (step === undefined) return undefined;

    // -- the step is `x += c` / `x = x + c` (ascending) or the same with a ----
    //    negative constant / `x -= c` (descending), |c| in [1, 2^30).
    //    Two spellings: the lowerer's own (`binop` to a temp, then
    //    `storeLocal` into x) and the structured-SSA materializer's direct
    //    store (the step's `binop` written straight into x's row — the
    //    single-instruction spelling the legalized loop carries).
    const stepIns = step.instr;
    let bin: IrInstr | undefined;
    if (stepIns.k === "storeLocal") {
      bin = step.map.get(stepIns.src)?.instr;
    } else if (stepIns.k === "binop" && stepIns.dst === ind) {
      bin = stepIns;
    }
    if (bin?.k !== "binop" || (bin.op !== "add" && bin.op !== "sub") || bin.wasm !== "i32" || bin.mask !== undefined) {
      return undefined;
    }
    const stepCtx: TraceCtx = { counts, top: step.traceTop };
    let c: number | undefined;
    if (tracesTo(bin.lhs, ind, stepCtx)) {
      c = constOperand(bin.rhs, step.map, counts.length, step.traceTop);
    } else if (bin.op === "add" && tracesTo(bin.rhs, ind, stepCtx)) {
      c = constOperand(bin.lhs, step.map, counts.length, step.traceTop);
    }
    if (c === undefined) return undefined;
    const stepVal = bin.op === "add" ? c : -c;
    if (stepVal === 0 || Math.abs(stepVal) >= 1 << 30) return undefined;
    if (descending ? stepVal > 0 : stepVal < 0) return undefined;

    // -- the init: the last write to the induction in the entry list. ----------
    // Three spellings the lowerer emits: `let mut i = 0` lowers to a value
    // temp declared into the counter, a reassigned counter stores into it,
    // `for v in coll` const-initializes the cursor temp DIRECTLY
    // (`const 0 -> cursor`), and `for i in a..b` copies the start temp in
    // (`loadLocal cursor <- start`). The const spelling resolves to the
    // written constant itself; the copy spelling resolves through the value
    // local, whose write-once discipline resolveLocal already enforces (the
    // counting-loop proof's init law accepts both spellings the same way, by
    // chasing the producer chain to the constant).
    let initVal: number | undefined;
    let initConst: number | undefined;
    for (let pos = whilePos - 1; pos >= 0; pos--) {
      const w = writerOf(entryList[pos]!);
      if (w === ind) {
        const ins = entryList[pos]!;
        if (ins.k === "declareLocal") initVal = ins.init;
        else if (ins.k === "storeLocal") initVal = ins.src;
        else if (ins.k === "const" && ins.wasm === "i32") initConst = Number(ins.value);
        else if (ins.k === "loadLocal") initVal = ins.src;
        break;
      }
    }
    if (initVal === undefined && initConst === undefined) return undefined;
    const start =
      initConst !== undefined
        ? Number.isInteger(initConst)
          ? (() => {
              const f = fConst(initConst);
              return { lo: f, hi: f };
            })()
          : undefined
        : resolveLocal(initVal!, { counts, top: bodyNode, producers: bodyNode, sitePos: -1 }, 0);
    if (start === undefined || !fExact(start.lo, start.hi) || !fBoundsOk(start.lo)) return undefined;

    // -- the bound: exact interval with headroom. ------------------------------
    // The producers chain adds the condition block itself: a computed
    // bound's temps live there. The `top` chain stays the real one — the
    // loop's own node still without its law (recognition is in flight, so
    // the bound can never resolve through THIS loop's induction, only
    // through an enclosing one, whose head path is exactly where the
    // condition runs).
    let boundLo: Form;
    let boundHi: Form;
    let entryLo: Form;
    let entryHi: Form;
    const strict = op === "lt" || op === "gt";
    let boundIv = resolveLocal(boundSlot, { counts, top: bodyNode, producers: condNode, sitePos: -1 }, 0);
    if (boundIv === undefined) {
      // The dominating sibling const row: the bound's value is the constant
      // itself (see constRowValue), no producer chain needed.
      const cv = constRowOf(boundSlot);
      if (cv !== undefined) {
        const f = fConst(cv);
        boundIv = { lo: f, hi: f };
      }
    }
    if (boundIv === undefined || !fExact(boundIv.lo, boundIv.hi)) return undefined;
    if (!fBoundsOk(boundIv.lo) || !fBoundsOk(boundIv.hi)) return undefined;
    const symbolicBound = !fIsConst(boundIv.hi);
    // Wrap headroom: a symbolic bound survives only the single step that
    // cannot wrap past the condition (ascending +1 is capped by the check
    // itself; descending -1 bottoms out at bound - 1, whose rename gate
    // refuses symbolic lows anyway); numeric bounds get the 2^30 headroom
    // in BOTH directions (post-step b + c up, b - c down).
    if (symbolicBound && Math.abs(stepVal) !== 1) return undefined;
    if (!symbolicBound) {
      const b = boundIv.hi.const;
      if (Math.abs(b) >= FORM_CONST_LIMIT || Math.abs(b) + Math.abs(stepVal) >= FORM_CONST_LIMIT) return undefined;
    }
    if (descending) {
      entryLo = strict ? fAdd(boundIv.lo, fConst(1)) : boundIv.lo;
      entryHi = start.lo;
    } else {
      entryHi = strict ? fSub(boundIv.hi, fConst(1)) : boundIv.hi;
      entryLo = start.lo;
    }
    boundLo = boundIv.lo;
    boundHi = boundIv.hi;
    if (!fBoundsOk(entryLo) || !fBoundsOk(entryHi)) return undefined;
    return {
      local: ind,
      step: stepVal,
      strict,
      entryLo,
      entryHi,
      boundLo,
      boundHi,
      startForm: start.lo,
      bodyNode,
      stepPath: step.path,
      condLens,
    };
  };

  // -- candidate spellings. `x < n` / `x <= n` name an ascending induction on
  //    the left; `n > x` / `n >= x` name one on the right; the mirrored
  //    openings (`x >= 0`, `x > 0`, `0 <= x`, `0 < x`) name DESCENDING walks
  //    (derivation clauses 1'-3'). The induction's own operand must stay a
  //    plain load — the law describes x's value, not a function of it — and
  //    the step's sign must match the candidate's direction, so each
  //    spelling can only be claimed by the direction its step actually has.
  //    The bound side must be produced in the condition block: by a
  //    writerOf-tracked instruction (a load, a computed bound) or by the
  //    slice len word read, whose result the group shapes keep out of every
  //    writerOf map.
  const sliceLenReadOf = (region: IrInstr[], slot: number): boolean => {
    for (const ins of region) {
      if (isSliceLenRead(ins) && ins.dst === slot) return true;
    }
    return false;
  };
  // The write-once producer for a slot anywhere the condition's visibility
  // chain reaches: the structured-SSA spelling's condition reads its values
  // through the rows themselves (the induction's carrier row and the
  // bound's row both), so a value the condition's own region does not
  // produce may still be a fixed, exact row an enclosing list produced
  // once — the same write-once operands the re-derivation law wanted,
  // spelled without the loads. The chain walk covers the enclosing lists
  // and the function's entry block.
  const entryProducer = (slot: number): boolean => {
    for (let pos = whilePos - 1; pos >= 0; pos--) {
      if (writerOf(entryList[pos]!) === slot) return true;
    }
    for (let f: Frame | undefined = bodyNode; f !== undefined; f = f.parent) {
      for (const [, hit] of f.map) {
        if (hit.pos < f.limit && writerOf(hit.instr) === slot) return true;
      }
    }
    return false;
  };
  const ascInd = op === "lt" || op === "le" ? cmpLast.lhs : cmpLast.rhs;
  const ascBound = op === "lt" || op === "le" ? cmpLast.rhs : cmpLast.lhs;
  const descInd = op === "lt" || op === "le" ? cmpLast.rhs : cmpLast.lhs;
  const descBound = op === "lt" || op === "le" ? cmpLast.lhs : cmpLast.rhs;
  const candidates: { ind: number; bound: number; descending: boolean }[] = [];
  // The dominating sibling const row (the moved spelling's re-derived
  // conditions, GVN-commoned across loops): resolved once per candidate
  // question, then handed to finish's bound fallback so the interval and
  // the recognition agree on the same source.
  const constRowOf = (slot: number): number | undefined => {
    const v = constRowValue(slot, loop, fn);
    return v !== undefined && Math.abs(v) < FORM_CONST_LIMIT ? v : undefined;
  };
  const boundKnown = (slot: number): boolean =>
    producerIn(cond, slot) !== undefined || sliceLenReadOf(cond, slot) || entryProducer(slot) || constRowOf(slot) !== undefined;
  const ascIndProd = producerIn(cond, ascInd);
  if (ascIndProd?.k === "loadLocal" && boundKnown(ascBound)) {
    candidates.push({ ind: ascIndProd.src, bound: ascBound, descending: false });
  } else if (ascIndProd === undefined && !sliceLenReadOf(cond, ascInd) && boundKnown(ascBound)) {
    // The direct-row spelling: the induction's operand names the carrier
    // row itself (its value IS x — the step writes this row), the bound a
    // row the entry produced once. The law's clause ("a plain load") holds
    // by construction: the row is the plain value, nothing computes it.
    candidates.push({ ind: ascInd, bound: ascBound, descending: false });
  }
  const descIndProd = producerIn(cond, descInd);
  if (descIndProd?.k === "loadLocal" && boundKnown(descBound)) {
    candidates.push({ ind: descIndProd.src, bound: descBound, descending: true });
  } else if (descIndProd === undefined && !sliceLenReadOf(cond, descInd) && boundKnown(descBound)) {
    candidates.push({ ind: descInd, bound: descBound, descending: true });
  }
  for (const cand of candidates) {
    const info = finish(cand.ind, cand.bound, cand.descending);
    if (info !== undefined) return info;
  }
  return undefined;
}

/**
 * Recognize the zip conjunction: `while k < a.len() && k < b.len()` — the
 * shape the section comment sketches under "What stays refused, deliberately",
 * spelled as the min law the sketch asked for. The `&&` lowers to one
 * short-circuit `if` inside the condition block:
 *
 *   declare dst
 *   <left side: load k, a.len() call, lt -> lhs>
 *   if lhs { <right side: load k, b.len() call, lt -> dst> } else { const 0 -> dst }
 *
 * Every BODY ENTRY observed BOTH comparisons true, so k <= min(La, Lb) - 1
 * with La/Lb the two condition snapshots — the condition re-runs at every
 * loop head, so the slots hold THIS iteration's lengths, and the interval
 * body walk (which refuses every loop whose body could change a length)
 * keeps them unchanged to every body site. Either receiver's own length is
 * then an upper bound for k on its sites: Lr >= min(La, Lb) is structural
 * (the min is over the pair Lr belongs to), so a PRE-STEP site with a
 * bare-counter index on receiver r reads inside [0, Lr). A site the step
 * may have run before observes k <= min(La, Lb), which is Lr only when the
 * pair agrees — not provable — so post-step sites keep their checks (the
 * trap twin pins this).
 *
 * The gate is deliberately narrower than the full relational argument:
 * strict `<` on both conjuncts, step exactly +1, the index exactly the bare
 * counter, the start an exact numeric constant >= 0, and each bound a
 * length snapshot of a tracked receiver. Everything else bounces to the
 * counting-loop refusal and keeps its checks. Ascending spellings only —
 * the mirrored openings name descending walks whose laws do not compose
 * with a min, and `<=` on either side would admit k = min > Lr - 1.
 */
function recognizeZip(
  loop: Extract<IrInstr, { k: "while" }>,
  entryList: IrInstr[],
  whilePos: number,
  bodyNode: Frame,
  counts: number[],
): InductionInfo | undefined {
  const cond = loop.condInstrs;
  // Two spellings. The lowerer's own: [declare dst, <prefix>, if] — the head
  // declare is the spine result, the prefix holds the left comparison, the
  // then-arm ends at the right comparison (whose result lands in the head
  // local directly) and the else arm is exactly the false constant. The
  // structured-SSA spelling: no head declare — the spine result is a carrier
  // row the arms' tails write through storeLocals (the materialized
  // short-circuit), so the then-arm carries one more instruction (the
  // result's store) after the right comparison, and the else arm is
  // [const zero, storeLocal <- zero].
  if (cond.length < 4) return undefined;
  const head = cond[0]!;
  const legacyHead = head.k === "declareLocal" && head.init === undefined && cond.length >= 5;
  const branch = cond[cond.length - 1]!;
  if (branch.k !== "if") return undefined;
  let dst: number;
  let thenRegion: IrInstr[];
  let prefix: IrInstr[];
  let rightTailStore: Extract<IrInstr, { k: "storeLocal" }> | undefined;
  if (legacyHead) {
    dst = head.local;
    prefix = cond.slice(1, cond.length - 1);
    thenRegion = branch.then;
  } else {
    const thenTail = branch.then[branch.then.length - 1];
    const elseTail = branch.else[branch.else.length - 1];
    if (thenTail?.k !== "storeLocal" || elseTail?.k !== "storeLocal") return undefined;
    if (thenTail.dst !== elseTail.dst) return undefined;
    dst = thenTail.dst;
    rightTailStore = thenTail;
    thenRegion = branch.then.slice(0, -1);
    prefix = cond.slice(0, cond.length - 1);
  }

  // The straight-line scalar whitelist and the distinctness rule are the
  // module-level helpers recognizeInduction uses, applied to the prefix and
  // to the then-arm separately.
  if (!scalarConditionRegion(prefix) || !scalarConditionRegion(thenRegion)) return undefined;
  // The else arm is exactly the false constant: `&&`'s dead branch. The
  // legacy spelling writes the head local directly; the structured-SSA
  // spelling carries the result's storeLocal (GVN may reuse the comparison's
  // temp slot for the zero's value — the spine result's write is what names
  // the false value).
  const no = branch.else;
  if (legacyHead) {
    if (
      no.length !== 1 ||
      no[0]!.k !== "const" ||
      no[0]!.dst !== dst ||
      no[0]!.wasm !== "i32" ||
      Number(no[0]!.value) !== 0
    ) {
      return undefined;
    }
  } else {
    if (
      no.length !== 2 ||
      no[0]!.k !== "const" ||
      no[0]!.wasm !== "i32" ||
      Number(no[0]!.value) !== 0 ||
      no[1]!.k !== "storeLocal" ||
      no[1]!.dst !== dst ||
      no[1]!.src !== no[0]!.dst
    ) {
      return undefined;
    }
  }

  if (!conditionRegionsDistinct([prefix, thenRegion])) return undefined;

  /** One conjunct: the induction side a plain load, the bound a length snapshot. */
  const sideOf = (
    cmp: IrInstr,
    region: IrInstr[],
  ): { ind: number; lenDst: number; recvTemp: number } | undefined => {
    if (cmp.k !== "binop" || cmp.op !== "lt" || cmp.wasm !== "i32") return undefined;
    let indLoad: IrInstr | undefined;
    let lenCall: Extract<IrInstr, { k: "call" }> | undefined;
    for (const ins of region) {
      const w = writerOf(ins);
      if (w === cmp.lhs) indLoad = ins;
      if (w === cmp.rhs) lenCall = ins.k === "call" ? ins : undefined;
    }
    if (lenCall === undefined) return undefined;
    if (lenCall.func !== "rho_array_len" && lenCall.func !== "rho_bytes_len") return undefined;
    if (lenCall.args.length !== 1 || lenCall.dst === undefined) return undefined;
    // Two induction spellings: the lowerer's plain load (the law describes
    // x's value through the load) and the structured-SSA row itself — the
    // carrier read directly, no producer in the conjunct's region; its value
    // IS x (the step writes this row), and the step and start laws below
    // gate every candidate that claims it.
    if (indLoad !== undefined) {
      if (indLoad.k !== "loadLocal") return undefined;
      return { ind: indLoad.src, lenDst: lenCall.dst, recvTemp: lenCall.args[0]! };
    }
    return { ind: cmp.lhs, lenDst: lenCall.dst, recvTemp: lenCall.args[0]! };
  };

  const leftCmp = prefix[prefix.length - 1]!;
  if (leftCmp.k !== "binop" || leftCmp.dst !== branch.cond) return undefined; // the if reads the left comparison
  const rightCmp = thenRegion[thenRegion.length - 1]!;
  if (rightCmp.k !== "binop") return undefined;
  if (legacyHead) {
    if (rightCmp.dst !== dst) return undefined;
  } else if (rightTailStore!.src !== rightCmp.dst) {
    return undefined; // the spine result's store must carry the comparison
  }
  const left = sideOf(leftCmp, prefix);
  const right = sideOf(rightCmp, thenRegion);
  if (left === undefined || right === undefined) {
    return undefined;
  }
  if (left.ind !== right.ind) return undefined; // one counter, two bounds
  const ind = left.ind;

  // The receivers root through their conjunct's own region first (the right
  // conjunct's receiver temp lives in the then arm, which buildMap(cond)'s
  // flat map does not cover), then through the condition node exactly like
  // the condLens collection in recognizeInduction.
  const condNode: Frame = { map: buildMap(cond), limit: Infinity, parent: bodyNode };
  const condLens: { recv: number; lenDst: number; slice: boolean }[] = [];
  const sides = [
    { side: left, region: prefix },
    { side: right, region: branch.then },
  ];
  for (const { side, region } of sides) {
    const regionNode: Frame = { map: buildMap(region), limit: Infinity, parent: condNode };
    const recv = trace(side.recvTemp, { counts, top: regionNode }, undefined, undefined).node;
    condLens.push({ recv, lenDst: side.lenDst, slice: false });
  }

  // -- exactly one step write, +1, never inside a nested `while` (the shared --
  //    scanStepWrite; a `continue` that duplicates the step or a nested loop
  //    bounces the whole law).
  const step = scanStepWrite(loop, ind, bodyNode);
  if (step === undefined) return undefined;
  const stepIns = step.instr;
  // Two step spellings, the same pair recognizeInduction's finish answers:
  // the lowerer's `binop` to a temp then `storeLocal` into x, and the
  // structured-SSA materializer's direct store (the `binop` written straight
  // into x's row).
  let bin: IrInstr | undefined;
  if (stepIns.k === "storeLocal") {
    bin = step.map.get(stepIns.src)?.instr;
  } else if (stepIns.k === "binop" && stepIns.dst === ind) {
    bin = stepIns;
  }
  if (bin?.k !== "binop" || bin.op !== "add" || bin.wasm !== "i32" || bin.mask !== undefined) {
    return undefined;
  }
  const stepCtx: TraceCtx = { counts, top: step.traceTop };
  let c: number | undefined;
  if (tracesTo(bin.lhs, ind, stepCtx)) {
    c = constOperand(bin.rhs, step.map, counts.length, step.traceTop);
  } else if (tracesTo(bin.rhs, ind, stepCtx)) {
    c = constOperand(bin.lhs, step.map, counts.length, step.traceTop);
  }
  if (c !== 1) return undefined; // the min law steps by exactly one

  // -- the start: the last write to the counter in the entry list, an exact --
  //    NUMERIC constant >= 0 (the rename gate's non-negativity needs the
  //    number; a symbolic low would hide a negative index behind the min).
  //    The chase keeps the write-once discipline: a value local written
  //    twice could hold a nested rewrite's negative value while its flat
  //    declare still reads non-negative, so it refuses. The counter's own
  //    nested rewrites are invisible to the flat backward scan and only
  //    understate the start — the law reads non-negativity from it, which
  //    stays valid — so they need no refusal.
  const chaseStartConst = (local: number): number | undefined => {
    let node = local;
    for (let s = 0; s <= counts.length; s++) {
      if ((counts[node] ?? 0) !== 1) return undefined;
      const prod = producerOf(node, bodyNode);
      if (prod === undefined) return undefined;
      if (prod.k === "const" && prod.wasm === "i32") {
        const v = Number(prod.value);
        return Number.isInteger(v) ? v : undefined;
      }
      if (prod.k === "loadLocal") node = prod.src;
      else if (prod.k === "declareLocal" && prod.init !== undefined) node = prod.init;
      else return undefined;
    }
    return undefined;
  };
  let startConst: number | undefined;
  for (let pos = whilePos - 1; pos >= 0; pos--) {
    const w = writerOf(entryList[pos]!);
    if (w !== ind) continue;
    const ins = entryList[pos]!;
    if (ins.k === "declareLocal" && ins.init !== undefined) startConst = chaseStartConst(ins.init);
    else if (ins.k === "storeLocal") startConst = chaseStartConst(ins.src);
    else if (ins.k === "const" && ins.wasm === "i32") {
      const v = Number(ins.value);
      startConst = Number.isInteger(v) ? v : undefined;
    } else if (ins.k === "loadLocal") startConst = chaseStartConst(ins.src);
    break;
  }
  if (startConst === undefined || !Number.isInteger(startConst) || startConst < 0) {
    return undefined;
  }
  if (Math.abs(startConst) >= FORM_CONST_LIMIT) return undefined;
  const f = fConst(startConst);

  return {
    local: ind,
    step: 1,
    strict: true,
    entryLo: f,
    entryHi: f, // unused: inductionIntervalAt refuses zip inductions
    boundLo: f,
    boundHi: f, // unused
    startForm: f,
    bodyNode,
    stepPath: step.path,
    condLens,
    zipMin: [left.lenDst, right.lenDst],
  };
}

/** Runtime calls that change a collection's length. */
const LENGTH_CHANGING: ReadonlySet<string> = new Set([
  "rho_array_push",
  "rho_array_push8",
  "rho_array_push8f",
  "rho_array_push1",
  "rho_array_pop",
  "rho_array_pop8",
  "rho_array_pop8f",
  "rho_array_pop1",
  "rho_bytes_push",
  "rho_bytes_pop",
]);

/** Knowledge of one receiver's length, valid from its establishment point. */
interface LengthKnowledge {
  /** The length equals this form's value (the snapshot and build laws), or
   * is proved at least this form's value (the guard law: a dominating
   * early-return guard's fall-through holds `len(Y) >= form`). Every gate
   * only leans on `length >= form` holding as a true runtime fact, so the
   * weaker reading is sound wherever the exact one is. */
  form: Form;
  /** For build-law knowledge: the build loop's numeric start (undefined = snapshot). */
  buildStart: number | undefined;
}

/** Receiver-length knowledge accumulated while walking one instruction list. */
interface KnowledgeState {
  /** Root local slot -> length knowledge. */
  lens: Map<number, LengthKnowledge>;
  /** Roots whose length changed since their allocation (build-law veto). */
  mutated: Set<number>;
  /** Every receiver root slot the knowledge tracks an identity for (fresh
   * `array_new`/`bytes_new` results and the roots a length read or guard
   * observed): the keys a later copy chain resolves to. */
  roots: Set<number>;
  /** The roots among `roots` that are allocation-fresh (a `array_new` /
   * `bytes_new` result): only these may establish a build loop's length
   * (a push loop on a parameter extends an existing buffer and proves
   * nothing about its final length). */
  fresh: Set<number>;
  /** Length-normalization epoch: bumped on any call a receiver may alias
   * into or any rebind of a tracked root — the operations that can change a
   * collection's length. Two length reads of one receiver in the same epoch
   * name the same runtime value, so their atoms normalize to the latest
   * read's slot (the gate composes the bound against it). */
  epoch: number;
  /** A heap len-call result slot -> the receiver root it measured and the
   * epoch of the read. */
  lenReads: Map<number, { root: number; epoch: number }>;
  /** Receiver root -> the latest len-call result slot read in the current
   * epoch: the canonical atom the receiver's length facts normalize to. */
  latestLen: Map<number, number>;
}

/**
 * Find the root slot `local`'s value flows from, through plain copies. The
 * copy chaser: the counting proof's `trace` follows only
 * loadLocal/declareLocal edges because there the receiver is always the
 * directly-declared local; here a receiver also travels through the argument
 * plumbing the inliner leaves behind — `storeLocal` into the callee's
 * parameter slot, then `loadLocal` back out (`touch(a)` inlines to exactly
 * that) — so those edges are followed too. The write-count discipline is the
 * same as `trace`'s: a local written more than once holds several values
 * over the function and is never traced through; such an alias is cut off
 * at the copy itself (applyEffect's store case). `dup` never appears on
 * this pass's inputs: rc-insert, its only producer, runs after elision.
 *
 * The chain is followed once from the site's local, testing membership at
 * each step — the former per-root scan walked the chain from every root in
 * `state.roots`, paying O(R × chain) on every receiver probe. A write-once
 * local traces to at most one origin, so the answer does not depend on the
 * order in which the roots were discovered.
 */
function findRoot(local: number, roots: Set<number>, ctx: TraceCtx): number | undefined {
  if (roots.size === 0) return undefined;
  let node = local;
  for (let steps = 0; steps <= ctx.counts.length + 1; steps++) {
    if (roots.has(node)) return node;
    let producer: IrInstr | undefined;
    for (let f = ctx.top; f !== undefined; f = f.parent) {
      const hit = f.map.get(node);
      if (hit === undefined) continue;
      if (hit.pos >= f.limit) return undefined;
      producer = hit.instr;
      break;
    }
    if (producer === undefined || (ctx.counts[node] ?? 0) !== 1) return undefined;
    if (producer.k === "loadLocal") node = producer.src;
    else if (producer.k === "declareLocal" && producer.init !== undefined) node = producer.init;
    else if (producer.k === "storeLocal") node = producer.src;
    else return undefined;
  }
  return undefined;
}

/**
 * The pass renames elided sites to their `*_unchecked` twins as it walks;
 * the twins are the same operations with the same length law, so every
 * safety set below matches them by base name.
 */
function baseName(func: string): string {
  return func.endsWith("_unchecked") ? func.slice(0, -"_unchecked".length) : func;
}

function killRoot(state: KnowledgeState, root: number): void {
  state.lens.delete(root);
  state.mutated.add(root);
}

/**
 * Drop every length fact about an OBSERVED root (one that is not
 * allocation-fresh: a parameter or a call-result slot whose identity the
 * copy chase cannot tell apart from an alias another parameter holds). A
 * call the pass does not classify as length-preserving can shrink an
 * aliased observed receiver's length (a push/pop/take through another
 * parameter), so after one no guard- or read-derived length fact about an
 * observed root survives. Fresh allocation roots keep the exact identity
 * their copy chain proves, so they are killed only when the call names them.
 */
function killObserved(state: KnowledgeState): void {
  for (const key of [...state.lens.keys()]) {
    if (!state.fresh.has(key)) state.lens.delete(key);
  }
}

/**
 * The stable identity slot of a receiver for the length laws: the local a
 * write-once copy chain (loadLocal/declareLocal/storeLocal, the same edges
 * `findRoot` follows) settles on. A node already keyed in `state.roots`
 * stops the walk; a slot with no producer (a parameter or a frozen local)
 * or a single-write slot whose producer is not a plain copy (a constructor
 * or call result slot) becomes a root of its own. A multi-write slot
 * refuses: several writes mean several values over the function.
 */
function observeRoot(local: number, state: KnowledgeState, ctx: TraceCtx): number | undefined {
  let node = local;
  for (let steps = 0; steps <= ctx.counts.length + 1; steps++) {
    if (state.roots.has(node)) return node;
    let producer: IrInstr | undefined;
    for (let f: Frame | undefined = ctx.top; f !== undefined; f = f.parent) {
      const hit = f.map.get(node);
      if (hit === undefined) continue;
      if (hit.pos >= f.limit) return undefined;
      producer = hit.instr;
      break;
    }
    if (producer === undefined) {
      state.roots.add(node);
      return node;
    }
    if ((ctx.counts[node] ?? 0) !== 1) return undefined;
    if (producer.k === "loadLocal") {
      node = producer.src;
      continue;
    }
    if (producer.k === "declareLocal" && producer.init !== undefined) {
      node = producer.init;
      continue;
    }
    if (producer.k === "storeLocal") {
      node = producer.src;
      continue;
    }
    state.roots.add(node);
    return node;
  }
  return undefined;
}

/**
 * One instruction's effect on the receiver-length knowledge. The rules
 * mirror the counting loop's exclusiveness scan, generalized to a set of
 * tracked receivers: length-preserving calls (get/set) keep the knowledge,
 * length-changing calls and any call that could reach the receiver through
 * an alias this pass does not track drop it, and rebinding a root's slot
 * poisons both the knowledge and the root identity for good. `exempt` names
 * the one push call of a build law being established, which is the law's own
 * mutation, not an invalidating one.
 */
function applyEffect(
  instr: IrInstr,
  state: KnowledgeState,
  ctx: TraceCtx,
  exempt: { call: IrInstr; root: number } | undefined,
): void {
  switch (instr.k) {
    case "call": {
      if (exempt !== undefined && instr === exempt.call) return;
      const func = baseName(instr.func);
      // The width-suffixed array news (`8`/`8f`/`1`) allocate the same
      // fresh-root shape; the suffix only changes the slot stride. The
      // fill-value constructors and the bulk-fill new allocate fresh
      // objects too (the same fresh-root law).
      if (
        (func === "rho_array_new" ||
          func.startsWith("rho_array_new") ||
          func.startsWith("rho_array_fill_val") ||
          func.startsWith("__rho_array_fill_new") ||
          func === "rho_bytes_new" ||
          func.startsWith("rho_bytes_new") ||
          func === "__rho_bytes_fill_new") &&
        instr.dst !== undefined
      ) {
        state.roots.add(instr.dst);
        state.fresh.add(instr.dst);
        // The fill constructors allocate a fresh collection whose length
        // IS the count argument (`Array.new(n, v)` / `Bytes.new(n, v)`,
        // and the bulk-fill twins): `rho_array_fill_val*(tag, value, n)`
        // and `__rho_array_fill_new*(tag, value, n)` carry the count last,
        // `__rho_bytes_fill_new(value, n)` at position 1. An exact count
        // form seeds the constructor's length knowledge, so a later loop
        // indexing the fresh collection by the same bound closes in the
        // rename gate. `rho_array_new`/`rho_bytes_new` make an EMPTY
        // collection (length 0, no count argument).
        const countArg =
          func.startsWith("rho_array_fill_val") || func.startsWith("__rho_array_fill_new")
            ? instr.args[2]
            : func === "__rho_bytes_fill_new"
              ? instr.args[1]
              : undefined;
        if (countArg !== undefined && ctx.top !== undefined) {
          const iv = resolveLocal(countArg, { counts: ctx.counts, top: ctx.top, producers: ctx.top, sitePos: -1 }, 0);
          if (iv !== undefined && fExact(iv.lo, iv.hi) && fBoundsOk(iv.lo)) {
            state.lens.set(instr.dst, { form: iv.lo, buildStart: undefined });
          }
        }
        return;
      }
      if (func === "rho_array_len" || func === "rho_bytes_len") {
        const root = observeRoot(instr.args[0]!, state, ctx);
        if (root !== undefined && instr.dst !== undefined) {
          state.lens.set(root, { form: fAtom(instr.dst), buildStart: undefined });
          state.lenReads.set(instr.dst, { root, epoch: state.epoch });
          state.latestLen.set(root, instr.dst);
        }
        return;
      }
      if (LENGTH_CHANGING.has(func)) {
        state.epoch++;
        const root = findRoot(instr.args[0]!, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
        killObserved(state);
        return;
      }
      if (SAFE_CALLS.has(func)) return; // element reads/writes keep the length
      // Any other call could reach a tracked receiver through an alias this
      // pass does not track (a user function, a dispatched closure, a
      // mutation behind a helper). Drop every receiver it takes, and every
      // observed-root fact (another parameter may alias the receiver); the
      // epoch bump retires the length-read atoms from before the call.
      state.epoch++;
      for (const arg of instr.args) {
        const root = findRoot(arg, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
      }
      killObserved(state);
      return;
    }
    case "callIndirect": {
      state.epoch++;
      for (const arg of [instr.callee, instr.slot, ...instr.args]) {
        const root = findRoot(arg, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
      }
      killObserved(state);
      return;
    }
    case "allocClosure": {
      for (const cap of instr.captures) {
        const root = findRoot(cap.src, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
      }
      return;
    }
    case "allocDyn": {
      const root = findRoot(instr.payload, state.roots, ctx);
      if (root !== undefined) killRoot(state, root);
      return;
    }
    case "allocStruct": {
      for (const field of instr.fields) {
        const root = findRoot(field.src, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
      }
      return;
    }
    case "allocEnum":
    case "enumInit": {
      for (const p of instr.payloads) {
        const root = findRoot(p.src, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
      }
      return;
    }
    case "concatN": {
      for (const piece of instr.pieces) {
        const root = findRoot(piece, state.roots, ctx);
        if (root !== undefined) killRoot(state, root);
      }
      return;
    }
    case "storeField": {
      const root = findRoot(instr.src, state.roots, ctx);
      if (root !== undefined) killRoot(state, root);
      return;
    }
    case "storeLocal":
    case "declareLocal": {
      const dst = instr.k === "storeLocal" ? instr.dst : instr.local;
      // A rebound root slot holds a different object from here on: poison
      // the knowledge AND the root identity (later accesses through the slot
      // must never resolve to the old object's length).
      if (state.roots.has(dst)) {
        state.epoch++;
        killRoot(state, dst);
        state.roots.delete(dst);
      } else if ((ctx.counts[dst] ?? 0) > 1) {
        // A multi-write slot receiving an alias is a copy this pass cannot
        // track (its value at any later point is whichever write ran last),
        // and a later call through it could still reach the receiver — so
        // the knowledge is dropped here, at the copy. The slot is not the
        // root itself: the identity, and the build law's freshness veto with
        // it, stay untouched.
        const src = instr.k === "storeLocal" ? instr.src : instr.init;
        if (src !== undefined) {
          const root = findRoot(src, state.roots, ctx);
          if (root !== undefined) state.lens.delete(root);
        }
      }
      return;
    }
    default:
      return;
  }
}

/** Whether a guard arm exits the function on every path: a flat list (no
 * nested control) whose last instruction is `return` or `unreachable`. */
function guardExitsFlat(arm: IrInstr[]): boolean {
  if (arm.length === 0) return false;
  for (let i = 0; i < arm.length - 1; i++) {
    const ins = arm[i]!;
    if (ins.k === "if" || ins.k === "while" || ins.k === "switch" || ins.k === "blockScope") return false;
  }
  const last = arm[arm.length - 1]!;
  return last.k === "return" || last.k === "unreachable";
}

/**
 * The receiver root of a slot whose value is a heap length read: chase
 * write-once copies to a `rho_array_len`/`rho_bytes_len` call and trace its
 * argument. Undefined for every other origin (a slice len word is not a
 * call; the bound seed reads those from the loop's own form atoms).
 */
function lenReadRootOf(slot: number, ctx: TraceCtx): number | undefined {
  const top = ctx.top;
  if (top === undefined) return undefined;
  let node = slot;
  for (let steps = 0; steps <= ctx.counts.length + 1; steps++) {
    if ((ctx.counts[node] ?? 0) > 1) return undefined;
    const p = producerOf(node, top);
    if (p === undefined) return undefined;
    if (p.k === "loadLocal") {
      node = p.src;
      continue;
    }
    if (p.k === "declareLocal") {
      if (p.init === undefined) return undefined;
      node = p.init;
      continue;
    }
    if (p.k === "storeLocal") {
      node = p.src;
      continue;
    }
    if (p.k === "call" && (p.func === "rho_array_len" || p.func === "rho_bytes_len") && p.args.length === 1) {
      return trace(p.args[0]!, ctx, undefined, undefined).node;
    }
    return undefined;
  }
  return undefined;
}

/** The exact-or-conservative form of a slot's value at a guard, through the
 * write-once copy chain (the lower interval endpoint is a sound lower bound
 * when the interval is not exact). */
function boundFormOf(slot: number, ctx: TraceCtx, top: Frame): Form | undefined {
  const iv = resolveLocal(slot, { counts: ctx.counts, top, producers: top, sitePos: -1 }, 0);
  if (iv === undefined) return undefined;
  const f = iv.lo;
  if (!fBoundsOk(f)) return undefined;
  return f;
}

/**
 * The length fact a dominating early-return guard establishes on the
 * fall-through path: the guard is `if cond { exit } else {}` (or the mirror
 * with the exit arm in `else`), cond is one i32 comparison between a heap
 * length read and a bound value, and the fall-through's truth polarity turns
 * that comparison into `len(Y) >= boundForm` (or `len(Y) >= boundForm + 1`
 * under the strict comparisons). Returns the receiver root and the lower
 * bound form; refusal returns undefined (no fact, no risk).
 */
function guardLengthFact(
  ins: Extract<IrInstr, { k: "if" }>,
  fr: { instrs: IrInstr[]; traceTop: Frame },
  pos: number,
  counts: number[],
): { root: number; form: Form } | undefined {
  const thenExits = guardExitsFlat(ins.then);
  const elseExits = guardExitsFlat(ins.else);
  if (thenExits === elseExits) return undefined; // neither arm exits, or both do
  // Reaching the instruction after the guard means the condition held when
  // the `else` arm exits, and failed when the `then` arm exits.
  const want = !thenExits;
  const cond = ins.cond;
  if ((counts[cond] ?? 0) !== 1) return undefined;
  const hit = fr.traceTop.map.get(cond);
  if (hit === undefined || hit.pos >= pos) return undefined;
  const p = hit.instr;
  if (p.k !== "binop" || p.wasm !== "i32") return undefined;
  const op = p.op;
  const ctx: TraceCtx = { counts, top: fr.traceTop };
  // One direction: the side that is at least the other side plus one.
  let big: "lhs" | "rhs";
  let plusOne = false;
  if (op === "lt") {
    if (want) {
      big = "rhs";
      plusOne = true;
    } else big = "lhs";
  } else if (op === "le") {
    if (want) big = "rhs";
    else {
      big = "lhs";
      plusOne = true;
    }
  } else if (op === "gt") {
    if (want) {
      big = "lhs";
      plusOne = true;
    } else big = "rhs";
  } else if (op === "ge") {
    if (want) big = "lhs";
    else {
      big = "rhs";
      plusOne = true;
    }
  } else if (op === "ne" || op === "eq") {
    // Equality holds on the fall-through only for `eq` when the else arm
    // exits and for `ne` when the then arm exits; either way both sides
    // equal the other.
    const equal = op === "eq" ? want : !want;
    if (!equal) return undefined;
    // Try both sides as the length read.
    const lhsRoot = lenReadRootOf(p.lhs, ctx);
    const rhsRoot = lenReadRootOf(p.rhs, ctx);
    if (lhsRoot !== undefined) {
      const f = boundFormOf(p.rhs, ctx, fr.traceTop);
      if (f !== undefined) return { root: lhsRoot, form: f };
    }
    if (rhsRoot !== undefined) {
      const f = boundFormOf(p.lhs, ctx, fr.traceTop);
      if (f !== undefined) return { root: rhsRoot, form: f };
    }
    return undefined;
  } else return undefined;
  const bigSlot = big === "lhs" ? p.lhs : p.rhs;
  const smallSlot = big === "lhs" ? p.rhs : p.lhs;
  const root = lenReadRootOf(bigSlot, ctx);
  if (root === undefined) return undefined;
  const bound = boundFormOf(smallSlot, ctx, fr.traceTop);
  if (bound === undefined) return undefined;
  const form = plusOne ? fAdd(bound, fConst(1)) : bound;
  if (!fBoundsOk(form)) return undefined;
  return { root, form };
}

/**
 * Advance `state` across `instrs[start..end)` — the stretch of straight-line
 * execution that ran before whatever the caller is about to do (analyze a
 * loop, establish a build law), with `start` the frame's already-applied
 * prefix cursor. Every instruction's knowledge effect is applied, descending
 * into the nested control flow of the prefix conservatively (both branches of
 * an `if`, the condition and body of a nested `while` — whichever of them
 * actually runs, the effect is a conservative over-approximation). A
 * top-level `while` of the prefix that matches the build law establishes its
 * receiver's length, which is exactly the fact a LATER loop consumes. A
 * top-level early-return guard whose fall-through goes on (the wrapper's
 * `if len(Y) < n { return Err }`) establishes the guard length fact
 * `len(Y) >= boundForm` for the code after it.
 *
 * `chainBase` is the scanned list's real visibility chain (for build-law
 * recognition of the prefix's own loops), `traceTopBase` its all-visible
 * producer chain. Prefix scans run on demand, at the loops that consume
 * knowledge, and the frame cursor feeds each instruction to the state once.
 */
function scanPrefix(
  instrs: IrInstr[],
  start: number,
  end: number,
  state: KnowledgeState,
  counts: number[],
  chainBase: Frame | undefined,
  traceTopBase: Frame,
  fn: IrFunc,
): void {
  interface ScanFrame {
    instrs: IrInstr[];
    i: number;
    end: number;
    top: boolean; // top-level: build laws establish; nested: kills only
    traceTop: Frame;
    chain: Frame | undefined;
  }
  const stack: ScanFrame[] = [
    { instrs, i: start, end, top: true, traceTop: { map: buildMap(instrs), limit: Infinity, parent: traceTopBase }, chain: chainBase },
  ];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    if (fr.i >= fr.end) {
      stack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    if (fr.top && instr.k === "while") {
      // A build loop of the scanned region: establish its law after scanning
      // its own body (the establishment must survive the loop's own push).
      const node: Frame = { map: fr.traceTop.map, limit: pos, parent: fr.chain };
      const rec = recognizeInduction(instr, fr.instrs, pos, node, counts, fn);
      const build = rec === undefined ? undefined : tryEstablishBuild(instr, rec, counts, state, fr.traceTop);
      applyEffect(instr, state, { counts, top: fr.traceTop }, undefined);
      scanPrefixInto(instr.condInstrs, instr.condInstrs.length, state, counts, fr.traceTop, undefined);
      scanPrefixInto(instr.body, instr.body.length, state, counts, fr.traceTop, build === undefined ? undefined : { call: build.exemptCall, root: build.root });
      if (build !== undefined) {
        state.lens.set(build.root, build.knowledge);
        state.mutated.add(build.root);
      }
      continue;
    }
    applyEffect(instr, state, { counts, top: fr.traceTop }, undefined);
    if (fr.top && instr.k === "if") {
      // The guard length law: an early-return guard's fall-through proves
      // `len(Y) >= form` for the code after it. Seed the fact now, before the
      // arm scans below: an arm that could mutate the receiver (a call, a
      // rebind) then kills it through applyEffect exactly like any other
      // length fact.
      const fact = guardLengthFact(instr, fr, pos, counts);
      if (fact !== undefined) {
        state.roots.add(fact.root);
        state.lens.set(fact.root, { form: fact.form, buildStart: undefined });
      }
    }
    if (instr.k === "if") {
      const thenExits = fr.top && guardExitsFlat(instr.then);
      const elseExits = fr.top && guardExitsFlat(instr.else);
      if (thenExits !== elseExits) {
        // An early-return guard: only the fall-through arm can reach the code
        // after it, so the exit arm's effects (its error construction, a
        // length read it spells to fill the refused count) can never affect
        // the continuing path and must not overwrite the fall-through facts.
        const fall = thenExits ? instr.else : instr.then;
        if (fall.length > 0) {
          stack.push({ instrs: fall, i: 0, end: fall.length, top: false, traceTop: { map: buildMap(fall), limit: Infinity, parent: fr.traceTop }, chain: undefined });
        }
      } else {
        stack.push(
          { instrs: instr.else, i: 0, end: instr.else.length, top: false, traceTop: { map: buildMap(instr.else), limit: Infinity, parent: fr.traceTop }, chain: undefined },
          { instrs: instr.then, i: 0, end: instr.then.length, top: false, traceTop: { map: buildMap(instr.then), limit: Infinity, parent: fr.traceTop }, chain: undefined },
        );
      }
    } else if (instr.k === "while") {
      stack.push(
        { instrs: instr.body, i: 0, end: instr.body.length, top: false, traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop }, chain: undefined },
        { instrs: instr.condInstrs, i: 0, end: instr.condInstrs.length, top: false, traceTop: { map: buildMap(instr.condInstrs), limit: Infinity, parent: fr.traceTop }, chain: undefined },
      );
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (the fallback pushed deepest).
      const armFrame = (body: IrInstr[]) => ({
        instrs: body,
        i: 0,
        end: body.length,
        top: false,
        traceTop: { map: buildMap(body), limit: Infinity, parent: fr.traceTop },
        chain: undefined,
      });
      stack.push(armFrame(instr.fallback));
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push(armFrame(instr.cases[ci]!.body));
    } else if (instr.k === "blockScope") {
      stack.push({ instrs: instr.body, i: 0, end: instr.body.length, top: false, traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop }, chain: undefined });
    }
  }
}

/** Descend a nested region for its kills only (no build establishment). */
function scanPrefixInto(
  instrs: IrInstr[],
  end: number,
  state: KnowledgeState,
  counts: number[],
  traceTopBase: Frame,
  exempt: { call: IrInstr; root: number } | undefined,
): void {
  interface ScanFrame {
    instrs: IrInstr[];
    i: number;
    end: number;
    traceTop: Frame;
  }
  const stack: ScanFrame[] = [
    { instrs, i: 0, end, traceTop: { map: buildMap(instrs), limit: Infinity, parent: traceTopBase } },
  ];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    if (fr.i >= fr.end) {
      stack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    applyEffect(instr, state, { counts, top: fr.traceTop }, exempt);
    if (instr.k === "if") {
      stack.push(
        { instrs: instr.else, i: 0, end: instr.else.length, traceTop: { map: buildMap(instr.else), limit: Infinity, parent: fr.traceTop } },
        { instrs: instr.then, i: 0, end: instr.then.length, traceTop: { map: buildMap(instr.then), limit: Infinity, parent: fr.traceTop } },
      );
    } else if (instr.k === "while") {
      stack.push(
        { instrs: instr.body, i: 0, end: instr.body.length, traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop } },
        { instrs: instr.condInstrs, i: 0, end: instr.condInstrs.length, traceTop: { map: buildMap(instr.condInstrs), limit: Infinity, parent: fr.traceTop } },
      );
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (the fallback pushed deepest).
      const armFrame = (body: IrInstr[]) => ({
        instrs: body,
        i: 0,
        end: body.length,
        traceTop: { map: buildMap(body), limit: Infinity, parent: fr.traceTop },
      });
      stack.push(armFrame(instr.fallback));
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push(armFrame(instr.cases[ci]!.body));
    } else if (instr.k === "blockScope") {
      stack.push({ instrs: instr.body, i: 0, end: instr.body.length, traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop } });
    }
  }
}

/**
 * Recognize the canonical build loop and, when everything holds, return the
 * length knowledge it establishes for its receiver: the loop runs exactly
 * max(0, n - s) iterations (each re-checks `i < n`, pushes exactly once, and
 * the loop can only exit with i >= n; the strict `<`, step +1, single
 * unconditional push, no break/continue/return and no nested control flow
 * are exactly what makes that count exact), so the length afterwards equals
 * n - s exactly. Requires the receiver fresh from array_new/bytes_new and
 * never length-changed since (`mutated` veto), and the bound exact.
 */
function tryEstablishBuild(
  loop: Extract<IrInstr, { k: "while" }>,
  rec: InductionInfo,
  counts: number[],
  state: KnowledgeState,
  baseTraceTop: Frame,
): { root: number; knowledge: LengthKnowledge; exemptCall: IrInstr } | undefined {
  if (rec.step !== 1 || !rec.strict) return undefined;
  // Body shape: exactly one call — the push — and nothing that could skip it
  // or nest around it. The walk stops descending the moment the shape breaks.
  interface BuildFrame {
    instrs: IrInstr[];
    i: number;
    traceTop: Frame;
  }
  let push: { instr: Extract<IrInstr, { k: "call" }>; traceTop: Frame } | undefined;
  let extra = false;
  const stack: BuildFrame[] = [
    { instrs: loop.body, i: 0, traceTop: { map: buildMap(loop.body), limit: Infinity, parent: baseTraceTop } },
  ];
  while (stack.length > 0 && !extra) {
    const fr = stack[stack.length - 1]!;
    if (fr.i >= fr.instrs.length) {
      stack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    if (instr.k === "call") {
      if (push !== undefined) {
        extra = true;
      } else {
        push = { instr, traceTop: fr.traceTop };
      }
    } else if (
      instr.k === "callIndirect" ||
      instr.k === "allocClosure" ||
      instr.k === "allocDyn" ||
      instr.k === "allocStruct" ||
      instr.k === "allocEnum" ||
      instr.k === "concatN" ||
      instr.k === "storeField" ||
      instr.k === "brk" ||
      instr.k === "continue" ||
      instr.k === "return" ||
      instr.k === "if" ||
      instr.k === "while" ||
      instr.k === "switch" ||
      instr.k === "blockScope"
    ) {
      // Anything that could run other code, skip the push, or nest the
      // push behind a condition breaks the one-push-per-iteration law.
      extra = true;
    }
  }
  if (extra || push === undefined || !LENGTH_CHANGING.has(push.instr.func)) return undefined;
  // The push's receiver must trace to a root that is still allocation-fresh.
  const root = findRoot(push.instr.args[0]!, state.roots, { counts, top: push.traceTop });
  if (root === undefined || !state.fresh.has(root) || state.mutated.has(root)) return undefined;
  // The bound must be an exact value, and the build start a numeric constant
  // (the rename gate's slack s + 1 is numeric in s).
  if (!fIsConst(rec.startForm) || Math.abs(rec.startForm.const) >= FORM_CONST_LIMIT) return undefined;
  if (!fBoundsOk(rec.boundHi)) return undefined;
  const s = rec.startForm.const;
  const form = fSub(rec.boundHi, fConst(s));
  if (!fBoundsOk(form)) return undefined;
  return { root, knowledge: { form, buildStart: s }, exemptCall: push.instr };
}

/**
 * The interval analysis itself: rename the loop body's element-access sites
 * whose index intervals resolve inside the receiver's known length, and
 * delete the check groups of slice sites the same proof bounds (a slice
 * access lowers to an inline check group plus an already-unchecked helper,
 * so its elision is a deletion, not a rename). Runs only on loops the
 * counting-loop proof bounced. Everything here follows the derivation in
 * the section comment; every gate that cannot be made exact keeps the
 * check.
 */
/**
 * Seed the receiver-length knowledge from the loop's own bound form: the
 * bound's symbolic atoms may name a slice view's len word (copied through
 * the inliner's parameter bindings), and the view is not in the knowledge
 * map otherwise. Each atom whose write-once producer is a `groupGet` of a
 * slice-typed view's member-2 word seeds that view's exact length form
 * (the atom itself): the rename gate then folds `len - index-high` to a
 * numeric slack against the induction's own bound form, and the view joins
 * `sliceRoots` so its check groups are deletion candidates. Heap `len`
 * reads are the prefix scanner's job (the snapshot and guard laws): their
 * stability across mutations is tracked there, and a seed here could not
 * tell a `len` read from before a shrink from one after it. A slice view's
 * words are a value struct the body walk refuses to rebind, so the atom's
 * value IS the view's length at every body point.
 */
function seedBoundLengths(
  rec: InductionInfo,
  fn: IrFunc,
  counts: number[],
  entryTop: Frame,
  knowledge: KnowledgeState,
  sliceRoots: Set<number>,
): void {
  const atoms = new Set<number>();
  for (const k of rec.boundLo.atoms.keys()) atoms.add(k);
  for (const k of rec.boundHi.atoms.keys()) atoms.add(k);
  if (atoms.size === 0) return;
  const producers = new Map<number, IrInstr>();
  const dup = new Set<number>();
  walkInstrs(fn.body, (ins) => {
    if (ins.k === "groupGet" && ins.dst !== undefined && atoms.has(ins.dst)) {
      if (producers.has(ins.dst)) dup.add(ins.dst);
      else producers.set(ins.dst, ins);
    }
  });
  for (const slot of atoms) {
    if (dup.has(slot)) continue;
    const prod = producers.get(slot);
    if (prod === undefined || prod.k !== "groupGet" || prod.member !== 2 || prod.wasm !== "i32") continue;
    // Group shapes are not writerOf-tracked: their result slots carry count
    // 0, and the unique-producer scan above is their write-once law.
    if ((counts[slot] ?? 0) !== 0) continue;
    const root = trace(prod.src, { counts, top: entryTop }, undefined, undefined).node;
    const local = fn.locals[root];
    if (local === undefined || !isSlice(local.type)) continue;
    if ((counts[root] ?? 0) > 1) continue;
    knowledge.roots.add(root);
    knowledge.lens.set(root, { form: fAtom(slot), buildStart: undefined });
    sliceRoots.add(root);
  }
}

function analyzeLoopInterval(
  loop: Extract<IrInstr, { k: "while" }>,
  rec: InductionInfo,
  entryTop: Frame,
  counts: number[],
  userFns: Set<string>,
  knowledge: KnowledgeState,
  facts: OirFacts | undefined,
  fn: IrFunc,
): void {
  // -- condition snapshots: seed the knowledge with the condition block's ----
  //    length reads (law and clauses in the section comment). Each seeding
  //    is sound on its own — the slot's value IS the length at every body
  //    point, because the body walk below refuses every loop whose body
  //    could change a length — and it OVERRIDES any law already present:
  //    the rename gate folds the index against exactly the atom the loop's
  //    own check read, so the seed (not the older law) is what the proof
  //    needs; both laws describe the same exact length, and the vacuity the
  //    build law's start slack covered is covered here by the condition
  //    re-check itself (a zero-length receiver fails the check and the body
  //    never runs). A slice seeding names the view's len word; its body
  //    invariance rides the view's own law (below), not the heap length
  //    rules — the walk tracks which seeds are slice roots so the two
  //    laws' strictness stays where each one's soundness needs it.
  const sliceRoots = new Set<number>();
  for (const cl of rec.condLens) {
    knowledge.lens.set(cl.recv, { form: fAtom(cl.lenDst), buildStart: undefined });
    if (cl.slice) sliceRoots.add(cl.recv);
  }
  // The bound's own length reads seed the same knowledge — the bound may
  // name a receiver length the condition or guard did not (a slice view's
  // len word copied through the inliner's bindings, a `let n = a.len()`
  // bind before the loop).
  seedBoundLengths(rec, fn, counts, entryTop, knowledge, sliceRoots);
  if (knowledge.lens.size === 0) return; // no receiver length law anywhere: nothing to prove

  // -- body walk: collect sites; reject the loop on anything the safety rules
  //    refuse (mirroring the counting loop's exclusiveness scan, generalized
  //    to the set of tracked receivers). Each frame carries two chains: the
  //    real one (spawn limits — the induction registry and the site paths)
  //    and an all-visible one for producer lookups within the loop, handing
  //    over to the real chain at the loop entry (`parent: entryTop`), so
  //    producers outside the loop keep their before-the-loop visibility.
  interface IFrame {
    instrs: IrInstr[];
    i: number;
    map: Frame["map"];
    chain: Frame;
    traceTop: Frame;
  }
  const tracked = new Set(knowledge.lens.keys());
  /**
   * A loop whose every tracked receiver is a slice runs the view's own body
   * law instead of the heap one. A slice is an anonymous value struct — its
   * three words are function-local copies no call can change (the checker
   * refuses every carrier — fields, returns, captures — that could give the
   * words an alias) — so the only instructions that can touch the tracked
   * len word are rebinds of the view binding, and everything else (foreign
   * calls, indirect calls, allocations, other views' accesses) is
   * length-neutral for it. That is the counting law's sliceMode stance, and
   * the interval walk keeps it: a loop with ANY heap law in play (a snapshot
   * or build law the knowledge state carried in, or a heap condition
   * snapshot alongside the slice bound) stays under the heap rules, because
   * a foreign call could reach THAT receiver through an alias.
   */
  const sliceOnly = sliceRoots.size > 0 && sliceRoots.size === tracked.size;
  const sites: { instr: Extract<IrInstr, { k: "call" }>; chain: Frame; traceTop: Frame; list: IrInstr[]; pos: number }[] = [];
  /**
   * Slice check groups collected during the body walk: the len word read
   * through the trap branch, on a tracked slice root, matching the
   * lowering's check shape. The gate below decides by index interval.
   */
  const sliceSites: { list: IrInstr[]; start: number; end: number; idx: number; root: number; chain: Frame; traceTop: Frame; pos: number; map: Frame["map"] }[] = [];
  let unsafe = false;
  const bodyMap = buildMap(loop.body);
  const stack: IFrame[] = [
    { instrs: loop.body, i: 0, map: bodyMap, chain: entryTop, traceTop: { map: bodyMap, limit: Infinity, parent: entryTop } },
  ];
  drive: while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    if (fr.i >= fr.instrs.length) {
      stack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    if (instr.k === "call") {
      const bare = baseName(instr.func);
      // A slice access's read/write helper (or the explicit *Unchecked
      // hatch): element-wise, length-neutral on ANY receiver, so it never
      // threatens a heap law either. Admitted by exact base name — never
      // into a user function sharing the helper's name (that call is an
      // unknown foreign call and refuses the loop, the rename gate's own
      // guard).
      if (bare !== instr.func && elidable(bare)) {
        if (userFns.has(instr.func)) {
          unsafe = true;
          break drive;
        }
      } else if (!sliceOnly) {
        if (!SAFE_CALLS.has(bare) || instr.args.length < 1) {
          unsafe = true;
          break drive;
        }
        // The receiver gate sees through the pooled operand copy the
        // wide-match pool puts in the arm's dispatch block (multi-write
        // across arms; the dominating copy edge sits in the site's own list).
        const root = argFindRoot(instr.args[0]!, tracked, { counts, top: fr.traceTop }, fr.instrs, pos, fr.chain);
        if (root === undefined) {
          unsafe = true; // a safe read whose receiver is not tracked: foreign list, refuse the loop
          break drive;
        }
        if (elidable(instr.func) || SIMD_WINDOWS.has(baseNameSuffix(instr.func)) || SCALAR_MEM_HELPERS.has(baseNameSuffix(instr.func))) {
          if (instr.args.length >= 2) {
            sites.push({ instr, chain: fr.chain, traceTop: fr.traceTop, list: fr.instrs, pos });
          }
        }
      }
    } else if (
      !sliceOnly &&
      (instr.k === "callIndirect" ||
        instr.k === "allocClosure" ||
        instr.k === "allocDyn" ||
        instr.k === "allocStruct" ||
        instr.k === "allocEnum" ||
        instr.k === "concatN" ||
        instr.k === "storeField")
    ) {
      unsafe = true;
      break drive;
    } else if (
      (instr.k === "storeLocal" || instr.k === "declareLocal") &&
      tracked.has(instr.k === "storeLocal" ? instr.dst : instr.local)
    ) {
      unsafe = true; // rebinding a tracked receiver inside the loop
      break drive;
    } else if (
      sliceRoots.size > 0 &&
      (instr.k === "groupInit" || instr.k === "groupSet") &&
      tracesToAnyRoot(instr.dst, sliceRoots, { counts, top: fr.traceTop })
    ) {
      // A write into a view's words: the rebind spelling (`s = t[a..b]`
      // lowers to `groupInit` into the binding slot) or an in-place member
      // write. Either changes the len word every later check reads and the
      // condition re-derives its bound from — the one mutator the value
      // semantics leave a view, refused here exactly as the counting law's
      // sliceMode scan refuses it.
      unsafe = true;
      break drive;
    } else if (sliceRoots.size > 0 && isSliceLenRead(instr)) {
      // A slice check group's head: the len word read. When the receiver
      // traces to a tracked slice root and the following run matches the
      // lowering's check shape, this is a deletion candidate — the gate
      // below decides by the index's interval at the site.
      const recvNode = trace(instr.src, { counts, top: fr.traceTop }, undefined, undefined).node;
      if (sliceRoots.has(recvNode)) {
        const m = matchSliceCheckGroup(fr.instrs, pos, fr.map, fr.traceTop);
        if (m !== undefined) {
          sliceSites.push({ list: fr.instrs, start: pos, end: m.end, idx: m.idx, root: recvNode, chain: fr.chain, traceTop: fr.traceTop, pos, map: fr.map });
          // The matched group is the check itself (a length word read, pure
          // compares, the trap branch): skip its interior so the walk does
          // not read the trap call as a foreign call and refuse the loop.
          // The gate below deletes the whole run when the range proves; a
          // refused run stays in place untouched.
          fr.i = Math.max(fr.i, m.end + 1);
        }
      }
    }
    if (instr.k === "if") {
      const child: Frame = { map: fr.map, limit: pos, parent: fr.chain };
      stack.push(
        { instrs: instr.else, i: 0, map: buildMap(instr.else), chain: child, traceTop: { map: buildMap(instr.else), limit: Infinity, parent: fr.traceTop } },
        { instrs: instr.then, i: 0, map: buildMap(instr.then), chain: child, traceTop: { map: buildMap(instr.then), limit: Infinity, parent: fr.traceTop } },
      );
    } else if (instr.k === "while") {
      const child: Frame = { map: fr.map, limit: pos, parent: fr.chain };
      // The nested loop's own induction law rides the chain here: the sites
      // the walk collects inside a nested body resolve their indexes
      // against the enclosing inductions (the outer's via entryTop's
      // loopInfo, the nested one via this node's). The recognition is the
      // main walk's own call, unchanged.
      let rec = recognizeInduction(instr, fr.instrs, pos, child, counts, fn);
      if (rec === undefined) rec = recognizeZip(instr, fr.instrs, pos, child, counts);
      child.loopInfo = rec;
      stack.push(
        { instrs: instr.body, i: 0, map: buildMap(instr.body), chain: child, traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop } },
        { instrs: instr.condInstrs, i: 0, map: buildMap(instr.condInstrs), chain: child, traceTop: { map: buildMap(instr.condInstrs), limit: Infinity, parent: fr.traceTop } },
      );
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (the fallback pushed deepest).
      const child: Frame = { map: fr.map, limit: pos, parent: fr.chain };
      const armFrame = (body: IrInstr[]) => ({
        instrs: body,
        i: 0,
        map: buildMap(body),
        chain: child,
        traceTop: { map: buildMap(body), limit: Infinity, parent: fr.traceTop },
      });
      stack.push(armFrame(instr.fallback));
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push(armFrame(instr.cases[ci]!.body));
    } else if (instr.k === "blockScope") {
      const child: Frame = { map: fr.map, limit: pos, parent: fr.chain };
      stack.push({ instrs: instr.body, i: 0, map: buildMap(instr.body), chain: child, traceTop: { map: buildMap(instr.body), limit: Infinity, parent: fr.traceTop } });
    }
  }
  if (unsafe) {
    return;
  }

  // -- rename gate, per site. -------------------------------------------------
  for (const site of sites) {
    if (site.instr.func.includes("_unchecked")) continue; // already renamed (a nested loop's own pass ran first)
    const unchecked = `${site.instr.func}_unchecked`;
    if (userFns.has(unchecked)) continue;
    const root = argFindRoot(site.instr.args[0]!, tracked, { counts, top: site.traceTop }, site.list, site.pos, site.chain);
    if (root === undefined) continue;
    const len = knowledge.lens.get(root);
    if (len === undefined) continue;
    // A SIMD window needs its whole width inside the receiver: the gate
    // below compares `len - idx.hi >= width` instead of `>= 1`. The zip
    // law's structural min has no window reasoning, so window sites there
    // keep their checks.
    const windowWidth = simdWindowWidth(site.instr.func);
    // The zip law's gate: every body entry observed k <= min(La, Lb) - 1 and
    // either bound's own length is >= that min, so a PRE-STEP site whose
    // index is exactly the counter reads inside its receiver. Post-step
    // sites observe k <= min, which is not <= Lr - 1 in general — they keep
    // their checks (the trap twin pins it). See recognizeZip's comment.
    if (rec.zipMin !== undefined) {
      if (windowWidth !== undefined) continue;
      const usePath = pathFromNode(site.chain, site.pos, rec.bodyNode);
      if (usePath === undefined) continue; // site outside the zip loop's body
      if (lexLess(rec.stepPath, usePath)) continue; // the step may have run: keep the check
      if (!argTracesTo(site.instr.args[1]!, rec.local, { counts, top: site.traceTop }, site.list, site.pos, site.chain)) continue;
      if (
        len.form.atoms.size !== 1 ||
        len.form.const !== 0 ||
        len.buildStart !== undefined ||
        ![...len.form.atoms.keys()].some((a) => rec.zipMin!.includes(a) && len.form.atoms.get(a) === 1)
      ) {
        continue;
      }
      if (fIsConst(rec.entryLo) && factsRangeVeto(facts, fn, site.instr, rec.entryLo.const)) continue;
      site.instr.func = unchecked;
      site.instr.elided = true;
      continue;
    }
    // The index entry sees through the pooled operand copy (multi-write
    // across arms) to the slot resolveLocal can interpret; the resolver's
    // own rules are unchanged from there. The direct-row spelling names an
    // induction's carrier row itself (multi-write: init + step) — the row
    // is its own entry, valid at this site exactly when the site precedes
    // the step write (a post-step site observes the next iteration's
    // value, which no interval law here describes).
    let idxEntry = resolveEntry(site.instr.args[1]!, counts, site.list, site.pos, site.chain);
    if (idxEntry === undefined) {
      let directInd: InductionInfo | undefined;
      for (let f: Frame | undefined = site.chain; f !== undefined; f = f.parent) {
        if (f.loopInfo !== undefined && f.loopInfo.local === site.instr.args[1]!) {
          directInd = f.loopInfo;
          break;
        }
      }
      if (directInd === undefined) continue;
      const usePath = pathFromNode(site.chain, site.pos, directInd.bodyNode);
      if (usePath === undefined || !lexLess(usePath, directInd.stepPath)) continue;
      idxEntry = site.instr.args[1]!;
    }
    const idx = resolveLocal(idxEntry, { counts, top: site.chain, producers: site.traceTop, sitePos: site.pos }, 0);
    if (idx === undefined) continue;
    // Lower gate: the index is a numeric constant >= 0 (never negative).
    if (!fIsConst(idx.lo) || idx.lo.const < 0 || Math.abs(idx.lo.const) >= FORM_CONST_LIMIT) continue;
    // Upper gate: length - index-high folds to a positive numeric constant
    // (with the build law's start slack — see the section comment). A SIMD
    // window raises the bar to the window's width: the whole window must fit
    // under the length at every body point (`idx.hi + width <= len`), so the
    // slack grows by width - 1.
    const diff = fSub(normalizeLenForm(len.form, knowledge), normalizeLenForm(idx.hi, knowledge));
    if (!fIsConst(diff)) continue;
    const width = windowWidth ?? 1;
    const slack = Math.max(width, (len.buildStart ?? 0) + width);
    if (diff.const < slack || Math.abs(diff.const) >= FORM_CONST_LIMIT) continue;
    if (factsRangeVeto(facts, fn, site.instr, idx.lo.const)) continue;
    site.instr.func = unchecked;
    site.instr.elided = true;
  }

  // -- slice gate, per collected check group, then the shared deletion -------
  //    fixpoint. A slice access lowers to the inline check group plus an
  //    already-unchecked helper, so elision DELETES the group rather than
  //    renaming a call. The gate is the call sites' own: the index interval
  //    at the site (the pre-step law is inside it — a site the step may
  //    have run before observes the induction shifted by one step, whose
  //    high endpoint reaches the len word itself and folds the slack to 0)
  //    must stay inside [0, len): a numeric non-negative low, and the len
  //    word form minus the index high folding to a numeric constant >= 1.
  //    The len form is the condition's own groupGet atom — the exact word
  //    the group's trap reads, because the site's receiver traces to the
  //    same view binding and the body walk refused every rebind of it.
  const sliceGated: { list: IrInstr[]; start: number; end: number; map: Frame["map"]; top: Frame }[] = [];
  for (const site of sliceSites) {
    const len = knowledge.lens.get(site.root);
    if (len === undefined) continue;
    const idx = resolveLocal(site.idx, { counts, top: site.chain, producers: site.traceTop, sitePos: site.pos }, 0);
    if (idx === undefined) continue;
    // Lower gate: the index is a numeric constant >= 0 (never negative) —
    // an offset whose interval dips below zero (the counter minus one at
    // the first iteration) keeps its check.
    if (!fIsConst(idx.lo) || idx.lo.const < 0 || Math.abs(idx.lo.const) >= FORM_CONST_LIMIT) continue;
    const diff = fSub(len.form, idx.hi);
    if (!fIsConst(diff) || diff.const < 1 || Math.abs(diff.const) >= FORM_CONST_LIMIT) continue;
    sliceGated.push({ list: site.list, start: site.start, end: site.end, map: site.map, top: site.traceTop });
  }
  if (sliceGated.length > 0) {
    deleteSliceRuns(loop, sliceGated, (lhs, top) => {
      // The GVN-shared negative compare names the induction's own test:
      // its producer chases to `lt(induction-value, 0)`, false at every
      // body point of a unit-or-more-step ASCENDING induction whose start
      // is a numeric constant >= 0 — exactly the values the deleted
      // check's own interval gate certifies for the counter. Any other
      // shape (a descending walk's post-step low, a symbolic start) keeps
      // the check this round.
      if (!tracesTo(lhs, rec.local, { counts, top })) return false;
      if (rec.step < 1) return false;
      return fIsConst(rec.entryLo) && rec.entryLo.const >= 0;
    });
  }
}
