/**
 * Counting-loop 2x unroll with an amortized condition — the tap-loop lever
 * the perf-attribution lab ranks second (lab/results/perf-attribution.json):
 * fir's inner tap loop spends five condition/branch instructions on every
 * tap, and the loop-carried counter steps once per tap. The rewrite runs the
 * flat body twice per iteration under one condition and one counter step:
 *
 *   while k < n { body(k); k += 1 }
 *     ==>  bound = start + ((n - start) & -2)      // wrapping i32, pre-loop
 *          while k < bound { body(k); body(k + 1); k += 2 }
 *          while k < n { body(k); k += 1 }         // verbatim tail (0 or 1 runs)
 *
 * The attribution measured a SOURCE-level 2x unroll at +16.5% — the emitter
 * materialized every intermediate of both copies into fresh locals (51 ops
 * per tap). That cost is gone: this pass sits BEFORE rc-insert (so hoist,
 * strength reduction and the temp-local coalescing see the two copies as
 * ordinary code and annotate each independently — the strength pass derives
 * the address registers' delta from the induction's step, so each copy's
 * sites get their own `m * step * stride` registers), and the coalescing
 * pass folds the copies' temp chains after it. The condition's five
 * instructions now amortize over two taps, and the counter steps once.
 *
 * The recognized shape, clause by clause (mirrors lcgunroll.ts's gating):
 *
 * - The loop is the canonical counting shape: condition exactly `k < n` over
 *   plain loads, the counter's step exactly +1 in the body's LAST position
 *   through write-once temps, the start an exact numeric constant.
 * - The body is FLAT: no control flow, no jumps. Every instruction is either
 *   pure scalar computation or an element GET call (the rho_array_get and
 *   rho_bytes_get families, whose bounds proofs survive: every k value the
 *   clones observe lies inside the original loop's interval, so the range
 *   analysis's renames hold unchanged, the same law lcgunroll.ts states for
 *   its clones). Stores, pushes and arbitrary calls refuse: the fill shapes
 *   are the bulk-fill and LCG rewrites' territory.
 * - The bound local `n` is written nowhere in the body (the group's bound is
 *   computed once, before the loop, while the original re-read `n` per
 *   iteration).
 * - The substitution: the second copy is a verbatim clone whose reads of the
 *   counter are replaced by one `k + 1` temp computed before the copy —
 *   values outside the counter are untouched, so every non-counter operand of
 *   copy 2 reads exactly what the original's second iteration read (a
 *   reduction accumulator reads copy 1's result, a loop-invariant local reads
 *   itself). The exit state matches too: the group loop leaves
 *   `k = max(start, start + ((n - start) & -2))` and the tail (the original
 *   loop verbatim) runs the 0-or-1 remaining iterations, so later readers see
 *   the original's exact final `k`.
 *
 * Gates kept deliberately tight for the module-bytes budget: the body must
 * carry at least four instructions past the step (smaller bodies double in
 * size for a condition saving they cannot repay) and at most 8 loops unroll
 * per function.
 *
 * Deterministic like every pass: same IR in, same IR out.
 */

import { IrFunc, IrInstr, IrModule } from "../ir.js";
import { applyListEdits, writerOf, walkInstrs, scalarKind, collectWrites, readCount, type ListEdit } from "../irwalk.js";

/** Element-get base names the body's calls may have. */
const GET_BASES: ReadonlySet<string> = new Set([
  "rho_array_get",
  "rho_array_get1",
  "rho_array_get8",
  "rho_array_get8f",
  "rho_bytes_get",
]);







/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;

/** Most loops one function may unroll (module-bytes guard). */
const MAX_UNROLLS_PER_FUNC = 8;

/** Smallest body (past the counter's step) worth doubling. */
const MIN_BODY = 4;

/** Largest trip count the full unroll accepts (module-bytes guard). */
const MAX_FULL_TRIP = 64;

/** Largest straight-line body the full unroll may emit, in IR instructions. */
const MAX_FULL_INSTRS = 512;


/**
 * The pass's per-function treatment, exported for the OIR pass's bail
 * fallback (oir/unroll.ts): a function whose conversion bails takes this
 * body unchanged — exactly one unroll path touches any one function, the
 * same law the constprop step's fallback spells. `fullOnly` (the size
 * level's face, threaded from the same slot's form walk) keeps only the
 * straight-line full unroll: a full-unroll refusal stays an ordinary
 * loop, the 2x group is the growth face the size level never runs.
 */
export function unrollCountingLoopsInFunc(fn: IrFunc, fullOnly = false): void {
  rewriteFunc(fn, fullOnly);
}

