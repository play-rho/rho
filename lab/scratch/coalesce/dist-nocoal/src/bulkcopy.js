/**
 * Bulk copy/fill recognition: a counting loop whose body moves bytes between
 * two byte collections becomes one `memory.copy` (inside `__rho_bytes_copy`),
 * and a counting loop storing one loop-invariant byte becomes one
 * `memory.fill` (inside `__rho_bytes_fill`).
 *
 * The shapes are the row-copy and paint idioms —
 *
 *   let mut x = 0;
 *   while x < rowBytes { cur[x] = inflated[rowStart + 1 + x]; x += 1 }   (copy)
 *   let mut i = 0;
 *   while i < n { buf[i] = v; i += 1 }                                   (fill)
 *
 * — which today pay one unchecked get + set call pair (or one set) per byte
 * on top of the loop control, where one bulk-memory instruction does the same
 * move. PNG inflate's per-row copy is the in-repo beneficiary.
 *
 * Soundness law — the rewrite fires only where the bounds analysis ALREADY
 * proved every scalar access in range: the recognized calls must carry the
 * `_unchecked` names `elideBoundsChecks` renames (or the user's explicit
 * get/setUnchecked hatch, whose documented law — out-of-range is undefined —
 * leaves no trap promise to keep). A checked call refuses silently, leaving
 * the scalar loop with its checks, so the pass can never add or remove a
 * trap. The rest of the law:
 *
 * - Canonical counting shape: cond exactly `i < n` (bound a fresh local load
 *   or an inline i32 const), i starts at the constant 0 — the loop runs
 *   exactly max(0, n) iterations and the touched indices are the contiguous
 *   range [off, off + max(0, n)) per side — the body is flat scalar code
 *   whose only calls are the recognized accesses, exactly one counter step
 *   `i + 1`, and the counter dead everywhere outside the rewritten region
 *   (gap reads included), so dropping its init and step writes loses
 *   nothing.
 * - BYTE slots only (Bytes get/set or Array[byte] get1/set1): one byte per
 *   slot is what the bulk instructions move, and the store keeps exactly the
 *   value's low eight bits — the scalar `i32.store8`'s own law — so every
 *   byte moved or painted is bit-identical.
 * - Each site's index resolves to `1 * counter + off` — coefficient EXACTLY 1
 *   (0 is a repeated single-slot store, 2 is not the contiguous range), the
 *   offset over write-once add/sub chains of constants and loop-invariant
 *   i32 locals. The helpers take the offsets at RUNTIME, so nothing about
 *   them needs static proof: the bounds law already proved `data + index` in
 *   range for every iteration, which is exactly the byte range the bulk
 *   instruction moves.
 * - Overlap (copy): `memory.copy` is a memmove — copied through an implicit
 *   snapshot — while the ascending scalar loop reads-then-writes byte by
 *   byte. They agree except where the scalar's read is clobbered by its own
 *   earlier stores (destination window above the source window, overlapping):
 *   there the scalar SMEARS and memmove does not. `__rho_bytes_copy` branches
 *   on exactly that case and reproduces the ascending byte loop — the same
 *   addresses in the same order — so EVERY fire is byte-exact against its
 *   scalar twin.
 * - The fill's value traces through write-once copies to a producer outside
 *   the loop: the local the helper reads was fixed before the first
 *   iteration, so painting it once stores what every scalar iteration
 *   stored.
 * - Trap parity on zero iterations: the helpers return before any address
 *   computation touches memory when `n <= 0` — a zero-iteration scalar loop
 *   dereferenced nothing. On `n > 0` the bounds law makes every touched byte
 *   in-bounds, so neither side traps.
 *
 * Runs after bounds elision (the `_unchecked` names ARE its proof, consumed
 * here) and after the bulk-fill rewrite, before rc-insert: the emitted calls
 * are ordinary `borrowArgs` runtime calls, so rc-insert and the balance
 * verifier see the rewritten region like any hand-written borrowed read.
 */
import { collectWrites, readCount, scalarKind, walkInstrs, writerOf } from "./irwalk.js";
/** Byte-slot reads the pass may turn into one memory.copy source walk. */
const BYTE_GETS = new Set(["rho_bytes_get", "rho_array_get1"]);
/** Byte-slot writes the pass may turn into one memory.copy / memory.fill. */
const BYTE_SETS = new Set(["rho_bytes_set", "rho_array_set1"]);
/**
 * The byte-slot access base of an element-access call at this pipeline
 * position, with whether it carries the `_unchecked` proof suffix. A `_b`
 * suffix is stripped first for symmetry with the other pre-rc-insert
 * matchers (rc-insert has not run yet, so this is defensive only).
 */
