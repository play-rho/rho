# Receiver-length tracking: the lever is already banked on every measured workload — the residue inventoried

A doc-only inventory when written (no compiler change accompanied it); the
one provable residue it pinned has since landed — see the last row of
section 2 and `lab/results/rcvlen-dup-temp.json`. The candidate:
banked receiver-length tracking — cache a hot loop's
receiver length/pointer in a local across method calls (`xs.len()`, `xs.get(i)`,
`s.push(c)` in a loop) inside straight-line regions where the receiver cannot
alias or mutate. The honest verdict, measured rather than assumed:

> **The named lever is fully banked on every reference workload.** The four lab
> kernels contain **zero** per-iteration header loads (`i32.load offset=12`
> length, `offset=20` data pointer) in any per-element hot loop. Each access
> site is already served by hoist.ts (per-loop prologue pair), presize.ts
> (counting push loops become one `new_cap` plus stores — no push call in the
> loop at all), bounds.ts (condition snapshots), perf10's len-read collapse,
> strength reduction and the chain-ride walk. Before == after for every
> table below; there is no wall A/B to take, because no kernel changed.

What remains corpus-wide is inventoried below: which sites still re-load, why
each refusal is what it is, and what analysis would unlock each class — with
simulated unlock sizes. That roadmap is the deliverable.

## 1. The exact sites (kernels, wat level)

Method: `wasm2wat --enable-all` over each compiled kernel; nesting-aware
innermost-loop extraction; instruction lines counted including the loop's own
`br`/`br_if` (the established convention — this reproduces
`lab/results/chain-ride-widened-ops.json`'s numbers exactly, so the two records are
comparable). Header traffic is `i32.load offset=12/20` and `i32.store
offset=12`; **f32 loads at those offsets are element loads** (fir's unrolled
tap loop is full of them), not header loads. The counting script was session
tooling under the retired `lab/scratch/` tree — never committed, so it is
gone (the `backup/lab-scratch-2026-12` branch predates it and does not carry
it); its counts are the table below, byte-reproduced in
`lab/results/chain-ride-widened-ops.json`.

| kernel | loop (per-iteration shape) | ops/iter | header loads/iter | served by |
| --- | --- | ---: | ---: | --- |
| luma | fill group (4 byte stores) | 62 | 0 | presize + LCG unroll + chain ride, hoisted ptr |
| luma | fill tail (1 byte) | 25 | 0 | presize, hoisted ptr |
| luma | reduce group (2 pixels) | 116 | 0 | hoist + bounds snapshot + strength, 2x unroll |
| luma | reduce tail | 62 | 0 | hoist + bounds snapshot |
| fir | xs fill group (4 f32) | 96 | 0 | presize + LCG unroll |
| fir | xs fill tail | 34 | 0 | presize |
| fir | cs fill group / tail | 96 / 34 | 0 | presize |
| fir | tap loop (32 taps, unrolled) | 286 | 0 | full unroll; 64 element loads via the two hoisted data-pointer locals |
| fnv | push store group (4 bytes) | 70 | 0 | presize + 2x unroll |
| fnv | push store tail | 27 | 0 | presize |
| fnv | hash group (2 bytes/iter, for-in) | 34 | 0 | unroll + walked pointer (`ptr += stride`) |
| fnv | hash tail (1 byte) | 22 | 0 | hoisted data pointer, loaded once before the loop |
| mandel | escape loop | 43 | 0 | no receiver in the loop at all |

The only `offset=12/20` traffic anywhere in the four kernel modules sits in
cold or by-design places: `rho_alloc`'s size-class scan (per allocation, not
per element), `rho_drop`'s rc paths, the i64 print path (once per `main`), and
the hoist **prologue loads themselves** — e.g. luma's outer frames loop pays 3
length + 4 pointer loads *per frame* for the inner loops' hoisted pairs, which
is exactly the intended once-per-loop-entry shape, not residue. The bench and
iterlazy programs likewise carry no receiver-length re-loads: sum-loop has a
single loop with no header traffic; struct-churn's `offset=12/16` stores are
*field* stores into a fresh `allocStruct` each iteration (the benchmark
measures allocation churn by design); the lazy iterator loop is
closure-indirect call + rc traffic with a receiver that rebinds per iteration —
a different, documented lever (`lab/notes/std-iter-lazy.md`).

## 2. The corpus survey (IR level)

