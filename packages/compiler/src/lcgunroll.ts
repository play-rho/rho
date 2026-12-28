/**
 * Loop-carried integer recurrence rewriting under a 4x unroll — the
 * chain-breaking transform LLVM applies to wrapping recurrences
 * (a^2/a^3/a^4 constants: s_k = A_k * s0 + C_k with A_k = a^k,
 * C_k = c * (a^(k-1) + ... + 1), exact over the i32 ring because wasm i32
 * arithmetic is a ring). This is the perf-attribution lab's first-ranked
 * lever for the luma kernel (lab/results/perf-attribution.json): the fill
 * loop's `state = state * 1664525 + 1013904223` is one serial imul per byte,
 * and the rewrite leaves one serial multiply per FOUR bytes with the other
 * three independent. The source-level experiment (lab/probes-archive/perf-attribution/
 * luma-lcg4.rho) measured -34% on luma with the golden checksum bit-exact;
 * this pass lands the same transform in the IR.
 *
 * The recognized shape — the LCG fill loop —
 *
 *   let mut s: i32 = <const>;
 *   let mut i = 0;
 *   while i < n {
 *     s = s * a + c;                    // the recurrence, body position 0
 *     <pure scalar temps>               // the value chain from the NEW s
 *     recv.set(i, <scalar expr>);       // exactly one element store
 *     i += 1;
 *   }
 *
 * and its law, clause by clause:
 *
 * - The loop is the canonical counting shape: condition exactly `i < n`
 *   over plain loads, step exactly +1, init an exact numeric constant.
 * - The body is FLAT: no control flow, no returns or jumps, exactly one
 *   call (the store), and it STARTS with the recurrence's step write — a
 *   read of s or the counter before the step belongs to the previous
 *   iteration's value and the substitution model below does not describe
 *   it, so it refuses.
 * - The recurrence reads its own old value through write-once copies and
 *   two exact i32 constants (`s = s * a + c`, either operand order); a
 *   computed multiplier or addend refuses (the A_k/C_k constants would not
 *   be constants).
 * - Every instruction between the step write and the store is pure scalar
 *   (const/load/copy/i32-or-float arithmetic/casts) and reads s and the
 *   counter only through plain loads — both are substituted per element.
 *   Everything else in the segment is re-executed verbatim per element,
 *   which is exact: the original iteration j runs the same instructions on
 *   the same operands.
 * - After the store comes exactly the counter's step. The counter and the
 *   recurrence are dead outside the loop only in the weak sense that their
 *   FINAL values must survive: the rewrite exits with k = max(start, n) and
 *   s advanced (n - max(start, 0)) times — the original's exact exit state —
 *   so later readers see identical values.
 * - The counter step's own producer temps are the ONLY instructions between
 *   the store and the step write. The group rebuilds that step as `k += 4`
 *   and drops the region, so a foreign write there (an `y += 1` the source
 *   spelled between the store and the counter update) would silently leave
 *   the group loop — a wrong value with a green balance verifier — and the
 *   region law refuses the whole shape.
 *
 * The rewrite emits, before the loop: the grouped bound
 * `start + ((n - start) & -4)` (wrapping i32; for n <= start this lands
 * below the start and the group runs zero iterations, exactly like the
 * original), then a GROUP loop of four exact state advances (one serial
 * multiply — into s — plus three independent ones), four clones of the
 * store segment — everything AFTER the step's producer chain, through the
 * store — with s substituted by s_k and the counter by k, k+1, k+2, k+3,
 * and one `k += 4`; then a TAIL loop, a verbatim clone of the original
 * body, for the up-to-three remaining iterations. Every k value the clones
 * observe lies inside the original loop's interval, so bounds elisions the
 * range analysis already renamed hold unchanged.
 *
 * Each clone privately owns every non-heap TEMP the segment writes (a fresh
 * IR local per clone per temp), so the cloned temps stay WRITE-ONCE — the
 * law the temp-local coalescing pass (coalesce.ts) and the emitter's
 * cleanup plan require. Cloning with the original temp names made every
 * segment temp four-times-written: nothing downstream could fold the
 * copies, and the fill loop paid a const/set/get materialization chain per
 * byte. Everything else the segment writes — the receiver's heap copy, a
 * user scalar like fir's `let u = ...` — stays verbatim and SHARED: the
 * clones re-run the same writes in the original order before any read, and
 * the loop exit value is the last executed segment's write, exactly like
 * the original's last iteration. Three laws keep the privatization exact,
 * checked at recognition so a refusal leaves the loop untouched:
 *
 * 1. Segment writers split: a non-heap compiler temp written once in the
 *    segment is privatized (a second write has no single value to rename);
 *    a heap copy or a user scalar stays shared and verbatim.
 * 2. Every segment read is (i) s or k — substituted per element, (ii) a
 *    privatized temp renamed earlier in the same segment, (iii) a shared
 *    local already re-written earlier in this same segment, (iv) a heap
 *    local (verbatim traffic — the clones preserve its relative order), or
 *    (v) a local the loop never writes (the pre-loop value, identical in
 *    every clone, the tail and the exit). Any other read names a PREVIOUS
 *    iteration's value — the exactness the clones cannot reproduce through
 *    privatized temps — and refuses the shape. This also refuses a read of
 *    the step chain's temps (the group replaces that chain with the advance
 *    sequence) and of the condition temps (the group condition has its own).
 * 3. No instruction outside the segment — the condition, the step chain,
 *    the counter step, the enclosing list after the loop — reads a
 *    privatized temp: its writer is per-clone, so an outside reader would
 *    see one clone's value where every original iteration saw its own (a
 *    GVN-shared constant can put a step-chain read on a segment temp).
 *    Shared writers need no scan: their verbatim clones carry the value.
 *
 * Runs after bounds elision and the bulk-fill rewrite (the shapes it
 * matches are the lowerer's, and renamed calls clone verbatim) and before
 * rc-insert, which sees ordinary calls and plain scalar computation and
 * re-checks the balance like any other code.
 */

