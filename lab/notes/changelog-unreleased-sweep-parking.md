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
  (kept current as the doc work landed), so an [Unreleased]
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
- The environment-bridge index cure joins the pathological-shapes entry
  without a wall ratio on purpose: its committed record
  (`lab/results/vecidx-ab.json`) shows the removed scan's wall share
  swinging with the machine's concurrent load (three repetitions reading
  0.86–1.62x on the vectorize window, the standard set at noise), so the
  entry names the removed work and the byte-identity the record proves
  instead.

## The second sweep — the landings after the first sweep's merge

The first sweep's entries stood in [Unreleased]; the merges that reached
the tip after it were re-judged for reader visibility against their own
merge commits. Everything user-visible landed as an entry: the facts
gate's cap raise with its decline-with-reason law, the ndarray sort
family's merge walk with its committed record's ratios, the seal-marker
and environment-bridge compile cures folded into the pathological-shapes
entry, the ext-method second-instantiation cure, and the bounds checks'
parameter-write protection. What stayed out, and why:

- **The documentation-redesign planning merge** — the map the ready cut
  executes; a planning note only, and no reader-visible surface change
  rides it. The ready cut's own visible landings take their entries when
  they land.
- **The negative-and-edge-pins merge** — pins over surfaces that already
  landed; every refusal it holds byte-exact was already byte-exact. No
  behavior change.
- **The ready-prep merge and the record-provenance commit** — record
  re-homes, prose re-voices, retired measurement harnesses deleted, one
  record's provenance re-pointed; the facts a reader gets are unchanged.
- **The adoption-audit merge** — predates this sweep's cut (it merged
  before the first sweep read through the devirtualizer journal), and its
  waves are byte-identical re-spellings of library internals; no
  reader-visible change either way.
- **The first sweep's own merge** — the changelog is the artifact, not a
  change to document.
- **The omap insert cure** — no merge on the tip matches one. The census
  keeps `omapInsert`'s copy-per-insert array rebuild by design (the
  persistent-map law: the old map stays valid). If a cure lands later it
  takes its own entry with its committed record.

## The third sweep — the landings after the second sweep's merge

Every landing on the tip after the second sweep's merge was re-judged
against its own merge commit. Landed as entries: the bounds window
proofs' widening (the zip mixed window, the mirrored descending window,
the non-zero constant seed, the stability walk's start at the length
read, the step law restored — one Changed entry naming which loops
compile without per-element checks and which keep them), the loop
taxes' cures (the field-path binding and the generic-leaf borrow inline,
one Changed entry over the committed taxes record), the disposal walk's
jump table (Changed, over its A/B record), the orphan prune's dead
integer division, the flat-boundary tag mint, the escape chain's false
E0900 and the regex emitter's depth cost (Fixed), and the cooling-plate
showcase (Added; the catalog's science group). The none oracle's
narrow-cast cure entered itself at its own merge and is not duplicated.
What stayed out, and why:

- **The verifier snapshots cure** — compile-side only: the whole
  pipeline rides 0.90–1.02x across its agreeing runs (noise) with every
  module hash identical and the diagnostics deep-equal, and the
  verifier's internal leg has no reader-statable wall. Nothing a reader
  gets.
- **The vectorizer's remark honesty** — the false `vectorized` remark
  rode the emission-bail path, unreachable while the pass's plan
  invariants hold, so no artifact a build emits ever carried the lie;
  the refusal reasons' new run legs are test-only. No reader-observable
  change.
- **The differential-gate oracle re-takes and the differential matrix**
  — recorded faces re-taken at a moved tree (the base retake, the
  OIR-parity re-take, the parity successor face, the 349-program
  matrix), internal tooling and evidence; the facts a reader gets are
  unchanged.
- **The 2000-seed campaign's findings file and the harness evidence
  preservation** — internal tooling and records; the campaign's two
  compiler findings cure at root inside the bounds entry, and the
  campaign's own class tally rides the harness.
- **The examples' freshness pass** — twenty showcased files re-spelled
  to the current forms and four showcase gaps closed inside existing
  examples, every showcased feature its own entry already carries; no
  new surface. The cooling-plate example that closes the ndarray gap
  takes its own Added entry.
- **The measurement legs** — the numerical census's stated-absence law,
  the census threads leg, the range-parallel arms' staged legs and the
  generated pass table: tooling, records and internal pages.
- **The sourcemap planner's marker-call crossing** — planner internals
  with no reader-statable behavior change; parked inside the same merge
  that carried the orphan-prune cure.
- **The voice waves and record re-homes** — the four cut-prep merges,
  the re-voice merge, the byte-identity fixture re-takes, the
  walls-ledger rows, the schema note fix and the recorded-faces halves
  of the health merge: records and prose; the facts a reader gets are
  unchanged.
