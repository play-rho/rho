/**
 * Self-tail-recursion elimination: an IR pass between lowering and rc-insert.
 *
 * A call a function makes to ITSELF is a tail call when its result flows to the
 * function's return value unchanged — `return f(...)`, the function's trailing
 * expression, or the same position inside an if/else arm. In a match only the
 * unguarded catch-all arm qualifies in expression position; every other match
 * arm (literal, variant, struct, guarded) qualifies only via `return f(...)`.
 * When EVERY self-call of a function is a tail call,
 * the whole body is wrapped in one `while` loop and each tail call becomes:
 * bind the call arguments to the parameter locals, then `continue` back to the
 * function entry. The function's result still flows from wherever the original
 * tail-call result would have flowed (the carrier local is unchanged), so the
 * rc-insert pass and the emitted code see an ordinary loop with ordinary
 * returns.
 *
 * The target is standard WebAssembly without the tail-call proposal, so this
 * loop rewrite is the only shape a tail call can take. Depth becomes heap-free
 * stack-frame reuse: a tail-recursive run of N iterations uses one frame.
 *
 * Tail positions covered: the trailing expression, `return f(...)`, if/else
 * branches, match arms (both expression arms through the carrier chain and
 * block-body arms through the lowered arm-skip suffix — see
 * `scanTransparentSkip`), and the same positions in unit functions.
 *
 * Bail conditions (the function keeps plain recursion, which stays correct):
 * - any self-call that is not in tail position. A self-call inside a `while`
 *   body is never one: control there returns to the loop head, not the
 *   function exit, so there is no tail position of the function inside a loop
 *   (and an inserted back-edge would bind to the innermost loop anyway);
 * - any parameter whose value is captured by a closure created inside the
 *   function. Investigated for 0.1.x: value captures copy at `allocClosure`
 *   time, so re-binding the parameter slot each iteration looks equivalent —
 *   but the proof has to hold across rc-insert's capture dups, the re-binding
 *   drops of overwritten heap slots, and the back-edge frame drops together.
 *   That analysis is not worth its risk for the few capturing tail-recursive
 *   functions out there, so the bail stays (lifting it later only widens
 *   coverage; the bail itself is conservative, not load-bearing);
 * - a self-call whose argument locals overlap parameter locals or whose arity
 *   does not match the movable parameters (defensive; the lowerer always
 *   evaluates arguments into fresh temporaries).
 *
 * Devirtualization thunks (`fnref$...`, `mval$...`) and hoisted closure bodies
 * never call themselves by name, so they are naturally untouched; the pass
 * runs on monomorphized instances, so generic self-recursion is handled on the
 * concrete IR (instance bodies call their own mangled name).
 *
 * Interaction with rc-insert: parameter locals of heap type are re-bound with
 * `storeLocal`, for which rc-insert drops the overwritten reference; loop
 * frames release their per-iteration temporaries at `continue` exactly like
 * the bodies of lowered `while` statements. `verifyRcBalance` stays green:
 * the verifier treats a `while` whose body always terminates as terminating
 * (control never passes such a loop), which this pass's wrapper loop always
 * satisfies.
 */
/** Carrier sentinel: the unit value (a call or return with no payload local). */
const VOID = -1;
/** Carrier sentinel: an unknown producer (the result of an `if` expression). */
const ANY = -2;
/** Type of the wrapper loop's constant-true condition local. */
const BOOL_TYPE = { kind: "prim", name: "bool", wasm: "i32", heap: false };
/**
 * Whether normal control flow through `list` always terminates (return, break,
 * continue, unreachable, or an `if` whose branches all terminate). `while` and
 * plain statements fall through. Used to decide whether the instruction suffix
 * after an `if` (the carrier moves and the trailing `return`) is still
 * reachable after tail calls inside the branches became `continue`s.
 */
function listTerminates(list) {
    for (const instr of list) {
        switch (instr.k) {
            case "return":
            case "brk":
            case "continue":
            case "unreachable":
                return true;
            case "if":
                if (listTerminates(instr.then) && listTerminates(instr.else))
                    return true;
                break;
            default:
                break;
        }
    }
    return false;
}
/**
 * Scan the suffix of `list` starting at `from`: a chain of `storeLocal` moves
 * beginning at carrier `cur` (or an unknown carrier when `cur === ANY`) and
 * ending at the function's return instruction. `target` is the function's
 * result carrier (the returned local, or VOID for a unit function); `endOk`
 * says whether running off the end of `list` counts as reaching that return
 * (true inside lists whose parent continuation was already validated, and at
 * the top level of a unit function, where falling off the body IS the return).
 */
