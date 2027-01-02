# Release preparation — 2026-12: the 0.1.0 stamp's audit and runbook

> **Maintainer documentation.** This note is the release-prep working record,
> not user documentation: its counts and statuses are dated evidence readings
> re-entered from the cited commands' own output on the named tree, never
> numbers a reader should trust as current. It prepared the stamp; it did not
> perform it. No version was moved, no tag was created, nothing was published.

Tree: the releaseprep branch, a worktree of `master` at `78d094917` (the
merge of the lint-law, wasm-opt and CLI-split landings), plus the two
mechanical cures this note names. Written 2026-12-27 on a 12-core M4 Pro.

## 1. The version audit

**The version-source law.** `packages/compiler/src/version.ts` exports
`VERSION` — the single source of truth (`spec/versions.md`'s one-version
law). `tools/versions.test.mjs` pins 29 manifests to it (counting basis:
the file's own `PACKAGES` array, counted by reading it — 25 public plus
`core`, `vscode`, `site`, `realhw`); the release workflow's verify step
re-checks the same 29 against the tag and stops on any mismatch
(`tools/release-workflow.test.mjs` pins the equality). The root
`package.json` (`@play-rho/root`, private) also carries a version field but
sits outside the law — no test reads it, nothing publishes it; it agrees at
0.1.0 today anyway.

**The finding that shapes the stamp: every version already reads 0.1.0.**
The compiler's `VERSION` is `"0.1.0"`, and all 29 version-locked manifests
plus the root declare `0.1.0`. The 0.1.0 stamp therefore needs **no version
bump at all** — the "bump" the general release checklist names (the release
workflow header's step 3) is the law for *later* cuts (0.2.0, prerelease
alphas), where the manifest set must move together with `version.ts`. For
0.1.0 the stamp commit is a documentation move, not a version move.

**Published-to-be vs internal** (counting basis: `tools/public-packages.mjs`
imported and its arrays counted, 2026-12-27):

- 25 public packages ride the registry: `@play-rho/` compiler, runtime,
  resolver, cli, std, lsp, playground, vite-plugin, register, esbuild-plugin,
  webpack-plugin, prettier-plugin-rho (12) plus the thirteen `@rho-libs/`
  source libraries (collections, binary, crypto, decimal, csv, ini, xml,
  graphics, audio, web, nn, kernels, ndarray — 13; 12 + 13 = 25). The count
  agrees with `tools/package-catalog.mjs`'s `LIBRARIES` (13) and with the
  release-gates doc's enumeration.
- 4 version-locked-but-internal packages stay off the registry: `core`
  (private; the generated surface record the compiler embeds), `vscode`
  (private; the extension ships as a VSIX through the release workflow, then
  the Marketplace by hand), `site` (private; GitHub Pages), `realhw`
  (private). Three of them sit in the catalog's `PRIVATE` list; `core` is
  version-locked without being in either catalog list.

**The stamp's exact file list** — what the cut commit must touch, and what it
must not:

| File | The move |
| --- | --- |
| `CHANGELOG.md` | The section header `## [0.1.0] - Unreleased` takes the publication date; the preamble's sentence "the section stays dated Unreleased until it ships" (lines 7–10) is rewritten to the shipped form. A fresh empty `[Unreleased]` section may begin here (the release workflow header's step 2 says to start one) — see the decision point in §5. |
| `packages/site/test/site.test.mjs` | Three hardcoded pins re-key to the dated slug `v0.1.0-<date>`: the `releases` deepEqual (line 4133), the TOC chip text `0.1.0 · Unreleased` (line 4143), and the `[id="v0.1.0-Unreleased"]` selector (line 4185). If a fresh `[Unreleased]` section begins, the one-release assertion (`releases.length === 1`) must become two-release as well. The built-output test derives slugs from the markdown and needs nothing. |
| `SECURITY.md` + `tools/security-policy.test.mjs` | At publication, not before: the Supported-versions section's "pre-0.1.0: master only" statement names the 0.1.0 line, and the test's assertion (`/pre-0\.1\.0/`) moves with it in the same commit — the two must land together or the metadata gate reds. |
| the tag | `git tag -a v0.1.0 -m "rho 0.1.0"` on the stamp commit; the workflow triggers on `v*.*.*`. |

