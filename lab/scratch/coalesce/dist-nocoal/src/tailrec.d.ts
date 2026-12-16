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
import { IrModule } from "./ir.js";
export interface TailRecResult {
    /** Names of the functions whose self-recursion became a loop. */
    transformed: string[];
}
/**
 * Run self-tail-recursion elimination over every function of the module.
 * Mutates function bodies in place, like `insertRc`. Must run BEFORE
 * `insertRc` (the re-binding stores and back-edge drops are RC-relevant, and
 * the pass requires the pre-RC instruction shape).
 */
export declare function eliminateTailRecursion(module: IrModule): TailRecResult;
//# sourceMappingURL=tailrec.d.ts.map