function scanSuffix(list, from, cur, target, endOk) {
    let carrier = cur;
    let entry = undefined;
    let i = from;
    while (i < list.length) {
        const instr = list[i];
        if (instr.k === "storeLocal" && instr.src !== VOID && (carrier === ANY || carrier === instr.src)) {
            if (entry === undefined)
                entry = carrier === ANY ? instr.src : cur;
            carrier = instr.dst;
            i++;
            continue;
        }
        if (instr.k === "return") {
            const final = instr.src === undefined ? VOID : instr.src;
            if (carrier === ANY)
                carrier = final;
            if (entry === undefined)
                entry = carrier;
            // An explicit `return` of the carrier is a tail position in its own
            // right — the call's (possibly moved) value leaves the function right
            // there, whether or not it is the function's single trailing return
            // (e.g. `return f(...);` inside a match arm, where the call writes the
            // return temp rather than the match's result local). A bare return is
            // the tail position of a unit function.
            const ok = instr.src === undefined ? carrier === VOID && target === VOID : final === carrier;
            return { ok, entry, end: i + 1 };
        }
        // Any other instruction (a second write, control flow, a computation)
        // breaks the chain: the producer's value would not reach the return.
        return { ok: false, entry: target, end: from };
    }
    // Ran off the end: the parent continuation (already validated when endOk)
    // takes the carrier over unchanged.
    if (entry === undefined)
        entry = carrier === ANY ? target : carrier;
    return { ok: endOk && (carrier === ANY || carrier === target), entry, end: list.length };
}
/**
 * Deep count of every direct call to `name` in the instruction tree. Walks
 * with an explicit stack: lowered match arms nest one `if` per arm, so a
 * recursive walk would overflow the compiler stack on very large matches.
 */
function countSelfCalls(list, name) {
    let n = 0;
    const stack = [list];
    while (stack.length > 0) {
        const instrs = stack.pop();
        for (const instr of instrs) {
            if (instr.k === "call") {
                if (instr.func === name)
                    n++;
            }
            else if (instr.k === "if") {
                stack.push(instr.then, instr.else);
            }
            else if (instr.k === "while") {
                stack.push(instr.condInstrs, instr.body);
            }
        }
    }
    return n;
}
/** Collect every instruction that writes `local`, through nesting. */
function writesOf(list, local, into) {
    for (const instr of list) {
        if (instr.k === "declareLocal") {
            if (instr.local === local)
                into.push(instr);
        }
        else if (instr.k === "storeLocal") {
            if (instr.dst === local)
                into.push(instr);
        }
        else if (instr.k === "if") {
            writesOf(instr.then, local, into);
            writesOf(instr.else, local, into);
        }
        else if (instr.k === "while") {
            writesOf(instr.condInstrs, local, into);
            writesOf(instr.body, local, into);
        }
    }
}
/** How many instructions in `list` (nested) write `local`. */
function countWrites(list, local) {
    const into = [];
    writesOf(list, local, into);
    return into.length;
}
/**
 * Whether a self-call whose value was just moved into the carrier may treat a
 * following `if (armOk) { return carrier } else { ... }` suffix as transparent
 * — i.e. skip it and re-enter the function directly.
 *
 * This is the shape the lowerer gives every non-final match arm: the arm's
 * dispatch is `if (pattern) { body } else { ok <- false }`, followed by
 * `if (ok) { return <carrier> } else { <next arm> }`, where `ok` is a compiler
 * temporary initialized from a constant-true temp and only ever cleared (from
 * a constant-false temp) as the whole else of a dispatch if. On the path where
 * the arm body completed, `ok` is therefore still true, the suffix returns the
 * carrier unchanged, and a tail call in the body can re-enter the function
 * without running the suffix — exactly what `continue` does. The suffix itself
 * stays for the not-matched paths, which the rewrite never touches.
 *
 * The structural check verifies the discipline so the argument above holds on
 * its own terms: the only writes to `ok` in the list are its constant-true
 * initialization (before the suffix) and whole-else clears of dispatch ifs
 * whose branches never write it. Anything else — user code shaped like this,
 * or a future lowering change — fails the check and the call is simply not
 * rewritten (the pass bails through the site count, keeping plain recursion).
 */
