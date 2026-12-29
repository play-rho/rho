# The 0.1.0 documentation redesign map

Planning note for the ready cut's docs redesign: redundant, outdated and
invalid reader-facing docs gone; only clean docs and comments remain; no
extra files. This note is the reader's map — what a reader meets, in the
order they meet it, what each surface answers, and what happens to it.
Deletions of harnesses, records and worktrees are the cleanup inventory's
subject (`cleanup-inventory.md` in the notes tree beside the repository,
outside the repo); this map names them only where a doc, a pointer or a
drift gate rides on them.

Taken on `master` @ `1ab3f6c84` (2026-12-29), read-only. Every claim below
grounds in a file and, where a fate turns on it, a line. The laws this map
serves, named once:

- **The register law** — `spec/style.md` §"Writing for rho's readers"
  (line 452): user documentation, normative reference, internal design
  notes are three registers; the prose audit (`tools/prose-audit.mjs`)
  enforces the user register mechanically; the glossary page is the one
  definition home for rho's own words.
- **The drift law** — `tools/doc-drift.test.mjs`: user-facing prose
  (README, docs/, package READMEs, site HTML, site copy layers) points at
  the authority instead of spelling the volatile fact; maintainer ledgers
  are exempt by their banner (`MAINTAINER_DOCS`, line 142: the two release
  documents); generated pages are exempt by their generator marker.
- **The vocabulary law** — `tools/census.test.mjs`: banned vocabulary
  reads zero over `tools/`, `spec/`, `docs/`, `lab/notes/`, `std/`,
  `packages/*/src+test` (scope at `scopeFiles()`, line ~190).
- **The README law** — AGENTS.md's "Showing the Language" section: every
  fenced rho block in the README compiles and runs
  (`tools/readme.test.mjs`); expectations live in code, never comments.
- **The publication pair** — `docs/release-gates.md` line 211: at
  publication, `SECURITY.md`'s supported-versions statement and
  `tools/security-policy.test.mjs`'s `/pre-0\.1\.0/` assertion move in the
  same commit; the pair-discipline extends to every pre-publication claim
  (§3.2 below).

This file is census-clean by construction: it names files and laws, never
a working-list item number, and it writes "the docsredesign lane" for its
own branch so the census's work-lane pattern cannot read it.

---

## 1. The reader's inventory, in meeting order

### Band A — the repository front door (what a GitHub visitor meets)

| # | Surface | Question it answers | State | Fate |
|---|---|---|---|---|
| A1 | `README.md` | What is rho, can I try it in a browser, how do I install, what does a first program and a published library look like | Clean. Every claim is pinned (`tools/readme.test.mjs`: blocks compile/run/leak, the taste section opens with the first playground example word for word, the published install is the front door, maintainer build instructions stay out, all links resolve) | **Keep as-is.** No redesign action beyond keeping its links true when other surfaces move |
| A2 | `CHANGELOG.md` | What changed between releases | The staged release body exists (`## [0.1.0] - <PUBLICATION-DATE>`, line 86) with a fresh post-fork `[Unreleased]` (line 12) carrying Added/Changed/Fixed above it | **Fold at the stamp**: `[Unreleased]`'s entries merge into `[0.1.0]`; the date fill is owner-action (the readiness ledger's row V4 records the staging decision). The site's `/changelog/` re-renders from this file at build (`prepare.mjs` line 3954) — rebuild the site after the fold |
| A3 | `CONTRIBUTING.md` | How do I build the tree, where does things live, what are the contribution and docs-ownership rules | One dead pointer: the documentation-ownership paragraph links the "generated status page" as `https://play-rho.github.io/rho/docs/status/` — no such site route exists (the built `packages/site/dist/docs/` has no `status/` directory; `packages/site/app/routes.ts` lists no status route). The real home is `docs/status.md` in the repository | **Re-point** the status link to `docs/status.md`. Otherwise keep |
| A4 | `SECURITY.md` | How do I report a vulnerability, which versions are supported | Two stale shapes: line 26 "rho is pre-0.1.0: nothing is published" (false the moment 0.1.0 publishes), and the maintainer meta-parenthetical "(This placeholder names the repository's own private channel; the owner can replace it with a direct contact once one exists.)" — narration about the page, in the page | **Re-voice at publication, paired**: the supported-versions statement names the 0.1.0 line in the same commit as `tools/security-policy.test.mjs`'s `/pre-0\.1\.0/` assertion (line 37) — the gate reds if the pair splits. The owner parenthetical leaves in the redesign commit (its content belongs in the commit message, not a user page) |
| A5 | `AGENTS.md` | The agent/contributor working law | Clean; the doc-drift basis leg holds its measured counts with their stated basis (`tools/doc-drift.test.mjs` line 264) | **Keep.** The optional measured-history trim stays the cleanup inventory's optional commit, only with the basis statement kept |
| A6 | `todo.md` | What work remains | The working list, reader-invisible by its own header law ("Nothing outside this file may cite a todo item") | **Keep.** Not a reader surface; it shrinks as items land. No redesign action |

### Band B — the website (what a docs reader meets, `play-rho.github.io/rho/`)

All pages are clean — the information architecture is new and each page
carries its pin. Fate for every row: **keep**; the notes below name only
the seams worth a decision.

