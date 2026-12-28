# The did-you-mean error-path quadratic: budget gate, length window, direct iterables

The complexity survey's first finding
(`lab/results/complexity-survey-2026-12-23.json`'s did-you-mean entry, re-verified
on `master` a4091c253 before fixing): every unresolved call site spread a fresh
`[...functions.keys(), ...genericFns.keys(), ...overloadSets.keys(), ...consts.keys()]`
array and walked it through `closestName`'s Damerau-Levenshtein scan — as did
`suggestIdentifiers` for identifier misses — regardless of whether the diagnostic
tape would record the result. On a 2000-function module with one typo'd helper
called from 4000 miss sites, the survey measured 3.41x/3.98x wall per 2x of input
(clean compile of the same shape: 1.77x/1.78x) and ~78% of the whole compile
inside `identifierDistance`; the cap recorded only 100 of the 4000 errors while
all 4000 sites scanned — compute-then-cap.

## The three fixes

- **Budget gate** (`checker/calls.ts`, `checker/env.ts`): both suggestion sites
  read the same condition `error()` applies at raise time
  (`diagnostics.length >= MAX_DIAGNOSTICS`) and skip the scan when the tape is
  full — a diagnostic the cap drops never carries a suggestion, so the walk was
  pure waste. Nothing between the gate and the raise moves the tape, so the
  recorded output cannot change (pinned, below).
- **Length-window prefilter** (`span.ts` `closestName`): the edit distance is
  never smaller than the length difference, so a candidate whose length differs
  from the written name by more than the best distance so far can neither win
  nor tie — it skips the DP walk. The window starts at the acceptance law's own
  ceiling (one edit for a short name; two edits and never more than the name has
  letters otherwise) and tightens to the best distance as better candidates
  arrive. Every skipped candidate's distance provably exceeds the current best,
  so answers are unchanged.
- **Direct map iterables**: `closestName` now takes the candidate sets as rest
  parameters and walks them in argument order, exactly as if concatenated
  (duplicates across sets keep counting as ties). The two hot sites hand it
  `functions.keys()` etc. directly; the fresh ~N-element array per miss site is
  gone.

## The record

`lab/results/suggest-quadratic-ab.json` — paired interleaved A/B, the pre-fix
compiler (built from `master` a4091c253 into a scratch tree) and the fixed
compiler driven in one process, all legs alternating, min-of-5. Headline shape
(2000 functions, 4000 miss sites):

| reading | before | after |
| --- | --- | --- |
| typo check wall | 8015.5ms | 226.3ms (35.4x) |
| typo/clean check ratio | 354.7x | 10.7x |
| typo wall per 2x input | 3.93x / 3.99x | 1.99x / 2.10x (the clean twin's band) |
| typo whole-compile wall | 8377.8ms | 226.0ms (37.1x) |
| clean twin's whole-compile wall | 255.8ms | 296.4ms (noise band — the lever touches only error paths) |

The residual ~10x is bounded, not quadratic: exactly `MAX_DIAGNOSTICS` sites are
recorded, so their suggestions must be computed — 100 scans over the ~2000-name
pool (~0.2s all together), linear in N. The gate removed the other 3900 scans;
that was the quadratic. At this synthetic shape the length window skips little
(the pool's spellings sit within 2-3 letters of the typo's length), so it is
not what shows in the walls; on real pools it skips whole length classes of
candidates per scan.

## Losslessness

- `packages/compiler/test/suggest.test.ts`, landed in three stages: first the
  15 captured `closestName` answers (transposition, insertion, deletion,
  substitution, near-miss, tie, duplicate-tie, skip-identical, the two-edit
  acceptance boundary at 6 letters, the short-name rejection, the
  distance-equals-length rejection) — hand-proved against the documented law,
  run green against the PRE-fix build, then re-run unchanged after the
  prefilter; then the chained-sets-equal-concatenation check over the whole
  battery, split at every boundary; then the budget-gate and scaling pins.
- The budget gate pins compare a saturated compile (MAX+20 unresolved-call
  errors, then the same with undefined-variable reads) against uncapped twins:
  the first `MAX_DIAGNOSTICS` recorded diagnostics must be deep-equal,
  suggestions included, with exactly one E0008 truncation note appended.
- The paired harness asserts the same identity live across the two builds.
- The corpus: compiler `test:fast` 6087 checks, 0 fail — every golden
  diagnostic that carries a did-you-mean clause is unchanged.
- The scaling pin rides the wall-pin law (calibration gate, saturation re-read,
  churn probe, mid-pin revalidation; `RHO_WALLPINS=1` forces the spread guards
  as usual): typo check within 25x its clean twin, doubling the shape on the
  3x cadence, the scaling suite's 5s flat ceiling over ~0.23s of quiet work.

## Not done, on purpose

`identifierDistance` still allocates its DP row arrays per pair. The prefilter
and the cap make those pairs rare enough (100 capped scans per compile) that
the allocation work no longer shows in the walls; micro-optimizing it further
would complicate a function whose per-pair cost is no longer the shape's
driver.