function scanTransparentSkip(list, from, locals) {
    const skip = list[from];
    if (skip === undefined || skip.k !== "if")
        return undefined;
    if (skip.then.length !== 1)
        return undefined;
    const ret = skip.then[0];
    if (ret.k !== "return")
        return undefined;
    const carrier = ret.src === undefined ? VOID : ret.src;
    // The flag must be a compiler temp: parameters and declared locals are user
    // names whose values user code shapes arbitrarily.
    const flagLocal = locals[skip.cond];
    if (flagLocal === undefined || flagLocal.isParam || !flagLocal.isTemp)
        return undefined;
    // The flag's write discipline, over this list: exactly one initialization
    // (before the skip), and clears only as the entire else of a dispatch if
    // whose branches never write the flag. Then no path through an arm body can
    // have cleared the flag, so it is still true at the skip.
    let sawInit = false;
    for (let i = 0; i < list.length; i++) {
        const instr = list[i];
        if (instr.k === "declareLocal" && instr.local === skip.cond) {
            if (sawInit || i > from)
                return undefined;
            if (instr.init === undefined)
                return undefined;
            const defs = [];
            for (const cand of list) {
                if (cand.k === "const" && cand.dst === instr.init)
                    defs.push(cand);
            }
            if (defs.length !== 1 || defs[0].k !== "const" || defs[0].value !== 1)
                return undefined;
            sawInit = true;
            continue;
        }
        if (instr.k === "storeLocal" && instr.dst === skip.cond) {
            return undefined; // a top-level store: not a sanctioned dispatch clear
        }
        if (instr.k === "if") {
            const thenWrites = countWrites(instr.then, skip.cond);
            if (thenWrites > 0)
                return undefined;
            const elseWrites = countWrites(instr.else, skip.cond);
            if (elseWrites === 0)
                continue;
            if (elseWrites === 1 &&
                instr.else.length === 1 &&
                instr.else[0].k === "storeLocal" &&
                instr.else[0].dst === skip.cond) {
                continue; // the sanctioned clear
            }
            return undefined; // deeper writes: reject
        }
        if (instr.k === "while") {
            if (countWrites(instr.condInstrs, skip.cond) > 0)
                return undefined;
            if (countWrites(instr.body, skip.cond) > 0)
                return undefined;
        }
    }
    if (!sawInit)
        return undefined;
    return { carrier };
}
/**
 * Conservative bail detector: whether any closure created anywhere in `fn`
 * captures a value that was read straight out of a parameter local (the
 * lowerer's capture patterns source captures via `loadLocal` copies,
 * `storeLocal` moves, or the parameter slot itself). Captures of computed
 * values do not bail.
 */
