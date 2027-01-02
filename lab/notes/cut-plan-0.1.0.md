# The 0.1.0 cut plan — ordered execution, freshly derived 2026-12-31

> **Maintainer documentation.** This note is the cut's execution plan: the
> ordered steps, the exact files each touches, and the verification command
> per step. It re-derives the state on `master` @ `479dd457a` (2026-12-31)
> and supersedes the earlier surveys where they disagree; it does not
> execute anything. Companion notes beside it: `ecode-renumber-map.md` (the
> diagnostic-code renumbering design the owner ordered — the directive
> dated 2026-12-31 supersedes the older append-only allocation note for the
> pre-publication window) and `docs-target-set.md` (the documentation set
> that exists after the cut). Every command below runs under the
> memory-bounded runner; the fast doc gates fit
> `--process-mib 2048 --tree-mib 4096 --timeout 600`, the heavier legs name
> their budget at the call site. This note is a planning note: it dies in
> the cut-day retirement wave with its class (step 7).

## 0. What the earlier surveys left that is already cured — do not redo

The 2026-12-31 documentation survey and the 2026-12-30 cut driver's step
survey (both retired with the planning-note class they seeded; their
still-open content is the list below) named work that has since landed.
Verified on `479dd457a`:

- The eight documentation-gate findings (one census, two doc-drift, five
  prose-audit) are cured: `docs/hosts.md`, `packages/runtime/README.md`
  and `tools/oir-parity.test.mjs` were re-voiced by the documentation
  audit's standing-prose batch (merge `391dcd812`, commit `50a7bfa6d`).
  The three scanners read zero findings today.
- `lab/fuzz-findings-2026-12-30.md` is deleted (commit `44fda288b`, the
  scratch layer sweep), and the two example-project READMEs are stripped —
  thirteen projects, zero READMEs, nothing read either file.
- The seven simdoff probe names lost their stale code fragment; the
  imgkit/pipeline-law probe's duplicate registration is gone; the status
  page regenerated over 1046 probes; the looptree comment and the
  diagnostics chapter's slot-history aside are re-voiced (same merge).
- `spec/internals/pipeline.md`'s landing narration is gone; the numerics
  surface record carries the neutral decision wording; the checker's
  diagnostics gained their two-face pins (`diagnostics-faces.test.ts`,
  merge `479dd457a`).

**One fresh regression the surveys predate**: the census gate reads two
findings on `479dd457a` today (verified by running it), both introduced
by the kernels-cure records landing after the last census-green read —
`packages/rho-libs/kernels/src/cmath.rho:694` (the SIMD compound the
whitelist's shape misses — the insert-lane sense beside the lawful
extract-lane one) and `lab/kernresid-merge-census.mjs:185` (the harness's
take-label string carrying the work-branch spelling). Both are one-line
re-voices; cure
them first, since every later step's baseline assumes the scanners
green. Gate: `node --test tools/census.test.mjs`.

So the survey's ordered list shrinks to what remains below.

## 1. Preconditions

1. **The working list empties first.** `todo.md` carries exactly three
   open language items (the abstraction-taxes cure, the unified numerical
   matrix take on the final tree, the structured-SSA substrate move's
   residue-free full-suite green). The numerical matrix take is the
   release's own gate row (`docs/RELEASE-READINESS.md`, the numerical
   gate); the runbook for it is `lab/notes/matrix-retake-runbook-2026-12-31.md`.
   The cut branch cuts only after those land.
2. **A quiet machine for the verdict gates.** The full-suite gate and the
   isolated-consumer gate tolerate zero named-guard skips; the 2026-12-31
   dry run (a process record since retired) read every gate green under
   load except the two quiet-machine rows — the runbook's own table
   (`docs/release-gates.md`) names each gate's budget.
3. **Baseline green** after `pnpm build`: the doc-pin batch
   (`tools/adr-optimization-ir`, `tools/release-gates.test`,
   `tools/security-policy`, `tools/roadmap`, `tools/enginematrix`),
   the generated-page pins (`tools/errors-page`, `tools/status-page`,
   `tools/capabilities`, `tools/reference-pages`), `tools/census.test.mjs`,
   `tools/prose-audit.test.mjs`, `tools/doc-drift.test.mjs`.