function rewriteFunc(fn: IrFunc, fullOnly = false): void {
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

  /** Chase write-once copies to a local: does `local` hold `target`'s value?
   * The optional view overrides the function-wide producer tables (the
   * widened step analysis reads the loop body's own write-once map). */
  const tracesTo = (
    local: number,
    target: number,
    viewCounts?: number[],
    viewProducers?: Map<number, { instr: IrInstr; list: IrInstr[] }>,
  ): boolean => {
    const cnt = viewCounts ?? counts;
    const prod = viewProducers ?? producerOf;
    let node = local;
    for (let s = 0; s <= cnt.length; s++) {
      if (node === target) return true;
      const hit = cnt[node] === 1 ? prod.get(node) : undefined;
      if (hit === undefined) return false;
      const ins = hit.instr;
      if (ins.k === "loadLocal") node = ins.src;
      else if (ins.k === "declareLocal" && ins.init !== undefined) node = ins.init;
      else if (ins.k === "storeLocal") node = ins.src;
      else return false;
    }
    return false;
  };

  /** Chase write-once copies to an i32 constant (same view override). */
  const constOf = (
    local: number,
    viewCounts?: number[],
    viewProducers?: Map<number, { instr: IrInstr; list: IrInstr[] }>,
  ): number | undefined => {
    const cnt = viewCounts ?? counts;
    const prod = viewProducers ?? producerOf;
    let node = local;
    for (let s = 0; s <= cnt.length; s++) {
      const hit = cnt[node] === 1 ? prod.get(node)?.instr : undefined;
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

  const newLocal = (name: string): number => {
    const index = fn.locals.length;
    fn.locals.push({
      index,
      name,
      type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
      wasm: "i32",
      heap: false,
      isParam: false,
      isTemp: true,
    });
    return index;
  };

  type Job = { list: IrInstr[]; at: number; rewrite: () => IrInstr[] };
  const jobs: Job[] = [];
  let unrolled = 0;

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
   * Does `producer`'s write of its local execute before `loop` (which sits at
   * `loopPos` in `list`)? The answer needs the loop's ancestor chain: a write
   * in the loop's own list precedes it iff its index is smaller; a write in
   * an ancestor list precedes it iff its index is smaller than the container
   * position the chain descends through (flat siblings of a container run
   * before it, under the same guard); a write anywhere else — a sibling
   * branch, a deeper nest — may never execute before the loop, so the answer
   * is no. `path` holds the ancestor chain the collection walk below built:
   * one entry per container descended through, innermost last, each naming
   * the parent list and the container's index in it.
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

  // The job-collection walk carries the container path (unlike walkInstrs,
  // which hands the visitor only the immediate list): the full unroll's
  // bound-position proof climbs it. Driven by an explicit stack like the
  // other walks (bounds.ts's WalkFrame, hoist.ts's, rc.ts's): a lowered match
  // nests one `if` per arm, and the recursive form threw RangeError past
  // ~6500 arms. Every `path.push` pairs with one restore sentinel pushed
  // after the container's child frames, so while a visit runs the path holds
  // exactly its ancestor chain and is restored afterward.
  const visitLoop = (
    loop: Extract<IrInstr, { k: "while" }>,
    list: IrInstr[],
    loopPos: number,
    path: { list: IrInstr[]; containerIndex: number }[],
  ) => {
    if (unrolled >= MAX_UNROLLS_PER_FUNC) return;

    // -- condition shape: exactly `k < bound` over plain loads. The bound is
    //    either a plain load of a local that is not the counter (the
    //    three-instruction form, the 2x rewrite's operand) or an inline
    //    constant (the two-instruction form a literal bound lowers to).
    const cond = loop.condInstrs;
    let k: number | undefined;
    let boundLocal: number | undefined;
    let boundConst: number | undefined;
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
      k = cond[0]!.src;
      boundLocal = cond[1]!.src;
    } else if (
      // The structured-SSA materializer's one-instruction direct-row compare
      // (the legalization dissolves the loads; the compared slots ARE the
      // counter and the bound rows).
      cond.length === 1 &&
      cond[0]!.k === "binop" &&
      cond[0]!.op === "lt" &&
      cond[0]!.wasm === "i32" &&
      cond[0]!.lhs !== cond[0]!.rhs
    ) {
      k = cond[0]!.lhs;
      boundLocal = cond[0]!.rhs;
    } else if (
      cond.length === 2 &&
      cond[0]!.k === "const" &&
      cond[0]!.wasm === "i32" &&
      cond[1]!.k === "binop" &&
      cond[1]!.op === "lt" &&
      cond[1]!.wasm === "i32"
    ) {
      // The inline form's counter operand names the counter local directly
      // (the literal bound's const feeds the compare without a local load).
      const candidate = cond[1]!.lhs;
      const v = Number(cond[0]!.value);
      if (
        fn.locals[candidate] !== undefined &&
        !fn.locals[candidate]!.heap &&
        fn.locals[candidate]!.wasm === "i32" &&
        Number.isInteger(v)
      ) {
        k = candidate;
        boundConst = v;
      }
    }
    if (k === undefined) { return; }
    if (boundLocal !== undefined) {
      if (boundLocal === k) return;
      if (fn.locals[boundLocal] === undefined || fn.locals[boundLocal]!.heap || fn.locals[boundLocal]!.wasm !== "i32") return;
    }
    const body = loop.body;

    // -- the body: flat, scalar or element-get, a local bound written
    //    nowhere.--------------------------------------------------------------
    const bodyWrites = new Set<number>();
    for (const ins of body) {
      if (!scalarKind(ins) && ins.k !== "call") return;
      if (ins.k === "call") {
        let base = ins.func;
        if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
        if (!GET_BASES.has(base)) return;
      }
      const w = writerOf(ins);
      if (w !== undefined) bodyWrites.add(w);
    }
    if (boundLocal !== undefined && bodyWrites.has(boundLocal)) return;

    // -- the counter: init an exact numeric constant, step exactly +1 at -----
    //    the body's end through write-once temps. The backward init scan
    //    stops at the first writer of `k`, and writers HIDE: a nested `if`,
    //    `while` or `blockScope` between the init and the loop carries its
    //    own instruction lists, so a plain flat-list scan walks straight past
    //    a conditional `k = ...` inside one and then reports the init's
    //    constant as the loop-entry value — which a taken branch disproves
    //    (the group would run iterations the original never did, reading
    //    outside the interval the bounds proofs renamed). Every container
    //    between the init and the loop is therefore unrolled by the recursive
    //    write collection and rejects the shape when it can touch `k` at any
    //    depth; the sound start is one written by the flat init alone.
    //
    //    The unswitch widening: when the loop's own list is exhausted, the
    //    scan crosses an `if` ancestor with the branch-exclusivity law —
    //    the shape the loop unswitching emits (each specialized copy is the
    //    sole loop of its guard arm, its init sitting before the guard).
    //    Entering the loop's branch means the sibling branch never executes
    //    on this path, so the sibling's writes to `k` are ignored; the
    //    parent list resumes at the guard's position, where the same
    //    first-writer and container-hazard rules apply (a write before the
    //    guard executes before the loop; a sibling container that can touch
    //    `k` still refuses). `while` ancestors never cross: a loop nested in
    //    a loop's body re-enters per outer iteration, and an init written
    //    above the outer loop leaves the counter at its exit value on every
    //    re-entry — the constant would be wrong from the second entry on.
    let start: number | undefined;
    {
      let levelList = list;
      let levelPos = loopPos;
      for (let t = path.length - 1; ; t--) {
        for (let p = levelPos - 1; p >= 0; p--) {
          const ins = levelList[p]!;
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
        if (start !== undefined || t < 0) break;
        const entry = path[t]!;
        const container = entry.list[entry.containerIndex]!;
        // Branch exclusivity is an `if` law only: the guard's arms are
        // mutually exclusive and the loop sits in exactly one of them.
        if (
          container.k !== "if" ||
          (levelList !== container.then && levelList !== container.else)
        ) {
          return;
        }
        levelList = entry.list;
        levelPos = entry.containerIndex;
      }
    }
    if (start === undefined || Math.abs(start) >= NUM_LIMIT) {
      return;
    }

    let kWrites = 0;
    let stepPos = -1;
    for (let p = 0; p < body.length; p++) {
      const ins = body[p]!;
      if (ins.k === "storeLocal" && ins.dst === k) {
        kWrites++;
        stepPos = p;
      } else if (ins.k === "binop" && ins.dst === k) {
        // The materializer's direct-store step spelling.
        kWrites++;
        stepPos = p;
      } else if (writerOf(ins) === k) {
        return; // a declare of the counter inside the body: not the shape
      }
    }
    if (kWrites !== 1 || stepPos !== body.length - 1) {
      return;
    }

    /**
     * The step's producer analysis against one write-once view. The default
     * view is the function-wide counts/producerOf; the widened view is the
     * loop BODY's own write-once map — the shape the loop unswitching emits
     * (each specialized copy carries the original's step temp chain, so the
     * chain temps are written once per COPY, twice per function, and the
     * function-wide view refuses them). The body-local view is strictly a
     * fallback: it only runs where the function-wide view already refused,
     * so every shape that fires today keeps its exact rewrite.
     */
    const analyzeStep = (
      useBodyView: boolean,
    ): { chain: Set<IrInstr>; body1: IrInstr[] } | undefined => {
      const cnt = useBodyView ? bodyCounts : counts;
      const prod = useBodyView ? bodyProducerOf : producerOf;
      const stepIns = body[stepPos]!;
      let stepBin: IrInstr | undefined;
      if (stepIns.k === "storeLocal") {
        stepBin = cnt[stepIns.src] === 1 ? prod.get(stepIns.src)?.instr : undefined;
      } else if (stepIns.k === "binop") {
        // The materializer's direct-store step spelling: the step binop
        // writes the counter's slot itself, so it carries its own meaning.
        stepBin = stepIns;
      }
      if (stepBin?.k !== "binop" || stepBin.op !== "add" || stepBin.wasm !== "i32") {
        return undefined;
      }
      const cl = constOf(stepBin.lhs, cnt, prod);
      const cr = constOf(stepBin.rhs, cnt, prod);
      const one = (v: number | undefined): boolean => v !== undefined && (v | 0) === 1;
      if (!(one(cr) && tracesTo(stepBin.lhs, k, cnt, prod)) && !(one(cl) && tracesTo(stepBin.rhs, k, cnt, prod))) {
        return undefined;
      }
      // The step's own producer chain: every write-once scalar temp feeding
      // the step write. The copies drop it (the group advances the counter by
      // 2 once), so anything on the chain must belong to it — the chase stops
      // at the counter and at multi-write locals, and a chain instruction is
      // only kept if it is a removable scalar producer.
      const chain = new Set<IrInstr>([stepIns]);
      const chase = new Set<number>(
        stepIns.k === "binop"
          ? [stepIns.lhs, stepIns.rhs]
          : [(stepIns as Extract<IrInstr, { k: "storeLocal" }>).src],
      );
      while (chase.size > 0) {
        const node = chase.values().next().value as number;
        chase.delete(node);
        if (node === k) continue;
        const hit = cnt[node] === 1 ? prod.get(node) : undefined;
        if (hit === undefined) return undefined;
        const ins = hit.instr;
        const ty = fn.locals[node];
        if (
          ty === undefined ||
          ty.heap ||
          !ty.isTemp ||
          ty.wasm !== "i32" ||
          !(ins.k === "const" || ins.k === "loadLocal" || ins.k === "binop")
        ) {
          return undefined;
        }
        chain.add(ins);
        if (ins.k === "const") continue;
        if (ins.k === "loadLocal") chase.add(ins.src);
        else {
          chase.add(ins.lhs);
          chase.add(ins.rhs);
        }
      }
      // The drop set's reader law. The legalized spelling's GVN pools
      // constant rows across the whole function — the step's own `const 1`
      // can be the same row a body instruction reads (`x & 1` masks ride
      // the pooled row) — and such a row is written ONCE function-wide, so
      // dropping its one writer would dangle every reader outside the
      // chain. A member whose row is single-write function-wide and has a
      // reader outside the chain therefore STAYS in body1 (the copies
      // re-emit it, renamed per copy — the lowerer's per-statement consts
      // made this case impossible, which is why the old drop-all law
      // held), and every chain member a staying member reads stays with it
      // (the re-emission needs its producer). A row written per-body — the
      // unswitch's verbatim clones each carry their own writer — drops
      // safely: the other bodies keep their own writers. The fixpoint runs
      // to stability: stays can cascade.
      const members: { instr: IrInstr; row: number }[] = [];
      for (const member of chain) {
        if (member === stepIns) continue;
        const row = writerOf(member);
        if (row === undefined) return undefined;
        members.push({ instr: member, row });
      }
      const chainList = [...chain];
      const stays = new Set<IrInstr>();
      for (;;) {
        let grew = false;
        for (const { instr: m, row } of members) {
          if (!stays.has(m)) {
            // The reader law: a member whose row is single-write
            // function-wide and read outside the chain stays (its one
            // producer cannot vanish under foreign readers).
            if (counts[row] === 1 && readCount(fn.body, row) > readCount(chainList, row)) {
              stays.add(m);
              grew = true;
            }
            continue;
          }
          // A staying member keeps its own chain producers: the re-emission
          // needs them. Only staying members cascade — a non-staying
          // member's operands drop with it.
          const reads: number[] =
            m.k === "loadLocal" ? [m.src] : m.k === "binop" ? [m.lhs, m.rhs] : [];
          for (const r of reads) {
            const hit = cnt[r] === 1 ? prod.get(r) : undefined;
            if (hit !== undefined && chain.has(hit.instr) && hit.instr !== stepIns && !stays.has(hit.instr)) {
              stays.add(hit.instr);
              grew = true;
            }
          }
        }
        if (!grew) break;
      }
      const body1 = body.filter((ins) => !chain.has(ins) || stays.has(ins));
      if (body1.length < MIN_BODY) return undefined;
      return { chain, body1 };
    };

    // The body's own write-once view (the widened fallback's lookup tables).
    const bodyCounts: number[] = [];
    const bodyProducerOf = new Map<number, { instr: IrInstr; list: IrInstr[] }>();
    for (const ins of body) {
      const w = writerOf(ins);
      if (w === undefined) continue;
      bodyCounts[w] = (bodyCounts[w] ?? 0) + 1;
      if (!bodyProducerOf.has(w)) bodyProducerOf.set(w, { instr: ins, list: body });
    }

    let stepped = analyzeStep(false);
    if (stepped === undefined) stepped = analyzeStep(true);
    if (stepped === undefined) {
      return;
    }
    const body1 = stepped.body1;
    if (body1.length < MIN_BODY) {
      return;
    }

    // -- the full unroll: a compile-time-constant trip count replaces the ----
    //    loop with straight-line copies. The evidence (lab/firprofile, the
    //    Rust reference's hand-unrolled FIR) is that a 32-tap MAC loop as one
    //    straight-line block runs at roughly half the 2x-group's wall: the
    //    out-of-order window can then overlap independent loads and products
    //    across OUTPUTS, which a small loop's branch and counter cannot carry.
    //    The trip's proof: an inline-const bound is the value itself; a local
    //    bound is a write-once constant whose single write sits flat in this
    //    list before the loop (producerOf's counts===1 law already refuses a
    //    second write at any depth, so no container can rewrite it). Every
    //    counter value the copies observe is exactly start..bound-1 — the
    //    original interval itself — so the bounds proofs renamed by the
    //    range analysis hold verbatim, a strictly smaller step than the 2x
    //    group's grouped-bound argument. The exit state is exact too: the
    //    trip is positive, so the original leaves `k = bound` through its
    //    step, and the rewrite stores that same value once.
    let boundValue: number | undefined = boundConst;
    if (boundValue === undefined && boundLocal !== undefined) {
      const prod = counts[boundLocal] === 1 ? producerOf.get(boundLocal) : undefined;
      if (prod && writePrecedesLoop(prod, list, loopPos, path)) {
        boundValue = constOf(boundLocal);
      }
    }
    if (
      boundValue !== undefined &&
      Math.abs(boundValue) < NUM_LIMIT &&
      boundValue - start >= 2 &&
      boundValue - start <= MAX_FULL_TRIP &&
      body1.length * (boundValue - start) <= MAX_FULL_INSTRS
    ) {
      unrolled++;
      const tripValue: number = boundValue;
      jobs.push({
        list,
        at: loopPos,
        rewrite: () => buildFull(fn, start, tripValue, k, body1, newLocal),
      });
      return;
    }

    // The 2x rewrite needs the bound as a runtime local operand for its
    // grouped-bound prelude; an inline-const bound that the full unroll
    // refused (budget, trip shape) stays an ordinary loop.
    if (boundLocal === undefined) {
      return;
    }
    // The full-only law (the size level's face): the 2x group duplicates
    // the body, so a full-unroll refusal above stays an ordinary loop.
    if (fullOnly) {
      return;
    }

    unrolled++;
    jobs.push({
      list,
      at: loopPos,
      rewrite: () => buildUnrolled(fn, loop, start, boundLocal!, k, body1, newLocal),
    });
  };

  const path: { list: IrInstr[]; containerIndex: number }[] = [];
  type WalkFrame = { instrs: IrInstr[]; i: number } | { restore: number };
  const walkStack: WalkFrame[] = [{ instrs: fn.body, i: 0 }];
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
      visitLoop(instr, fr.instrs, pos, path);
      path.push({ list: fr.instrs, containerIndex: pos });
      // The restore sentinel goes UNDER the child frames: the stack pops the
      // last-pushed frame first, so a sentinel pushed last would fire before
      // the children and truncate `path` to the pre-descent depth — every
      // nested loop would then be visited with an EMPTY ancestor chain and
      // the full unroll's bound-position proof would refuse it.
      walkStack.push({ restore: path.length - 1 }, { instrs: instr.body, i: 0 });
    } else if (instr.k === "if") {
      path.push({ list: fr.instrs, containerIndex: pos });
      walkStack.push(
        { restore: path.length - 1 },
        { instrs: instr.else, i: 0 },
        { instrs: instr.then, i: 0 },
      );
    } else if (instr.k === "switch") {
      // The match dispatch's arms, in arm order (LIFO pops case 0 first).
      path.push({ list: fr.instrs, containerIndex: pos });
      walkStack.push({ restore: path.length - 1 }, { instrs: instr.fallback, i: 0 });
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) walkStack.push({ instrs: instr.cases[ci]!.body, i: 0 });
    } else if (instr.k === "blockScope") {
      path.push({ list: fr.instrs, containerIndex: pos });
      walkStack.push({ restore: path.length - 1 }, { instrs: instr.body, i: 0 });
    }
  }

  // Apply back-to-front so the recorded positions stay valid; collect each
  // job's edit in original indices and compact each list once instead of
  // paying a splice shift per job.
  jobs.sort((x, y) => y.at - x.at);
  const listEdits = new Map<IrInstr[], ListEdit[]>();
  const editAt = (list: IrInstr[], edit: ListEdit): void => {
    const edits = listEdits.get(list);
    if (edits === undefined) listEdits.set(list, [edit]);
    else edits.push(edit);
  };
  for (const job of jobs) {
    const replacement = job.rewrite();
    editAt(job.list, { pos: job.at, deleteCount: 1, insert: replacement });
  }
  for (const [list, edits] of listEdits) applyListEdits(list, edits);
}

