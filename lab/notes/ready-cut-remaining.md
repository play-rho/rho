# The 0.1.0 ready cut — what actually remains

> **Maintainer documentation.** This note is the cut driver's survey of the
> docs-redesign playbook (`docs-redesign-map.md`, this tree) against the tree
> as it stands, taken read-only on a worktree of `master` @ `599a69fcf` on
> 2026-12-30 (master moved to `ac3d7cb5c` mid-survey; nothing surveyed moved
> under it — re-run the named greps at the cut, never cite a cell as current
> without its date). Every classification grounds in a file and, where a fate
> turns on it, a line or a commit. The predecessor waves executed most of the
> playbook; this is the list a cut driver still owes.

The scanner state this note was written under, all run green on the survey
tree under the memory-bounded runner with the registry exported:
census 3/3, doc-drift 5/5, prose-audit 11/11 (the 19/19 trio), the doc-pin
batch 49/49 (`adr-optimization-ir`, `release-gates.test`, `security-policy`,
`roadmap`, `enginematrix`), the generated-page pins 35/35 (`errors-page`,
`reference-pages`, `status-page`, `capabilities`), `readme-tables --check`
exit 0. One gate was RED on master at survey time and is now cured on this
branch (2026-12-30): the walls-ledger coverage leg took its missing rows
(§1 step 4 below).

---

## 0. The one-paragraph state

The playbook's §3.2g census cure, §3.2d/§3.3 folds 1 and 3 (the optimizer
record's Status fold, the core-builtins ship line), the §3.2e pointer cure,
both early death-row retirements (the scaling-cadence note, the kernels note
with its drift leg), and the whole deletion-wave program (§3.6 step 4: twenty
dead harnesses, the superseded kernelcons-era record layer, the
`lab/perf-system`/`lab/numerics` duality) have all landed. What remains is:
the precondition (the working list is no longer empty — the numeric group's
three items hold the cut until the full matrix take), one two-line spec
re-voice residue, the stamp-bound publication flip, the cut-day retirements,
the regen pass, the final gates, and the git-level fleet cleanup. One live
gate red (four timing records without ledger rows) was cured on this branch
the same day — five rows now (the survey's four plus the compile-time
record the same-day master merge added), validator 20/20.

---

## 1. The step order, item by item

### Precondition — the in-flight work has landed — NOT MET

- **The working list carries three open language items** (the working list's
  own "Language" section, read 2026-12-30): the abstraction-taxes cure (the
  three measured costs, classed included, riding the substrate), the unified
  numerical performance proof and release gate (classed blocking for the
  proof and the two promise floors), and the structured-SSA substrate move
  (classed blocking). The release ledger's section 3 claim "the working list
  is **empty**" (re-read 2026-12-27 on `master` @ `6cc8817a2`) is stale —
  the three items landed on the list after that reading.
- **The substrate item is close to closed.** The move landed whole (merge
  `d0b18e78b`); its named residue cured across the follow-ups: the f32
  per-operation rounding cure and the checker pin's NaN-barrier shape
  re-record (`6a326109e`, the spec law entering in `764b05858`), the
  re-record lane's pins (`7347559ba` class), the recorded faces re-taken on
  the merged tree (`bed635400`, 2026-12-30: the byte-identity fixture's 18
  moved rows, the 1080-row differential oracle face off a green sweep, the
  whole-corpus bail census at 31,269 converted functions with zero bails,
  the perfmem occupancy records through the rebuilt harness), the
  memory-law suites alive (no recorded-death markers remain in the
  locals-ceiling, match or strength test files). What its acceptance still
  owes is the full-suite residue-free green and the matrix take riding the
  final pipeline.
- **The three taxes' cures landed** with their records: the field-path
  binding cure (`a9d6ad864` family), the generic-leaf borrow inlining
  (`660134f4e`), the bounds prelude family (the whole-window law's pins,
  `c34f84668`/`18a4f50e5`), the records `lab/results/taxes-baseline.json`,
  `taxes-cure1.json`, `taxes-cure2.json` and the parity take
  `oir-parity-2026-12-29-taxes-cure.json` re-taken on the moved pipeline
  (`76d5544e4`). The item stays open for its calibrated ratio pins, the IR
  review rows and the census gap-to-row mapping that rides the numerics
  gate.
