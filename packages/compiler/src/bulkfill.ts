/**
 * Bulk-fill recognition: `array_new` + a counting push loop storing one
 * constant element per iteration becomes one `memory.fill` inside a fresh-
 * allocation helper.
 *
 * The shape is the prefill idiom —
 *
 *   let buf: Array[byte] = array_new();
 *   let mut i = 0;
 *   while i < len { buf.push(0); i += 1 }
 *
 * — which otherwise pays one push call per element (growth checks, counter, the
 * works) for every slot. The rewrite replaces the WHOLE region with a call to
 * `__rho_array_fill_new*(tag, value, n)` (or `__rho_bytes_fill_new(value, n)`),
 * whose body mirrors `rho_array_new`'s allocation and then paints the data
 * buffer with one bulk-memory `memory.fill`. luma's 8.3-million-slot prefill
 * becomes one memset.
 *
 * Soundness law — the rewrite fires only when the loop provably stores every
 * slot exactly once, so the helper's {len, cap, data} state is exactly what
 * the pushes would have produced modulo allocation timing (never observable:
 * `cap` feeds only allocation sizes — growth decisions and the disposal
 * walk's free size — and the invariant "buffer bytes = cap * stride" holds
 * for the helper's cap just as for the growth sequence's):
 *
 * - The array is FRESH: `rho_array_new*` / `rho_bytes_new` in the same list,
 *   its result consumed by the one declare of the receiver local, nothing
 *   else between the allocation and the loop except the counter's init
 *   writes. No alias could have reached the object: it had no readers before
 *   its declare.
 * - The loop is the canonical counting shape, straight-line: the condition is
 *   exactly `i < n` over plain loads (i starts at the constant 0), the body
 *   is flat scalar code containing exactly one call — the push, whose
 *   receiver traces to the fresh local — and exactly one write to the
 *   counter, the step `i + 1`. No `break`/`continue`/`return`/nesting exists
 *   to skip or duplicate an iteration, so the loop runs exactly max(0, n)
 *   times, appending one element per run: slots [0, max(0, n)) each exactly
 *   once, final length max(0, n).
 * - The pushed value resolves through write-once copies to one numeric
 *   constant whose byte pattern is UNIFORM across the slot width (all 4 word
 *   bytes equal, all 8 wide bytes equal, any byte for byte slots) —
 *   `memory.fill` paints one byte, so only a uniform pattern is expressible.
 *   A computed or non-uniform value leaves the loop untouched (fir's LCG
 *   sample fills keep their pushes).
 * - The counter is dead after the loop: no read of it anywhere outside the
 *   rewritten region, so dropping its init and step writes loses nothing.
 * - Every write the rewritten region leaves behind dies with it: the rewrite
 *   deletes the whole span and the loop, so a write-once temp the region
 *   writes must have no reader outside it (the counter's own law,
 *   generalized — the lowerer's temps are per-site; the structured-SSA
 *   engine's shared const rows refuse). The receiver's declare and the
 *   allocation temp ride the emitted replacement; a re-derived const bound
 *   rides the emitted fresh const.
 *
 * The helper's result feeds the same declare the allocation fed, so rc-insert
 * sees the ordinary shape (a heap producer consumed by a local) and the
 * balance verifier checks the rewritten region like any other. Runs after
 * bounds elision (the build law's length knowledge is decided on the
 * lowerer's shapes, before this rewrite) and before rc-insert.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";
import { writeFactsOf, type AnalysisCache } from "./analyses.js";
import { applyListEdits, readCount, walkInstrs, writerOf, type ListEdit } from "./irwalk.js";

/** Allocation call -> the fill helper that replaces new + const-fill loop. */
const FILL_NEW_OF: ReadonlyMap<string, string> = new Map([
  ["rho_array_new", "__rho_array_fill_new"],
  ["rho_array_new8", "__rho_array_fill_new8"],
  ["rho_array_new8f", "__rho_array_fill_new8"],
  ["rho_array_new1", "__rho_array_fill_new1"],
  ["rho_bytes_new", "__rho_bytes_fill_new"],
]);

