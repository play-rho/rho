/**
 * Loop unswitching — hoist a loop-invariant branch out of its loop by
 * emitting two specialized copies of the loop, one per arm:
 *
 *   while k < n { ...; if c { A } else { B }; ...; k += 1 }
 *     ==>  <c's computation, hoisted before the loop>
 *          if c { while k < n { ...; A; ...; k += 1 } }
 *          else { while k < n { ...; B; ...; k += 1 } }
 *
 * A body that tests `c` every iteration pays the test N times for an answer
 * that was available before the loop; the rewrite evaluates it once. The
 * transform is the branch-level cousin of `hoistInvariantAccess` (which
 * hoists loop-invariant operand loads) and sits in the same window of the
 * pipeline — before rc-insert, next to the counting-loop unrolls — so the
 * duplicated bodies are ordinary code to rc-insert, and the hoist,
 * strength-reduction and coalescing passes annotate and fold each copy
 * independently afterwards.
 *
 * THE INVARIANCE LAW. The candidate is one top-level `if` of the loop body
 * whose condition local is loop-invariant: no instruction anywhere in the
 * loop (condition instrs included — they re-run before every iteration) at
 * any nesting depth writes it. There are no phis in this IR; a value is a
 * local slot, so "the condition cannot change across iterations" is exactly
 * "the slot has no writer in the loop". Two shapes cover the lowering's
 * output:
 *
 *  - LEAF: the `if` reads the invariant local directly (a bare `if mode`
 *    lowers to `if cond=mode` with no copy — evalToTemp returns the slot).
 *    The hoisted branch tests the same local; nothing moves.
 *  - CHAIN: the condition temp is produced inside the body, flat, before
 *    the `if`, by a pure scalar chain — consts, plain and borrowed loads of
 *    invariant leaves, trap-free binops and unops, casts and bit
 *    reinterpretations. The chain is cloned once before the loop (into the
 *    original chain temps, which the deletion below leaves write-once) and
 *    deleted from both copies; the hoisted `if` reads the chain's final
 *    temp. Every leaf is non-heap and written nowhere in the loop, so the
 *    cloned chain computes the loop-entry value — the value every
 *    iteration's original chain computed. A leaf that IS written in the
 *    loop, a heap leaf (a call in the chain — no purity machinery is
 *    borrowed here: a call is not pure), a field/payload/tag read (its
 *    memory could be re-stored per iteration through any alias) and any
 *    multi-write temp refuse the candidate.
 *
 * The chain's trap law is its own gate: a hoisted instruction runs even for
 * a trip-0 loop, where the original never ran it, so the chain admits only
 * never-trapping operations. Integer division and remainder refuse outright
 * (zero divisor, MIN / -1); float division never traps and is admitted;
 * add/sub/mul admit unless they carry the debug build's overflow-check
 * stamp (`isOverflowCheckedBinop` — hoisting it would run the check outside
 * the loop and move a trap the debug build owed to the loop's own
 * execution). Cloned chain instructions run at most once more than the
 * original chain did, and they are side-effect-free, so the run stays
 * observation-free.
 *
 * THE READER LAW (chain mode only). A deleted chain temp must have no
 * reader left behind: every read of each chain temp — the condition temp
 * included — across the whole loop subtree must belong to a chain
 * instruction or to the candidate `if` itself. Anything else reading the
 * temp (a sibling arm, a nested loop, the step) refuses the candidate.
 * Leaf mode deletes nothing but the `if`, so it needs no reader law.
 *
 * THE TRIP LAW. Unswitching costs one loop-header test more per loop ENTRY
 * and wins one branch test less per ITERATION, so a loop that runs at most
 * one iteration in the dominant case pays for the copy and keeps nothing.
 * The only static trip evidence this IR offers is the counting shape the
 * unroll passes already gate on, and it is demanded in full: condition
 * exactly `k < n` over plain loads (either spelling — local bound or inline
 * literal), the counter's init an exact constant written before the loop,
 * the step exactly +1 in the body's last position, the bound a
 * compile-time constant whose single write precedes the loop (the same
 * write-once chase `unroll.ts`'s full unroll runs, ancestor chain
 * included), and `bound - start >= 2`. A runtime bound cannot prove its
 * dominant trip and refuses — the pass would grow every such loop on
 * speculation. No upper trip cap: the rewrite doubles the body once, not
 * per trip.
 *
 * THE SIZE BUDGET. The body doubles; a huge body doubles its icache
 * footprint to save a predicted-taken branch. The budget counts the whole
 * body subtree (every instruction at every depth — the arms, the step and
 * any nested containers all duplicate) and refuses below MIN_BODY (the
 * unroll floor: a trivial body has nothing to amortize) and above
 * MAX_BODY. At most MAX_UNSWITCHES_PER_FUNC loops unswitch per function,
 * the unroll passes' module-bytes guard.
 *
 * CORRECTNESS OF THE DUPLICATION. Each copy executes exactly the taken
 * arm's operations in the original order — the arm is deep-cloned into the
 * body at the `if`'s position, and the other arm exists only inside the
 * copy whose hoisted guard never lets it enter. Bit-identical results and
 * trap parity are then structural: the taken arm's traps (bounds records,
 * division faults, debug overflow checks) run at the same points on the
 * same values; the untaken arm's traps never executed before and have no
 * execution to run in after. `break`/`continue` inside an arm target the
 * nearest enclosing loop, which in each copy is that copy's own `while` —
 * the same loop the original targeted. Exit state is exact: the condition
 * and the step are unchanged, so `k` leaves at the same value whatever the
 * guard. Bounds proofs renamed before this pass ride along (every `k` each
 * copy observes lies in the original interval — the same interval, in
 * fact), and the balance verifier re-checks the whole module after the
 * duplication, like after every pass.
 *
 * COPIES ARE DISJOINT. Every instruction of both copies is a deep clone
 * (array fields and nested control fresh per copy) — a shared `args` array
 * or a shared arm list would make a later pass's rewrite of one copy
 * rewrite the other, the aliasing `unroll.ts`'s clone comment warns about,
 * generalized to nested bodies. The condition temps and the step's temp
 * chain stay SHARED slots (write-before-read scratch, one writer per copy
 * per iteration — the same law that lets the unroll's verbatim tail reuse
 * the original's slots). Stamped debug/coverage sites clone with their
 * instructions; the copies are mutually exclusive, so each source statement
 * still executes — and still counts — exactly once per iteration.
 *
 * THE FRESH-ROW LAW. The sharing above is for write-before-read SCRATCH
 * only. Every HEAP row the loop body declares (`declareLocal` inside the
 * body or the condition instrs — a binding like the accumulated `out`, an
 * inner loop's homed carrier) is remapped to a fresh row per copy: the
 * copies are SIBLING SCOPES at rc-insert's walk, and a scope's row is
 * homed in the frame that was current at its declare — the lowerer never
 * declares one row in two sibling scopes, and nothing downstream may
 * assume it. rc-insert's frame-end drops release each iteration's value
 * through the row's home frame; with the row shared, the FIRST copy's walk
 * homes it and the second copy's declare finds the slot already homed, so
 * the second copy's loop frame never lists the row and its per-iteration
 * release is lost — one leaked object per iteration of the second copy
 * (the fresh-row cure's own regression pin holds live == 0). The copies
 * stay semantically exact under the remap: a body-declared row's value
 * never escapes the iteration (the loop-carried state rides the rows
 * declared BEFORE the loop, which the remap never touches), so the two
 * copies' rows are independently owned storage for mutually exclusive
 * executions. The rows' table entries clone verbatim (type, heap-ness and
 * a loop-header carrier's `carrierOf` annotation included — the annotation
 * names the carried user binding, which the remap does not touch, and the
 * RC pass's overwrite law treats both copies' carriers as one chain whose
 * mutually exclusive halves hold null when not executing). Scalar rows
 * keep the shared-slot law: no RC traffic rides them, and each copy writes
 * before it reads.
 *
 * Deterministic like every pass: same IR in, same IR out.
 */

