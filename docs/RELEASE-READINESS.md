# Release readiness — the 0.1.0 ledger

> **Maintainer documentation.** This ledger is the release driver's and the
> owner's working record, not user documentation. Its status cells are
> dated evidence readings entered by hand from the cited commands' own
> output — re-run the command at the cut and re-enter the cell; never cite
> a cell as current without its date. The user-facing answer to "what is
> verified in this tree" is [the status page](status.md), which regenerates
> from the probe registry.

The owner's single checklist for cutting 0.1.0. One row per condition that
must hold **at the moment of release**, each naming its evidence (a command
or a file) and its current status. This is a ledger, not prose: tick boxes
down it. The runbooks behind the rows live in `docs/release-gates.md`; this
file never restates them.

Status vocabulary:

- **green** — verified on the releaseprep tree (worktree of `master` at
  `842eae3c5`), 2026-12-25, by the cited command, unless the row says
  otherwise. A green row from an earlier date says so. A cell re-entered
  after that baseline carries its own later date and the tree it ran on.
- **pending-lane** — a queued or active lane owns it; the row turns green
  when the lane merges and its evidence command passes.
- **pending** — owed work with no lane on it yet.
- **owner-action** — only the owner can do it; no tool in the repo will.
- **unverified** — not run at this writing; the command to run is named.

## 0. How to use this ledger

1. Work sections 3 and 4 until every row they own is green.
2. Run section 2's gates in sequence: `node tools/release-gate.mjs` (the
   runner executes the table below in order; `--fast` skips the slow gates,
   `--list` prints the table).
3. Walk section 5 top to bottom — those steps are the release itself.
4. Section 6 is the boundary: nothing there blocks the cut. If a debate
   starts about whether something is "done", check whether it is a row
   above or a debt below — that is the whole answer.

---

## 1. The version moment — what stamps 0.1.0

