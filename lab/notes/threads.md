# Threads over shared memory: the probe matrix, the design laws, phase 1

Todo item 20's Parallelism lever — "threads over SharedArrayBuffer with
atomics; data-parallel loops with a deterministic reduction order; RC
values never cross a thread; worker pools from the glue" — lands in
stages, and this note is the design document the follow-up lanes build
on. Phase 1 (this landing) is the foundation: the opt-in `threads`
feature tier, the imported shared memory, one shared region with a
stable address, the atomic primitives reaching the emitter as single
wasm instructions through the element-access inline machinery
(std/atomic as the unit), the `rho run --workers N` pool on Node's
worker_threads, and two deterministic 2-worker proofs in the suite.
Phase 2+ (the lanes after this one): data-parallel loops over the same
primitives with a stated deterministic reduction order, the futex-shaped
coordination patterns (the wait/notify pair already works end to end),
the playground's worker story (the browser embedding of the same
protocol), and — if the numbers ask for it — per-worker heap
partitioning, which phase 1 explicitly does not attempt.

Records: this note (the probes and the laws), `tools/threads.test.mjs`
(the proofs and the shape pins), `tests/threads/` (the proof programs
under their own `rho.toml` declaring the tier), `std/atomic.rho` +
`std/tests/atomic_api.rho` (the unit and its API driver).

## The probe verdicts (what decided the design)

| shape | Node 26.15.0 / V8 | wasmtime 40.0.0 default | wasmtime flagged |
| --- | --- | --- | --- |
| module validates over a shared memory + `i32.atomic.load` (the features.ts probe) | native | validates | validates |
| module INSTANTIATES against a shared memory | native | **refused** — a module DEFINING the shared memory: "shared memory support is disabled for this engine" (`-W threads=y -W shared-memory=y` accepts it); a rho threads module, whose memory is an IMPORT, fails under plain `wasmtime run` one wall earlier: "unknown import: `rho::memory` has not been defined" — a plain command provides no host glue | the flag pairing plus a host providing `rho.memory` |
| `i32/i64.atomic` load / store / rmw.add / cmpxchg | native | (behind the flag) | native under the flag |
| `memory.atomic.wait32` with infinite timeout, called FROM INSIDE wasm, main thread | works (returns not-equal / waits) | (behind the flag) | works |
| `memory.atomic.wait32` in worker threads + `memory.atomic.notify` from the main thread | works — the futex shape, end to end | (behind the flag) | works |
| two `worker_threads` sharing ONE `WebAssembly.Memory` object (postMessage) and adding 1000 rmw-adds each | final counter exactly 2000 | n/a (no workers) | n/a |

The decisive rows: V8 answers everything, including the wait/notify
pair from inside wasm — the embedding allows a real futex without any
WASI. Plain wasmtime refuses at INSTANTIATE (validation alone passes,
which is exactly what the tier probe checks — the matrix's validate
cells say nothing about instantiation). The repo's engines law
(`spec/internals/abi.md`: the default build runs on Node's V8 AND plain
wasmtime) therefore pins the shape: the default build never carries a
shared memory, and `threads` is an opt-in tier whose declaration IS the
codegen switch — the same opt-in shape relaxed-simd's determinism note
established, with the refusal named by the recorded tier at every host.

The atomic opcode encodings were pinned against V8 by an opcode scan
(several sit at non-obvious numbers, now constants in
`packages/compiler/src/wasm/emit/ops.ts`): notify is 0xFE 0x00 with
operand order (address bottom, count top); the waits are 0x01/0x02
with (address, expected, i64 timeout); the fence is 0x03 with one
reserved zero byte; the rmw families run add 0x1E.., cmpxchg 0x48...
and the 64-bit forms take memarg alignment 3.

## The design laws (the todo's own words, made concrete)