| # | Page | Question it answers | Source of truth |
|---|---|---|---|
| B1 | `/` (landing) | What/why, live teaser, measured lab table | `packages/site/src/index.html`; bench rows from `lab/results/baseline.json` (a stale/missing record fails the site build) |
| B2 | `/docs/` (hub) | Where do I go — the reading path: start, guide, errors, modules, interop, publishing, cli, perf, faq, glossary; then migration, cookbook, cheatsheet, spec, style, abi, examples | `packages/site/src/docs/index.html` |
| B3 | `/docs/start/` | From an empty directory to a tested, built, JS-consumed library | hand-written, every card compiled |
| B4 | `/docs/guide/` | The language, one runnable step at a time | guide corpus (`packages/site/test/guide-corpus.test.mjs`: every card compiles, runs, leaks nothing, returns its stated result; bilingual parity) |
| B5 | `/docs/modules/` | Imports, `rho.toml`, dependencies, the npm projection | hand-written |
| B6 | `/docs/interop/` | The typed JS boundary in both directions | hand-written + the page's own generated glue and a real `vite build` probe |
| B7 | `/docs/publishing/` | The dist/ artifact set, versioning, npm publish, the hosts summary | hand-written; **seam**: the full host matrix is an outbound `github.com …/docs/hosts.md` link (`packages/site/src/assets/publishing-copy.ts` line 37) |
| B8 | `/docs/cli/` | Every command's usage, flags, exit statuses | generated from the CLI help tables (`commandManual`/`commandNames`) |
| B9 | `/docs/perf/` | Why is my module slow or large — reports, leak check, bench gate | hand-written |
| B10 | `/docs/faq/` | The surprising corners, each answered by a runnable program | hand-written |
| B11 | `/docs/glossary/` | The one definition of every rho word | `glossary-copy.ts`; named canonical by `spec/style.md` §Writing for rho's readers |
| B12 | `/docs/migration/` | Coming from TypeScript, Rust, AssemblyScript | hand-written |
| B13 | `/docs/cookbook/` | Task-shaped recipes, runnable cards | hand-written |
| B14 | `/docs/cheatsheet/` | Every construct's spelling on one page | generated from the syntax inventory and the compiler's builtin tables |
| B15 | `/docs/errors/` | Failure is Result, absence is Option; how a diagnostic reads; the full code index | generated from the diagnostic registry at build — the same registry `docs/errors.md` renders |
| B16 | `/docs/examples/` | Every `examples/` file, catalog order, run badges | generated from `examples/catalog.ts` + the files |
| B17 | `/docs/spec/` (canonical) + `/spec/` (alias) | The language tour (rendered from `spec/overview.md`), the registry table, the page's own safety contract (sentinel sentences pinned by `site.test.mjs`) | build-time renders; the renderer takes a strict markdown subset (no fences, no tables — it throws) |
| B18 | `/docs/spec/style/`, `/docs/spec/abi/` | The style guide; the compiled module's contract | build-time renders of `spec/style.md`, `spec/abi.md` |
| B19 | `/std/` + `/std/<unit>/`, `/api/` | The std reference per unit; the API reference | generated from doc comments and `rho doc`'s generators |
| B20 | `/libs/` + per-package pages | The `@rho-libs/*` references | generated from the packages' sources; package ledes generated into `libs-unit-copy.ts` |
| B21 | `/bench/` | How fast, measured | rendered from `lab/results/baseline.json` |
| B22 | `/changelog/` | What changed | rendered from `CHANGELOG.md` |
| B23 | `/playground/`, `/404` | Try it; the not-found page | hand-written |

Guard set for the whole band: `packages/site/test/site.test.mjs` (pages
and references resolve, all relative; cards verbatim; playground links
round-trip; no markdown-source links — `github.com` hrefs exempt; i18n
keys resolve in both languages; unique titles; search coverage), plus
`copy-parity`, `guide-corpus`, `std-units`, `import-spellings`,
`i18n-lookup`, `built-output`, and the browser legs.

**Seam decision (B7).** The publishing page hands the reader to raw
GitHub markdown mid-journey for the host matrix. That is lawful today
(the site test deliberately allows `github.com` hrefs) and the repo page
is the law's home. The redesign keeps the seam at 0.1.0; rendering
`docs/hosts.md` on the site is an option for later, not a gate.

### Band C — `docs/` (the eight repo files)

