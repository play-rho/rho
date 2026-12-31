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
E0318 voice the SIMD surface answers (a build whose features list omits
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

## The shared spans: plain access over the arena's bulk data

The atomics are the region's COORDINATION surface. The region's BULK
data — numeric buffers resident where workers and the host reach them —
has its own surface, `@rho-libs/kernels`' `shared` unit, and its own
access law:

- **The arena.** `SharedArena` lays the arena over a range of the region
  the caller chose and hands out spans of it: 16-aligned hand-outs
  rounded to 16 bytes (a lane window at a span start takes the aligned
  hint), a frame-reset lifetime (`reset()` reclaims every span at once;
  the owning thread's call — a `SharedArena` handle is a heap object and
  heap objects never cross a thread), no per-span free. A full data area
  answers `KerErr.ArenaFull`; so does a hand-out at the counter's wrap
  point.
- **The reuse law.** The arena counts its hand-outs in a generation
  counter that increases by one per hand-out and never reuses a value
  (the counter is the region's lifetime count — a re-laid arena adopts
  the cell it finds). `reset()` records the serial the reclaim passes as
  the frame base, and a span is live iff its generation is past it: the
  current frame's spans coexist (a bump hands out disjoint ranges),
  every span of a reclaimed frame reads stale, and an access through a
  stale span answers the typed refusal (`KerErr.SpanStale` at the
  checked doors; `spanView`, the host door, answers 0) — never a
  dangling access.
- **The operations.** The spans' bytes move through the typed scalar
  loads and stores over raw addresses (`kernels/shared`'s
  `loadI8..loadF64`, `storeI8..storeF64`) and the 16-byte lane windows —
  one PLAIN wasm load or store each, any byte offset, the float widths
  moving the bits with no conversion step beside the memory access.
  These are NOT atomics and need none: plain accesses to disjoint
  ranges need no atomic, and the frame's spans are disjoint by
  construction.
- **The ordering law.** Plain is sound because every cross-worker
  ordering a protocol relies on is carried by a sequentially consistent
  flag pair: publish-then-flag — the data stores, THEN the flag store,
  THEN the notify — and the notify is load-bearing (a store alone never
  wakes a parked waiter; `tests/threads/pattern-lost-wake.rho` stages
  the reversed order as a fast named watchdog trap). A reader that
  observed the flag store observes every plain store the publisher made
  before it, so the plain accesses BETWEEN two flags are ordered by the
  flags' total order and none of them races. Plain accesses to
  INTERSECTING ranges from two threads with no flag between them are a
  data race, and nothing licenses one; two spans of one arena follow the
  intersecting-address-ranges overlap law (a kernel whose input and
  output spans intersect copies the read side first; a range-parallel
  split gives one output range to exactly one worker).
- **The host's door.** `spanView(span)` is the arena's export: a live
  span answers its base address, a stale span answers 0. The host cuts
  its typed array over the shared memory at the answered address (the
  embedder recipe lives in `docs/hosts.md`), and the access rules are
  stated there with it: the host writes a span only while no worker runs
  on it, reads what a worker published only after the publish-then-flag
  hand-off, and anything else is a data race.
- **The engines.** The threads-yes rows of `docs/engine-matrix.md`'s
  grid run every shape here (Node in-process, the Chromium and Firefox
  families); a plain wasmtime refuses the shared memory at instantiate,
  so a host on the refused side has no shared span at all — the
  atomics-only copying fallback (std/parallel's pool) is the path whose
  cost `lab/results/sharedbuf-arena.json`'s copying legs measure against
  the arena path.

## Where the proofs live

The orderings law's two-worker proof (`tests/threads/orderings.rho`, run by
`tools/threads.test.mjs`) pins the publish-then-flag behavior across
hundreds of rounds. The protocol library's own proofs — the handoff, the
generation counter, the barrier — live beside it in `tests/threads/`, and
`std/parallel`'s chunk handshake, ring and queue are written on these
primitives with no new language surface.