Must NOT be touched by the stamp: any `package.json`, `version.ts`,
`pnpm-lock.yaml` (no dependency moves), `docs/status.md` (generated).

## 2. The changelog's readiness

**Shape: one curated per-release entry, not per-landing narration.** The
changelog is Keep-a-Changelog-formatted with exactly one release section,
`## [0.1.0] - Unreleased` — the whole pre-publication history distilled into
it (counting basis: one `## [` heading and nine `### ` headings, grepped on
this tree). The nine sections in order: Highlights (ten bullets — the
milestone's defining capabilities), Language, Std and libraries, Toolchain
and CLI, Editor and debugging, Performance, Packaging and interop, Docs and
site, Known limitations (which points at the generated status page). There
is no `### Breaking` subsection — the freeze law's subject cannot arise.

**Bilingual parity: the changelog body is English-only by decision.** The
Chinese changelog twin (`CHANGELOG.zh.md`) was removed when the repository's
documents became English-only; Chinese lives only in the site's copy layer.
The parity law that survives for the changelog is the site page's chrome:
`packages/site/src/assets/changelog-copy.ts` carries the en/zh key pairs and
`packages/site/test/copy-parity.test.mjs` holds every copy layer to equal
key sets, no empty values, no invented placeholders (green on this tree;
the release body itself renders English under either chrome, pinned by the
site's browser leg). The stamp touches no copy layer — the dated release
flows through the existing renderer whose slug law already handles dated
headings (`packages/site/prepare.mjs`, `packages/site/test/built-output.test.mjs`).

**The "Unreleased" convention is current.** The changelog's own preamble
states the section stays Unreleased until it ships, and every consumer of
the marker reads both spellings: the freeze check (`## [Unreleased]` or
`## [<version>] - Unreleased`), the site renderer (the `unreleased` slug)
and the readiness ledger's rows V4/V5/C4. The `[Unreleased]` state is the
intended pre-stamp state, not a stale leftover.

**The 0.1.0 entry's skeleton at the stamp** (the entries' content is
owned by the landings still in flight; the skeleton is the stamp's shape, not
committed
here):

```
## [0.1.0] - <publication date>

<the existing intro paragraph, with the preamble sentence rewritten to the
shipped form>

### Highlights            (ten bullets; each landing adds its bullet here)
### Language
### Std and libraries
### Toolchain and CLI
### Editor and debugging
### Performance
### Packaging and interop
### Docs and site
### Known limitations     (stays a pointer at docs/status.md)
```

Every landing still in flight appends its user-visible behavior under the
section its change belongs to — the changelog records what a reader gets,
never how a change arrived.

## 3. The release ledger's freshness (docs/RELEASE-READINESS.md)

The ledger's mechanical rows were re-entered with dated evidence on this
tree (the same commit that carries this note's branch). What moved and why:

- **Section 3's todo count was stale**: it said one open row; the file now
  holds three (the engine-matrix composite; npm-first installation and
  end-user documentation; the website assessment). The header sentence now
  names all three and states that rows for the two new ones join the ledger
  when the work landing them names what it owes the release — no gating
  judgment was made here. The website decision is on record
  ("Keep the website for 0.1.0"); the owner review its acceptance names
  is still the owner's.
- **The engine-matrix composite row (I1) stays pending-lane in the ledger**
  — the work carrying it was still in flight at this writing. Marked
  in-flight in this note, not flipped in the ledger: the row turns green
  when that merge lands and its evidence command passes.
- **Re-run and re-entered with fresh dates**: the metadata gate (8 checks),
  sync-check (**14** rho source packages in sync — the count moved from 12
  because the kernels and ndarray libraries joined the tracked set), the
  pack gate (**120** checks, moved from 108 — the two libraries' pack
  audits), the security-policy gate (5), the build (clean) with the site
  gate riding it, the freeze gate's computable legs (calm across 854
  commits; the syntax index green again — see the cure below).
- **C5 flipped to green**: the lab-notes diet merged (ad5565134); the
  consolidated notes exist and the status-page pin answers 5 pass, 0 fail.
- **The release workflow header's version checklist now names
  `packages/realhw/package.json`** — the verify step always verified it
  (its 29-package list is pinned to `tools/versions.test.mjs`), but the
  header a human follows omitted it. The workflow lockstep pin stays green.

**Two master cures rode this branch** (each its own commit, verification in
the message):

1. The census read three banned-vocabulary hits left by the lint-law
   landing: the disposition-law comment and the lint-parity comment cited
   the working list by number, and the test-gap note's heading spelled a
   work-branch name. All three revoiced to point at
   `spec/internals/diagnostics.md`; the census is green again (3 pass,
   0 fail).
2. The syntax index read red: the npm-first README rewrite dropped the two
   showcased constructs the index cross-checks (the fixed-array spelling and
   the `Show` trait). The README's language paragraph carries both again;
   syntax index 98 pass, 0 fail, and the freeze gate's computable legs pass
   (exit 0). Without this cure the freeze gate — a release gate — would red
   at the cut.

## 4. The composed release runbook (0.1.0)

One ordered path, composed from `docs/release-gates.md` (the gate law and
runbooks), `CONTRIBUTING.md` (the maintainer tarball rehearsal), the release
workflow's header (the mechanized steps) and the readiness ledger (the
per-row evidence). Each stage names the command that proves it.

