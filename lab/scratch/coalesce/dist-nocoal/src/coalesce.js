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
 *   fold keeps the copy (its remaining readers are still correct), which is
 *   today's spelling — the sound fallback, byte-identical to not running.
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
import { writerOf, walkInstrs, subLists } from "./irwalk.js";
/**
 * Rename every read of `from` in this instruction to `to`. The cases mirror
 * the read enumeration of the forward scan exactly (heap-base operands are
 * absent on purpose: a non-heap temp can never name one).
 */
function renameReads(instr, from, to) {
    let hit = false;
    const r = (l) => {
        if (l === from) {
            hit = true;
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
            if (instr.init !== undefined)
                instr.init = r(instr.init);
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
        case "call":
            for (let i = 0; i < instr.args.length; i++)
                instr.args[i] = r(instr.args[i]);
            break;
        case "callIndirect":
            instr.callee = r(instr.callee);
            instr.slot = r(instr.slot);
            for (let i = 0; i < instr.args.length; i++)
                instr.args[i] = r(instr.args[i]);
            break;
        case "if":
            instr.cond = r(instr.cond);
            break;
        case "while":
            instr.cond = r(instr.cond);
            break;
        case "return":
            if (instr.src !== undefined)
                instr.src = r(instr.src);
            break;
        case "concatN":
            for (let i = 0; i < instr.pieces.length; i++)
                instr.pieces[i] = r(instr.pieces[i]);
            break;
        case "allocStruct":
            for (const f of instr.fields)
                f.src = r(f.src);
            break;
        case "allocEnum":
            for (const p of instr.payloads)
                p.src = r(p.src);
            break;
        case "allocClosure":
            for (const c of instr.captures)
                c.src = r(c.src);
            break;
        case "allocDyn":
            instr.payload = r(instr.payload);
            break;
        case "storeField":
            instr.src = r(instr.src);
            break;
        default:
            break;
    }
    return hit;
}
export function coalesceTempLocals(module) {
    for (const fn of module.funcs) {
        if (fn.extern !== undefined)
            continue; // no body to walk
        coalesceFunc(fn);
    }
}
function coalesceFunc(fn) {
    // Function-wide static write counts: a copy folds only when its destination
    // has exactly one static write (this loadLocal — so the value is stable from
    // the copy onward until renamed past).
    const writes = new Map();
    const reads = new Map();
    walkInstrs(fn.body, (instr) => {
        const w = writerOf(instr);
        if (w !== undefined) {
            writes.set(w, (writes.get(w) ?? 0) + 1);
        }
    });
    const noteReads = (instr) => {
        const bump = (l) => {
            reads.set(l, (reads.get(l) ?? 0) + 1);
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
                if (instr.init !== undefined)
                    bump(instr.init);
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
                for (const a of instr.args)
                    bump(a);
                break;
            case "callIndirect":
                bump(instr.callee);
                bump(instr.slot);
                for (const a of instr.args)
                    bump(a);
                break;
            case "if":
            case "while":
                bump(instr.cond);
                break;
            case "return":
                if (instr.src !== undefined)
                    bump(instr.src);
                break;
            case "concatN":
                for (const p of instr.pieces)
                    bump(p);
                break;
            case "allocStruct":
                for (const f of instr.fields)
                    bump(f.src);
                break;
            case "allocEnum":
                for (const p of instr.payloads)
                    bump(p.src);
                break;
            case "allocClosure":
                for (const c of instr.captures)
                    bump(c.src);
                break;
            case "allocDyn":
                bump(instr.payload);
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
    const lists = [fn.body];
    walkInstrs(fn.body, (instr) => {
        for (const sub of subLists(instr))
            lists.push(sub);
    });
    // Write sets, per LIST (flat: no descent). The veto check at a control
    // instruction descends its sub-lists on demand with early exit — per-list
    // flat sets keep the precompute linear, and a query costs only the lists it
    // actually visits (an eager per-instruction subtree union is quadratic on
    // deeply nested matches, where every level's set re-copies the arms').
    const flatWrites = new Map();
    for (const list of lists) {
        const set = new Set();
        for (const instr of list) {
            const w = writerOf(instr);
            if (w !== undefined)
                set.add(w);
        }
        flatWrites.set(list, set);
    }
    // Whether local `s` is written anywhere inside `instr`'s sub-lists
    // (descendants included). Explicit stack, early exit on the first hit.
    const subtreeHasWrite = (instr, s) => {
        const stack = [];
        for (let d = subLists(instr).length - 1; d >= 0; d--) {
            stack.push(subLists(instr)[d]);
        }
        while (stack.length > 0) {
            const list = stack.pop();
            if (flatWrites.get(list)?.has(s))
                return true;
            for (const next of list) {
                for (const sub of subLists(next))
                    stack.push(sub);
            }
        }
        return false;
    };
    for (const list of lists) {
        for (let i = list.length - 1; i >= 0; i--) {
            const copy = list[i];
            if (copy.k !== "loadLocal")
                continue;
            const t = copy.dst;
            const s = copy.src;
            if (t === s)
                continue;
            const tl = fn.locals[t];
            const sl = fn.locals[s];
            if (tl === undefined || sl === undefined)
                continue;
            if (!tl.isTemp || tl.heap || tl.wasm === "none")
                continue;
            if (sl.heap || sl.wasm === "none")
                continue;
            if ((writes.get(t) ?? 0) !== 1)
                continue; // ambiguous value: not a copy chain
            const totalReads = reads.get(t) ?? 0;
            if (totalReads === 0)
                continue; // dead copy: no reader to rename (kept, untouched)
            // Forward scan: rename every dominated read of t whose source is
            // provably unchanged between the copy and the read. The seed frame is
            // the copy's own list; when it is exhausted the scan STOPS — a copy
            // inside an `if` branch (or any inner list) does not dominate the code
            // after its enclosing control instruction, and the lowerer's temps do
            // cross branch tails rarely enough that keeping the copy there is the
            // cheap, sound side.
            let renamed = 0;
            let vetoed = false;
            // Explicit frame stack (rc.ts WalkFrame pattern: deep match nesting
            // must not throw RangeError). Frames preserve execution order: a
            // control instruction's sub-lists run before the outer list continues.
            const frames = [{ instrs: list, idx: i + 1 }];
            // Early exit: once every read renamed, the copy is dead — the scan has
            // no reason to walk further (this bounds the scan to the span between
            // the copy and its last reader).
            while (frames.length > 0 && !vetoed && renamed < totalReads) {
                const fr = frames[frames.length - 1];
                if (fr.idx >= fr.instrs.length) {
                    frames.pop();
                    if (frames.length === 0)
                        break; // the seed list ended: stop, soundly
                    continue;
                }
                const instr = fr.instrs[fr.idx];
                fr.idx++;
                const w = writerOf(instr);
                if (w === s) {
                    // The source is rewritten past this point: reads beyond it must
                    // keep reading the copy. Already-renamed reads stay correct (the
                    // source still held the same value at each of them).
                    vetoed = true;
                    break;
                }
                if (renameReads(instr, t, s))
                    renamed++;
                const subs = subLists(instr);
                if (subs.length > 0 && subtreeHasWrite(instr, s)) {
                    // The source changes somewhere inside: reads within (and past)
                    // this subtree keep the copy.
                    vetoed = true;
                    break;
                }
                // Descend in execution order: sub-lists first, then the outer list
                // continues (the frame's idx already advanced).
                for (let d = subs.length - 1; d >= 0; d--) {
                    frames.push({ instrs: subs[d], idx: 0 });
                }
            }
            // Fully folded: the copy instruction loses its place. The veto only
            // stops further RENAMES (reads past a rewrite of the source keep the
            // copy's slot); once every read renamed, the copy is dead regardless of
            // what the veto saw after them. Partially folded: the copy stays —
            // today's exact spelling for the readers it could not prove.
            if (renamed === totalReads) {
                list.splice(i, 1);
            }
        }
    }
}
//# sourceMappingURL=coalesce.js.map