# Atomics — the shared region's words and their orderings

The threads tier (`[build].features = ["threads"]`) reserves a shared
region of linear memory — a fixed, immortal, zero-initialized block the
compiler lays below the heap start — and the atomic operations are its
surface: typed operations over raw i32 and i64 words at raw addresses
inside it, each lowering to exactly one wasm atomic instruction at the
site. The operations are public core builtins, callable bare in any
source (`atomic_add_i32(base, 5)`), and `std/atomic` is their typed,
documented wrapper — nothing about a name, a route or a filename grants
or gates them; the gate is the build's `threads` feature alone, the same
E0213 voice the SIMD surface answers (a build whose features list omits
`threads` refuses every direct atomic call at its site, naming the fix).
This chapter states the memory model those operations carry: the
orderings everything observes, and the widths the proposal gives.

## The ordering: one total order, sequentially consistent

Every atomic operation in `std/atomic` — every width, every operator — is
**sequentially consistent**. That is the whole ordering story, because it
is the whole ordering the wasm threads proposal gives its instructions:
there are no acquire/release spellings in the proposal's instruction set,
and there are no relaxed atomics in this surface (the relaxed-simd tier's
`relaxed` forms are a different, weaker contract — `std/atomic` never
reaches them). What the law means, concretely:

- **One total order.** All of the sequentially consistent operations of all
  the workers — loads, stores, the read-modify-write family, the
  compare-and-swaps — read and write as if through one single total order
  over the whole run. Any two workers reading the same cell during the same
  window see the same sequence of writes to it.
- **Publish-then-flag is exact.** A worker that stores data and then stores
  (or add-s) a flag gives every other worker that observes the flag's new
  value the data too — the reads cannot tear the order the publisher wrote.
  This is the message-passing shape the whole tier's protocols stand on;
  `tests/threads/orderings.rho` proves it on two workers across hundreds of
  rounds, deterministically.
- **An rmw reads the last write in the order.** `addI32` answers the old
  value that the total order puts immediately before its own write — N
  workers adding 1 leave the cell at exactly N, whatever the interleaving,
  and the answers are exactly 0, 1, ..., N−1 in some order.
- **A cas claims exactly once.** The claim loop (swap the cursor when it
  still reads the expected value) partitions work or tokens exactly once,
  because two overlapping cas attempts resolve through the same total
  order — the loser sees the winner's write and retries.
- **The wait/notify pair rides the same order.** The publisher's value
  store lands before its notify wakes anyone, and a waiter parks on the
  value its decision read — the generation-counter law `std/parallel`'s
  recipes spell. A wake is never lost behind the store that caused it.

There are **no fences to spell**: the language carries no fence form, and
no protocol on the region needs one, because every access is already in the
one order. A plain (non-atomic) load or store over a shared-region address
is NOT part of this surface — the region's words move only through the
atomic operations (the bare `atomic_*` builtins, `std/atomic`'s typed
wrappers, and `std/parallel`'s copy kernels, which lower to these
atomics), so a protocol can never accidentally read unordered.

## The width matrix

The proposal gives the narrow widths loads and stores only; the
read-modify-write family, the compare-and-swap and the wait live at 32 and
64 bits. `std/atomic` spells exactly that matrix:

| width | load | store | rmw / cas / wait-notify |
| --- | --- | --- | --- |
| 8 | `loadI8` | `storeI8` | — |
| 16 | `loadI16` | `storeI16` | — |
| 32 | `loadI32` | `storeI32` | `addI32 subI32 andI32 orI32 xorI32 xchgI32 casI32 pollI32 notifyI32` |
| 64 | `loadI64` | `storeI64` | `addI64 subI64 andI64 orI64 xorI64 xchgI64 casI64 pollI64` |

The narrow accesses are i32 words at the site:

- a narrow **load zero-extends** — `loadI8` answers the byte 0..255, 
  `loadI16` the half 0..65535, each as an i32;
- a narrow **store truncates** — `storeI8(a, v)` writes `v`'s low byte,
  `storeI16(a, v)` its low half; the high words of the operand are the
  caller's value discipline;
- every width shares the one seq_cst total order, so a protocol may mix
  widths over its layout freely (a byte flag beside a 32-bit counter beside
  a 64-bit sequence) and the orderings above hold unchanged.

## Alignment

The program's layout law: a byte access needs no alignment, a 16-bit
access a 2-aligned address, the 32-bit family a 4-aligned address, the
64-bit family (including `pollI64`, whose expected word is the full i64)
an 8-aligned address. A misaligned wide cell traps in the engine with the
located record naming the site — the region's immortal words are laid out
by the program, and the alignment is part of laying them out.

## Where the proofs live

The orderings law's two-worker proof (`tests/threads/orderings.rho`, run by
`tools/threads.test.mjs`) pins the publish-then-flag behavior across
hundreds of rounds. The protocol library's own proofs — the handoff, the
generation counter, the barrier — live beside it in `tests/threads/`, and
`std/parallel`'s chunk handshake, ring and queue are written on these
primitives with no new language surface.
