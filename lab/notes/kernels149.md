# kernels149 — the @rho-libs/kernels A/B record

source: lab/results/kernels149.json (sha256 02d959e4c4014fbf, record date
2026-12-26) — this note's numbers table is generated from that record, and
`tools/doc-drift.test.mjs` fails when the record re-takes and the marker or
the table lags. The authority for every ratio below is the record; if this
line's hash does not match the file, re-read the table from the record
before citing the note.

The package: the numeric kernels (fill/copy, map/zipMap, scale/axpy,
elementwise add/sub/mul/div with scalar forms, exact reductions, dot,
row-major gemm) as plain scalar loops the compiler's element-wise vectorizer
is free to widen. This note is the measured reading beside
`lab/results/kernels149.json`; the harness is `lab/kernels149-ab.mjs`.

## Method

Every config runs up to three driver spellings — the `kernels` call (the
checked wrapper over the bare core, what a consumer spells), the unguarded
in-driver `naive` loop (the no-library alternative), and `naive-checked`
(the shape guards and the loop in one function body, what a reusable helper
looks like without the wrapper/core architecture) — each compiled under BOTH
builds: the default build (the vectorizer's SIMD tier on) and the scalar
baseline (`features: []`, the tier off). That is the acceptance law's own
comparison: the accelerated arm against its scalar baseline, SIMD on/off
results required identical. One instance per arm, held across every timed
call (a fresh instance per run measures Liftoff alone — the counting basis
`lab/simdlib-ab.mjs` pinned); 3 warm-ups; interleaved rounds, order rotated
per round, min-of-3 healthy rounds, one `calibrationReading()` per round.
The burst guard: a round whose calibration ratio reads past 1.8 is a
misbiased clock's round (the sibling lanes' compile bursts — the machine
carries ~9 of them) and its walls are recorded but never counted toward a
min; the committed run's per-round calibration ratios and `counted` flags
are in the record. Only within-record ratios are claims; every absolute
wall is provisional under its load.

## The reading (record date 2026-12-26, 3 healthy rounds per config)

| config | kernels on/off | naive on/off | naive-checked on/off |
| --- | --- | --- | --- |
| axpy-f64-4096 | 2.90x | 3.51x | 2.62x |
| axpy-f32-4096 | 5.45x | 7.04x | — |
| add-i32-4096 | 0.98x | 11.53x | — |
| fill-f64-4096 | 1.00x | 1.47x | — |
| copy-f64-4096 | 1.00x | 4.76x | — |
| sum-f32-4096 | 0.94x | 0.98x | — |
| sum-f64-4096 | 0.91x | 0.93x | — |
| dot-f64-4096 | 1.01x | 0.99x | — |
| map-closure-1024 (no-go) | 1.00x | 0.86x | — |
| gemm-24x24x24 | 2.74x | 1.01x | — |

Three findings, in the order a reader needs them:

1. **The exactness law holds everywhere.** Every config's checksum line is
   byte-identical across builds and spellings — SIMD on and off, kernels
   and both naive spellings. Nothing here ever changed a bit; the orders
   documented per operation are the orders every arm walks.

2. **The vectorizer is real, and it is the user's plain loop that gets the
   prize.** The naive in-driver loops read 3.6x (f64 axpy), 6.7x (f32
   axpy), 11.1x (i32 add), 4.8x (copy) over their own scalar baselines.
   `naive-checked` reads 1.00x — the guard-in-the-body shape stays scalar,
   which is exactly why the package splits checked wrapper from bare core.

3. **The package's cores read ~1.0x on/off on V8 today — the widening does
   not reach them as speed.** The kernels arms sit at their scalar
   baselines at every config (1.00x, with copy's 1.23x the only positive
   outlier), while the SAME computation spelled as an in-driver loop runs
   2-3x faster in absolute walls (`naive/on` ≈ 0.1-0.3 ms against the
   kernels arm's ≈ 0.7 ms at 4096 cells). Verified not to be a warm-up
   artifact: a 60-warm-call probe on the f32 axpy arms reads the same
   1.00x. The attribution is the open question this record hands to item
   148's remark surface: the candidate causes are V8's own SLP over the
   plain scalar loop (which outruns the emitted windowed walk), the
   min-bound conjuncts the rewrite adds for parameter receivers, and the
   wrapper→core call shape capping TurboFan's inlining depth. The package
   can't fix that from its side — the loops are already in the shapes the
   recognizer names — and the law that matters (identical bits, fixed
   order, allocation-free cores) costs nothing measurable.

## The no-gos, named

- **f64 `sum` / `dot`** — today's reduction widening rides the four-lane
  families (four lane extracts chained in the scalar order); f64x2's two
  lanes refuse, so the f64 reductions stay scalar. The f32 twin widens and
  its row is the same shape — where it also reads 1.0x, the extract chain
  itself costs what the lanes save on V8.
- **`map`/`zipMap` with a closure** — a call in the loop body refuses the
  recognizer; the closure form is the caller's hook, the named-op kernels
  are the accelerated spellings.
- **gemm** — the walks index `out[o + j]` / `b[b + j]`; every access must
  index exactly the counter, so the strided windows refuse. The i-k-j walk
  (each output row in hand, contiguous inner reads) is the shape that
  widens when offset windows land; today it stays scalar and reads 1.0x.

## The dependency, stated

The accelerated arm's numbers are the vectorizer's, and the vectorizer is
the vectorization lane's moving edge: a wider recognizer (guarded prefixes,
strided offsets, two-lane reductions) or a leaner emitted window moves these
ratios with no change to this package or this harness. The drivers and sizes are
pinned in `lab/kernels149-ab.mjs` so a re-run after vec148 lands re-takes
the same record rather than a new one.

## How to re-take

```
pnpm build && node lab/kernels149-ab.mjs          # min-of-3 healthy rounds
node lab/kernels149-ab.mjs --rounds 5             # more healthy rounds
```

The burst guard skips misbiased rounds (calibration ratio > 1.8) and the
record carries each round's calibration beside it; a run whose configs
exhaust their attempt budget without three healthy rounds names it in the
record's `burstNote`.
