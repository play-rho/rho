/**
 * IR-level temp-local coalescing: fold the lowerer's write-once copy chains.
 *
 * The lowering hands every operand a fresh temporary slot and moves values
 * through `loadLocal` copies (`t = x` immediately before the instruction that
 * reads `t`). The emitter's cleanup plan folds some of those copies back onto
 * the operand stack, but only under strict adjacency and operand-order laws —
 * a copy feeding the right-hand side of a non-commutative binop, or one whose
 * reader sits past another producing instruction, keeps its `local.set` /
 * `local.get` pair (fir's tap loop paid for several such pairs on every tap;
 * see lab/results/perf-attribution.json, rank 1). This pass removes them at
 * the IR level, where no stack discipline exists:
 *
 *   t = x;   ...  op(lhs=t)   ==>   ...  op(lhs=x)     (t's read renamed)
 *
 * The law, clause by clause:
 *
 * - Only plain copies fold: `loadLocal` instructions (the IR defines them as
 *   copies of NON-heap locals) whose destination is a compiler temporary with
 *   exactly one static write. The source is non-heap by construction, so no
 *   reference count changes: a coalesced temp drops exactly what it owned —
 *   nothing — and the balance verifier re-checks the module after this pass.
 * - A read renames only when it is dominated by the copy and the source is
 *   provably unchanged in between: the scan walks forward in the SAME
 *   instruction list (later instructions execute after earlier ones, or not
 *   at all), descending into nested `if` / `while` / `blockScope` bodies only
 *   when the source is written nowhere inside them. Any write to the source —
 *   flat or inside a subtree — stops the scan; reads past it keep reading the
 *   copy, which still holds the same value.
 * - The copy instruction is deleted only when EVERY read renamed; a partial
 *   fold keeps the copy (its remaining readers are still correct) — the
 *   sound fallback, byte-identical to not running.
 * - `drop` / `dup` / `dupReg` / field loads borrow heap bases the copies can
 *   never name (a non-heap temp), so heap traffic is untouched by
 *   construction; the operand kinds that DO rename mirror the pass's read
 *   enumeration exactly, so a read can never be missed. The SIMD kinds read
 *   non-heap operands like any scalar instruction — `simdSplat` /
 *   `simdExtractLane` read `src`, `simdReplaceLane` reads `src` and `value` —
 *   and rename under the same law (the checker refuses v128 in every heap
 *   position, so a SIMD operand is never RC traffic; the enumeration MUST
 *   list them, or a temp with one counted read and one SIMD read would fold
 *   its only counted reader and strand the SIMD read on a never-written
 *   local).
 *
 * Determinism: the walk is a pure function of the IR — same input, same
 * module, every run.
 *
 * Runs after `reduceInductionAddresses` (its annotations and dead-index DCE
 * see the shape they matched) and before the balance verifier, which sees
 * only renamed non-heap operand fields.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";
import { isGuardedInlineEnum } from "./types.js";
import { writerOf, walkInstrs } from "./irwalk.js";

/**
 * The sub-list sequence of one control instruction — its nested bodies in
 * list order (if: then-else; while: condition-body; switch: the case bodies
 * then the fallback; blockScope: the body) — stated directly at this pass's
 * frame-walk sites. The shared walker builds no per-instruction array
 * (irwalk's `walkInstrs` pushes its nested bodies element by element), and
 * this pass's own walks ran the old allocating shape millions of times per
 * compile on a match-lowered body — one fresh array per control instruction
 * per walk, all of it young-gen garbage. Each helper pushes (or reads) that
 * exact order, or its exact reverse where the walk pushes onto a LIFO frame
 * stack to descend in list order.
 */

/** Push `instr`'s sub-lists onto `into`, nested bodies in list order. */
function pushSubLists(instr: IrInstr, into: IrInstr[][]): void {
  switch (instr.k) {
    case "if":
      into.push(instr.then, instr.else);
      break;
    case "while":
      into.push(instr.condInstrs, instr.body);
      break;
    case "switch":
      for (const c of instr.cases) into.push(c.body);
      into.push(instr.fallback);
      break;
    case "blockScope":
      into.push(instr.body);
      break;
    default:
      break;
  }
}

