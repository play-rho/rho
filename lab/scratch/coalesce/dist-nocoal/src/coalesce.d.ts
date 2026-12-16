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
import { IrModule } from "./ir.js";
export declare function coalesceTempLocals(module: IrModule): void;
//# sourceMappingURL=coalesce.d.ts.map