# The final numerical-matrix re-take — the lead's runbook (2026-12-31)

The numeric group's last step: one governed command re-takes the three
numerical records over the settled tree, and a fixed sequence of known
follow-ups lands them. Prepared by lane `matrixprep`; every joint below
was dry-faced on this lane's worktree (its branch, merged
to master `44e716516`) with scratch output paths — nothing under
`lab/results/` was touched by the dry run. The proof appendix at the
bottom carries the measured evidence; this page is the procedure.

Refreshed 2027-01-01 (lane `numgate`, ahead of the take): the release
gate's numerical verify now reds on any finding in the judged record and
carries the freshness law — the verdict cites the record's own date and
tree stamp, and a record taken outside the judged tree's history reads
red as stale. Fresh takes stamp the tree mechanically (the record
header's `tree` slot, `lab/numerics/schema.mjs`'s `makeRecord`), so the
steps below verify the stamp line and land the shipped-surface review
verdict (the release ledger's I10 row) from the take's judge output; the
reported-only floors' misses are restated with their fresh numbers and
the optimization-room rows in todo.md in the same landing.

## 0. Preconditions

1. **The settled tree.** The take must ride the final compiler and
   libraries. The lanes whose landings move what the census measures:
   - The cmath landing — **landed** (merged at `44e716516`): the phase rows
     re-classified Scalar no-promise, the magnitude rows' honest
     widened-below-bar state, the elementwise rows at the memory-bound
     copy multiple, the four copy rows landed.
   - The inline landing — the inliner's body-budget work (eligibility frozen
     at 40 at pass entry). Its landing changes inlining, and inlining
     changes every parity/acceleration reading. Land first.
   - `soakbud`'s budget reading — the soak leg's stale 1398 MiB peak was
     recorded as pre-existing master drift (2087.0 master / 2070.3
     cured, same kill — the memfoot merge's own wording), never silently
     re-budgeted. Soakbud's re-measured reading must land (or confirm
     the current names) so this runbook's budget names cite one measured
     history.
   - The compile-time landing — the compile-time cure **if it moves bytes**. Any
     byte-moving compiler landing after the take invalidates the take:
     the record's method note names the tree commit, and the README
     blocks render its readings. If ctime (or any other lane) lands
     bytes after the take fired, re-merge, rebuild, re-fire the take.
2. **Build first.** The harness imports `packages/compiler/dist`;
   `pnpm install --prefer-offline` then `pnpm build` on the settled
   tree. The build script wraps the memory-bounded runner itself.
3. **Engines aboard.** `wasmtime` on PATH (52.0.1 measured on this
   machine) and cargo with the `wasm32-unknown-unknown` and
   `wasm32-wasip1` targets (the Rust reference builds at take start; a
   missing toolchain records its absence and skips those arms — do not
   let that happen silently at the cut: check the record's `baselines`
   block says both engines rode).