/**
 * Push `instr`'s sub-lists onto a frame stack in reverse list order —
 * the shape a LIFO frame walk needs to descend the sub-lists in list order —
 * each as a fresh `{ instrs, idx: 0 }` frame (the shape both call sites
 * build). Returns whether the instruction has sub-lists at all.
 */
function pushSubListsReversed(instr: IrInstr, into: { instrs: IrInstr[]; idx: number }[]): boolean {
  switch (instr.k) {
    case "if":
      into.push({ instrs: instr.else, idx: 0 }, { instrs: instr.then, idx: 0 });
      return true;
    case "while":
      into.push({ instrs: instr.body, idx: 0 }, { instrs: instr.condInstrs, idx: 0 });
      return true;
    case "switch": {
      into.push({ instrs: instr.fallback, idx: 0 });
      for (let i = instr.cases.length - 1; i >= 0; i--) into.push({ instrs: instr.cases[i]!.body, idx: 0 });
      return true;
    }
    case "blockScope":
      into.push({ instrs: instr.body, idx: 0 });
      return true;
    default:
      return false;
  }
}

/** Read `instr`'s sub-lists, nested bodies in list order. */
function forEachSubList(instr: IrInstr, fn: (list: IrInstr[]) => void): void {
  switch (instr.k) {
    case "if":
      fn(instr.then);
      fn(instr.else);
      break;
    case "while":
      fn(instr.condInstrs);
      fn(instr.body);
      break;
    case "switch":
      for (const c of instr.cases) fn(c.body);
      fn(instr.fallback);
      break;
    case "blockScope":
      fn(instr.body);
      break;
    default:
      break;
  }
}









/**
 * Rename every read of `from` in this instruction to `to`. The cases mirror
 * the read enumeration of the forward scan exactly (heap-base operands are
 * absent on purpose: a non-heap temp can never name one).
 */
function renameReads(instr: IrInstr, from: number, to: number): number {
  // The return is the OCCURRENCE count, not a boolean: one instruction can
  // read the copy twice (`t * t`), and the reads ledger the copy walk keeps
  // moves every renamed occurrence, so the counts stay exact per operand
  // slot. (The old boolean made `t * t` a one-count rename; harmless while
  // the ledger was a pre-pass snapshot, wrong once it tracks renames.)
  let hits = 0;
  const r = (l: number): number => {
    if (l === from) {
      hits += 1;
      return to;
    }
    return l;
  };
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
      instr.src = r(instr.src);
      break;
    case "declareLocal":
      if (instr.init !== undefined) instr.init = r(instr.init);
      break;
    case "binop":
      instr.lhs = r(instr.lhs);
      instr.rhs = r(instr.rhs);
      break;
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
      instr.src = r(instr.src);
      break;
    case "simdSplat":
    case "simdExtractLane":
      instr.src = r(instr.src);
      break;
    case "simdReplaceLane":
      instr.src = r(instr.src);
      instr.value = r(instr.value);
      break;
    case "simdBitSelect":
      instr.a = r(instr.a);
      instr.b = r(instr.b);
      instr.mask = r(instr.mask);
      break;
    case "simdShuffle":
      instr.a = r(instr.a);
      instr.b = r(instr.b);
      break;
    case "call":
      for (let i = 0; i < instr.args.length; i++) instr.args[i] = r(instr.args[i]!);
      break;
    case "callIndirect":
      instr.callee = r(instr.callee);
      instr.slot = r(instr.slot);
      for (let i = 0; i < instr.args.length; i++) instr.args[i] = r(instr.args[i]!);
      break;
    case "if":
    case "while":
    case "switch":
      instr.cond = r(instr.cond);
      break;
    case "return":
      if (instr.src !== undefined) instr.src = r(instr.src);
      break;
    case "concatN":
      for (let i = 0; i < instr.pieces.length; i++) instr.pieces[i] = r(instr.pieces[i]!);
      break;
    case "allocStruct":
      for (const f of instr.fields) f.src = r(f.src);
      break;
    case "allocEnum":
    case "enumInit":
      for (const p of instr.payloads) p.src = r(p.src);
      break;
    case "allocClosure":
      for (const c of instr.captures) c.src = r(c.src);
      break;
    case "allocDyn":
      instr.payload = r(instr.payload);
      break;
    case "storeField":
      instr.src = r(instr.src);
      break;
    case "groupGet":
    case "groupSet":
      instr.src = r(instr.src);
      break;
    case "groupInit":
      for (const f of instr.fields) f.src = r(f.src);
      break;
    case "dupGuarded":
      // The guarded bump reads the copy temp it bumps (the whole-group
      // form's reg); the member form names the source group too.
      instr.reg = r(instr.reg);
      if (instr.src !== undefined) instr.src = r(instr.src);
      break;
    case "dropGuarded":
      instr.local = r(instr.local);
      break;
    case "dropFieldGuarded":
      instr.local = r(instr.local);
      break;

    default:
      break;
  }
  return hits;
}

