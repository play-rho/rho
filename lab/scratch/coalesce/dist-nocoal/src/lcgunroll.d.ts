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
import { IrModule } from "./ir.js";
export declare function unrollLcgRecurrences(module: IrModule): void;
//# sourceMappingURL=lcgunroll.d.ts.map