import { IrFunc, IrInstr, IrModule, isOverflowCheckedBinop } from "./ir.js";
import { collectWrites, readCount, writerOf, walkInstrs } from "./irwalk.js";

/** Numeric headroom for every constant that enters the trip arithmetic. */
const NUM_LIMIT = 1 << 30;

/** Smallest whole-body subtree (in instructions) worth doubling. */
const MIN_BODY = 4;

/** Largest whole-body subtree the rewrite duplicates (the size budget). */
const MAX_BODY = 96;

/** Most loops one function may unswitch (module-bytes guard). */
const MAX_UNSWITCHES_PER_FUNC = 8;

/**
 * Binops that can never trap and carry no build-dependent check: the
 * comparisons, the bitwise/shift family and the float min/max/sign ops.
 * Everything else is decided per-op in `chainableBinop`.
 */
const TRAP_FREE_BINOPS: ReadonlySet<string> = new Set([
  "eq",
  "ne",
  "lt",
  "le",
  "gt",
  "ge",
  "lt_u",
  "le_u",
  "gt_u",
  "ge_u",
  "and",
  "or",
  "xor",
  "shl",
  "shr_s",
  "shr_u",
  "fmin",
  "fmax",
  "copysign",
]);

/**
 * The hoistable chain operations: pure scalar computation whose every
 * member is side-effect-free and never traps, in release and debug builds
 * alike (the add/sub/mul case defers to the overflow-check stamp). A call
 * is not here on purpose — no purity machinery is borrowed; the candidate
 * refuses instead.
 */
function chainableInstr(instr: IrInstr): boolean {
  switch (instr.k) {
    case "const":
    case "loadLocal":
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
      return true;
    case "binop":
      return chainableBinop(instr);
    default:
      return false;
  }
}

function chainableBinop(instr: Extract<IrInstr, { k: "binop" }>): boolean {
  if (TRAP_FREE_BINOPS.has(instr.op)) return true;
  if (instr.op === "add" || instr.op === "sub" || instr.op === "mul") {
    // A debug build stamps source-level + - * with their site so the
    // emitter can wrap them in overflow checks; hoisting the stamped site
    // would move when (and whether) the check runs.
    return !isOverflowCheckedBinop(instr);
  }
  if (instr.op === "div") {
    // Float division never traps; integer division does (zero divisor,
    // MIN / -1) and the trap record must stay at its per-iteration site.
    return instr.wasm === "f32" || instr.wasm === "f64";
  }
  // rem / udiv / urem trap on integer widths; the SIMD ops compute v128
  // values no branch condition ever reads.
  return false;
}