import { IrFunc, IrInstr, IrLocal, IrModule } from "./ir.js";
import { applyListEdits, writerOf, walkInstrs, type ListEdit } from "./irwalk.js";

/** Element-store base names the single call may have. */
const STORE_BASES: ReadonlySet<string> = new Set([
  "rho_array_set",
  "rho_array_set8",
  "rho_array_set8f",
  "rho_array_set1",
  "rho_bytes_set",
]);





/** The instruction kinds a pure scalar segment may contain. */
function scalarKind(instr: IrInstr): boolean {
  return (
    instr.k === "const" ||
    instr.k === "loadLocal" ||
    instr.k === "storeLocal" ||
    instr.k === "declareLocal" ||
    instr.k === "binop" ||
    instr.k === "unop" ||
    instr.k === "convert" ||
    instr.k === "convertInt" ||
    instr.k === "reinterpret"
  );
}

/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;

/**
 * Every local an instruction reads (the audited read enumeration — the same
 * set coalesce.ts's reads ledger walks, so a read can never be missed by the
 * clone-rename laws below). Heap-base operands (loadField/drop's `local`,
 * storeField's pair) read the local they name like any other; the laws
 * classify by write-and-heap status, not by operand slot.
 */
function instrReads(instr: IrInstr): number[] {
  const reads: number[] = [];
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "simdSplat":
    case "simdExtractLane":
      reads.push(instr.src);
      break;
    case "simdReplaceLane":
      reads.push(instr.src, instr.value);
      break;
    case "simdBitSelect":
      reads.push(instr.a, instr.b, instr.mask);
      break;
    case "simdShuffle":
      reads.push(instr.a, instr.b);
      break;
    case "declareLocal":
      if (instr.init !== undefined) reads.push(instr.init);
      break;
    case "binop":
      reads.push(instr.lhs, instr.rhs);
      break;
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "drop":
    case "dropField":
      reads.push(instr.local);
      break;
    case "storeField":
      reads.push(instr.local, instr.src);
      break;
    case "dupReg":
      reads.push(instr.reg);
      break;
    case "dup":
      reads.push(instr.src);
      break;
    case "call":
      for (const a of instr.args) reads.push(a);
      break;
    case "callIndirect":
      reads.push(instr.callee, instr.slot);
      for (const a of instr.args) reads.push(a);
      break;
    case "if":
    case "while":
    case "switch":
      reads.push(instr.cond);
      break;
    case "return":
      if (instr.src !== undefined) reads.push(instr.src);
      break;
    case "concatN":
      for (const p of instr.pieces) reads.push(p);
      break;
    case "allocStruct":
      for (const f of instr.fields) reads.push(f.src);
      break;
    case "allocEnum":
    case "enumInit":
      for (const p of instr.payloads) reads.push(p.src);
      break;
    case "allocClosure":
      for (const c of instr.captures) reads.push(c.src);
      break;
    case "allocDyn":
      reads.push(instr.payload);
      break;
    case "groupGet":
    case "groupSet":
      reads.push(instr.src);
      break;
    case "groupInit":
      for (const f of instr.fields) reads.push(f.src);
      break;
    default:
      break;
  }
  return reads;
}

