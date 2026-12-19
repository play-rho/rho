# PERFRECV lane: receiver-length tracking — the residue is inventoried, and on every measured workload it is already zero (2026-12-19)

Branch `lane-perfrecv`, base master b0a74fea (carries lane-sliceux, lane-bytesord
and lane-perf11's chain-ride walk). **Doc-only lane: no compiler change landed.**
The mission asked for banked receiver-length tracking — cache a hot loop's
receiver length/pointer in a local across method calls (`xs.len()`, `xs.get(i)`,
`s.push(c)` in a loop) inside straight-line regions where the receiver cannot
alias or mutate. The honest verdict, measured rather than assumed:

> **The named lever is fully banked on every reference workload.** The four lab
> kernels contain **zero** per-iteration header loads (`i32.load offset=12`
> length, `offset=20` data pointer) in any per-element hot loop. Each access
> site is already served by hoist.ts (per-loop prologue pair), presize.ts
> (counting push loops become one `new_cap` plus stores — no push call in the
> loop at all), bounds.ts (condition snapshots), perf10's len-read collapse,
> strength reduction and the perf11 chain-ride walk. Before == after for every
> table below; there is no wall A/B to take, because no kernel changed.

What remains corpus-wide is inventoried below: which sites still re-load, why
each refusal is what it is, and what analysis would unlock each class — with
simulated unlock sizes. That roadmap is the deliverable.

## 1. The exact sites (kernels, wat level)

Method: `wasm2wat --enable-all` over each compiled kernel; nesting-aware
innermost-loop extraction; instruction lines counted including the loop's own
`br`/`br_if` (the perf11 convention — this reproduces
`lab/results/lane-perf11-ops.json`'s numbers exactly, so the two records are
comparable). Header traffic is `i32.load offset=12/20` and `i32.store
offset=12`; **f32 loads at those offsets are element loads** (fir's unrolled
tap loop is full of them), not header loads. Counting script:
`lab/scratch/perfrecv/count-ops.mjs` (lane scratch — untracked; perf10's
provenance caveat applies until a lane archives it).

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
every call. Script: `lab/scratch/perfrecv/survey-ir.mjs`. Raw data:
`lab/results/lane-perfrecv-ops.json`.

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
| receiver rebound inside the loop (`b = b.sub(...)` in `json::parseValue`) | 81 | 1.1% | no — a different object every iteration |
| other runtime calls (eq 48, print 21, `rho_str_chars` 8, map_get 2) | 79 | 1.0% | no — arbitrary or fresh-allocating |
| **dup-temp of a loop-invariant outer** (`inflate::buildHuff`/`canonCodes`/`dynamicFrom`'s `lengths[i]`, `geom::fillRingsCov`) | **32** | 0.4% | **yes** — see below |

The one shape the mission's lever could still take — and the shape's whole
residue — is the last row. The site's receiver local is written inside the
loop *only* by `dup`s from locals the loop never writes or drops, so it names
one invariant object for the whole loop (`let l = lengths[i]` lowers the
receiver to a per-iteration dup temp; hoist.ts's scan sees the temp as
"written in the loop" and refuses the receiver). The proof is exactly
hoist.ts's own aliasing-irrelevant argument moved one hop: the dup source is
pinned by its own local, so its header words cannot change, and the site could
read *its* hoisted pair. It unlocks 32 sites in 20 functions — all one-shot
setup code (Huffman table construction runs ~530 loop iterations per image
decode; the SVG ring setups run once). **Measured effect would be below noise
on every workload this repo times, so per the lane bar it is not landed**; it
is pinned here as the first candidate for the next lane that touches hoist.ts
for other reasons.

## 3. What would unlock the rest (simulated sizes)

The survey simulates progressively richer loop scans and counts the
site/loop pairs that would newly qualify (`scanPoisons` per loop, per
receiver, with dup-resolution). Each stage needs its own proof before anyone
lands it; the numbers say how big the prize is, not that it is free.

- **Stage B — widen the instruction allow-list** to the provably
  header-neutral kinds (`allocStruct`/`allocEnum`/`allocDyn`/`allocClosure`,
  `concatN`, `storeField`/`dropField`) plus fresh-or-own-header-only calls
  (`rho_*_new*`, `rho_bytes_new_cap`, `rho_str_chars`, `rho_str_concat*`):
  **1256 pairs** qualify (top sites: `json::parseValue` 12, `bitset` main 11,
  `nn::sgdMomentumStep` 10, `image::maskOnto` 9). Soundness note: hoist.ts's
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

## 4. Gates (this tree, no compiler delta)

- `node tools/claimcheck.mjs`: **GREEN=597 RED=0** (the expected post-sliceux
  count; no probes added — nothing to probe).
- Kernel checksums: n/a — no code change; the committed goldens stand
  (`tools/lab.test.mjs` green inside the final `pnpm test`).
- Wall tables: n/a — no kernel changed, so there is no honest A/B to record.
- `node tools/fuzz.mjs --seeds 1000`: **FUZZ OK** — 1000 seeds, 1110 programs
  executed, 248 cleanly rejected, 137 mirror-checked, 0 abandoned; formatter
  invariant green (953 structural, semantic oracle 480 compared / 272
  skipped), 7 s.
- Compiler fast suite standalone: **3799 tests, 3795 pass, 0 fail, 4 skipped**
  (the `test:fast` filters; up from perf11's 3746 through sliceux/bytesord's
  added pins).
- Full `pnpm test`: **exit 0**, zero failures in every package, no wall-pin
  churn this run.

## 5. Artifacts

- `lab/scratch/perfrecv/count-ops.mjs` — the wasm2wat counting script
  (perf11-convention ops; header-traffic census at any loop depth).
- `lab/scratch/perfrecv/survey-ir.mjs` — the IR survey (taxonomy + stage
  simulation).
- `lab/scratch/perfrecv/dump-fn.mjs` — single-function IR dumper used to pin
  the dup-temp shape by hand.
- `lab/results/lane-perfrecv-ops.json` — the machine-readable record: per-loop
  kernel tables, the census, the taxonomy, the stage simulations.
