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
import { writerOf, walkInstrs, scalarKind } from "./irwalk.js";
/** Element-get base names the body's calls may have. */
const GET_BASES = new Set([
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
export function unrollCountingLoops(module) {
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
            const hit = counts[node] === 1 ? producerOf.get(node)?.instr : undefined;
            if (hit?.k === "const" && hit.wasm === "i32") {
                const v = Number(hit.value);
                return Number.isInteger(v) ? v : undefined;
            }
            if (hit?.k === "loadLocal")
                node = hit.src;
            else if (hit?.k === "declareLocal" && hit.init !== undefined)
                node = hit.init;
            else if (hit?.k === "storeLocal")
                node = hit.src;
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
    let unrolled = 0;
    walkInstrs(fn.body, (instr, list) => {
        if (instr.k !== "while")
            return;
        if (unrolled >= MAX_UNROLLS_PER_FUNC)
            return;
        const loop = instr;
        // -- condition shape: exactly `k < n` over three instructions, the bound --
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
        const body = loop.body;
        // -- the body: flat, scalar or element-get, `n` written nowhere. ---------
        const bodyWrites = new Set();
        for (const ins of body) {
            if (!scalarKind(ins) && ins.k !== "call")
                return;
            if (ins.k === "call") {
                let base = ins.func;
                if (base.endsWith("_unchecked"))
                    base = base.slice(0, -"_unchecked".length);
                if (!GET_BASES.has(base))
                    return;
            }
            const w = writerOf(ins);
            if (w !== undefined)
                bodyWrites.add(w);
        }
        if (bodyWrites.has(n))
            return;
        // -- the counter: init an exact numeric constant, step exactly +1 at -----
        //    the body's end through write-once temps.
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
        const stepWrite = body[stepPos];
        const stepBin = counts[stepWrite.src] === 1 ? producerOf.get(stepWrite.src)?.instr : undefined;
        if (stepBin?.k !== "binop" || stepBin.op !== "add" || stepBin.wasm !== "i32")
            return;
        const cl = constOf(stepBin.lhs);
        const cr = constOf(stepBin.rhs);
        const one = (v) => v !== undefined && (v | 0) === 1;
        if (!(one(cr) && tracesTo(stepBin.lhs, k)) && !(one(cl) && tracesTo(stepBin.rhs, k))) {
            return;
        }
        // The step's own producer chain: every write-once scalar temp feeding the
        // step write. The copies drop it (the group advances the counter by 2
        // once), so anything on the chain must belong to it — the chase stops at
        // the counter and at multi-write locals, and a chain instruction is only
        // kept if it is a removable scalar producer.
        const chain = new Set([stepWrite]);
        const chase = new Set([stepWrite.src]);
        let ok = true;
        while (chase.size > 0 && ok) {
            const node = chase.values().next().value;
            chase.delete(node);
            if (node === k)
                continue;
            const hit = counts[node] === 1 ? producerOf.get(node) : undefined;
            if (hit === undefined) {
                ok = false;
                break;
            }
            const ins = hit.instr;
            const ty = fn.locals[node];
            if (ty === undefined ||
                ty.heap ||
                !ty.isTemp ||
                ty.wasm !== "i32" ||
                !(ins.k === "const" || ins.k === "loadLocal" || ins.k === "binop")) {
                ok = false;
                break;
            }
            chain.add(ins);
            if (ins.k === "const")
                continue;
            if (ins.k === "loadLocal")
                chase.add(ins.src);
            else {
                chase.add(ins.lhs);
                chase.add(ins.rhs);
            }
        }
        if (!ok)
            return;
        const body1 = body.filter((ins) => !chain.has(ins));
        if (body1.length < MIN_BODY)
            return;
        unrolled++;
        jobs.push({
            list,
            at: loopPos,
            rewrite: () => buildUnrolled(fn, loop, start, n, k, body1, newLocal),
        });
    });
    // Apply back-to-front so the recorded positions stay valid.
    jobs.sort((x, y) => y.at - x.at);
    for (const job of jobs) {
        const replacement = job.rewrite();
        job.list.splice(job.at, 1, ...replacement);
    }
}
/**
 * A clone of one IR instruction with every ARRAY field freshly copied. The
 * shallow `{...instr}` pattern silently shares `args` / `pieces` / field-init
 * arrays between the clone and the original — an operand rewrite on the clone
 * then rewrites the original (and any other clone of it), which is exactly
 * the aliasing that once desynchronized the tail loop's receivers here.
 */
function cloneInstr(instr) {
    const out = { ...instr };
    if (out.k === "call") {
        out.args = [...out.args];
        if (out.argConv !== undefined)
            out.argConv = [...out.argConv];
    }
    else if (out.k === "callIndirect") {
        out.args = [...out.args];
    }
    else if (out.k === "concatN") {
        out.pieces = [...out.pieces];
    }
    else if (out.k === "allocStruct") {
        out.fields = out.fields.map((f) => ({ ...f }));
    }
    else if (out.k === "allocEnum") {
        out.payloads = out.payloads.map((p2) => ({ ...p2 }));
    }
    else if (out.k === "allocClosure") {
        out.captures = out.captures.map((c) => ({ ...c }));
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
function buildUnrolled(fn, loop, start, n, k, body1, newLocal) {
    const prelude = [];
    const konst = (v) => {
        const dst = newLocal("$unroll.c");
        prelude.push({ k: "const", dst, wasm: "i32", value: v });
        return dst;
    };
    const load = (src) => {
        const dst = newLocal("$unroll.l");
        prelude.push({ k: "loadLocal", dst, src, wasm: "i32" });
        return dst;
    };
    const binop = (op, lhs, rhs) => {
        const dst = newLocal("$unroll.t");
        prelude.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
        return dst;
    };
    // -- the grouped bound: start + ((n - start) & -2), wrapping i32. ---------
    let groupedBound;
    if (start === 0) {
        groupedBound = binop("and", load(n), konst(-2));
    }
    else {
        const off = binop("sub", load(n), konst(start));
        groupedBound = binop("add", binop("and", off, konst(-2)), konst(start));
    }
    // A fresh local mirroring an existing one's type descriptor (temps only —
    // non-temp writes are the accumulators and pass through unchanged).
    const cloneLocal = (orig) => {
        const desc = fn.locals[orig];
        const index = fn.locals.length;
        fn.locals.push({ ...desc, index, isParam: false });
        return index;
    };
    // The dst field name per instruction kind (declareLocal writes `local`).
    const writeDst = (instr, fresh) => {
        if (instr.k === "declareLocal")
            instr.local = fresh;
        else
            instr.dst = fresh;
    };
    // Clone `source` into `out`: operands first (a produced temp maps to this
    // copy's fresh local; the counter maps to kSub when given; accumulators,
    // receivers and the bound pass through), then a fresh local for the
    // instruction's own write position when it is a temp.
    const cloneInto = (source, kSub, out) => {
        const map = new Map();
        const operand = (l) => {
            const hit = map.get(l);
            if (hit !== undefined)
                return hit;
            return kSub !== undefined && l === k ? kSub : l;
        };
        for (const ins of source) {
            const clone = cloneInstr(ins);
            switch (clone.k) {
                case "loadLocal":
                case "storeLocal":
                    clone.src = operand(clone.src);
                    break;
                case "declareLocal":
                    if (clone.init !== undefined)
                        clone.init = operand(clone.init);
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
                    for (let i = 0; i < clone.args.length; i++)
                        clone.args[i] = operand(clone.args[i]);
                    break;
                default:
                    break;
            }
            const w = writerOf(clone);
            if (w !== undefined && fn.locals[w].isTemp) {
                const fresh = cloneLocal(w);
                map.set(w, fresh);
                writeDst(clone, fresh);
            }
            out.push(clone);
        }
    };
    // -- the group body: copy 1 (k), the `k + 1` producers, copy 2 (k + 1), ----
    //    then one `k += 2`.
    const groupBody = [];
    const gConst = (v) => {
        const dst = newLocal("$unroll.c");
        groupBody.push({ k: "const", dst, wasm: "i32", value: v });
        return dst;
    };
    const gLoad = (src) => {
        const dst = newLocal("$unroll.l");
        groupBody.push({ k: "loadLocal", dst, src, wasm: "i32" });
        return dst;
    };
    const gBinop = (op, lhs, rhs) => {
        const dst = newLocal("$unroll.t");
        groupBody.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
        return dst;
    };
    cloneInto(body1, undefined, groupBody);
    const tOne = gConst(1);
    const tK = gLoad(k);
    const kPlus1 = gBinop("add", tK, tOne);
    cloneInto(body1, kPlus1, groupBody);
    const tTwo = gConst(2);
    const tK2 = gLoad(k);
    const tUp = gBinop("add", tK2, tTwo);
    groupBody.push({ k: "storeLocal", dst: k, src: tUp, wasm: "i32" });
    // -- the group loop. --------------------------------------------------------
    const condG = newLocal("$unroll.cond");
    const gL = newLocal("$unroll.l");
    const gR = newLocal("$unroll.l");
    const condInstrs = [
        { k: "loadLocal", dst: gL, src: k, wasm: "i32" },
        { k: "loadLocal", dst: gR, src: groupedBound, wasm: "i32" },
        { k: "binop", dst: condG, op: "lt", wasm: "i32", lhs: gL, rhs: gR },
    ];
    const groupWhile = { k: "while", condInstrs, cond: condG, body: groupBody };
    // -- the tail: a verbatim clone of the original body and condition (the ----
    //    original loop node is replaced, so its temp locals stay single-write
    //    and every fold still sees them once).
    const tailCond = loop.condInstrs.map(cloneInstr);
    const tailBody = loop.body.map(cloneInstr);
    const tailWhile = { k: "while", condInstrs: tailCond, cond: loop.cond, body: tailBody };
    return [...prelude, groupWhile, tailWhile];
}
//# sourceMappingURL=unroll.js.map