# The documentation target set — what exists after the 0.1.0 cut

> **Maintainer documentation.** The redesigned tree's document list: one
> line per surviving document, the redundancy pairs the cut resolves,
> the four-surface layout, and every deletion that moves a pin test
> (named). Derived from the complete 130-file markdown inventory taken
> 2026-12-31 (the survey retired with the planning-note class), re-verified
> on `master` @ `479dd457a`
> (2026-12-31); the deletions re-checked by existence and grep today.
> This note dies with the planning-note class in the cut-day wave.

## 1. The layout law

One home per question, four surfaces:

- **`spec/`** — the language law and the contributor law. What the
  language is and what the compiler must do. Normative; pinned where a
  claim can be pinned.
- **`docs/`** — the shipped project's faces: the generated status,
  error and capability indexes, the gates runbook, the host and engine
  matrices, the ecosystem page. What a user or integrator consults.
- **`lab/`** — measurement: the method docs, the harnesses, the dated
  records under `lab/results/`, the standing lessons and the measurement
  recipe under `lab/notes/`. Evidence and method, never user prose.
- **`packages/*/README.md`** (+ the root `README.md`, `CONTRIBUTING.md`,
  `SECURITY.md`, `CHANGELOG.md`) — each package's own face: install,
  one working example, the generated API pages' pointer, the
  compatibility note.

The root set is five files: `README.md`, `CONTRIBUTING.md`, `SECURITY.md`,
`CHANGELOG.md`, `AGENTS.md`. `todo.md` is gone — the working list dies
with the cut (the release notes and the roadmap carry what survives).

## 2. The surviving set, one line each

### Root (5)

| File | Role |
| --- | --- |
| `README.md` | The front door: what rho is, install, one runnable block per claim; every fenced block compiled and run by its pin |
| `CONTRIBUTING.md` | Build and ownership law: the tree, the commands, where prose belongs |
| `SECURITY.md` | The reporting channel, the supported-versions law, disclosure — flipped to the published statement at the stamp |
| `CHANGELOG.md` | The release history: the stamped `[0.1.0]`, the fresh `[Unreleased]` above it |
| `AGENTS.md` | The working law for agents and contributors; its measured budgets carry their stated basis |

### `spec/` (26 — unchanged as a set)

| File | Role |
| --- | --- |
| `charter.md` | The pillars and scope law (what rho is, what hosts/targets are in principle) |
| `overview.md` | The tour (site-rendered, strict markdown subset) |
| `roadmap.md` | The stage pointers and tier rows — present-state law, no remaining-work narration |
| `versions.md` | The versioning policy: one toolchain version, the semver classification for future releases, the stability laws (codes amended once by the renumber, then stable) |
| `style.md` | The one-voice conventions and the two registers (reader prose, comments) |
| `abi.md` | The compiled module's contract (normative; conformance-tested) |
| `reference/` (11) | The language law per chapter: syntax, statements, types, generics, modules, async, atomics, realtime, formatting, builtins (generated), stdlib — every heading carried by a runnable program |
| `internals/` (9) | The contributor law: pipeline, optimization record, memory, diagnostics registry law, primitives, core-builtins, the numeric surface record, the ABI internals, the security review record |

### `docs/` (7 after the cut — one deletion)

| File | Role |
| --- | --- |
| `status.md` | GENERATED — the probe registry's verdicts, the user answer to "what is verified" |
| `errors.md` | GENERATED — the diagnostic registry's rendered page, one anchor per code |
| `capabilities.md` | GENERATED — the capability/feature surface |
| `ecosystem.md` | Packages, versions, publish shape (test-held) |
| `hosts.md` | The host embedding surface (claims multihost-tested) |
| `engine-matrix.md` | The engine/version grid (pinned cell-for-cell) |
| `release-gates.md` | The maintainer runbook: one row per gate and record, the stamp table |

`RELEASE-READINESS.md` is **deleted** in the cut-day wave — see the
resolution below.

### `lab/` (the method + evidence surface)

- `lab/README.md` — the layout table and the harness map (trimmed: the
  retired-records pointer folds into the numerics entry; the recorded
  oracle face loses its "pre flip" narration).
