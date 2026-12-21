# Arena scopes that reset per frame — the probe, and why the lane landed report-only

The lever: an arena is a region allocator whose whole scope frees at once —
a game frame's vectors, one render pass's intermediates pay zero per-object
RC traffic and one scope reset instead of N release walks. This lane's law
was PROBE FIRST: measure what
escaping-but-frame-bounded allocation actually costs through today's
pipeline before building anything, because the escape-promotion pass
(`packages/compiler/src/escape.ts`, `lab/results/escape-stack.json`) already
dissolves the non-escaping per-iteration shapes. If escape promotion plus the
borrow sandwich already cover the frame shapes, the record IS the landing.

## What today's pipeline already covers, and what it cannot

Escape promotion dissolves every heap-struct constructor whose local never
escapes: built-and-read-in-place per-iteration structs (the churn, vec3 and
named shapes of `lab/results/escape-stack.json`) cost zero allocations
today. What it refuses — by clause 1, a constructor that feeds a call
argument — is exactly the ESCAPING-but-frame-bounded shape: the frame's
collection holds the objects, so they stay heap, and the frame's scope exit
releases them one by one through the disposal walk. That refusal shape is
this probe's subject.

Strings and map keys have a second, harder property: rho strings are
immutable, so a frame's scratch text has NO hoist-and-overwrite alternative —
the reuse pattern below simply does not exist for them. Maps compound it:
the frame's keys are fresh strings, so the map itself cannot be hoisted
without changing what it holds.

## The probe design (`lab/arena-probe.mjs`, `lab/arena/*.rho`)

