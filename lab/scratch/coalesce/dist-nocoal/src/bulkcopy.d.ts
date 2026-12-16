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
import { IrModule } from "./ir.js";
export declare function rewriteBulkCopies(module: IrModule): void;
//# sourceMappingURL=bulkcopy.d.ts.map