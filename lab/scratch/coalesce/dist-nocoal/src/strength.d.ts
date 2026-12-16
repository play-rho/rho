/**
 * Induction-variable strength reduction: per-access address arithmetic becomes
 * loop-carried address registers.
 *
 * After bounds elision and the header hoist, a hot-loop element access still
 * pays, on every iteration, the index arithmetic (`i - k2`, `p * 4 + 1`, ...)
 * plus the `index * slotStride + dataPtr` addressing that a classic
 * strength-reducing compiler folds into a moving address register. This pass
 * does that fold: for a counting loop whose induction `i` it recognizes, every
 * qualifying element-access site whose index resolves to the affine form
 * `m * i + R` (R a sum of loop-invariant locals and a constant) gets a fresh
 * i32 local holding the site's element address, initialized before the loop to
 * `dataPtr + (m * init + R) * stride` and stepped by `m * step * stride`
 * immediately after the induction's own step write. The register tracks `m * i`
 * in lockstep — one step write, never inside a nested `while` — so at every
 * point of the body it equals the address the per-access arithmetic computes,
 * and the site is annotated (`addrLocal`, ir.ts) to use it.
 *
 * Soundness rests on three proofs, each by exhaustiveness like hoist.ts's:
 *
 * 1. The receiver's data pointer never changes inside the loop. The pass
 *    annotates only sites the header hoist already claimed (`hoistedPtr` set):
 *    hoist.ts scanned the loop and proved no instruction inside it can write
 *    +12 or +20 of any object, and that the receiver local stays pinned — so
 *    the hoisted pointer word equals what a per-access header load would read
 *    on every iteration. The address register is derived from exactly that
 *    word, so it inherits the proof.
 * 2. The index form. The resolver follows write-once producer chains of plain
 *    i32 arithmetic (const/copy/add/sub/mul-by-constant) and yields
 *    `m * i + R`; the induction's own local (and any copy of it) contributes
 *    to `m`, every other atom must have no write inside the loop (rho's
 *    definite-initialization rule makes the prologue's read of such a local
 *    well defined, and loop invariance makes its value at the prologue the
 *    value every per-access computation saw). The start value itself must
 *    dominate the loop: the entry list is scanned flat, so any control flow
 *    between the induction's init write and the loop — or a rewrite of a
 *    start-form atom in that span — refuses the loop (the induction may have
 *    been advanced by an intervening loop the flat scan cannot see).
 *    `m = 0` (index independent of the induction) is refused: there is
 *    nothing to reduce. Every numeric constant that enters an emitted
 *    instruction is checked against the i32 encoding first.
 * 3. The lockstep. The register's runtime value at entry is
 *    `ptr + (m * init + R) * stride` and each step adds `m * step * stride`;
 *    i32 arithmetic is a ring, so `addr_j = ptr + (m * i_j + R) * stride`
 *    mod 2^32 on every iteration — wraparound included. A `continue` that
 *    skips the step write skips both the induction and the register; a step
 *    inside an `if` steps both. A CHECKED site keeps reading its index
 *    operand for the bounds check and the trap record; the register only
 *    replaces the address arithmetic, so trap behavior is unchanged.
 *
 * After annotation, index producer chains that fed ONLY unchecked annotated
 * sites are dead; a small scalar DCE removes them (const/copy/add/sub/mul/
 * store producers of write-once i32 non-heap locals whose read count fell to
 * zero), so the folded-away arithmetic does not linger as dead instructions.
 * Everything removed is scalar-only, so the RC balance the verifier re-checks
 * after this pass is untouched by construction.
 *
 * Runs after `hoistInvariantAccess` (it reads `hoistedPtr` as the loop
 * qualification) and before the balance verifier, which sees only plain
 * non-heap i32 computation.
 */
import { IrModule } from "./ir.js";
export declare function reduceInductionAddresses(module: IrModule): void;
//# sourceMappingURL=strength.d.ts.map