**RC values never cross a thread.** Rho heap objects — strings,
structs, closures, arrays — are single-threaded forever: their RC
headers are plain words no second thread may read or write, and the
dup/drop discipline assumes exactly one thread per object. Nothing in
std/atomic touches the heap. What crosses is RAW memory only: i32 and
i64 words at raw addresses in the SHARED REGION, coordinated by the
wasm atomics. A worker body's law follows: no constructing, no
printing, no reading — pure arithmetic and the primitives, because an
allocation would bump the shared `g_heap_ptr` global's target with two
instances racing (phase 1 does not partition the heap; the law keeps
the proof honest instead).

**Worker pools come from the HOST GLUE, never from rho source.** rho
source declares the shared region and the atomic protocol; the host
spawns the workers. The CLI's shape: `rho run --workers N` spawns N
`node:worker_threads` (packages/cli/src/run-worker.ts), each
instantiating the SAME module against the SAME `WebAssembly.Memory`
object and calling the designated entry `workerMain(workerId: i32) ->
i32` with its id, 0..N-1, while the main thread runs `main()`. The
protocol — who writes which offsets, who signals — is the rho test
program's business, spelled in its source with std/atomic's words.

**The shared memory is an IMPORT, not a definition.** A defined memory
gives each instantiation its OWN buffer — the exact sharing the feature
must refuse. So a threads build imports its memory under `rho.memory`
(module `rho`, the namespace the oom hook already uses) with shared
limits (min = initial pages, max = required by the proposal; the
default ceiling is 256 pages / 16 MiB or the initial size, `[build]
max-pages` raises it), omits the memory section, and exports the
imported memory under the usual `memory` name so every consumer that
reads `exports.memory` keeps working. The importing host
(`instantiateRho` and the CLI's byte host alike) reads the limits back
out of the import section (`readSharedMemoryImport` — a bounds-checked
walk, the ABI readers' discipline) and creates the ONE
`WebAssembly.Memory({ initial, maximum, shared: true })` every instance
receives; `memory.buffer` reads back as a SharedArrayBuffer.

**The shared region is below the heap, immortal, zero-initialized.**
The emitter reserves `SHARED_REGION_BYTES` (4 KiB, phase-1 size) between
the static data and `heapStart`, 8-aligned like every static region,
when — and only when — the build declares threads. Nothing the allocator
hands out can overlap it, nothing frees it, and an address taken once is
valid for the module's whole life on every instance sharing the memory.
The base reaches rho source through `atomic.regionBase()` (the
`rho_atomic_region_base` inline answers an `i32.const` of the reserved
address); offsets beyond it are the program's layout. A fresh shared
memory reads zero, which is what every proof protocol initializes
against.

**The gate is the cfg, the gate's error is the variant.** std/atomic is
the unit the tier is gated through: every item carries
`#[cfg(threads)]`, so a build whose features omit `threads` compiles
the unit to nothing — importing it stays clean, and a use of one of its
names is the ordinary undefined-name error naming the `#[cfg(threads)]`
variant (the std/simd law verbatim). The primitives themselves are
std-only (`STD_ONLY_PRIMITIVES`: user code cannot spell
`atomic_load_i32`; std/atomic is their only home, and the free
functions are its public surface). A stated `#![requires(threads)]`
contract refuses on a threads-off build with E0213 at the attribute —
the machinery that predates the codegen, now backed by one.

**Atomics are emit-time inlines, one instruction per site.** The
primitives lower to plain `call rho_atomic_*` instructions and expand
in place at emission through the SAME machinery as element access
(plan.ts's `ELEMENT_ACCESS` shapes + fe-access.ts's expansion): no IR
kind was added, every optimizer pass sees an ordinary call, and the
emitted site is one 0xFE instruction plus its operand pushes — no
runtime helper body exists, no call at run time, no bounds check (the
shared region's addresses are the program's discipline), no RC traffic.
scan.ts's two walkers (helper-demand discovery, peak operand-stack
depth) learned the 0xFE vocabulary with the same
unknown-sub-opcode-throws checksum law the SIMD space keeps, so an
emitted body can never carry an atomic shape the scanner does not
know.

**Worker instances share the memory; the trap record stays honest.**
Two instances' globals are per-instance, but the static data — the trap
record at 3840 included — sits in shared memory. `main`'s and every
`pub fn` export's prologue resets the record's kind word to 0, so a
worker entering `workerMain` resets it too; concurrent writes of 0 are
idempotent, and a worker that TRAPS fills the record with the same
shape the main thread's traps use (the CLI reports the main thread's
verdict and the worker's trap text together). A per-worker record is a
phase-2 cleanup if the diagnosis story ever needs it; phase 1 names the
limitation here instead of paying bytes for it.

## The proofs (what phase 1 pins)

`tools/threads.test.mjs`, 13 checks, all through the real pipeline:

- The probe matrix: the features.ts threads probe validates; a fresh
  shared memory's buffer is a SharedArrayBuffer reading zero.
- The byte shapes: a default build defines a plain memory, imports
  nothing, records no features; the same source under
  `features: ["threads"]` imports the shared memory (`rho.memory` with
  initial+maximum), records `["threads"]` in the `rho_abi` section,
  drops the memory section, and still exports `memory`. Importing
  std/atomic under the default build adds no section, no import, no
  record — and no module bytes beyond the composite-position offset
  every import line already carries.
- The gate: a threads-off use of std/atomic refuses naming the
  `#[cfg(threads)]` variant; the same use compiles under the tier;
  `#![requires(threads)]` on an off build is E0213.
- The API: `std/tests/atomic_api.rho` drives every primitive and
  handle at its documented boundary single-threaded (store/load, the
  add chain's old values, cas hit and miss, the i64 family, poll's
  not-equal fast path, notify with no waiters), leak-free, RC-verified.
- THE PROOFS, three rounds each: two workers × 1000 `addI32(1)` on one
  cell, main spinning on per-worker done flags — the counter reads
  exactly 2000 (`tests/threads/workers-add.rho`); two workers
  cas-claiming ranges of 0..999 off one shared cursor with i64
  per-worker cells (a 16-byte stride, so no cell overlaps a neighbor —
  the first draft of the proof put its done flags inside an i64 cell
  and the totals gained exactly 2^32 each, deterministically, which is
  the class of program bug the proof exists to catch) — the partition
  sums to exactly 499500 whatever the claim order
  (`tests/threads/workers-claim.rho`).
- The refusals: `--workers` on a non-threads module names the tier;
  `--workers 0` names the constraint.

## Phase 2 — the data-parallel lane (landed)

Todo item 20's second stage: the chunked map/reduce lane over phase 1's
primitives, packaged as **std/parallel**. The design question the phase
plan left open — library shape or a `par for` — closed the library way:
the lane needs nothing from the compiler (no new primitive, no new
keyword, no new emit option; every item is `#[cfg(threads)]`-gated and
the off build compiles the unit to nothing), and the probe confirmed the
shape's worth honestly, including where it loses.

### The shape, and the one design change from the sketch

The sketch said "the program partitions an index range with the
cas-claim loop"; the landed lane **replaced the claim loop with a fixed
split**, and that is the whole determinism story: the fold's order can
only be pinned if the partition itself never depends on who claimed
when. `sliceStart`/`sliceLen` are the overflow-free contiguous split —
a pure function of (len, workers), worker 0 first — so worker id w owns
the same slice of every chunk of every run, and main's fold reads the
per-worker partial cells in worker-id order. A float reduction then has
one bit-identical answer per (len, workers); a non-commutative combine
pins the order itself. The cas cursor remains phase 1's exactly-once
distribution shape for work that does not need an order; the fixed
split is the ordered shape.

Everything else follows the laws phase 1 wrote. The heap is not shared,
so the data moves: main copies a chunk of its heap array into the
region as raw words (`copyIn*`, each element riding its bit pattern),
the workers map their own disjoint slice of the chunk in place over the
region bytes (allocation-free — every std/parallel helper is), main
copies back out (`copyOut*`), and the next chunk follows. Coordination
parks instead of spins: workers wait in `pollI32` between chunks
(`waitGo`), main parks per chunk on the last arrival (`publishChunk` →
`arrive` → `waitChunk`), and the go sequence counts 1, 2, 3, ... without
restarting so a parked worker can never see its own last value again.
The shutdown is a protocol, not a leap: `shutdown` publishes the
negative sequence, the worker stores its partial cell and THEN
`signalDone`s its flag, and main `waitDone`s every flag before the fold
— a first draft of the recipe had main folding right after the
shutdown's notify, a read that races the workers' stores; the race is
owned by the unit so a program cannot spell it.

### The probe (lab/threads2/, the record lab/results/threads2-parallel.json)

The kernel: 2M LCG f32 elements mapped in place (`y = y*ka + kb`,
Horner steps at 1/16/128 for the crossover ladder) and summed as f32
squares into f64 partials (the reduce shape), at 1, 2 and 4 workers,
each variant held to a bit-exact JavaScript replica of its exact
instruction association. Verdicts:

- **Exact.** Every pooled checksum matched its replica bit for bit —
  the map at every kernel cost and both pools equals the serial answer
  element for element, and the pooled reduce's total equals the
  worker-id-order fold's, run to run.
- **Cheap kernels lose; the crossover sits between 16 and 128
  multiply-adds per element.** Each element crosses the region three
  times (copy-in, kernel, copy-out — all atomic words) plus a handshake
  per chunk. The measured ladder (`ratio_vs_serial`, pooled best over
  serial best): at 1 Horner step per element the pooled run is 3.55x
  (two workers) and 5.54x (four) slower than serial; at 16 steps it is
  3.30x and 2.56x slower; at 128 steps the two-worker lane breaks even
  (1.013x) and the four-worker lane WINS — 0.670x, about 1.5x faster
  than the serial loop. The reduce shape (one crossing per element, but
  a trivially cheap kernel) pays 5.8x and 14.3x — the same lesson from
  the other side. A lane only pays for this protocol when the kernel
  costs on the order of a hundred multiply-adds per element.
- **max-pages is the ceiling, not the region.** The mission's guess
  that `[build].max-pages` grows the sharing lane is wrong in a useful
  way: it raises the shared memory's DECLARED maximum (the grow ceiling
  the importing host creates the Memory with — the module's heap grows
  into it at run time), while the 4 KiB region stays the emitter
  constant `SHARED_REGION_BYTES`. The record's `max_pages_leg` pins the
  ceiling path at 512 pages with the run exact under it. Growing the
  REGION for real data-parallel lanes is a deliberate compiler change
  (the constant, or a manifest knob) that phase 3 may take if the
  workloads ask; this lane measured the chunked lane instead and left
  the constant alone.