export function unrollLcgRecurrences(module: IrModule): void {
  for (const fn of module.funcs) {
    unrollLcgRecurrencesInFunc(fn);
  }
}

/**
 * The pass's per-function treatment, exported for the OIR pass's bail
 * fallback (oir/unroll.ts): a function whose conversion bails takes this
 * body unchanged — exactly one unroll path touches any one function, the
 * same law the constprop step's fallback spells.
 */
export function unrollLcgRecurrencesInFunc(fn: IrFunc): void {
  rewriteFunc(fn);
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
      const hit = counts[node] === 1 ? producerOf.get(node) : undefined;
      if (hit === undefined) return undefined;
      const ins = hit.instr;
      if (ins.k === "const" && ins.wasm === "i32") {
        const v = Number(ins.value);
        return Number.isInteger(v) ? v : undefined;
      }
      if (ins.k === "loadLocal") node = ins.src;
      else if (ins.k === "declareLocal" && ins.init !== undefined) node = ins.init;
      else if (ins.k === "storeLocal") node = ins.src;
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

  walkInstrs(fn.body, (instr, list, loopPos) => {
    if (instr.k !== "while") return;
    const loop = instr;

    // -- condition shape: exactly `i < n` — the lowerer's three-instruction
    //    form over plain loads, or the structured-SSA materializer's
    //    one-instruction direct-row compare (the legalization dissolves the
    //    loads; the compared slots ARE the counter and the bound rows).
    const cond = loop.condInstrs;
    let k: number;
    let n: number;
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
      n = cond[1]!.src;
    } else if (
      cond.length === 1 &&
      cond[0]!.k === "binop" &&
      cond[0]!.op === "lt" &&
      cond[0]!.wasm === "i32" &&
      cond[0]!.lhs !== cond[0]!.rhs
    ) {
      k = cond[0]!.lhs;
      n = cond[0]!.rhs;
    } else {
      return;
    }
    if (n === k) return;
    if (fn.locals[n] === undefined || fn.locals[n]!.heap || fn.locals[n]!.wasm !== "i32") return;

    // -- the counter: init an exact numeric constant, step exactly +1. -------
    let start: number | undefined;
    for (let p = loopPos - 1; p >= 0; p--) {
      const ins = list[p]!;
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
    const body = loop.body;

    // The counter's step: exactly one write to k, in the body's LAST
    // position, `k + 1` through write-once temps. The write is the lowerer's
    // storeLocal of a step temp, or the materializer's direct store (the
    // binop writes the counter's slot itself).
    let kWrites = 0;
    let stepPos = -1;
    let stepDirect: Extract<IrInstr, { k: "binop" }> | undefined;
    for (let p = 0; p < body.length; p++) {
      const ins = body[p]!;
      if (ins.k === "storeLocal" && ins.dst === k) {
        kWrites++;
        stepPos = p;
      } else if (ins.k === "binop" && ins.dst === k) {
        kWrites++;
        stepPos = p;
        stepDirect = ins;
      } else if (writerOf(ins) === k) {
        return; // a declare of the counter inside the body: not the shape
      }
    }
    if (kWrites !== 1 || stepPos !== body.length - 1) return;

    // -- the recurrence: exactly one write to s, `s = s * a + c` with exact ---
    //    constants through write-once temps. The step write may sit past its
    //    own temps (the lowerer emits load/const/mul/const/add then the
    //    store); every instruction BEFORE it must belong to the step's own
    //    producer chain — the group replaces that chain with the advance
    //    sequence, so a foreign instruction there would be silently dropped.
    let stepAt = -1;
    let headIsDirect = false;
    let directAdd: Extract<IrInstr, { k: "binop" }> | undefined;
    for (let p = 0; p < body.length; p++) {
      const ins = body[p]!;
      if (ins.k === "storeLocal") {
        stepAt = p;
        break;
      }
    }
    if (stepAt < 0) {
      // The materializer's direct-store spelling: the recurrence's final add
      // writes the state slot itself and the body carries NO storeLocal at
      // all (every carrier the body computes took either the direct store
      // or an early one). The first `binop add` is the head candidate; the
      // shape checks below refuse it when it is not the recurrence (the
      // same discipline the storeLocal scan's first-write law carries).
      for (let p = 0; p < body.length; p++) {
        const ins = body[p]!;
        if (ins.k === "binop" && ins.op === "add" && ins.wasm === "i32") {
          stepAt = p;
          headIsDirect = true;
          directAdd = ins;
          break;
        }
      }
    }
    if (stepAt < 0) return;
    const head = body[stepAt]!;
    const s = headIsDirect ? directAdd!.dst : head.k === "storeLocal" ? head.dst : -1;
    if (s < 0 || s === k || s === n) return;
    if (fn.locals[s] === undefined || fn.locals[s]!.heap || fn.locals[s]!.wasm !== "i32") return;
    for (let p = stepAt + 1; p < body.length; p++) {
      if (writerOf(body[p]!) === s) return; // a second write: not the shape
    }
    const sSrc = headIsDirect ? s : (head as Extract<IrInstr, { k: "storeLocal" }>).src;
    const addIns = headIsDirect
      ? directAdd!
      : counts[sSrc] === 1
        ? producerOf.get(sSrc)?.instr
        : undefined;
    if (addIns?.k !== "binop" || addIns.op !== "add" || addIns.wasm !== "i32") return;
    const cAdd = constOf(addIns.rhs);
    if (cAdd === undefined) return;
    const mulIns = cAdd !== undefined && counts[addIns.lhs] === 1 ? producerOf.get(addIns.lhs)?.instr : undefined;
    let a: number | undefined;
    let sLoad: number | undefined;
    if (mulIns?.k === "binop" && mulIns.op === "mul" && mulIns.wasm === "i32") {
      const ca = constOf(mulIns.lhs);
      if (ca !== undefined && tracesTo(mulIns.rhs, s)) {
        a = ca;
        sLoad = mulIns.rhs;
      } else {
        const cb = constOf(mulIns.rhs);
        if (cb !== undefined && tracesTo(mulIns.lhs, s)) {
          a = cb;
          sLoad = mulIns.lhs;
        }
      }
    }
    if (a === undefined || sLoad === undefined) return;
    if (!headIsDirect && !tracesTo(sSrc, addIns.dst)) return;
    // The recurrence's result row: the value the store stored — the add's
    // own destination for the lowerer's spelling, the carried slot itself
    // for the direct store. A read of it after the store reads the NEW
    // state exactly as a read of s does (the legalized spelling spells
    // such reads through the recurrence's own temp: GVN commons the
    // carrier's value to the defining row), so every law below that
    // classifies a read of s classifies a read of it the same way.
    const sNew = headIsDirect ? s : addIns.dst;
    {
      // The step chain's locals: chase from the recurrence's value through
      // write-once producers, collecting every writer until the constants —
      // from the store's source row (the lowerer's spelling) or from the
      // head add's own operands (the direct store, whose head IS the add).
      const chain = new Set<number>();
      const stack: number[] = headIsDirect ? [addIns.lhs, addIns.rhs] : [sSrc];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (chain.has(node) || node === s) continue;
        chain.add(node);
        const hit = counts[node] === 1 ? producerOf.get(node)?.instr : undefined;
        if (hit === undefined) continue;
        if (hit.k === "binop") stack.push(hit.lhs, hit.rhs);
        else if (hit.k === "loadLocal" || hit.k === "storeLocal") stack.push(hit.src);
        else if (hit.k === "declareLocal" && hit.init !== undefined) stack.push(hit.init);
      }
      for (let p = 0; p < stepAt; p++) {
        const w = writerOf(body[p]!);
        if (w === undefined || !chain.has(w)) return; // a foreign instruction the group would drop
      }
    }

    // -- the store: the body's ONLY call, an element set whose index is the ---
    //    counter; between the recurrence's step and the store, pure scalar
    //    instrs only (the value chain), and after the store only the
    //    counter's step temps.
    let storePos = -1;
    for (let p = 1; p < body.length; p++) {
      const ins = body[p]!;
      if (ins.k === "call") {
        if (storePos >= 0) return;
        storePos = p;
        continue;
      }
      if (!scalarKind(ins)) return;
    }
    if (storePos < 0 || storePos === body.length - 1) return;
    const store = body[storePos] as Extract<IrInstr, { k: "call" }>;
    let base = store.func;
    if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
    if (!STORE_BASES.has(base) || store.args.length < 3) return;
    if (!tracesTo(store.args[1]!, k)) return;
    // Between the store and the counter's step: the step's own temps only —
    // a read of s (or of the recurrence's result row, its same value) there
    // would see the group's base value where the original saw the stepped
    // one (any operand read, both spellings).
    for (let p = storePos + 1; p < stepPos; p++) {
      for (const r of instrReads(body[p]!)) {
        if (r === s || r === sNew) return;
      }
    }
    // The step is `k + 1` (either order) through write-once temps — the
    // lowerer's storeLocal of a step temp, or the materializer's direct
    // store (the binop writes the counter's slot itself).
    const stepIns = body[stepPos]!;
    let stepBin: IrInstr | undefined;
    if (stepIns.k === "storeLocal") {
      stepBin = counts[stepIns.src] === 1 ? producerOf.get(stepIns.src)?.instr : undefined;
    } else if (stepIns.k === "binop") {
      stepBin = stepIns;
    }
    if (stepBin?.k !== "binop" || stepBin.op !== "add" || stepBin.wasm !== "i32") return;
    const cl = constOf(stepBin.lhs);
    const cr = constOf(stepBin.rhs);
    const one = (v: number | undefined): boolean => v !== undefined && (v | 0) === 1;
    if (one(cr) && tracesTo(stepBin.lhs, k)) {
      // k + 1
    } else if (one(cl) && tracesTo(stepBin.rhs, k)) {
      // 1 + k
    } else {
      return;
    }

    // -- the counter-step region is the step's own temps only. ----------------
    //    The group rebuilds `k += 4` and DROPS body[storePos+1..], so a
    //    foreign instruction there (a user-local write spelled between the
    //    store and the counter update) would silently leave the group loop —
    //    a wrong value with a green balance verifier (the differential case
    //    `buf.set(...); y += 1; i += 1` over a user `y` produced exactly that
    //    before the law). Chase the step's producer chain; every writer in
    //    the region must belong to it or be the counter itself.
    const stepChain = new Set<number>();
    {
      const stack: number[] =
        stepIns.k === "binop" ? [stepIns.lhs, stepIns.rhs] : [(stepIns as Extract<IrInstr, { k: "storeLocal" }>).src];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (stepChain.has(node) || node === k) continue;
        stepChain.add(node);
        const hit = counts[node] === 1 ? producerOf.get(node)?.instr : undefined;
        if (hit === undefined) continue;
        if (hit.k === "binop") stack.push(hit.lhs, hit.rhs);
        else if (hit.k === "loadLocal" || hit.k === "storeLocal") stack.push(hit.src);
        else if (hit.k === "declareLocal" && hit.init !== undefined) stack.push(hit.init);
      }
    }
    for (let p = storePos + 1; p < stepPos; p++) {
      const w = writerOf(body[p]!);
      if (w === undefined || (!stepChain.has(w) && w !== k)) return;
    }

    // -- the clone-rename laws. ------------------------------------------------
    //    Each clone privately owns every non-heap TEMP the segment writes,
    //    so the cloned temps stay write-once (what coalescing and the
    //    emitter's plan require — see the header). Everything else the
    //    segment writes — the receiver's heap copy, a user scalar like
    //    fir's `let u = state >> 8 & 16777215` — stays verbatim and SHARED:
    //    the clones re-run the same writes before any read of it, which is
    //    exact because they run in the original order (and the loop exit
    //    value is the last executed segment's write, like the original's
    //    last iteration). Refusals here leave the loop untouched, exactly
    //    like every other shape refusal.
    const renamePlan = new Map<number, number>(); // privatized temp -> ordinal
    {
      const loopWrites = new Set<number>();
      const note = (ins: IrInstr): void => {
        const w = writerOf(ins);
        if (w !== undefined) loopWrites.add(w);
      };
      for (const ins of loop.condInstrs) note(ins);
      for (const ins of body) note(ins);
      const writtenSoFar = new Set<number>(); // segment writers, in order
      for (let p = stepAt + 1; p <= storePos; p++) {
        const ins = body[p]!;
        for (const r of instrReads(ins)) {
          if (r === s || r === k || r === sNew) continue; // substituted per element
          if (renamePlan.has(r)) continue; // privatized earlier in this segment
          if (writtenSoFar.has(r)) continue; // shared local, re-written earlier in this same segment
          if (fn.locals[r]?.heap) continue; // heap read: verbatim traffic, the clones keep its relative order
          if (!loopWrites.has(r)) continue; // pre-loop value: identical everywhere
          return; // a read of a previous iteration's value: exact only through the original loop
        }
        const w = writerOf(ins);
        if (w === undefined) continue;
        writtenSoFar.add(w);
        const wl = fn.locals[w];
        if (wl === undefined || wl.heap || !wl.isTemp) continue; // shared: heap copy or user scalar, verbatim per clone
        if (renamePlan.has(w)) return; // two writes: no single value to privatize
        renamePlan.set(w, renamePlan.size);
      }
      // Law 3: no instruction outside the segment may read a PRIVATIZED
      // temp — its writer is per-clone, so an outside reader would see one
      // clone's value where every original iteration saw its own. (A
      // producer inside a while body cannot be read past it: the lowerer's
      // temps die with their statement and constprop's GVN table resets at
      // while boundaries — the scan is the belt to those braces.) Shared
      // writers need no scan: their verbatim clones carry the exact value.
      const outside = [
        ...loop.condInstrs,
        ...body.slice(0, stepAt),
        ...body.slice(storePos + 1),
        ...list.slice(loopPos + 1),
      ];
      for (const ins of outside) {
        for (const r of instrReads(ins)) {
          if (renamePlan.has(r)) return;
        }
      }
    }

    // -- the rewrite. ---------------------------------------------------------
    jobs.push({ list, at: loopPos, rewrite: () => buildGrouped(loop, start, n, k, s, sNew, a, cAdd, body, stepAt, storePos, renamePlan, newLocal, fn.locals) });
  });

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
 * Build the grouped loop + tail for one recognized LCG fill loop. The
 * constants: A_1 = a, C_1 = c, A_{j+1} = A_j * a, C_{j+1} = C_j * a + c —
 * exact over the i32 ring (Math.imul and |0 are the i32 multiply and add),
 * so s_j = A_j * s0 + C_j is the original j-th stepped state exactly,
 * wraparound included. The group advances the state GROUP times, clones the
 * store segment (everything after the step's producer chain, through the
 * store) once per element with s substituted by s_j and the counter by k,
 * k+1, k+2, k+3 — every segment temp privately owned per clone, per
 * `renamePlan` — steps the counter by GROUP, and a verbatim tail loop takes
 * the remainder. The loop exits with k = max(start, n) and s advanced
 * exactly n - max(start, 0) times — the original's exact exit state.
 */
