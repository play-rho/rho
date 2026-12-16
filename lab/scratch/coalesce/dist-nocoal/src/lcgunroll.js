/**
 * Loop-carried integer recurrence rewriting under a 4x unroll — the
 * chain-breaking transform LLVM applies to wrapping recurrences
 * (a^2/a^3/a^4 constants: s_k = A_k * s0 + C_k with A_k = a^k,
 * C_k = c * (a^(k-1) + ... + 1), exact over the i32 ring because wasm i32
 * arithmetic is a ring). This is the perf-attribution lab's first-ranked
 * lever for the luma kernel (lab/results/perf-attribution.json): the fill
 * loop's `state = state * 1664525 + 1013904223` is one serial imul per byte,
 * and the rewrite leaves one serial multiply per FOUR bytes with the other
 * three independent. The source-level experiment (probes/perf-attribution/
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
 *
 * The rewrite emits, before the loop: the grouped bound
 * `start + ((n - start) & -4)` (wrapping i32; for n <= start this lands
 * below the start and the group runs zero iterations, exactly like the
 * original), then a GROUP loop of four exact state advances (one serial
 * multiply — into s — plus three independent ones), four clones of the
 * store segment with s substituted by s_k and the counter by k, k+1, k+2,
 * k+3, and one `k += 4`; then a TAIL loop, a verbatim clone of the original
 * body, for the up-to-three remaining iterations. Every k value the clones
 * observe lies inside the original loop's interval, so bounds elisions the
 * range analysis already renamed hold unchanged.
 *
 * Runs after bounds elision and the bulk-fill rewrite (the shapes it
 * matches are the lowerer's, and renamed calls clone verbatim) and before
 * rc-insert, which sees ordinary calls and plain scalar computation and
 * re-checks the balance like any other code.
 */