- **No worker allocation was needed.** The map and the reduce shapes
  both fit the no-allocation worker law exactly (partials ride region
  cells; the f64 accumulator is a local), so the design note's
  per-worker-heap clause stays a decision for a future revision, not a
  silent workaround.

The record was taken under load (the ten-lane machine; the record's
`load_note` names the load and the calibration reading) — its own law is
that the within-record `ratio_vs_serial` fields are the only claims, and
the walls ledger row carries the quiet re-take plan.

### The proofs (tools/parallel.test.mjs, in the fast suite)

- **The map equals the serial answer** (`tests/threads/map-parallel.rho`):
  two workers mapping disjoint slices of a 500-element workload chunked
  at 64 (the last chunk partial) compare element for element against the
  serial loop in the same run, three rounds through the real pool.
- **The fold's order is pinned** (`tests/threads/fold-order.rho`): the
  workers' i64 partials fold with `acc*10 + partial` — the program
  computes the swapped order's answer through the same closure, refuses
  itself if the two ever agree, and holds the fold to the worker-id
  order's value (126, not 270), three rounds.
- **The API driver** (`std/tests/parallel_api.rho`, the atomic driver's
  dual-arm shape): the split/chunk laws, the copy kernels round-tripping
  through the region, the folds' order over cells written through the
  kernels, and the handshake's fast paths — leak-free, RC-verified,
  single-threaded.