/** Slot byte width per fill helper; the fill paints len * stride bytes. */
const STRIDE_OF_HELPER: ReadonlyMap<string, number> = new Map([
  ["__rho_array_fill_new", 4],
  ["__rho_array_fill_new8", 8],
  ["__rho_array_fill_new1", 1],
  ["__rho_bytes_fill_new", 1],
]);

/** Slot byte width per push call, keyed by the helper's base name. */
const STRIDE_OF_PUSH: ReadonlyMap<string, number> = new Map([
  ["rho_array_push", 4],
  ["rho_array_push8", 8],
  ["rho_array_push8f", 8],
  ["rho_array_push1", 1],
  ["rho_bytes_push", 1],
]);

/**
 * The slot stride of a push call. At this pipeline position (before rc-insert
 * picks owned/borrowed twins) the pushes carry the borrowed-receiver `_b`
 * suffix — `rho_array_push1_b` and friends — so the suffix is stripped before
 * the lookup, exactly like the element-access strideOf in strength.ts.
 */
function pushStrideOf(func: string): number | undefined {
  let base = func;
  if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
  if (base.endsWith("_b")) base = base.slice(0, -2);
  return STRIDE_OF_PUSH.get(base);
}

export function rewriteBulkFills(module: IrModule, analyses?: AnalysisCache): void {
  for (const fn of module.funcs) {
    rewriteFunc(fn, analyses);
  }
}

