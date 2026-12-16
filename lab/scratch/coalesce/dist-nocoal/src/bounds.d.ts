/**
 * Range-analysis elision of element-access bounds checks.
 *
 * The emitter bounds-checks every array/bytes access against the collection's
 * length. Inside a loop whose shape proves the index in range, the check is
 * dead weight, so this pass renames the provably-in-bounds sites to the
 * `*_unchecked` runtime helpers — the exact bodies the checked helpers had
 * before checks landed — and leaves every other site checked. Running before
 * rc-insert means the shapes below are the lowerer's; rc-insert then picks
 * borrowed variants for the renamed calls exactly as it would for checked ones
 * (see BORROW_RECEIVER in rc.ts).
 *
 * The proven shape is the canonical counting loop, in three spellings the same
 * IR produces:
 *
 *   for i in 0..a.len() { ... a.get(i) ... a.set(i, v) ... }   (for-range)
 *   let n = a.len(); let mut i = 0; while i < n { ... }        (user while)
 *   for v in a { ... }                                         (for-in, the
 *                                                               implicit get)
 *
 * Lowered, all three are a `while` whose condition is exactly
 * `counter < end`, where the counter starts at a non-negative i32 constant and
 * every write to it inside the body is `counter = counter + 1`, and where
 * `end` is produced by `rho_array_len` / `rho_bytes_len` on the receiver X —
 * the same local every elided access traces its receiver to. Then every
 * counter value during the body lies in 0..end, and `end` equals the length of
 * X's object at loop entry.
 *
 * That last clause is where the soundness work is: `end` must stay a valid
 * upper bound for X's length while the body runs. The proof is by
 * exhaustiveness, and it is deliberately strict: a loop qualifies only when
 * its body and the stretch between the length call and the loop (the "gap",
 * nested control flow included) contain NOTHING but plain scalar computation
 * and, inside the body, element reads/writes and length reads whose receiver
 * traces back to X itself. Every call that is not one of those is rejected —
 * pushes and pops would change the length; a user function, a dispatched
 * closure, a struct field store or an allocation could reach X's object
 * through an alias this pass does not track. rho has no mutable global state,
 * so a call that does not receive an alias cannot reach X — but tracking
 * aliases is exactly the complexity the strict rule buys its way out of: a
 * rebound `let b = a` can never carry the proof (a local written more than
 * once anywhere in the function is never traced through), and a boxed
 * (mutably captured) receiver reads through its cell — loadField is not a
 * traceable edge — so it always keeps its checks.
 *
 * What is deliberately NOT proven, and stays checked: indices that are not the
 * loop counter itself (`a.get(i - 1)`, `a.get(p * 4)`), bounds that are plain
 * locals rather than a length call (`while i < n` with `n` from elsewhere),
 * inclusive ranges (`<= end` would hit the index equal to the length),
 * counters that do not step by +1, and length calls in another list than the
 * loop's own (their gap is not a straight scan).
 *
 * Those refusals are exactly where the second half of the pass picks up: the
 * interval analysis below the counting-loop proof handles affine indexes over
 * induction variables (`xs.get(idx - k2)` over two nested inductions,
 * `buf.get(base + 1)` over an offset local), plain-local bounds, and receiver
 * lengths known from a build loop instead of a snapshot. It runs only on
 * loops the counting-loop proof rejected, so every shape above keeps the
 * historical law — and the tests pinning it — untouched.
 */
import { IrModule } from "./ir.js";
export declare function elideBoundsChecks(module: IrModule): void;
//# sourceMappingURL=bounds.d.ts.map