4. **The quiet-machine law.** The whole cut day runs quiet (the `suite`
   gate demands it anyway). Scoped to this take:
   - *Needs a calm window*: the reference record's three tax shapes
     (microsecond passes — one sibling lane's burst dominates the min;
     a loaded take once read the field-path taxes 2.3x/3.6x against the
     same tree's calm parity), and the razor rows anywhere in the
     census (readings that sit at 1.10–1.13x loaded against 0.91–0.98x
     calm — the cmath lane proved the class on its own takes).
   - *May ride loaded* (ratio-form in-process, burst-bar poisoned
     rounds, min-of-rounds): the census's parity / acceleration /
     memoryBound floors, the threads triples, the consumer section, and
     the wasmtime clocked legs (clocked in-module deltas; the spawn
     never enters the reading).
   - The take has **no built-in load pre-flight** — the check is manual:
     read `loadAverageAtStart` and every `calibrationRatios` block in
     the written record (a calibration past the 1.8 burst bar names a
     poisoned round), and compare the razor rows against their calm
     claims below before accepting the take.

## 1. The command sequence

Every command below runs through the memory-bounded runner with the
registry exported. In the main checkout the canonical form is
`RHO_MEMWATCH_REGISTRY=/Users/ning/Developer/play-rho/rho/tools/.memwatch-registry`;
in a worktree, `export RHO_MEMWATCH_REGISTRY="$PWD/.memwatch-registry"`
(a worktree-local override is honored the same way —
`lab/numerics/README.md` names both shapes).

### Step 1 — the pre-state (30 seconds)

Reproduce the dry run's known red so the flip is measured, not assumed:

```
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 300 -- \
  node lab/numerics/gate.mjs --verdict lab/results/numerics-census.json
```

Expected on the pre-take record (re-measured 2027-01-01, lane
`lane-retake`, tree `032ad1d956addb7959178d1103eafda2ad09455f`):
`PROMISE rows=175 pass=134 miss=41 unmeasured=0 findings=1` — the tally
the cure lanes' splices moved (the bytes family, the four magnitude
rows and the mixed-gemm band re-taken into the committed `/1` record
flipped 7 rows to holds and re-took five of the six sign-seam broken
walls positive); the one remaining finding is the
`vector.zipMap-f64@n=4096` wasmtime kernels arm reading −147.151, the
clocked timestamp's sign seam the fresh take replaces. Earlier
readings of this step (the runbook's first writing) named
`pass=127 miss=48 findings=6` — the same pre-take record at the
earlier tree; judge today's run against today's line above, never
against the older numbers. The output opens with the freshness citation
`record-stamp date=<the committed record's take date> tree=none
head=<this tree's commit>` — `tree=none` because the committed `/1`
record predates the header's tree slot, and the release gate's verify
reds it as stale by design (green only ever reads from a fresh
record). Measured on this lane: exit 0, 0.31 s.

### Step 2 — THE take (the one command)

```
RHO_MEMWATCH_REGISTRY=<registry> python3 tools/memwatch.py run \
  --process-mib 8192 --tree-mib 12288 --timeout 21600 -- \
  node lab/numerics/numerics-run.mjs
```

No other flags. The defaults are the take: `--records
census,reference,boundary` (all three records), `--sweep
representatives` (the small/medium/tail sweep for the family
representatives), `--rounds 3`, `--wasmtime-rounds 2`, both engines,
the Rust reference where a like-for-like export exists, the consumer
section riding the census record. **Never** pass `--skip-wasmtime`,
`--skip-rust`, `--skip-boundary`, `--sweep none` or
`--skip-consumers` at the cut — each names a real absence the record
must not carry at the gate. **Never** `--out-dir` — the take writes the
committed paths (`lab/results/numerics-census.json`,
`numerics-reference.json`, `numerics-boundary.json`) and each record is
written the moment it is complete.

Budget: 8192 MiB per process / 12288 MiB per tree / 6 h wall — the
harness README's own block. Measured history behind the name: the
2026-12-29 landing take peaked 1088.7 MiB process / 1999.1 MiB tree,
wall 13.3 minutes (at `--sweep none`, 170 rows), after the default
2048 MiB name died at 2075.9 MiB on the cmath family's compiles; this
lane's dry faces measured the heaviest single face (cmath, 32 rows,
both engines, full sweep) at 1110.7 MiB process / 2070.8 MiB tree in
80 s, the reduce face (13 rows incl. its threads leg) at 512 MiB in
53 s. The fresh table is 190 rows with the sweep on top; the name
keeps the compile-class headroom (the fast suite's in-process compiles
measured 4131–6146 MiB per process on big bodies).

The take's own exit law is the first gate: **exit 0 is required.** The
take fails — after writing the record, which stays as the finding's
evidence — on `BROKEN READING` lines (any wall that is not a positive
finite number) or `UNFILED PROMISE MISSES` (a promise miss the arm
deltas classify under no catalog class). Both are findings, not
budget problems; see the failure paths.

### Step 3 — the gate's verdict

```
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 300 -- \
  node lab/numerics/gate.mjs --verdict lab/results/numerics-census.json
```

Required in the tally line: `unmeasured=0` and `findings=0`. `miss` is
the honest residual (see the expected states — single digits, each
with its filed gaps named on its own line). The output must open with
`record-stamp date=<take date> tree=<the settled tree's commit>
head=<this tree's commit>` — the record's own stamp, which the release
gate's verify holds against the judged tree's history (itself or an
ancestor; the landing commit follows the take, so ancestry is the
landing shape, and the equality form is green too). A `tree=none` or a
foreign tree here is the freshness law reding — re-fire on the settled
tree, never a stamp edit. The verdict path is the
release gate's consumption: it exits 0 whenever the record judged; the
tally is the truth and the release gate's verify reds on
`miss > 0`, `unmeasured > 0`, `findings > 0` or a stale stamp.

