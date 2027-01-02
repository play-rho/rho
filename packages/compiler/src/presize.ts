/**
 * Computed-fill pre-sizing: `fresh array + counting push loop storing one
 * computed scalar per iteration` trades its doubling push sequence for one
 * exact-capacity allocation plus unchecked element stores.
 *
 * The shape is the computed-fill idiom —
 *
 *   let xs: Array[f32] = Array.new();
 *   let mut i = 0;
 *   while i < n {
 *     state = state * A + C;      // any flat scalar computation
 *     xs.push(f(state, i));
 *     i += 1;
 *   }
 *
 * — which pays one push call per element: three header loads (len, cap,
 * data), the capacity compare-and-branch, the store, the length bump, and —
 * across the fill — the whole doubling growth chain, whose retired buffers
 * push the peak bump high-water to roughly twice the final buffer. The
 * rewrite replaces the allocation call with
 * the preallocating constructor the language already exposes
 * (`Type.new(n)` — the `rho_array_new_cap*` / `rho_bytes_new_cap`
 * prealloc constructors), and each push with the bounds-proven
 * `*_set_unchecked` element store the elision family uses; the length word is
 * written once after the loop from the counter's final value, which is
 * exactly `max(0, n)` for the canonical shape. Downstream, the loop hoist
 * lifts the data pointer into the prologue and strength reduction turns the
 * store's `data + i*stride` into one loop-carried address register, so a
 * rewritten fill body converges on the same code the hand-spelled
 * `Type.new(n)` + `setUnchecked` program produces.
 *
 * Soundness law — the rewrite fires only where the loop provably stores every
 * slot exactly once with the values the pushes would have stored, so the
 * final {len, cap, data} state equals the push sequence's modulo allocation
 * timing. Allocation timing is not observable (the same law the bulk-fill
 * rewrite pinned: `cap` feeds only allocation sizes — growth decisions and
 * the disposal walk's free size — and "allocation timing is not observable"
 * is that family's accepted contract; see bulkfill.ts). The one boundary the
 * exact-capacity family accepts: under a host-pinned `maxPages`, one big
 * allocation and the doubling sequence can disagree about WHICH of them
 * succeeds at the margin (perf10 surveyed this for fir's fill and refused an
 * unguarded rewrite; the bulk-fill helper carries the same boundary,
 * and the accepted resolution is that a program too big for its ceiling
 * traps under either allocation strategy). The laws:
 *
 * - The array is FRESH: `rho_array_new*` / `rho_bytes_new` in the same list,
 *   its result consumed by the one declare of the receiver local, nothing
 *   else between the allocation and the loop except flat scalar writes that
 *   never touch the receiver or the bound (fir's `state` init rides here).
 *   No alias could have reached the object: it had no readers before its
 *   declare.
 * - The loop is the canonical counting shape, straight-line: the condition is
 *   exactly `i < n` over plain loads (i starts at the constant 0, so push #k
 *   lands at slot k and the store at slot i agrees element for element), the
 *   body is flat scalar code containing exactly one call — the push, whose
 *   receiver traces to the fresh local — and exactly one write to the
 *   counter, the step. No `break`/`continue`/`return`/nesting exists to skip
 *   or duplicate an iteration, so the loop runs exactly max(0, n) times,
 *   appending one element per run: slots [0, max(0, n)) each exactly once,
 *   final length max(0, n). The counter's init and step are kept verbatim,
 *   so every read of the counter anywhere (including the final-value length
 *   store this pass adds) sees the values the push loop produced.
 * - The bound is stable: the counter's compare operand `n` is written nowhere
 *   in the span, the condition, or the body, and at most once in the whole
 *   function (before the allocation), so the value the new_cap call receives
 *   is the value every condition evaluation reads. A loop whose bound moves
 *   (`while i < n { ...; n -= 1 }`) keeps its pushes. The bound may also BE a
 *   slice view's length word (`while i < s.len()`, the view's own law): the
 *   words are a value struct's function-local copies, so the rewrite
 *   materializes the word once before the allocation — the root's stability
 *   law (never written in the span, condition or body, at most one write in
 *   the function) makes the hoisted read the value every iteration compares.
 * - Every body instruction is scalar: consts, plain loads, scalar arithmetic
 *   (binop/unop), casts (`as`, `toBits` — convert/convertInt/reinterpret),
 *   write-once temps and the counter's step. Nothing heap-typed (checked on
 *   the locals themselves, which also refuses the allocation and concat instruction values),
 *   no other call, no object-field reads that trace to the receiver. A
 *   heap-valued push (`Array[string]` fills) keeps its pushes: the element's
 *   reference counting belongs to rc-insert's call shapes, not to a raw
 *   store.
 * - The pushed value resolves to a non-heap local. Its computation is
 *   arbitrary — unlike bulkfill.ts, which requires one uniform constant so a
 *   `memory.fill` can paint it, this pass keeps the loop and lets every
 *   element keep its own computed value; that is exactly the fir/fnv fill
 *   shape bulkfill documents as out of its reach.
 *
 * The rewritten region is ordinary code to rc-insert (a heap producer
 * consumed by a declare, borrowed-receiver element stores it renames to the
 * `_b` twins, a scalar storeField) and the balance verifier re-checks it like
 * any other function. Runs after the bulk-fill and bulk-copy rewrites —
 * whose uniform-constant fills keep their one-instruction `memory.fill`, and
 * whose copied shapes this pass never touches — and before rc-insert, in the
 * same post-elision window as the family.
 *
 * One composition falls out of the store shape for free: the LCG recurrence
 * unroll's law demands an element-store call (`rho_*_set`), so a push-formed
 * fill never grouped on master — but a presized one does. The unroll clones
 * this pass's store segment per group element and substitutes the counter
 * through the index copy the rewrite emits (args naming the counter directly
 * would clone unstepped), so an LCG-recursive computed fill now groups four
 * elements per serial multiply. That unroll is the second wall lever on
 * fir/fnv besides the push-call elimination itself.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";
import { writeFactsOf, type AnalysisCache } from "./analyses.js";
import { applyListEdits, collectWrites, walkInstrs, writerOf, type ListEdit } from "./irwalk.js";
import { isSlice } from "./types.js";

/** Allocation call -> the preallocating constructor that replaces it. */
const CAP_NEW_OF: ReadonlyMap<string, string> = new Map([
  ["rho_array_new", "rho_array_new_cap"],
  ["rho_array_new8", "rho_array_new_cap8"],
  ["rho_array_new8f", "rho_array_new_cap8f"],
  ["rho_array_new1", "rho_array_new_cap1"],
  ["rho_bytes_new", "rho_bytes_new_cap"],
]);