## 2. The step order

Each step is one commit (or one commit per file where named), gates inside
the commit. Steps 2 (renumber) and 3 (re-voice) are pre-publication work;
step 5 is the publication-moment block and must never land early; step 7
is the cut-day retirement wave.

### Step 1 — the optimizer record's residue re-voice

**Cured on the tree (found landed 2027-01-01; this row is the record of
it, not open work).** The narration this step named is gone: the line
cites below pointed at the pre-re-voice tree, and Decision 4's intro,
its step-2 wiring span and its gate paragraph, and Decision 5's oracle
bullet were re-voiced to the past-voiced history the amendments
executed (standing facts present; headings and every module citation
byte-kept, so no pin moved), with the pipeline page's diagram line
moving beside them. The Status section's residue and soak bullets now
state the cured truth: the fingerprint pins re-pointed at the
substrate's own proofs as lawful refusals (`bounds.test.ts`,
`strength.test.ts`), the size pins re-derived to 6143/5928 with the
movers named in `const-use.test.ts`'s ledger comments, the soak leg
9/9 green twice at the standing default runner name (the seal,
move-repair-gate and temp-pool-mint cure records cited), and the
trait-method tax measured on the standing reference record
(`lab/results/abstraction-taxes.json`). The step's one open choice —
mark-and-keep versus fold-forward — resolved in practice as the first
shape's spirit with the superseded clauses re-voiced past tense;
Decision 2's heading was NOT retitled, so the fold-forward unlock of
step 6's deletable faces stays closed unless the owner re-opens it.

