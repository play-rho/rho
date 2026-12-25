# Docs redesign 2026-12 — the whole-tree audit

The 0.1.0 documentation audit this repo's cleanup wave asked for: what
exists, what overlaps, what is stale, and the target doc set for the first
release. Read-only audit — every claim below names its file and evidence
line; nothing outside `lab/notes/docs-redesign-2026-12.md` (this file) was
touched. Audience codes: **U** = user (JS/TS developer reading the product),
**N** = normative (the law the tree is held to), **I** = internal
(contributor/owner records). Dates are `git log -1 --format=%as` per file on
the audited tree (master at `400167168`, 2026-12-26).

Method: full read of `docs/` (9 files), `spec/` top level (6), spot reads of
every `spec/reference/` and `spec/internals/` chapter head plus targeted
line reads; `lab/README.md` and all 34 `lab/notes/*.md` titles; the site's
route table (`packages/site/app/routes.ts`), `ARCHITECTURE.md`, `i18n.ts`,
the docs hub fragment and the three overlap-heavy fragments
(publishing/modules/perf); `README.md`, `CHANGELOG.md`, `SECURITY.md`,
`todo.md`, `demo/README.md`; `tools/prose-audit.mjs`'s scope contract;
`tools/public-packages.mjs`'s `PUBLIC` list; backtick-path and markdown-link
checkers run over every doc surface (both resolved clean except the census
items below).

---

## 1. Inventory

Totals: 120 markdown files outside `node_modules` — `docs/` 9, `spec/` 24
(6 top-level, 7 internals, 11 reference), `lab/` 39 (34 notes + 5 READMEs),
root 5 (README, CHANGELOG, SECURITY, AGENTS, todo), `packages/` 31 (18
`@play-rho` incl. `core/SURFACE.md`, `site/ARCHITECTURE.md`,
`std/tests/fixtures/toml/PROVENANCE.md`, + 13 `@rho-libs` READMEs), demo 5,
examples/projects 2, showcase 3, tools 2. `lab/results/` holds 134 JSON
records (no prose). Plus two non-markdown surfaces: the CLI's per-command
manuals (`packages/cli/src/help.ts`, 769 lines, 17 command pages) and the
site's EN/zh copy layers (26 `src/assets/*-copy.ts` files, 4,197 lines).

### 1.1 docs/ — status, gates, errors, and the two hand-written user docs

| File | Lines | Words | Date | Audience | Purpose | Overlap set |
| --- | ---: | ---: | --- | --- | --- | --- |
| `docs/status.md` | 1451 | 2378 | 12-25 | U/I | Generated claims page — one line per claimcheck probe (`tools/status-page.mjs`, pinned by `tools/status-page.test.mjs`). Canonical "what works" list; README §Status points here (README.md:372-378). | None (it IS the canonical list). |
| `docs/errors.md` | 2820 | 24597 | 12-26 | U/N | Generated diagnostic registry page (`tools/gen-errors-page.mjs`), one anchor per code, `rho --explain` and the LSP link here. Canonical code index. | `spec/internals/diagnostics.md` holds the allocation policy (complement, not duplicate); site `/docs/errors/` renders from it. |
| `docs/release-gates.md` | 389 | 4366 | 12-26 | I | The runnable release-gate table + runbooks; parity-pinned to the runner by `tools/release-gates.test.mjs`. Canonical gate law. | `docs/RELEASE-READINESS.md` deliberately points, never restates (RELEASE-READINESS.md:5-7); AGENTS.md summarizes for contributors. |
| `docs/RELEASE-READINESS.md` | 181 | 3851 | 12-26 | I | The owner's 0.1.0 ledger (52 rows). Self-declared "a ledger, not prose". | Points at release-gates; carries its own status snapshot (see census S2 — three stale counts). Inbound refs: lab notes only. |
| `docs/engine-matrix.md` | 276 | 3507 | 12-25 | N/U | Feature tiers, probe grid, engine landscape; the charter delegates the tier law here (spec/charter.md:203-209). | Landscape floors restated in `packages/cli/src/browserslist.ts` (data, pinned); site `/bench` + `/docs/perf` render records. Carries TWO probe grids (census S7). |
| `docs/capabilities.md` | 321 | 8406 | 12-26 | U/I | Generated std-unit capability matrix (`tools/capabilities-page.mjs`, pinned by `tools/capabilities.test.mjs`). | Cross-links engine-matrix (line 293); site `/std` pages carry per-unit pages. |
| `docs/ecosystem.md` | 85 | 1866 | 12-26 | U/I | The package catalog in prose — every package's goal/deps/shape/acceptance, pinned set-equal to the catalog by `tools/packages.test.mjs`. Canonical in-repo catalog view. | `spec/versions.md` §"The standard library's packages" (stale enumeration, census S1); README §"The npm catalog" (README.md:295-317, stale count, census S4); site `/libs/` (generated user view); package READMEs. |
| `docs/libraries.md` | 206 | 1251 | 12-25 | U | Writing/publishing a rho library — the whole author story; its rho fences ARE the scaffold's emitted sources (`packages/cli/test/lib-scaffold.test.mjs:36,272`). | Site `/docs/publishing/` teaches the same story (README.md:238-240 calls publishing "the whole author story"); README §"Write a library" (144-252); `docs/hosts.md` §"The npm library package". |
| `docs/hosts.md` | 191 | 1462 | 12-25 | U | The host matrix — one source, three artifact paths (npm lib, component, WASI command), every claim a check of `tools/multihost.test.mjs` (hosts.md:9-13). | Site `/docs/publishing/` + `/docs/interop/` (hosts/publishing overlap); README §"The engines" (README.md:319-328); CHANGELOG.md:124. |