| # | File | Question it answers | State | Fate |
|---|---|---|---|---|
| C1 | `docs/status.md` | What is verified in this tree (the user-facing answer — its own header says so, and `docs/release-gates.md`'s header defers to it) | Generated (`tools/status-page.mjs` from the claimcheck registry); pinned by `tools/status-page.test.mjs` | **Keep, regenerate at the cut** after the last landing |
| C2 | `docs/errors.md` | What does this code mean, what is the rule, the fix, a reproducer (`rho --explain`, `rho check`, the LSP all anchor here) | Generated (`tools/gen-errors-page.mjs` from the registry; page = registry exactly, verified by `tools/errors-page.test.mjs` and the compiler's diagnostics census) | **Keep, regenerate** after the registry re-voice (§3.2c) |
| C3 | `docs/capabilities.md` | Which wasm features/host groups each std unit needs | Generated (`tools/capabilities-page.mjs`); pinned by `tools/capabilities.test.mjs` | **Keep, regenerate at the cut** |
| C4 | `docs/ecosystem.md` | What each package is, depends on, ships, and what proves it | Hand-written, test-held (`tools/versions.test.mjs`, `tools/packages.test.mjs`, `tools/publish.test.mjs` hold the tree it restates; `tools/dependency-docs.test.mjs` and `tools/roadmap.test.mjs` name it; the prose audit scans it) | **Keep**; edit only when the tree moves |
| C5 | `docs/hosts.md` | Which artifact runs on which host, with the exact commands | Hand-written; its claims are `tools/multihost.test.mjs`'s checks (the file says so at its head); scanned by the prose audit; linked from the site's publishing page | **Keep** |
| C6 | `docs/engine-matrix.md` | Which engines carry which feature tiers, the floors, the determinism law | Hand-written; `tools/enginematrix.test.mjs` pins the grid ("The grid docs/engine-matrix.md publishes is THIS grid") | **Keep** |
| C7 | `docs/release-gates.md` | What must pass before a release (the maintainer runbook, banner-exempt) | A tested doc: `tools/release-gates.test.mjs` keeps file and runner in lockstep | **Keep** — the runbook survives; it is the redesign's own gate list for releases |
| C8 | `docs/RELEASE-READINESS.md` | The owner's 0.1.0 checklist (maintainer ledger, banner-exempt) | The planned cut-day retirement; carries dated evidence cells and its own endgame instruction | **Retire at the cut** — fold the final tally into the release notes, or archive in place as the ledger-of-record (owner decision, pre-recorded in the owner-decisions ledger). Its pointer set must move in the same commit (§3.4) |

### Band D — `spec/`

Root:

| # | File | Question | State | Fate |
|---|---|---|---|---|
| D1 | `spec/charter.md` | What rho is trying to be; the pillars and normative laws | Clean | **Keep** |
| D2 | `spec/overview.md` | The language tour + the map of the specification | Clean; rendered on `/docs/spec/` (strict markdown subset) | **Keep**; respect the renderer's subset when editing |
| D3 | `spec/roadmap.md` | The working direction, what landed, what stays open | Clean; `tools/roadmap.test.mjs` pins the stage pointers, the tier rows, the no-remaining-list law | **Keep** |
| D4 | `spec/versions.md` | How the project versions packages, std, ABI | Two pre-publication lines now false at a published 0.1.0: line 8 "The pre-publication state is simple: nothing is on the npm registry yet…" and line 134 "The pre-release carries no deprecation marks: nothing is published…" | **Re-voice at publication** to the published state; the "Open owner decisions" section stays — it is the honest open list |
| D5 | `spec/style.md` | The one-voice conventions + the register law | Clean; rendered on the site | **Keep** |
| D6 | `spec/abi.md` | The compiled module's contract | Clean; rendered on the site | **Keep** |

`spec/reference/` (the language law; each `###` heading carried by one
runnable `tests/syntax/` program, `tools/syntax-index.test.mjs`):

- `types.md`, `statements.md`, `generics.md`, `modules.md`, `async.md`,
  `atomics.md`, `realtime.md`, `formatting.md`, `stdlib.md` — clean.
  **Keep.**
- `builtins.md` — generated (`tools/gen-builtins-reference.mjs` from the
  compiler's builtin tables; `tools/reference-pages.test.mjs` holds it
  fresh). **Keep, regenerate at the cut.**
- `syntax.md` — generated (`tools/gen-syntax-reference.mjs` from
  `tools/syntax-inventory.mjs`; same pin). **Keep, regenerate at the
  cut.**

`spec/internals/` (contributor-facing law — the audience line is
`spec/style.md`'s internal register and `spec/overview.md`'s status
blockquote, which names them "the contributor-facing law prose"):

| # | File | State | Fate |
|---|---|---|---|
| D7 | `spec/internals/pipeline.md` | Two landing-narration cells in the pass tables: line 120 "the pipeline's only bounds step since the flip", line 122 "…since the flip"; the step-table's evidence pointers name the `lab/results/oirgvn-round*.json` A/B records (line 78) whose writing harnesses are deletion candidates in the cleanup inventory | **Re-voice**: the two cells state the plain present fact ("the pipeline's only bounds step"); the record pointers stay valid because the records survive as history rows — verify they resolve after the harness deletions, and re-home each dead harness's method citation into its record first (the inventory's re-homing pattern), never leave a pointer whose method block only the deleted harness explained |
| D8 | `spec/internals/optimization-ir.md` | FOUR dated `## Status` sections (lines 441, 542, 600, 660) — landing narration; plus the retired `optPipeline` surface narrated as live (~lines 340, 416, 567 per the cleanup inventory's findings — the flag no longer exists) | **Re-voice by folding**: the four Status sections fold into ONE present-tense Status (one pipeline, the recorded-oracle gate, no engine axis, no legacy gate). Constraint: `tools/adr-optimization-ir.test.mjs` asserts the file "states its decisions" and carries a `## Status` heading (line 39), every cited compiler module exists (line 60), and the production pipeline's wiring matches the record (lines 120–180) — the fold is a re-voice, not a rewrite; every module citation and substrate claim must survive |
| D9 | `spec/internals/core-builtins.md` | One "until the flip" narration line (the ship story) | **Re-voice** to the shipped fact. The file's generated embedded copy stays pinned by `tools/core-builtins.test.mjs` ("the generated embedded copy is current") — keep the generated markers intact |
| D10 | `spec/internals/diagnostics.md` | The registry law + the per-code table. One registry row (E0203, line 258) carries the parenthetical "(nothing is published, so there is no compatibility window)" — the same parenthetical lives in the registry source `packages/compiler/src/diagnostics.ts` line 432 and the fix comment `packages/compiler/src/project.ts` line 1482 | **Re-voice at publication** through the registry source (§3.2c) and regenerate the table's page |
| D11 | `spec/internals/memory.md`, `primitives.md`, `abi.md` | Clean contributor law | **Keep** |
| D12 | `spec/internals/numeric-surface.md` | Already re-voiced on master ("## Decisions (2026-12-28)", line 50 — the neutral-English decisions wording) | **Keep**; nothing to do |
| D13 | `spec/internals/security-review.md` | A dated review record ("Written 2026-12 against `master`… Re-verified 2026-12-19…") | **Keep as-is** — the dates are its genre (an internal review record states when it ran); the register law keeps history in the internal notes |

### Band E — `examples/`

103 single-file programs + 13 projects under `examples/projects/`, each
single file opening with one `// title:` line. The catalog
(`examples/catalog.ts`) fixes slugs, groups and order; the site gallery
and the playground read the same files. Pins: `tools/examples.test.mjs`
(compiles, runs, leak-free, formatter-clean), `tools/example-catalog.test.mjs`,
`tools/example-tests.test.mjs` (the `tests/examples/` suites), and the
site tests that keep localized titles in step with the files. State:
clean. **Keep**; a title change is a change to the file plus its copy
entries, never to the generated title data (`example-titles-data.ts`).

### Band F — package READMEs (29 files)

15 `@play-rho/*` + 14 `@rho-libs/*`. All user-register, all one shape
(the changelog's docs bullet records the law: registry install, working
example, generated API pages, compatibility note). The four numeric
owners carry GENERATED perf-comparison blocks
(`<!-- BEGIN GENERATED: perf-comparison … lab/numerics/tables.mjs … -->`,
e.g. `packages/rho-libs/ndarray/README.md` line 925), pinned by
`tools/readme-tables.test.mjs` (`--check` mode) with the root README
required to carry none. `tools/dependency-docs.test.mjs` pins the
`rho add` story across the root README, `docs/ecosystem.md`, the std and
register READMEs and the CLI help. State: clean. **Keep**; regenerate the
generated blocks after any numerics record change; at the stamp the
compatibility notes state the published version.

### Band G — the CHANGELOG (covered in A2) and the generated-page family

Summarized here because they are one mechanical class; the full
generator/guard table is §3.5.

---

## 2. The target structure

### 2.1 The entry path

```
GitHub visitor:  README  ──"Read the documentation"──▶  /docs/ hub
                 README  ──"Try rho"──▶  /playground/
                 README  ──Changelog──▶  CHANGELOG.md
Docs reader:     /docs/ hub ──▶ start → guide → errors → modules →
                 interop → publishing → cli → perf → faq → glossary
                 (the hub's own card order; the pager reads the same path)
Then, by need:   migration · cookbook · cheatsheet · examples ·
                 /std/ · /api/ · /libs/ · /bench/ · /changelog/
Law on demand:   /docs/spec/ (tour + registry) → spec/reference/* in the
                 repo; /docs/spec/style/; /docs/spec/abi/
Maintainer:      CONTRIBUTING.md → docs/release-gates.md → docs/status.md
```

One landing (README), one hub (/docs/), one reading path (the hub's ten
cards), everything else reached from the hub or from the page that needs
it. No page answers a question another page owns.

### 2.2 One home per question

| The reader's question | The one home | Pointers that only refer |
|---|---|---|
| What is rho / why | `README.md` (+ the landing page) | everything else |
| How do I install and write my first program | `README.md` quick start → `/docs/start/` | `/docs/faq/` for the traps |
| How does the language work — learning | `/docs/guide/` | `/docs/migration/` for arrivals |
| How does the language work — precise | `spec/reference/*` (+ `spec/overview.md` tour; the site renders the tour) | `/docs/cheatsheet/` for shapes only |
| What does this std/library function do | the unit's `///` doc comments → `/std/<unit>/`, `/api/`, `/libs/*` | deep material: `spec/reference/stdlib.md` |
| What does E0207 mean | the diagnostic registry → `docs/errors.md` + `/docs/errors/` (one registry, two renders) | `rho --explain`, `rho check` anchors, LSP links |
| How do I structure a project, manage deps | `/docs/modules/` | the law: `spec/reference/modules.md`; tool view: `packages/resolver/README.md` |
| How do I cross the JS boundary | `/docs/interop/` | the contract: `spec/abi.md`; wire protocol: `packages/runtime/README.md` |
| How do I publish; where does it run | `/docs/publishing/` | matrices: `docs/hosts.md`, `docs/engine-matrix.md` |
| How fast is it | `/bench/` + the `lab/results/*.json` records | no prose ever spells a number (the drift law) |
| Is it safe / how do I report | `SECURITY.md` + `spec/internals/security-review.md` | the site's safety contract on `/docs/spec/` |
| What works today | `docs/status.md` (generated) | CHANGELOG "Known limitations" defers to it |
| What changed | `CHANGELOG.md` (+ `/changelog/`) | — |
| What packages exist | `docs/ecosystem.md` | authority: `tools/public-packages.mjs`, `tools/package-catalog.mjs` |
| Which features does a unit need | `docs/capabilities.md` (generated) | — |
| How do I cut a release | `docs/release-gates.md` (the runbook) | the readiness ledger retires at the cut |
| Which word means what | `/docs/glossary/` | the register law names it canonical |
| How do I contribute | `CONTRIBUTING.md` (+ `AGENTS.md`, `spec/style.md`) | — |
| Why is the compiler built this way | `spec/internals/*` | — |

### 2.3 The internals' audience line

`spec/internals/` is the compiler's own law — the how and why for the
person changing the compiler: the pipeline and its passes
(`pipeline.md`), the optimization IR's decisions (`optimization-ir.md`),
the memory model (`memory.md`), the registry's allocation policy
(`diagnostics.md`), the boundary's threat model (`security-review.md`),
the numeric design record (`numeric-surface.md`), the runtime
primitives' vocabulary (`primitives.md`, `core-builtins.md`), and the
module boundary's host-side law (`abi.md`). A reader who only uses rho
never needs them; `spec/overview.md`'s status block and
`spec/style.md`'s register section are the two signposts that say so.
`docs/` states user-facing facts about the artifacts (status, errors,
capabilities, hosts, engines, ecosystem, gates); the site teaches;
`lab/notes/` keeps measurement records. The redesign changes none of
these boundaries — it re-voices the landing narration out of the
internals and retires the one ledger whose job ends at the cut.

### 2.4 What the site renders vs what the repo keeps

- The site renders: `spec/overview.md`, `spec/style.md`, `spec/abi.md`,
  the diagnostic registry, the CLI help tables, the std/libs API
  surfaces, the cheatsheet (syntax inventory), the examples gallery, the
  changelog, the bench record. The repo files remain the source of
  truth; the site build fails when a premise breaks.
- The repo keeps (not rendered): `spec/reference/*` (the language law —
  read on GitHub), `spec/internals/*`, `docs/status.md`,
  `docs/capabilities.md`, `docs/errors.md`, `docs/ecosystem.md`,
  `docs/hosts.md`, `docs/engine-matrix.md`, `docs/release-gates.md`,
  `SECURITY.md`, `CONTRIBUTING.md`. The two outward seams (the
  publishing page → `docs/hosts.md`, `spec/overview.md`'s in-text file
  pointers, which render as plain code spans on the site with the
  "On this site" cards as the clickable equivalents) stay as designed.

---

## 3. The cost list

### 3.1 Death row (docs files the redesign deletes)

Five files, all retirement-planned before this map — the redesign
executes them:

1. `docs/RELEASE-READINESS.md` — retire at the cut (fold the final tally
   into the release notes, or archive in place; owner decision, already
   recorded in the owner-decisions ledger). Its census exemption and
   doc-drift listing die with it (§3.4).
2. `lab/notes/owner-decisions-2026-12-27.md` — the decision ledger;
   keep until the cut, retire at the cut; its census SKIP_FILES row is
   removed in the same commit.
3. `lab/notes/release-prep-2026-12.md` — zero inbound references after
   the cut-day pointer moves; retire at the cut.
4. `lab/notes/scaling-cadence-ci-red.md` — dated investigation record;
   retire at the cut; its census SKIP_FILES row goes with it.
5. `lab/notes/kernels.md` — the generated kernels note; its own header
   says the record carries a `supersededBy` header pointing at the
   numerics census, and the numerics consolidation landed (the
   `lab/perf-system/` deletion and the `lab/numerics/` unification are
   on master: `git log master -1 -- lab/perf-system` names the landing).
   Retire the note together with `tools/doc-drift.test.mjs`'s kernels
   leg (the `KERNELS_NOTE`/`KERNELS_RECORD`/`SOURCE_MARKER` constants,
   lines 215–217, and the freshness tests at lines 328 and 348) and the
   record's own fate per the cleanup inventory.

Everything else on the cleanup inventory's death row (16 dead harnesses,
the item-numbered harnesses, the superseded measurement records) is
measurement infrastructure, not reader documentation — this map only
requires that the deletion waves re-home method citations into surviving
records first, so no doc pointer dangles.

### 3.2 Re-voices (outdated prose cured in place)

Ordered by risk:

**(a) The publication pair — SECURITY.md.** `SECURITY.md` line 26's
pre-0.1.0 statement becomes the published statement naming the 0.1.0
line; `tools/security-policy.test.mjs` line 37's `/pre-0\.1\.0/`
assertion moves in the SAME commit (`docs/release-gates.md` line 211
documents exactly this pair; the security-policy gate reds on a split).
The owner parenthetical in the reporting section leaves in the same
commit. Gate: `node --test tools/security-policy.test.mjs`.

**(b) The versioning policy — spec/versions.md.** Lines 8 and 134 state
the pre-publication world; re-voice to the published state (0.1.0 on the
registry, the deprecation law taking effect). No test pins these lines'
content — `tools/versions.test.mjs` pins the manifest alignment, not the
prose — so the risk is silence, not a red: the re-voice lands in the
same commit as (a). Gate: the doc-drift user-scope scan still passes
(`spec/` is outside it; the gate here is the census and review).

**(c) The registry message — E0203.** The parenthetical "(nothing is
published, so there is no compatibility window)" rides four places: the
registry entry `packages/compiler/src/diagnostics.ts` line 432, the fix
comment `packages/compiler/src/project.ts` line 1482, the law table
`spec/internals/diagnostics.md` line 258, and the generated page
`docs/errors.md` line 627. Re-voice the registry entry and the comment;
regenerate `docs/errors.md` in the same commit. Gates:
`node --test tools/errors-page.test.mjs` (byte-identical regen) and
`node --test packages/compiler/dist/test/diagnostics-codes.test.js` (the
diagnostics census) — both must stay green, so the re-voice and the
regen are one commit, never two.

**(d) The landing narration — spec/internals.** The three files of
§Band D rows D7–D9: `optimization-ir.md`'s four Status sections fold
into one present-tense Status and the `optPipeline` narration leaves;
`pipeline.md`'s two "since the flip" cells state the plain fact;
`core-builtins.md`'s one "until the flip" line states the shipped fact.
No generated page reads `spec/internals/` (the site renders
overview/style/abi only), so this fold is independent of the regen
order — but the ADR test (`tools/adr-optimization-ir.test.mjs`) pins the
Status heading, the module citations and the wiring claims, so the fold
re-runs that test. Gates: census, `node --test
tools/adr-optimization-ir.test.mjs`, the compiler suite's fast leg.

**(e) The stale pointer — CONTRIBUTING.md.** The documentation-ownership
paragraph's status-page link re-points from the nonexistent site route
to `docs/status.md`. Gate: `tools/doc-drift.test.mjs` (the link's
target is a repo file — the link-check legs in the suite that walk
CONTRIBUTING's links; `tools/readme.test.mjs` only walks the README, so
verify CONTRIBUTING's links resolve by grep after the edit).

**(f) The CHANGELOG fold.** `[Unreleased]` folds into `[0.1.0]` at the
stamp; the date is owner-action. The site re-renders `/changelog/` from
the file. Gate: `pnpm --filter @play-rho/site build` + the site tests.

**(g) The census's live finding.** One banned-vocabulary hit on master
today (measured: `node --test tools/census.test.mjs` fails with exactly
one finding): `lab/vecidx-ab.mjs` line 328 carries a merged branch token
in a record citation. One-line re-voice, first commit of the sequence
(the census is the cheapest gate and everything after touches prose).
Gate: census green.

### 3.3 Folds (source → target, the sentence that survives)

1. `spec/internals/optimization-ir.md` Status ×4 → ONE present-tense
   `## Status`. The surviving sentence is the state, not the story: one
   pipeline on the structured-SSA substrate, the differential gate rides
   the recorded legacy-oracle record, no engine axis, no legacy gate.
   The narration ("blocked", "the port slice", "the cure slice", "the
   flip slice") leaves; the standing decisions keep their numbered
   sections untouched (the ADR test pins them).
2. `spec/internals/pipeline.md` narration cells → the pass-table's plain
   cells. Surviving: "`oir-bounds` … the pipeline's only bounds step"
   and "`oir-vectorize` … the pipeline's only vectorizer" — present
   tense, no era name. The oirgvn-round record pointers survive as
   record pointers (records stay; harnesses die with their methods
   re-homed into the records first).
3. `spec/internals/core-builtins.md` "until the flip" → "the surface is
   hand-written wasm" (the shipped fact, present tense).
4. `CHANGELOG.md` `[Unreleased]` → `[0.1.0]`. The entries survive;
   the section heading changes and the date fills.
5. `docs/RELEASE-READINESS.md` → the release notes (or the archived
   ledger-of-record). The final tally survives — the ticked rows with
   their dated evidence; the runbook rows do not (they live in
   `docs/release-gates.md`, which the ledger's header forbids it from
   restating, so nothing duplicates).

Count: five folds. No reader-facing document merges with another — the
structure's one-home-per-question map holds as-is; the folds are all
narration-to-fact folds inside existing homes.

### 3.4 Redirects and pointer edits

- No site route moves, so `packages/site/postprocess.mjs`'s REDIRECTS
  table gains no row. The hub, the nav, the pager and the README all
  keep their current URLs.
- `CONTRIBUTING.md`: one link re-point (§3.2e).
- `docs/RELEASE-READINESS.md`'s retirement touches, in one commit:
  `CONTRIBUTING.md`'s documentation-ownership paragraph (which names the
  ledger), `tools/doc-drift.test.mjs` `MAINTAINER_DOCS` (line 142 lists
  both ledgers), `tools/census.test.mjs`'s SKIP_FILES entry (the
  exemption comment names the ledger; the exemption can never outlive
  the record), `docs/release-gates.md`'s cross-reference, and the two
  dying lab notes that cite it.
- `lab/notes/kernels.md`'s retirement touches, in one commit:
  `tools/doc-drift.test.mjs`'s kernels legs (lines 215–217 and the two
  freshness tests) and any walls-ledger row still naming the note.

