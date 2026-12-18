# PERF-8 lane: fir 2.33x -> 1.28x (provisional) — the checksum loop's branch was the kernel (2026-12-15)

Branch `lane-perf8` (worktree), base 1beab74e. Two levers landed; two more were
built, validated and then reverted against the site's compiler.js budget.
**Every wall number below is provisional, measured on a contended machine
(load average 5.3 at session start, 10-13 across the `lab/run.mjs` run, five
lanes sharing the box); the quiet re-take per wall-measurement-recipe.md is
OWED and the merger should re-measure before quoting anything except the
direction.** The committed `results/baseline.json` is untouched; this lane's
run is `lab/scratch/perf8/results-perf8-provisional.json`.

## The attribution that reframed the kernel

Same-process interleaved A/B of three variants (fill / fill+tap / full
kernel; `lab/scratch/perf8/attr.mjs`, best of 12 rounds, contended) split the
base compiler's 49.5 ms fir wall into:

| Loop | Base | This lane | Delta |
| --- | ---: | ---: | ---: |
| fill (2^21 LCG pushes) | 2.6 ms | 2.6 ms | — |
| tap (67.1M f32 taps) | 24.4 ms | 24.6 ms | — |
| checksum (2.1M outputs) | 22.5 ms | ~0.5 ms | **-22 ms** |

The tap loop had already been strength-reduced and 2x-unrolled by the perf5
lane (46 -> 23 ops/tap); this lane's instruction-count work on it did NOT
move its wall (see below). The checksum loop was half the kernel: per output
it spelled the u32-widening idiom `b = bits as i64; if bits < 0 { b +=
4294967296 }`, and `bits` is a random f32's sign bit — the `if` flips every
iteration, ~50% mispredicted, on top of the extend/add chain. The loop was
branch-bound, not op-bound.

## What landed (commit ec9894f6, trimmed in 1232932b)

1. **Sign-fix fold (emit plan `zeroExt` + `skipInstr`)** — the idiom above IS
   `i64.extend_i32_u`: sext plus the conditional 2^32 add. The plan scan
   matches the convert, the write-once copy chain of its result, the
   `lt x, const 0` (rhs chased through write-once producers), and an `if`
   whose then-branch is exactly [const 2^32, add, storeLocal] with an empty
   else — and then does not emit the comparison, the zero constant or the
   branch at all. Purely positional deletions, never a reorder, so every
   value stays bit-identical (zext(x) = sext(x) + (x<0 ? 2^32 : 0) for every
   i32). Guard rails: anything reading the value local before the if (it
   would see the pre-fold sext) refuses; a gap instruction writing x or the
   value local refuses.
2. **Walker sharing (strength.ts, ir.ts `addrOffset`)** — element sites whose
   address forms differ only by a constant share one loop-carried address
   register, the delta folded into the load/store memarg offset. The group
   register is anchored at the group's SMALLEST constant so every offset is
   non-negative: a memarg offset is a u32 the engine adds WITHOUT 2^32
   wraparound (the first draft's wrapped-negative offset=0xFFFFFFFC read ~4
   GiB ahead and trapped — caught by the lab goldens, fixed before any
   commit). fir's tap loop walks 2 registers where 4 did; the memarg-offset
   form is also why the second tap of each pair costs no address arithmetic.

Net emitted shape for the tap loop's group body: 38 ops / 2 taps (was 46):
condition 5, two taps x 10 (load cs, load xs, mul, get acc, add, set acc),
counter 4, TWO walker bumps 8, br 1. Module bytes 4953 -> 4875.

## What was built, validated, and reverted (in ec9894f6's history for a re-land)

The site pins compiler.js < 128 KB gzip and loosening was declined, and the
first cut measured 128.5 KB. Measured bundle costs: acc-chain fusion 334 B,
sign-fix fold 313 B, walker sharing ~180 B, condition inversion ~200 B. The
two smallest wall-win-per-byte transforms were reverted:

3. **Accumulator-chain fusion** (skipStore + producer-less skipGet pairs): a
   run of `acc = acc + p` sums keeps the running value on the operand stack —
   2 of the tap loop's ops/group. Two unsound shapes were found and refused
   before the revert, and their laws are the reason the surviving zeroExt
   scan's comments mention spans: (a) INTERLEAVED accumulators (`n += 1;
   sum += c` unrolled) park deferred stack values on top of each other — the
   second chain's operand buries the first's; the span between a skipped
   store and its consumer may only park values folded into that consumer.
   (b) INTER-ACCUMULATOR transfer (`a = a + x; s = s + a`) never writes the
   head accumulator back — the run's last kept store must write acc, or the
   next head reads a stale local. With the fusion the group body measured
   35 ops / 2 taps.
4. **While-condition inversion** (invertCmp): the if-less while's comparison
   producer emits inverted so the branch test drops its `i32.eqz` — 1 op per
   loop iteration in every kernel. Integers invert freely; floats only
   eq/ne (lt and ge disagree on NaN). ~200 B for a ~2% tap-loop op win that
   the attribution says does not move the wall anyway.

Re-landing either needs the budget to move or an offsetting cut.

## The honest finding: the tap loop is not op-bound

The walker sharing removed 8 of 46 ops/group (-17%) and the wall did not
move (24.4 -> 24.6 ms). The fill loop already showed this shape (40 ops/iter
at ~4.6 cycles); the tap loop's wall is set by the serial `acc = acc + c*x`
fadd chain plus two dependent loads per tap, which the bit-exactness law
forbids breaking (the kernel header pins the op order; reassociation changes
the checksum). Rust's reference pays the same chain in less wall — its
compiler schedules the 15.5-op body better than rho's 19-op body — so the
remaining tap gap (~1.5x on that loop) is a codegen-scheduling problem, not
an instruction-count one. The cheap wins are spent; the next fir lever is
compiler scheduling quality (or an f32 element slot, which changes the
representation, not the chain).

## Provisional walls (results-perf8-provisional.json; quiet re-take owed)

| Kernel | rho | Rust | JS | rho/Rust base -> now |
| --- | ---: | ---: | ---: | ---: |
| fir | **27.19 ms** | 21.19 ms | 70.82 ms | **2.33x -> 1.28x** |
| mandel | 217.77 ms | 199.77 ms | 228.14 ms | 1.08x -> 1.09x |
| luma | 86.03 ms | 75.35 ms | 217.06 ms | 1.14x -> 1.14x |
| fnv | 2.17 ms | 2.12 ms | 41.43 ms | 1.03x -> 1.02x |

fir's -43% is far beyond the contention band (under the same load the other
three kernels' rho/Rust ratios moved <= 0.05, and rust itself moved +7%), so
per the lane rules the README kernel table speaks the provisional fir row
while mandel/luma/fnv keep the committed 2026-12-15 baseline numbers.
wasmtime fir 35.39 ms (contended), startup 2.8 / 0.15 / 28.69 ms, module
4875 bytes, memory growth 685 pages — all provisional.

## Gates

- `pnpm build && pnpm test`: compiler 2593 pass / 0 fail, std 384, cli 249,
  lsp 297, vscode 104, vite-plugin 12, playground 164, site 40 — all green
  including the site's budget assert.
- `node tools/claimcheck.mjs`: GREEN=363 RED=0 (+2 probes,
  `opt/signfix-fires` and `opt/walker-share-irshape` through the new IRSHAPE
  kind; the sign-fix twin refuses the fold via the value-identical
  `bits <= -1` spelling and must be the larger module; the IR-shape probe
  pins four sites on two walkers with offsets exactly [0,0,4,4]).
- `tools/fuzz.mjs --start 3 --seeds 12`: FUZZ OK — 9 programs executed,
  5 cleanly rejected, 1 mirror-checked, formatter invariant green
  (9 structural checks), semantic oracle 3 compared, 0 failures. Seed 2
  alone stalls on this commit AND on a zero-diff master checkout (1beab74e
  in a scratch worktree, same stall) — a pre-existing compile-scaling case,
  not this lane's regression; recorded here so the merger's quiet-window
  sweep knows to skip or time-box it. The fuller sweep is owed in the quiet
  window alongside the wall re-take (under load 8-13 a single seed's wall
  time balloons past minutes, which is why the seed count stayed short).
- All four kernels reproduce their goldens default AND small (checked after
  every transform; the wrapped-negative memarg bug was caught by exactly
  this check, before any commit).

## Artifacts

- `lab/scratch/perf8/attr.mjs` — the interleaved loop attribution (fill /
  fill+tap / full), rerunnable against any compiler build.
- `lab/scratch/perf8/attr-fill.rho`, `attr-fill-tap.rho` — the variants.
- `lab/scratch/perf8/irdump-full.mjs` — IR dump after the FULL pipeline
  (the existing lab/scratch/irdump.mjs stops before unroll/strength/coalesce).
- `lab/scratch/perf8/results-perf8-provisional.json` — the lane run.

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