Structural note: `docs/libraries.md` and `docs/hosts.md` are **user docs
living in docs/** — `tools/prose-audit.mjs`'s scope contract names exactly
them (plus ecosystem/capabilities) as "the user docs under `docs/`"
(prose-audit.mjs:63-69), while `todo.md`'s preamble and AGENTS.md define
docs/ as "gates, status, errors". The mismatch is real but both files are
test-pinned (lib-scaffold, multihost) and prose-audited; see §4 for the
resolution (keep, as the in-repo user reference; the site is the rendered
path).

### 1.2 spec/ — the normative law

| File | Lines | Words | Date | Audience | Purpose | Overlap set |
| --- | ---: | ---: | --- | --- | --- | --- |
| `spec/charter.md` | 209 | 1953 | 12-24 | N | Positioning, pillars, behavioral laws (arithmetic, trap record, sandbox, determinism). Delegates: tiers → engine-matrix, hash order → types.md, record → abi.md. | AGENTS.md "Architecture & Scope" summarizes it for contributors (by design). |
| `spec/overview.md` | 87 | 777 | 12-25 | U/N | The tour + the map of the specification. Its "Where everything lives" index omits 4 reference chapters (census S8). | README links it as the language overview (README.md:21). |
| `spec/roadmap.md` | 464 | 4316 | 12-25 | I | The stage-by-stage plan; "no dates and no ratios live here" (roadmap.md:8-9). | `todo.md` is the working list; docs/status.md the tested claims; site `/docs/spec/` renders the spec pages. |
| `spec/style.md` | 537 | 5207 | 12-26 | N | The style guide the formatter/lints enforce, plus "Writing for rho's readers" (the prose register the audit tool enforces). | Site `/docs/spec/style/` renders it at build (ARCHITECTURE.md:34) — single source, no drift possible. |
| `spec/versions.md` | 160 | 1381 | 12-25 | N | One-version law, per-package semver, ABI pair, std packages, deprecation, open owner decisions. Carries the retired bundled-std sentence (census S1). | docs/ecosystem.md (catalog), docs/release-gates.md (mechanical checks), CHANGELOG. |
| `spec/abi.md` | 1982 | 21638 | 12-26 | N | The compiled module's contract — 10 chapters + source maps; conformance-pinned (`tools/abi-conformance.test.mjs`). Canonical boundary law. | `spec/internals/abi.md` (the host-facing restatement), docs/hosts.md, site `/docs/spec/abi/` port. |
| `spec/reference/` (11) | — | — | 12-23..12-26 | N | `syntax.md` (generated from the syntax index), `types.md` (1503), `statements.md` (769), `generics.md` (652), `modules.md` (848), `builtins.md` (1320, generated from `rho doc --builtins`), `formatting.md` (47), `stdlib.md` (420, behavioral notes behind doc comments), `async.md` (153), `atomics.md` (99), `realtime.md` (100). Every `###` heading of the four core chapters is compiled+run by `tests/syntax/` (`tools/syntax-index.test.mjs`). | Site `/docs/cheatsheet/` renders from the same syntax inventory (syntax.md header); `/std/` renders unit doc comments; `spec/reference/stdlib.md` is the deep material doc comments link to (stdlib.md:6-9). |
| `spec/internals/` (7) | — | — | 12-25 | I | `memory.md` (399), `pipeline.md` (548), `diagnostics.md` (262), `abi.md` (430), `primitives.md` (138), `core-builtins.md` (212), `security-review.md` (1407 — the standing boundary review SECURITY.md cites). | `docs/errors.md` (registry render), `packages/core/SURFACE.md` (generated surface), SECURITY.md:4-7. |

### 1.3 lab/ — the measurement records

- `lab/README.md` (503 lines, 12-25, I): the lab's layout table, the
  four-kernel + compute-track methods, the committed-record tables, the
  `walls-ledger.json` law. Canonical entry to the records.
- `lab/notes/*.md` (34 files, I): experiment/decision records — probe,
  verdict, numbers; each dated 12-19..12-26. Zero-inbound-reference set
  (basename-level grep): `comment-diet-147.md`, `funcref.md`,
  `loop-unswitching.md`, `quality-census-2026-12.md`, `strhash-map.md`,
  `testaudit.md`, `item139-acceptance-ledger.md` (7 notes nothing links;
  the rest are cited from lab/README, docs/, RELEASE-READINESS or tests).
  These are records by the repo's own law (todo.md preamble: measurements
  live under `lab/`), not stale prose — see §3 disposition.
- `lab/results/*.json` (134, I): the committed measurement records the
  release gate (`perf-record`), the site `/bench` page and the release
  gates doc read. Data, not prose; `lab/results/baseline.json` is the
  four-kernel record of record (release-gates.md:54, perf page
  perf/index.html:216-228).
- `lab/perf-walkthrough/` (10 rho programs, no README): the performance
  walkthrough's probe corpus (the walkthrough itself became the site's
  `/docs/perf` page on 2026-12-25, commit `67b6beb26`).

### 1.4 The site — the user path

Route table (`packages/site/app/routes.ts:20-52`): landing `/`,
`/changelog/`, `/playground/`, `/api/`, `/bench/`, `/spec/` (alias of
`/docs/spec/`), `/std/` + one route per std unit, `/libs/` + per-package and
per-module routes, and the docs section: `/docs/` (hub),
`/docs/start/`, `/docs/guide/`, `/docs/errors/`, `/docs/modules/`,
`/docs/migration/`, `/docs/cookbook/`, `/docs/faq/`, `/docs/cheatsheet/`,
`/docs/glossary/`, `/docs/publishing/`, `/docs/cli/`, `/docs/perf/`,
`/docs/spec/`, `/docs/spec/style/`, `/docs/spec/abi/`, `/docs/interop/`,
`/docs/examples/` — 27 static routes plus the generated per-unit and
per-library spreads (`STD_UNIT_ROUTES`/`LIBS_ROUTES`, routes.ts:2-3).
Each page = a fragment
(`src/<page>/index.html`) + a bilingual copy layer
(`src/assets/<page>-copy.ts`, EN+zh, 26 layers, 4,197 lines) + generated
data (`std-sources`, `modules.json`, api reference, changelog render,
bench tables from `lab/results/baseline.json` — ARCHITECTURE.md:31-43).
Bilingual parity is enforced at build (prepare's EN/zh key-lint fails the
build, ARCHITECTURE.md:60) and by `packages/site/test/copy-parity.test.mjs`
(RELEASE-READINESS.md:87). Redirect pages answer the moved routes
(site/README.md:6-8). The hub's 17 destinations (docs/index.html hrefs)
match the route list. Page content is the prose lane's and guide lanes'
turf — this audit records structure and pointers only.

### 1.5 Root + package READMEs and the remaining surfaces

| File | Lines | Date | Audience | Role |
| --- | ---: | --- | --- | --- |
| `README.md` | 478 | 12-26 | U | The front door: quick start, taste, library story, catalog, tarball recipe, status pointer, the site reading path (README.md:381-410). Landed lane; fences compiled by `tools/readme.test.mjs`. |
| `CHANGELOG.md` | 135 | 12-25 | U | The single curated 0.1.0 entry (Keep-a-Changelog). Rendered into the site at build. Carries two dead docs/ pointers and stale counts (census S6, S3, S9). |
| `SECURITY.md` | 54 | 12-25 | U | Reporting channel, supported versions, disclosure; gate G6 pins it. Points at the internals security review. Healthy. |
| `AGENTS.md` | 42 | 12-25 | I | Contributor rules: architecture summary, conventions, the fast-suite contract. Internal register by definition. |
| `todo.md` | 864 | 12-26 | I | The working list; self-declared "an implementation reference, nothing else" (todo.md:6-18). Items 118, 139, 146, 148, 150 remain. |
| `packages/*/README.md` (14 @play-rho) | 35-349 | 12-19..12-26 | U | Per-package front doors (landed lane); std/register/esbuild/webpack/vite each restate the std-npm law one sentence (census R1). |
| `packages/rho-libs/*/README.md` (13) | 17-86 | 12-25..12-26 | U | Per-library docs; ndarray/kernels landed 12-26. `tools/package-readmes.test.mjs` pins std's install-and-run session. |
| `packages/core/SURFACE.md` | 434 | 12-24 | I | Generated runtime-surface record (`packages/core/test/surface.test.mjs` pins it to the emitter). |
| `packages/site/README.md` | 267 | 12-25 | I | Site build/preview instructions + page enumeration; its enumeration omits 7 live routes (census S14). |
| `packages/site/ARCHITECTURE.md` | 417 | 12-25 | I | The site's contracts/budgets; suite-enforced ("the suite wins", line 21). |
| `demo/` READMEs (5), `showcase/` (3), `examples/projects/` (2) | 39-398 | 12-18..12-25 | U | Index + per-demo/per-showcase instructions; `tools/demo.test.mjs` pins the demo tree. |
| `tools/renumber-map-preview.md` | 189 | 12-25 | I | Generated preview of the pending diagnostics renumber (`tools/renumber-map.mjs`, drift-guarded). Scheduled retirement with C2. |
| `tools/tree-sitter/README.md` | — | — | I | Grammar tool note. |
| `packages/std/tests/fixtures/toml/PROVENANCE.md` | — | — | I | Fixture provenance. |
| CLI help (`packages/cli/src/help.ts`) | 769 | — | U | 17 per-command manual pages (build, check, run, watch, test, fmt, lint, doc, init, new, package, pack, sync, externs, bench, api, help) — usage, flags, examples, exit statuses; prose-audited (`tools/prose-audit.mjs:19-21,110-111`). |
| Scaffolds (`packages/cli/src/manifest.ts` scaffold fns) | — | — | U | The emitted project README/help text; prose-audited and pinned by lib-scaffold. |

---

## 2. Redundancy map — the same law in N places, and the canonical home

The repo's own rule (todo.md:10-13): spec/ holds the language law, docs/
the gates/status/errors, lab/results the measurements. Against that rule:

- **R1. The std-is-an-ordinary-npm-package law** (declare in `rho.toml` +
  `npm install` + nothing injects + an undeclared import refuses naming
  both steps). Stated in: `spec/reference/modules.md:401-412` (the
  mechanism — **canonical**), `docs/ecosystem.md:22-28` (the catalog
  consequence — canonical for the catalog view), `spec/versions.md:93-95`,
  `spec/roadmap.md:74-76`, `spec/internals/abi.md:346-349`,
  `README.md:300-304`, `CHANGELOG.md:58`, `docs/release-gates.md:48`
  (bare-prefix pack law — that one is a gate proof, not a restatement),
  and one sentence each in `packages/std/README.md:44`,
  `packages/register/README.md:58`, `packages/esbuild-plugin/README.md:95`,
  `packages/webpack-plugin/README.md:119`,
  `packages/vite-plugin/README.md:121`, plus the site's
  publishing/modules/start pages. Verdict: healthy redundancy — each
  restatement is that document's own consequence sentence. No action
  beyond census S1 (versions.md's copy is the stale one).
- **R2. The library author story** (init --lib → test → build → pack; the
  pub-export rule; standalone vs `--shared`; versioning; publishing; the
  TS/JS consumer spellings). Stated in: `docs/libraries.md` (the whole
  story; scaffold-pinned), site `/docs/publishing/` (the story the README
  names canonical for users, README.md:238-240; publishing fragment lines
  54-67 teach the same two shapes), `README.md:144-252` (the compressed
  taste), `docs/hosts.md:27-95` (the artifact-set/harness half),
  `CHANGELOG.md:113`. Verdict: three full tellings (libraries.md /
  publishing page / README). Acceptable IF the roles stay: README =
  taste + pointer, docs/libraries.md = the in-repo reference the scaffold
  test pins, site publishing = the user walkthrough. The risk is drift by
  parallel edit; the prose audit covers all three, and lib-scaffold pins
  libraries.md. Action: none structural — the roles above are the
  contract, and §4.6's fixes do not touch them.
- **R3. The engine tier law.** `docs/engine-matrix.md` canonical (the
  charter names it the home, spec/charter.md:203-209);
  `packages/cli/src/browserslist.ts` carries the floors as pinned data;
  the site renders records. Verdict: healthy. Action: the intra-file
  duplicate grid (S7) is the only fix.
- **R4. The release gates.** `docs/release-gates.md` canonical
  (runner-parity-pinned); `docs/RELEASE-READINESS.md` is deliberately a
  pointer ledger ("this file never restates them", line 6-7); AGENTS.md's
  fast-suite paragraph summarizes for contributors. Verdict: healthy.
  Action: S2's stale counts in the ledger.
- **R5. The @rho-libs catalog.** Canonical in-repo: `docs/ecosystem.md`'s
  two tables (pinned set-equal by `tools/packages.test.mjs`); canonical
  data: `tools/package-catalog.mjs`; canonical user view: site `/libs/`
  (generated). Deviant copies: `spec/versions.md:96-97` (11 names — S1),
  `CHANGELOG.md:33` (11 — S3), `README.md:311-313` (12 — S4). Action:
  shrink versions.md's enumeration to a pointer; CHANGELOG/README fixes
  belong to their lanes (V4's lane-changelog is queued; the README lane
  has landed — flag for its owner).
- **R6. The boundary value table** (i32→number, i64→bigint, string,
  struct, Option/Result). Normative: `spec/abi.md` ch 5. Examples-with-values:
  `docs/hosts.md:55-64`, `docs/libraries.md:95-100`, README, site interop
  — all sample call sites, not law. Verdict: healthy, no action.
- **R7. The style guide.** `spec/style.md` is the single source; the site
  renders it at build; the prose-audit's register is defined there.
  Verdict: healthy, no action.
- **R8. The diagnostics registry.** `docs/errors.md` is the generated
  render (canonical public index); `spec/internals/diagnostics.md` the
  allocation policy; site `/docs/errors/` renders the same registry.
  Verdict: healthy. Action: sequencing with the pending renumber (§5).
- **R9. What-works claims.** `docs/status.md` generated canonical;
  README/roadmap point. Verdict: healthy.
- **R10. The multihost/host story.** `docs/hosts.md` (harness-pinned) vs
  site publishing/interop vs `demo/interop/npm-interop/README.md` — each
  is a different proof (host matrix / user walkthrough / npm-both-ways
  demo). Verdict: healthy, keep all three.

Net: the tree's redundancy is mostly *by design and pinned*. The real
redundancy defects are three stale parallel enumerations (R5) and one
intra-file duplicate table (S7) — not a single case of "the same law
orphaned from its home".

---

## 3. Stale/invalid census

Every item names the file, the line, and the evidence that it is stale.
Ranked by severity for a 0.1.0 reader: the first four misstate shipped
reality.

- **S1. `spec/versions.md` — retired bundled-std model + stale catalog.**
  Line 111-112: "the CLI tarball embeds every unit so the bundled scope
  resolves offline". The current law is the opposite — "the tarball
  carries no library trees; `std` and the `@rho-libs/*` packages install
  with npm like any dependency" (`docs/ecosystem.md:37`,
  `docs/release-gates.md:48`; the removed `stdRoot` spelling is refused by
  the plugins, `packages/vite-plugin/test/plugin.test.mjs:857-859`). The
  sentence survives the 2026-12-24 repositioning (`f37aeaf30` touched this
  file that day). Lines 96-97: the `@rho-libs/*` enumeration names 11
  packages — `kernels` and `ndarray` are missing; both landed on master
  2026-12-26 (`2732ebdf4`; `ls packages/rho-libs` = 13 entries;
  `tools/public-packages.mjs:25-50` lists 13 `rho-libs/*`).
- **S2. `docs/RELEASE-READINESS.md` — the ledger's counts and item rows
  lag the tree.** Line 38 (V2) and line 62 (G9): "the 23 public packages"
  — `tools/public-packages.mjs:25-50` defines **25**; `docs/release-gates.md:48,152,258`
  says twenty-five. Line 141 (O4): "the twelve `@rho-libs/*` packages" and
  "publishes the 24 packages" — thirteen and 25. Lines 90-91 (I8/I9):
  "Nothing yet exists: no `packages/rho-libs/kernels`" / "Nothing exists"
  — both landed 2026-12-26 (`2732ebdf4`), the day of this file's last
  edit (`fe08b7434`); the rows' evidence commands (`ls packages/rho-libs/`)
  now answer contrary to the status text. The ledger is the owner's
  release checklist; a wrong count in O4 would publish a wrong scope.
- **S3. `CHANGELOG.md` — stale catalog counts.** Lines 33 and 58: "eleven
  opt-in `@rho-libs/*` packages" with 11 names (no kernels, no ndarray);
  line 111: "the eleven `@rho-libs/*` libraries". On-disk: 13. (The
  changelog lane is queued per RELEASE-READINESS V4 — sequence the fix
  after it merges.)
- **S4. `README.md` — catalog list one package short.** Lines 311-313 name
  12 `@rho-libs/*` (includes `kernels`, missing `ndarray`). The README
  lane has landed; flag to its owner (the prose audit does not check
  catalog completeness — `tools/prose-audit.mjs` checks vocabulary, not
  lists).
- **S5. `docs/release-gates.md` — self-inconsistent pack enumeration.**
  Line 48 names 24 public packages and omits `resolver`; line 266 names
  it; `tools/public-packages.mjs:27` lists it third. Head count
  ("twenty-five", line 48) is right; the enumeration inside the same cell
  is one short.
- **S6. `CHANGELOG.md` — two dead docs/ pointers.** Line 124 cites
  `docs/perf-walkthrough.md` and `docs/glossary.md`. Both deleted
  2026-12-25: the walkthrough became the site's performance page
  (`67b6beb26`), the glossary folded into the site's canonical page
  (`32b289d5b`, "the docs copy folds in and leaves"). No `docs/*.md` by
  either name exists. A 0.1.0 reader following the changelog's
  documentation-hub entry hits missing files.
- **S7. `docs/engine-matrix.md` — two probe grids, contradicting cells.**
  Lines 65-69 and 80-85 are two tables of the same engines; both last
  touched in one commit (`07552830d`, 12-23). The Chrome threads cell
  disagrees with itself: line 69 says the whole tier runs page-side
  "the recorded legs run it (`counter=2000` exact, two workers)" while
  line 84 says "the browser pool story — cross-origin isolation headers —
  is the threads phase plan's, not landed" (the pool exists and its fix
  landed: `packages/runtime/src/pool.ts:325`, `f1854157a` 12-24). Also
  line 85's Firefox row lists `exception-handling` `yes` without
  qualification, while the row's own checklist says exception-handling
  "has no probe in that row's script"
  (`lab/notes/engine-matrix-composite-checklist.md:124-130`).
- **S8. `spec/overview.md` — the specification map is missing 4 of its 11
  reference chapters.** Lines 70-88 list reference/: syntax, types,
  statements, generics, modules, builtins, formatting — `async.md`,
  `atomics.md`, `realtime.md`, `stdlib.md` (all landed by 12-25) are
  absent, and nothing else in the file names them (grep: zero hits).
- **S9. `CHANGELOG.md` — a line count that already drifted.** Line 126:
  "the README is the landing page … (353 lines, down from 1,379)". The
  README is 478 lines (`wc -l`). The repo's own rule (AGENTS.md: "keep
  test counts out of prose; they go stale") generalizes to line counts.
- **S10. `lab/notes/relaxsimd.md` — dead path in a record.** Line 116:
  `packages/std/simd.rho` — the unit lives at `packages/std/src/simd.rho`
  (std's layout is `rho.toml` + `src/`). Historical record; fix is a
  one-word pointer correction or an archival note.
- **S11. `lab/notes/mem-survey.md` — references to the retired scratch
  tree.** Lines 7-13 cite `lab/scratch/memabi.mjs`, `memsurvey.mjs`,
  `memscale.mjs`; `lab/scratch/` does not exist (the scratch tree is
  archived at `backup/lab-scratch-2026-12`, AGENTS.md). The house pattern
  for citing the archive exists next door
  (`lab/notes/fir-scheduling.md:252-260` cites
  `backup/lab-scratch-2026-12:lab/scratch/perf8/...`).
- **S12. Zero-reference lab notes.** Seven notes nothing links (list in
  §1.3). By the repo's law these are records, not stale prose;
  `docs/RELEASE-READINESS.md` C5 (line 132) already schedules a
  zero-reference sweep on lane-notesdiet. Disposition: hand this exact
  list to that lane's criteria; do not delete here. Two of the seven are
  explicitly load-bearing history: `quality-census-2026-12.md` (the
  hardening pass's ranked findings) and `item139-acceptance-ledger.md`
  (the item-139 audit record) — recommend keeping both regardless.
- **S13. Scheduled retirements (not defects today).** The renumber trio
  (`tools/renumber-map.json`, `tools/renumber-map-preview.md`,
  `lab/notes/renumber-plan.md`) retires when C2 applies the renumber
  (renumber-plan.md:303: "RELEASE-READINESS's C2 row retires with them");
  `docs/RELEASE-READINESS.md` itself becomes history at the cut (§4
  disposition, owner-action).
- **S14. `packages/site/README.md` — stale page enumeration.** Lines 3-8
  list the site's pages but omit seven live routes: `/docs/start/`,
  `/docs/errors/`, `/docs/modules/`, `/docs/glossary/`,
  `/docs/publishing/`, `/docs/cli/`, `/docs/spec/abi/` (route table
  `app/routes.ts:20-41`). Internal doc; a one-paragraph refresh.

Checked and found CLEAN (worth recording so nobody re-audits them): all
markdown `]()` links in docs/, spec/, lab/, READMEs resolve (the only
non-resolving spans are code-array false positives like `xs[0](...)`);
generated pages are pinned fresh (`tools/status-page.test.mjs`,
`tools/errors-page.test.mjs`, `tools/capabilities.test.mjs`,
`tools/release-gates.test.mjs`); no pre-139 manifest spellings (`stdRoot`,
`stdRoot`-style injection) survive in any doc; no retired error numbers
appear in prose (the E03xx block is still unallocated in the registry —
the renumber has not been applied, so every prose code citation is
consistent with today's registry); the vendored-dependency model in
`docs/libraries.md:153-161` matches the normative law
(`spec/reference/modules.md:245-250`).

---

## 4. The 0.1.0 target doc set

The post-cleanup shape, per audience. The structure survives almost
entirely — the redesign work is pointer fixes, count fixes, one merge, one
map completion, and two scheduled retirements.

### 4.1 The user path (U)

1. **README.md** — the front door: what/why, quick start, taste, catalog,
   status pointer, the site reading path (README.md:381-410). Fix: S4's
   catalog list (owner of the landed lane).
2. **The site** — the reading path: `/docs/` hub → start → guide → errors
   → modules → interop → publishing → cli → faq, with migration,
   cookbook, cheatsheet, glossary, examples beside them and the reference
   shelves (`/std/`, `/libs/`, `/api/`, `/docs/spec/`, `/bench/`,
   `/playground/`, `/changelog/`). Owned by the prose/guide lanes; this
   audit changes nothing there. Bilingual obligation: every copy layer
   EN+zh, enforced by prepare's key-lint (build-failing) and
   `copy-parity.test.mjs`; the changelog body stays English-only by
   stated law (CHANGELOG.md:128, rendered into `/changelog/` at build,
   ARCHITECTURE.md:36-37).
3. **CLI help** (`help.ts`) + scaffold text — the in-terminal manual;
   prose-audited.
4. **Package READMEs** (14 `@play-rho` + 13 `@rho-libs`) + demo/showcase/
   examples-project READMEs — per-artifact front doors, prose-audited.
5. **`docs/libraries.md` + `docs/hosts.md`** — the in-repo user reference:
   libraries.md stays because the scaffold pins its fences byte-for-byte
   (`lib-scaffold.test.mjs:272`) and it is the target a fresh checkout
   reads without the site; hosts.md stays because every claim is a
   `tools/multihost.test.mjs` check (hosts.md:9-13). Role one line each:
   *the tested author story* and *the tested host matrix*. They keep
   their place in docs/ (moving them would break `tools/prose-audit.mjs`'s
   scope contract and two test files for no reader gain); the site pages
   remain the rendered path and the README already points there.

### 4.2 The normative set (N)

`spec/charter.md` (positioning + behavioral laws) · `spec/overview.md`
(tour + map — fix S8) · `spec/reference/` (11 chapters, each the one home
of its area; syntax.md and builtins.md generated, pinned) · `spec/abi.md`
(the module contract) · `spec/style.md` (style + writing register) ·
`spec/versions.md` (versioning law — fix S1) · `docs/errors.md`,
`docs/status.md`, `docs/capabilities.md` (generated normative-adjacent
indexes) · `docs/engine-matrix.md` (the tier law — fix S7). Each
surviving file's role is already single: no chapter restates another's
law; cross-references are the mechanism (charter → engine-matrix;
overview → everything; SECURITY → security-review).

### 4.3 The internal set (I)

`docs/release-gates.md` (gate table + runbooks) ·
`docs/RELEASE-READINESS.md` (the 0.1.0 ledger through the cut; at the cut
it becomes a record — owner decision: leave as history or move its final
state into the release notes; flag as owner-action, do not delete now) ·
`spec/internals/` (7 contributor chapters) · `spec/roadmap.md` ·
`AGENTS.md` · `todo.md` · `lab/README.md` + `lab/notes/` (records) +
`lab/results/` (measurements) · `packages/site/ARCHITECTURE.md` ·
`packages/core/SURFACE.md` · `tools/renumber-map-preview.md` (until C2).

### 4.4 Deletion list

Ranked by confidence. The headline: **nothing in docs/ or spec/ should be
deleted for 0.1.0** — every file is generated-and-pinned, test-pinned, or
the named canonical home of a law. The deletions that exist are
scheduled retirements owned by named lanes:

1. **High confidence, after C2 (the renumber applies):** delete
   `tools/renumber-map-preview.md` + `tools/renumber-map.json` +
   `tools/renumber-apply.mjs` + `tools/renumber.test.mjs` and retire
   `lab/notes/renumber-plan.md` to history — the plan's own text says
   they retire with C2 (renumber-plan.md:303). Safe because the renumber
   is then applied and the registry pins are the law again. Owned by the
   C2 executor, not this audit.
2. **Medium confidence, lane-notesdiet (C5):** the zero-reference notes of
   S12 minus the two keepers (`quality-census-2026-12.md`,
   `item139-acceptance-ledger.md`) — deletable only under C5's own
   criteria with this census's inbound-reference check as the evidence.
   Why safe: records whose conclusions landed in suites or other notes;
   nothing links them. Why not here: C5 owns the sweep and RELEASE-READINESS
   pins its verification.
3. **Owner-action at the cut:** `docs/RELEASE-READINESS.md` disposition
   (archive in place as the release's ledger-of-record, or fold its
   final tally into the release notes). Not deleted before the cut — it
   is the owner's single checklist by its own header.
4. **Explicitly NOT deleted** (considered and rejected):
   `docs/libraries.md`/`docs/hosts.md` (pinned by tests, prose-audited,
   §4.1); `docs/ecosystem.md`/`docs/capabilities.md` (catalog-pinned,
   generated); `spec/reference/formatting.md` (47 lines but it is the
   fmt tool's contract page the formatter's law points to); the 7-liner
   `@rho-libs` READMEs (they are the pack gate's "README aboard" surface,
   release-gates.md:48); `demo/interop/*` READMEs (demo.test.mjs reads
   their commands); `lab/notes/wall-measurement-recipe.md` (cited by
   release-gates.md:91 and lab/README.md — the published-numbers bar).

### 4.5 Merge list

1. **`docs/engine-matrix.md`'s two probe grids → one grid.** Keep the
   second grid's shape (it has the `Measured` provenance column), merge
   in the first grid's richer cell texts, resolve the Chrome threads cell
   to the landed truth (the pool legs run; COOP/COEP is the page floor),
   and qualify the Firefox `exception-handling` cell as unprobed-by-CI
   per the checklist. What moves: nothing leaves the file; one table
   disappears. Evidence: S7.
2. **`spec/versions.md` §"The standard library's packages" shrinks to a
   pointer.** Delete the 11-name enumeration and the embedded-std
   sentence; keep the versioning rules; point at `docs/ecosystem.md`'s
   tables and `tools/package-catalog.mjs` (already cited at versions.md:100-101
   for the pin). What moves: nothing — the catalog statement is already
   owned by ecosystem.md. Evidence: S1.
3. **`CHANGELOG.md`'s documentation-hub entry → the current set.** Line
   124's list: replace `docs/perf-walkthrough.md` → the site's
   `/docs/perf/` page, `docs/glossary.md` → `/docs/glossary/`, and add
   the docs section's actual shape; fix eleven→thirteen (lines 33, 58,
   111); drop the "353 lines" parenthetical (line 126). What moves:
   nothing — one bullet's facts refresh. Evidence: S3, S6, S9. Sequence
   after lane-changelog merges (V4).

### 4.6 Pointer fixes (edit-in-place, no content moves)

1. `docs/RELEASE-READINESS.md`: 23→25 (V2 line 38, G9 line 62), twelve→
   thirteen and 24→25 (O4 line 141), I8/I9 status text (lines 90-91) to
   "landed 2026-12-26 (`2732ebdf4`); the rows' gate call stands". Also
   the tally block (line 169) says "52 rows" — recount at edit time.
2. `docs/release-gates.md` line 48: add `resolver` to the pack row's
   enumeration.
3. `spec/overview.md` lines 70-75: add `async.md`, `atomics.md`,
   `realtime.md`, `stdlib.md` to the reference map.
4. `README.md` lines 311-313: add `ndarray` to the catalog list (flag to
   the README lane's owner; one word).
5. `packages/site/README.md` lines 3-8: complete the route enumeration
   (S14).
6. `lab/notes/relaxsimd.md` line 116: `packages/std/simd.rho` →
   `packages/std/src/simd.rho`.
7. `lab/notes/mem-survey.md` lines 7-13: name the archive
   (`backup/lab-scratch-2026-12:lab/scratch/...`) the way
   fir-scheduling.md does.
8. Discoverability one-liner: `docs/release-gates.md` §"The owner's steps"
   gains one sentence pointing at `docs/RELEASE-READINESS.md` as the
   ledger that tracks the rows' statuses (the ledger already points
   here; the back-link is missing — RELEASE-READINESS is cited today only
   by lab notes).

---

## 5. Execution order — green commit by green commit

Each step is one commit, `pnpm build && pnpm test` green (fast suite,
~11k checks), with the named leg the step's own judge. Ordering
constraints first: (a) CHANGELOG edits come **after lane-changelog
merges** (RELEASE-READINESS V4, line 40); (b) any commit quoting
diagnostic codes lands **before C2 applies the renumber**, or re-runs
`node tools/renumber-apply.mjs`'s printed checklist after — the applier
rewrites 297 files / 3,339 code literals including these docs
(RELEASE-READINESS.md:129); (c) site pages and copy layers are other
lanes' — none of these steps edits them.

1. **Commit 1 — this audit.** Add `lab/notes/docs-redesign-2026-12.md`.
   Test: none (a note; `pnpm test` untouched).
2. **Commit 2 — the count law.** Pointer fixes 4.6.1 + 4.6.2
   (RELEASE-READINESS rows V2/G9/O4/I8/I9 + tally; release-gates pack
   enumeration gains `resolver`). Tests: `node --test
   tools/release-gates.test.mjs` (doc↔runner parity), `node
   tools/release-gate.mjs --list`, `node --test tools/versions.test.mjs`.
   Risk: RELEASE-READINESS is live-edited by landing lanes — rebase-safe
   because the rows are line-local.
3. **Commit 3 — the spec map and the versioning page.** 4.6.3 (overview
   map gains the 4 chapters) + 4.5.2 (versions.md catalog block →
   pointer; embedded-std sentence deleted). Tests: `pnpm build` (the
   spec renderers run in the site build, release-gates `site` row),
   `node --test tools/roadmap.test.mjs`, `node --test
   tools/versions.test.mjs`, `node --test tools/packages.test.mjs`
   (ecosystem table stays the pinned one).
4. **Commit 4 — the engine grid merge.** 4.5.1. Tests: `node --test
   tools/enginematrix.test.mjs` (pins the Node and wasmtime rows when a
   wasmtime is on PATH; skips by name otherwise), `node --test
   tools/browser-contract.test.mjs` via `pnpm test:browser` when a
   Chrome is present (the grid's Chrome/Firefox cells are its pins;
   without a browser the leg skips cleanly and the commit still green).
5. **Commit 5 — the changelog refresh (after lane-changelog).** 4.5.3.
   Tests: `pnpm --filter @play-rho/site build` (the changelog renders
   into `/changelog/`; the reference check in postprocess fails on a
   dead anchor, ARCHITECTURE.md:50-53) and the site fast legs
   (`pnpm --filter @play-rho/site test:fast`).
6. **Commit 6 — the README/site-README one-worders.** 4.6.4 (ndarray)
   + 4.6.5 (site README enumeration). Tests: `node --test
   tools/readme.test.mjs` (fences), `node --test
   tools/prose-audit.test.mjs`.
7. **Commit 7 — lab-note pointer hygiene.** 4.6.6 + 4.6.7. Tests: none
   pin note prose; `pnpm test` green is the gate.
8. **Commit 8 — the back-link.** 4.6.8 (release-gates → RELEASE-READINESS
   one-liner). Test: `node --test tools/release-gates.test.mjs`.
9. **Scheduled, other lanes:** C1/C2 (the renumber — then the 4.4.1
   deletions), C5 (lane-notesdiet, with S12's list as its evidence
   input), the cut itself (RELEASE-READINESS disposition, V5/C4).
10. **Final verification pass at the cut:** `pnpm build && pnpm test`,
    then the release gate `node tools/release-gate.mjs` — the gates
    whose rows these docs changed (`metadata`, `site`, `probes`) are
    exactly the ones that re-read the touched files.

Deletion confidence, restated in one line each: renumber trio (high —
the plan names its own retirement), zero-reference notes (medium — C5's
criteria, this census supplies the list), RELEASE-READINESS (owner-action
— never delete pre-cut), everything else (do not delete; each file is
generated-pinned, test-pinned, or canonical).