Method: compile 113 corpus units — every `examples/*.rho`, every
`examples/projects/*` entry, the lab kernels/bench/iterlazy programs, and the
std units that compile standalone (13 refuse standalone compilation by design —
`pub` structs, per-site-monomorphized generics, the v128-returning simd unit —
their hot code still appears monomorphized inside the compiled examples) —
through the real pipeline, then walk the **final** IR (post rc-insert, post
hoist). A call site on a heap receiver inside some `while` carrying neither
`hoistedLen` nor `hoistedPtr` nor `addrLocal` re-loads its header word(s) on
every call. The survey script was session tooling under the retired
`lab/scratch/` tree (never committed, so it is gone); raw data:
`lab/results/receiver-length-ops.json`.

Totals: **1643 access sites already hoisted** in loops; **7670 un-hoisted
site/loop pairs** (7632 distinct sites; 4766 of them get/len-shaped — the rest
are the mutators themselves), diagnosed per enclosing loop:

| refusal class | pairs | share | provable today? |
| --- | ---: | ---: | --- |
| push/pop mutator on the receiver the loop builds (`rho_array_push*` 2492, `rho_bytes_push*` 1529, `rho_array_pop*` 586) | 4607 | 60.1% | no — the length genuinely changes each call and the data pointer may move on capacity growth. This is presize.ts's lever (landed: every counting push loop it recognizes already compiles to `new_cap` + stores) |
| string concat on a rebound receiver (`s += c`) | 369 | 4.8% | no — the receiver is a fresh string every iteration; the lever is string-builder analysis (`lab/notes/std-string-append-sites.md`) |
| user call in the loop (capture unknown) | 826 | 10.8% | not by the current whole-loop scan; see stage C/D below |
| strict-allow-list poisons: `allocEnum` 483, `allocStruct` 267, `storeField` 48, `callIndirect` 48, `concatN` 32, `simdSplat` 22 | 900 | 11.7% | allocations and typed field stores ARE provably header-neutral (hoist.ts's comment says so and refuses them anyway: "the win does not need them"); `callIndirect` and `simdSplat`-through-heap stay refused |
| owned site (`borrowRecv` false): the call drops its receiver in the loop | 396 | 5.2% | no — a hoisted pointer read past that drop is use-after-free |
| receiver dropped inside the loop (last-use moves) | 380 | 5.0% | no — object identity dies mid-loop |
| receiver rebound inside the loop (`b = b.sub(...)` in `json.parseValue`) | 81 | 1.1% | no — a different object every iteration |
| other runtime calls (eq 48, print 21, `rho_str_chars` 8, map_get 2) | 79 | 1.0% | no — arbitrary or fresh-allocating |
| **dup-temp of a loop-invariant outer** (`inflate.buildHuff`/`canonCodes`/`dynamicFrom`'s `lengths[i]`, `geom.fillRingsCov`) | **32** | 0.4% | **yes** — see below |

The one shape the mission's lever could still take — and the shape's whole
residue — is the last row. The site's receiver local is written inside the
loop *only* by `dup`s from locals the loop never writes or drops, so it names
one invariant object for the whole loop (the compound index form
`a[i] += v` lowers its receiver to a per-iteration dup temp; hoist.ts's scan
saw the temp as "written in the loop" and refused the receiver). The proof is
exactly hoist.ts's own aliasing-irrelevant argument moved one hop: the dup
source is pinned by its own local, so its header words cannot change, and the
site could read *its* hoisted pair. The survey counted 32 sites in 20
functions — all one-shot setup code (Huffman table construction runs ~530
loop iterations per image decode; the SVG ring setups run once) — and left it
pinned as the first candidate for any future hoist.ts work.

**Landed.** The dup-temp resolution is hoist.ts's now: the scan records each
dup (destination -> sources), a receiver whose only in-loop writes are dups
of one never-written, never-dropped heap local resolves one hop to it, and
the prologue reads the source's pair; the borrowed-site demand relaxes for
resolved receivers (the compound form's owned write-back drops the temp, the
source keeps the object pinned). The census on the grown corpus (161 units
collected, 126 compiled) counts the class at **248 refused (site, loop)
pairs** across 122 unit/function rows — `text.editDistance`, the image
histograms, `audio.echo`, `inflate.buildHuff`/`canonCodes`/`dynamicFrom`
among them — all resolved to zero, served +306 with the inner-claim cascade.
The four reference kernels compile byte-identical on both compilers (the
banked verdict holds on this base); the magnitude class rides a dedicated
compound-form kernel (`lab/rcvlen-kernel.rho`): wasmtime 40.0.0 shows
**-13% net of the spawn floor** on its 16.7M-iteration histogram loop (the
byte-identical fir control sets a ±6% spawn-noise bar on the same windows),
V8 windows ranged parity to -25% (its own wasm load elimination sometimes
absorbs the reads), and compile time is unchanged. Full numbers, method and
gates: `lab/results/rcvlen-dup-temp.json`; the re-runnable census is
`lab/rcvlen-census.mjs`, the interleaved A/B `lab/rcvlen-ab.mjs`.

## 3. What would unlock the rest (simulated sizes)

The survey simulates progressively richer loop scans and counts the
site/loop pairs that would newly qualify (`scanPoisons` per loop, per
receiver, with dup-resolution). Each stage needs its own proof before anyone
lands it; the numbers say how big the prize is, not that it is free.

- **Stage B — widen the instruction allow-list** to the provably
  header-neutral kinds (`allocStruct`/`allocEnum`/`allocDyn`/`allocClosure`,
  `concatN`, `storeField`/`dropField`) plus fresh-or-own-header-only calls
  (`rho_*_new*`, `rho_bytes_new_cap`, `rho_str_chars`, `rho_str_concat*`):
  **1256 pairs** qualify (top sites: `json.parseValue` 12, `bitset` main 11,
  `nn.sgdMomentumStep` 10, `image.maskOnto` 9). Soundness note: hoist.ts's
  module comment already carries the argument for allocations ("a fresh object
  has no aliases") — the pass refuses them for economy, not out of doubt.
- **Stage C — per-receiver scan**: refuse only what can actually touch *this*
  receiver: calls whose args mention it after dup-resolution, mutators on it,
  writes/drops of it, `callIndirect` (a closure could capture it through
  `allocClosure` args — that capture shape is itself refused by the
  arg-mention rule), wild unchecked sets anywhere. **1629 pairs** qualify.
  This one is *sound today with no alias analysis we do not have*, because
  rho locals escape only through call arguments and closure captures — but it
  buys nothing measured: every unlocked pair is in examples/std code with no
  committed wall measurement, and landing it would churn pinned refusal shapes
  (hoist.test.ts, the borrow.test.ts foreign-call twin) for a zero on every
  kernel. Recorded, not landed.
- **Stage D — interprocedural purity/receiver-set summaries**: the remaining
  user-call pairs; not simulated, and not reachable without a call-graph
  analysis the compiler does not have.

None of the three stages moves any committed benchmark: the measured set (four
kernels, three bench programs, iterlazy, fir-simd) contains **zero**
unlockable pairs. That is the quantitative statement of "fully banked".

## 4. Verification status

Recorded on an unchanged tree (no compiler delta): the claimcheck, fuzz and
test gates all green at their then-current counts, and the committed kernel
goldens stand — no kernel changed, so there is no honest wall A/B to record.

## 5. Artifacts

- the session scripts (`count-ops.mjs`, `survey-ir.mjs`, `dump-fn.mjs` in
  their day, under the since-retired `lab/scratch/receiver-length/`) — never
  committed, so they are gone (the `backup/lab-scratch-2026-12` branch
  predates them and does not carry them); the tables above and the json
  records below carry what they printed.
- `lab/rcvlen-census.mjs` / `lab/rcvlen-ab.mjs` — the tracked census and A/B
  scripts the dup-temp landing rides (the final-IR walk under the pass's own
  refusal law, the timed-set parity driver); the kernel is
  `lab/rcvlen-kernel.rho` and the record `lab/results/rcvlen-dup-temp.json`.
- `lab/results/receiver-length-ops.json` — the machine-readable record: per-loop
  kernel tables, the census, the taxonomy, the stage simulations.
- `lab/rcvlen-census.mjs` — the tracked re-runnable census (final-IR walk, the
  pass's own refusal law per pair); drives `lab/results/rcvlen-*.json`'s A/B.
- `lab/rcvlen-ab.mjs` — the tracked interleaved A/B (byte parity, V8 walls,
  wasmtime spawns, compile time) over the base and post compilers.
- `lab/rcvlen-kernel.rho` — the compound-form histogram kernel the A/B times.
- `lab/results/rcvlen-dup-temp.json` — the landing record (census before/after,
  the 122 dup-invariant rows, parity table, walls, engines, gates).