One compiler (today's pipeline; no lever exists), four families, legs
interleaved inside every timing round so all legs of a family sample the
same load window — only within-record ratios are claims:

- **structs**: `today` — a fresh `Array[Particle]` of 64 four-f64 heap
  structs built, field-read and dropped per frame (the constructors feed
  `push`, so escape promotion refuses every one); `reuse` — the collection
  hoisted out of the frame loop, fields overwritten in place per frame
  (indexed field assignment; what a performance-aware programmer writes
  TODAY with zero compiler work — the honest baseline the lever must beat);
  `sim` — the bump cost model: one preallocated f64 region, an offset that
  advances through the frame and resets at the frame's end. The sim leg
  also carries packed strided field access, so its delta against today is
  an UPPER BOUND on any RC-transparent arena (which would keep the object
  layout).
- **strings**: `today` — per-frame scratch strings (`"p${i}!"`) collected
  and read; `sim` — a Bytes region bumped per frame, the same byte count
  copied by hand into it, (offset, length) handles in a preallocated i32
  array, offset reset per frame. The hand byte writes cost more per byte
  than the runtime's concat memcpy, so this sim UNDERSTATES the prize.
- **map**: `today` only — a fresh `Map[string, i32]` of 64 fresh-string
  keys per frame, 64 `getOr` probes, dropped with the frame.
- **mixed**: `today` only — entities holding a nested struct and a fresh
  string each (three heap objects per element), the scene-graph/parse-tree
  shape.

Validity law per run: stdout equality across a family's legs and across
rounds (the arithmetic is identical; only the allocation strategy
differs), `__rho_live_objects() == 0` after every run, 3 warm-ups,
min-of-12 interleaved rounds, 8-round churn re-check at 1.5x — green on
every family in the committed run and in two earlier same-day runs.

## The traffic (exact counters, load-independent; per 1000 frames)

Counter semantics, reconciled exactly against hand-built one-frame
modules: the alloc column counts IR construction sites
(`allocStruct`/array literals/`concatN`/...) PLUS calls to runtime helpers
whose bodies transitively reach an allocation primitive — so a `push` or
`map.set` is charged once per call whether or not it grows (the
attribution is "can allocate", see `EmitOptions.counters` in
`packages/compiler/src/wasm/emit/module.ts`). The dup/drop columns count
IR instructions only; the disposal walk's per-element releases are inside
the runtime, never counted.

| family/leg | alloc charges | IR dups | IR drops | real constructions per frame |
|---|---|---|---|---|
| structs/today | 129,001 (129/frame) | 256,000 | 257,000 | 65: 64 structs + 1 array (64 are push charges) |
| structs/reuse | 130 total | 256,000 | 256,001 | 0.066/frame: the prefill only |
| structs/sim | 2 total | 0 | 1 | 0.001/frame |
| strings/today | 129,001 (129/frame) | 64,000 | 1,000 | 65: 64 concats + 1 array |
| strings/sim | 3 total | 0 | 2 | 0.002/frame |
| map/today | 193,001 (193/frame) | 0 | 1,000 | 129: 128 key concats + 1 map (64 are set charges) |
| mixed/today | 257,001 (257/frame) | 384,000 | 321,000 | 193: 64 ents + 64 pos + 64 tags + 1 array |

Two structural facts fall out of the dup/drop columns:

1. **The indexed-element field read is the dominant residual in BOTH the
   today and the reuse shape.** `ps[j].x` lowers (final IR) to
   `call rho_array_get_b -> t; loadField <- t; drop t` — the element's
   strong bump happens inside the get call, and the frame pays one real
   `rho_drop` call per field read to release it: 4 reads x 64 elements x
   1000 frames = 256k dup-equivalents + 256k drops per run, present in
   the reuse leg exactly as in the churn leg. The borrow-sandwich pass
   does not fold it because the element reference is materialized by a
   call, not a local read. This is an RC-elision lever on EXISTING
   representations (a borrowed-view get for field-access shapes, the
   Allocation row's business), cheaper than any arena and aimed at the
   same residual.
2. **The string/map frames' IR drops are near zero** (the collections are
   dropped once per frame; the elements die inside the runtime walk) —
   their cost is the constructions (129-193 per frame) plus the walk
   itself, which is what the sim legs delete.

## The walls (V8, min-of-12 interleaved, churn-guarded; loadavg 49-63 — parallel lanes on the machine, so absolute walls are provisional and only within-record ratios are claims)

Committed run (`lab/results/arena-probe.json`):

| family | today | reuse | sim | ratios |
|---|---|---|---|---|
| structs | 1.264 ms | 0.539 ms | 0.190 ms | reuse x0.426, sim x0.150 |
| strings | 1.167 ms | — | 0.155 ms | sim x0.133 |
| map | 3.682 ms | — | — | — |
| mixed | 2.712 ms | — | — | — |

The ratios reproduced across four same-day runs (reuse x0.419/x0.430/
x0.434/x0.426, sim x0.151/x0.154/x0.157/x0.150, strings-sim
x0.132/x0.130/x0.130/x0.133) — stable under swinging load because the
legs interleave. The wasmtime leg (5 interleaved whole-process spawns per
leg) agrees in direction with the engine's ~5-9 ms start-up floor
compressing the ratios (committed run: structs sim x0.773, reuse x0.711;
strings sim x0.776; an earlier run read x0.69/x0.843/x0.637) — the spawn
wall, not the delta, is why these are not claimable beyond direction.

Derived per-lifecycle rates (load-provisional, from the legs' own
deltas): structs today→reuse kills ~64k struct constructions + the
per-frame walks for 0.725 ms → ~11 ns per struct lifecycle (alloc + walk
release); strings today→sim kills the same shape for ~1.01 ms → ~15 ns
per string lifecycle (concat + copy + walk release). Both line up with
the escape A/B's pricing of the alloc/drop cycle.

## The verdict: report-only is the full landing

1. **The canonical struct frame shape's majority prize is already bankable
   today, for free.** Hoisting takes x0.426 of the wall against the bump
   ceiling's x0.150 — i.e. the reuse alternative banks ~68% of the
   ceiling prize (`(1.264-0.539)/(1.264-0.190)`), no compiler work. The
   lever's honest residual on this shape is ~0.35 us/frame (64
   particles), and part of THAT is the sim leg's packed strided layout,
   which an RC-transparent arena keeping object layout would not collect.
2. **The no-reuse shapes carry the real prize but demand the largest
   lever surface in the row.** Strings/maps: x0.133 measured. Capturing
   it means arena-backed STRING values — a second value representation
   (or scope-tagged refs) threaded through every string runtime op, map
   hashing, the dup/release sites, the escape and borrow walks' skips,
   the balance verifier's scope enter/leave pair, the std module and the
   gating, with the off build byte-identical. That is a multi-lane
   program with its own proof rounds, not one slice next to a probe.
3. **A pure-rho `std/arena` module would sell the pattern without its
   prize — refused.** Without compiler recognition, an `Arena` value's
   every accessor call (`alloc`, `setF64`, `reset`) pays the same
   receiver dup/release traffic the lever exists to remove; the sim legs
   are fast precisely because the region is a plain local and the handles
   are scalars. Packaging would measure SLOWER than the hand-rolled
   Bytes pattern it documents.