### Step 4 — the gate's full judge (all three records)

```
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 300 -- \
  node lab/numerics/gate.mjs --records census,reference,boundary
```

Expected: `GATE GREEN`. The judge reds on a stale contract, a broken
wall reading, an unfiled miss, a gap filing the deltas contradict, or
an unmeasured promise row — **not** on an honest gap-filed miss, which
is exactly the stated-with-its-number state. This step is what proves
the fresh `/2` records re-judge clean under the drift/coverage laws
(the committed record is `/1`; the fresh take stamps `rho-numerics/2`,
whose `no-promise` verdict the threads rows and the re-classified
phase rows carry).

### Step 5 — the README comparison blocks

```
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 300 -- \
  node lab/numerics/tables.mjs && \
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 300 -- \
  node lab/numerics/tables.mjs --check
```

The regen rewrites the four owning packages' blocks
(`packages/rho-libs/kernels/README.md`,
`packages/rho-libs/ndarray/README.md`,
`packages/rho-libs/tensors/README.md`, `packages/std/README.md`);
`--check` is the drift guard and must read green
("the 4 README comparison blocks match the record"). Dry proof: the
guard reads green against the committed record and reads DRIFT exit 1
(read-only) against any scratch subset record — the joint moves.

### Step 6 — the pendingTake retirement (rides the records' commit)

The 15 pre-dated rows — the 4 cmath copy rows
(`copyIntoC128-f64`, `copyC128-f64`, `copyIntoC64-f32`, `copyC64-f32`)
and the 11 reduction-family rows — are measured-ready rows the
committed census predates; the fresh take carries them, and the same
commit removes the marker everywhere it survives:

- `lab/numerics/table-cmath.mjs`: the builder's `pendingTake` param,
  the `...(pendingTake ? { pendingTake: true } : {})` spread and its
  comment, and the two row sites (`pendingTake: true` on the
  `copyInto`/`copy` rows).
- `lab/numerics/table-reduce.mjs`: the `pendingTake:` note field and
  its comment on the reduction rows.
- `tools/numerics.test.mjs`: the surface-guard disjunct loses its
  `|| tableRow?.pendingTake` arm (the `pendingArms` arm **stays** —
  that machinery is not retired). The retired-surface pin test itself
  stays: with the fields gone it is vacuously green, and it reds again
  if anyone reintroduces the marker on a carried row.
- `lab/numerics/README.md`: the `pendingTake` bullet under "Two
  markers keep the surface guard honest" leaves; the `pendingArms`
  bullet stays.

The red-before/green-after is proven, not assumed: the pin reads
`!record.rows[row.id]` for every `pendingTake` row — green against the
committed census, red against any fresh take that carries the rows
(this lane's scratch reduce take reds it on 11 rows). Never land the
fields' removal before the record that carries the rows: between those
states the guard reds by design.

### Step 7 — the walls-ledger row for the fresh census

`lab/walls-ledger.json`'s `numerics-census.json` row (kind
`dated-copy`) names the 2026-12-29 capture. Update the row to the
fresh facts: the note carries the new tally, peak and wall (the memwatch
tail prints both peaks; the take's own console carries the wall), and
the reason's row count moves with the table (170 rows then, 190 now).
Same treatment for the `numerics-reference.json` and
`numerics-boundary.json` rows if their notes go stale. Then:

```
python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 300 -- \
  node --test tools/walls-retake.test.mjs
```

(the ledger's coverage law — every timed record has a row, every row's
structure holds).

### Step 8 — the guard batch

```
python3 tools/memwatch.py run --process-mib 8192 --tree-mib 12288 --timeout 1800 -- \
  node --test tools/numerics.test.mjs tools/readme-tables.test.mjs tools/walls-retake.test.mjs
```

Measured on this lane against the committed records: 72 tests, 0 fail
(re-measured 2027-01-01, tree `032ad1d95…`: 13.7 s, peak 400.8 MiB
process / 685.3 MiB tree; the batch's earlier readings named 67 tests —
the pins moved with the lanes that landed them). After the take this
batch judges the fresh `/2` records: the census guard re-derives the
contract, the filings and the surface keys; the readme-tables guard
re-checks the blocks; the shipped-surface review pin holds the release
ledger's I10 row; zero failures is the landing condition. (The
`tools/release-gates.test.mjs` verdict-plant and findings/freshness-law
proofs ride the fast suite as usual; the numerical gate's own `--plant`
proof scales a row in memory and does not read the fresh record's
bytes.)