/** Slot stride per preallocating constructor. */
const STRIDE_OF_CAP: ReadonlyMap<string, number> = new Map([
  ["rho_array_new_cap", 4],
  ["rho_array_new_cap8", 8],
  ["rho_array_new_cap8f", 8],
  ["rho_array_new_cap1", 1],
  ["rho_bytes_new_cap", 1],
]);

/**
 * Slot stride per push call, keyed by the helper's base name (suffixes
 * stripped). The stride must equal the allocation's, or the store addressing
 * would not match the element layout.
 */
const STRIDE_OF_PUSH: ReadonlyMap<string, number> = new Map([
  ["rho_array_push", 4],
  ["rho_array_push8", 8],
  ["rho_array_push8f", 8],
  ["rho_array_push1", 1],
  ["rho_bytes_push", 1],
]);

/** Push base name -> the bounds-proven element store that replaces it. */
const SET_OF_PUSH: ReadonlyMap<string, string> = new Map([
  ["rho_array_push", "rho_array_set_unchecked"],
  ["rho_array_push8", "rho_array_set8_unchecked"],
  ["rho_array_push8f", "rho_array_set8f_unchecked"],
  ["rho_array_push1", "rho_array_set1_unchecked"],
  ["rho_bytes_push", "rho_bytes_set_unchecked"],
]);

/** Strip the `_b` / `_unchecked` suffixes rc-insert and the lowerer add. */
function baseName(func: string): string {
  let base = func;
  if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
  if (base.endsWith("_b")) base = base.slice(0, -2);
  return base;
}