- **The numerics system exists and has taken its landing run, not its final
  matrix.** `lab/numerics/` is the one harness/schema/gate (the README
  names the runner command and the 2026-12-29 landing take: the 170-row
  table, wall 13.3 minutes, with `--sweep none` named skips — the
  smallArray readings and the sweep-size conversion joins state their
  absence and the full sweep rides the matrix take). The release gate's
  perf-record row reads `lab/numerics/gate.mjs --verdict
  lab/results/numerics-census.json` (`tools/release-gate.mjs:243`).
- **The working list's own order section gates the sequence**: the
  substrate's last acceptance rows before the full matrix; the matrix
  measured on the final tree or it measures nothing that ships. So the cut
  waits on: matrix take on the final tree → floors judged on it → the
  README comparison blocks regenerated → the release ledger marks the
  numerical group green only from that fresh record → the items leave the
  list.

### Step 1 — census first — DONE

- The playbook's live finding (`lab/vecidx-ab.mjs:328` carrying a merged
  branch token in a record citation) is cured: the record and its harness
  name the cure commit instead of the branch (`f63cdfcf6`).
- The cleanup inventory's eight census findings (its §2a: the memwatch
  fixture branch names, two optimizer-record item citations, the
  pipeline/vec lane tokens, three test-file item citations) all read zero
  today — spot greps clean, and the census runs 3/3 green on the survey
  tree.
- Gate: `node --test tools/census.test.mjs` → 3 pass, 0 fail (2026-12-30).

### Step 2 — the spec re-voice — MOSTLY DONE, one residue