### Step 9 — the reported-only floors, restated with their fresh numbers

The floors that do not hold the cut are worked to and reported, by the
group's rule — "each other floor missed is a row stated with its
measured number in the owning package's README comparison and named as
optimization room in this file" (todo.md's 173). The committed record's
reported-only misses, restated at the take with the fresh readings:

- **mixedFraction** (floor 5, the mixed-precision gemm band,
  `kernels/mixed.*`): the f16/bf16/f8 rows read ~1.7–2.0x the same-shape
  f32 kernel's time against the 0.75/0.6 fractions, and the narrow
  integer band (gemmI8 9.8x / 14.3x, gemmI16 8.0x / 13.6x) reads an
  order above — the dequantize-to-f32 fallthrough is the class. Restate
  each row's fresh number in `@rho-libs/kernels`' README comparison
  (the regen of Step 5 writes it) and carry the class as an
  optimization-room row in todo.md.
- **storageConversion** (floor 6, the convert family,
  `kernels/convert.*ToF32`/`*To*`): the production Into forms read
  ~2.0–2.7x on V8 against the 2.0x copy band (the f16ToF32 pair the
  mission names among them), the wasmtime legs filing wrapper-chain.
  The design record holds the vectorized-conversion spellings to 1.5x —
  the band that closes the gap is the conversion arms', so the fresh
  numbers land as the optimization-room row's evidence.
- **rustBand** (floor 3, reported not held-on): `lab/kernels.fft-f64`
  reads ~2.0x of the Rust-wasm reference at both point counts and
  `ndarray/numeric.matmul-f32` reads ~2.8x at 64³ — both above the 1.5x
  band. Restate the fresh ratios beside the rows and name the two in
  the same optimization-room rows.

Every one of these stays a *reported* miss: it never reds the verdict
(the tally counts promise floors only), it appears in the README
comparison with its measured number, and each unmet one names its
optimization-room row in todo.md in the take's commit — a floor not
measured, or an unmet one with neither a number nor a row, is the
acceptance's failure, never an excuse.

### Step 10 — the ledger re-read and the shipped-surface verdict fill

1. `lab/walls-ledger.json`'s `numerics-census.json` row (the
   numerical gate's record row; kind `dated-copy`) and the
   reference/boundary rows: update to the fresh facts — the note
   carries the new tally, peak and wall, the reason's row count moves
   with the table — then `node --test tools/walls-retake.test.mjs`
   (Step 7 already ran it; re-run after the note edits).
2. `docs/RELEASE-READINESS.md` row G15 (the numerical gate): re-enter
   the status cell from the verdict's own output — the tally, the
   `record-stamp` line's tree (the take rode the settled tree; the
   landing commit follows it and the gate's freshness leg reads the
   ancestry green), the honest `miss` residual named. The row turns
   green only when the gate's verify passes whole: zero misses beyond
   the cut's honest statement, `unmeasured=0 findings=0`, a fresh
   stamp.
