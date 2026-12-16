/**
 * Loop-invariant hoisting of element-access operands.
 *
 * The emitter inlines every element access into an in-place load or store,
 * but the inlined shape still reads the receiver's length (+12) and data
 * pointer (+20) from the object header on every access. Engines do no LICM
 * over wasm memory accesses (any load may alias any store), so a tight loop
 * like a FIR inner tap or a luma row pays two dependent L1 loads per access
 * just to re-read words that cannot change. This pass hoists them: for every
 * `while` whose body provably executes no header-mutating instruction, it
 * loads each accessed receiver's length and data pointer once before the
 * loop into fresh i32 locals and annotates the access sites, which the
 * emitter then reads instead of the header.
 *
 * The proof is the same by-exhaustiveness strictness `bounds.ts` uses, and
 * it is about headers only, which makes aliasing irrelevant: the claim is
 * "no instruction inside the loop can write +12 or +20 of ANY object", so no
 * alias tracking is needed. Header words are written by exactly one thing —
 * the structural helpers (push/pop/insert and their kin); loads and stores
 * of elements, in bounds or (within the sandbox) out, write no header. The
 * scan therefore allows only
 *
 *   - element get/set/len calls on array/bytes receivers (`rho_array_*`,
 *     `rho_bytes_*`, all `_b`/`_unchecked` spellings) EXCEPT the unchecked
 *     sets: a checked set writes element data, never a header; a bounds.ts
 *     renamed set writes proven in-bounds data; but the user-facing
 *     `setUnchecked` builtin lowers to the same `*_unchecked` name with an
 *     UNPROVEN index, and a wild unchecked store can land on any header in
 *     memory — so any unchecked set rejects the loop. Unchecked gets stay:
 *     a load cannot clobber anything;
 *   - plain scalar computation and control flow (const/load/store, binops,
 *     casts, field and payload reads, nested if/while/blockScope, break and
 *     continue), plus `dup`/`drop`/`dupReg` RC traffic — a dropped alias can
 *     never kill the hoisted receiver while its own local still holds a
 *     reference, and a moved-out receiver (a store consuming it) leaves the
 *     object alive with the hoisted words still naming its header.
 *
 * Every call outside the set (a user function could push through an alias;
 * an indirect call could do anything), every allocation-shape instruction
 * and every struct field store rejects the whole loop — allocations are in
 * fact header-neutral (a fresh object has no aliases), but the win does not
 * need them and the strictness is free. Per receiver the pass also demands:
 * the receiver local is never written or dropped inside the loop (the hoist
 * reads the local once at loop entry, so the object must stay pinned), and
 * every site on it is borrowed-receiver (`borrowRecv`, set by rc-insert) —
 * an owned site drops the receiver inside the loop, and a hoisted pointer
 * read past that drop is use-after-free.
 *
 * Correctness of the values is what makes the transform observation-free:
 * the hoisted words equal what a per-access load would have read on every
 * iteration, so results are bit-identical and a failing bounds check reports
 * the same index, length and source offset as before. The two extra loads
 * run even when the loop body never does (a read from a live object's
 * header is inert); the hoisted locals are non-temporaries, so the local
 * cleanup planner leaves them alone. Runs after rc-insert (it reads
 * `borrowRecv`) and before the balance verifier, which sees only the two
 * plain non-heap `loadField` reads per receiver and stays balanced.
 */
import { IrModule } from "./ir.js";
export declare function hoistInvariantAccess(module: IrModule): void;
//# sourceMappingURL=hoist.d.ts.map