function buildGrouped(
  loop: Extract<IrInstr, { k: "while" }>,
  start: number,
  n: number,
  k: number,
  s: number,
  sNew: number,
  a: number,
  c: number,
  body: IrInstr[],
  stepAt: number,
  storePos: number,
  renamePlan: Map<number, number>,
  newLocal: (name: string) => number,
  locals: IrLocal[],
): IrInstr[] {
  const GROUP = 4;
  const A: number[] = [];
  const C: number[] = [];
  let av = a | 0;
  let cv = c | 0;
  for (let j = 0; j < GROUP; j++) {
    A.push(av);
    C.push(cv);
    av = Math.imul(av, a | 0) | 0;
    cv = (Math.imul(cv, a | 0) + (c | 0)) | 0;
  }

  const prelude: IrInstr[] = [];
  const konst = (v: number): number => {
    const dst = newLocal("$lcg.c");
    prelude.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const load = (src: number): number => {
    const dst = newLocal("$lcg.l");
    prelude.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const binop = (op: "add" | "sub" | "mul" | "and", lhs: number, rhs: number): number => {
    const dst = newLocal("$lcg.t");
    prelude.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  // -- the grouped bound: start + ((n - start) & -4), wrapping i32. ---------
  let groupedBound: number;
  if (start === 0) {
    groupedBound = binop("and", load(n), konst(-4));
  } else {
    const off = binop("sub", load(n), konst(start));
    groupedBound = binop("add", binop("and", off, konst(-4)), konst(start));
  }

  // -- the group body. --------------------------------------------------------
  const groupBody: IrInstr[] = [];
  const groupLocal = (name: string): number => {
    const index = newLocal(name);
    return index;
  };
  const gConst = (v: number): number => {
    const dst = groupLocal("$lcg.c");
    groupBody.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const gLoad = (src: number): number => {
    const dst = groupLocal("$lcg.l");
    groupBody.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const gBinop = (op: "add" | "sub" | "mul" | "and", lhs: number, rhs: number): number => {
    const dst = groupLocal("$lcg.t");
    groupBody.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  // The four state advances, all reading the group's BASE s: one serial
  // multiply (j = 1 feeds the store-back at the end) and three independent.
  const advanceTemps: number[] = [];
  for (let j = 0; j < GROUP; j++) {
    const tA = gConst(A[j]!);
    const tS = gLoad(s);
    const tM = gBinop("mul", tS, tA);
    const tC = gConst(C[j]!);
    advanceTemps.push(gBinop("add", tM, tC));
  }

  // The per-element counter offsets: k+1, k+2, k+3 (the first element reads
  // k itself — the counter steps once per group, after the segments).
  const kPlus: number[] = [];
  for (let j = 1; j < GROUP; j++) {
    const tJ = gConst(j);
    const tK = gLoad(k);
    kPlus.push(gBinop("add", tK, tJ));
  }

  // Four clones of the store segment: after the recurrence's step chain,
  // through the store. Every read of s becomes a read of the element's exact
  // state s_{j+1}; every read of the counter becomes k+j; every segment temp
  // becomes the clone's own fresh local (renamePlan — the recognition phase
  // proved the rename exact). Everything else re-runs verbatim — the same
  // instructions on the same operands the original iteration ran.
  const segment = body.slice(stepAt + 1, storePos + 1);
  for (let j = 0; j < GROUP; j++) {
    const sSub = advanceTemps[j]!;
    const kSub = j === 0 ? k : kPlus[j - 1]!;
    const cloneMap = new Map<number, number>();
    for (const temp of renamePlan.keys()) {
      // The fresh local inherits the original's wasm type — the value chain
      // may be f32/f64 (fir's `u as f32 * sample_scale - one`), not just i32.
      const src = locals[temp]!;
      const index = locals.length;
      locals.push({
        index,
        name: "$lcg.e",
        type: src.type,
        wasm: src.wasm,
        heap: false,
        isParam: false,
        isTemp: true,
      });
      cloneMap.set(temp, index);
    }
    const sub = (l: number): number => {
      const hit = cloneMap.get(l);
      if (hit !== undefined) return hit;
      // The carried state and the recurrence's result row read as the same
      // value: the element's exact advance (the legalized spelling names
      // the new state through the recurrence's own temp).
      if (l === s || l === sNew) return sSub;
      if (l === k) return kSub;
      return l;
    };
    const renameWriter = (w: number): number => cloneMap.get(w) ?? w;
    for (const ins of segment) {
      const clone = { ...ins } as IrInstr;
      // Reads first (the map is complete, so order is only about clarity),
      // then the writer. The validation admits exactly these kinds in the
      // segment: scalarKind's seven plus the one call; `const` reads nothing.
      switch (clone.k) {
        case "loadLocal":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
          clone.src = sub(clone.src);
          clone.dst = renameWriter(clone.dst);
          break;
        case "storeLocal":
          clone.src = sub(clone.src);
          clone.dst = renameWriter(clone.dst);
          break;
        case "declareLocal":
          if (clone.init !== undefined) clone.init = sub(clone.init);
          clone.local = renameWriter(clone.local);
          break;
        case "binop":
          clone.lhs = sub(clone.lhs);
          clone.rhs = sub(clone.rhs);
          clone.dst = renameWriter(clone.dst);
          break;
        case "call":
          clone.args = clone.args.map(sub);
          if (clone.dst !== undefined) clone.dst = renameWriter(clone.dst);
          break;
        case "const":
          // A const temp IS a writer: an unrenamed dst would leave the
          // clone's readers on a fresh local nothing writes.
          clone.dst = renameWriter(clone.dst);
          break;
        default:
          break; // the validation admits no other kinds here
      }
      groupBody.push(clone);
    }
  }

  // The group's state and counter updates: s = s_4 (one serial store-back),
  // k += GROUP.
  const tS4 = gLoad(advanceTemps[GROUP - 1]!);
  groupBody.push({ k: "storeLocal", dst: s, src: tS4, wasm: "i32" });
  const t4 = gConst(GROUP);
  const tK = gLoad(k);
  const tU = gBinop("add", tK, t4);
  groupBody.push({ k: "storeLocal", dst: k, src: tU, wasm: "i32" });

  // -- the group loop. --------------------------------------------------------
  const condG = newLocal("$lcg.cond");
  const gL = newLocal("$lcg.l");
  const gR = newLocal("$lcg.l");
  const condInstrs: IrInstr[] = [
    { k: "loadLocal", dst: gL, src: k, wasm: "i32" },
    { k: "loadLocal", dst: gR, src: groupedBound, wasm: "i32" },
    { k: "binop", dst: condG, op: "lt", wasm: "i32", lhs: gL, rhs: gR },
  ];
  const groupWhile: IrInstr = { k: "while", condInstrs, cond: condG, body: groupBody };

  // -- the tail: a verbatim clone of the original body and condition. --------
  const tailCond = loop.condInstrs.map((ins) => ({ ...ins }) as IrInstr);
  const tailBody = body.map((ins) => ({ ...ins }) as IrInstr);
  const tailWhile: IrInstr = { k: "while", condInstrs: tailCond, cond: loop.cond, body: tailBody };

  return [...prelude, groupWhile, tailWhile];
}