- The gate pins: the off build imports the unit clean at zero bytes, a
  use names the `#[cfg(threads)]` variant, a threads build runs it.

## The phase plan (what the follow-up lanes build)

- **Phase 2 — landed** (the section above).
- **Phase 2.5 — landed** (the section below).
- **Phase 3 — landed** (the section below).
- **Phase 4 — closed by the probe: the numbers did not ask for worker
  heaps** (the section below — `lab/threads4/` and
  `lab/results/threads4-heaps.json`).

## Phase 2.5 — the futex patterns (landed)

The three coordination shapes the lane's protocols kept re-deriving are
documented library shapes in std/atomic now, each a few primitives wide,
allocation-free, worker-safe:

- **The handoff** — `handoffI32(addr, v, waiters) -> woken` and the wide
  twin: store FIRST, then notify, answering the wake count. The order is
  the pattern's whole law (a wake before the value it announces exists is
  the lost-wake bug); the waiting half is `pollI32`/`pollI64` itself.
- **The generation counter** — `waitPastI32(addr, seen) -> fresh` and the
  wide twin: park past the value the blocking decision read, never a
  fresh load (parking on a value read after the decision can wait out the
  very event that answered it — the deadlock the ring's first draft
  documented). `wait64` itself rode in earlier with the rmw family
  (item 96's change (4): `pollI64`/`AtomicI64.poll`, the wide cell
  parking on the i64 word itself), so the wide park predates this phase.