/**
 * A clone of one IR instruction with every ARRAY field freshly copied. The
 * shallow `{...instr}` pattern silently shares `args` / `pieces` / field-init
 * arrays between the clone and the original — an operand rewrite on the clone
 * then rewrites the original (and any other clone of it), which is exactly
 * the aliasing that once desynchronized the tail loop's receivers here.
 */
export function cloneInstr(instr: IrInstr): IrInstr {
  const out = { ...instr } as IrInstr;
  if (out.k === "call") {
    out.args = [...out.args];
    if (out.argConv !== undefined) out.argConv = [...out.argConv];
  } else if (out.k === "callIndirect") {
    out.args = [...out.args];
  } else if (out.k === "concatN") {
    out.pieces = [...out.pieces];
  } else if (out.k === "allocStruct") {
    out.fields = out.fields.map((f) => ({ ...f }));
  } else if (out.k === "allocEnum" || out.k === "enumInit") {
    out.payloads = out.payloads.map((p2) => ({ ...p2 }));
  } else if (out.k === "allocClosure") {
    out.captures = out.captures.map((c) => ({ ...c }));
  } else if (out.k === "groupInit") {
    out.fields = out.fields.map((f) => ({ ...f }));
  }
  return out;
}

/**
 * Build the group loop + verbatim tail for one recognized counting loop.
 * The grouped bound `start + ((n - start) & -2)` wraps exactly like the
 * original count: for n <= start it lands below the start and the group runs
 * zero iterations, and the tail (the original loop verbatim) takes the
 * remainder — every k value either copy observes lies inside the original
 * loop's interval, so bounds proofs the range analysis renamed hold unchanged
 * (the law lcgunroll.ts states for its clones).
 *
 * Both copies of the body get FRESH destination locals for their write-once
 * temps. A shallow clone would share the original's temp slots, making every
 * temp multi-write: the emitter's cleanup folds and the temp-local coalescing
 * refuse multi-write locals, so copy 2 would emit fully materialized — the
 * measured +16.5% source-unroll regression is exactly this amplification.
 * Fresh slots keep each copy's temps write-once, and the downstream passes
 * fold both copies independently.
 */