4. **The probe surfaced a cheaper adjacent lever aimed at the same
   residual**: the indexed-element read's get-internal bump + per-read
   drop (fact 1 above) — 256k+256k per run on both today and reuse
   shapes, ~0.5M RC calls per 64k-particle frame set. Folding it needs no
   new representation.

**Staged conditions for a future lane** (what would change this verdict):
a workload census showing hot programs dominated by per-frame strings,
map keys or variable-size escaping collections that hoisting cannot
serve — the strings/map prize is real (x0.13) and grows with frame rate;
then the arena VALUE design (compiler-recognized scope, RC-transparent
interior, walk skips, balance-verifier scope pairs, feature-gated,
off-build byte-identical pins) as its own lane. Until then, the honest
guidance the record gives rho programmers is: hoist fixed-size frame
state (banked: x0.43), and the string/map frames' prize stays uncollected.

## Records

- `lab/results/arena-probe.json` — the committed record (walls ledger row
  added).
- `lab/arena/*.rho` — the seven kernels; `lab/arena-probe.mjs` — the
  harness (`--smoke` compiles and checks without timing; `--rounds N`).
- `lab/results/rcidx-ab.json` — the indexed-element read's A/B record
  (below); `lab/rcidx-ab.mjs` — its harness; the lever landed in
  `packages/compiler/src/rcborrow.ts` (`elideIndexedElementRetains`).

## Fact 4 landed: the indexed-element read's RC elision

The adjacent lever this probe surfaced folded into the borrow-sandwich
pass's module (`packages/compiler/src/rcborrow.ts`,
`elideIndexedElementRetains`): the window opens at a retained heap-word
element get with a borrowed receiver (`rho_array_get`, its `_b` and both
`_unchecked` spellings), closes at the read temp's drop, and every mention
between must be a borrow read — the same mention law the dup-opened
sandwich applies to `t`. Two laws the dup-opened window does not need pin
the element slot while the view borrows it: NO call of any kind inside the
window (the element slot is released only by the array's own runtime
operations — pop/set/remove/clear — and the disposal walk, all calls; a
call could reach the array through an alias a static walk cannot name, and
the retained window survives exactly that because the bump IS the
element's life support), and the array binding never written or consumed
(a move or a drop of the binding frees the array and every element slot
with it). The rewrite marks the call `borrowResult` — the flag the
indexed-place writes already lower with directly, so the emitter's
expansion skips the element's `rho_dup` with no new emitter machinery —
and deletes the drop; the balance verifier needs no new rule (the
borrowed-destination law the indexed-place shape already carries). In
source terms each read costs zero RC operations instead of two; refusal
shapes (a move into a binding, a consuming call argument, a returned
element, a match scrutinee, an owned receiver, a nested-array step) compile
byte-identical to the off build, pinned by the compiler suite's
element-read-elision tests, and the window law's no-call clause is pinned
on raw IR (no current source shape can place a call inside the window —
each read's expression completes before the next operand evaluates).

The A/B (`lab/rcidx-ab.mjs`, one compiler, the lever's
`elementGetBorrowOpt` switch, the borrow-sandwich pass on for both sides,
the off build asserted to carry zero IR dups so no other pass's traffic
rides the delta; sides alternate inside every phase, 3 warm-ups,
min-of-12 timed + 8-round churn re-check at 1.5x, 3 rounds; every run
asserts leak-freedom and byte-identical stdout across the sides — the
checksum is the bit-identity proof):

| kernel | off (ms) | on (ms) | ratio | dups/run | drops/run |
|---|---|---|---|---|---|
| census-today (`lab/arena/today-structs.rho`) | 1.136 | 0.832 | 0.732 | 256,000 -> 0 | 257,000 -> 1,000 |
| census-reuse (`lab/arena/reuse-structs.rho`) | 0.504 | 0.136 | 0.270 | 256,000 -> 0 | 256,001 -> 1 |

Recorded 2026-12-22 (Apple M4 Pro, node v26, load_1m 8.3 — parallel lanes
on the box, so absolute walls are provisional and the within-record ratios
are the claims; every round's own verdict read on-faster on both kernels).
The 256k retains + 256k releases per run the probe named are gone on both
shapes; the frame's own array release is the only drop traffic left. Within
the record the promoted reuse leg rides x0.120 of the churn leg's off wall
— under the bump-model ceiling the probe measured for the same shape
(x0.150) — the read residual is collected, and the structs family's honest
guidance from the verdict above now reads: hoist fixed-size frame state,
and the reads cost nothing on either shape. The strings/map frames' prize
(staged conditions a-b) is unchanged: it still needs arena-backed string
values.
