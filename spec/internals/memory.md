# The memory model

The runtime's memory law: the object header, the allocator, and the drop
walk. The language-facing consequences (what a `Weak[T]` sees, when a `Drop`
hook runs, what the leak report counts) live in the reference sections —
`spec/reference/types.md` for the value shapes and
`spec/reference/modules.md` for the drop hook and the leak report; the RC
pass that inserts and verifies the counts is a pipeline stage
(`spec/internals/pipeline.md`).

## The header and the counts

Heap objects carry an 8-byte header (`strong_rc: u32`, `weak_rc: u32`), so
`Weak[T]` needs no layout of its own. Reference counting (Perceus/ARC style)
is inserted by a dedicated IR pass and verified by a balance checker before
a module is emitted — the counts are proven, not trusted. Freeing a value
walks its dying children iteratively: the runtime queues them on a drop
stack grown from the heap, so dropping depth is bounded by linear memory,
not by the embedder's call stack — a `Cons` chain millions of levels deep
drops without a trap.

## The allocator

Freed memory is recycled, not abandoned: a block whose strong and weak
counts both reach zero goes back to a size-class free list — power-of-two
classes from 16 B to 2 GiB, one LIFO list per class, exact-class pops with
no splitting — and the next allocation of the same class takes it back with
its payload zeroed. The bump pointer therefore stops growing once the churn
reaches steady state: a program's peak memory tracks its live set rather
than its cumulative allocations, and reuses the same blocks in the same
order on every run. Large requests beyond the class table, and buffers
whose size the runtime cannot recover — like a scalar-array element buffer
below the minimum class — are the documented exceptions: they are
abandoned, never misclassified.

Allocating past the linear memory limit imports nothing non-standard: the
growth refusal compiles to a trap that carries the kind-2 failure record,
so the module stays a plain WASI command (the abort law — every runtime
allocation happens before the state changes it enables, and the abort ends
the call — is `spec/reference/modules.md`'s, under Runtime failures).