**Stage 0 — the tree.** Work on `master` after the in-flight work lands. The version
is already 0.1.0 everywhere (§1) — verify with
`node --test tools/versions.test.mjs` (the metadata gate). Nothing bumps.

**Stage 1 — the local gate.** `pnpm build` (ends in the clean-tree check),
`pnpm typecheck`, then the full runner `node tools/release-gate.mjs` on a
quiet machine — the slow legs (the whole suite with its browser, Electron
and soak legs, pack, consumer, site, fuzz, freeze) are the pre-release local
pass the runner exists for. The wall pins inside the suite skip on load by
their own calibration law; a saturated machine is not a red. `--fast` is
the working-loop subset, not the release proof.

**Stage 2 — the local pack rehearsal.** `node --test tools/publish.test.mjs`
packs and audits all 25 public packages (published semver, no `workspace:`
surviving, the files whitelists, the tarball install serving std) — this is
the full-set verification. CONTRIBUTING's ten-tarball recipe (pack the CLI's
closure into `/tmp/rho-packs`, install all ten in one npm command into a
bare consumer) is the human-visible rehearsal of the same ranges the gate
checks mechanically — ten of the 25 packages, by design, the set a CLI
consumer resolves. Optionally rehearse the publish path itself: run the
Release workflow by hand (`workflow_dispatch`, `dry_run` on) — npm dry-run
through pnpm in three shards, the tarball smoke, no registry write, no
credentials, no GitHub Release.

**Stage 3 — the changelog stamp** (the file list in §1). Re-date the 0.1.0
section; rewrite the preamble sentence; re-key the three site-test pins; run
`node --test tools/syntax-index.test.mjs` and the site's fast suite to see
the re-key green. The decision point: a fresh empty `[Unreleased]` section
either begins at this commit (the workflow header's general rule; the site's
one-release assertion then expects two releases) or the convention starts
with the first post-release landing (the freeze check passes either way —
with no `[Unreleased]` heading at all its leg reads trivially calm). The
pre-release freeze proof: `node tools/freeze-check.mjs` exit 0 with full git
history.

**Stage 4 — commit, tag, push.** The stamp commit, then
`git tag -a v0.1.0 -m "rho 0.1.0"`, then push `master` and the tag. The push
needs the owner's preconditions first (the ledger's owner rows): the
repository pushed, Actions enabled, `NPM_TOKEN` configured with publish
rights to both scopes (`@play-rho` and `@rho-libs`).

**Stage 5 — the Release workflow** (`.github/workflows/release.yml`, on the
tag push): test on both supported Node lines with the pinned wasm toolchain →
the full gate with fetched history → the VSIX packaged and
clean-profile-activated → the publish shards (resumable; each package's
version probed on the registry first, a re-run never publishes twice; 0.1.0
is a plain version so the dist-tag is `latest`) → the registry install smoke
importing every public package FROM the registry → the GitHub Release with
the tarballs and the `.vsix` attached. A failed shard resumes where it
stopped.

**Stage 6 — the hand steps after the workflow.** The SECURITY.md
supported-versions flip with its test (same commit); the VS Code Marketplace
publish from `packages/vscode`; the decision records (the freeze rule's
review, cadence and dist-tags, engine floors, the support window); the
quiet-machine walls re-take before quoting performance numbers publicly.

