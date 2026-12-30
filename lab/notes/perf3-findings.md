# perf3 round findings — the hotspots this lane could not cure

> Re-validated 2026-12-30 (perf-survey lane): the profile rows still hold on
> the current tree — a fresh single-program profile through the real pipeline
> (the `std/tests/unicode.rho` driver) reads `src/oir/form.js` as the top
> compiler file ahead of `rc.js` and `oir/legalize.js`, with every named
> owner still present at moved lines. The dispositions and the fresh
> numbers live in `perf-survey-2026-12-30.md`.

The perf3 round (compile-time and runtime profile sweep on
1f663e198, the lane's base) ranked the whole-corpus compile profile
(lab/results/perf3-profiles.json) and cured three targets OUTSIDE the
lane's file-exclusion set (oir/form.ts, oir/legalize.ts, oir/vec.ts,
pipeline.ts, rc.ts, index.ts — a sibling lane's WIP). This note records
what the profile named inside the exclusion set — the next round's
owners — and the two pre-existing reds the round's gates met.

## The exclusion set's share of the compile profile

The 13-entry corpus profile (59.7 s of sampled compile time pooled,
--cpu-prof, pre-cure tree) reads:

| share  | self ms | where                                        |
|-------:|--------:|----------------------------------------------|
| 14.56% |  8691.3 | `(garbage collector)` — allocation-driven     |
|  3.57% |  2133.1 | `trieSet` @ src/oir/form.js:199               |
|  3.17% |  1889.6 | `seal` @ src/oir/form.js:1761                 |
|  3.10% |  1848.0 | `runAfter` @ src/oir/form.js:853              |
|  2.39% |  1423.9 | `leaf` @ src/oir/form.js:1079                 |
|  2.28% |  1359.8 | `entriesSince` @ src/oir/form.js:321          |
|  2.24% |  1338.7 | `run` @ src/oir/form.js:766                   |
|  2.12% |  1265.5 | `computeDominance` @ src/oir/form.js:2166     |
|  1.54% |   919.5 | `get` @ src/oir/form.js:271                   |
|  1.31% |   783.9 | `lowerToOir` @ src/oir/form.js:2095           |
|  0.82% |   490.1 | `flattenTrieOf` @ src/oir/form.js:450         |
|  0.61% |   366.9 | `sealPrecreated` @ src/oir/form.js:1887       |

By file: `src/oir/form.js` 29.75%, `(vm)` 16.66% (GC + module compile),
`src/rc.js` 4.66%, `src/oir/legalize.js` 2.03%. The GC share is the
single biggest bucket and form.js is its likeliest owner (the trie/env
machinery allocates per value); a form.js allocation round is the next
tier after the three cures this lane landed.

Specific observations worth a future lane's attention (all inside the
exclusion set, profiled through, not edited):

- `trieSet`/`trieSplit`/`flattenTrieOf` (form.js): the trie machinery's
  per-call allocation is the profile's widest non-GC slice; the split
  path allocates on every growth.
- `seal`/`sealPrecreated`/`runAfter`/`run` (form.js): the env-seal walk
  re-reads entries the previous seal already classified; the
  entriesSince cache (form.js:321, 2.28% aggregate) answers per-block
  but the seal path re-asks.
- `resumeChild` @ src/rc.js:2658, `walk` @ rc.js:1297 and rc.js:2179:
  the RC walks' inner loops allocate closure state per block.

## Pre-existing reds the gates met (not this lane's)

1. **The compiler fast suite carries 10 reds at the lane's base
   commit.** The failing set (identical on the pristine 1f663e198 tree
   and on the cure tree, verified twice):
   bulkcopy-edges.test.js:663, elision-edges.test.js:76,
   slice-bounds.test.js:119/142/158/217/245/286/482,
   vec-guard.test.js:163. Every one pins the slice-window residue law —
   the boundary the sibling lanes' form/legalize/vec/rc WIP is
   reworking. The perf3 cures change the failure set by zero.

2. **The committed oir-parity oracle face is stale for its own
   recording tree.** `node tools/oir-parity.mjs --vs-baseline
   lab/results/oir-baseline-2026-12-30.json` reads 22
   none-level-bytes divergences on BOTH the pristine 1f663e198 tree
   and the cure tree (identical red-row sets; 0 compile errors, 0
   census reds, 0 baseline misses on both). The committed baseline
   file's face predates the last lowering/counting moves its own
   recording commit describes — a fresh `--baseline-out` take on a
   green-built tree is the cure, exactly the re-take law the file's
   own header names. The perf3 round used the identical-tally
   agreement as its byte-identity differential instead: the corpus
   face moved by zero rows under the three cures.