function paramCapturedByClosure(fn) {
    const derived = new Set(fn.params.map((p) => p.index));
    const walk = (instrs) => {
        for (const instr of instrs) {
            if (instr.k === "allocClosure") {
                if (instr.captures.some((c) => derived.has(c.src)))
                    return true;
            }
            else if (instr.k === "loadLocal" || instr.k === "storeLocal") {
                if (derived.has(instr.src))
                    derived.add(instr.dst);
            }
            if (instr.k === "if") {
                if (walk(instr.then) || walk(instr.else))
                    return true;
            }
            else if (instr.k === "while") {
                if (walk(instr.condInstrs) || walk(instr.body))
                    return true;
            }
        }
        return false;
    };
    return walk(fn.body);
}
class BodyTransformer {
    fn;
    /** Parameters that occupy an argument slot (everything with a Wasm value). */
    movableParams;
    paramIndices;
    target;
    topEndOk;
    /** Number of tail calls actually rewritten (sites become `continue`s). */
    sites = 0;
    constructor(fn, target, topEndOk) {
        this.fn = fn;
        this.movableParams = fn.params.filter((p) => p.wasm !== "none");
        this.paramIndices = new Set(fn.params.map((p) => p.index));
        this.target = target;
        this.topEndOk = topEndOk;
    }
    /**
     * Whether a positionally-tail self-call may be rewritten: fixed arity over
     * the movable parameters, no per-argument Wasm conversions (never present on
     * user-function calls), and no argument local that IS a parameter slot (the
     * lowerer always evaluates arguments into fresh temporaries; enforcing this
     * keeps the sequential re-binding order safe).
     */
    validSite(instr) {
        if (instr.args.length !== this.movableParams.length)
            return false;
        if (instr.argConv !== undefined && instr.argConv.some((c) => c !== undefined))
            return false;
        for (const arg of instr.args) {
            if (this.paramIndices.has(arg))
                return false;
        }
        return true;
    }
    /** The re-binding moves for one tail call: parameter local <- argument temp. */
    rebindingMoves(instr) {
        return this.movableParams.map((param, i) => ({
            k: "storeLocal",
            dst: param.index,
            src: instr.args[i],
            wasm: param.wasm,
        }));
    }
    /**
     * Rewrite `list` in tail position context: `target` is the function-result
     * carrier this list's normal completion must produce, `endOk` whether
     * running off the end of the list reaches the function's return, and
     * `inLoop` whether this list sits inside a `while` loop. The `continue`
     * instruction binds to the NEAREST enclosing loop, so a back-edge emitted
     * inside a user loop would jump to that loop instead of the function entry
     * (skipping everything between the two): no site is rewritten there, which
     * bails the whole function through the site count.
     */
    transformList(list, target, endOk, inLoop) {
        const out = [];
        let i = 0;
        while (i < list.length) {
            const instr = list[i];
            if (instr.k === "call" && instr.func === this.fn.name && !inLoop) {
                const carrier = instr.dst === undefined ? VOID : instr.dst;
                const scan = scanSuffix(list, i + 1, carrier, target, endOk);
                if (scan.ok && this.validSite(instr)) {
                    out.push(...this.rebindingMoves(instr));
                    out.push({ k: "continue" });
                    this.sites++;
                    i = scan.end;
                    continue;
                }
            }
            if (instr.k === "if") {
                // The branches' completions flow into the suffix after the if; when
                // that suffix moves the if-result to the function's return, the
                // branches inherit tail status with the suffix's entry carrier. When
                // the suffix is a lowered match's arm-skip — `if (ok) { return
                // <carrier> } else { <next arms> }` with the flag discipline proven —
                // a completed arm body returns the carrier unchanged too, so the
                // branches still inherit tail status (the suffix stays for the
                // not-matched paths; the rewritten branch never reaches it).
                const chain = !inLoop ? scanSuffix(list, i + 1, ANY, target, endOk) : { ok: false, entry: VOID, end: i + 1 };
                const skip = chain.ok || inLoop ? undefined : scanTransparentSkip(list, i + 1, this.fn.locals);
                let thenList;
                let elseList;
                if (chain.ok) {
                    thenList = this.transformList(instr.then, chain.entry, true, inLoop);
                    elseList = this.transformList(instr.else, chain.entry, true, inLoop);
                }
                else if (skip !== undefined) {
                    thenList = this.transformList(instr.then, skip.carrier, true, inLoop);
                    elseList = this.transformList(instr.else, VOID, false, inLoop);
                }
                else {
                    thenList = this.transformList(instr.then, VOID, false, inLoop);
                    elseList = this.transformList(instr.else, VOID, false, inLoop);
                }
                out.push({ k: "if", cond: instr.cond, then: thenList, else: elseList });
                // When every branch path terminates (tail calls became `continue`s,
                // or the branches returned explicitly), the suffix's trailing return
                // is unreachable: dropping it keeps the carrier locals from being
                // read after their writers became back-edges. Otherwise the suffix
                // stays and serves the fall-through paths that still produce a value.
                if (chain.ok && !(listTerminates(thenList) && listTerminates(elseList))) {
                    for (let j = i + 1; j < chain.end; j++)
                        out.push(list[j]);
                }
                i = chain.ok ? chain.end : i + 1;
                continue;
            }
            if (instr.k === "while") {
                // Nothing inside a loop may become a back-edge: the loop iterates or
                // exits past the instruction, and an inserted `continue` there would
                // re-enter this loop, not the function entry.
                out.push({
                    k: "while",
                    condInstrs: this.transformList(instr.condInstrs, VOID, false, true),
                    cond: instr.cond,
                    body: this.transformList(instr.body, VOID, false, true),
                });
                i++;
                continue;
            }
            out.push(instr);
            i++;
        }
        return out;
    }
}
/**
 * Convert one function's self-recursion to a loop. Returns whether the
 * function was transformed.
 */