- **The barrier** — `barrierInit(base, parties)` + `barrierWait(base,
  sense) -> fresh`: the reusable SENSE-REVERSING shape over three laid-out
  cells (count, sense, parties). The caller carries each round's answered
  sense back in — that is what makes the barrier REUSABLE: an arrival is
  counted for exactly the round its caller is passing through, so a fast
  party's next-round arrival can never be absorbed by the previous
  round's reset. The first draft of this note's plain generation-count
  barrier had exactly that absorption bug (a stale-gen reader's increment
  eaten by the reset starves the next round — deadlock); the carried
  sense is the fix, and the classic texts' thread-local sense is the same
  law spelled per thread.

The proofs (tools/threads.test.mjs, three rounds each through the real
pool): the handoff's no-lost-wake law is exact — woken + fast-path
totals exactly one per handoff, whatever the interleaving, and both
tokens land exact; the generation counter's handshake answers every
round exactly once per worker (the sums 10+20+30, the last epochs 30,
the wide round 7 in both cells); the barrier's three rounds through one
laid-out barrier hold a DATA DEPENDENCE that makes an early release
visible (r1 = 2, r2 = 40, r3 = 8000 — a worker passing round 1 early
would read r1 = 1 and the dependent counters would say so). One proof's
first draft walked into the region's own layout trap — a ready flag at
+12 sat inside the wide cell at +8..16, and the wide waits answered 2^32
deterministically; the layout law (no i32 flag inside an i64 cell's
bytes) is the same one workers-claim's 2^32 totals taught, now written
into the proof's header.

## Phase 3 — the browser embedding (landed)

The same protocol, page-side:

- **The runtime package's worker pool** (`spawnRhoWorkerPool`): the
  `--workers` law mirrored in browser vocabulary — N in 1..64 over ONE
  compiled module and ONE shared `WebAssembly.Memory` (the limits read
  back out of the import section with the compiler host's walk, twin
  kept in the runtime), workers spawned before the caller runs main,
  `pool.joined` settling with each worker's verdict, `terminate()` for
  the failed-main path. The worker script is an inline Blob (no extra
  asset, no bundler assumptions), its import table deliberately minimal
  (rho.memory + the WASI trio), and a module importing anything else
  refuses BY NAME — a JS function cannot cross postMessage, so a module
  with externs runs its pool from a host that can bind them (the CLI's).
  The refusals all carry the CLI's texts. The runtime suite pins the
  laws in-process (the body seam, `rhoPoolWorkerBody`, runs the same
  task shape on a test double port); the browser legs pin the real
  spawn.
- **The playground's threads mode**: a toggle beside the debugger's.
  On, Run compiles the threads build and the pool runs `workerMain`
  beside main — the run worker binds the pool's memory
  (`instantiateRho` gained the option: a host may hand ITS shared
  memory instead of letting the loader create one), and the pool
  terminates on every exit path. A page without cross-origin isolation
  (no `SharedArrayBuffer` — the COOP/COEP response-header law) refuses
  the toggle with the reason, naming what GitHub Pages cannot send;
  the local preview already sends the headers on the playground route.
  The acceptance leg is the site's browser suite: the workers-add proof
  runs on the page and reads `counter=2000` exactly.
- **The vite plugin's `workers` option**: `rhoPlugin({ workers: N })`
  mirrors the CLI's law at the bundler — the same refusals (non-threads
  module, missing entry, the 1..64 bound), the glue binding
  `rho.memory` itself (the limits baked from the import's own numbers;
  a host-provided memory wins), the pool spawned before any export
  runs, and `main()` wrapped to the lifecycle (join after a successful
  run, terminate on a failed or thrown one). The served module's
  declarations say `main(): Promise<...>` — the wrapper's shape. SSR
  environments load the module without the pool (workers are a browser
  law). The threads fixture's browser leg runs the whole chain in
  Chrome and reads `counter=2000`.
- **One shared-memory decode law fell out of the sharing**: every
  TextDecoder site over the module's linear memory (the compiler host's
  WASI shim, the runtime's, the playground's fs shim and panic
  renderer) copies a span before decoding when the buffer is shared —
  `decode` refuses a shared-buffer view by its own spec law, and the
  first threads program that printed died on it. Plain memories keep
  the zero-copy subarrays.