/** The operand locals a chain instruction reads (in read order). */
function chainOperands(instr: IrInstr): number[] {
  switch (instr.k) {
    case "binop":
      return [instr.lhs, instr.rhs];
    case "loadLocal":
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
      return [instr.src];
    default:
      return [];
  }
}

/** How many of a chain instruction's operand slots read `local`. */
function chainReadsOf(instr: IrInstr, local: number): number {
  let n = 0;
  for (const op of chainOperands(instr)) if (op === local) n++;
  return n;
}

/**
 * Local-row fields per FLAT instruction kind: the fields that name local
 * slots and remap through the fresh-row map. A kind with an explicit case
 * in `deepCloneInstr` can still carry a flat row field here (`concatN.dst`
 * — the case only covers the `pieces` list); every WRITER field must ride
 * this table or an explicit case, or the clone writes the shared original
 * row while its readers consume the fresh twin uninitialized. Kinds absent
 * here either carry no local operand (`brk`, `continue`, `leaveBlock`,
 * `unreachable`) or are the nested containers with explicit cases in
 * `deepCloneInstr`. Immediate fields that NAME a slot number but not a
 * local row — `loadPayload.slot` (the member slot), `groupGet.member` /
 * `dstMember`, `groupSet.member`, `enumInit.tag`, `simdReplaceLane.lane`,
 * `switch.base` (the tag constant) — stay untouched, the same split the
 * inliner's wholesale remap draws.
 */
const ROW_FIELDS: Readonly<Record<string, readonly string[]>> = {
  const: ["dst"],
  loadStaticString: ["dst"],
  constAddr: ["dst"],
  concatN: ["dst"],
  loadLocal: ["dst", "src"],
  storeLocal: ["dst", "src"],
  dup: ["dst", "src"],
  dupReg: ["reg"],
  binop: ["dst", "lhs", "rhs"],
  unop: ["dst", "src"],
  simdSplat: ["dst", "src"],
  simdExtractLane: ["dst", "src"],
  simdReplaceLane: ["dst", "src", "value"],
  simdBitSelect: ["dst", "a", "b", "mask"],
  simdShuffle: ["dst", "a", "b"],
  convert: ["dst", "src"],
  reinterpret: ["dst", "src"],
  convertInt: ["dst", "src"],
  enumTag: ["dst", "local"],
  loadField: ["dst", "local"],
  loadPayload: ["dst", "local"],
  storeField: ["local", "src"],
  drop: ["local"],
  dropField: ["local"],
  declareLocal: ["local", "init"],
  closureKeepAlive: ["src"],
  groupGet: ["dst", "src"],
  groupSet: ["dst", "src"],
  loadPacked: ["dst", "addr"],
  storePacked: ["addr", "src"],
  allocStruct: ["dst"],
  allocEnum: ["dst"],
  enumInit: ["dst"],
  allocClosure: ["dst"],
  allocDyn: ["dst"],
  groupInit: ["dst"],
};

/**
 * A clone of one IR instruction with every ARRAY field freshly copied and
 * every nested control body recursively cloned — the disjoint-copies law.
 * A shallow clone shares `args` / arm lists / nested loop bodies between
 * the two specialized copies, and the first pass that rewrites a field of
 * one copy's instruction would then rewrite the other's.
 *
 * `map` (the fresh-row remap, undefined for the row-sharing clones) shifts
 * every local-row field through the map: the flat kinds' listed fields, the
 * call/callIndirect argument lists, the aggregate payloads' source slots,
 * and the nested containers' bodies recursively. An optional field (`call.dst`,
 * `return.src`, `declareLocal.init`) remaps only when present — the numeric
 * guard keeps the absent case untouched.
 */
