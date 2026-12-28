# The shared numeric buffer's validating probe

The probe the shared-memory design section's acceptance names, built ahead
of the record: **one shared buffer, two workers running one elementwise
kernel over it without a copy, and the host reading the result through its
view — buildable on today's threads build.** The verdict is **yes**, with a
named list of surface gaps the record's shared-memory section must design
(the probe bridges every one of them in source; it lands no surface).

## The shape

Three programs, one kernel, one fill, one checksum line
(`checksum <i64>`, the i64 wrap sum of every output's raw f32 bit
pattern). The kernel is the saxpy — `y = alpha * x + y`, `niter()` steps
of it per element, `rounds()` rounds — over N = 262144 f32 elements. The
three legs print ONE checksum per (niter, rounds): the harness's
JavaScript replica's value, bit for bit. Bit-exactness across the shapes
is the probe's exactness verdict, held by `run.mjs`, never asserted in
the programs.

| leg | program | storage | workers | copies of bulk data |
| --- | --- | --- | --- | --- |
| serial | `serial.rho` | two heap `Array[f32]` | 0 | 0 (nothing crosses) |
| copying | `copying.rho` | heap arrays; std/parallel's `copyInF32` / map / `copyOutF32` through the shared region, 32768-element chunks | 2 | 2 passes per element per round (in + out; x rides per round too) |
| shared | `shared.rho` | **x and y resident in the shared memory region** (x at region+64, y at region+1048640; the manifest spells `shared-region-bytes = 2621440`) | 2 | **0 — the workers read and write the region words in place** |

The zero-copy leg's protocol (the program's own layout over
`atomic.regionBase()`, the shared region's law today): main fills x and y
through `core/raw`'s plain stores, then publishes with
`atomic.handoffI32` (store the flag FIRST, then notify — a worker parked
in `pollI32` wakes on a notify, never on the store alone). Each worker
parks past the fill flag (`waitPastI32`), runs `rounds()` rounds of the
kernel over its disjoint span (worker 0: [0, HALF), worker 1: [HALF, N)),
and publishes its done flag with an atomic add. Main spins on the done
flags under the watchdog budget, then reads y through its own view (plain
loads). Plain (non-atomic) access over the disjoint spans is the
ordering law working as intended: no atomic on the data, publish-then-flag
through the sequentially consistent atomics is exact, and the three legs
agree bit for bit run to run.

Every f32 rides its bit pattern (`f32.fromBits` / `.toBits()`) over i32
raw words — the reinterprets lower to one `reinterpret` instruction each,
so the bridge costs nothing in the kernel. The workers are
allocation-free by the worker law (raw primitives and arithmetic only);
the CLI's leak check passes on every run.

## The host's view (the read-back leg)

`run.mjs`'s host-view leg plays the embedder in-process: it creates the
ONE shared `WebAssembly.Memory` from the module's import limits,
instantiates the module in its own thread (main) and in two
`node:worker_threads` (`hostview-worker.mjs`, the CLI pool's shape in
miniature) against the SAME memory object, waits for the protocol, then
cuts a `Float32Array` over the `SharedArrayBuffer` at the program's
exported buffer addresses (`probeXPtr` / `probeYPtr`) and verifies all
524288 cells — y against the replica's array (0 mismatches), x still at
its fill values (0 mismatches), and main's printed line equal to the
replica's checksum. The view's bytes ARE the bytes the workers wrote:
no wasm-side copy, no host-side copy.

## The verdict: buildable, on today's build, unchanged

Zero compiler changes, zero std changes, zero host-glue changes. The
probe is pure rho source plus the harness: the threads tier's imported
shared memory, the shared region, std/atomic's primitives, std/parallel's
pool, and core/raw's plain loads/stores are exactly enough to prove the
architecture — one shared buffer, two workers, one elementwise kernel
with no copy, the host reading through its view.

**The gaps the record's shared-memory section must design** (each bridged
in probe source by hand, which is the evidence it is a real surface
need):

1. **No typed f32/f64 loads/stores over raw addresses** — plain
   (`core/raw`) or atomic (`std/atomic`) forms carry only the integer
   widths (i8/i32/i64; i16 emit shapes exist with no source wrapper).
   The record's "correct operations over shared addresses" row must add
   the float widths (and the 16-byte lane windows over a raw address —
   today's SIMD windows ride a heap `Bytes` handle, and a heap object
   can never cross a thread).