### 3.5 Generators and drift guards that must survive

| Generated surface | Generator | Data | Drift guard |
|---|---|---|---|
| `docs/status.md` | `tools/status-page.mjs` | the claimcheck registry (`tools/claim-registry.mjs`) | `tools/status-page.test.mjs`; `tools/claimcheck.test.mjs` |
| `docs/errors.md` | `tools/gen-errors-page.mjs` | `packages/compiler/src/diagnostics.ts` | `tools/errors-page.test.mjs`; the compiler census `packages/compiler/test/diagnostics-codes.test.ts` |
| `docs/capabilities.md` | `tools/capabilities-page.mjs` | the std sources via `inferSourceCapabilities` | `tools/capabilities.test.mjs` |
| `spec/reference/builtins.md` | `tools/gen-builtins-reference.mjs` | the compiler's builtin tables | `tools/reference-pages.test.mjs` |
| `spec/reference/syntax.md` | `tools/gen-syntax-reference.mjs` | `tools/syntax-inventory.mjs` | `tools/reference-pages.test.mjs`; `tools/syntax-index.test.mjs` compiles the programs |
| package README perf blocks | `lab/numerics/tables.mjs` | `lab/results/numerics-census.json` | `tools/readme-tables.test.mjs` (`--check`; the root README must carry none) |
| the site's pages | `packages/site/prepare.mjs` (+ `postprocess.mjs`) | spec trio, registry, help tables, std/libs doc comments, catalog, `baseline.json`, `CHANGELOG.md` | `packages/site/test/*` (site, copy-parity, guide-corpus, std-units, import-spellings, i18n-lookup, built-output, browser legs) |
| the std-docs examples | the doc comments themselves | — | `tools/doc-examples.test.mjs` (compile, run, leak, formatter-clean, character-exact pins) |
| README code blocks | — | — | `tools/readme.test.mjs` |
| user-prose freshness | — | — | `tools/doc-drift.test.mjs`; `tools/prose-audit.test.mjs`; `tools/census.test.mjs`; `tools/dependency-docs.test.mjs`; `tools/release-gates.test.mjs`; `tools/security-policy.test.mjs`; `tools/roadmap.test.mjs`; `tools/enginematrix.test.mjs`; `tools/adr-optimization-ir.test.mjs` |