function deepCloneInstr(instr: IrInstr, map?: ReadonlyMap<number, number>): IrInstr {
  const out = { ...instr } as IrInstr;
  if (map !== undefined) {
    const fields = ROW_FIELDS[out.k];
    if (fields !== undefined) {
      const record = out as unknown as Record<string, unknown>;
      for (const f of fields) {
        const v = record[f];
        if (typeof v === "number") record[f] = map.get(v) ?? v;
      }
    }
  }
  if (out.k === "call") {
    out.args = out.args.map((a) => (map !== undefined ? (map.get(a) ?? a) : a));
    if (map !== undefined && out.dst !== undefined) out.dst = map.get(out.dst) ?? out.dst;
    if (out.argConv !== undefined) out.argConv = [...out.argConv];
    if (out.resultBorrowsArg !== undefined) out.resultBorrowsArg = [...out.resultBorrowsArg];
    // The fn-typed extern positions' funcref-table slots: an array field like
    // any other under the disjoint-copies law (the elements are table slots,
    // not local rows — copied verbatim, never remapped).
    if (out.fnSlots !== undefined) out.fnSlots = [...out.fnSlots];
  } else if (out.k === "callIndirect") {
    out.args = out.args.map((a) => (map !== undefined ? (map.get(a) ?? a) : a));
    if (map !== undefined) {
      out.callee = map.get(out.callee) ?? out.callee;
      out.slot = map.get(out.slot) ?? out.slot;
      if (out.dst !== undefined) out.dst = map.get(out.dst) ?? out.dst;
    }
  } else if (out.k === "concatN") {
    out.pieces = out.pieces.map((p) => (map !== undefined ? (map.get(p) ?? p) : p));
  } else if (out.k === "allocStruct") {
    out.fields = out.fields.map((f) => ({
      ...f,
      ...(map !== undefined ? { src: map.get(f.src) ?? f.src } : {}),
    }));
  } else if (out.k === "allocEnum") {
    out.payloads = out.payloads.map((p) => ({
      ...p,
      ...(map !== undefined ? { src: map.get(p.src) ?? p.src } : {}),
    }));
  } else if (out.k === "enumInit") {
    out.payloads = out.payloads.map((p) => ({
      ...p,
      ...(map !== undefined ? { src: map.get(p.src) ?? p.src } : {}),
    }));
  } else if (out.k === "allocClosure") {
    out.captures = out.captures.map((c) => ({
      ...c,
      ...(map !== undefined ? { src: map.get(c.src) ?? c.src } : {}),
    }));
  } else if (out.k === "allocDyn") {
    if (map !== undefined) out.payload = map.get(out.payload) ?? out.payload;
  } else if (out.k === "groupInit") {
    out.fields = out.fields.map((f) => ({
      ...f,
      ...(map !== undefined ? { src: map.get(f.src) ?? f.src } : {}),
    }));
  } else if (out.k === "if") {
    out.then = out.then.map((i) => deepCloneInstr(i, map));
    out.else = out.else.map((i) => deepCloneInstr(i, map));
  } else if (out.k === "switch") {
    out.cases = out.cases.map((c) => ({ body: c.body.map((i) => deepCloneInstr(i, map)) }));
    out.fallback = out.fallback.map((i) => deepCloneInstr(i, map));
  } else if (out.k === "while") {
    out.condInstrs = out.condInstrs.map((i) => deepCloneInstr(i, map));
    out.body = out.body.map((i) => deepCloneInstr(i, map));
  } else if (out.k === "blockScope") {
    out.body = out.body.map((i) => deepCloneInstr(i, map));
  } else if (out.k === "return") {
    if (map !== undefined && out.src !== undefined) out.src = map.get(out.src) ?? out.src;
  }
  return out;
}

/**
 * The heap rows the given instruction lists declare, in first-mention order
 * (deterministic body order). Scalar rows stay off the list — they carry no
 * RC traffic and keep the shared-slot law — and a row with no table entry
 * (defensive; every declare names a minted row) is skipped.
 */
function declaredHeapRows(fn: IrFunc, lists: IrInstr[][]): number[] {
  const rows: number[] = [];
  const seen = new Set<number>();
  for (const list of lists) {
    walkInstrs(list, (instr) => {
      if (instr.k !== "declareLocal") return;
      if (seen.has(instr.local)) return;
      const desc = fn.locals[instr.local];
      if (desc === undefined || !desc.heap) return;
      seen.add(instr.local);
      rows.push(instr.local);
    });
  }
  return rows;
}

/**
 * One fresh table row per listed row, mapped old -> new: the clone keeps the
 * row's type/heap facts verbatim (a loop-header carrier's `carrierOf`
 * annotation included — it names the carried user binding, which the remap
 * never touches), drops any parameter marking, and suffixes the debug name
 * so a dump names the copy. The rows append in listed order, so repeated
 * mints across candidates stay deterministic.
 */
function mintRowCopies(fn: IrFunc, rows: number[], suffix: string): Map<number, number> {
  const map = new Map<number, number>();
  for (const row of rows) {
    const from = fn.locals[row]!;
    const index = fn.locals.length;
    fn.locals.push({
      ...from,
      index,
      isParam: false,
      ...(from.name !== undefined ? { name: `${from.name}${suffix}` } : {}),
    });
    map.set(row, index);
  }
  return map;
}

/** Every instruction in the given list and every nested body: the budget's unit. */
function subtreeSize(instrs: IrInstr[]): number {
  let n = 0;
  walkInstrs(instrs, () => {
    n++;
  });
  return n;
}

/** Writes of one local across the given instructions, nested flow included. */
function writeCountIn(instrs: IrInstr[], target: number): number {
  let n = 0;
  walkInstrs(instrs, (instr) => {
    if (writerOf(instr) === target) n++;
  });
  return n;
}

export function unswitchInvariantLoops(module: IrModule): void {
  for (const fn of module.funcs) {
    rewriteFunc(fn);
  }
}

/** One qualifying candidate: the `if` node, its condition local, and the hoisted chain. */
interface Candidate {
  /** The candidate `if` node itself (located by identity at build time —
   * an inner rewrite applied first can shift body positions, never identities). */
  ifNode: Extract<IrInstr, { k: "if" }>;
  cond: number;
  /** Chain instructions in body order (empty in leaf mode). */
  chain: IrInstr[];
}