2. **No shared arena** — the region is a flat, immortal, zeroed block
   whose addresses are "the program's discipline". The probe lays out
   two buffers and a flag block with constants. The record must give
   bulk data a lifetime: the arena, the handle's shared case, the typed
   refusal when full, and the reuse law (a span handed out again ends
   every view cut over it — a generation count, not a dangling access).
3. **No host-view door** — the embedder reaches the shared bytes today
   only by knowing the layout; the probe exports pointer getters for the
   harness. `pin` is refused over a shared handle (the storage item's
   own law); the record must name the door the host's long-lived view
   of a shared span goes through, and the concurrent-access law with it
   (host writes a span only while no worker runs on it; host reads what
   a worker published only after the hand-off; anything else is a data
   race, named as one).
4. **The ordering law is the program's burden today** — and the probe's
   first draft got it wrong in the classic way: the fill flag's store
   shipped without a notify, and the CLI pool's runs passed on
   scheduling luck (worker boot is slower than the fill) while the
   in-process host-view leg — workers booted before main — parked both
   workers forever and watchdog-trapped. The committed source carries
   the `handoffI32` fix and the story in its comment. The record's
   ordering row must state the whole chain: plain accesses to disjoint
   ranges need no atomic; publish-then-flag through the seq_cst atomics
   (store, THEN notify) is exact; a store alone never wakes a parked
   waiter.
5. **Overlap across spans** — two spans of one arena may intersect
   (unlike two heap buffers, which never do); the probe's disjoint
   split never exercises it, and the record's overlap row must read
   "intersecting address ranges" for the shared case (a kernel whose
   input and output spans intersect copies the read side first).

## Measurement

`node lab/sharedbuf-probe/run.mjs` (memwatch-wrapped; `--out
lab/results/sharedbuf-probe.json` writes the record) compiles each leg
from its committed sources with the const functions rewritten per
variant (the fir.rho size-function convention), holds every leg's
printed checksum against the replica, times the legs by the house
method (pilot, 3 warm-ups, 9 timed `rho run` spawns, min reported, 3
spawn churn re-check within 1.5x), and runs the host-view and engines
legs. The committed record is `lab/results/sharedbuf-probe.json`.

The engines: the two-worker legs run on Node/V8 only — the tier's
recorded law (a plain wasmtime refuses a shared memory; the harness pins
the refusal, `unknown import: rho::memory`, and pins the serial wasm
running under wasmtime with the same checksum). The record's numbers
were taken with the machine loaded (the record's load fields name it);
the within-record ratios are the only claims, as the record's
`load_note` says.

| shape | niter=1 (saxpy itself, 400 rounds) | niter=32 (compute-bound, 24 rounds) |
| --- | --- | --- |
| serial | 1.0x | 1.0x |
| copying pool (2 workers) | 4.90x **slower** than serial | 0.93x (the leg's churn guard named it unstable that take) |
| shared zero-copy (2 workers) | **0.84x serial, 0.17x of the copying pool** | 0.76x serial, 0.81x of the copying pool |

The table is the whole argument: the copying pool pays three atomic-word
passes over every element plus a handshake per chunk, which erases the
second core for any kernel that is not compute-heavy (4.90x slower than
just running it serially), while the shared buffer keeps it — one plain
pass, two cores, 0.84x of serial (the leg also skips the heap arrays'
bounds-checked indexing, which is where its edge over the serial leg's
1.0 comes from). The record carries the absolute walls, the batches, the
spawn baseline and the churn guards beside these ratios.

## Re-running

```sh
# The three legs through the real CLI pool (bit-identical checksums):
cd lab/sharedbuf-probe
node ../../packages/cli/dist/cli.js run serial.rho
node ../../packages/cli/dist/cli.js run --workers 2 shared.rho
node ../../packages/cli/dist/cli.js run --workers 2 copying.rho

# The full probe: exactness, timings, the host-view leg, the engines leg:
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
  --timeout 600 -- node lab/sharedbuf-probe/run.mjs
```

The record: `lab/results/sharedbuf-probe.json`. This probe is throwaway
evidence for the record's acceptance — it is not the shared-buffer
surface, and none of its layout, protocol or exports are that surface.