function rewriteFunc(fn: IrFunc, analyses?: AnalysisCache): void {
  // Function-wide write facts (the shared analysis, analyses.ts): the value
  // and receiver chases follow write-once locals only.
  const { counts, producerOf } = writeFactsOf(fn, analyses);

  /** Chase copies to a constant (const/copy edges, write-once only). */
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

  /**
   * Uniform-byte check per slot width: `memory.fill` paints one byte, so the
   * constant's byte pattern must repeat across the whole slot. Byte slots
   * (stride 1) take any i32 constant — the store keeps its low byte. f32/f64
   * bit patterns are read exactly (Float32Array/Float64Array views). Returns
   * the low byte, the one argument a memory.fill takes.
   */
  const uniformByte = (c: { v: number | bigint; wasm: string }, stride: number): number | undefined => {
    const bytesOf = (wasm: string, v: number | bigint): bigint | undefined => {
      if (wasm === "i32" && typeof v === "number" && Number.isInteger(v)) {
        return BigInt(v >>> 0);
      }
      if (wasm === "i64") {
        return BigInt.asUintN(64, typeof v === "bigint" ? v : BigInt(v));
      }
      if (wasm === "f32" && typeof v === "number") {
        const f = new Float32Array(1);
        const u = new Uint32Array(f.buffer);
        f[0] = v;
        return BigInt(u[0] ?? 0);
      }
      if (wasm === "f64" && typeof v === "number") {
        const f = new Float64Array(1);
        const u = new BigUint64Array(f.buffer);
        f[0] = v;
        return u[0] ?? 0n;
      }
      return undefined;
    };
    if (stride === 1) {
      // One byte per slot: the store keeps the value's low byte, so any i32
      // constant paints exactly the element the push would have stored.
      if (c.wasm !== "i32" || typeof c.v !== "number" || !Number.isInteger(c.v)) return undefined;
      return c.v & 0xff;
    }
    const bits = bytesOf(c.wasm, c.v);
    if (bits === undefined) return undefined;
    const b0 = bits & 0xffn;
    for (let i = 1; i < stride; i++) {
      if (((bits >> BigInt(8 * i)) & 0xffn) !== b0) return undefined;
    }
    return Number(b0);
  };

  type Job = {
    list: IrInstr[];
    from: number;
    to: number; // inclusive: the while's position
    recv: number;
    recvTemp: number;
    helper: string;
    valBits: number | bigint;
    valWasm: string;
    tagLocal: number | undefined;
    nLocal: number;
    /** The bound's resolved constant when its row rode the condition (the
     * structured-SSA spelling), emitted fresh because the rewrite deletes
     * the row's write. */
    nConst: number | undefined;
  };
  const jobs: Job[] = [];
  const contains = (instrs: IrInstr[], instr: IrInstr): boolean => {
    for (const ins of instrs) {
      if (ins === instr) return true;
      if (ins.k === "if" && (contains(ins.then, instr) || contains(ins.else ?? [], instr))) return true;
      if (ins.k === "while" && (contains(ins.condInstrs, instr) || contains(ins.body, instr))) return true;
      if (ins.k === "blockScope" && contains(ins.body, instr)) return true;
    }
    return false;
  };

  walkInstrs(fn.body, (instr, list, newArrPos) => {
    if (instr.k !== "call") return;
    const helper = FILL_NEW_OF.get(instr.func);
    if (helper === undefined || instr.dst === undefined) return;
    const stride = STRIDE_OF_HELPER.get(helper)!;

    // -- walk forward: the receiver's declare, the counter's init, the while.
    let recv = -1;
    const recvTemp = instr.dst;
    let whilePos = -1;
    /** Every local written between the allocation and the loop. */
    const spanWrites = new Map<number, IrInstr>();
    for (let p = newArrPos + 1; p < list.length; p++) {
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
      // Only scalar init writes may sit between (the counter's declaration
      // chain, possibly through fresh const temps).
      const w = writerOf(ins);
      const scalar =
        ins.k === "const" || ins.k === "loadLocal" || ins.k === "binop" || ins.k === "declareLocal" || ins.k === "storeLocal";
      if (!scalar || w === undefined) return;
      if (w === recv || w === recvTemp) return; // the receiver is re-written
      spanWrites.set(w, ins);
    }
    if (recv < 0 || whilePos < 0 || spanWrites.size === 0) return;

    // -- the loop's counter: the local the condition loads and compares. Two
    //    spellings: the lowerer's three-instruction form over fresh loads,
    //    and the structured-SSA materializer's one-instruction direct-row
    //    compare — the legalization dissolves the loads, so the counter and
    //    the bound ARE the compared slots (the same pair of forms presize's
    //    own matcher admits).
    const loop = list[whilePos] as Extract<IrInstr, { k: "while" }>;
    const cond = loop.condInstrs;
    // An empty condition (a `while true` spelling the rewrites can never
    // prove a counting shape for) is not the form — read the compare only
    // when the condition carries one.
    const cmp = cond.length > 0 ? cond[cond.length - 1] : undefined;
    // Three condition spellings: the lowerer's three-instruction form over
    // fresh loads, the structured-SSA materializer's one-instruction
    // direct-row compare, and the direct compare preceded by the bound's
    // own re-derived const row (the moved constprop sinks a literal bound
    // into the condition it gates). The counter and the bound ARE the
    // compared slots either way.
    const direct = cond.length === 1 || (cond.length === 2 && cond[0]!.k === "const");
    if (
      cmp === undefined ||
      cmp.k !== "binop" ||
      cmp.op !== "lt" ||
      cmp.wasm !== "i32" ||
      (direct
        ? cmp.lhs === cmp.rhs
        : cond.length !== 3 ||
          cond[0]!.k !== "loadLocal" ||
          cond[1]!.k !== "loadLocal" ||
          cmp.lhs !== cond[0]!.dst ||
          cmp.rhs !== cond[1]!.dst)
    ) {
      return;
    }
    const counter = direct ? cmp.lhs : (cond[0] as Extract<IrInstr, { k: "loadLocal" }>).src;
    const nLocal = direct ? cmp.rhs : (cond[1] as Extract<IrInstr, { k: "loadLocal" }>).src;
    if (nLocal === counter || nLocal === recv) return;

    // The counting loop's counter is written exactly twice — its init in the
    // span and its step in the body — so the write-once producer chase that
    // every other local enjoys can never start AT the counter. Both chases
    // below start at the init write's value local instead (the `let mut i =
    // 0` declare's right-hand side).
    const initWrite = spanWrites.get(counter);
    let initChase = -1;
    if (initWrite?.k === "declareLocal") initChase = initWrite.init ?? -1;
    else if (initWrite?.k === "storeLocal") initChase = initWrite.src;
    if (initChase < 0 || initChase === counter) return;

    // Every span write belongs to the counter's init chain: chase the init
    // value's producer chain to its constant and refuse anything the chase
    // never touched (a second initialized local would hold unrelated state).
    const chainLocals = new Set<number>([counter, initChase]);
    {
      let node = initChase;
      for (let s = 0; s <= counts.length; s++) {
        const ins = counts[node] === 1 ? producerOf.get(node) : undefined;
        if (ins?.k === "const") break;
        if (ins?.k === "loadLocal") node = ins.src;
        else if (ins?.k === "declareLocal" && ins.init !== undefined) node = ins.init;
        else if (ins?.k === "storeLocal") node = ins.src;
        else break;
        chainLocals.add(node);
      }
      for (const w of spanWrites.keys()) {
        if (!chainLocals.has(w)) return;
      }
    }

    // The counter's init must be the constant 0 (fill from the empty array).
    const zero = constOf(initChase);
    if (zero === undefined || zero.wasm !== "i32" || typeof zero.v !== "number" || zero.v !== 0) {
      return;
    }

    // -- body: flat scalar code, exactly one call (the push), one counter
    //    step (+1), the value a uniform constant. Nesting or control flow of
    //    any kind refuses the rewrite (an iteration must never be skipped or
    //    doubled).
    let push: Extract<IrInstr, { k: "call" }> | undefined;
    let stepWrites = 0;
    let valLocal = -1;
    for (const b of loop.body) {
      if (b.k === "call") {
        if (push !== undefined) return; // two calls: not the one-push shape
        push = b;
        continue;
      }
      if (b.k === "storeLocal" && b.dst === counter) {
        stepWrites++;
        continue;
      }
      // The structured-SSA materializer's direct-store step: the `binop`
      // written straight into the counter's row, no storeLocal after it.
      if (b.k === "binop" && b.dst === counter) {
        stepWrites++;
        continue;
      }
      const scalar = b.k === "const" || b.k === "loadLocal" || b.k === "binop" || b.k === "declareLocal";
      if (!scalar) return; // nesting, control flow, anything heap: refuse
      const w = writerOf(b);
      if (w !== undefined && w !== counter && counts[w] !== 1) return; // multi-write temp
    }
    if (push === undefined || stepWrites !== 1) return;
    if (pushStrideOf(push.func) !== stride || push.args.length !== 2) return;
    if (!tracesTo(push.args[0]!, recv)) return;
    valLocal = push.args[1]!;
    const val = constOf(valLocal);
    if (val === undefined) return;
    if (uniformByte(val, stride) === undefined) return;

    // The step's meaning: counter = counter + 1 through write-once temps —
    // or the structured-SSA materializer's direct store, where the step
    // `binop` IS the write into the counter's row.
    const stepWrite = loop.body.find(
      (b): b is Extract<IrInstr, { k: "storeLocal" }> | Extract<IrInstr, { k: "binop" }> =>
        (b.k === "storeLocal" && b.dst === counter) || (b.k === "binop" && b.dst === counter),
    );
    if (stepWrite === undefined) return;
    const bin = stepWrite.k === "storeLocal" ? producerOf.get(stepWrite.src) : stepWrite;
    if (bin?.k !== "binop" || bin.op !== "add" || bin.wasm !== "i32") return;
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

    // The counter must be dead outside the rewritten region: dropping its
    // init and step writes loses nothing only if nothing reads it after.
    const regionReads = readCount(loop.condInstrs, counter) + readCount(loop.body, counter);
    if (readCount(fn.body, counter) !== regionReads) return;

    // The structured-SSA spelling may write the bound's const row inside the
    // condition this rewrite deletes: resolve the row's value and emit it
    // fresh (a const is position-independent). A non-const bound row written
    // inside the loop would strand the helper's count on a deleted write.
    let nConst: number | undefined;
    if (nLocal >= 0) {
      const boundProd = producerOf.get(nLocal);
      if (boundProd?.k === "const" && boundProd.wasm === "i32" && Number.isInteger(Number(boundProd.value))) {
        nConst = Number(boundProd.value);
      } else if (boundProd !== undefined && (contains(loop.condInstrs, boundProd) || contains(loop.body, boundProd))) {
        return;
      }
    }

    // Every write the deleted region leaves behind must die with it: the
    // rewrite deletes the whole span (the allocation, the counter's init
    // chain) and the loop (condition and body), so a write-once temp the
    // region writes and code outside reads would strand on a deleted write.
    // The lowerer's temps are per-site and never leave the region; the
    // structured-SSA engine's value commons can share one const row across
    // sites (a fill's paint value doubling as a later store's value or heap
    // flag — or this loop's bound row feeding a LATER loop's condition), and
    // that spelling refuses here. The counter has its own dead law above;
    // the receiver's declare and the allocation temp ride the emitted
    // replacement; the bound row rides the emitted fresh const (nConst) only
    // while every read of it dies with the region — a shared bound row takes
    // the general refusal like any other writer.
    const regionReadsOf = (local: number): number => {
      let n = readCount(loop.condInstrs, local) + readCount(loop.body, local);
      if (loop.cond === local) n++; // the while's own condition operand
      for (let p = newArrPos; p < whilePos; p++) n += readCount([list[p]!], local);
      return n;
    };
    const regionWriteDead = (w: number): boolean =>
      w === counter ||
      w === recv ||
      w === recvTemp ||
      readCount(fn.body, w) === regionReadsOf(w);
    for (const w of spanWrites.keys()) {
      if (!regionWriteDead(w)) return;
    }
    for (const b of loop.condInstrs) {
      const w = writerOf(b);
      if (w !== undefined && !regionWriteDead(w)) return;
    }
    for (const b of loop.body) {
      const w = writerOf(b);
      if (w !== undefined && !regionWriteDead(w)) return;
    }
    jobs.push({
      list,
      from: newArrPos,
      to: whilePos,
      recv,
      recvTemp,
      helper,
      valBits: val.v,
      valWasm: val.wasm,
      tagLocal: instr.args[0],
      nLocal,
      nConst,
    });
  });

  // Collect each job's edit in original indices, then compact each touched
  // list once. Jobs never overlap: a fill region's span refuses every nested
  // list shape, and jobs in different lists edit different arrays.
  jobs.sort((a, b) => (a.list === b.list ? b.from - a.from : 0));
  const listEdits = new Map<IrInstr[], ListEdit[]>();
  const editAt = (list: IrInstr[], edit: ListEdit): void => {
    const edits = listEdits.get(list);
    if (edits === undefined) listEdits.set(list, [edit]);
    else edits.push(edit);
  };
  for (const job of jobs) {
    // The helper takes the paint byte as an i32 (memory.fill reads its low 8
    // bits); the uniform check already proved every byte of the slot pattern
    // equals it, whatever the value's original width.
    const paintByte = uniformByte({ v: job.valBits, wasm: job.valWasm }, STRIDE_OF_HELPER.get(job.helper)!);
    if (paintByte === undefined) continue; // unreachable: checked at recognition
    const valTemp = fn.locals.length;
    fn.locals.push({
      index: valTemp,
      name: "$fill.v",
      type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
      wasm: "i32",
      heap: false,
      isParam: false,
      isTemp: true,
    });
    const replacement: IrInstr[] = [
      { k: "const", dst: valTemp, wasm: "i32", value: paintByte },
    ];
    let countTemp = job.nLocal;
    if (job.nConst !== undefined) {
      countTemp = fn.locals.length;
      fn.locals.push({
        index: countTemp,
        name: "$fill.n",
        type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
        wasm: "i32",
        heap: false,
        isParam: false,
        isTemp: true,
      });
      replacement.push({ k: "const", dst: countTemp, wasm: "i32", value: job.nConst });
    }
    replacement.push({
      k: "call",
      dst: job.recvTemp,
      func: job.helper,
      args:
        job.tagLocal !== undefined && job.helper !== "__rho_bytes_fill_new"
          ? [job.tagLocal, valTemp, countTemp]
          : [valTemp, countTemp],
    });
    replacement.push({ k: "declareLocal", local: job.recv, init: job.recvTemp });
    editAt(job.list, { pos: job.from, deleteCount: job.to - job.from + 1, insert: replacement });
  }
  for (const [list, edits] of listEdits) applyListEdits(list, edits);
}