/**
 * A fresh local mirroring an existing one's type descriptor (temps only —
 * non-temp writes are the accumulators and pass through unchanged).
 */
export function cloneLocalOf(fn: IrFunc, orig: number): number {
  const desc = fn.locals[orig]!;
  const index = fn.locals.length;
  fn.locals.push({ ...desc, index, isParam: false });
  return index;
}

/**
 * Clone `source` into `out`: operands first (a produced temp maps to this
 * copy's fresh local; the counter maps to kSub when given; accumulators,
 * receivers and the bound pass through), then a fresh local for the
 * instruction's own write position when it is a temp.
 *
 * The read mapping is TOTAL over the instruction kinds a recognized loop
 * body can carry (every pre-rc-insert kind with a local operand): the
 * write side below renames any temp row's destination whatever its kind,
 * so a kind whose reads skipped the map would leave the copy's reads
 * pointing at the ORIGINAL's rows — rows the copy never writes. That
 * mismatch was exactly the E0900 the oir counting unroll hit on a
 * fn-value-call body (the substrate's recognition admits `loadField` and
 * `callIndirect` where the legacy MIR recognition admitted only scalars
 * and element gets, and this map predated them): the callee's loadLocal
 * was renamed per copy while the loadField container and the callIndirect
 * callee/slot kept reading the stale rows. The nested-flow kinds stay
 * absent by law, not by omission — every recognition refuses a body with
 * `if`/`while`/`switch`/`blockScope` (the oir shape demands one flat body
 * block), and `dupReg` is rc-insert's own spelling, which runs after
 * every unroll.
 */
