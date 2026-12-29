# Changelog [Unreleased] sweep — parked and uncertain items

Draft note for the post-fork changelog sweep. The sweep range is the
changelog fork at the staged `0.1.0` publication stamp (the stamp-staging
merge on 2026-12-27) through the current tip. Everything user-visible that
the sweep could verify against its own merge commit landed as an
[Unreleased] entry; this note records what was left out and why, plus the
one request-line item that never matched a commit.

## Uncertain — no entry written

- **The "threads profile routing fix" named by the sweep request.** No
  merge or commit since the fork matches that description. Nearest
  candidates, none of which is a user-visible routing fix: the
  range-parallel arms' measured threshold crossings (elementwise 131072,
  reduction 98304, matmul 2304 output cells) — a documented law already
  stated in the 0.1.0 threads bullet, not a fix; the threads proofs'
  manifest installing its declared dependency routes (test-only); the
  package catalog keeping one row per package with disk-exact modules and
  the audio→ndarray route (a catalog-row cure, not threads). If a real
  threads profile routing defect exists, it predates the fork or lives
  under a description none of these merges uses.

## Deliberately not duplicated in [Unreleased]

- **The numeric wave's unit surfaces** — one generic `NdArray[T]` on the
  storage handle, the erased `AnyArray`, the dense linear algebra unit
  over the float and complex rows, the tensor container, `kernels`' dtype
  protocol and its ten units, the mixed-radix FFT, the shared numeric
  buffer's range-parallel arms: the 0.1.0 entry's own bullets carry these
  (kept current by the doc lanes as they landed), so an [Unreleased]
  entry would restate the same surface twice.
- **The ndarray astype/footprint acceptance rows** — the bytes doors, the
  astype matrix over every ordered row pair and the footprint pins
  complete surface the 0.1.0 ndarray bullet already claims; no separate
  entry.
- **The structured-SSA substrate becoming the pipeline** — parity-proven
  with no user-visible behavior change (byte moves recorded, verdict
  classes identical); no entry. The user-visible cures that ride it (the
  fold laws, the devirt journal, the leak cure) have their own entries.

## Stated without ratios on purpose

- The bounds knowledge pass, the bulk rewrite passes and the wide-literal
  cure are named qualitatively in the Changed entry because no
  `lab/results/` record carries their A/B numbers (the measurements live
  in regression tests and merge records); the house law admits ratios
  only with a record pointer, and `lab/results/devirt-inter-counts-ab.json`,
  `lab/results/form-env-penv.json` and `lab/results/memdiet-pool-ab.json`
  carry the three ratios the entry does name.
- The never-returning filler's dead-zero cure is folded into the
  zeros-and-fills entry rather than standing alone (same law, same cure
  shape).
