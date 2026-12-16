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
import { IrModule } from "./ir.js";
export declare function unrollCountingLoops(module: IrModule): void;
//# sourceMappingURL=unroll.d.ts.map