| # | Condition at the moment of release | Evidence | Status |
|---|---|---|---|
| V1 | The compiler's `VERSION` reads `"0.1.0"` — the single source of truth every package's version derives from | `packages/compiler/src/version.ts` | green (read on the baseline tree; re-read 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: `"0.1.0"`, and the by-hand grep answers empty for every `packages/*/package.json` and the root not reading 0.1.0) |
| V2 | Every version-locked manifest declares the compiler's `VERSION` (the public packages — `tools/public-packages.mjs`'s `PUBLIC` list — plus `core`, `vscode`, `site`, `realhw`), MIT license copies match the root, `files` whitelists are exact, internal ranges use `workspace:^` | `node --test tools/versions.test.mjs`; the set is that file's `PACKAGES` | green (run 2026-12-25: fail 0; re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917`: 8 pass, 0 fail; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: 8 pass, 0 fail; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: 8 pass, 0 fail — the grep law also holds by hand: every `packages/*/package.json` and the root read 0.1.0) |
| V3 | The ABI format pair is unchanged from the tree the entry describes — `RHO_ABI_MAJOR`/`RHO_ABI_MINOR` = 1/9; it moves only when the *published* ABI changes, and nothing in 0.1.0 moves it | `packages/compiler/src/abi.ts` (lines 63-64); `spec/versions.md` §"The ABI format version" | green (read on the baseline tree; re-read 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: unchanged, 1/9) |
| V4 | The changelog carries one curated 0.1.0 entry — the whole pre-publication history distilled; since 2026-12-27 the shipped-era fork is staged: a fresh empty `[Unreleased]` above, and the section's date slot carrying the `<PUBLICATION-DATE>` placeholder (the owner-decision ledger's decision (e)) | `CHANGELOG.md` (`## [Unreleased]`, then `## [0.1.0] - <PUBLICATION-DATE>` at its head; re-keyed by commit `ad08b26a0`) | green (re-read 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`; the entry grew the dependency-authority bullets the same day — `rho add`/`remove`/`deps --check` under Toolchain, the std-import cure revoiced to `rho add`) |
| V5 | At the cut: the date slot takes the publication date — the placeholder `<PUBLICATION-DATE>` replaced in one sed over `CHANGELOG.md` and `packages/site/test/site.test.mjs` (the pins re-keyed to the placeholder by `ad08b26a0`, so pins and body agree by construction); the fresh `[Unreleased]` half of release.yml's step 2 already began 2026-12-27 | `.github/workflows/release.yml` header steps 1-2; `docs/release-gates.md` §"The owner's steps" step 2; `lab/notes/release-prep-2026-12.md` §1's stamp table | owner-action |
| V6 | One release tag covers all packages; the workflow verifies every manifest and `VERSION` against the tag and stops on any mismatch before publishing; its verify, publish and pack lists equal the catalogs (`tools/public-packages.mjs`, `tools/versions.test.mjs`) | `.github/workflows/release.yml` (publish job, `NPM_TOKEN`-gated, `github.com/play-rho/rho` only); pinned by `node --test tools/release-workflow.test.mjs` | green (machinery; the tag push itself is row O4; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: `node --test tools/release-workflow.test.mjs` → 14 pass, 0 fail; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: 14 pass, 0 fail) |
| V7 | The freeze law holds at release — three legs: (a) no `### Breaking` entry in `[Unreleased]` for 14 consecutive days, read from the changelog's git history; (b) the syntax index green; (c) the gate run itself. release-gates.md flags the 14-day rule as legacy, "to be reviewed with the first real release decision", not a settled version law | `node tools/freeze-check.mjs` (legs a+b); `docs/release-gates.md` `freeze` row | partial — leg (a) green (re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917`: calm across 854 commits of the section's history); leg (b) green (re-run 2026-12-27: `node --test tools/syntax-index.test.mjs` → 98 pass, 0 fail — the npm-first README rewrite had dropped the two showcased constructs the index cross-checks; cured on the release-prep tree); re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: leg (a) calm holds across 854 commits, leg (b) 98 pass, 0 fail; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: leg (a) calm holds across the forked changelog's history (the shipped-era fork staged the empty `[Unreleased]`, `ad08b26a0`), leg (b) 98 pass, 0 fail; leg (c) is the gate run itself, re-run at the cut (rows G8/G14); the review call is row O7 |

## 2. Gates — release-gates.md's table as rows

The runner: `node tools/release-gate.mjs` executes these in sequence and
exits nonzero on a red gate. Judgement classes (gate / record / owner step)
and every runbook are `docs/release-gates.md`'s own; the statuses here are
this tree's, 2026-12-25.

| # | Gate | Command | Status |
|---|---|---|---|
| G1 | `build` — every package compiles; the website builds from live repository data; the tree stays clean (no `.rho.d.ts` trace) | `pnpm build` (ends in `tools/build-tree-clean.mjs`) | green (run 2026-12-25: build done, "git status carries no .rho.d.ts trace — clean"; re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917`: same clean line; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: same clean line; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: RED at the first run — the `rho deps` command had landed without its CLI-page copy key and the site build refused naming the missing `cli.cmd.deps`, then GREEN after that lane's one-name cure in `packages/site/src/assets/cli-copy.ts`'s COMMANDS list — the copy layer's build-time refusal did exactly its job — ending again in the clean-tree line) |
| G2 | `typecheck` — every package's tsconfig accepts its own sources, website included | `pnpm typecheck` | green (run 2026-12-25; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: exit 0; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: exit 0) |
| G3 | `probes` — one probe per language claim, compiled, run, leak-free; tally `RED=0`, `GREEN` > 0. The generated readiness page `docs/status.md` lists the same probes one line each and regenerates from the registry (`node tools/status-page.mjs`) | `node tools/claimcheck.mjs` | green (run 2026-12-25: `GREEN=1037 RED=0`; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: `GREEN=1088 RED=0` — net +51 probes since the baseline, the typed-SIMD, SIMD-off, ndarray, submodule and slices claims the 148/149/150 lanes added) |
| G4 | `metadata` — the release-metadata law of row V2 | `node --test tools/versions.test.mjs` | green (run 2026-12-25; re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917`: 8 pass, 0 fail; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: 8 pass, 0 fail; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: 8 pass, 0 fail) |
| G5 | `sync-check` — every tracked rho source package's materialized `package.json` matches its `rho.toml` projection | `node tools/sync-check.mjs` | green (run 2026-12-25: "GREEN — 12 rho source packages in sync"; re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917`: "GREEN — 14 rho source packages in sync" — kernels and ndarray joined the tracked set; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: still 14, no mover; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: still "GREEN — 14 rho source packages in sync") |
| G6 | `security-policy` — `SECURITY.md` beside the changelog states the private reporting channel, the supported-versions law, response windows, coordinated disclosure | `node --test tools/security-policy.test.mjs` | green (run 2026-12-25: pass 5, fail 0; re-run 2026-12-27: same; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: pass 5, fail 0; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: pass 5, fail 0) |
| G7 | `bench-programs` — every `lab/kernels/bench/` program compiles, runs, pins its result, leaves zero live objects | `python3 tools/memwatch.py run --timeout 3600 -- node lab/bench-run.mjs` | green (run 2026-12-25 via the parity test's fast subset; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: exit 0; re-run 2026-12-27 twice more across the compile-lever landings — on the post-memdiet/post-widelit/post-arraycure tree as `lab/results/bench-run-2026-12-27-gate3.json`'s loaded-era floor, and on the releaseprep lane worktree of `master`@`6cc8817a2`: exit 0, exact results, 0 live objects each; the command now runs under the memory-bounded runner) |
| G8 | `suite` — the whole corpus: fast suite, browser legs, Electron smoke, soak pins. Must be re-run green on a **quiet machine** at the cut (the wall pins inside it skip on load, by their own calibration law) | `pnpm test:all` | unverified — not run in full on this tree; the fast legs it composes are green individually (G1-G7, G9-G13). Re-run at the cut |
| G9 | `pack` — every public package (`tools/public-packages.mjs`'s `PUBLIC` list) packs into tarballs holding only shipping files, published semver, no `workspace:`, resolvable JS surfaces where authored, README/LICENSE aboard, bare-prefix std install | `node --test tools/publish.test.mjs` | green (run 2026-12-25: pass 108, fail 0; re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917`: pass 120, fail 0; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: pass 120, fail 0 — unchanged, kernels and ndarray remain the newest pack audits) |
| G10 | `consumer` — two packed `--lib` artifact sets installed together, `tsc --strict` accepts/refuses, Node runs values across both boundaries | `node --test tools/libpack.test.mjs` | green (run 2026-12-25: pass 4, fail 0; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: pass 4, fail 0) |
| G11 | `isolated-consumer` — tarball-alone and shared variants install into an OS-temp consumer with no workspace reach, typecheck strict, run, bundle with esbuild | `node --test tools/isolated-consumer.test.mjs` | green (run 2026-12-25: pass 14, fail 0; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: pass 14, fail 0) |
| G12 | `site` — the website builds from live data only | `python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 -- pnpm --filter @play-rho/site build` | green (ran inside G1's `pnpm build`, 2026-12-25; re-run 2026-12-27 inside the release-prep tree's build; again inside the ledger worktree's build, 2026-12-27; the command now runs under the memory-bounded runner with the build's 4096 MiB per-process budget — the site build measures ~2.0–2.4 GiB RSS) |
| G13 | `fuzz` — seeded grammar/mutation/stress/multi-file fuzz plus the formatter invariants (`fmt∘fmt` idempotence, never lose a comment) | `pnpm fuzz` | green (run 2026-12-25: "FUZZ OK — 4000 seeds"; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: "FUZZ OK", exit 0 — 858 seeds, the harness's 420 s `--seconds` budget reached before the 4000-seed count this time; the budget has capped the campaign since 2026-12-18; `pnpm fuzz` now launches `node tools/fuzz.mjs` under the memory-bounded runner) |
| G14 | `freeze` — V7's three legs as a gate row | `node tools/freeze-check.mjs`; third leg = the runner itself | green (legs 1+2, run 2026-12-26: `node tools/freeze-check.mjs` → PASS, exit 0 — the changelog calm holds across 844 commits, the syntax index 98 pass 0 fail, the gate4 cure merged as 093d307cb; re-run 2026-12-27 on the release-prep worktree of `master`@`78d094917` → PASS, exit 0, calm across 854 commits — the npm-first README rewrite's syntax-index break cured on that tree; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa` → PASS, exit 0; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2` → PASS, exit 0 — the calm leg reads the forked changelog's empty `[Unreleased]`, the syntax index 98 pass, 0 fail); the third leg is the runner itself — re-run at the cut, rides G8 |
| G15 | `perf-record` — the committed lab record judged against the perf law (every kernel within 1.5x of Rust on V8); a red is roadmap work, not a mechanics failure | `node tools/release-gate.mjs --only perf-record`; record: `lab/results/baseline.json` | green (run 2026-12-25 via the fast subset; all four kernels inside the bound on the 2026-12-19 record; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: 1 pass, 0 red records; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: 1 pass, 0 red records — the gate judges the committed record; the compile levers merged since did not move it). The published-numbers bar is a quiet window — row O6 |

Gate-table maintenance: a gate added or removed changes `docs/release-gates.md`
and `GATES` in `tools/release-gate.mjs` in the same commit — parity is pinned
by `node --test tools/release-gates.test.mjs` (green, run 2026-12-25: pass 10; re-run 2026-12-27: pass 10, fail 0; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: pass 10, fail 0; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: pass 10, fail 0).

## 3. Item closure — todo.md's remaining items and what each owes the release

todo.md (re-read 2026-12-27 on the releaseprep lane worktree of
`master`@`6cc8817a2`) is **empty** — the implementation reference holds no
items, so the release-time law ("an item leaves this file in the commit
that meets its acceptance"; no item whose acceptance the release claims)
holds with nothing left to check. The last four left the same day, none
naming a debt the release owes, so no rows joined the table for them: 163
(the dependency authority — `rho add`/`remove` edit `rho.toml` and keep
`package.json` in agreement by construction, `rho deps --check` the drift
law), 164 (the memory-bounded runner law — internal tooling; its effect is
the wrapped commands the gates and scripts carry, not a user-facing
claim), 165 (the fuzz seed quarantine — every executable generated program
runs in a memory-bounded child), 166 (the wide-literal cure — array, map
and set literal loops reuse one hoisted receiver/value local pair). The
2026-12-27 landings that left the list earlier: 118 (the engine matrix's
first green composite — the composite ran green, rows I1-I3), 161 (npm-first
installation and end-user documentation — the publication action it named
is owner-blocked; the prepared-and-verified packages and the README law
stay pinned by the gates) and 162 (the website assessment — the decision
note is written, `docs/website-decision.md`, recommending keep; the owner
review the acceptance names is row O7's neighbor, not entered as a row
below yet).

| # | Item | What it owes to 0.1.0 | Evidence | Status |
|---|---|---|---|---|
| I1 | **118 — engine matrix's first green composite.** The three contract jobs and the nightly bench: audited, the red-on-arrival defects fixed (the firefox install step's executable path with its `test -x` guards, the geckodriver asset arch `linux64`), then pushed | Landed with the workflow on master; the composite's own green run is the record | `.github/workflows/engine-matrix.yml` (the install-step guards); the run history | green (the first composite run 51941964553: all four jobs; re-entered 2026-12-27 — the push-day checklist that carried the audit retired once the run it scheduled went green) |
| I2 | **118 — the composite answers green.** `chrome-contract`, `firefox-contract`, `safari-contract` green on the first push; nightly `jsc-bench` green with the `engine-startup-<sha>` artifact | The owner's push and Actions enable (rows O1, O2) | the workflow's run history; `docs/engine-matrix.md`'s engine grid (its Measured column names the run) | green (run 51941964553 — all four jobs green, the Firefox row's five probeable cells measured yes; re-entered 2026-12-27) |
| I3 | **118 — the Firefox cells published.** The feature-grid Firefox row's five probeable cells (`simd`, `relaxed-simd`, `threads`, `tail-call`, `memory64`) and the boundary/glue suites confirm the hand values from the green run; a drift reds the leg | Landed: the row's Measured cell names the first green composite run | `docs/engine-matrix.md` (the Firefox row, measured-by-CI from run 51941964553) | green (re-entered 2026-12-27) |
| I4 | **139 — acceptance audit re-run green on merged master.** The two audit blockers (pure-package projection staging; the no-`rho.toml` dependency refusal) are cured and merged (lane-fix139, lane-fix139b); the audit itself — walking item 139's acceptance bullets against the tree — must be re-run once on the merged state and come back all-MET, so todo.md can delete the item | The re-run: repository/release, manifests/projection, capabilities, interop, package outcomes, tools, suite/docs bullet groups | `todo.md` §139 "Acceptance"; the cure commits `ed78aae2c`, `ed06db16a`; gates G9/G11 are the mechanical core; the re-run's battery and verdicts recorded in `lab/notes/acceptance-ledger.md` (its "Re-run on the merged state" section) | re-run green (2026-12-26, lane-mixed139f over master `348a58be9`: every acceptance group's evidence leg exit 0 on a quiet machine, both blockers confirmed cured at `132bd2bdf`; one fresh-master census red cured on the lane) |
| I5 | **146 — information architecture and glossary complete, bilingual.** The reading path from empty directory to published JS-consumed library; one canonical bilingual glossary page (module, extern, glue and the rest); parity tests over the rewritten pages | Nothing further — landed via lane-item146b and lane-compose146; re-proven by the suite at the cut | `packages/site/src/docs/index.html`, the copy layers, `packages/site/test/copy-parity.test.mjs`; compose146 merge report | green per the merged-lane reports (re-run rides G8) |
| I6 | **146 — PENDING_CURES empty.** The prose audit's wired scope passes over every user-facing page | The wired scope is the full scope: `PENDING_CURES` reads length 0 and the audit reports 0 findings | `tools/prose-audit.mjs` + `node --test tools/prose-audit.test.mjs` (run 2026-12-26: 0 findings, 7/7; re-run 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: 0 findings, pins 11 pass, 0 fail; re-run 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: RED at the first run — one finding, the register README's revoiced std-import sentence carrying the banned metaphor word — cured on that lane with a one-word revoice, then 0 findings, pins 11 pass, 0 fail; item 146's acceptance audited clause-by-clause and cured on lane-item146 — writing standard, glossary, eight-page IA with working links in both languages, fences compiled and run, EN/zh parity, the fresh-reader walkthrough cured to `npm link` after the alias spelling failed a real fresh machine) | green |
| I7 | **148 — SIMD for users (vectorizer, typed vectors, demoted raw surface).** Decision row — see the recommendation below | The implementation landed debt D1 whole: the typed vector surface, the vectorizer and its remarks, the SIMD-off first-class build, and the demote slice (2026-12-26, lane-demoteraw) — `std/simd` is the doc front door over `simd/raw` as the escape hatch, every rho-libs accelerated arm rides the typed layer, the guide and spec lead with the lane-typed families | `packages/std/src/simd/`; `lab/results/vec-prize.json` (kernel-only 0.595 V8 / 0.596 wasmtime, load-noted); `rho simd` claims (`node tools/claimcheck.mjs simd simdtyped simdoff simd-module-spellings`, RED=0); spec/reference/types.md | decided — **does not gate**; implementation landed 2026-12-26; the item left todo.md in this merge |
| I8 | **149 — `@rho-libs/kernels`.** Decision row | Landed 2026-12-26 (`2732ebdf4`): `packages/rho-libs/kernels` ships the numeric kernels; the row's gate call stands. The item-155 performance contracts are now held (2026-12-26): every Accelerated op carries an explicit `#[cfg(simd)]` arm with a fresh two-engine record holding its declared floor (`lab/results/kernels-engines.json`, `kernelsgemm.json` — gemm beats nn's hand arm at every shape ≥16³ on both engines, `kernelsbytes.json` — the byte-window primitives 26-161x), the gates (`tools/kernels-perf.test.mjs`, `kernelsgemm.test.mjs`, `kernelsbytes.test.mjs`) fail on a planted regression, `lab/notes/kernels.md` regenerated from the JSON with the D1 debt wording gone, and `fill` is scalar by measurement (the compiler's own bulk-store wins; the reason is in the manifest) | `ls packages/rho-libs/kernels/`; `git log master..lane-kernels` (empty — the lane's commits ride master); the three gates + `lab/results/kernels*.json` | decided — **does not gate**; debt D1 (closed — no performance-debt row remains) |
| I9 | **150 — `@rho-libs/ndarray`.** Decision row | Landed 2026-12-26 (`2732ebdf4`): `packages/rho-libs/ndarray` ships the dense array kit; all four slices landed the same day, 150d closing the item with named-copy windows and the broadcast family after the borrow-model analysis showed a strided view has no representation (a slice field is refused, `Slice` carries no stride word). The item-155 ndarray records are in (`lab/results/ndarray.json` — 19 paths covering elementwise, no-temporary/Into, reductions and matmul; 14 hold their gains, 5 named misses at the 64-cell wrapper shapes, matmul 0.18-0.24x of raw kernels with the overhead budget the library's shape/broadcast promise names) | `ls packages/rho-libs/ndarray/`; `rho test tests/ndarray` (8 suites); `node --test tools/ndarray-tests.test.mjs`; `lab/results/ndarray.json` | decided — **does not gate**; debt D1 (closed); the item left todo.md in this merge |

**The 148/149/150 gating recommendation: they do not gate 0.1.0.** Reasoning:

1. **The charter and the todo's own revision define 0.1.0 as a toolchain
   milestone, not a feature freeze.** `spec/charter.md` ("Current focus"):
   the first milestone is the JS/TS library experience — write a library,
   publish to npm, let JS/TS users call it. `todo.md`'s 2026-12-24 revision
   says it outright: "The 0.1.0 milestone is a usable library toolchain …
   not a language freeze. A 1.0 target is not planned here."
2. **The items are purely additive.** `spec/versions.md`'s 0.x law makes the
   minor the breaking slot precisely so additions can land after a release
   without holding one back: a new `@rho-libs/kernels`, a new
   `@rho-libs/ndarray`, typed vector values and a wider vectorizer are new
   packages and newly accepted programs — the exact class the policy
   schedules for a post-release minor. Nothing in their acceptance requires
   pre-publication freedom to break something that shipped.
3. **Nothing else in this ledger depends on them.** No acceptance row of
   118, 139 or 146 cites 148/149/150; the existing `std/simd` surface and
   the audio/graphics/nn accelerated arms are shipped and tested as they
   stand, and the docs audit's scope does not reach their internals.
4. **Delaying the cut delays the one thing the repo cannot do for itself.**
   The readiness record's interop-adoption row (≥ 3 outside projects) is
   zero and "nothing can be done about it inside the repo except publish"
   (`docs/release-gates.md`). Holding the first published line for numeric
   computing features with no waiting consumer trades the release's whole
   purpose for polish that versions cleanly afterwards.
5. **What lands before the cut, if the owner wants it:** the lane-vecdesign
   note (docs-only, records the decision for the post-release work) and the
   lane's merge deleting nothing from todo.md — 148/149/150 stay in
   todo.md across the release, which the ledger records as debt D1 rather
   than as an open gate. (Update 2026-12-26: the implementation landed
   whole the same day and all three items left todo.md; D1's evidence
   below now points at the merged state.)

## 4. Cleanup wave closure

| # | Condition | Evidence | Status |
|---|---|---|---|
| C1 | The renumber wave closed whole: the machinery merged (the map generator, registry-first applier, drift guard, fast-suite pin, plan note — merge `b08f56da0`), the renumber applied 2026-12-26 (`884866c44`, one commit over `master`@`3798cad63`, rehearsed on a scratch worktree — 330 files / 4041 moved-code literals, the two hand-pinned surfaces `packages/site/src/spec/index.html` and `spec/internals/diagnostics.md` re-edited, the census and errors/reference-page pins green), and the machinery retired by the apply's own disposition: the five tools files and the plan note are gone from the tree — the plan note's deletion was the owner-decision ledger's five-minute cure, landed as `9bf8cf078`; the E02 block renumbered again into pipeline-ordered family ranges at the lane-renum merge (2026-12-27 — the registry, the regenerated errors page, the test pins, the tool legs and the prose surfaces carried together, 408 files) | `git show b08f56da0`, `git show 884866c44`, `git show 9bf8cf078` — the machinery, the apply and the retirement live in those histories and are absent from the tree by design (on an applied registry the machinery computes from codes that no longer exist; its permanent laws live in the census and the errors-page pin); the second renumber's evidence is the lane-renum merge itself plus the pins re-run green on the merged tree | green (closed — former rows C1 and C2 folded into this row at the 2026-12-27 tally refresh, the owner-decision ledger's sanctioned move; the commands this row once ran are retired by the apply's own disposition, so the row's evidence is its history alone) |
| C3 | The docs set is in its final form: the three relocations landed (security review → `spec/internals/`, site plan → beside its package, perf walkthrough → the site's performance page) and the spec pages state rules without landing narration | `git show lane-docsmove` (the relocation commit + its 7 inbound-reference updates); `git show lane-specdiet` | green (docsmove merged as 5f0bc9efe with the relocations in 67b6beb26 — re-verified 2026-12-26: `spec/internals/security-review.md`, `packages/site/ARCHITECTURE.md`, `packages/site/src/perf/index.html` and `lab/perf-walkthrough/` all present, the old `docs/` paths gone; specdiet merged as 509ca8e55) |
| C4 | The changelog date stamped at the cut (= V5; listed here because it is also the cleanup wave's last edit) — the `[Unreleased]` restart already landed 2026-12-27 staged on the placeholder, so the cut's edit is the one date fill | `.github/workflows/release.yml` header step 2 | owner-action |
| C5 | The dead-artifact sweep closed: lab notes consolidated (testaudit, fir-scheduling), zero-reference notes/results/dead scripts removed, references re-homed — done by lane-notesdiet and lane-docsmove; what remains afterwards is nothing known. Any finding a later sweep surfaces goes to section 6, not here | `git show lane-notesdiet` (the merged/deleted lists with their reference checks); `lab/README.md`'s ledger after merge | green (merged as ad5565134; re-verified 2026-12-27 on the release-prep worktree of `master`@`78d094917`: `lab/notes/testaudit.md` and `lab/notes/fir-scheduling.md` present, `node --test tools/status-page.test.mjs` → 5 pass, 0 fail; re-verified 2026-12-27 on the ledger worktree of `master`@`d794ed0fa`: both notes present, the pins 5 pass, 0 fail; re-verified 2026-12-27 on the releaseprep lane worktree of `master`@`6cc8817a2`: both notes present, the pins 5 pass, 0 fail) |

## 5. Owner actions — the steps only the owner can do

| # | Action | Why it is the owner's | Evidence |
|---|---|---|---|
| O1 | **Push to GitHub** (master first). The first master push started everything: CI, reporters, pages, the engine matrix's contract jobs. Schedules activated when the workflows landed on the default branch | No local machine can register a remote run | the Actions run history (e.g. runs 51941964553, 52075545226) | green (the first push happened; re-entered 2026-12-27) |
| O2 | **Enable Actions** (Settings → Actions), then **dispatch `jsc-bench` once** (Actions → Engine matrix → Run workflow) — otherwise the first bench record waits for the 03:17 UTC nightly. Note GitHub disables scheduled workflows after 60 days of repo inactivity; a quiet repository needs one re-enable | Repository settings and manual dispatch | `.github/workflows/engine-matrix.yml` (cron `17 3 * * *`, `workflow_dispatch`) | green (Actions enabled; the jsc-bench record rode the first composite run 51941964553; the 60-day re-enable watch stays with the owner; re-entered 2026-12-27) |
| O3 | **Safari leg caveats.** `sudo safaridriver --enable` runs per job on hosted macOS runners (passwordless sudo, GUI session); the suite opens real Safari windows under the documented `RHO_SAFARI=1` opt-in. If Apple's image changes, the leg reds with its one-line cure in the message — never silently | Runner-side conditions outside the repo's control | `tools/browser-contract.test.mjs` Safari suite; the `safari-contract` job in `.github/workflows/engine-matrix.yml` | standing caveat (the composite's safari-contract leg ran green, run 51941964553; the row watches for Apple image changes) |
| O4 | **Publish the toolchain to npm.** Configure `NPM_TOKEN` (Settings → Secrets and variables → Actions; the workflow header names an automation token with publish rights to the `@play-rho` scope — the release publishes the `@rho-libs/*` packages beside it (`tools/public-packages.mjs`'s `PUBLIC` list), so the token must carry that scope too), then **tag and push the release tag** — the workflow builds, tests, verifies every manifest against the tag, substitutes the `workspace:^` ranges via `pnpm publish`, publishes every package in `tools/public-packages.mjs`'s `PUBLIC` list (prerelease → `alpha` dist-tag, plain → `latest`), packages the `.vsix` and attaches tarballs + `.vsix` to the GitHub Release. The gates stop at the border: nothing in the runner or the proofs touches the real registry | Credentials and the word to publish | `.github/workflows/release.yml` (header "Secrets required", publish job); `docs/release-gates.md` runbook 2 |
| O5 | **Publish the editor to the Marketplace**: from `packages/vscode`, `npx --yes @vscode/vsce publish` (the `vsce` personal-access token for the `play-rho` publisher configured once), or upload the release-built `.vsix` through the publisher's dashboard; the published version is the tag's version | Marketplace publisher account | `docs/release-gates.md` runbook 3 |
| O6 | **The quiet-walls revisit.** The committed baseline (`lab/results/baseline.json`) was taken under visible parallel lanes with a churn guard — honest, but the published-numbers bar is `lab/notes/wall-measurement-recipe.md`'s quiet window. The compile-lever landings of 2026-12-27 (the pooled match-chain temps, the wide-literal group literals, the group-slot cure) moved compile behavior at scale, and the instrument sized for them (`lab/walls-retake.mjs`) refused its gated run by name on every loaded box of that day (the refusal rides `lab/results/bench-run-2026-12-27-gate3.json` as the named skip beside the tiny-kernel corpus's loaded-era floor). Before quoting walls on `/bench` and in the release notes, take one quiet-machine re-take and commit it as the record — the bench corpus's 2026-12-27 floor is loaded-era and not promotable to a quiet band | A quiet machine is an owner resource | `lab/results/baseline.json` `load_note`/`churn_guard`; `lab/results/bench-run-2026-12-27-gate3.json` `quiet_gate`; `lab/notes/wall-measurement-recipe.md`; `lab/notes/walls-retake-2026-12-26-partial.md`; G15's row |
| O7 | **Record the release decisions.** The ones `spec/versions.md` and `docs/release-gates.md` deliberately leave open: (a) whether the legacy 14-day freeze law binds 0.1.0 or is retired/reviewed at this first real release (V7); (b) release cadence and dist-tag policy; (c) supported-engine minimum versions once the matrix legs are measured (I2/I3 feed it); (d) the support window for old versions; (e) whether a 1.0 line or editions ever exist. Publishing 0.1.0 implicitly decides (b)'s first half | Owner decisions by charter | `spec/versions.md` §"Open owner decisions"; `docs/release-gates.md` readiness record's versioning paragraph |

## 6. Debts register — known-owed after 0.1.0; none of it blocks the cut

If a debate starts about whether one of these should land first, the answer
is no: the rows above are the release's scope, these are its aftermath.
They land on the post-release minor line (`0.x.0`, the breaking slot under
the 0.x law) or on their own cadence, each with its own acceptance.

| # | Debt | Where it lives today | Why it does not block |
|---|---|---|---|
| D1 | **148/149/150 implementation** — vectorizer coverage + vectorization remarks + typed explicit vectors + the demoted raw surface; `@rho-libs/kernels`; `@rho-libs/ndarray` (slices 150a-150d) | `packages/rho-libs/kernels/`, `packages/rho-libs/ndarray/`, the typed-vector surface under `packages/std/src/simd/` (all landed 2026-12-26; the items left todo.md); lane-vecdesign's note records the 148 decision. **Closed 2026-12-26**: item 155's acceptance landed whole (kernels-engines/b) — the Accelerated contracts hold their declared floors on both engines, gemm beats nn's best hand arm everywhere ≥16³, the byte-window primitives serve the item-159 consumers, ndarray's records cover its four path families, no core bulk op is scalar without a measured reason, and no performance-debt row remains for 0.1.0 | Rows I7-I9; additive work, versions cleanly as 0.2.0 (reasoning above) |
| D2 | **B9-style API polish** — the ext/API polish bucket the owner's working list names; a placeholder branch exists with no landing on it | `lane-extb9` (no unique commits: `git log master..lane-extb9` empty); the polish direction's public-facing lines at `spec/roadmap.md` (declaration/boundary polish) | API-surface growth is additive under `spec/versions.md`; `rho api diff` classifies it at landing |
| D3 | **The nullable-Option lever** — the optimizer lever named on the owner's working list; no live committed record carries it (the survey round that discussed levers is retired to git history by lane-notesdiet's deletions) | Owner's working list; `git log` history of the retired survey notes | A performance lever lands with its A/B record under `lab/results/` whenever taken; the perf law is already met on the committed record (G15) |
| D4 | **Escape widening** — the escape analysis's widening path (shadow-stack design stays the widening route; per-site widening shapes pinned) | `lab/notes/escape.md` §"The widening path"; `lab/notes/escape-analysis.md` | Performance work with its own probe notes; no acceptance depends on it |
| D5 | **LSP retention slices 3-4** — after the query-surface prune (the note's recommended decision), the remaining retention slices and the optional intern rider | `lab/notes/lsp-retention.md` (on lane-lspdesign) §"Migration path" | Editor-resource work, not a release surface; the degrade law already governs today's behavior |
| D6 | **The engine matrix's ongoing nightly cadence** — `jsc-bench` every night at 03:17 UTC, records as `engine-startup-<sha>` artifacts; the 60-day inactivity schedule disable is the owner's to watch; SpiderMonkey stays out (no official prebuilt `jsshell` for the runners) | `.github/workflows/engine-matrix.yml`; `docs/engine-matrix.md`'s CI-legs section | The matrix publishes honestly-measured engines; the missing legs stay named-unmeasured on `/bench`, which the readiness record states as the honest form |
| D7 | **139g — automatic JS/TS host binding** — extension-selected host imports, TS-aware generation, runtime wiring; starts with its own design and acceptance | `todo.md` §139 slice 139g ("future"), quoted as not part of the cutover | Explicit `extern`/`rho externs from`/glue generation carry the interop the release ships |
| D8 | **Interop adoption ≥ 3 outside projects** — a readiness *record*, currently zero | `docs/release-gates.md` readiness record | "Nothing can be done about it inside the repo except publish" — it grows only after O4 |
| D9 | **Open versions-policy decisions** — engine floors, support window, cadence, 1.0/editions (O7 records them at the cut; the ongoing answers are debts of every later release) | `spec/versions.md` §"Open owner decisions" | The policy states no minimum is frozen and no 1.0 is assumed; the release does not need them answered beyond what O7 records |

---

## Tally (2026-12-27, re-counted on the releaseprep lane worktree of `master`@`6cc8817a2`; re-counted unchanged on the rehearsal worktree of `ready`@`b557e011c` the same day — every re-runnable evidence command green, no drift)

- 51 rows: 7 version-moment, 15 gates, 9 item-closure, 4 cleanup, 7 owner
  actions, 9 debts — the renumber cleanup's two rows (former C1, C2) folded
  into one C1 at this refresh (the owner-decision ledger's sanctioned
  move); C3-C5 keep their numbers.
- green: 30 (V1-V4, V6, G1-G7, G9-G15, I1-I6, C1, C3, C5, O1-O2).
- partial: 1 (V7 — legs (a) and (b) green; leg (c) is the cut-day run).
- owner-action: 7 (V5, C4, O3-O7).
- pending-lane: 0 — the engine-matrix composite ran green (I1-I3); todo.md
  is empty, so nothing is pending anywhere.
- unverified: 1 (G8 — the full suite; re-run at the cut on a quiet machine).
- decided-not-gating: 3 (I7-I9, all landed and left todo.md);
  debts: 9 (D1-D9).

The release moment, in one line: every row above green or owner-action, and
the owner has walked section 5.