/**
 * Functions above this many instructions keep plain recursion even when every
 * self-call is a tail call. The rewritten body is one `while` whose body holds
 * the whole original function, and engine code generators size their code
 * objects from the loop body — a body of tens of thousands of instructions can
 * cross V8's single-code-object limit and abort instantiation outright, where
 * the same instructions as plain recursion (one frame per arm chain, no
 * wrapper) compile fine. Ordinary transformed functions are two to three
 * orders of magnitude below this; the guard only ever engages for
 * machine-generated monsters.
 */
const MAX_TRANSFORM_INSTRS = 25_000;
/** Flattened instruction count of a body (explicit stack, like countSelfCalls). */
function countInstrs(list) {
    let n = 0;
    const stack = [list];
    while (stack.length > 0) {
        const instrs = stack.pop();
        for (const instr of instrs) {
            n++;
            if (instr.k === "if")
                stack.push(instr.then, instr.else);
            else if (instr.k === "while")
                stack.push(instr.condInstrs, instr.body);
        }
    }
    return n;
}
function tryTransformFn(fn) {
    const selfCalls = countSelfCalls(fn.body, fn.name);
    if (selfCalls === 0)
        return false;
    if (paramCapturedByClosure(fn))
        return false;
    if (countInstrs(fn.body) > MAX_TRANSFORM_INSTRS)
        return false;
    // The function's result carrier: the local of the trailing `return`, or the
    // unit value. Without it no call can be a tail call.
    const isUnit = fn.wasmRet === "none";
    let target = VOID;
    let topEndOk = false;
    if (isUnit) {
        // Falling off the end of a unit function's body is the implicit return.
        topEndOk = true;
    }
    else {
        const last = fn.body[fn.body.length - 1];
        if (last !== undefined && last.k === "return" && last.src !== undefined) {
            target = last.src;
        }
        else {
            return false;
        }
    }
    const transformer = new BodyTransformer(fn, target, topEndOk);
    const loopBody = transformer.transformList(fn.body, target, topEndOk, false);
    // A positionally-tail self-call that failed site validation (or any
    // non-tail self-call) leaves the count short: bail, keep plain recursion.
    if (transformer.sites !== selfCalls)
        return false;
    // The wrapper loop body must terminate on every path so control never falls
    // into another iteration without an explicit back-edge.
    if (!listTerminates(loopBody)) {
        loopBody.push(isUnit ? { k: "return" } : { k: "unreachable" });
    }
    const cond = {
        index: fn.locals.length,
        name: "$tco.cond",
        type: BOOL_TYPE,
        wasm: "i32",
        heap: false,
        isParam: false,
        isTemp: true,
    };
    fn.locals.push(cond);
    const loop = {
        k: "while",
        condInstrs: [{ k: "const", dst: cond.index, wasm: "i32", value: 1 }],
        cond: cond.index,
        body: loopBody,
    };
    fn.body = [loop];
    // Wasm validation needs the result value on the stack at function end; the
    // loop never exits, so a trailing unreachable satisfies the validator.
    if (!isUnit)
        fn.body.push({ k: "unreachable" });
    return true;
}
/**
 * Run self-tail-recursion elimination over every function of the module.
 * Mutates function bodies in place, like `insertRc`. Must run BEFORE
 * `insertRc` (the re-binding stores and back-edge drops are RC-relevant, and
 * the pass requires the pre-RC instruction shape).
 */
export function eliminateTailRecursion(module) {
    const transformed = [];
    for (const fn of module.funcs) {
        if (tryTransformFn(fn))
            transformed.push(fn.name);
    }
    return { transformed };
}
//# sourceMappingURL=tailrec.js.map