3. The shipped-surface review (row I10): walk the fresh `/2` records'
   surface against the design record's per-section Testable forms
   (section 18's coverage law and floor table, 19's reduction order,
   20's threads thresholds), then fill the status cell green with the
   census record's date and tree stamp named — the same stamp the
   freshness law cites. The review pin in `tools/numerics.test.mjs`
   holds the fill: it loads the committed census record, requires the
   cited tree to equal the record's own `tree` slot, and requires the
   record judge-clean (zero broken readings, zero unfiled misses) — a
   green verdict over anything else reds the guard batch.

### Step 11 — the commit

One commit carries: the three records, the four README blocks, the
pendingTake removals (Step 6's four files), the walls-ledger row, the
ledger re-read (G15), the shipped-surface verdict fill (I10) and the
optimization-room rows in todo.md (Step 9).
The guard-checked surfaces can never split from the records — a commit
of records without regenerated blocks reds `tables.mjs --check`, a
removal of the marker fields without the carrying record reds the
retired-surface pin, and a green I10 fill without its judge-clean
record reds the review pin. The ledger rows may follow as a second
commit if preferred (nothing machine-checks their notes' currency), but
one commit is cleaner. Explicit paths in the commit; message in
English; no push.

```
git add lab/results/numerics-census.json lab/results/numerics-reference.json \
  lab/results/numerics-boundary.json \
  packages/rho-libs/kernels/README.md packages/rho-libs/ndarray/README.md \
  packages/rho-libs/tensors/README.md packages/std/README.md \
  lab/numerics/table-cmath.mjs lab/numerics/table-reduce.mjs \
  tools/numerics.test.mjs lab/numerics/README.md lab/walls-ledger.json \
  docs/RELEASE-READINESS.md todo.md
git commit   # English message; the body names the take, the tally, the retirement and the verdict fill
```

`git status` must be clean of everything else afterwards — scratch
lives outside the tree (this lane used `/tmp/matrixprep-scratch/`).

## 2. The expected states

### The pre-state (what the take replaces)

Committed census (`rho-numerics/1`, dated 2026-12-29, 175 rows): 122
promise-holds, 48 promise-miss, 5 unmeasured (the threads rows under
the /1 rule), and 6 broken wall readings the /1 record predates the
sign-seam cure of. The 48 miss rows by filed classes (rows x classes;
readings in parentheses — readings count `floor:engine:size` entries,
which is where the mission's quoted wrapper-chain 61 resolves to 52 on
today's record):

| filed classes | rows (readings) |
| --- | --- |
| vectorizer-refusal + wrapper-chain | 25 (40) |
| vectorizer-refusal | 5 (26) |
| param-bound-checks + vectorizer-refusal + wrapper-chain | 5 (—) |
| field-path-access + wrapper-chain | 5 (5) |
| wrapper-chain | 4 (4) |
| param-bound-checks | 2 (6 readings incl. the pairs) |
| param-bound-checks + wrapper-chain | 1 (2) |
| field-path-access + param-bound-checks + wrapper-chain | 1 (1) |

The cmath group dominates the misses (28 rows), and the cmath lane's
re-classification has already moved the **table**: on the settled tree
the four phase rows carry no floors at all (Scalar, the measured
transcription refusal their note names), so the fresh census reads them
`no-promise`, not miss. Fresh-shape facts: **190 rows, 181 promise, 9
no-promise** (4 phase + 5 threads), 0 pendingArms.

### Which rows should flip (the cure lanes' claims, each verified by the take)

- **The sign-seam broken walls** (the 6 findings): cured at the clocked
  driver's low-word mask — the dry cmath face read every wasmtime
  scalar wall positive (~7–8 ms where the committed record reads
  −1661…−2053) and `brokenReadings` returned 0.
- **The field-path six** (`ndarray/numeric.add-f32`, `mulScalarInto-f32`,
  `sum-f64`, `addBroadcast-f32`, `addBroadcastInto-f32`,
  `ndarray/array.from-f32`): the lowering's field-path binding landed;
  the day's re-taken records read parity 0.97–1.03x. Five held in the
  dedicated re-take; `array.from-f32` (1.17x) is the wrapper-chain
  class's row — flip claim rides the ndarray wrapper fold.
- **The param-bound rows** (`ndarray/numeric.min-f32`,
  `ndarray/numeric.sort-f64`, the cmath `*Into` parity faces): the
  vectorizer's per-receiver conjunct law and the prelude's parameter
  grid landed (the grid's honest 2.28x → 1.03x, param arm 9.92 →
  3.56 ms). The sort row's own 2.7x deepening resolved to the merge
  sort's honest algorithm move (the cross-check record names it) — its
  parity verdict rides the cure + the honest number.
- **The gemm f64 pair** (`matmul-f64`, `matmulInto-f64`): the
  compound-index bounds cure + the pair-window tile landed. Dry face:
  parity **0.601x / 0.602x** (holds), acceleration **3.66x / 3.54x V8,
  6.19x / 5.88x wasmtime** (holds) — the plan's collision (an honest
  scalar twin stranding the acceleration floor) resolved by the tile
  cure, not by the bar.
- **The memory-bound near-misses** (`kernels/vector.sub-f64` 1.549x,
  `kernels/intvector.mul-i32` 1.567x): load-borne — two independent
  quiet windows read 1.035x and 1.429x. Flip on a calm take.
- **The vectorizer-refusal residuals** (the vec lane's two legality
  cures — the slice spelling's inline guard chains and the slice
  site's phase law): 20 of the 35 refusal rows already held at that
  lane's filtered census. Dry faces on the settled tree: the whole
  bytes family holds except `interleave3Into` (below); `packInto`
  holds both engines; the cmath elementwise 16 + copy 4 rows hold at
  the memory-bound copy multiple; the FFT row's honest state is the
  scalar spelling's (its lane arm measured 1.87–2.05x — landing it
  would turn the miss unfiled, so the tree keeps the scalar spelling
  and the miss files as today).
- **The cmath razors** — the flipper class: `conjugateIntoC128-f64`
  parity (1.10–1.11x loaded vs 0.91–1.08x calm), `macIntoC64-f32`
  wasmtime copy multiple (1.51x loaded vs 1.42–1.47x calm), the C128
  `*Into` parity faces generally. The quiet take owns these verdicts.

### Which floors will honestly miss (stated with their numbers, never chased)

- **The magnitude trio** (`magnitudeC128-f64`, `magnitudeIntoC64-f32`,
  `magnitudeC64-f32`): the hypot band cure shrank the SIMD-off twin
  ~200x, so the honest speedup reads 1.7–2.5x against the 2.5x bar —
  the classifier's `widened-below-bar` class files them (the dry face:
  2.29x / 2.49x+2.48x / 1.73x+2.21x, all filed, exit 0).
  `magnitudeIntoC128-f64` holds outright (2.8–3.1x).
- **`kernels/bytes.interleave3Into-byte`**: the reverse plane pair's
  gather tables read 1.9–2.4x the copy multiple after the swizzle fold
  (the deinterleave direction folds under the bar; this direction's
  filing reads `vectorizer-refusal` + `wrapper-chain` on wasmtime —
  filed, stated, exit 0).
- Whatever else the settled tree measures above a bar **and** the
  classifier files — that is the honest residual. The lead's duty is
  that each such miss keeps its number and its gaps in the record and
  the README blocks; there is no take-time cure, no re-classification,
  no bar touch.

### The acceptance line

- The take exits 0; the verdict tally reads `unmeasured=0 findings=0`
  with `miss` equal to the honest residual (expected: single digits —
  the magnitude trio, the interleave row, and any razor a loaded
  window kept; on a calm take the razors hold).
- The verdict's `record-stamp` line names the settled tree: `tree=<the
  settled tree's commit>` beside `head=<this tree's commit>` — the
  freshness law's citation, which the release gate's verify holds
  (green only from a record this tree's history carries).
- The full judge reads `GATE GREEN` over all three records regardless
  of the honest misses — the drift, filing, coverage and wall laws are
  what it judges.
- An **unmeasured** promise row fails the gate (the verdict's tally,
  the judge's coverage law, the release gate's verify): the only
  remedy is re-taking the named rows, never a filled-in number.
- An **honest miss** stays stated with its number: the release gate's
  `numerical` row reds on `miss > 0` by design
  (`verifyNumericalVerdict`) — that red is the cut's truthful
  statement, and loosening a floor is a reviewed record change that
  says why, never a take-time edit.
- Every **reported-only** floor miss (the mixed fractions, the storage
  conversions, the Rust band) appears with its fresh number in the
  owning README comparison and names its optimization-room row in
  todo.md (Step 9).
- The release ledger's **I10** verdict is filled green from the take's
  judge output — the census record's date and tree stamp named, the
  review pin holding the fill against the judge-clean record (Step
  10) — and G15's cell is re-entered from the same verdict.

## 3. The failure paths

- **A checksum divergence** (any arm, build, engine, or the Rust
  reference disagreeing): the take throws naming the config. This is
  the cross-engine bit law reding a **bug** — stop, report with the
  row and the tree, never re-run past it, never widen a tolerance.
- **`UNFILED PROMISE MISSES` at the take's exit**: a miss the arm
  deltas classify under no catalog class. Every face this lane took
  filed clean, so this is new information: keep the record (the
  evidence), report to the gap catalog's owners — the catalog grows by
  a reviewed record change, never by a take-time hand filing.
- **`BROKEN READING` at the take's exit**: the sign seam is cured
  (the clocked driver masks the wasi timestamp's low word), so a fresh
  negative or zero wall is a new harness finding. Keep the record,
  name the row/engine/size/arm, report; re-take the named rows after
  the harness finding lands.
- **A memwatch kill** (exit 137 memory, 124 wall, 125 watcher): a
  **finding** — record the row the take died on and the printed peak;
  a budget re-name follows the measured-history law (re-measure, then
  move the named ceiling in `lab/numerics/README.md`'s block and this
  runbook's Step 2, citing the measurement — the landing take's own
  2048 → 8192 re-name and the memfoot merge's recorded-drift precedent
  are the two templates). Never silently re-budget; never resume a
  killed take as if nothing happened.
- **A poisoned load window**: the razor rows flip loaded (the cmath
  lane's proof: 0.91–0.98 calm against 1.10–1.13 loaded), the
  reference taxes read multiples under bursts, and a calibration past
  the 1.8 burst bar names its round poisoned. If `loadAverageAtStart`
  or the record's calibration blocks name such a window, **re-fire the
  whole command in a quiet window** — the next take replaces the
  records on disk wholesale, so there is nothing to revert and nothing
  to hand-edit; the walls-retake law's "nothing written, re-fire
  quiet" applies to everything downstream: no README regen, no
  retirement, no commit off a poisoned take. The census floors may
  ride load by design; the verdict quality on the razors does not.
- **Master moves under the take** (a lane lands mid-sequence):
  re-merge, rebuild, restart from Step 2. The record header's `tree`
  slot names the tree commit (and the verdict's `record-stamp` line
  reads it back) — a take whose tree is not the settled tree is a
  scratch take regardless of where it wrote, and the freshness law
  reds it at the gate.
- **The Rust reference or wasmtime is absent**: the record stamps the
  absence and the arms skip. At the cut that is a failed precondition,
  not an acceptable record shape — install/repair and re-fire.

## Appendix — the dry-face proof (lane matrixprep, 2026-12-31)

All runs through `memwatch run` with the worktree-local registry;
scratch at `/tmp/matrixprep-scratch/` (deleted after the run); `git
status` clean of `lab/results/` before and after; worktree merged to
master `44e716516` mid-lane and re-proved after the merge.

- `gate.mjs --verdict` on the committed census: `PROMISE rows=175
  pass=127 miss=48 unmeasured=0 findings=6` (0.31 s, 64.5 MiB) — the
  dry run's exact line; the 6 findings are the sign-seam negative
  walls, named per row by the wall law.
- Scratch takes (exit 0 in every one, `0 unfiled findings`):
  - `--only reduce` (13 rows incl. the reduce module's two threads
    rows — one threads module, two workers, one shared
    `WebAssembly.Memory`): 53.3 s, 512.2 / 512.4 MiB.
  - `--only cmath` on the merged tree (32 rows, both engines, Rust
    reference built at start): 79.6 s, 1110.7 / 2070.8 MiB — 23
    promise-holds, 4 phase no-promise, 5 misses all filed
    (`conjugateIntoC128` parity 1.108x param-bound; the magnitude
    trio `widened-below-bar`; `macIntoC64` copy multiple 1.555x), 0
    broken readings, the four `pendingTake` copy rows measured and
    holding.
  - `--only bytes` (8 rows): 7 hold, `interleave3Into` misses its
    memoryBound at 2.42x v8 / 1.95x wasmtime (filed), `packInto` and
    `deinterleave3Into` hold — the cure claims verified.
  - `--only matmul-f64,matmulInto-f64` (Rust arm riding): parity
    0.601x / 0.602x holds, acceleration 3.66x / 3.54x v8 and 6.19x /
    5.88x wasmtime hold, `rustV8MinMs` recorded.
- Face proofs: `--records boundary` (0.53 s, 70.9 MiB — the host
  boundary's five arms at both sizes); `--only axpyShared` (11.3 s,
  337.6 MiB) and `--only matmulShared` (11.4 s, 291.2 MiB) — the
  threads triples ride; `--only vectorf32.copyInto` (4.6 s, 295.3 MiB)
  — the `copyReferences` map written and the memoryBound join read
  ratio 1.0 `copyBaseline` holds on both engines.
- Gate and guards: `gate.mjs --verdict` against the scratch reduce
  record judged clean (`rows=13 pass=13 miss=0 unmeasured=0
  findings=0`); `tables.mjs --check` green against the committed
  record, DRIFT exit 1 (read-only) against a scratch record; the
  retired-surface pin green against the committed census and red
  against the scratch reduce take (11 carried rows); the guard batch
  (`numerics` + `readme-tables` + `walls-retake`) 67 tests / 0 fail /
  9.9 s / 415.6 MiB against the committed records.