function rewriteFunc(fn: IrFunc): void {
  const counts: number[] = [];
  walkInstrs(fn.body, (instr) => {
    const dst = writerOf(instr);
    if (dst !== undefined) counts[dst] = (counts[dst] ?? 0) + 1;
  });
  const producerOf = new Map<number, { instr: IrInstr; list: IrInstr[] }>();
  walkInstrs(fn.body, (instr, list) => {
    const dst = writerOf(instr);
    if (dst !== undefined && counts[dst] === 1) producerOf.set(dst, { instr, list });
  });

  /** Chase write-once copies to a local: does `local` hold `target`'s value? */
  const tracesTo = (local: number, target: number): boolean => {
    let node = local;
    for (let s = 0; s <= counts.length; s++) {
      if (node === target) return true;
      const hit = counts[node] === 1 ? producerOf.get(node) : undefined;
      if (hit === undefined) return false;
      const ins = hit.instr;
      if (ins.k === "loadLocal") node = ins.src;
      else if (ins.k === "declareLocal" && ins.init !== undefined) node = ins.init;
      else if (ins.k === "storeLocal") node = ins.src;
      else return false;
    }
    return false;
  };

  /** Chase write-once copies to an i32 constant. */
  const constOf = (local: number): number | undefined => {
    let node = local;
    for (let s = 0; s <= counts.length; s++) {
      const hit = counts[node] === 1 ? producerOf.get(node)?.instr : undefined;
      if (hit?.k === "const" && hit.wasm === "i32") {
        const v = Number(hit.value);
        return Number.isInteger(v) ? v : undefined;
      }
      if (hit?.k === "loadLocal") node = hit.src;
      else if (hit?.k === "declareLocal" && hit.init !== undefined) node = hit.init;
      else if (hit?.k === "storeLocal") node = hit.src;
      else return undefined;
    }
    return undefined;
  };

  // Position maps for the bound proof's identity lookups, one per consulted
  // list, built on first use and shared by every candidate this function's
  // gates judge (the map lives for this pass run's collection walk only —
  // the rewrites splice lists when the jobs apply, and no query runs after
  // that). `indexOf` by identity answered the same value per candidate and
  // rescanned the whole list per accepted candidate to get it.
  const listPositions = new Map<IrInstr[], Map<IrInstr, number>>();
  const positionOf = (list: IrInstr[], instr: IrInstr): number => {
    let positions = listPositions.get(list);
    if (positions === undefined) {
      positions = new Map<IrInstr, number>();
      for (let i = 0; i < list.length; i++) {
        if (!positions.has(list[i]!)) positions.set(list[i]!, i);
      }
      listPositions.set(list, positions);
    }
    return positions.get(instr) ?? -1;
  };

  /**
   * Does `producer`'s write of its local execute before `loop` (which sits
   * at `loopPos` in `list`)? The ancestor-chain walk `unroll.ts` runs for
   * the same proof: a write in the loop's own list precedes it iff its
   * index is smaller; a write in an ancestor list precedes it iff its index
   * is smaller than the container position the chain descends through;
   * anywhere else — never. With the write-once law (`counts === 1`) this
   * makes the constant dominant at loop entry: no other write exists at any
   * depth, and the single write is on every path to the loop.
   */
  const writePrecedesLoop = (
    producer: { instr: IrInstr; list: IrInstr[] },
    list: IrInstr[],
    loopPos: number,
    path: { list: IrInstr[]; containerIndex: number }[],
  ): boolean => {
    let levelList: IrInstr[] = list;
    let levelPos = loopPos;
    for (let t = path.length - 1; ; t--) {
      if (producer.list === levelList) {
        const w = positionOf(levelList, producer.instr);
        return w >= 0 && w < levelPos;
      }
      if (t < 0) return false;
      const entry = path[t]!;
      levelList = entry.list;
      levelPos = entry.containerIndex;
    }
  };

  type Job = { depth: number; pos: number; list: IrInstr[]; build: () => IrInstr[] };
  const jobs: Job[] = [];
  let unswitched = 0;

  const visitLoop = (
    loop: Extract<IrInstr, { k: "while" }>,
    list: IrInstr[],
    loopPos: number,
    depth: number,
  ) => {
    if (unswitched >= MAX_UNSWITCHES_PER_FUNC) return;

    // -- condition shape: exactly `k < bound` over plain loads. Three
    //    spellings occur at this pipeline position (the coalescing pass
    //    folds the copies later, not before): the lowerer's two raw forms —
    //    [loadLocal k, loadLocal bound, lt] and [loadLocal k, const bound,
    //    lt] — and the folded one-operand form [const bound, lt k] the
    //    unroll gates spell for the post-coalesce world.
    const condInstrs = loop.condInstrs;
    let k: number | undefined;
    let boundLocal: number | undefined;
    let boundConst: number | undefined;
    if (
      condInstrs.length === 3 &&
      condInstrs[0]!.k === "loadLocal" &&
      condInstrs[1]!.k === "loadLocal" &&
      condInstrs[2]!.k === "binop" &&
      condInstrs[2]!.op === "lt" &&
      condInstrs[2]!.wasm === "i32" &&
      condInstrs[2]!.lhs === condInstrs[0]!.dst &&
      condInstrs[2]!.rhs === condInstrs[1]!.dst
    ) {
      k = condInstrs[0]!.src;
      boundLocal = condInstrs[1]!.src;
    } else if (
      condInstrs.length === 3 &&
      condInstrs[0]!.k === "loadLocal" &&
      condInstrs[1]!.k === "const" &&
      condInstrs[1]!.wasm === "i32" &&
      condInstrs[2]!.k === "binop" &&
      condInstrs[2]!.op === "lt" &&
      condInstrs[2]!.wasm === "i32" &&
      condInstrs[2]!.lhs === condInstrs[0]!.dst &&
      condInstrs[2]!.rhs === condInstrs[1]!.dst
    ) {
      const v = Number(condInstrs[1]!.value);
      const candidate = condInstrs[0]!.src;
      if (
        Number.isInteger(v) &&
        fn.locals[candidate] !== undefined &&
        !fn.locals[candidate]!.heap &&
        fn.locals[candidate]!.wasm === "i32"
      ) {
        k = candidate;
        boundConst = v;
      }
    } else if (
      condInstrs.length === 2 &&
      condInstrs[0]!.k === "const" &&
      condInstrs[0]!.wasm === "i32" &&
      condInstrs[1]!.k === "binop" &&
      condInstrs[1]!.op === "lt" &&
      condInstrs[1]!.wasm === "i32"
    ) {
      const candidate = condInstrs[1]!.lhs;
      const v = Number(condInstrs[0]!.value);
      if (
        fn.locals[candidate] !== undefined &&
        !fn.locals[candidate]!.heap &&
        fn.locals[candidate]!.wasm === "i32" &&
        Number.isInteger(v)
      ) {
        k = candidate;
        boundConst = v;
      }
    } else if (
      condInstrs.length === 1 &&
      condInstrs[0]!.k === "binop" &&
      condInstrs[0]!.op === "lt" &&
      condInstrs[0]!.wasm === "i32"
    ) {
      // The legalized spelling: one instruction, the counter and the bound
      // as carrier-slot operands — the structured-SSA legalization spells
      // the condition without load rows (the coalescer folds them away),
      // so the counter is the lt's left slot and the bound its right one;
      // the init scan and the trip law below read the same rows the other
      // spellings name.
      const bin = condInstrs[0]!;
      const candidate = bin.lhs;
      if (
        fn.locals[candidate] !== undefined &&
        !fn.locals[candidate]!.heap &&
        fn.locals[candidate]!.wasm === "i32"
      ) {
        k = candidate;
        boundLocal = bin.rhs;
      }
    }
    if (k === undefined) return;
    if (boundLocal !== undefined) {
      if (boundLocal === k) return;
      if (fn.locals[boundLocal] === undefined || fn.locals[boundLocal]!.heap || fn.locals[boundLocal]!.wasm !== "i32") return;
    }
    const body = loop.body;

    // -- the counter: init an exact numeric constant, written before the ----
    //    loop. The backward scan and the container refusal are the unroll
    //    passes' hazard law: a nested `k = ...` between the init and the
    //    loop disproves the assumed start, so any container that can touch
    //    `k` rejects the shape outright.
    let start: number | undefined;
    for (let p = loopPos - 1; p >= 0; p--) {
      const ins = list[p]!;
      if (ins.k === "if" || ins.k === "while" || ins.k === "switch" || ins.k === "blockScope") {
        const nested = new Set<number>();
        collectWrites([ins], nested);
        if (nested.has(k)) return;
        continue;
      }
      if (writerOf(ins) !== k) continue;
      if (ins.k === "const" && ins.wasm === "i32") {
        const v = Number(ins.value);
        if (Number.isInteger(v)) start = v;
      } else {
        const val = ins.k === "declareLocal" ? ins.init : ins.k === "storeLocal" ? ins.src : undefined;
        if (val !== undefined) start = constOf(val);
      }
      break;
    }
    if (start === undefined || Math.abs(start) >= NUM_LIMIT) return;

    // -- the step: exactly +1, in the body's trailing flat run. This is -----
    //    what makes `bound - start` a floor on the iteration count — the
    //    trip law's evidence (a `continue` skipping the step only adds
    //    iterations; the gate stays conservative). Two spellings: the
    //    lowerer's storeLocal-of-a-step-temp, and the legalized form's
    //    direct write — a binop add whose dst is the counter's carrier row
    //    itself (the structured-SSA legalization spells the step without a
    //    temp, and the arm join's own carrier store-back may follow it).
    //    Either way the step must be the body's only write of the counter,
    //    sit after the last container (it runs once per iteration, whole),
    //    and add a constant 1 to the counter.
    let kWrites = 0;
    let stepPos = -1;
    let stepBin: Extract<IrInstr, { k: "binop" }> | undefined;
    for (let p = 0; p < body.length; p++) {
      const ins = body[p]!;
      const w = writerOf(ins);
      if (w !== k) continue;
      if (ins.k === "storeLocal") {
        kWrites++;
        stepPos = p;
        const bin = counts[ins.src] === 1 ? producerOf.get(ins.src)?.instr : undefined;
        if (bin?.k !== "binop" || bin.op !== "add" || bin.wasm !== "i32") return;
        stepBin = bin;
      } else if (ins.k === "binop" && ins.op === "add" && ins.wasm === "i32") {
        // The direct spelling: the step's add writes the carrier row.
        kWrites++;
        stepPos = p;
        stepBin = ins;
      } else {
        return; // a declare of the counter inside the body: not the shape
      }
    }
    if (kWrites !== 1 || stepPos < 0 || stepBin === undefined) return;
    for (let p = stepPos + 1; p < body.length; p++) {
      const tail = body[p]!;
      if (tail.k === "if" || tail.k === "while" || tail.k === "switch" || tail.k === "blockScope") return;
    }
    const cl = constOf(stepBin.lhs);
    const cr = constOf(stepBin.rhs);
    const one = (v: number | undefined): boolean => v !== undefined && (v | 0) === 1;
    if (!(one(cr) && tracesTo(stepBin.lhs, k)) && !(one(cl) && tracesTo(stepBin.rhs, k))) {
      return;
    }

    // -- the trip: the bound's compile-time constant, chased through its ----
    //    single write when the condition spelled a local. A runtime bound
    //    cannot prove its dominant trip and refuses (the trip law).
    let boundValue: number | undefined = boundConst;
    if (boundValue === undefined && boundLocal !== undefined) {
      const prod = counts[boundLocal] === 1 ? producerOf.get(boundLocal) : undefined;
      if (prod && writePrecedesLoop(prod, list, loopPos, path)) {
        boundValue = constOf(boundLocal);
      }
    }
    if (boundValue === undefined || Math.abs(boundValue) >= NUM_LIMIT) return;
    if (boundValue - start < 2) return; // <=1 dominant iteration: the branch is cheaper than the copy

    // -- the size budget: the whole body subtree doubles.
    const total = subtreeSize(body);
    if (total < MIN_BODY || total > MAX_BODY) return;

    // -- the candidate: one top-level `if` with a provably invariant,
    //    hoistable condition.
    const candidate = findCandidate(fn, loop);
    if (candidate === undefined) return;

    unswitched++;
    jobs.push({
      depth,
      pos: loopPos,
      list,
      build: () => buildReplacement(fn, loop, candidate),
    });
  };

  // The ancestor path the bound's position proof climbs, carried by the
  // collection walk (unroll.ts's frame pattern: one restore sentinel per
  // container, pushed under the child frames).
  const path: { list: IrInstr[]; containerIndex: number }[] = [];
  type WalkFrame = { instrs: IrInstr[]; i: number; depth: number } | { restore: number };
  const walkStack: WalkFrame[] = [{ instrs: fn.body, i: 0, depth: 0 }];
  while (walkStack.length > 0) {
    const fr = walkStack[walkStack.length - 1]!;
    if ("restore" in fr) {
      path.length = fr.restore;
      walkStack.pop();
      continue;
    }
    if (fr.i >= fr.instrs.length) {
      walkStack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    if (instr.k === "while") {
      visitLoop(instr, fr.instrs, pos, fr.depth);
      path.push({ list: fr.instrs, containerIndex: pos });
      // The restore sentinel goes UNDER the child frames, so while a visit
      // runs the path holds exactly its ancestor chain (the same law
      // unroll.ts's walk states).
      walkStack.push({ restore: path.length - 1 }, { instrs: instr.body, i: 0, depth: fr.depth + 1 });
    } else if (instr.k === "if") {
      path.push({ list: fr.instrs, containerIndex: pos });
      walkStack.push(
        { restore: path.length - 1 },
        { instrs: instr.else, i: 0, depth: fr.depth + 1 },
        { instrs: instr.then, i: 0, depth: fr.depth + 1 },
      );
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (LIFO pops case 0 first).
      path.push({ list: fr.instrs, containerIndex: pos });
      walkStack.push({ restore: path.length - 1 }, { instrs: instr.fallback, i: 0, depth: fr.depth + 1 });
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) {
        walkStack.push({ instrs: instr.cases[ci]!.body, i: 0, depth: fr.depth + 1 });
      }
    } else if (instr.k === "blockScope") {
      path.push({ list: fr.instrs, containerIndex: pos });
      walkStack.push({ restore: path.length - 1 }, { instrs: instr.body, i: 0, depth: fr.depth + 1 });
    }
  }

  // Innermost first (an outer rewrite deep-clones its body as it stands,
  // carrying the inner rewrites into both copies), back-to-front within a
  // list (the recorded positions stay valid).
  jobs.sort((a, b) => b.depth - a.depth || b.pos - a.pos);
  for (const job of jobs) {
    job.list.splice(job.pos, 1, ...job.build());
  }
}