- **The optimizer record's Status fold: DONE** (`b02bd24cd`): the four
  dated Status sections folded into one standing Status (now
  `spec/internals/optimization-ir.md:451`, one `## Status` heading in the
  file); the retired-surface narration is gone — every surviving
  `optPipeline` mention either states the removal (lines 468–471, "gone
  from CompileOptions and ProjectOptions", the pins refusing each spelling)
  or lives inside the numbered decision steps' historical text, which the
  fold's constraint keeps and the ADR test pins. Gate: the ADR test green
  (49/49 batch, 2026-12-30).
- **The pipeline page's oracle-face cell and step-2 record pointers:
  DONE** (`b02bd24cd`): the cell states the re-record law in the present
  tense; the dead oirgvn-round A/B pointers in the pass table re-pointed to
  the surviving parity baseline. The two oirgvn-round records still exist
  (`lab/results/oirgvn-round1.json`, `round2.json`) and the optimizer
  record's decision step still cites them (`optimization-ir.md:251`) —
  lawful pinned history, records resolve, nothing owed.
- **core-builtins' ship line: DONE** (`b02bd24cd`): "until the flip" reads
  zero in the file; the byte-invisibility law states the shipped fact
  ("while nothing dispatches into the module"). The remaining "flip" words
  in that file are the dispatch-migration plan section (a different, still
  standing plan), not landing narration.
- **REMAINING (small, two lines)**: `spec/internals/pipeline.md:127` and
  `:129` — the two pass-table cells still read "the pipeline's only bounds
  step **since the flip**" and "the pipeline's only vectorizer **since the
  flip**". The playbook's surviving sentences drop the era name. The fold
  commit re-voiced the cells around them but left these two. Cure: delete
  the qualifier in both cells; gates: census, doc-drift, the
  pipeline-passes/pass-table pins.

### Step 3 — the publication flip — REMAINING, stamp-bound, never early

Every piece below is false if landed before the release publishes and stale
the day after if missed; `spec/versions.md` has no pin on its lines, so the
miss ships silently. Exact current lines (2026-12-30):

- **(a) The SECURITY pair.** `SECURITY.md:26–27` — "rho is pre-0.1.0:
  nothing is published, so there are no release lines to support…" —
  becomes the published statement naming the 0.1.0 line;
  `SECURITY.md:16–18` — the owner meta-parenthetical "(This placeholder
  names the repository's own private channel…)" — leaves in the same
  commit; `tools/security-policy.test.mjs:36–38` — the test name "states
  the supported-versions law: pre-0.1.0, master only" and the assertion
  `assert.match(text, /pre-0\.1\.0/, …)` move in the SAME commit. The pair
  law is `docs/release-gates.md:211`; the metadata gate reds on a split.
- **(b) The versioning policy.** `spec/versions.md:8–11` — "The
  pre-publication state is simple: nothing is on the npm registry yet…" —
  and `spec/versions.md:134–136` — "The pre-release carries no deprecation
  marks: nothing is published…" — re-voice to the published state in the
  same stamp commit as (a). The "Open owner decisions" section stays.
- **(c) The E0203 chain.** The parenthetical "(nothing is published, so
  there is no compatibility window)" rides four places today:
  `packages/compiler/src/diagnostics.ts:432` (the registry entry),
  `packages/compiler/src/project.ts:7` (the file header's law sentence) and
  `:1493–1494` (the fix comment — the playbook named line 1482; the file
  has grown), `spec/internals/diagnostics.md:258` (the law table row), and
  `docs/errors.md:627` (the generated page). Re-voice the registry entry
  and both comments, regenerate `docs/errors.md` in the same commit; the
  byte-identity regen pin and the diagnostics census must stay green.
- **(d) The changelog fold (§3.2f).** `CHANGELOG.md:12` (`## [Unreleased]`,
  carrying 57 entries from the three post-fork sweeps) folds into
  `CHANGELOG.md:134` (`## [0.1.0] - <PUBLICATION-DATE>`); the date fill is
  one sed over `CHANGELOG.md` and `packages/site/test/site.test.mjs` (the
  pins re-keyed to the placeholder by `ad08b26a0`: `releases.length === 2`
  at `:4201`, the slug pair at `:4204`, the TOC chip at `:4215`, the two
  selectors at `:4262`/`:4273`); the fresh `[Unreleased]` restarts empty
  beneath the dated section; the site re-renders `/changelog/` from the
  file — rebuild the site after the fold.
- **Supporting staleness, same day**: `docs/release-gates.md:206–208` (the
  stamp table's site-pin row) still names the pre-fork state — the pins'
  line numbers are stale (the fork and the two-release assertion already
  landed with `ad08b26a0`), and its changelog row's "may begin a fresh
  `[Unreleased]`" wording predates the staged fork. Refresh the row when
  the stamp lands so the runbook reads the tree it drives. Not
  machine-pinned; the release-gates parity test holds file↔runner, not
  prose.
- **The release ledger lacks its own supported-versions row** — the
  owner-decision ledger's §5d recommendation ("add the row at the cut — one
  line in the ledger's owner-action section") is not yet executed: the
  release ledger's version-moment section (V1–V7) has no flip row; only G6
  names the security-policy gate. Add the one-line owner-action row when
  the ledger's tally is refreshed for the cut.

### Step 4 — the deletion waves — DONE, with one new finding

The cleanup inventory's commit 3–7 program landed across the December
waves; the map's docs slice rode it:

- The sixteen dead harnesses (§1a): all gone or rebuilt alive. The six
  dead-option A/B drivers and the ten dist-path importers are deleted; the
  one survivor, `lab/perfmem-rss.mjs`, was **rebuilt for the moved
  pipeline** (`488d4ed58`: "the retired pre-flip RSS harness revives as
  lab/perfmem-rss.mjs") and is the live re-take recipe for the perfmem
  records — the inventory's delete row for it is obsolete.
- The four working-list-numbered harnesses (§1b): deleted; their records
  kept as landed evidence; `packages/rho-libs/kernels/src/convert.rho`
  (the Performance note near line 125) cites the kept record, not a
  harness — coherent.
- The superseded kernelcons/nnmig era (§1c): gone whole — `lab/perf-system`
  deleted, `tools/perfsystem.test.mjs` deleted, the nine old records and
  their eight writing harnesses deleted, the five kernels gates re-pointed
  to `lab/results/numerics-census.json` (verified: each gate's header now
  reads the census record), the release gate re-pointed to
  `lab/numerics/gate.mjs`, and `lab/notes/kernels.md` retired together with
  doc-drift's kernels leg (`7084340e7` — the note, the
  KERNELS/SOURCE_MARKER constants and both freshness tests left together;
  the walls-ledger row naming the note re-homed in the same commit).
- The flip-inherited pin residue (§1d): re-recorded (the residue lane's
  re-takes, `bed635400` and the rerecord merges); zero residue expected of
  the suite at the cut.
- **CURED (2026-12-30, the survey's finding)**: the walls-ledger coverage
  leg ran red on master — four timing records had no ledger rows:
  `lab/results/ndfin-sort-crosscheck.json` (written by the numerics
  census's own single-row pilot, `lab/numerics/numerics-run.mjs`),
  `numcure-cmath.json`, `numcure-conv.json`, `numcure-ndarray.json`
  (written by `lab/numcure-ab.mjs`, the library-cures A/B runner). The
  cure landed in the third round's pattern (`e8cdd4a6a`): four
  `ab-eras`-class rows in `lab/walls-ledger.json`, each harness string
  naming the kept driver's own one-liner, each reason stating why no
  independent re-take is scheduled — these are landed cures' both-build
  A/Bs (or, for the sort cross-check, a resolved question's own answer)
  whose re-take would re-measure committed states. The same-day master
  merge added a fifth uncovered record — `compiletime-ab-2026-12-30.json`
  (the compile-time margin's loaded-window take) — and it took an
  `absolute` row whose retake schedules the quiet-window take the margin
  law wants (`node lab/compiletime-ab.mjs --out results/walls-retake/
  compiletime-ab.json`). Gate:
  `node --test tools/walls-retake.test.mjs` → 20 pass, 0 fail (2026-12-30,
  exit 0 under the runner); the step-4 gate reads green again.

### Step 5 — the cut-day retirements — REMAINING (three files + their pins)

1. `docs/RELEASE-READINESS.md` — stands (210 lines). Execute the recorded
   disposition (owner-decision ledger §2; the playbook's C8 row): fold the
   final tally into the release notes or archive in place as the
   ledger-of-record. **Its tally is stale**: 51 rows counted 2026-12-27 on
   `master` @ `6cc8817a2`; since then the working list regained three items
  (the ledger's section 3 says empty), the numerics gate re-pointed (G15's
   command column names the retired perf-system row), and the whole
   December wave moved rows I/C — the cut-day re-verification the playbook's
   precondition already names. Its pointer set to move in the retirement
   commit (all verified present today): `CONTRIBUTING.md:75` and `:92`,
   `tools/doc-drift.test.mjs:31` (the header comment) and `:135`
   (`MAINTAINER_DOCS`), `tools/census.test.mjs:97` (the SKIP_FILES entry),
   `docs/release-gates.md:175` (the cross-reference), plus the two dying
   notes' own citations (`lab/notes/release-prep-2026-12.md:121`,
   `lab/notes/owner-decisions-2026-12-27.md:79`) which die with their
   files.
2. `lab/notes/owner-decisions-2026-12-27.md` — stands; its census
   SKIP_FILES row (`tools/census.test.mjs:102`) is removed in the same
   commit.
3. `lab/notes/release-prep-2026-12.md` — stands; inbound references today
   are only the owner-decisions ledger and the playbook (re-verified by
   grep) — clean for the cut-day delete-whole. Its stamp table (§1) is
   still the flip recipe's home until then.
4. `lab/notes/scaling-cadence-ci-red.md` — **DONE** (`f376169a6`): the
   note retired into the wall-pins header that carries its law; the
   playbook's row is executed early.
5. `lab/notes/kernels.md` — **DONE** (`7084340e7`, with the doc-drift leg).
6. Newly standing with a planned death: `lab/notes/walls-retake-2026-12-26-partial.md`
   — keep until the quiet-walls revisit (release ledger row O6) lands,
   delete in that commit (the owner-decision ledger's row). O6 is still
   owner-action: `lab/results/baseline.json` is the 2026-12-21
   churn-guarded record and the published-numbers bar is the quiet window.
7. Open owner call, small: the playbook itself (`docs-redesign-map.md`)
   and this note name no own fates — retire or archive both with the cut's
   planning-note class in the retirement commit (the census is green with
   them today; the decision only needs recording).
- Gates for the wave: census (the SKIP_FILES rows die with the files),
  doc-drift (`MAINTAINER_DOCS` loses the ledger), `release-gates.test`.

### Step 6 — regenerate everything generated — REMAINING (at the cut)

All generators and pins verified present and green on the survey tree; the
regen is a cut-day pass against the settled tree, in the playbook's order:
`status-page` → `capabilities-page` → `gen-errors-page` (rides the flip
commit if the stamp lands there) → `gen-builtins-reference` →
`gen-syntax-reference` → the numerics tables (`lab/numerics/tables.mjs` —
the map's row already names it; the perf-system generator is deleted) →
the site build last. The fleet change since the map: the kernels gates and
the perf-record row all read the numerics census now, so the regen list is
shorter than the map's — the kernels note no longer exists to regenerate.

### Step 7 — the final gates — REMAINING (cut day, quiet machine)

The playbook's ordered list stands unchanged, plus the release ledger's own
re-verification rows: G8 (`pnpm test:all`) is the ledger's one unverified
row; V7 leg (c) and G14 leg (c) are the gate runs themselves; O4/O5
(npm publish, marketplace) are the owner steps the gates stop at; O6 (the
quiet-walls re-take) gates quoting walls on `/bench` and in the release
notes; O7 records the release decisions. The suite gates re-run on the cut
branch after the precondition closes.

### §3.4 redirects — nothing owed

- The site's redirect table needs no row: no route moved or is planned to
  move (the table stands at its four rows, `packages/site/postprocess.mjs:121–126`).
- The CONTRIBUTING status-page re-point: **DONE** (`560b6d20b` — the
  documentation-ownership paragraph now links `docs/status.md` at `:85–86`).
- The B7 seam (the publishing page handing to the repository's hosts page)
  stands as designed for 0.1.0 — the link is present in both languages
  (`packages/site/src/assets/publishing-copy.ts:37` and the zh twin); the
  map records the decision to keep it; rendering it on the site is a
  post-release option, not a gate.

### §3.5 generators and guards — all survive

Every generator and guard in the map's table verified present on the
survey tree (all 22 files checked); the only planned retirement —
doc-drift's kernels leg — already retired with its note. No guard dies at
the cut beyond what step 5 removes (`MAINTAINER_DOCS`, the census rows).

### §3.7 what does not happen — still true

No new reader documents, no site route moves, no spec file deletions, no
hand-edited generated pages, the glossary/guide/cookbook untouched. The
survey found no drift from this law.

---

## 2. The git-level fleet (the cleanup inventory's §5–§7, current)

- **Worktrees: 19 → 8.** The merged-lane removals landed. Seven worktrees
  ride branches fully merged into `master` (`bce`, `covsweep`, `ctab`,
  `fuzz2`, `matprep`, `perf3`, `residue` — `git worktree list`); each is
  removable once nothing references it (their branches carry zero unique
  commits). The survey's own worktree is active and excluded.
- **Branches: 64 → 25.** Every branch carrying the work-lane branch
  spelling is fully merged (`git branch --merged master` reads 17 working
  branches besides master);
  they delete at the cleanup commit. The four placeholder branches (the
  release ledger's API-polish debt row names the class; each is zero
  commits ahead — `git rev-list --count master..<branch>` = 0) delete with
  them; the debt itself (the polish direction) is a post-release row, not
  a branch. The retired-record branch the inventory said to keep landed
  instead (its five commits merged as `a5e775d10` and the ref was deleted)
  — that keep ruling is superseded, nothing owed.
- **The old `ready` branch — REMAINING (cut day).** Present, exactly the
  three known commits ahead of master, all three cures landed on master by
  other roads (the numeric-surface re-voice is master's Decisions wording;
  the comment cures and the walls-ledger voice wave landed through the
  voice sweeps) — the mining the map §4 requires is done. Disposition:
  delete it and re-cut `ready` fresh from final master at the cut
  (the cleanup inventory's step 2).
- **Backups — keep.** The four `backup/*` branches (the two archived
  exploration lines, the scratch-tree archive, the two RC-proto archives)
  are owner-archived by standing rulings; nothing touches them at the cut.
- **Remotes — REMAINING (release-side decision).** `origin` still carries
  the two backup mirrors and two retired CI-leg branches (their names
  spell the work-lane prefix; `git branch -r` lists them); the inventory
  schedules their deletion for the release window.
- **`salvage/` (beside the repo) — REMAINING (trivial).** Four rescue
  patches now stand where the inventory saw two (`gatefix-site-note.patch`,
  `taxes-w2-tan-dirty.patch`, plus `redcompiler-vec-guards-wip.patch` and
  `soakmem-foreign-penv-perf.patch`); all four lanes are merged with zero
  unique commits — glance, confirm nothing unapplied, delete at the cut.
- **`rho-lanes/` (beside the repo) — REMAINING (superseded decision).** No
  longer the empty directory the inventory said to remove: it holds six
  scratch checkouts (two claimcheck probes, an ABI-conformance temp tree,
  three esbuild-mode temp trees). Decide keep/die at the cut; nothing in
  the repo points into it.
- **`.scratch/` in checkouts — wipe at the cut** (gitignored transient
  scratch; the survey tree carries one).
- **The stale-dist pack risk (the inventory's §5b) — REMAINING (optional
  hardening).** The gate order already answers it (`pnpm clean && pnpm
  build` first, final gate step 1); the optional prepack/clean law on the
  publish path is still an open owner call, unchanged since the inventory.

---

## 3. The map §4 lessons — adopted

All four patterns are adopted on master: the owner-decision re-voice (the
numeric surface record carries the neutral Decisions wording — the map's
D12 row records it, nothing to do), the comment cure (the E0243 seed-gate
note and the codec Performance notes cured through the voice waves), the
ledger voice (the walls-ledger voice wave landed, hashes/loads/verdicts
byte-kept), and the de-numbering wave law (every retirement in the waves
carried its file, pointers and pins in one commit — the scaling-cadence
and kernels retirements both follow it). The only §4 item not yet executed
is the ready-branch endgame itself (delete and re-cut, §2 above).

---

## 4. The cut driver's remaining list, ranked

1. **The numeric group's closure** (the working list's blocking items):
   the substrate's last acceptance rows, then the full matrix take on the
   final tree — both engines, the small/medium sweep the landing take
   named as skips, the floors judged, the README comparison blocks
   regenerated, the release ledger marked from the fresh record, the items
   leaving the list. Machine-days, and everything else in step order waits
   for the list to empty.
2. **The publication flip** (step 3): the SECURITY pair, the versions
   policy, the E0203 chain + the errors-page regen, the changelog fold +
   date fill + site rebuild — one stamp day, owner-executed, never early.
3. **The cut-day retirement wave + regen + final gates** (steps 5–7): the
   three files with their census/doc-drift pins, the regen pass, the
   ordered final gate list on a quiet machine, the ledger's tally
   re-verified first (its counts and several evidence cells are stale).
4. **The fleet cleanup + the two-cell spec residue** (§2 and step 2):
   merged-branch and worktree deletion, the placeholder branches, salvage/
   and scratch wipes, the ready re-cut, the release-side remote deletions,
   and the two "since the flip" cell edits — a half day in total. (The
   survey's fifth-ranked item — the walls-ledger rows — left the list the
   same day: five rows landed, validator 20/20, see §1 step 4.)