function byteAccessOf(func) {
    let base = func;
    let unchecked = false;
    if (base.endsWith("_unchecked")) {
        base = base.slice(0, -"_unchecked".length);
        unchecked = true;
    }
    if (base.endsWith("_b"))
        base = base.slice(0, -2);
    if (BYTE_GETS.has(base))
        return { isSet: false, unchecked };
    if (BYTE_SETS.has(base))
        return { isSet: true, unchecked };
    return undefined;
}
/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;
/**
 * The type name of an integer type in the store8 funnel (byte or i32), else
 * undefined. The fill's value chase skips only these casts: both endpoints
 * keep the low eight bits, and so does `memory.fill`, so skipping them paints
 * exactly the byte the scalar stored. A float cast changes the bit pattern —
 * refused.
 */
function intTypeName(t) {
    if (t?.kind === "prim" && (t.name === "byte" || t.name === "i32"))
        return t.name;
    return undefined;
}
export function rewriteBulkCopies(module) {
    for (const fn of module.funcs) {
        rewriteFunc(fn);
    }
}
function rewriteFunc(fn) {
    // Function-wide write counts: every chase below follows write-once locals
    // only (a local written more than once has an ambiguous producer).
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
            producerOf.set(dst, instr);
    });
    /**
     * Resolve `local`'s index form over the counter. Write-once copy edges
     * (loadLocal / declareLocal / storeLocal) compose; add/sub over resolvable
     * sides composes; the counter is the unit term; a write-once i32 const
     * folds; any other producer makes the local an invariant ATOM (the helper
     * reads the local at the call site — the caller's inLoopWrites check pins
     * it). Undefined when the form leaves this family (a mul, a negated
     * counter, a counter coefficient above 1, a heap or non-i32 atom).
     */
    const resolveForm = (local, counter, inLoopWrites, depth) => {
        if (depth > counts.length + 1)
            return undefined;
        if (local === counter)
            return { coef: 1, atoms: [], c: 0 };
        const ins = counts[local] === 1 ? producerOf.get(local) : undefined;
        if (ins?.k === "const" && ins.wasm === "i32" && typeof ins.value === "number" && Number.isInteger(ins.value)) {
            return { coef: 0, atoms: [], c: ins.value };
        }
        if (ins?.k === "binop" && ins.wasm === "i32" && (ins.op === "add" || ins.op === "sub")) {
            const l = resolveForm(ins.lhs, counter, inLoopWrites, depth + 1);
            const r = resolveForm(ins.rhs, counter, inLoopWrites, depth + 1);
            if (l === undefined || r === undefined)
                return undefined;
            if (ins.op === "add") {
                const coef = l.coef + r.coef;
                if (coef > 1)
                    return undefined;
                const c = l.c + r.c;
                if (c > NUM_LIMIT || c < -NUM_LIMIT)
                    return undefined;
                return { coef, atoms: [...l.atoms, ...r.atoms], c };
            }
            // sub: the subtracted side must not carry the counter (a negated
            // induction is not the ascending range the loop walks).
            if (r.coef !== 0)
                return undefined;
            const c = l.c - r.c;
            if (c > NUM_LIMIT || c < -NUM_LIMIT)
                return undefined;
            return { coef: l.coef, atoms: [...l.atoms, ...r.atoms], c };
        }
        if (ins?.k === "loadLocal")
            return resolveForm(ins.src, counter, inLoopWrites, depth + 1);
        if (ins?.k === "declareLocal" && ins.init !== undefined)
            return resolveForm(ins.init, counter, inLoopWrites, depth + 1);
        if (ins?.k === "storeLocal")
            return resolveForm(ins.src, counter, inLoopWrites, depth + 1);
        // An atom: a local whose producer is not a form instruction. The helper
        // reads it at the call site, so its value must be fixed for the whole
        // loop — no write inside the loop's body or condition.
        if (inLoopWrites.has(local))
            return undefined;
        const desc = fn.locals[local];
        if (desc === undefined || desc.heap || desc.wasm !== "i32")
            return undefined;
        return { coef: 0, atoms: [local], c: 0 };
    };
    /**
     * Chase `local` through write-once copies to the local the emitted call
     * should name. Per-iteration reload temps die with the region, so the chase
     * passes THROUGH loadLocal/storeLocal producers regardless of their
     * position. A declareLocal STOPS the chase: the declare MOVES the init
     * temp's reference into its own local, so the declared local is the live
     * owner the call must name (chasing to the init would be a use after
     * move). The chain's root — a local whose producer is missing or not a
     * chase edge — must be fixed for the whole loop: never written inside the
     * loop's body or condition and, when a single producer exists, that
     * producer outside both. Undefined when no such root exists.
     */
    const chaseOut = (local, loop, inLoopWrites) => {
        let node = local;
        for (let s = 0; s <= counts.length + 1; s++) {
            const ins = counts[node] === 1 ? producerOf.get(node) : undefined;
            let next;
            if (ins?.k === "loadLocal")
                next = ins.src;
            else if (ins?.k === "storeLocal")
                next = ins.src;
            if (next === undefined) {
                // The root: a declared local (its declare moved the reference here),
                // a parameter, a multi-write local, or a producer that is not a chase
                // edge. Fixed for the whole loop only if never written inside it and
                // — when one producer exists — that producer outside the loop's own
                // lists (straight-line, an enclosing arm: runs at most once per
                // loop entry).
                if (inLoopWrites.has(node))
                    return undefined;
                if (ins !== undefined && (contains(loop.body, ins) || contains(loop.condInstrs, ins)))
                    return undefined;
                return node;
            }
            node = next;
        }
        return undefined;
    };
    const jobs = [];
    walkInstrs(fn.body, (instr, list) => {
        if (instr.k !== "while")
            return;
        const loop = instr;
        // -- condition shape: exactly `counter < n` — the counter rides a fresh
        //    load, the bound a fresh load or an inline i32 constant. -------------
        const cond = loop.condInstrs;
        if (cond.length !== 3 ||
            cond[0].k !== "loadLocal" ||
            cond[2].k !== "binop" ||
            cond[2].op !== "lt" ||
            cond[2].wasm !== "i32" ||
            cond[2].lhs !== cond[0].dst ||
            cond[2].rhs !== cond[1].dst) {
            return;
        }
        const counter = cond[0].src;
        // The bound rides either a fresh local load (`while i < n`) or an inline
        // i32 constant (`while i < 32` — the lowerer's const-bound spelling).
        let nLocal = -1;
        let nConst;
        if (cond[1].k === "loadLocal")
            nLocal = cond[1].src;
        else if (cond[1].k === "const" && cond[1].wasm === "i32" && typeof cond[1].value === "number" && Number.isInteger(cond[1].value)) {
            nConst = cond[1].value;
        }
        else {
            return;
        }
        if (nLocal === counter)
            return;
        // -- the counter's init: the nearest write in this list before the loop
        //    must resolve to the constant 0, so the loop runs exactly max(0, n)
        //    times and the touched indices are [off, off + max(0, n)). The init
        //    write is deleted at apply time (the dead-outside law makes that
        //    inert); when the scan finds none, the shape refuses.
        let initPos = -1;
        for (let p = list.indexOf(loop) - 1; p >= 0; p--) {
            const ins = list[p];
            if (writerOf(ins) === counter) {
                // declareLocal / storeLocal / loadLocal: the for-range spelling
                // initializes its counter with a plain copy of the start temp.
                if (ins.k !== "declareLocal" && ins.k !== "storeLocal" && ins.k !== "loadLocal")
                    return;
                initPos = p;
                break;
            }
        }
        if (initPos < 0)
            return;
        const init = list[initPos];
        const initVal = init.k === "declareLocal"
            ? init.init
            : init.k === "storeLocal" || init.k === "loadLocal"
                ? init.src
                : undefined;
        if (initVal === undefined || initVal === counter)
            return;
        const inLoopWrites = new Set();
        collectWrites(loop.body, inLoopWrites);
        collectWrites(loop.condInstrs, inLoopWrites);
        const zero = resolveForm(initVal, counter, inLoopWrites, 0);
        if (zero === undefined || zero.coef !== 0 || zero.atoms.length !== 0 || zero.c !== 0)
            return;
        // -- body: flat scalar code, at most one get + one set (byte slots,
        //    unchecked), one counter step. Everything else refuses. ---------------
        let get;
        let getPos = -1;
        let set;
        let setPos = -1;
        let stepWrites = 0;
        let stepSrc = -1;
        const body = loop.body;
        for (let b = 0; b < body.length; b++) {
            const instr = body[b];
            if (instr.k === "call") {
                const access = byteAccessOf(instr.func);
                if (access === undefined || !access.unchecked)
                    return; // any other call: side effects — refuse
                // Bytes access rides [recv, index(, value)]; the Array[byte] twins
                // append one trailing heap-flag temp the inline expansion consumes.
                if (access.isSet) {
                    if (set !== undefined || (instr.args.length !== 3 && instr.args.length !== 4))
                        return;
                    set = instr;
                    setPos = b;
                }
                else {
                    if (get !== undefined || (instr.args.length !== 2 && instr.args.length !== 3))
                        return;
                    get = instr;
                    getPos = b;
                }
                continue;
            }
            if (instr.k === "storeLocal" && instr.dst === counter) {
                stepWrites++;
                stepSrc = instr.src;
                continue;
            }
            if (!scalarKind(instr))
                return; // nesting, control flow, anything heap: refuse
            const w = writerOf(instr);
            if (w !== undefined && w !== counter && counts[w] !== 1)
                return; // multi-write temp
        }
        if (set === undefined || stepWrites !== 1 || stepSrc < 0)
            return;
        // The step's meaning: counter = counter + 1 through write-once temps.
        const bin = producerOf.get(stepSrc);
        if (bin?.k !== "binop" || bin.op !== "add" || bin.wasm !== "i32")
            return;
        const isOne = (l) => {
            const c = resolveForm(l, counter, inLoopWrites, 0);
            return c !== undefined && c.coef === 0 && c.atoms.length === 0 && c.c === 1;
        };
        const isCounter = (l) => resolveForm(l, counter, inLoopWrites, 0)?.coef === 1;
        if (!(isOne(bin.rhs) && isCounter(bin.lhs)) && !(isOne(bin.lhs) && isCounter(bin.rhs)))
            return;
        // The counter must be dead outside the rewritten region: dropping its
        // init and step writes loses nothing only if nothing reads it anywhere
        // else in the function (gap reads included).
        const regionReads = readCount(loop.condInstrs, counter) + readCount(loop.body, counter);
        if (readCount(fn.body, counter) !== regionReads)
            return;
        // The bound must be fixed for the whole loop too (it rides the emitted
        // call as the byte count): no write inside the body or condition. The
        // const spelling is fixed by construction; a negative constant clamps to
        // the helper's zero-iteration return, exactly like the loop's own zero
        // iterations.
        if (nLocal >= 0 && inLoopWrites.has(nLocal))
            return;
        // -- the set's index form: coefficient exactly 1, offset carried to the
        //    helper as a runtime argument. ---------------------------------------
        const setForm = resolveForm(set.args[1], counter, inLoopWrites, 0);
        if (setForm === undefined || setForm.coef !== 1)
            return;
        // -- the set's receiver: chase to a root fixed before the loop. ----------
        const dst = chaseOut(set.args[0], loop, inLoopWrites);
        if (dst === undefined)
            return;
        if (get === undefined) {
            // ---- FILL: the stored value must be fixed before the loop. The arg
            // may be a per-iteration temp ONLY when every producer skipped on the
            // way out is an integer byte-width convert (from/to byte or i32): the
            // store keeps the low eight bits and so does memory.fill, so painting
            // the invariant source's low byte stores exactly what every scalar
            // iteration stored. Anything else (f32/f64 converts, arithmetic
            // recomputed per iteration) refuses.
            let val = set.args[2];
            let filled = false;
            for (let s = 0; s <= counts.length + 1; s++) {
                const ins = counts[val] === 1 ? producerOf.get(val) : undefined;
                let next;
                if (ins?.k === "loadLocal")
                    next = ins.src;
                else if (ins?.k === "storeLocal")
                    next = ins.src;
                else if (ins?.k === "convert" &&
                    inLoopWrites.has(val) &&
                    intTypeName(ins.from) !== undefined &&
                    intTypeName(ins.to) !== undefined) {
                    next = ins.src; // the low-8 funnel makes the cast a no-op here
                }
                if (next === undefined) {
                    const root = chaseOut(val, loop, inLoopWrites);
                    if (root !== undefined) {
                        const desc = fn.locals[root];
                        if (desc !== undefined && !desc.heap && desc.wasm === "i32")
                            filled = true;
                    }
                    break;
                }
                val = next;
            }
            if (!filled)
                return;
            jobs.push({ list, whilePos: list.indexOf(loop), initPos, kind: "fill", dst, src: -1, dOff: setForm, sOff: undefined, val, n: nLocal, nConst });
            return;
        }
        // ---- COPY: the stored value must BE the loaded byte. -------------------
        if (getPos > setPos)
            return; // the load must run before the store
        if (get.dst === undefined || counts[get.dst] !== 1)
            return;
        if (readCount(fn.body, get.dst) !== 1)
            return; // read nowhere but the set
        let val = set.args[2];
        let traces = val === get.dst;
        for (let s = 0; s <= counts.length + 1 && !traces; s++) {
            const ins = counts[val] === 1 ? producerOf.get(val) : undefined;
            if (ins?.k === "loadLocal")
                val = ins.src;
            else if (ins?.k === "declareLocal" && ins.init !== undefined)
                val = ins.init;
            else if (ins?.k === "storeLocal")
                val = ins.src;
            else
                break;
            if (val === get.dst)
                traces = true;
        }
        if (!traces)
            return;
        const src = chaseOut(get.args[0], loop, inLoopWrites);
        if (src === undefined)
            return;
        const getForm = resolveForm(get.args[1], counter, inLoopWrites, 0);
        if (getForm === undefined || getForm.coef !== 1)
            return;
        jobs.push({ list, whilePos: list.indexOf(loop), initPos, kind: "copy", dst, src, dOff: setForm, sOff: getForm, val: -1, n: nLocal, nConst });
    });
    // Apply per list from the back, so the recorded positions stay valid. Jobs
    // never overlap: a rewritten region's body refuses every nested loop shape,
    // and jobs in different lists splice different arrays.
    jobs.sort((a, b) => (a.list === b.list ? b.whilePos - a.whilePos : 0));
    for (const job of jobs) {
        const replacement = [];
        /** One fresh i32 temp holding `form`'s value at the call site. */
        const materialize = (form) => {
            const pushTemp = () => {
                const index = fn.locals.length;
                fn.locals.push({
                    index,
                    name: "$bulk.off",
                    type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
                    wasm: "i32",
                    heap: false,
                    isParam: false,
                    isTemp: true,
                });
                return index;
            };
            const acc = pushTemp();
            replacement.push({ k: "const", dst: acc, wasm: "i32", value: form.c });
            for (const atom of form.atoms) {
                const load = pushTemp();
                replacement.push({ k: "loadLocal", dst: load, src: atom, wasm: "i32" });
                replacement.push({ k: "binop", dst: acc, op: "add", wasm: "i32", lhs: acc, rhs: load });
            }
            return acc;
        };
        // The const-bound spelling rides a fresh const temp as the byte count.
        const count = job.nConst !== undefined ? (() => {
            const t = fn.locals.length;
            fn.locals.push({
                index: t,
                name: "$bulk.n",
                type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
                wasm: "i32",
                heap: false,
                isParam: false,
                isTemp: true,
            });
            replacement.push({ k: "const", dst: t, wasm: "i32", value: job.nConst });
            return t;
        })() : job.n;
        if (job.kind === "copy" && job.sOff !== undefined) {
            const dOff = materialize(job.dOff);
            const sOff = materialize(job.sOff);
            replacement.push({
                k: "call",
                func: "__rho_bytes_copy",
                args: [job.dst, job.src, dOff, sOff, count],
                borrowArgs: true,
            });
        }
        else {
            const dOff = materialize(job.dOff);
            replacement.push({
                k: "call",
                func: "__rho_bytes_fill",
                args: [job.dst, dOff, job.val, count],
                borrowArgs: true,
            });
        }
        // Splice the loop out, then drop the counter's init write (its position
        // precedes the loop's, so the loop's splice must go first).
        job.list.splice(job.whilePos, 1, ...replacement);
        if (job.initPos >= 0)
            job.list.splice(job.initPos, 1);
    }
}
/** Whether `instr` appears anywhere in the given instruction tree. */
function contains(instrs, instr) {
    const stack = [instrs];
    while (stack.length > 0) {
        for (const cur of stack.pop()) {
            if (cur === instr)
                return true;
            if (cur.k === "if")
                stack.push(cur.then, cur.else);
            else if (cur.k === "while")
                stack.push(cur.condInstrs, cur.body);
            else if (cur.k === "blockScope")
                stack.push(cur.body);
        }
    }
    return false;
}
//# sourceMappingURL=bulkcopy.js.map