/**
 * Scan the loop body's top level for one `if` whose condition is provably
 * invariant and hoistable — the invariance, purity, write and reader laws
 * of the module comment, candidate by candidate. The FIRST qualifying `if`
 * wins (deterministic body order); everything else leaves the loop alone.
 */
function findCandidate(fn: IrFunc, loop: Extract<IrInstr, { k: "while" }>): Candidate | undefined {
  const body = loop.body;
  // The loop-subtree write set: condition instrs included (they re-run
  // before every iteration), every nesting depth.
  const loopWrites = new Set<number>();
  collectWrites(loop.condInstrs, loopWrites);
  collectWrites(body, loopWrites);

  for (let ifPos = 0; ifPos < body.length; ifPos++) {
    const ifNode = body[ifPos]!;
    if (ifNode.k !== "if") continue;
    const cond = ifNode.cond;
    const desc = fn.locals[cond];
    if (desc === undefined || desc.heap || desc.wasm !== "i32") continue;

    if (!loopWrites.has(cond)) {
      // LEAF mode: the `if` reads the invariant local directly (the bare
      // `if mode` lowering). Nothing to hoist, nothing to delete — the
      // hoisted branch tests the same slot.
      return { ifNode, cond, chain: [] };
    }

    // CHAIN mode: the condition temp is produced inside the body, flat,
    // before the `if`, exactly once, and the producer chain back through
    // pure scalar computation reaches only invariant leaves. The prefix
    // walk records each producer's body index as it finds it — the chain
    // walk below would otherwise re-derive the same index per member with
    // a `body.indexOf` identity scan.
    const prefix = new Map<number, { n: number; instr: IrInstr; at: number }>();
    for (let q = 0; q < ifPos; q++) {
      const w = writerOf(body[q]!);
      if (w === undefined) continue;
      const hit = prefix.get(w);
      if (hit !== undefined) hit.n++;
      else prefix.set(w, { n: 1, instr: body[q]!, at: q });
    }
    const root = prefix.get(cond);
    if (root === undefined || root.n !== 1) continue;
    // The prefix write is the temp's ONLY write — the condition instrs and
    // every nested body included (a re-write anywhere else makes the value
    // position-dependent).
    if (writeCountIn(loop.condInstrs, cond) + writeCountIn(body, cond) !== 1) continue;

    const members: { instr: IrInstr; at: number }[] = [];
    const memberDst = new Set<number>();
    const visited = new Set<number>([cond]);
    const work: number[] = [cond];
    let ok = true;
    while (work.length > 0 && ok) {
      const local = work.pop()!;
      const prod = prefix.get(local);
      if (prod === undefined) {
        // A leaf: read from a local the loop never writes, never heap (a
        // heap leaf needs a call to be useful, and no call is pure here).
        if (loopWrites.has(local)) {
          ok = false;
          break;
        }
        const leaf = fn.locals[local];
        if (leaf === undefined || leaf.heap) {
          ok = false;
          break;
        }
        continue;
      }
      if (prod.n !== 1 || writeCountIn(loop.condInstrs, local) + writeCountIn(body, local) !== 1) {
        ok = false;
        break;
      }
      if (!chainableInstr(prod.instr)) {
        ok = false;
        break;
      }
      members.push({ instr: prod.instr, at: prod.at });
      const dst = writerOf(prod.instr);
      if (dst !== undefined) memberDst.add(dst);
      for (const op of chainOperands(prod.instr)) {
        if (!visited.has(op)) {
          visited.add(op);
          work.push(op);
        }
      }
    }
    if (!ok) continue;

    // The reader law: every read of the condition temp and of each chain
    // temp across the loop subtree must belong to the chain or to the
    // candidate `if` — the instructions the rewrite deletes. Anything else
    // reading them (a sibling arm, a nested loop, the step) refuses.
    members.sort((a, b) => a.at - b.at);
    let lawOk = true;
    for (const local of [cond, ...memberDst]) {
      const total = readCount(loop.condInstrs, local) + readCount(body, local);
      let viaChain = 0;
      for (const { instr } of members) viaChain += chainReadsOf(instr, local);
      const viaIf = local === cond ? 1 : 0;
      if (total !== viaChain + viaIf) {
        lawOk = false;
        break;
      }
    }
    if (!lawOk) continue;

    return { ifNode, cond, chain: members.map((m) => m.instr) };
  }
  return undefined;
}