import { writerOf, walkInstrs } from "./irwalk.js";
/** Element-store base names the single call may have. */
const STORE_BASES = new Set([
    "rho_array_set",
    "rho_array_set8",
    "rho_array_set8f",
    "rho_array_set1",
    "rho_bytes_set",
]);
/** The instruction kinds a pure scalar segment may contain. */
function scalarKind(instr) {
    return (instr.k === "const" ||
        instr.k === "loadLocal" ||
        instr.k === "storeLocal" ||
        instr.k === "declareLocal" ||
        instr.k === "binop" ||
        instr.k === "unop" ||
        instr.k === "convert" ||
        instr.k === "convertInt" ||
        instr.k === "reinterpret");
}
/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;
export function unrollLcgRecurrences(module) {
    for (const fn of module.funcs) {
        rewriteFunc(fn);
    }
}
function rewriteFunc(fn) {
    const counts = [];
    walkInstrs(fn.body, (instr) => {
        const dst = writerOf(instr);
        if (dst !== undefined)
            counts[dst] = (counts[dst] ?? 0) + 1;
    });
    const producerOf = new Map();
    walkInstrs(fn.body, (instr, list) => {
        const dst = writerOf(instr);
        if (dst !== undefined && counts[dst] === 1)
            producerOf.set(dst, { instr, list });
    });
    /** Chase write-once copies to a local: does `local` hold `target`'s value? */
    const tracesTo = (local, target) => {
        let node = local;
        for (let s = 0; s <= counts.length; s++) {
            if (node === target)
                return true;
            const hit = counts[node] === 1 ? producerOf.get(node) : undefined;
            if (hit === undefined)
                return false;
            const ins = hit.instr;
            if (ins.k === "loadLocal")
                node = ins.src;
            else if (ins.k === "declareLocal" && ins.init !== undefined)
                node = ins.init;
            else if (ins.k === "storeLocal")
                node = ins.src;
            else
                return false;
        }
        return false;
    };
    /** Chase write-once copies to an i32 constant. */
    const constOf = (local) => {
        let node = local;
        for (let s = 0; s <= counts.length; s++) {
            const hit = counts[node] === 1 ? producerOf.get(node) : undefined;
            if (hit === undefined)
                return undefined;
            const ins = hit.instr;
            if (ins.k === "const" && ins.wasm === "i32") {
                const v = Number(ins.value);
                return Number.isInteger(v) ? v : undefined;
            }
            if (ins.k === "loadLocal")
                node = ins.src;
            else if (ins.k === "declareLocal" && ins.init !== undefined)
                node = ins.init;
            else if (ins.k === "storeLocal")
                node = ins.src;
            else
                return undefined;
        }
        return undefined;
    };
    const newLocal = (name) => {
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
    const jobs = [];
    walkInstrs(fn.body, (instr, list) => {
        if (instr.k !== "while")
            return;
        const loop = instr;
        // -- condition shape: exactly `i < n` over three instructions, the bound --
        //    a plain load of a local that is not the counter.
        const cond = loop.condInstrs;
        if (cond.length !== 3 ||
            cond[0].k !== "loadLocal" ||
            cond[1].k !== "loadLocal" ||
            cond[2].k !== "binop" ||
            cond[2].op !== "lt" ||
            cond[2].wasm !== "i32" ||
            cond[2].lhs !== cond[0].dst ||
            cond[2].rhs !== cond[1].dst) {
            return;
        }
        const k = cond[0].src;
        const n = cond[1].src;
        if (n === k)
            return;
        if (fn.locals[n] === undefined || fn.locals[n].heap || fn.locals[n].wasm !== "i32")
            return;
        // -- the counter: init an exact numeric constant, step exactly +1. -------
        let start;
        const loopPos = list.indexOf(loop);
        for (let p = loopPos - 1; p >= 0; p--) {
            const ins = list[p];
            if (writerOf(ins) !== k)
                continue;
            if (ins.k === "const" && ins.wasm === "i32") {
                const v = Number(ins.value);
                if (Number.isInteger(v))
                    start = v;
            }
            else {
                const val = ins.k === "declareLocal" ? ins.init : ins.k === "storeLocal" ? ins.src : undefined;
                if (val !== undefined)
                    start = constOf(val);
            }
            break;
        }
        if (start === undefined || Math.abs(start) >= NUM_LIMIT)
            return;
        const body = loop.body;
        // The counter's step: exactly one write to k, in the body's LAST
        // position, `k + 1` through write-once temps.
        let kWrites = 0;
        let stepPos = -1;
        for (let p = 0; p < body.length; p++) {
            const ins = body[p];
            if (ins.k === "storeLocal" && ins.dst === k) {
                kWrites++;
                stepPos = p;
            }
            else if (writerOf(ins) === k) {
                return; // a declare of the counter inside the body: not the shape
            }
        }
        if (kWrites !== 1 || stepPos !== body.length - 1)
            return;
        // -- the recurrence: exactly one write to s, `s = s * a + c` with exact ---
        //    constants through write-once temps. The step write may sit past its
        //    own temps (the lowerer emits load/const/mul/const/add then the
        //    store); every instruction BEFORE it must belong to the step's own
        //    producer chain — the group replaces that chain with the advance
        //    sequence, so a foreign instruction there would be silently dropped.
        let stepAt = -1;
        for (let p = 0; p < body.length; p++) {
            const ins = body[p];
            if (ins.k === "storeLocal") {
                stepAt = p;
                break;
            }
        }
        if (stepAt < 0)
            return;
        const head = body[stepAt];
        if (head.k !== "storeLocal")
            return;
        const s = head.dst;
        if (s === k || s === n)
            return;
        if (fn.locals[s] === undefined || fn.locals[s].heap || fn.locals[s].wasm !== "i32")
            return;
        for (let p = stepAt + 1; p < body.length; p++) {
            if (writerOf(body[p]) === s)
                return; // a second write: not the shape
        }
        const sSrc = head.src;
        const addIns = counts[sSrc] === 1 ? producerOf.get(sSrc)?.instr : undefined;
        if (addIns?.k !== "binop" || addIns.op !== "add" || addIns.wasm !== "i32")
            return;
        const cAdd = constOf(addIns.rhs);
        if (cAdd === undefined)
            return;
        const mulIns = cAdd !== undefined && counts[addIns.lhs] === 1 ? producerOf.get(addIns.lhs)?.instr : undefined;
        let a;
        let sLoad;
        if (mulIns?.k === "binop" && mulIns.op === "mul" && mulIns.wasm === "i32") {
            const ca = constOf(mulIns.lhs);
            if (ca !== undefined && tracesTo(mulIns.rhs, s)) {
                a = ca;
                sLoad = mulIns.rhs;
            }
            else {
                const cb = constOf(mulIns.rhs);
                if (cb !== undefined && tracesTo(mulIns.lhs, s)) {
                    a = cb;
                    sLoad = mulIns.lhs;
                }
            }
        }
        if (a === undefined || sLoad === undefined || !tracesTo(sSrc, addIns.dst))
            return;
        {
            // The step chain's locals: chase from the store's value through
            // write-once producers, collecting every writer until the constants.
            const chain = new Set();
            const stack = [sSrc];
            while (stack.length > 0) {
                const node = stack.pop();
                if (chain.has(node) || node === s)
                    continue;
                chain.add(node);
                const hit = counts[node] === 1 ? producerOf.get(node)?.instr : undefined;
                if (hit === undefined)
                    continue;
                if (hit.k === "binop")
                    stack.push(hit.lhs, hit.rhs);
                else if (hit.k === "loadLocal" || hit.k === "storeLocal")
                    stack.push(hit.src);
                else if (hit.k === "declareLocal" && hit.init !== undefined)
                    stack.push(hit.init);
            }
            for (let p = 0; p < stepAt; p++) {
                const w = writerOf(body[p]);
                if (w === undefined || !chain.has(w))
                    return; // a foreign instruction the group would drop
            }
        }
        // -- the store: the body's ONLY call, an element set whose index is the ---
        //    counter; between the recurrence's step and the store, pure scalar
        //    instrs only (the value chain), and after the store only the
        //    counter's step temps.
        let storePos = -1;
        for (let p = 1; p < body.length; p++) {
            const ins = body[p];
            if (ins.k === "call") {
                if (storePos >= 0)
                    return;
                storePos = p;
                continue;
            }
            if (!scalarKind(ins))
                return;
        }
        if (storePos < 0 || storePos === body.length - 1)
            return;
        const store = body[storePos];
        let base = store.func;
        if (base.endsWith("_unchecked"))
            base = base.slice(0, -"_unchecked".length);
        if (!STORE_BASES.has(base) || store.args.length < 3)
            return;
        if (!tracesTo(store.args[1], k))
            return;
        // Between the store and the counter's step: the step's own temps only —
        // a read of s there would see the group's base value where the original
        // saw the stepped one.
        for (let p = storePos + 1; p < stepPos; p++) {
            const ins = body[p];
            if (ins.k === "loadLocal" && ins.src === s)
                return;
        }
        // The step is `k + 1` (either order) through write-once temps.
        const stepWrite = body[stepPos];
        const stepBin = counts[stepWrite.src] === 1 ? producerOf.get(stepWrite.src)?.instr : undefined;
        if (stepBin?.k !== "binop" || stepBin.op !== "add" || stepBin.wasm !== "i32")
            return;
        const cl = constOf(stepBin.lhs);
        const cr = constOf(stepBin.rhs);
        const one = (v) => v !== undefined && (v | 0) === 1;
        if (one(cr) && tracesTo(stepBin.lhs, k)) {
            // k + 1
        }
        else if (one(cl) && tracesTo(stepBin.rhs, k)) {
            // 1 + k
        }
        else {
            return;
        }
        // -- the rewrite. ---------------------------------------------------------
        jobs.push({ list, at: loopPos, rewrite: () => buildGrouped(loop, start, n, k, s, a, cAdd, body, storePos, newLocal) });
    });
    // Apply back-to-front so the recorded positions stay valid.
    jobs.sort((x, y) => y.at - x.at);
    for (const job of jobs) {
        const replacement = job.rewrite();
        job.list.splice(job.at, 1, ...replacement);
    }
}
/**
 * Build the grouped loop + tail for one recognized LCG fill loop. The
 * constants: A_1 = a, C_1 = c, A_{j+1} = A_j * a, C_{j+1} = C_j * a + c —
 * exact over the i32 ring (Math.imul and |0 are the i32 multiply and add),
 * so s_j = A_j * s0 + C_j is the original j-th stepped state exactly,
 * wraparound included. The group advances the state GROUP times, clones the
 * store segment once per element with s substituted by s_j and the counter
 * by k, k+1, k+2, k+3, steps the counter by GROUP, and a verbatim tail loop
 * takes the remainder. The loop exits with k = max(start, n) and s advanced
 * exactly n - max(start, 0) times — the original's exact exit state.
 */
function buildGrouped(loop, start, n, k, s, a, c, body, storePos, newLocal) {
    const GROUP = 4;
    const A = [];
    const C = [];
    let av = a | 0;
    let cv = c | 0;
    for (let j = 0; j < GROUP; j++) {
        A.push(av);
        C.push(cv);
        av = Math.imul(av, a | 0) | 0;
        cv = (Math.imul(cv, a | 0) + (c | 0)) | 0;
    }
    const prelude = [];
    const konst = (v) => {
        const dst = newLocal("$lcg.c");
        prelude.push({ k: "const", dst, wasm: "i32", value: v });
        return dst;
    };
    const load = (src) => {
        const dst = newLocal("$lcg.l");
        prelude.push({ k: "loadLocal", dst, src, wasm: "i32" });
        return dst;
    };
    const binop = (op, lhs, rhs) => {
        const dst = newLocal("$lcg.t");
        prelude.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
        return dst;
    };
    // -- the grouped bound: start + ((n - start) & -4), wrapping i32. ---------
    let groupedBound;
    if (start === 0) {
        groupedBound = binop("and", load(n), konst(-4));
    }
    else {
        const off = binop("sub", load(n), konst(start));
        groupedBound = binop("add", binop("and", off, konst(-4)), konst(start));
    }
    // -- the group body. --------------------------------------------------------
    const groupBody = [];
    const groupLocal = (name) => {
        const index = newLocal(name);
        return index;
    };
    const gConst = (v) => {
        const dst = groupLocal("$lcg.c");
        groupBody.push({ k: "const", dst, wasm: "i32", value: v });
        return dst;
    };
    const gLoad = (src) => {
        const dst = groupLocal("$lcg.l");
        groupBody.push({ k: "loadLocal", dst, src, wasm: "i32" });
        return dst;
    };
    const gBinop = (op, lhs, rhs) => {
        const dst = groupLocal("$lcg.t");
        groupBody.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
        return dst;
    };
    // The four state advances, all reading the group's BASE s: one serial
    // multiply (j = 1 feeds the store-back at the end) and three independent.
    const advanceTemps = [];
    for (let j = 0; j < GROUP; j++) {
        const tA = gConst(A[j]);
        const tS = gLoad(s);
        const tM = gBinop("mul", tS, tA);
        const tC = gConst(C[j]);
        advanceTemps.push(gBinop("add", tM, tC));
    }
    // The per-element counter offsets: k+1, k+2, k+3 (the first element reads
    // k itself — the counter steps once per group, after the segments).
    const kPlus = [];
    for (let j = 1; j < GROUP; j++) {
        const tJ = gConst(j);
        const tK = gLoad(k);
        kPlus.push(gBinop("add", tK, tJ));
    }
    // Four clones of the store segment: after the recurrence's step, through
    // the store. Every read of s becomes a read of the element's exact state
    // s_{j+1}; every read of the counter becomes k+j. Everything else re-runs
    // verbatim — the same instructions on the same operands the original
    // iteration ran.
    const segment = body.slice(1, storePos + 1);
    for (let j = 0; j < GROUP; j++) {
        const sSub = advanceTemps[j];
        const kSub = j === 0 ? k : kPlus[j - 1];
        for (const ins of segment) {
            const clone = { ...ins };
            if (clone.k === "loadLocal" && clone.src === s)
                clone.src = sSub;
            else if (clone.k === "loadLocal" && clone.src === k)
                clone.src = kSub;
            groupBody.push(clone);
        }
    }
    // The group's state and counter updates: s = s_4 (one serial store-back),
    // k += GROUP.
    const tS4 = gLoad(advanceTemps[GROUP - 1]);
    groupBody.push({ k: "storeLocal", dst: s, src: tS4, wasm: "i32" });
    const t4 = gConst(GROUP);
    const tK = gLoad(k);
    const tU = gBinop("add", tK, t4);
    groupBody.push({ k: "storeLocal", dst: k, src: tU, wasm: "i32" });
    // -- the group loop. --------------------------------------------------------
    const condG = newLocal("$lcg.cond");
    const gL = newLocal("$lcg.l");
    const gR = newLocal("$lcg.l");
    const condInstrs = [
        { k: "loadLocal", dst: gL, src: k, wasm: "i32" },
        { k: "loadLocal", dst: gR, src: groupedBound, wasm: "i32" },
        { k: "binop", dst: condG, op: "lt", wasm: "i32", lhs: gL, rhs: gR },
    ];
    const groupWhile = { k: "while", condInstrs, cond: condG, body: groupBody };
    // -- the tail: a verbatim clone of the original body and condition. --------
    const tailCond = loop.condInstrs.map((ins) => ({ ...ins }));
    const tailBody = body.map((ins) => ({ ...ins }));
    const tailWhile = { k: "while", condInstrs: tailCond, cond: loop.cond, body: tailBody };
    return [...prelude, groupWhile, tailWhile];
}
//# sourceMappingURL=lcgunroll.js.map