export function presizeComputedFills(module: IrModule, analyses?: AnalysisCache): void {
  for (const fn of module.funcs) {
    rewriteFunc(fn, analyses);
  }
}

function rewriteFunc(fn: IrFunc, analyses?: AnalysisCache): void {
  // Function-wide write facts (the shared analysis, analyses.ts): the value
  // and receiver chases follow write-once locals only.
  const { counts, producerOf } = writeFactsOf(fn, analyses);

  /** Does `local`'s value flow to `target` through write-once copies? */
  const tracesTo = (local: number, target: number): boolean => {
    let node = local;
    for (let s = 0; s <= counts.length; s++) {
      if (node === target) return true;
      const ins = counts[node] === 1 ? producerOf.get(node) : undefined;
      if (ins?.k === "loadLocal") node = ins.src;
      else if (ins?.k === "declareLocal" && ins.init !== undefined) node = ins.init;
      else if (ins?.k === "storeLocal") node = ins.src;
      else return false;
    }
    return false;
  };

  /** The counter's init must be the constant 0 (fill from the empty array). */
  const constOf = (local: number): { v: number | bigint; wasm: string } | undefined => {
    let node = local;
    for (let s = 0; s <= counts.length; s++) {
      const ins = counts[node] === 1 ? producerOf.get(node) : undefined;
      if (ins?.k === "const") return { v: ins.value, wasm: ins.wasm };
      if (ins?.k === "loadLocal") node = ins.src;
      else if (ins?.k === "declareLocal" && ins.init !== undefined) node = ins.init;
      else if (ins?.k === "storeLocal") node = ins.src;
      else return undefined;
    }
    return undefined;
  };

  /**
   * The body's scalar allow-list. Everything heap-typed is refused through
   * the locals themselves (the heap check below), which also refuses the
   * allocation and string-concat instructions no list would cover.
   */
  const isScalarKind = (instr: IrInstr): boolean =>
    instr.k === "const" ||
    instr.k === "loadLocal" ||
    instr.k === "binop" ||
    instr.k === "unop" ||
    instr.k === "convert" ||
    instr.k === "convertInt" ||
    instr.k === "reinterpret" ||
    instr.k === "declareLocal";

  /** Every local slot an instruction names, operands and destinations. */
  const localOperands = (instr: IrInstr): number[] => {
    switch (instr.k) {
      case "const":
      case "loadStaticString":
        return instr.dst !== undefined ? [instr.dst] : [];
      case "loadLocal":
      case "unop":
      case "convert":
      case "convertInt":
      case "reinterpret":
        return [instr.dst, instr.src];
      case "storeLocal":
        return [instr.dst, instr.src];
      case "declareLocal":
        return instr.init !== undefined ? [instr.local, instr.init] : [instr.local];
      case "binop":
        return [instr.dst, instr.lhs, instr.rhs];
      case "simdSplat":
        return [instr.dst, instr.src];
      case "simdExtractLane":
        return [instr.dst, instr.src];
      case "simdReplaceLane":
        return [instr.dst, instr.src];
      case "simdBitSelect":
        return [instr.dst, instr.a, instr.b, instr.mask];
      case "simdShuffle":
        return [instr.dst, instr.a, instr.b];
      case "enumTag":
        return [instr.dst, instr.local];
      case "loadField":
      case "loadPayload":
        return [instr.dst, instr.local];
      case "storeField":
        return [instr.local, instr.src];
      default:
        return [];
    }
  };

  type Job = {
    list: IrInstr[];
    allocPos: number;
    whilePos: number; // inclusive: the while's position
    recv: number;
    recvTemp: number;
    capNew: string;
    stride: number;
    wantsTag: boolean;
    tagLocal: number | undefined;
    nLocal: number;
    /** The slice view whose len word IS the bound (`while i < s.len()`). */
    nSlice: number;
    counter: number;
    loop: Extract<IrInstr, { k: "while" }>;
    pushPos: number; // the push call's index in loop.body
    push: Extract<IrInstr, { k: "call" }>;
  };
  const jobs: Job[] = [];

  walkInstrs(fn.body, (instr, list, allocPos) => {
    if (instr.k !== "call") return;
    const capNew = CAP_NEW_OF.get(instr.func);
    if (capNew === undefined || instr.dst === undefined) return;
    const stride = STRIDE_OF_CAP.get(capNew)!;

    // -- walk forward: the receiver's declare, the counter's init, the while.
    let recv = -1;
    const recvTemp = instr.dst;
    let whilePos = -1;
    /** Every local written between the allocation and the loop. */
    const spanWrites = new Map<number, IrInstr>();
    for (let p = allocPos + 1; p < list.length; p++) {
      const ins = list[p]!;
      if (ins.k === "while") {
        whilePos = p;
        break;
      }
      if (ins.k === "declareLocal" && ins.init === recvTemp) {
        if (recv >= 0) return; // a second declare of the temp: not the shape
        recv = ins.local;
        continue;
      }
      // Only flat scalar writes may sit between (other locals' inits ride
      // here — fir's `state` — as long as they never touch the receiver or
      // the bound).
      if (!isScalarKind(ins) && ins.k !== "storeLocal") return;
      const w = writerOf(ins);
      if (w === undefined) return;
      if (w === recv || w === recvTemp) return; // the receiver is re-written
      spanWrites.set(w, ins);
    }
    if (recv < 0 || whilePos < 0 || spanWrites.size === 0) return;

    // -- the loop's counter: the local the condition loads and compares. The
    //    bound rides a fresh load (`while i < n`) — or a SLICE VIEW's length
    //    word (`while i < s.len()`: load, groupGet of member 2, compare —
    //    the view's own law: the words are a value struct's function-local
    //    copies, so the per-iteration read is a snapshot no store can reach
    //    while the root stays unwritten).
    const loop = list[whilePos] as Extract<IrInstr, { k: "while" }>;
    const cond = loop.condInstrs;
    const cmp = cond[cond.length - 1]!;
    // The condition's spellings: the lowerer's three-instruction form over
    // fresh loads, the slice-len read (four instructions), and the
    // structured-SSA materializer's one-instruction direct-row compare — the
    // legalization dissolves the loads, so the counter and the bound ARE the
    // compared slots.
    const direct = cond.length === 1;
    const counterLoad = cond[0] as Extract<IrInstr, { k: "loadLocal" }>;
    if (direct) {
      if (cmp.k !== "binop" || cmp.op !== "lt" || cmp.wasm !== "i32" || cmp.lhs === cmp.rhs) {
        return;
      }
    } else if (
      cond.length !== 3 && cond.length !== 4 ||
      counterLoad.k !== "loadLocal" ||
      cmp.k !== "binop" ||
      cmp.op !== "lt" ||
      cmp.wasm !== "i32" ||
      cmp.lhs !== counterLoad.dst ||
      cmp.rhs !== (cond[cond.length - 2] as { dst: number }).dst
    ) {
      return;
    }
    const counter = direct ? cmp.lhs : counterLoad.src;
    let nLocal = -1;
    let nSlice = -1;
    if (direct) {
      nLocal = cmp.rhs;
    } else if (cond.length === 3) {
      if (cond[1]!.k !== "loadLocal") return;
      nLocal = (cond[1] as Extract<IrInstr, { k: "loadLocal" }>).src;
    } else {
      // The slice-len spelling: the len word read must resolve to a slice
      // root whose words are stable for the whole region — no write in the
      // span, the condition or the body, and at most one write in the whole
      // function (its declare; a parameter has none). The rewrite then
      // materializes the word once before the allocation, exactly the value
      // every condition evaluation reads.
      const loadT = cond[1]!;
      const read = cond[2] as Extract<IrInstr, { k: "groupGet" }>;
      if (loadT.k !== "loadLocal" || read.k !== "groupGet" || read.member !== 2 || read.wasm !== "i32") return;
      let node = loadT.src;
      let root = -1;
      for (let s = 0; s <= counts.length; s++) {
        if (isSlice(fn.locals[node]?.type ?? { kind: "error" })) {
          root = node;
          break;
        }
        const ins = counts[node] === 1 ? producerOf.get(node) : undefined;
        if (ins?.k === "loadLocal") node = ins.src;
        else if (ins?.k === "declareLocal" && ins.init !== undefined) node = ins.init;
        else if (ins?.k === "storeLocal") node = ins.src;
        else break;
      }
      if (root < 0) return;
      nSlice = root;
    }
    if (nLocal >= 0 && (nLocal === counter || nLocal === recv || nLocal === recvTemp)) return;
    // A bound written between the allocation and the loop would make the
    // constructor's capacity argument (read at the allocation) disagree with
    // the value every condition evaluation sees.
    if (nLocal >= 0 && spanWrites.has(nLocal)) return;
    if (nSlice >= 0 && spanWrites.has(nSlice)) return;

    // The counter is written exactly twice — its init in the span and its
    // step in the body. More span writes to it are a second init (not the
    // canonical shape).
    const counterSpanWrites = spanWrites.has(counter) ? 1 : 0;
    if (counterSpanWrites !== 1) return;
    const initWrite = spanWrites.get(counter)!;
    let initChase = -1;
    if (initWrite.k === "declareLocal") initChase = initWrite.init ?? -1;
    else if (initWrite.k === "storeLocal") initChase = initWrite.src;
    if (initChase < 0 || initChase === counter) return;
    const zero = constOf(initChase);
    if (zero === undefined || zero.wasm !== "i32" || typeof zero.v !== "number" || zero.v !== 0) {
      return;
    }

    // The bound is stable: at most one write in the whole function, and that
    // write sits before the allocation (the span, condition and body checks
    // above refused the rest), so the value the constructor receives is the
    // value every condition evaluation reads. The slice-len spelling needs
    // the same stability for the view's ROOT local (the word the rewrite
    // materializes is the word every condition evaluation reads).
    if (nLocal >= 0 && (counts[nLocal] ?? 0) > 1) return;
    if (nSlice >= 0) {
      if ((counts[nSlice] ?? 0) > 1) return;
      const inLoopWrites = new Set<number>();
      collectWrites(loop.body, inLoopWrites);
      collectWrites(loop.condInstrs, inLoopWrites);
      if (inLoopWrites.has(nSlice)) return;
    }

    // -- body: flat scalar code, exactly one call (the push), one counter
    //    step (+1), every value non-heap. Nesting or control flow of any kind
    //    refuses the rewrite (an iteration must never be skipped or doubled).
    let push: Extract<IrInstr, { k: "call" }> | undefined;
    let pushPos = -1;
    let stepWrites = 0;
    /** The body position of the instruction that writes the counter (the
     * step's storeLocal, or the direct binop spelling) — the order law's
     * subject below. */
    let stepPos = -1;
    let stepBinDirect: Extract<IrInstr, { k: "binop" }> | undefined;
    for (let bIdx = 0; bIdx < loop.body.length; bIdx++) {
      const b = loop.body[bIdx]!;
      if (b.k === "call") {
        if (push !== undefined) return; // two calls: not the one-push shape
        push = b;
        pushPos = bIdx;
        continue;
      }
      if (b.k === "storeLocal" && b.dst === counter) {
        if (stepPos < 0) stepPos = bIdx;
        stepWrites++;
        continue;
      }
      if (b.k === "binop" && b.dst === counter) {
        // The direct-store step spelling (the materializer writes the
        // counter's slot in place). Its +1 meaning is priced below.
        if (stepPos < 0) stepPos = bIdx;
        stepWrites++;
        stepBinDirect = b;
        continue;
      }
      // A moving bound: any write to it, either spelling.
      const bw = writerOf(b);
      if (bw !== undefined && (bw === nLocal || bw === nSlice)) return;
      if (!isScalarKind(b) && b.k !== "storeLocal") return; // nesting, control flow: refuse
      // Nothing heap-typed rides the computation: the element store writes a
      // raw slot, so every value and temp must be a plain scalar (this also
      // refuses allocation and string-concat flows, whose destinations are
      // heap). The one exempt operand is the receiver itself: the shape's own
      // `loadLocal temp <- recv` plumbing reads the heap local every
      // iteration and rc-insert's borrow fold consumes exactly that pair.
      for (const l of localOperands(b)) {
        if (fn.locals[l]?.heap === true && !tracesTo(l, recv)) return;
      }
      // No object-field read that traces back to the receiver: a `len()` or
      // `get()` on the filling array observes the push loop's own header
      // traffic (the length growing), which the rewritten shape does not
      // reproduce. The type system keeps user field reads off arrays, so
      // this only ever fires on a shape that is already not the idiom.
      if (b.k === "loadField" || b.k === "loadPayload" || b.k === "enumTag") {
        if (tracesTo((b as { local: number }).local, recv)) return;
      }
    }
    if (push === undefined || stepWrites !== 1) return;
    // The order law: the store's index is a copy of the counter taken AT the
    // push's position, so the copy means "the push's index" only when the
    // step runs after the push in every iteration (flat body, so list order
    // is execution order) — the canonical spelling, where the pre-step
    // counter equals the array's current length. A step BEFORE the push
    // makes the copy read the post-step value while the push still lands at
    // the pre-step index: every store one element late, element 0 never
    // written, the last store past the capacity — the off-by-one fill the
    // step-before-push pin (packages/compiler/test/presize.test.ts) holds
    // the rewrite to. The order refuses the rewrite and the pushes stay.
    if (stepPos < pushPos) return;
    const pushBase = STRIDE_OF_PUSH.get(baseName(push.func));
    if (pushBase === undefined || pushBase !== stride) return;
    if (push.args.length !== 2) return;
    if (!tracesTo(push.args[0]!, recv)) return;
    const valLocal = push.args[1]!;
    if (fn.locals[valLocal]?.heap === true) return; // heap elements keep their pushes
    if (push.dst !== undefined) return; // a push produces nothing

    // The allocation call's own arity must be the plain constructor's: one
    // tag argument for the array flavors, none for Bytes.
    const wantsTag = capNew !== "rho_bytes_new_cap";
    if (wantsTag !== (instr.args.length === 1)) return;

    // The step's meaning: counter = counter + 1 — the lowerer's spelling
    // (a storeLocal of a write-once `counter + 1` temp) or the
    // structured-SSA materializer's direct store (the binop writes the
    // counter's slot itself, so its own operands carry the meaning).
    let bin: { op: string; wasm: string; lhs: number; rhs: number } | undefined;
    if (stepBinDirect !== undefined) {
      bin = stepBinDirect;
    } else {
      const stepWrite = loop.body.find(
        (b) => b.k === "storeLocal" && (b as { dst: number }).dst === counter,
      ) as Extract<IrInstr, { k: "storeLocal" }>;
      const prod = producerOf.get(stepWrite.src);
      if (prod?.k !== "binop") return;
      bin = prod;
    }
    if (bin.op !== "add" || bin.wasm !== "i32") return;
    const l = constOf(bin.lhs);
    const r = constOf(bin.rhs);
    const isOne = (x: { v: number | bigint; wasm: string } | undefined): x is { v: number; wasm: "i32" } =>
      x !== undefined && x.wasm === "i32" && typeof x.v === "number" && x.v === 1;
    if (isOne(r) && tracesTo(bin.lhs, counter)) {
      // counter + 1
    } else if (isOne(l) && tracesTo(bin.rhs, counter)) {
      // 1 + counter
    } else {
      return;
    }

    jobs.push({
      list,
      allocPos,
      whilePos,
      recv,
      recvTemp,
      capNew,
      stride,
      wantsTag,
      tagLocal: instr.args.length > 0 ? instr.args[0] : undefined,
      nLocal,
      nSlice,
      counter,
      loop,
      pushPos,
      push,
    });
  });

  // Collect each job's edits in original indices, then compact each touched
  // list once. Jobs never overlap: a fill region's span refuses every nested
  // list shape, and jobs in different lists edit different arrays.
  jobs.sort((a, b) => (a.list === b.list ? a.allocPos - b.allocPos : 0));
  const listEdits = new Map<IrInstr[], ListEdit[]>();
  const editAt = (list: IrInstr[], edit: ListEdit): void => {
    const edits = listEdits.get(list);
    if (edits === undefined) listEdits.set(list, [edit]);
    else edits.push(edit);
  };
  for (const job of jobs) {
    // The slice-len spelling materializes the view's word once, right before
    // the allocation (the cond re-reads it per iteration; the root's
    // stability law proved every read agrees) — the constructor's capacity
    // argument is that hoisted read.
    let bound = job.nLocal;
    let allocInsert: IrInstr[] = [];
    if (job.nSlice >= 0) {
      const lenTemp = fn.locals.length;
      fn.locals.push({
        index: lenTemp,
        name: "$presize.viewLen",
        type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
        wasm: "i32",
        heap: false,
        isParam: false,
        isTemp: true,
      });
      allocInsert.push({ k: "groupGet", dst: lenTemp, src: job.nSlice, member: 2, wasm: "i32" });
      bound = lenTemp;
    }
    // The allocation takes the bound as its capacity argument; the tag rides
    // first exactly like the plain constructor's. The rewritten call carries
    // none of the original's optional call decorations.
    const alloc = job.list[job.allocPos] as Extract<IrInstr, { k: "call" }>;
    allocInsert.push({
      k: "call",
      ...(alloc.dst !== undefined ? { dst: alloc.dst } : {}),
      func: job.capNew,
      args: job.wantsTag ? [job.tagLocal!, bound] : [bound],
    });
    editAt(job.list, { pos: job.allocPos, deleteCount: 1, insert: allocInsert });

    // Each push becomes the bounds-proven element store at the counter's
    // index; the call shape (receiver temp feeding the store) is the one
    // rc-insert's borrowed-call rewrite already folds for the elision
    // family's renamed sites. The push's own argument conversion for the
    // value (the f32-bits spelling) moves to the set's value position
    // unchanged. Array sets carry one more argument than the push — the
    // heap-element flag the lowerer's own sets pass — and this pass only
    // ever stores non-heap elements (the body's heap law), so the flag is a
    // fresh constant 0, emitted once right before the store.
    const flagTemp = fn.locals.length;
    fn.locals.push({
      index: flagTemp,
      name: "$presize.heapFlag",
      type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
      wasm: "i32",
      heap: false,
      isParam: false,
      isTemp: true,
    });
    const setFunc = SET_OF_PUSH.get(baseName(job.push.func))!;
    const isBytes = setFunc === "rho_bytes_set_unchecked";
    const valConv = job.push.argConv?.[1];
    // The store's index rides its own write-once copy of the counter — the
    // exact shape the lowerer's `a.set(i, v)` emits — because the LCG
    // recurrence unroll downstream clones the store segment once per group
    // element and substitutes the counter through those copies (args that
    // name the counter directly would clone unstepped and store every group
    // element at one slot).
    const idxTemp = fn.locals.length;
    fn.locals.push({
      index: idxTemp,
      name: "$presize.idx",
      type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
      wasm: "i32",
      heap: false,
      isParam: false,
      isTemp: true,
    });
    editAt(job.loop.body, {
      pos: job.pushPos,
      deleteCount: 1,
      insert: [
        { k: "const", dst: flagTemp, wasm: "i32", value: 0 },
        { k: "loadLocal", dst: idxTemp, src: job.counter, wasm: "i32" },
        {
          k: "call",
          func: setFunc,
          args: isBytes
            ? [job.push.args[0]!, idxTemp, job.push.args[1]!]
            : [job.push.args[0]!, idxTemp, job.push.args[1]!, flagTemp],
          ...(valConv !== undefined ? { argConv: [undefined, undefined, valConv] } : {}),
          elided: true, // the index is proven in bounds by the loop shape
        },
      ],
    });

    // The length word once, right after the loop, from the counter's final
    // value: the canonical shape exits with i == max(0, n), the length the
    // pushes would have left. storeField does not consume its source, so the
    // counter stays readable.
    editAt(job.list, {
      pos: job.whilePos + 1,
      deleteCount: 0,
      insert: [
        {
          k: "storeField",
          local: job.recv,
          offset: 12,
          wasm: "i32",
          src: job.counter,
        },
      ],
    });
  }
  for (const [list, edits] of listEdits) applyListEdits(list, edits);
}