## 5. Gaps named (not invented, not filled)

Re-entered 2027-01-02 (the parking lane's sweep, each gap re-checked
against the current tree): gaps 1, 2, 3 and 5 are answered on master.
Gap 1: the stamp file list lives in `docs/release-gates.md` ("The 0.1.0
stamp's exact file list") — the promotion this gap asked for. Gap 2: the
fresh-`[Unreleased]` fork resolved the way the fold prepared it — a
fresh empty `[Unreleased]` restarts above the staged release, the site's
pins re-keyed to the two-release shape in the same merge. Gap 3: the
SECURITY flip's pair law has its row in the file-list table (the test
moves in the same commit, or the metadata gate reds). Gap 5: the
engine-matrix composite is green (readiness row I1, the first composite
run recorded in its evidence cell). Gap 4 rides row O7 by design (the
first-release review; `spec/versions.md`'s open-owner-decisions section
holds it). Gap 6 stays open and now sits on the cut plan's
open-questions list — the cut-day list the owner-decision ledger
promised it to.

1. **The stamp is not fully mechanical from the shipped docs.** The exact
   file list is spread across the workflow header's step 2–3, the
   release-gates doc's owner step 2 and the ledger's V4/V5/C4 rows, and no
   document named the site-test re-key or the SECURITY.md/test pair before
   this note. §1's table is the missing list; whether it should live in the
   release-gates doc permanently is an owner call.
2. **The fresh-`[Unreleased]` decision point** (Stage 3) is a real fork with
   a test consequence, and the workflow header's step 2 and the site test's
   one-release pin currently disagree about what the post-stamp changelog
   looks like. Either choice is fine; it must be made once, at the stamp.
3. **SECURITY.md's supported-versions flip has no ledger row.** V5/C4 cover
   the changelog move only; the security flip is a publication-moment edit
   this note carries in §1's table. A row for it is an owner decision.
4. **The freeze gate's 14-day rule is flagged legacy by its own row** and
   awaits the first-release review (the ledger's owner row O7's list) — the
   runbook above executes it as-is; retiring or keeping it is the owner's.
5. **The engine-matrix composite is in flight** (another effort carries it;
   the ledger's I1 row stays pending-lane). The gates do not depend on it;
   the Firefox matrix cells publish from its first green run.
6. **CONTRIBUTING's ten-tarball recipe covers 10 of 25 public packages by
   design** (the CLI consumer's closure). Nothing says in one place that the
   pack gate is the full-25 verification while the recipe is the
   human-visible rehearsal — this runbook's Stage 2 states it; promoting
   that sentence into CONTRIBUTING is an owner call.

## 6. Verification legs run for this note (2026-12-27, this tree)

| Leg | Command | Result |
| --- | --- | --- |
| Version law | `node --test tools/versions.test.mjs` | 8 pass, 0 fail |
| Sync-check | `node tools/sync-check.mjs` | GREEN — 14 rho source packages in sync |
| Pack gate | `node --test tools/publish.test.mjs` | 120 pass, 0 fail |
| Prose audit | `node tools/prose-audit.mjs` | 0 findings |
| Prose-audit pins | `node --test tools/prose-audit.test.mjs` | 11 pass, 0 fail |
| Census | `node --test tools/census.test.mjs` | 3 pass, 0 fail (after the cure) |
| Doc drift | `node --test tools/doc-drift.test.mjs` | 7 pass, 0 fail |
| Doc links | `node --test tools/doc-links.test.mjs` | 4 pass, 0 fail |
| Syntax index | `node --test tools/syntax-index.test.mjs` | 98 pass, 0 fail (after the cure) |
| Freeze | `node tools/freeze-check.mjs` | PASS, exit 0 (legs 1+2) |
| Security policy | `node --test tools/security-policy.test.mjs` | 5 pass, 0 fail |
| Gate parity | `node --test tools/release-gates.test.mjs` | 10 pass, 0 fail |
| Workflow lockstep | `node --test tools/release-workflow.test.mjs` | 14 pass, 0 fail |
| README fences | `node --test tools/readme.test.mjs` | 14 pass, 0 fail |
| Status page | `node --test tools/status-page.test.mjs` | 5 pass, 0 fail |
| Build | `pnpm build` | exit 0, clean-tree line |