export function cloneInto(
  fn: IrFunc,
  source: IrInstr[],
  kSub: number | undefined,
  k: number,
  out: IrInstr[],
): void {
  const map = new Map<number, number>();
  const operand = (l: number): number => {
    const hit = map.get(l);
    if (hit !== undefined) return hit;
    return kSub !== undefined && l === k ? kSub : l;
  };
  for (const ins of source) {
    const clone = cloneInstr(ins);
    switch (clone.k) {
      case "loadLocal":
      case "storeLocal":
      case "dup":
      case "closureKeepAlive":
        clone.src = operand(clone.src);
        break;
      case "declareLocal":
        if (clone.init !== undefined) clone.init = operand(clone.init);
        break;
      case "binop":
        clone.lhs = operand(clone.lhs);
        clone.rhs = operand(clone.rhs);
        break;
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        clone.src = operand(clone.src);
        break;
      case "call":
        for (let i = 0; i < clone.args.length; i++) clone.args[i] = operand(clone.args[i]!);
        break;
      case "callIndirect":
        clone.callee = operand(clone.callee);
        clone.slot = operand(clone.slot);
        for (let i = 0; i < clone.args.length; i++) clone.args[i] = operand(clone.args[i]!);
        break;
      case "enumTag":
      case "loadField":
      case "drop":
      case "dropField":
        clone.local = operand(clone.local);
        break;
      case "loadPayload":
        clone.local = operand(clone.local);
        clone.slot = operand(clone.slot);
        break;
      case "storeField":
        clone.local = operand(clone.local);
        clone.src = operand(clone.src);
        break;
      case "loadPacked":
        clone.addr = operand(clone.addr);
        break;
      case "storePacked":
        clone.addr = operand(clone.addr);
        clone.src = operand(clone.src);
        break;
      case "allocDyn":
        clone.payload = operand(clone.payload);
        break;
      case "concatN":
        for (let i = 0; i < clone.pieces.length; i++) clone.pieces[i] = operand(clone.pieces[i]!);
        break;
      case "allocStruct":
        for (const field of clone.fields) field.src = operand(field.src);
        break;
      case "allocEnum":
      case "enumInit":
        for (const payload of clone.payloads) payload.src = operand(payload.src);
        break;
      case "allocClosure":
        for (const capture of clone.captures) capture.src = operand(capture.src);
        break;
      case "simdSplat":
      case "simdExtractLane":
        clone.src = operand(clone.src);
        break;
      case "simdReplaceLane":
        clone.src = operand(clone.src);
        clone.value = operand(clone.value);
        break;
      case "simdBitSelect":
        clone.a = operand(clone.a);
        clone.b = operand(clone.b);
        clone.mask = operand(clone.mask);
        break;
      case "simdShuffle":
        clone.a = operand(clone.a);
        clone.b = operand(clone.b);
        break;
      case "groupInit":
        // The assembled scalars move into the copy: a counter operand inside
        // a member slot must map like any other read.
        for (let i = 0; i < clone.fields.length; i++) clone.fields[i]!.src = operand(clone.fields[i]!.src);
        break;
      case "groupGet":
        // The group itself is never a temp nor the counter; mapped for
        // completeness only.
        clone.src = operand(clone.src);
        break;
      case "groupSet":
        // The written scalar moves; the group operand is a user binding.
        clone.src = operand(clone.src);
        break;
      case "return":
        // A recognized body is flat and never returns; mapped so the switch
        // stays total over the kinds that can ever reach this walk.
        if (clone.src !== undefined) clone.src = operand(clone.src);
        break;
      default:
        break;
    }
    const w = writerOf(clone);
    if (w !== undefined && fn.locals[w]!.isTemp) {
      const fresh = cloneLocalOf(fn, w);
      map.set(w, fresh);
      writeDstOf(clone, fresh);
    }
    out.push(clone);
  }
}