`spec/internals/optimization-ir.md` still narrates the retired second
pipeline in operational present tense: the pre-amendment decision bodies
at `:240-259` (the gate paragraph's wiring voice), `:320-336` (the
`optPipeline` flag's contract: "default legacy", "the legacy pipeline
keeps running until the last pass has migrated"), `:347-350` (the
migration-oracle sentence), `:383`, while `:486` (the fallback
retirement's amendment) and `:600` already state the removal. The
headings are pinned verbatim by `tools/adr-optimization-ir.test.mjs`
(including "Decision 2 — MIR stays; OIR is a projection", itself the
retired law's spelling), so a heading change moves the test in the same
commit. Two lawful shapes; the owner picks one (the survey's lean is the
first):

- **Mark-and-keep**: leave the decision bodies as dated record history,
  add one forward pointer per superseded paragraph naming the amendment.
  No test edit.
- **Fold-forward**: re-voice the operational clauses to the standing fact
  (one pipeline; the recorded oracle face; the bail census as the decline
  law) and retitle Decision 2 — with the pinned heading list moved in the
  same commit.

Gates: `node --test tools/census.test.mjs`, `node --test
tools/adr-optimization-ir.test.mjs`, the compiler package's fast leg.

The same decision covers `spec/internals/numeric-surface.md`'s process
voice: the acceptance note (`:14-16`), the decision table's "Decided"
column ("owner, 2026-12-28") and the dated decisions section (`:50`,
including the "first classed non-blocking … superseded" narration). A
decision record's dates are its genre, and the survey ruled this neutral;
if the owner trims it for publication, the trim drops the dated
decision-bookkeeping lines and keeps every law sentence — no pin moves
(no test reads this page's prose).

### Step 2 — the diagnostic-code renumbering

The owner's directive (2026-12-31): 0.1.0 is the first public release, no
compatibility is owed, and the codes re-arrange into a clean contiguous
phase order. The full design — the new block layout, the complete
old-to-new table for all 95 codes, the W-code treatment, the E0203 text
re-voice, every surface that must move with fresh counts, the mechanical
recipe (a two-pass placeholder rename; a plain in-place sweep would
corrupt the shift chains) and the verification — is
`ecode-renumber-map.md` beside this note. One commit; `spec/versions.md`'s
"codes are never reused or re-numbered" sentence (`:135-136`) is amended
in that same commit and re-stated as the standing law from 0.1.0 onward.

Gates after the renumber (all in the same commit): `pnpm build`, then
`packages/compiler/test/diagnostics-{codes,law,examples,faces,near-miss,negative,quality}.test.ts`
through the compiler suite leg, `node tools/gen-errors-page.mjs` +
`node --test tools/errors-page.test.mjs`, `node --test
tools/census.test.mjs`, the site build + `packages/site/test/built-output.test.mjs`,
and the map's own grep proof (no old code anywhere live except the map).

### Step 3 — the generated-page regen pass and the docs gates

At the renumbered, re-voiced tree, in this order (each generator is
registry- or corpus-driven; the pins must stay byte-green):

1. `node tools/status-page.mjs`
2. `node tools/capabilities-page.mjs`
3. `node tools/gen-errors-page.mjs` (already run in step 2 if the
   renumber landed; idempotent here)
4. `node tools/gen-builtins-reference.mjs`
5. `node tools/gen-syntax-reference.mjs`
6. `node lab/numerics/tables.mjs` (the four package-README comparison
   blocks; `--check` is the drift guard)
7. `node tools/gen-core-surface.mjs`
8. the site build last (its build-time render consumes
   `DIAGNOSTIC_CODES` directly — `packages/site/prepare.mjs` — plus
   docs/errors.md's anchors)

Gates: `node --test tools/status-page.test.mjs tools/capabilities.test.mjs
tools/errors-page.test.mjs tools/reference-pages.test.mjs
tools/surface-census.test.mjs tools/readme-tables.test.mjs`, then the
site tests. `tools/readme.test.mjs` and `tools/doc-links.test.mjs` +
`tools/workspace-links.test.mjs` ride the same pass (every fenced block
and link still resolves).

### Step 4 — the light re-voice pass

Small, verified residuals, none pin-breaking, one commit:

- `lab/README.md:31` names the retired `perf-system/` records as
  superseded — after publication that pointer prevents a confusion no
  reader can have; fold the row to the numerics entry's own description.
  `lab/README.md:34` narrates the recorded legacy-oracle face as "pre
  flip"; re-voice to "the recorded oracle face" (the harness law and the
  advisory-ratio rule stay — they are the method).
- `packages/site/src/spec/index.html:115-116` states the allocation
  policy in the registry's voice — check it still matches the amended
  policy wording after step 2 (the "never reused" law returns; the
  sentence survives unchanged if the amendment keeps that clause, which
  the map does).
- `AGENTS.md`'s optional one-pass trim of retold measured history stays
  optional (the survey's ruling); only the basis statements must survive.

Gates: census, prose-audit, doc-drift.

### Step 5 — the publication-moment block (stamp-bound; never early)

One owner commit, or a tight series, at the stamp:

1. **SECURITY.md**: the Supported-versions section's pre-publication
   statement (`:26-29`, "rho is pre-0.1.0 … the current `master`") names
   the 0.1.0 line and its window; the owner meta-parenthetical
   (`:17-18`, "This placeholder names … once one exists") leaves.
   `tools/security-policy.test.mjs`'s `/pre-0\.1\.0/` assertion moves in
   the SAME commit — the pair law the gates table spells
   (`docs/release-gates.md:211`). Gate: `node --test
   tools/security-policy.test.mjs`.
2. **spec/versions.md**: the pre-publication state paragraph (`:8-11`)
   and the pre-release deprecation paragraph (`:133-134`) re-voice to the
   published state; the "Open owner decisions" section stays (owner
   call); the code-stability sentence amended in step 2 now reads as the
   standing law. Gate: `node --test tools/versions.test.mjs`.
3. **The E0203 re-voice**: the registry row's summary parenthetical
   ("nothing is published, so there is no compatibility window") at
   `packages/compiler/src/diagnostics.ts:430-432`, the file-header law
   sentence at `packages/compiler/src/project.ts:5-7`, the fix comment at
   `packages/compiler/src/project.ts:1504-1505`, and the law-table row at
   `spec/internals/diagnostics.md:258` — then `node
   tools/gen-errors-page.mjs` in the same commit (the generated page's
   E0203 block is the fourth face). The map's revoice text is in
   `ecode-renumber-map.md`. Gates: the errors-page pin, the compiler
   census, the faces suite.
4. **The CHANGELOG fold**: `[Unreleased]` (`CHANGELOG.md:12`, 79 bullets
   counted today) folds into the staged `[0.1.0] - <PUBLICATION-DATE>`
   section (`:178`, 89 bullets) — the date fills, a fresh empty
   `[Unreleased]` restarts beneath, `lab/notes/changelog-unreleased-sweep-parking.md`
   dies here (its parked decisions are spent; its one unanswered entry —
   the requested threads profile routing fix — is the owner's call at the
   fold). The site's changelog pins re-key in the same commit:
   `packages/site/test/site.test.mjs:4212-4287` (the two-release shape,
   the placeholder slug, the TOC chip, the two selectors). Gate: the site
   build + the changelog pin block + `node --test tools/versions.test.mjs`.

Order inside this step: the SECURITY pair and the versions pair are
independent of the fold; the E0203 revoice must precede its regen. The
whole step is one green tree at the end.

### Step 6 — the superseded measurement-record sweep

`lab/results/` records are evidence by genre and mostly stay. The fresh
reference check (grep over every consumer outside `lab/`) names exactly
two kinds of deletable rows, each deleted only with its pointers in the
same commit:

- **Superseded faces whose every inbound reference is the optimizer
  record's decision history** — `lab/results/oir-baseline-2026-12-30.json`
  (zero live consumers today), `lab/results/oir-parity-2026-12-30-pathnorm.json`,
  `lab/results/oir-parity-2026-12-30-wave.json`,
  `lab/results/oir-parity-2026-12-31-fullmatrix.json` (each cited only by
  `spec/internals/optimization-ir.md`), `lab/results/oir-nonebytes-checkout-path-2026-12-30.json`
  and `lab/results/oir-nonebytes-sourcedelta-2026-12-31.json` (the
  diagnosed-and-cured seam). Deletable only under the fold-forward choice
  of step 1 (the history that cites them is re-voiced in that commit);
  under mark-and-keep they stay, because the ADR's dated history is their
  anchor. The walls-ledger rows for any deleted record go in the same
  commit (`lab/walls-ledger.json`; the coverage law is
  `tools/walls-retake.test.mjs`).
- **Never deletable**: A/B pairs whose later cures are judged against
  them (e.g. `taxes-cure1/2-2026-12-31.json` are cited by
  `CHANGELOG.md`, `lab/numerics/README.md` and
  `packages/compiler/test/taxes-parity.test.ts`; the interweave and
  deinterleave faces ride their kernels pins). The old-face record
  beside the migrated parity face
  (`lab/results/oir-parity-2026-12-31-face-migrate-old-face.json`) is
  the preserved RED finding its GREEN record names — keep both or move
  the pair's ledger row together; the owner's "no extra files" bar does
  not reach evidence its own record cites.

Gates: `node --test tools/walls-retake.test.mjs` (the ledger coverage
law), `node --test tools/lab.test.mjs`, the ADR test.

### Step 7 — the cut-day retirement wave

One commit per file, its pointers and pins inside the commit (the
de-numbering law every earlier retirement followed):

| File | Disposition | Pointers to move in the same commit |
| --- | --- | --- |
| `docs/RELEASE-READINESS.md` | Execute the ledger's own recorded endgame (fold the final tally into the release notes, or archive in place as the ledger of record — the owner decision the ledger records) | `CONTRIBUTING.md:75,92`; `tools/doc-drift.test.mjs:135` (the maintainer-docs list) and `:31` (the header comment); `tools/census.test.mjs:97` (the skip list); `docs/release-gates.md:175` |
| `lab/notes/owner-decisions-2026-12-27.md` | Delete (its decisions are executed or folded) | `tools/census.test.mjs:102` (the skip list) |
| `lab/notes/release-prep-2026-12.md` | Delete (its stamp table is spent in step 5) | none live (its only inbound references die with the two files above — re-verified by grep) |
| `lab/notes/matrix-retake-runbook-2026-12-31.md` | Delete when the matrix take lands (precondition 1); if it already landed, delete here | none |
| this note and its two companions (`ecode-renumber-map.md`, `docs-target-set.md`) | Delete — the planning-note class retires together, each having transferred its still-open content into the executed tree (the surveys it superseded — the documentation inventory, the redesign playbook, the cut driver's step survey, the release-gate dry run, the fuzz process notes and the coverage-gap audit — left in the 2026-12-31 wave-1 cleanup) | none (grep: no live consumer cites them) |
| `lab/notes/walls-retake-2026-12-26-partial.md` | Delete only with the quiet-walls take it waits for (the ledger's quiet-machine row); if that take lands before the cut, delete in that take's commit; if not, it stays and the cut notes it | `lab/notes/owner-decisions-2026-12-27.md`'s row (dies with that file) |
| `todo.md` | Delete last, after its pointer set moves: `README.md:309` (the contributing paragraph re-points at `spec/roadmap.md` alone), `CONTRIBUTING.md:41-42` (the layout row), `tools/prose-audit.mjs:24` (the scope comment names it), `tools/census.test.mjs:26,82` (the header comments) | the five named sites |

Gates after the wave: `node --test tools/census.test.mjs`, `node --test
tools/doc-drift.test.mjs`, `node --test tools/prose-audit.test.mjs`,
`node --test tools/release-gates.test.mjs`, `node --test
tools/readme.test.mjs`, `node --test tools/roadmap.test.mjs`,
`node --test tools/doc-links.test.mjs`, the site build.

The pin-test list above re-verified today: all eight named gates exist at
those paths, and `tools/prose-audit.test.mjs` (the audit's wrapper) is
the correct name — `tools/prose-audit.mjs` is the scanner it drives.

### Step 8 — the final gate list

The release runbook's own checklist, run quiet, in order: clean-build fast
suite; `pnpm test:all`; the site gate; the probe registry unfiltered
(`RED=0` is the tally); the engine-parity sweep; the differential parity
gate; `node tools/release-gate.mjs`; `node tools/freeze-check.mjs`; plus
the byte-identity fixture row the survey's open-debt note names
(the sweep parking note's tail — verify it rides green before the batch).
The runbook's own table is the operator's cheat sheet; each gate's row
names its command and budget, and the cut runs every row for real.

## 3. Open questions for the owner

Answered since the plan was written (re-entered 2027-01-02, the parking
lane's sweep), recorded here so the fold day does not re-ask them:

- The step-1 shape: fold-forward. The optimizer record folds forward to
  the standing fact (merge `b4be76890`: Decision 2 retitled to the
  one-pipeline law, the pin test's heading list moved in the same
  commit, the numeric-surface decision's law stated without the
  classed-then-superseded bookkeeping), and the numerics record rides
  the same answer through its own supersedes chain (the final take's
  header names the landing take it replaces — no dated decision section
  is left for an owner to trim).
- Step 6's records: the deletion the old question 3 guarded has already
  executed — every record it named (`oir-baseline-2026-12-30.json`, the
  `oir-parity` 2026-12-30/31 faces, the two `oir-nonebytes` records) is
  absent from the tree; the supersession headers the re-record wave
  pinned stand in their place.
- The stamp date: staged. The changelog fold prepared
  `[0.1.0] - 2027-01-02` (merge `74b7130ed`, the site's changelog pins
  re-keyed in the same merge); the fold day stamps it or moves it once.

Still open:

1. Whether `spec/versions.md`'s semver chapter stays as the project's
   own forward policy (the survey's question — it states how future
   releases classify changes; the no-compatibility-owed law does not
   force its removal).
2. The sweep parking note's threads-profile entry — the note carries it
   as a decision request with the two options and the recommendation;
   the owner answers it at the fold, in the same commit that spends this
   note's other parked decisions.
3. The quiet-walls take (the ledger's owner-resource row): before the
   cut or after — it decides whether
   `lab/notes/walls-retake-2026-12-26-partial.md` dies in the wave. The
   stale-set machinery is wired on the quietwalls worktree (the ledger's
   currency block with its committed stale set, the re-take harness's
   currency legs beside it); the quiet window itself is that lane's to
   take, never this one's.
4. The CONTRIBUTING pack-recipe sentence (the release-prep note's gap
   6, the owner-decision ledger's second promised call): whether
   CONTRIBUTING carries the sentence naming the pack gate as the
   full-catalog verification beside the tarball recipe as the
   human-visible rehearsal. Its sibling call (the stamp file list) is
   already answered on master (`docs/release-gates.md`'s file-list
   section); this one has no home yet, so the answer lands here.
