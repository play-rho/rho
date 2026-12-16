/**
 * Bulk-fill recognition: `array_new` + a counting push loop storing one
 * constant element per iteration becomes one `memory.fill` inside a fresh-
 * allocation helper.
 *
 * The shape is the prefill idiom —
 *
 *   let buf: Array[byte] = array_new();
 *   let mut i = 0;
 *   while i < len { buf.push(0); i += 1 }
 *
 * — which today pays one push call per element (growth checks, counter, the
 * works) for every slot. The rewrite replaces the WHOLE region with a call to
 * `__rho_array_fill_new*(tag, value, n)` (or `__rho_bytes_fill_new(value, n)`),
 * whose body mirrors `rho_array_new`'s allocation and then paints the data
 * buffer with one bulk-memory `memory.fill`. luma's 8.3-million-slot prefill
 * becomes one memset.
 *
 * Soundness law — the rewrite fires only when the loop provably stores every
 * slot exactly once, so the helper's {len, cap, data} state is exactly what
 * the pushes would have produced modulo allocation timing (never observable:
 * `cap` feeds only allocation sizes — growth decisions and the disposal
 * walk's free size — and the invariant "buffer bytes = cap * stride" holds
 * for the helper's cap just as for the growth sequence's):
 *
 * - The array is FRESH: `rho_array_new*` / `rho_bytes_new` in the same list,
 *   its result consumed by the one declare of the receiver local, nothing
 *   else between the allocation and the loop except the counter's init
 *   writes. No alias could have reached the object: it had no readers before
 *   its declare.
 * - The loop is the canonical counting shape, straight-line: the condition is
 *   exactly `i < n` over plain loads (i starts at the constant 0), the body
 *   is flat scalar code containing exactly one call — the push, whose
 *   receiver traces to the fresh local — and exactly one write to the
 *   counter, the step `i + 1`. No `break`/`continue`/`return`/nesting exists
 *   to skip or duplicate an iteration, so the loop runs exactly max(0, n)
 *   times, appending one element per run: slots [0, max(0, n)) each exactly
 *   once, final length max(0, n).
 * - The pushed value resolves through write-once copies to one numeric
 *   constant whose byte pattern is UNIFORM across the slot width (all 4 word
 *   bytes equal, all 8 wide bytes equal, any byte for byte slots) —
 *   `memory.fill` paints one byte, so only a uniform pattern is expressible.
 *   A computed or non-uniform value leaves the loop untouched (fir's LCG
 *   sample fills keep their pushes).
 * - The counter is dead after the loop: no read of it anywhere outside the
 *   rewritten region, so dropping its init and step writes loses nothing.
 *
 * The helper's result feeds the same declare the allocation fed, so rc-insert
 * sees the ordinary shape (a heap producer consumed by a local) and the
 * balance verifier checks the rewritten region like any other. Runs after
 * bounds elision (the build law's length knowledge is decided on the
 * lowerer's shapes, before this rewrite) and before rc-insert.
 */
import { IrModule } from "./ir.js";
export declare function rewriteBulkFills(module: IrModule): void;
//# sourceMappingURL=bulkfill.d.ts.map