- The probe method docs (`lab/mem/README.md`, `lab/numerics/README.md`,
  the threads/sharedbuf/libbudget probe READMEs) — each names its
  harness and its committed record. `lab/numerics/README.md`'s
  transitional marker paragraph leaves with the numerical matrix take's
  own landing (it has a removal law of its own, not the cut's).
- `lab/notes/` after the cut (the class that survives): the standing
  lessons (`testaudit.md`), the measurement recipe
  (`wall-measurement-recipe.md`, the memory-bounded runner's cited
  history), and the design/measurement records whose levers stand
  (arena, engines, escape, fir-scheduling, lsp-retention, mem-levers,
  mem-survey, noncapturing-closures, numcure-plan, opcode-coverage,
  option-niche-design, perf-opportunities-2026-12-31, perf-survey,
  perf3-findings, rc-unswitch-sibling-homing, relaxsimd,
  std-iter-lazy, std-string-append-sites, stdalg-census, strhash-map,
  suggest-quadratic, tailcall, threads, tierbudget, toolchain-findings,
  typed-funcrefs, typed-vectors, vec, wasmopt).
- Already retired, the 2026-12-31 wave-1 cleanup: the superseded
  surveys and process notes (`docsinv-2026-12-31.md`,
  `docs-redesign-map.md`, `ready-cut-remaining.md`, `covgaps-2026-12-31.md`,
  `release-gates-dryrun-2026-12-31.md`, `fuzz-campaign-2026-12-31.md`,
  `fuzz-findings-2026-12-31.md`).
- Deleted with the cut: the remaining planning and process class
  (`owner-decisions-2026-12-27.md`, `release-prep-2026-12.md`,
  `matrix-retake-runbook-2026-12-31.md` once its take lands,
  `changelog-unreleased-sweep-parking.md` at the fold,
  `walls-retake-2026-12-26-partial.md` with its quiet take, and this
  note with its two companions).

### `packages/`, `examples/`, `demo/`, `showcase/`, `tools/`

29 package READMEs in one shape (the four numeric owners carry the
generated comparison blocks), `packages/core/SURFACE.md` (generated),
the site's README + ARCHITECTURE, the std tests' driver map, the vendored
fixture provenance note, the demo/showcase READMEs, the tree-sitter
grammar README. The example projects carry zero READMEs (stripped; the
manifest comment is the identity). `packages/realhw` stays README-less —
answered (2027-01-02, the parking lane's law walk): no law asks for one.
The package-README law (`tools/package-readmes.test.mjs`'s npm-first
catalog block) scopes exactly `tools/public-packages.mjs`'s PUBLIC
list, and realhw sits on that file's PRIVATE row beside site and vscode
(a workspace-only harness, `private: true`, never packed or published);
the census carries no README requirement; `tools/versions.test.mjs`'s
set and the release workflow's version-match list pin versions, not
READMEs. Site and vscode carry READMEs voluntarily (the marketplace
listing, the dev docs); matching them would be voluntary prose parity,
not a gap — the harness's user face is its package.json description and
the `src/index.ts` doc fence.

## 3. The redundancy pairs — resolved

1. **`docs/release-gates.md` absorbs `docs/RELEASE-READINESS.md`.** The
   two were complementary by design (runbook vs ledger), but the ledger
   is process: dated evidence cells, an owner checklist, work-branch
   narration. At the cut the ledger's final tally folds into the release
   notes (or archives as the ledger of record — the owner's recorded
   call), the gates runbook keeps the standing law, and the ledger's
   pointer set moves out in the same commit. Post-cut there is exactly
   one release document: the runbook.
2. **`spec/charter.md` vs `spec/roadmap.md`** — kept as a pair with
   disjoint jobs: the charter states the pillars and the scope law (what
   rho is); the roadmap states the staged surface and the tier rows
   (what exists now, what the tiers mean). Neither narrates work
   remaining; the no-remaining-list law is pinned. No merge.
3. **`spec/abi.md` vs `spec/internals/abi.md`** — normative vs
   contributor: the spec root file is the module contract (what a
   host must honor; conformance-tested); the internals file is the
   implementation law (how the compiler lays the module out). One
   question each; no merge.
4. **`AGENTS.md` vs `lab/notes/wall-measurement-recipe.md`** — law vs
   history: AGENTS.md states the runner rule and names its budgets; the
   recipe holds the measured history behind them. The optional trim of
   AGENTS.md's retold history stays optional; the basis statements stay.
5. **The generated pages** (`docs/status.md`, `docs/errors.md`,
   `docs/capabilities.md`, `spec/reference/builtins.md`,
   `spec/reference/syntax.md`, `packages/core/SURFACE.md`) have no
   hand-written twin anywhere — the registry/corpus is the single home
   and the pages are its render. Nothing to resolve.

## 4. Deletions that move pins — the complete flag list

Every retirement in the cut plan carries its pins in the same commit.
This is the checkable list (all verified present today):

| Deleted file | Pin tests to move in the same commit |
| --- | --- |
| `docs/RELEASE-READINESS.md` | `tools/census.test.mjs` (the skip list, `:97`); `tools/doc-drift.test.mjs` (the maintainer list at `:135`, the header comment at `:31`); `tools/release-gates.test.mjs` (the file-lockstep leg names the pair); `docs/release-gates.md:175` (the pointer); `CONTRIBUTING.md:75,92` |
| `lab/notes/owner-decisions-2026-12-27.md` | `tools/census.test.mjs:102` (the skip list) |
| `todo.md` | `tools/prose-audit.mjs` (the scope comment, `:24`); `tools/census.test.mjs` (the header comments, `:26,:82`); `README.md:309`; `CONTRIBUTING.md:41-42` |
| this note and its companion (`cut-plan-0.1.0.md`, `ecode-renumber-map.md` at the cut-day wave; the superseded surveys — the inventory, the redesign playbook, the step survey, the dry run, the coverage-gap and fuzz process notes — already left in the 2026-12-31 wave-1 cleanup) | none — grep-verified zero live consumers; the census's exempt-by-name rows do not name them |
| `CHANGELOG.md`'s `[Unreleased]` (the fold, not a deletion) | `packages/site/test/site.test.mjs:4212-4287` (the changelog shape pins re-key) |
| the superseded measurement records (conditional on the optimizer record's fold-forward choice) | `tools/walls-retake.test.mjs` (the walls-ledger coverage law — deleted records' rows go too); `tools/lab.test.mjs`; `spec/internals/optimization-ir.md`'s decision history (the citations die with the re-voice) |
| `lab/numerics/README.md`'s transitional marker paragraph + the table files' marker fields | `tools/numerics.test.mjs` (the stale-marker guard, `:391-404`) — rides the matrix take's landing, not the cut |

Pin tests that must stay green through every step and name nothing
deleted: `tools/readme.test.mjs`, `tools/roadmap.test.mjs`,
`tools/versions.test.mjs`, `tools/dependency-docs.test.mjs`,
`tools/security-policy.test.mjs` (its assertion moves once, at the
stamp), `tools/errors-page.test.mjs`, `tools/status-page.test.mjs`,
`tools/capabilities.test.mjs`, `tools/reference-pages.test.mjs`,
`tools/surface-census.test.mjs` + `tools/surface-instantiation.test.mjs`,
`tools/readme-tables.test.mjs`, `tools/enginematrix.test.mjs`,
`tools/adr-optimization-ir.test.mjs` (moves only under the
fold-forward choice), `tools/doc-links.test.mjs`,
`tools/workspace-links.test.mjs`, `tools/example-catalog.test.mjs`,
`tools/examples.test.mjs`, `tools/syntax-index.test.mjs`,
`tools/abi-conformance.test.mjs`.

## 5. What the reader sees after the cut

A visitor lands on `README.md` (claims, install, pointers), reads
`spec/overview.md` for the tour and `spec/reference/` for the law,
checks `docs/status.md` for what is verified and `docs/errors.md` for a
code, embeds through `docs/hosts.md` and the package READMEs, and
reports a bug through `SECURITY.md`. Nothing they can reach narrates the
development process: no ledgers, no planning notes, no dated evidence
cells, no retired-surface narration. The process voice lives in exactly
two lawful places: `CHANGELOG.md` (release history) and the optimizer
record's amended decision history (the ADR genre, if the owner keeps
it).
