/**
 * User-function inlining: an IR pass between tail-recursion elimination and
 * bounds-check elision.
 *
 * Pipeline position, and why it holds:
 * - AFTER `eliminateTailRecursion`: a tail-recursive function's body is by
 *   then a wrapper `while` whose back-edges are `continue` instructions. A
 *   `continue` binds to the nearest enclosing loop at emission, so inlining
 *   code that contains one into a caller loop would redirect the back-edge
 *   into the CALLER's loop. The pass therefore refuses callees whose body
 *   carries `brk`/`continue` outside any of the callee's own `while`s (the
 *   exact shape tailrec creates), which keeps rewritten loops intact; the
 *   ordinary rho `break`/`continue` inside a callee's own loops stay inside
 *   them after mapping and remain correct. Running after tailrec also means a
 *   self-recursive callee is never re-inlined through its rewritten shape:
 *   tail-recursive functions are excluded by the call-graph cycle rule below
 *   anyway (their self-calls became `continue`s, so most no longer even have
 *   call edges).
 * - BEFORE `elideBoundsChecks`: inlined loop bodies present the canonical
 *   counting-loop shape to the range analysis exactly like hand-written code,
 *   so element accesses inside inlined callees elide their checks too.
 * - BEFORE `insertRc`: the merged body receives its RC operations exactly
 *   like hand-written code, and `verifyRcBalance` then checks every merged
 *   function for free. The mapping preserves the pre-RC shapes rc-insert and
 *   the elision analysis match on: every instruction kind is copied 1:1 with
 *   fresh local indices, nothing is reordered, and an argument transfer
 *   becomes the `storeLocal` move rc-insert already understands (consume
 *   source, own destination) — the same law the `call` instruction it
 *   replaces follows.
 *
 * What is inlined: direct `call` instructions whose target is a known IrFunc
 * of the same merged module (generics are monomorphized, imported units are
 * flattened, closure bodies and devirtualization thunks are ordinary IrFuncs,
 * so their call sites qualify the same way). `callIndirect` sites are never
 * touched — dynamic dispatch stays dynamic. Callees that are runtime helpers
 * (not in `module.funcs`) are invisible to the pass.
 *
 * Eligibility per callee, all required:
 * 1. Not self-recursive and not on a call-graph cycle: strongly connected
 *    components are computed once per pass; only singleton SCCs without a
 *    self-edge qualify, so a function is never inlined into its own SCC
 *    chain.
 * 2. Body size (instructions counted recursively through nested block
 *    bodies, excluding `declareLocal`) <= INLINE_BODY_BUDGET.
 * 3. No `brk`/`continue` outside the callee's own `while`s (the
 *    tail-recursion interaction above).
 * 4. A non-unit callee produces its result through `return` instructions and
 *    ends its top level with `return` or the lowerer's unreachable
 *    stack-shape filler; a site whose destination local disagrees with the
 *    callee's result arity (never produced by today's lowerer) is skipped.
 *
 * Early returns and drop timing: EVERY site becomes a `blockScope` region (a
 * void Wasm block). That does two jobs. First, rc-insert homes the mapped
 * body's locals in the region's frame, so the callee's frame-end drops fire
 * at region end — the exact moment the standalone callee's frame would have
 * ended. Splicing without the region would slide those drops to the caller's
 * function exit, extending object lifetimes past the source program's scope
 * exits — observable through `weak_upgrade` (a witness whose target died
 * inside the callee must upgrade to None after the call site, not after the
 * caller returns). Second, when the callee has early returns, EVERY return
 * becomes `storeLocal <carrier> <- src` + `leaveBlock`, so control lands
 * after the block — the call site — instead of returning from the caller.
 * The carrier is the call's own destination local; the inliner declares it
 * BEFORE the block so rc-insert homes it in the caller's frame (a block-exit
 * drop would release the return value before the continuation reads it).
 * On shapes whose static fall-through is dead (match arm-skip chains end in
 * explicit returns, so the branch-merge rules discard whatever the returning
 * branches stored), a heap carrier is additionally zero-initialized before
 * the block: the RC state machine then sees a defined slot on the dead path
 * (dropping null is a documented no-op), while every dynamic path overwrites
 * it before leaving the region.
 *
 * Budgets (see the constants below): a hard fixpoint cap, a per-caller growth
 * cap, and a global instruction budget per module bounding total inlined
 * volume so compile time stays linear-ish. The per-caller cap lets a caller
 * at most double from its size at pass entry — plus the mechanical
 * replacement of its own call sites (each eligible site's mapped body size,
 * precomputed per iteration): a hot callee called from 200 sites of one
 * caller must inline completely (its sites replace calls with bodies, not
 * grow the caller's own code), while a cascade — inlined bodies pulling in
 * further inlined bodies — stays bounded by the doubling headroom. Sites are
 * rewritten in module order and in body order, budgets included, so identical
 * input produces byte-identical output.
 *
 * Dead callees: the pass never removes functions. A callee whose every caller
 * was inlined loses its last reference and the emitter's existing
 * reachability walk (roots: `main` and the exports) drops it from the module;
 * a call site inside an already-dead function may still spend budget units on
 * code that never reaches the output, which costs less than mirroring the
 * emitter's reachability walk every iteration would.
 */
import { IrModule } from "./ir.js";
/**
 * Maximum mapped body size of an inlinable callee (instructions, counted
 * recursively through `if`/`while`/`blockScope` bodies, excluding
 * `declareLocal`). 30 sits just above the suite's small helpers and below the
 * scaling shapes' worker functions (40+ instructions): the compiler suite's
 * helpers all inline, `many-functions`/`big-match` workers stay calls, and
 * hot many-site callees inline completely under the caller allowance below.
 */
export declare const INLINE_BODY_BUDGET = 30;
export interface InlineResult {
    /** Call sites rewritten, summed over all iterations. */
    sites: number;
    /** Iterations executed, including the final one that changed nothing. */
    iterations: number;
}
/**
 * Run user-function inlining over every function of the module, to a fixpoint
 * or until a budget closes. Mutates function bodies and caller local lists in
 * place, like the other IR passes.
 */
export declare function inlineFunctions(module: IrModule): InlineResult;
//# sourceMappingURL=inline.d.ts.map