**The trap record's per-worker half.** A worker that traps filled the
SHARED record (phase 1's shape), but its verdict carried only the
engine's bare text ("unreachable"). Now the worker reads its own record
at trap time and posts it with the verdict, and `rho run` renders the
per-worker failure the way main's render — located against the compile's
sources (`worker 1: integer division fault (divisor 0) at
tests/threads/worker-trap.rho:27:5`). A per-worker COPY of the record
(the emitter reserving a region per worker id) stays undone on purpose:
the emitter does not know worker ids, the shared record plus the
worker-side read gives the diagnosis everything it needs, and a record
copy would pay bytes for a shape no diagnosis has asked for.

**The pool's readiness signal.** The vite plugin's browser E2E (the
threads fixture's `counter=2000`) exposed a livelock the site's own leg
never could: the generated epilogue ran the module's `main` on the PAGE
thread immediately after `spawnRhoWorkerPool`, and a main that spins on
worker-produced flags (`while atomic.loadI32(flag) == 0 {}`) never
yields — while a worker's bootstrap, the Blob URL's script fetch, is the
main thread's own task. Main starved the fetch; the workers never
booted; the run hung forever. The playground's threads mode never hit it
because its main runs on a dedicated execution worker (the page thread
stays free to service the fetch), and the CLI's `worker_threads` boot
independently of a busy parent. The fix is a `ready` signal on the pool:
each worker posts one readiness message after its instantiation (before
its entry runs), `pool.ready` settles when all are up and rejects with
the named failure when a worker cannot start, and the epilogue's `main()`
awaits `ready` before its first call. "Workers are up before main runs"
is one law for every host now; a worker-thread main has no starvation
and awaiting there is harmless.

## Phase 4 — closed by the probe: the numbers did not ask for worker heaps

The gated phase's question: does any real data-parallel workload pay
against the no-allocation worker law? The probe (`lab/threads4/`, record
`lab/results/threads4-heaps.json`) built the workload whose SHAPE needs
allocation — per element, the phase-2 kernel's 128-step f32 chain
truncated and rendered as its decimal digit bytes: the natural spelling
is a fresh heap string per element (`fmt.i32`), lengths varying 1..7
with the value — the object-per-element map a worker body cannot run,
serial by construction (pooling it hands two threads one bump heap).

The answer's legs, all through the real pipeline (calibration healthy at
1.005, load 26.45 — the record's only claims are its within-record
ratios, the house method):

- **The workload spells allocation-free, exactly.** Two words per
  element (the digit count, the value) ride the region; the digit bytes
  the fold walks are derived by division — and all four variants (the
  natural serial, the encoded serial, the encoded pool at 2 and at 4
  workers) print the JS replica's checksum bit for bit
  (`427509492578251936`). The no-allocation spelling is not a contortion:
  the digit fold's two-pass division is the same shape the futex
  patterns' proofs run.
- **The no-allocation spelling is FASTER than the natural one on one
  thread**: `enc:serial` 4341.8ms best against `natural:serial` 7328.8ms
  — the natural shape pays 1.688x for its per-element string churn. The
  allocation-free law is not the tax here; the allocation is.
- **The pooled encoded lane still wins at the phase-2 crossover's
  winning kernel point.** At four workers the encoded workload lands
  0.906x against its own serial twin (phase 2's pure-f32 map won
  0.670x there) — the two-word payload's wider copy narrows the win and
  does not flip it. At two workers it flips (1.186x): the copy-and-
  handshake tax dominates the smaller pool, the same crossover phase 2
  drew.
- **The end-to-end number is the decisive one**: the pooled encoded lane
  beats the natural allocating program 1.86x (0.537x) at four workers.
  A workload whose natural shape is allocation-shaped runs FASTER under
  the no-allocation law in the pool than it does naturally on one
  thread.

So the partition question closes on the shape as much as the numbers:
the tax the record names (the two-worker 1.186x) is REGION traffic —
main's copy-in, the handshake, main's copy-out — and a per-worker heap
cannot remove it, because the results still have to cross to main as raw
bytes (RC never crosses a thread is a law that survives any partition).
What a partition would buy is intra-worker SCRATCH, and no shape in this
family needs it: the encoded body is locals plus region words. The item
closes; the probe's numbers are the reason.

**One discovered law rides the probe's record** (its `probe` note): a
pool program's declared memory maximum must cover BOTH its working set
and the allocator's geometric grow overshoot. A shared memory carries a
REQUIRED maximum (the threads proposal's law), the importing host caps
the memory there, and the grow delta carries half the current size —
this workload's 8 MiB array request at page 356 asks +307 pages, and
`memory.grow` refuses the whole delta (356 + 307 > 512), where a serial
build's defined memory (no maximum) can never be refused. The probe
spells `[build].max-pages = 1024` (the default 256-page ceiling fails on
the ~24 MiB working set alone, 512 on the overshoot); the phase-2
record's max-pages leg is the ceiling path this rides.

## What phase 1 deliberately does not do

No `par for`, no worker heaps, no work-stealing queue beyond the cas
cursor (the claim loop IS the phase-1 work-distribution shape), no
`--workers` default (the pool exists only under the explicit flag), no
wasmtime ship (the flag pairing is documented, not assumed), and no
byte-size chasing anywhere — the region is 4 KiB because the proofs
and the phase-2 coordination cells fit in it with room to spare, not
because small numbers flatter anything.
