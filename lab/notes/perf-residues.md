# Perf residues: fir's clone-mask privatization and the chain's `local.tee` tail — neither pays

Two recorded residue candidates (`lab/results/lane-perfcoal4-ops.json`'s
`residue_for_a_future_lane`): fir's clone mask privatization and the chain's
trailing `local.tee` shape. Both are **refused on measurement** — the op
arithmetic caps each one under the landing bar (a kernel wins >= 5%
without regressing others) — plus the devirtualization pass's wall effect,
measured for the record. Nothing landed in the compiler; the tree carries
only measurement records.

## Residue 1: fir's clone mask privatization — refused (the premise was incomplete)

The residue said: "fir's fill mask temp is one slot written by all four clone
segments — privatizing it (the lcgunroll per-clone temp treatment, one pass
later) would let the same walk take fir's fills from 96 to ~88 ops per 4-f32
group." The premise was tested directly.

- **Implemented** (then reverted): lcgunroll's clone-rename laws extended to
  user scalars — a declared `let` in the segment privatizes per clone when
  the segment writes it exactly once and nothing outside the segment reads
  it (pre-checked against condition, pre-segment body, step, post-store
  body, and everything after the loop; a failed candidacy falls back to the
  shared rewrite, never a shape refusal). The renamed clone locals are
  write-once, read-once, `isTemp` — the emitter's link law accepted them.
- **Measured**: the privatization took effect (each clone wrote its own
  slot, verified in wat), and the fill group did NOT shrink: 96 -> 97 ops
  (module 5877 -> 5893 B). The walk still broke — at the mask's
  **`declareLocal`**: fir's `let u = state >> 8 & 16777215` lowers to
  `declareLocal(local=u, init=and-result)`, a zero-push instruction, and
  the ride's link law refuses any link that does not push exactly its value
  (`memberPushes`), the same shape the stale-slot copy law breaks on. The
  chain the ride CAN claim on fir's stores is the f32 tail
  `[convert, mul, sub]` — and it already claims it (10 rideValue claims in
  `fir_checksum` on the untouched build: 4 grouped segments + 1 tail store
  per fill, two fills). The residue's promised -8 ops requires teaching the
  walk to ride THROUGH a declared intermediate (defer its set entirely),
  which is a walk-extension lever, not a privatization lever.
- **The ceiling decides it**: fir's fills are setup-phase. xs_fill is ~2^21
  iterations at ~24 ops/element (~50M ops) against the tap loop's 2^21 x
  286 (~600M ops): the fills are ~8% of the kernel, and the 8-op saving is
  ~8% of the fills — **~0.7% of fir's wall** even at perfect capture. The
  >= 5% landing bar is unreachable for this residue on its own kernel;
  the change was reverted and fir's bytes returned to 5877.

## Residue 2: the chain's trailing `local.tee` shape — refused by arithmetic

The residue said: "the last channel's round-trip could go too if the chain
learned a trailing `local.tee` shape (write the state write-back's slot from
inside the expansion)." Measured from luma's generated group (wat, master
build): the round-trip is exactly `local.get 146; local.set 31` — **2 ops of
the 62-op hot group = 3.2% op ceiling**, before accounting for the store8
traffic that actually dominates the loop's stalls. Even at perfect capture
the wall win cannot reach 5%; refused without a build. (The tee shape is
also the walk's most invasive possible extension: the operand-stack LIFO law
holds by construction today precisely because nothing stays live across a
store — a tee puts a live stack item under the store's expansion.)

## Devirtualization: wall effect measured (for the record)

Env-gated skip of `devirtualizeCalls` (local patch, measured, reverted):
same-process interleaved A/B, min-of-9 per side after warm-up, 3-run churn
guards passed on every column; checksums asserted equal before timing.

| Workload | devirt on | devirt off | off/on | module bytes |
|---|---:|---:|---:|---|
| mandel/fir/luma/fnv (lab kernels) | — | — | 1.00-1.01 | byte-identical (3885/5877/4754/4500) |
| 25-bytes-sort-100k (sortBy, fn comparator) | 45.69 ms | 46.38 ms | 1.015 | byte-identical (8800) |
| 26-string-sort-100k (sortBy, text::compare) | 102.66 ms | 102.29 ms | 0.996 | byte-identical (9640) |
| 27-lazy-fma-100k (lazy stage closures) | 0.73 ms | 0.70 ms | 0.967 | byte-identical (5794) |
| 30-sugar-pipeline-100k (eager std-iter chain) | 0.91 ms | 1.20 ms | **1.320** | 4571 vs 4619 (-48 B) |

Reading: the pass contributes NOTHING to the four lab kernels (closure-free;
the no-devirt build emits byte-identical modules) and nothing to sort
comparators (genuinely polymorphic parameter calls — not devirtualizable)
or the lazy iter pipeline (closures ride in view-struct fields, refused by
the slot-shape laws). Its measurable win is the EAGER std-iter chain
(probe 30): caller-created closures at direct call sites devirtualize, and
the no-devirt twin pays 1.32x wall on 100k elements for -48 module bytes
of difference. Method caveat: the lab-kernel columns come from full
min-of-9 churn-guarded runs (`lab/results/walls-retake.json` vs
`walls-nodevirt-off.json`, load 1.8-3.3 with guards passing); the
probe A/Bs are the interleaved same-process method above.

## Walls re-taken (same session)

`node lab/run.mjs --out results/walls-retake.json` at load 1.76 falling
(the quietest window of the day; the committed baseline was taken at load
~20): mandel rho 224.91 -> 200.55 (-10.8%, twin columns flat: rust +1.5%,
js +0.6% — the load band, mandel is code-untouched and byte-identical),
fir 12.79 -> 12.29 (-3.9%), luma 78.96 -> 76.82 (-2.7%), fnv 1.35 -> 1.32
(-2.2%). Every one of the 16 churn guards passed; module bytes identical to
the baseline's for all four kernels, so no codegen drift since the
baseline's record — **nothing moved materially**; `baseline.json` left
alone for the coordinator. The bench programs (one-shot table after a
warm-up pass, load ~3.0): fib30 6.68 ms Node / 12.67 wasmtime,
struct-churn 0.70 / 7.20, sum-loop 0.34 / 5.52 — recorded here only, the
bench runner keeps no file of its own.
