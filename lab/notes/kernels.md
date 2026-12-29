# kernels — the @rho-libs/kernels A/B record

source: lab/results/kernels.json (sha256 7905c56de370ec98, record date
2026-12-26) — this note's numbers table is generated from that record, and
`tools/doc-drift.test.mjs` fails when the record re-takes and the marker or
the table lags. The authority for every ratio below is the record; if this
line's hash does not match the file, re-read the table from the record
before citing the note. The record now carries a supersededBy header
(`lab/results/numerics-census.json`, the unified numerical performance
system's kernel-family rows): the readings below are the retired record's
history, and a current kernel-family reading comes from the census.

The package: the numeric kernels — fill/copy, map/zipMap, scale/axpy, the
elementwise arithmetic with scalar forms, the exact reductions, dot and
row-major gemm over contiguous typed arrays, plus the byte-string window
family over `Bytes` and `Slice[byte]` (`kernels/bytes`, its own record
`lab/results/kernelsbytes.json`) — every one-dimensional kernel carries
an EXPLICIT SIMD window arm under `#[cfg(simd)]` beside its scalar fallback
and states its performance class (Accelerated / Scalar with the reason),
and the matmul cores are the blocked register-tiled vector walk under the
same gate. This note is the measured reading beside
`lab/results/kernels.json`; the harness is `lab/kernels-ab.mjs`. The
record this note was generated from rode the current tree — the explicit
cores are what every `kernels on/off` column reads, and the superseded
first-pass finding (the auto-vectorizer tier leaving the cores at ~1.0x
on/off) is gone from every row.

## Method

Every config runs up to three driver spellings — the `kernels` call (the
checked wrapper over the bare core, what a consumer spells), the unguarded
in-driver `naive` loop (the no-library alternative), and `naive-checked`
(the shape guards and the loop in one function body, what a reusable helper
looks like without the wrapper/core architecture) — each compiled under BOTH
builds: the default build (the explicit window arm) and the scalar baseline
(`features: []`, the tier off). That is the acceptance law's own
comparison: the accelerated arm against its scalar baseline, SIMD on/off
results required identical. One instance per arm, held across every timed
call (a fresh instance per run measures Liftoff alone — the counting basis
`lab/simdlib-ab.mjs` pinned); 3 warm-ups; interleaved rounds, order rotated
per round, min-of-3 healthy rounds, one `calibrationReading()` per round.
The burst guard: a round whose calibration ratio reads past 1.8 is a
misbiased clock's round (the sibling lanes' compile bursts — this re-take
rode a loaded machine, 1-minute average 15.68 23.21 30.80 at
start) and its walls are recorded but never counted toward a min; the
committed run's per-round calibration ratios and `counted` flags are in the
record. Only within-record ratios are claims; every absolute wall is
provisional under its load.

## The reading (record date 2026-12-26, 3 healthy rounds per config)

| config | readings |
| --- | --- |
| axpy-f64-4096 | kernels on/off 3.41x, naive on/off 3.55x, naive-checked on/off 2.64x |
| axpy-f32-4096 | kernels on/off 6.57x, naive on/off 6.86x |
| add-i32-4096 | kernels on/off 7.04x, naive on/off 11.48x |
| fill-f64-4096 | kernels on/off 1.69x, naive on/off 0.70x |
| copy-f64-4096 | kernels on/off 1.80x, naive on/off 4.89x |
| sum-f32-4096 | kernels on/off 0.99x, naive on/off 0.96x |
| sum-f64-4096 | kernels on/off 0.95x, naive on/off 0.96x |
| dot-f64-4096 | kernels on/off 0.99x, naive on/off 0.99x |
| map-closure-1024 | kernels on/off 0.98x, naive on/off 1.07x |
| gemm-24x24x24 | kernels on/off 7.21x, naive on/off 0.99x |

Three findings, in the order a reader needs them:

1. **The exactness law holds everywhere.** Every config's checksum line is
   byte-identical across builds and spellings — SIMD on and off, kernels
   and both naive spellings. Nothing here ever changed a bit; the orders
   documented per operation are the orders every arm walks.

2. **The explicit cores moved every accelerated row.** The package's own
   calls now read 3.41x (f64 axpy), 6.57x (f32 axpy), 7.04x (i32 add),
   1.69x (fill), 1.80x (copy) and 7.21x (the 24-cube gemm, riding the
   blocked register-tiled core) over their own scalar baselines — the
   superseded record's ~1.0x rows are gone, and the old headline gap (i32
   add at 0.98x, the wrapper reading at its scalar baseline while the
   naive loop read 11x) closed to the vector arm's own 7x with the naive
   loop's 11.5x beside it. The plain in-driver loops still read higher
   where no wrapper shares the win (the naive add's 11.48x, the naive f32
   axpy's 6.86x) — the wrapper/core architecture costs little and buys
   the checked shapes; `naive-checked` reads 2.64x on the f64 axpy, the
   guard-in-the-body shape riding the same walk.

3. **The Scalar rows are Scalar by law, and the record still measures
   them.** `sum` and `dot` promise the strict left-to-right IEEE chain
   (a wider walk would reassociate it) and read 0.95-0.99x on/off — the
   honest ~1.0x of a deliberately scalar walk; the closure
   `map` reads 0.98x for the same no-lane-face reason. The package's
   docs and manifest label all three Scalar with exactly those reasons,
   and the measured contract lives here beside them.

The package-level readings beside this record: the matmul three-way
(`lab/results/kernelsgemm.json` — nn's hand arm, the plain loop and
the SIMD-off baseline, both engines, re-taken in the same batch), the
byte-window family's two-way (`lab/results/kernelsbytes.json`), the
consumer-shaped adoption comparisons (`lab/results/kernelcons.json`,
re-taken from its own run in the same batch) and the ndarray-level API
record (`lab/results/ndarray.json`). No D1 "landed whole /
non-gating" row remains for the numeric stack: the performance debt the
readiness ledger carried for 148/149/150 is measured, gated and closed
here — the records above are the evidence, and the calibrated gates
(`tools/kernelsgemm.test.mjs`, `tools/kernelsbytes.test.mjs`, the
kernels-perf pins) fail on a planted regression instead of naming one.

## The dependency, stated

The accelerated arms' numbers are the explicit cores' own, and the wider
compiler work (the vectorizer's coverage, the window lowering, the bulk
passes) still moves the `naive` columns with no change to this package or
this harness. The drivers and sizes are pinned in `lab/kernels-ab.mjs`
so a re-run re-takes the same record rather than a new one. The
consumer-facing readings — the adoption-shaped comparisons against the
domain arms and the no-go rows the consumers migration decides — live in
`lab/results/kernelcons.json`, re-taken from its own run in the same
batch as this record.

## How to re-take

```
pnpm build && node lab/kernels-ab.mjs          # min-of-3 healthy rounds
node lab/kernels-ab.mjs --rounds 5             # more healthy rounds
```

The burst guard skips misbiased rounds (calibration ratio > 1.8) and the
record carries each round's calibration beside it; a run whose configs
exhaust their attempt budget without three healthy rounds names it in the
record's `burstNote`.