None of these dies in the redesign. The only guard that retires is
doc-drift's kernels leg, together with the note it pins (§3.1).

### 3.6 Order of operations (every drift pin green through the sequence)

Precondition: the fleet's in-flight lanes have landed or the owner
abandoned them; `pnpm build && pnpm test` green on master. (The cleanup
inventory owns the fleet list; two of its premises have already changed
on master — the numerics consolidation landed, so the perf-system
deletions it deferred are already done — and the readiness ledger's
re-verification rows need their commands re-run at the cut regardless.)

1. **Census first.** Cure the live finding (`lab/vecidx-ab.mjs:328`).
   Gate: `node --test tools/census.test.mjs` green. Everything after
   touches prose; the census must be green before prose moves.
2. **Spec re-voice** (independent of the regens — no generator reads
   `spec/internals/`): the optimization-ir Status fold, the pipeline
   cells, the core-builtins line (§3.2d). Gates: census,
   `tools/adr-optimization-ir.test.mjs`, compiler fast leg.
3. **The publication flip**, as one commit if the stamp lands with the
   cut, otherwise as three paired commits in this order: (a) SECURITY +
   security-policy assertion; (b) spec/versions.md; (c) the E0203
   registry re-voice + `docs/errors.md` regen. Each commit's gate named
   in §3.2. Do NOT land any piece before the release actually publishes
   — the flip's claims must be true the commit they land.