/** The dst field name per instruction kind (declareLocal writes `local`). */
function writeDstOf(instr: IrInstr, fresh: number): void {
  if (instr.k === "declareLocal") instr.local = fresh;
  else (instr as { dst?: number }).dst = fresh;
}

/**
 * Build the straight-line full unroll for one constant-trip counting loop:
 * one counter const + one body copy per trip value (fresh temps per copy —
 * the same single-write law the 2x group's copies obey), then one store of
 * the counter's exact exit value `bound`. There is no tail: the trip is the
 * whole count, and the original's exit state (the first k that fails the
 * condition) is exactly `bound` because the trip is positive.
 */
function buildFull(
  fn: IrFunc,
  start: number,
  bound: number,
  k: number,
  body1: IrInstr[],
  newLocal: (name: string) => number,
): IrInstr[] {
  const out: IrInstr[] = [];
  for (let c = start; c < bound; c++) {
    const kSub = newLocal("$unroll.k");
    out.push({ k: "const", dst: kSub, wasm: "i32", value: c });
    cloneInto(fn, body1, kSub, k, out);
  }
  const endTmp = newLocal("$unroll.end");
  out.push({ k: "const", dst: endTmp, wasm: "i32", value: bound });
  out.push({ k: "storeLocal", dst: k, src: endTmp, wasm: "i32" });
  return out;
}