export function coalesceTempLocals(module: IrModule): void {
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    coalesceFunc(fn);
  }
}

function coalesceFunc(fn: IrFunc): void {
  // Function-wide static write counts: a copy folds only when its destination
  // has exactly one static write (this loadLocal — so the value is stable from
  // the copy onward until renamed past).
  // The static write/read counts live in dense arrays over the local-index
  // space, not Maps: the keys are the function's own locals (small, dense),
  // a hole reads as `undefined` exactly where the Map answered undefined,
  // and the two whole-body walks stop paying a hash bucket per counted
  // mention. No site iterates them — every reader indexes a known local —
  // so the container change is answer-preserving by construction.
  const writes: number[] = [];
  const reads: number[] = [];
  walkInstrs(fn.body, (instr) => {
    const w = writerOf(instr);
    if (w !== undefined) {
      writes[w] = (writes[w] ?? 0) + 1;
    }
  });
  const noteReads = (instr: IrInstr): void => {
    const bump = (l: number): void => {
      reads[l] = (reads[l] ?? 0) + 1;
    };
    switch (instr.k) {
      case "loadLocal":
      case "storeLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        bump(instr.src);
        break;
      case "declareLocal":
        if (instr.init !== undefined) bump(instr.init);
        break;
      case "dupGuarded":
        bump(instr.reg);
        if (instr.src !== undefined) bump(instr.src);
        break;
      case "dropGuarded":
        bump(instr.local);
        break;
      case "dropFieldGuarded":
        bump(instr.local);
        break;
      case "binop":
        bump(instr.lhs);
        bump(instr.rhs);
        break;
      case "simdSplat":
      case "simdExtractLane":
        bump(instr.src);
        break;
      case "simdReplaceLane":
        bump(instr.src);
        bump(instr.value);
        break;
      case "simdBitSelect":
        bump(instr.a);
        bump(instr.b);
        bump(instr.mask);
        break;
      case "simdShuffle":
        bump(instr.a);
        bump(instr.b);
        break;
      case "enumTag":
      case "loadField":
      case "loadPayload":
      case "drop":
      case "dropField":
        bump(instr.local);
        break;
      case "storeField":
        bump(instr.local);
        bump(instr.src);
        break;
      case "dupReg":
        bump(instr.reg);
        break;
      case "dup":
        bump(instr.src);
        break;
      case "call":
        for (const a of instr.args) bump(a);
        break;
      case "callIndirect":
        bump(instr.callee);
        bump(instr.slot);
        for (const a of instr.args) bump(a);
        break;
      case "if":
      case "while":
      case "switch":
        bump(instr.cond);
        break;
      case "return":
        if (instr.src !== undefined) bump(instr.src);
        break;
      case "concatN":
        for (const p of instr.pieces) bump(p);
        break;
      case "allocStruct":
        for (const f of instr.fields) bump(f.src);
        break;
      case "allocEnum":
      case "enumInit":
        for (const p of instr.payloads) bump(p.src);
        break;
      case "allocClosure":
        for (const c of instr.captures) bump(c.src);
        break;
      case "allocDyn":
        bump(instr.payload);
        break;
      case "groupGet":
      case "groupSet":
        bump(instr.src);
        break;
      case "groupInit":
        for (const f of instr.fields) bump(f.src);
        break;
      default:
        break;
    }
  };
  walkInstrs(fn.body, noteReads);

  // One backward pass per list: a copy later in the list coalesces first, so a
  // chain (t2 = t1; use t2, with t1 = s earlier) collapses fully — the later
  // copy's reads rename to t1 and the copy deletes, and the earlier copy's
  // forward scan then finds its remaining readers directly. Each list enters
  // the set exactly once (fn.body seeded; a parent instruction contributes its
  // sub-lists), so the walk stays linear in the instruction count.
  const lists: IrInstr[][] = [fn.body];
  walkInstrs(fn.body, (instr) => {
    pushSubLists(instr, lists);
  });

  // Veto queries — "is the source written anywhere inside this subtree?" —
  // answered from a one-time snapshot of the instruction tree: a DFS
  // pre-order numbering plus, per local, the ascending ticks that write it.
  // A subtree is a contiguous tick range, so a query is one binary search.
  // The veto check it replaces descended a control instruction's sub-lists
  // on demand, and on a deeply nested match that is quadratic: every
  // control instruction on a copy's scan path paid a full subtree walk for
  // the negative answers that dominate (the 20000-arm match of
  // stack-safety.test.ts spent ~90 s in this pass on them). The snapshot is
  // the pre-pass tree — a spliced copy's write stays visible to queries, the
  // same staleness the per-list flat write sets this replaces carried — so
  // every veto decision is byte-identical to the on-demand walk's.
  const pre = new Map<IrInstr, number>();
  const subtreeSize = new Map<IrInstr, number>();
  const writesAt = new Map<number, number[]>();
  {
    const order: IrInstr[] = [];
    const frames: { instrs: IrInstr[]; idx: number }[] = [{ instrs: fn.body, idx: 0 }];
    while (frames.length > 0) {
      const fr = frames[frames.length - 1]!;
      if (fr.idx >= fr.instrs.length) {
        frames.pop();
        continue;
      }
      const instr = fr.instrs[fr.idx]!;
      fr.idx++;
      pre.set(instr, order.length);
      order.push(instr);
      pushSubListsReversed(instr, frames);
    }
    // Subtree sizes, computed in reverse pre-order: every descendant is
    // numbered after its parent, so a parent sums its children's known
    // sizes (each instruction belongs to exactly one list, so the sum is
    // linear in the instruction count).
    for (let i = order.length - 1; i >= 0; i--) {
      const instr = order[i]!;
      let n = 1;
      forEachSubList(instr, (sub) => {
        for (const child of sub) n += subtreeSize.get(child) ?? 0;
      });
      subtreeSize.set(instr, n);
    }
    // Write ticks per local, ascending by construction (this walk IS the
    // DFS order).
    for (let i = 0; i < order.length; i++) {
      const w = writerOf(order[i]!);
      if (w !== undefined) {
        const at = writesAt.get(w);
        if (at === undefined) writesAt.set(w, [i]);
        else at.push(i);
      }
    }
  }
  // Whether local `s` is written anywhere inside `instr`'s sub-lists
  // (descendants included; the instruction's own flat write is excluded —
  // the scan's flat `writerOf` check vetoes that case before this query
  // runs, which is also why including it would be unreachable either way).
  const subtreeHasWrite = (instr: IrInstr, s: number): boolean => {
    const at = writesAt.get(s);
    if (at === undefined) return false;
    const base = pre.get(instr)!;
    const hi = base + (subtreeSize.get(instr) ?? 1); // exclusive tick bound
    // First write tick strictly inside the subtree's tick range.
    let a = 0;
    let b = at.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (at[m]! <= base) a = m + 1;
      else b = m;
    }
    return a < at.length && at[a]! < hi;
  };

  // Folded copies leave their lists in one compaction per list at the end;
  // a forward scan skips the dead copies exactly as it skipped the removed
  // positions before, and the backward order keeps every recorded index
  // stable until the list is rewritten.
  const dead = new Set<IrInstr>();
  for (const list of lists) {
    let removed = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const copy = list[i]!;
      if (copy.k !== "loadLocal") continue;
      const t = copy.dst;
      const s = copy.src;
      if (t === s) continue;
      const tl = fn.locals[t];
      const sl = fn.locals[s];
      if (tl === undefined || sl === undefined) continue;
      if (!tl.isTemp || tl.heap || tl.wasm === "none") continue;
      if (sl.heap || sl.wasm === "none") continue;
      if ((writes[t] ?? 0) !== 1) continue; // ambiguous value: not a copy chain
      const totalReads = reads[t] ?? 0;
      if (totalReads === 0) continue; // dead copy: no reader to rename (kept, untouched)

      // Forward scan: rename every dominated read of t whose source is
      // provably unchanged between the copy and the read. The seed frame is
      // the copy's own list; when it is exhausted the scan STOPS — a copy
      // inside an `if` branch (or any inner list) does not dominate the code
      // after its enclosing control instruction, and the lowerer's temps do
      // cross branch tails rarely enough that keeping the copy there is the
      // cheap, sound side.
      let renamed = 0;
      let vetoed = false;
      // A GUARDED copy (an inline enum whose layout carries heap handles —
      // rc-insert's dupGuarded bump rides the copy and the temp's death
      // rides dropGuarded) NEVER folds: renaming a read past the chain
      // temps' deaths reads a released word, and the group's answer rows
      // legitimately outlive the arm frames that fill them. The insert
      // pass's own output is already balanced (the assignment law's
      // last-use move / copy bump); the fold has nothing to add here.
      if (isGuardedInlineEnum(tl.type) || isGuardedInlineEnum(sl.type)) continue;
      // Explicit frame stack (rc.ts WalkFrame pattern: deep match nesting
      // must not throw RangeError). Frames preserve execution order: a
      // control instruction's sub-lists run before the outer list continues.
      const frames: { instrs: IrInstr[]; idx: number }[] = [{ instrs: list, idx: i + 1 }];
      // Early exit: once every read renamed, the copy is dead — the scan has
      // no reason to walk further (this bounds the scan to the span between
      // the copy and its last reader).
      while (frames.length > 0 && !vetoed && renamed < totalReads) {
        const fr = frames[frames.length - 1]!;
        if (fr.idx >= fr.instrs.length) {
          frames.pop();
          if (frames.length === 0) break; // the seed list ended: stop, soundly
          continue;
        }
        const instr = fr.instrs[fr.idx]!;
        fr.idx++;
        if (dead.has(instr)) continue;
        const w = writerOf(instr);
        if (w === s) {
          // The source is rewritten past this point: reads beyond it must
          // keep reading the copy. Already-renamed reads stay correct (the
          // source still held the same value at each of them).
          vetoed = true;
          break;
        }
        renamed += renameReads(instr, t, s);
        // Descend in execution order: sub-lists first, then the outer list
        // continues (the frame's idx already advanced). The walk only asks
        // the subtree veto of a control instruction — a flat instruction's
        // subtree is itself, and its own write is the `w === s` check above.
        if (pushSubListsReversed(instr, frames) && subtreeHasWrite(instr, s)) {
          // The source changes somewhere inside: reads within (and past)
          // this subtree keep the copy.
          vetoed = true;
          break;
        }
      }

      // The reads map is the scan's own ledger and must track the renames:
      // `renamed` reads of t became reads of s, and a spliced copy stops
      // reading s itself. This loop walks BACKWARD, so copies later in the
      // body run first and their renames shift the counts an
      // earlier-in-body copy — processed after them — reads: a stale entry
      // under-counts exactly the copy-of-copy
      // chain (the lowerer spills an index, constprop's GVN copy feeds it),
      // where the early exit below spliced the middle copy out with one of
      // its two readers still naming it (the std/bitset clearRange
      // corruption). Non-heap scalars only, like every other map here.
      if (renamed > 0) {
        reads[t] = (reads[t] ?? 0) - renamed;
        reads[s] = (reads[s] ?? 0) + renamed;
      }
      // Fully folded: the copy instruction loses its place. The veto only
      // stops further RENAMES (reads past a rewrite of the source keep the
      // copy's slot); once every read renamed, the copy is dead regardless of
      // what the veto saw after them. Partially folded: the copy stays —
      // the original spelling for the readers it could not prove.
      if (renamed === totalReads) {
        dead.add(copy);
        removed++;
        reads[s] = (reads[s] ?? 0) - 1; // the copy's own read of s left with it
      }
    }
    if (removed > 0) {
      let w = 0;
      for (let r = 0; r < list.length; r++) {
        const ins = list[r]!;
        if (!dead.has(ins)) list[w++] = ins;
      }
      list.length = w;
    }
  }
}