4. **Deletion waves** (the cleanup inventory's commits 3–7, which this
   map's docs slice rides): dead harnesses with method re-homing first,
   then `lab/notes/kernels.md` + its doc-drift leg together. Gate after
   each wave: `node --test tools/doc-drift.test.mjs` + the walls-ledger
   validation (the ledger refuses rows whose harness is missing — re-home
   before deleting).
5. **Cut-day retirements**: `docs/RELEASE-READINESS.md` (owner decision
   executed), the owner-decisions ledger, the release-prep note, the
   scaling-cadence note — each with its census SKIP_FILES row and the
   doc-drift `MAINTAINER_DOCS` entry removed in the same commit.
   Gates: census, doc-drift, `tools/release-gates.test.mjs`.
6. **Regenerate everything generated** against the final tree, in this
   order: `node tools/status-page.mjs` → `node tools/capabilities-page.mjs`
   → `node tools/gen-errors-page.mjs` (already done in step 3c if the
   flip landed there) → `node tools/gen-builtins-reference.mjs` →
   `node tools/gen-syntax-reference.mjs` → `node lab/numerics/tables.mjs`
   → the site build last (it reads everything above: spec trio,
   registry, changelog, catalog, bench record). Gates: the regen pins
   (`reference-pages`, `errors-page`, `status-page`, `capabilities`,
   `readme-tables`), then the site tests.
7. **Final gates, in order, on the cut branch, quiet machine** (the docs
   slice the redesign is answerable for, inside the cleanup inventory's
   full gate list):
   1. `pnpm clean && pnpm build && pnpm test` — the fast suite from a
      clean dist (the stale-dist pack risk in the inventory's §5b);
      carries census, doc-drift, prose-audit, readme, readme-tables,
      reference-pages, errors-page, status-page, capabilities,
      dependency-docs, doc-examples, release-gates.test,
      security-policy, roadmap, enginematrix, adr-optimization-ir.
   2. `pnpm test:all` — adds the browser legs (the site's page test is
      the site gate's local half).
   3. The site gate: `pnpm --filter @play-rho/site build` under the
      memory runner (4096/8192 — the site build measures ~2.0–2.4 GiB),
      then the site's tests: `site.test.mjs`, `copy-parity`,
      `guide-corpus`, `std-units`, `import-spellings`, `i18n-lookup`,
      `built-output`.
   4. `node tools/claimcheck.mjs` — `RED=0` (feeds the status page's
      authority).
   5. `node tools/release-gate.mjs` — the full ordered table (its
      security-policy, metadata, sync-check and suite rows are the
      publication-pair enforcement).
   6. `node tools/freeze-check.mjs` — legs (a) and (b).
   The remaining legs of the inventory's final gate list (engine-parity
   sweep, differential parity) run unchanged; they guard code, not docs.

### 3.7 What does NOT happen

- No new documents. The one-home map (§2.2) holds with zero additions:
  every question already has its home; the redesign only removes,
  re-voices and regenerates.
- No site page is added, moved or renamed; REDIRECTS gains no row.
- No `spec/reference/` or `spec/internals/` file is deleted or merged —
  the internals keep the optimizer's law; deleting them was never on the
  table (the cleanup inventory's redundancy table says "re-voice, never
  delete").
- No generated page is hand-edited at any point in the sequence.
- The glossary, the guide corpus and the cookbook are untouched — they
  are the cleanest surfaces in the tree.

---

## 4. What the previous ready cut teaches (mined, then superseded)

The old `ready` branch carried three docs commits not on master plus the
de-numbering wave; all three cures have since landed on master by other
roads (the numeric-surface re-voice is master's `240b3060a`; the
comment and ledger cures landed through the voice sweeps), so nothing
re-applies as a diff. The patterns are the value:

1. **`a9364b132` — the owner-decision re-voice.** Chat quotes and
   decision-meeting narration became neutral "Decisions (date)" prose
   with the decisions' content byte-equivalent: the earlier word recorded
   because it was given, then superseded in the same paragraph. Adopted:
   §3.2d's Status fold keeps the decision content whole and drops only
   the narration around it.
2. **`768d036d3` — the comment cure.** A dangling work-record pointer in
   a source comment was replaced by the plain cause, in the voice of the
   sibling comments. Adopted: the E0203 comment re-voice (§3.2c) states
   the cause (no compatibility window while unpublished → the published
   state's law), never a pointer to a ledger.
3. **`cdee2d33e` — the ledger voice.** Work-lane tokens in a ledger's
   notes/reason fields revoiced to the levers and cures themselves, with
   hashes, loads, ratios and verdicts untouched, and the harness method
   strings matched to their committed records so a re-run cannot regress
   the voice. Adopted: every re-voice in §3.2 touches only the voice;
   no measured number, config shape or method changes on this lane.
4. **`1cb09a8c5` (on master) — the de-numbering wave.** Retired
   working-list numbers left tracked file names and every live pointer
   in ONE commit, because the repo's pointer-police (the walls ledger's
   record/harness existence checks, doc-drift's sha pin, the boundary
   register) make a dangling name a red. Adopted as the wave law: every
   retirement in §3 lands as one commit that carries the file, its
   pointers and its pin edits together.

The old branch's own endgame instruction stands: mine its commits for
residue at the new cut, then delete it and re-cut fresh from final
master (the cleanup inventory §6 carries the branch disposition).

---

## 5. The two riskiest steps

1. **The publication flip (§3.2a–c).** It is stamp-bound: every piece
   has a paired pin (the security-policy regex, the errors-page
   byte-identity regen, the diagnostics census), and each piece is false
   in one direction before the stamp (claiming published) and stale in
   the other after it (claiming pre-publication). The failure mode is
   not a hard red — `spec/versions.md` has no pin on those lines — so a
   missed piece ships silently. Mitigations already in the map: the
   pair-discipline is documented in `docs/release-gates.md` line 211 for
   SECURITY; this map extends the same one-commit rule to versions.md
   and the E0203 chain, and step 6's regen order puts the site build
   last so the changelog and registry renders read the final tree.
2. **The retire-and-regen interleaving (§3.6 steps 4–6).** The
   pointer-police makes every deletion a wave: deleting a file its pin
   names reds the suite (doc-drift's MAINTAINER_DOCS and kernels legs,
   the census SKIP_FILES entries, the walls-ledger harness checks), and
   regenerating before the tree settles wastes a regen and can red a
   byte-identity pin against the wrong intermediate state. Mitigation:
   one commit per wave with the pin edit inside it (the de-numbering
   wave's law), regens only at step 6 against the settled tree, and the
   gates named after every step so a red names its own wave.