function buildUnrolled(
  fn: IrFunc,
  loop: Extract<IrInstr, { k: "while" }>,
  start: number,
  n: number,
  k: number,
  body1: IrInstr[],
  newLocal: (name: string) => number,
): IrInstr[] {
  const prelude: IrInstr[] = [];
  const konst = (v: number): number => {
    const dst = newLocal("$unroll.c");
    prelude.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const load = (src: number): number => {
    const dst = newLocal("$unroll.l");
    prelude.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const binop = (op: "add" | "sub" | "and", lhs: number, rhs: number): number => {
    const dst = newLocal("$unroll.t");
    prelude.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  // -- the grouped bound: start + ((n - start) & -2), wrapping i32. ---------
  let groupedBound: number;
  if (start === 0) {
    groupedBound = binop("and", load(n), konst(-2));
  } else {
    const off = binop("sub", load(n), konst(start));
    groupedBound = binop("add", binop("and", off, konst(-2)), konst(start));
  }


  // -- the group body: copy 1 (k), the `k + 1` producers, copy 2 (k + 1), ----
  //    then one `k += 2`.
  const groupBody: IrInstr[] = [];
  const gConst = (v: number): number => {
    const dst = newLocal("$unroll.c");
    groupBody.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const gLoad = (src: number): number => {
    const dst = newLocal("$unroll.l");
    groupBody.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const gBinop = (op: "add", lhs: number, rhs: number): number => {
    const dst = newLocal("$unroll.t");
    groupBody.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  cloneInto(fn, body1, undefined, k, groupBody);
  const tOne = gConst(1);
  const tK = gLoad(k);
  const kPlus1 = gBinop("add", tK, tOne);
  cloneInto(fn, body1, kPlus1, k, groupBody);

  const tTwo = gConst(2);
  const tK2 = gLoad(k);
  const tUp = gBinop("add", tK2, tTwo);
  groupBody.push({ k: "storeLocal", dst: k, src: tUp, wasm: "i32" });

  // -- the group loop. --------------------------------------------------------
  const condG = newLocal("$unroll.cond");
  const gL = newLocal("$unroll.l");
  const gR = newLocal("$unroll.l");
  const condInstrs: IrInstr[] = [
    { k: "loadLocal", dst: gL, src: k, wasm: "i32" },
    { k: "loadLocal", dst: gR, src: groupedBound, wasm: "i32" },
    { k: "binop", dst: condG, op: "lt", wasm: "i32", lhs: gL, rhs: gR },
  ];
  const groupWhile: IrInstr = { k: "while", condInstrs, cond: condG, body: groupBody };

  // -- the tail: a verbatim clone of the original body and condition (the ----
  //    original loop node is replaced, so its temp locals stay single-write
  //    and every fold still sees them once).
  const tailCond = loop.condInstrs.map(cloneInstr);
  const tailBody = loop.body.map(cloneInstr);
  const tailWhile: IrInstr = { k: "while", condInstrs: tailCond, cond: loop.cond, body: tailBody };

  return [...prelude, groupWhile, tailWhile];
}