/**
 * Build the replacement: the hoisted chain (into the original chain temps,
 * which the deletion leaves write-once), then the guard `if` over the two
 * specialized loops. Each copy is a deep clone of the condition instrs and
 * the body — arms and nested control fresh per copy — with the chain
 * instructions deleted and the candidate `if` replaced by its taken arm's
 * clone. Every pair of copy instructions is disjoint, so a later pass's
 * rewrite of one copy never touches the other.
 *
 * The fresh-row law (see the module comment): each copy remaps the heap
 * rows its body declares onto rows it alone owns. The row collection runs
 * at BUILD time — apply order — because an inner rewrite applied first may
 * have minted fresh rows this copy must then clone per copy too. A body
 * that declares no heap row (the common shape) builds with no map at all:
 * the clone is byte-identical to the pre-fresh-row spelling.
 */
function buildReplacement(
  fn: IrFunc,
  loop: Extract<IrInstr, { k: "while" }>,
  candidate: Candidate,
): IrInstr[] {
  const { ifNode, cond, chain } = candidate;
  const chainSet = new Set<IrInstr>(chain);
  // By identity, not index: an inner rewrite applied first (the job order)
  // may have spliced this very list and shifted positions.
  const ifPos = loop.body.indexOf(ifNode);
  if (ifPos < 0) return [loop]; // unreachable: the candidate came from this body

  const declared = declaredHeapRows(fn, [loop.condInstrs, loop.body]);
  const thenMap = declared.length > 0 ? mintRowCopies(fn, declared, ".us1") : undefined;
  const elseMap = declared.length > 0 ? mintRowCopies(fn, declared, ".us2") : undefined;

  const specializedBody = (arm: IrInstr[], map: ReadonlyMap<number, number> | undefined): IrInstr[] => {
    const out: IrInstr[] = [];
    for (let p = 0; p < loop.body.length; p++) {
      const ins = loop.body[p]!;
      if (chainSet.has(ins)) continue;
      if (p === ifPos) {
        for (const armInstr of arm) out.push(deepCloneInstr(armInstr, map));
        continue;
      }
      out.push(deepCloneInstr(ins, map));
    }
    return out;
  };

  const thenLoop: IrInstr = {
    k: "while",
    condInstrs: loop.condInstrs.map((i) => deepCloneInstr(i, thenMap)),
    cond: loop.cond,
    body: specializedBody(ifNode.then, thenMap),
  };
  const elseLoop: IrInstr = {
    k: "while",
    condInstrs: loop.condInstrs.map((i) => deepCloneInstr(i, elseMap)),
    cond: loop.cond,
    body: specializedBody(ifNode.else, elseMap),
  };
  const guard: IrInstr = { k: "if", cond, then: [thenLoop], else: [elseLoop] };
  return [...chain.map((i) => deepCloneInstr(i)), guard];
}
