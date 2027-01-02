# Production-ready release gates

> **Maintainer documentation.** This page is the release driver's working
> manual, not user documentation: it states the release law, and any
> readings quoted beside it are dated observations re-entered from the
> cited commands' own output, never numbers a reader should trust as
> current. The user-facing answer to "what is verified in this tree" is
> [the status page](status.md), which regenerates from the probe registry.

This document is the repository's concrete, runnable answer to "what must
pass before we call a release production-ready?". It replaces the proposed
sketch with the real list: every gate names the exact command that verifies
it, and one runner executes them all in order:

```bash
node tools/release-gate.mjs          # every gate, in sequence
node tools/release-gate.mjs --fast   # everything but the slow gates
node tools/release-gate.mjs --list   # the table below, then exit
```

The list is a *tested* doc, not prose: `tools/release-gates.test.mjs` keeps
this file and the runner's gate table in lockstep — a gate added to one and
not the other fails the suite — and pins that every command named here
actually exists in the repository.

## How a gate is judged

Every entry is one of three classes, and the class decides what a red means:

- **Gate** — release mechanics. A red gate means the tree is not shippable:
  the runner exits nonzero and the next human step is a fix, not a judgment
  call.
- **Record** — a readiness *measure* read from committed data. A red record
  is reported loudly but does not fail the run, because the remedy is the
  owner's roadmap call (performance work, adoption, review), not a release
  mechanics fix. The exit criterion — "the gates above are either met or
  listed as not met, with their current numbers" — is satisfied by these
  records and the runner's report.
- **Owner steps** — things only the owner can do (publishing, marketplace,
  external relationships). The runner never executes them; they are listed
  at the bottom so the whole release path lives in one document.

## The gate list

| id | class | command | what it proves |
| --- | --- | --- | --- |
| `build` | gate | `pnpm build` | Every package compiles, and the website builds from live repository data — and the tree stays clean (the build-hygiene law: a clean build leaves `git status` clean): the build ends in `tools/build-tree-clean.mjs`, which refuses when `git status` carries a `.rho.d.ts` trace — the signature of either an ignore rule that lost its writer (the bundler plugins' declaration passes drop sidecar declarations beside every `.rho` they walk; the declaration law makes source-side `.rho.d.ts` a gitignored convenience) or a tracked fixture declaration a foreign generator overwrote — naming the files and the cures. |
| `typecheck` | gate | `pnpm typecheck` | Every package's `tsconfig` accepts its own sources (`tsc --noEmit`), the website's included. |
| `probes` | gate | `node tools/claimcheck.mjs` | One probe per language claim, compiled and run through the real pipeline with the leak check; the tally must read `RED=0` with `GREEN` > 0 (the runner reads the tally, since the probe script itself always exits 0). |
| `metadata` | gate | `node --test tools/versions.test.mjs` | The release-metadata law: every package declares the compiler's `VERSION`, MIT `LICENSE` copies match the root, `files` whitelists are exact, internal ranges use the `workspace:^` protocol, non-publishable packages stay private. |
| `sync-check` | gate | `node tools/sync-check.mjs` | The materialization law, strict: every tracked rho source package (`@play-rho/std` and the `@rho-libs/*` source libraries — the set is `tools/package-catalog.mjs`'s `LIBRARIES`) answers `rho sync --check` green — the `package.json` beside `rho.toml` still carries the manifest's publication projection on the fields the projection owns (identity: name, version, description, license; `files`; `dependencies`). The authored npm-surface fields the workspace maintains in the same files (scripts, engines, keywords, repository and anything else the projection does not own) are outside the drift contract — rho.toml is the authored authority, the materialized copy is a generated cache. `exports` sits outside the drift check's reading too, but under a harder file law the metadata and pack gates hold: a pure rho source package authors no JavaScript surface, so its tracked `package.json` carries no `exports` table at all (a `.rho`-reaching entry would expose the staged sources to npm's module resolution), and only a genuinely mixed package — one whose authored `package.json` spells a JS facade pointing at compiled artifacts — merges its surface under the pack gate's mixed-package rules. |
| `security-policy` | gate | `node --test tools/security-policy.test.mjs` | `SECURITY.md` exists beside the changelog and states the private reporting channel (the repository's own GitHub flow, public reporting refused), the supported-versions law (the `0.1.0` line: fixes land on the line), the response windows and the coordinated-disclosure law — and this checklist's row names the file. |
| `bench-programs` | gate | `python3 tools/memwatch.py run --timeout 3600 -- node lab/bench-run.mjs` | Every program in `lab/kernels/bench/` compiles, runs, computes its pinned result, and leaves zero live objects. |
| `suite` | gate | `pnpm test:all` | The whole test corpus: every repo-level `tools/*.test.mjs` except the Chrome contract legs and the ndarray suites (the ndarray leg rides its own wrapper in the same script), every package's fast suite (each `test:fast` is the package's own suite minus the leg a slower script owns — the compiler's soak pins, the site's Chrome page test, the vite plugin's Chrome E2E), std drivers (happy and malformed paths), every `examples/*.rho` and `examples/projects/*` project, every README `rho` block, the demo tree's pins, the reliability contracts (soaks, reproducible builds, trap records, the ABI-mismatch refusal) and the pack, consumer and metadata gates alongside. `pnpm test:all` composes the fast default suite (`pnpm test`) with the browser legs (`pnpm test:browser`, which skip cleanly without a Chrome), the Electron desktop-demo smoke (`pnpm test:electron`, which skips cleanly without an Electron binary) and the compile-scaling soak pins (`pnpm test:soak`). The gate's verdict reads the run's own skip summaries: a release run tolerates zero named-guard skips — any skip fails the gate with every skipped leg's named line enumerated (a browser to install, a machine to re-run quiet), so legs cannot vanish from a release run silently. |
| `pack` | gate | `node --test tools/publish.test.mjs` | Each public package — the set is `tools/public-packages.mjs`'s `PUBLIC` list, the one catalog the pack gate, the release workflow and the docs all read (`tools/release-workflow.test.mjs` pins the workflow's lists to it) — packs with `pnpm pack` into a tarball holding only shipping files, with published semver (no `workspace:` survives), a JavaScript surface where one is authored (resolvable `exports`/`bin` entries — none for the pure rho source packages, whose publication surface is rho source through `rho.toml`), README and LICENSE aboard — the rho source packages ship their authored `rho.toml` and `src/` tree beside them, and the CLI tarball carries no library trees — and a tarball install into a bare prefix serves a declared `@play-rho/std` dependency (an undeclared std import refuses naming the declaration and install steps). `rho pack` stages every rho source package's publication from its `rho.toml` alone: the manifest, the generated `package.json` projection (identity, actual npm dependencies, no `.rho` exports), the sources, the README and the license — and the authored-surface merge refuses a `.rho`-reaching `exports` entry for any package, pure or mixed. |
| `consumer` | gate | `node --test tools/libpack.test.mjs` | The packaged-library proof: two `rho build --lib` artifact sets, packed and installed together, accepted by `tsc --strict`, refused on a mis-typed call, run by Node with values crossing both boundaries — plus the bare-prefix instantiation law. |
| `isolated-consumer` | gate | `node --test tools/isolated-consumer.test.mjs` | The truly isolated consumer proof: a packed rho library installs into a consumer created under the OS temp dir — never under the repository, so Node's upward resolution walk cannot reach any workspace `node_modules` — with an empty `NODE_PATH`, a fresh npm cache and offline installs. The tarball alone installs, typechecks strict, runs under Node with pinned values, bundles with esbuild and runs the bundle (the standalone default's glue imports nothing outside its own tarball — the gate's self-containment probe reads the installed package's imports, so a shape that regresses skips those legs by name); the shared variant (the `--shared` package with the packed `@play-rho/runtime` tarball installed alongside) runs the same story through the declared runtime. The same zero-skip verdict rides this gate: the load-gated spawn legs' skips enumerate in the failure text, never pass silently. |
| `site` | gate | `python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 -- pnpm --filter @play-rho/site build` | The website builds from live data only: bench tables from `lab/results/baseline.json` (a stale or malformed record fails the build), the spec/style/changelog renderers, the compiled cards. Nothing ships that was not generated or tested here. |
| `fuzz` | gate | `pnpm fuzz` | The seeded compiler fuzz (grammar generation, mutation, stress, multi-file projects) and the formatter invariants: `fmt∘fmt` idempotence and the never-lose-a-comment law. The `pnpm fuzz` script launches `node tools/fuzz.mjs` through the memory-bounded runner (`tools/memwatch.py run`, AGENTS.md's law); a runner breach is a finding to record with its seed, never a window to silently resume. |
| `freeze` | gate | `node tools/freeze-check.mjs` | The legacy release-calm check the runner still executes: the changelog's unreleased section (`[Unreleased]`, or `[<version>] - Unreleased` once the content is settled under its one version name) free of breaking entries (the `### Breaking` subsections) for 14 consecutive days — read from the changelog's own git history, so a shallow checkout cannot pass it — and the syntax index green (`node --test tools/syntax-index.test.mjs`). Its third leg is `node tools/release-gate.mjs` green. This 14-day rule predates the current open release scope: it is not a committed 0.1.0 or 1.0 freeze policy, and the gate should be reviewed with the first real release decision rather than treated as a settled version law. |
| `numerical` | gate | `node lab/numerics/gate.mjs --verdict lab/results/numerics-census.json` | The numerical performance contract's two promise floors, judged from the current census record (the verdict recomputes every promise verdict from the record's own readings through the same bar resolution the contract generator used — `lab/numerics/schema.mjs`'s `floorBarFor` — so a stale table cannot masquerade, and the record is the whole input: no measurement, no build): scalar parity at most **1.10x** of the JS TypedArray twin of the same work, and an accelerated row at least **2.5x** over its own SIMD-off twin or, for the memory-bound band, within **1.5x** of the memory copy of the same bytes — the group's rule (`spec/internals/numeric-surface.md`, section 18), and the floors hold the cut. The verdict prints one record-stamp line (the record's own date and tree beside the tree the verdict ran under), one line per missed floor naming its row, one line per finding, then one tally line; any promise miss fails the gate, an unmeasured promise row fails it (the gate never skips a row — an unjudged promise is not a pass), any finding in the judged record fails it — a broken wall reading or an unfiled promise miss means the record did not judge clean, and a record that did not judge clean does not verify green even when every promise floor held — and a record that cannot be read fails it at the spawn: an unrun gate is red, never green. The freshness law: the gate holds the record's tree stamp against the judged tree's history — the record's tree must be the judged commit itself or an ancestor of it (the records commit after the take, so ancestry is the landing shape) — and a record taken on a different tree, one that names no tree, or a verdict that cites no stamp all read red as stale: green only ever reads from a fresh record — the ledger's numerical group goes green from nothing else. The lawful cure of a stale red is the re-take (a fresh census take through `lab/numerics/numerics-run.mjs`, quiet-gated per `lab/notes/wall-measurement-recipe.md`), never a stamp edit; a shallow checkout cannot pass the freshness leg for the same reason the freeze leg's changelog history cannot — the release run fetches full history. Compute-heavy rows keep the Rust-wasm band (floor 3) exactly as the record scopes them — that band's floor is not this gate's. The planted-breach proof rides in `tools/release-gates.test.mjs` (the verdict's `--plant` scales one named row's scalar arm 1.5x in memory over the committed record and the verdict must turn that row to `miss (planted)`, which the gate's verify reads, alongside the findings-and-freshness law pins on fabricated verdict output and the spawn-level unrun pins — a verdict whose record cannot be read, or is not a census record, exits 1 naming the refusal, so the runner's spawn FAIL fires and an unrun gate can never read green). The quiet-window law lives at the take, because this verdict judges the record and never measures: the comparisons the record carries were taken by the walls-retake law — the calibration kernel healthy and the 1-minute load average under the recipe's bar (`lab/walls-retake.mjs`'s quiet gate; `lab/notes/wall-measurement-recipe.md`) — and the record stamps its window beside every reading (`loadAverageAtStart` and the per-round `calibrationRatios` blocks, a burst-bar-poisoned round named there). A take that could not run — an unhealthy machine, no quiet window — writes nothing, leaves the record stale and this row red through the freshness law: unverified is not green, and the row never reads green from a window the record does not name. The fast suite's live ratio pins are the regression detectors under the calibration and load laws that this gate deliberately does not duplicate, and CI gates them on every push through `pnpm test`: `tools/kernels-perf.test.mjs` (each accelerated arm against its SIMD-off twin and against its plain-loop twin), `tools/jsparity.test.mjs` (the calibrated JS-parity fast subset — it gates where the committed record carries a per-(engine, architecture) parity floor and prints the fresh reading where it does not, never writing a record), and `tools/numerics.test.mjs` (the live plant pins and the surface drift guards). The nightly full matrix — the whole operation table on both engines, the reference and the boundary records — rides `.github/workflows/engine-matrix.yml`'s `numerics-matrix` job, whose law `docs/engine-matrix.md` carries. |
| `perf-record` | record | `node tools/release-gate.mjs --only perf-record` | The committed lab record (`lab/results/baseline.json`) judged against the perf law: every kernel within 1.5x of Rust on V8. The runner prints each kernel's current ratio; a red kernel is perf work owed (a roadmap item, tracked in `spec/roadmap.md`), not a release-mechanics failure. |

CI (`.github/workflows/ci.yml`) carries the fast legs on every push to
`master` and every pull request —
build, typecheck, the fast suite (`pnpm test`), the claim probes and
the bench-programs leg (`lab/bench-run.mjs` under the memory-bounded
runner, the gate row's command) — and installs the pinned wasm toolchain first:
wasmtime, wasm-tools and binaryen's wasm-opt, each a pinned release
download verified against its sha256 before the suite runs. The wasm-opt
pin rides a version-aware flag law in `packages/cli/src/wasmopt.ts`: on
binaryen >= 131 the CLI pins the compact-import-section emission off
(`--disable-compact-imports` right after `--all-features`) — `--all-features`
turns that proposal on, the binary writer re-encodes the import section
into the proposal's compact format from v132 on
(WebAssembly/binaryen#8926), and neither engine on the matrix (Node/V8,
wasmtime) implements the proposal yet, so the module fails
`WebAssembly.validate` and the CLI's validate-after-opt guard refuses it —
exactly what the guard caught when CI first ran binaryen 134. Before v131
the flag does not exist and the command line is untouched; the CLI suite
pins the law with argv-recording fakes against both version shapes. The
engine
legs that skip-if-absent on a developer machine (the wasmtime parity and
reliability legs, the component embed, the `--wasm-opt` builds) therefore
execute in CI; a broken download fails the toolchain step, never a silent
skip. The `isolated-consumer` gate rides the fast suite
(its npm/tsc spawn legs cost seconds and skip with a named line on a
saturated machine — the load gate the other spawn-heavy tool files pay).
The machine reporters have their own CI leg
(`.github/workflows/reporters.yml`, the same triggers): it runs the
compiled CLI over the repo's own surfaces — the example project's test
suite, its files under lint — writing the JUnit and JSON test documents
and the SARIF and JSON lint documents, structurally checks the four
documents with `tools/reporter-docs.mjs` (they parse, the shapes the
schemas promise hold, the declared counts agree with the elements) and
uploads the JUnit and SARIF as artifacts for a consumer workflow to pick
up. The slow
gates (`suite` with long soaks, `pack`, `consumer`, `site`, `fuzz`) are the
pre-release local pass the runner exists for, with the legacy `freeze` gate
beside them (it reads the changelog's local git history, so a shallow
checkout does not carry it); `RHO_SOAK_LONG=1 node --test
tools/reliability.test.mjs` is the minutes-scale soak behind `suite` for a
machine that wants it.

A tag build (`.github/workflows/release.yml`) is not a fast subset — it
runs this whole runner (`node tools/release-gate.mjs`, with full git
history for the `freeze` leg, the Electron demo's toolchain installed so
its smoke window launches, and the pinned wasm toolchain aboard), beside
the fast suite on both supported Node lines. The publish path the same
workflow runs is the next section's runbook 2, mechanized: bounded
resumable shards, a hand-run dry-run rehearsal, and the registry
install/import smoke after the publish.

## The readiness record

The readiness measures that are records, not gates, with their state at the
time this list was written. Numbers are never frozen here — the runner's
`perf-record` report, `lab/results/baseline.json` and the website's `/bench`
page are the sources of truth.

- **Kernel performance (≤ 1.5x of Rust on V8).** Met by all four
  kernels on the committed record (`lab/results/baseline.json`; the
  runner's `perf-record` report prints each kernel's current ratio, and
  `lab/README.md`'s baseline section carries the measurement-method
  statement). The quiet-window
  preconditions in `lab/notes/wall-measurement-recipe.md` are the bar for
  the published numbers, and a red line in the runner's perf report
  remains this record's failure signal.
- **The engine matrix.** Published on the website's `/bench` page: the
  engines the committed record actually exercised (Node/V8 and wasmtime,
  versions as recorded), and the WebAssembly feature surface rho's output
  requires, with the SIMD floor the compiler itself documents and builds
  around (a features list omitting `"simd"` for engines below it). The
  Firefox, Safari and JSC
  legs are not measured yet (open roadmap work, tracked in
  `spec/roadmap.md`); the matrix honestly reports them unmeasured rather
  than borrowing numbers. A "stated bound on the other engines" is still
  an owner decision (the last section below).
- **Interop adoption outside the repository (≥ 3 projects).** Not met: the
  count is zero. Nothing can be done about it inside the repo except
  publish, which is an owner step.
- **Security review of the boundary.** Done (2026-12) as
  `spec/internals/security-review.md`, scoped to the host/CLI/glue boundary: module
  bytes through `instantiateRho`, the WASI shims' iovec handling, the
  generated glue's module pair, and the CLI's run path. Every probed hole
  is fixed with a pin (the ABI version walk's bounds law, the shims'
  iovec law, the glue's `RhoAbiMismatch` pair guard, the trap-record
  read's bounds corner) or listed as an accepted risk with its reason;
  the mechanical contracts the row already named green — the boundary
  fuzz in `tools/boundary-fuzz.test.mjs`, the argument-validation laws in
  `packages/cli/test/web.test.mjs`, the soak and leak oracles — stay
  green with the fixes in. The review's risk 6 (the browser legs were
  reviewed by reading, not probed under Chrome) is closed: the recorded
  adversarial corpus of the boundary fuzz now runs through the production
  glue in headless Chrome (`tools/security-corpus-chrome.mjs`, riding
  `pnpm test:browser`, which skips cleanly without a browser) and asserts
  the same refusals Node answers, call for call.
- **The versioning policy.** `spec/versions.md` keeps only the rules the
  tree relies on: the one toolchain version, per-package semver meanings,
  the ABI format-version law, the std package rules and deprecation. Release
  cadence, dist-tags, supported-engine floors, the support window and any
  1.0 line are open owner decisions there — the 0.1.0 scope is not fixed,
  and the legacy `freeze` gate above is not a substitute for a policy. The
  mechanical checks stay: version alignment (`tools/versions.test.mjs`), the
  pack audit, the ABI-mismatch tests, and the API-stability tool
  `rho api diff <from.wasm> <to.wasm>`, which diffs two builds' public
  surfaces (the `rho_abi` section's export, type and import tables) and
  classifies every change as breaking, additive or patch, exiting 0 only
  for additive/patch (`packages/cli/test/api-diff.test.mjs` pins the
  classification on real modules).

## The owner's steps

The runner stops at the border. What follows is the owner's alone, and the
mechanized form already lives in `.github/workflows/release.yml` (whose
header is the per-release checklist). This document is the release path's
one document: the gate list above, the readiness record, these steps and
the stamp table below carry the whole law between them. No separate ledger
tracks where every row stands — the runner's own report and the committed
records (`lab/results/*.json`) are the sources of truth for the current
state, and each is fresh-stamped or red by its own gate's law.

1. The owner decides that a release is being cut and scopes it. The gate
   run above should be green (`node tools/release-gate.mjs`); no 0.1.0/1.0
   freeze date or 14-day calm rule is currently a committed policy — the
   legacy `freeze` gate is only a checklist item pending review.
2. The changelog move and the version bump across every version-locked
   manifest and the compiler's `VERSION` (the release workflow verifies the
   whole set against the tag and stops on any mismatch; the set is
   `tools/versions.test.mjs`'s `PACKAGES`, and the workflow's verify list
   equals it — pinned by `tools/release-workflow.test.mjs`).
3. Tag and push; the Release workflow publishes every public npm package
   with `pnpm publish` (which substitutes the `workspace:^` ranges —
   plain `npm pack` does not, so release tarballs are always pnpm-built;
   that is the law `tools/publish.test.mjs` pins). Its publish and pack
   lists equal `tools/public-packages.mjs`'s public list — the same
   packages `tools/publish.test.mjs` packs and audits — and that
   equality is pinned by `tools/release-workflow.test.mjs`. The workflow also packages
   the VS Code extension as a `.vsix` and attaches the artifacts to the
   GitHub Release.
4. The VS Code Marketplace publish of the `.vsix`.
5. The decisions only the owner can make: the supported-engine minimums
   once the matrix legs are measured, the support window for old versions,
   whether/when a 1.0 line or editions exist (none is assumed), and the word
   to actually publish.

### The 0.1.0 stamp's exact file list

What the 0.1.0 stamp moved, and what it must not touch. The changelog,
site-test and security-policy moves have landed (the section header is
`## [0.1.0] - 2027-01-02`, a fresh empty `[Unreleased]` section rides above
it, and the pins below read the dated values); the annotated tag is the
one piece that waits on publication:

| File | The move |
| --- | --- |
| `CHANGELOG.md` | Done: the section header `## [0.1.0] - Unreleased` took the publication date, the preamble's sentence "the section stays dated Unreleased until it ships" was rewritten to the shipped form, and a fresh empty `[Unreleased]` section began at the stamp. |
| `packages/site/test/site.test.mjs` | Done: the three hardcoded pins re-keyed to the dated slug `v0.1.0-2027-01-02` — the `releases` deepEqual, the TOC chip text, and the release selector — and the one-release assertion became two-release (`releases.length === 2`, the fresh `[Unreleased]` fork riding above the dated release). The built-output test derives slugs from the markdown and needed nothing. |
| `SECURITY.md` + `tools/security-policy.test.mjs` | Done: the Supported-versions section names the `0.1.0` line (fixes land on the line), and the test's assertion moved with it in the same commit — the two landed together. |
| the tag | `git tag -a v0.1.0 -m "rho 0.1.0"` on the stamp commit; the workflow triggers on `v*.*.*`. Still to make at publication. |

Must NOT be touched by the stamp: any `package.json`, `version.ts`,
`pnpm-lock.yaml` (no dependency moves), `docs/status.md` (generated).

## The publishing runbooks

Four artifacts publish, each with its own runbook. Every step names the
workflow or command that runs it — the steps here are the ones
`.github/workflows/release.yml` executes (for the toolchain) or the ones
the gates prove (for a library), not a parallel fiction. The gate
run (`node tools/release-gate.mjs`) precedes all four; its `pack` and
`consumer` rows are the tarball laws these runbooks cite.

### Runbook 1 — a program: `rho package`'s zip

For shipping a rho *program* (sources a consumer runs), the artifact is the
project zip `rho package` writes, and the flow is:

1. From the project root (or naming it): `rho package [<dir>]`. The command
   writes `target/package/<name>-<version>.zip` — `<name>`/`<version>` from
   the manifest's `[package]`.
2. The zip's shape is fixed and pinned by the CLI's own pins
   (`packages/cli/test/cli-dx.test.mjs`): the built module, the project's
   sources, the manifest, and **only the used** `[dependencies]` sources at
   their project-relative paths — a dependency file no import reaches stays
   out. There is no registry resolution, no git resolution and no lockfile
   in the archive: installing dependencies is npm's job and stays there.
3. Ship the declarations with it when the manifest's `[build] dts = true`
   says so; `package` defaults to the release profile when the manifest
   defines `[profiles.release]`.
4. A consumer unpacks it anywhere and `rho run`s the project it becomes —
   or runs the shipped module as it stands (`rho run <name>.wasm`). The
   command's own last line announces exactly that; the pin holds the
   announcement to the run law.

A *binary* distribution (a compiled `*.wasm` and its `rho_abi` section — no
intermediate form ships) is the library artifact set's runbook:
`rho build --lib` writes the module, the declarations, the `abi.json`, the
generated glue and the package manifest as an npm package. The default
shape is the standalone, self-contained package: the static module, a glue
that carries its runtime machinery in the file and initializes the sibling
wasm once at import, direct named exports over the module object default,
and a complete package.json from the `[package]` table — one tarball
carrying everything. `--shared` keeps the dynamic-core shape: the module
imports the shared `rho.core` surface, the loader's `options.core` stays
the override law, and a load without one creates the default core through
the `@play-rho/runtime` package the skeleton declares (`--both` adds the
explicit-core loader beside it at `./core`). The artifact sets' proofs are
the consumer gates: `node --test tools/libstandalone.test.mjs` installs
one standalone tarball into a bare system-temp prefix (no repo, no
`NODE_PATH`, nothing above it) and runs the strict-TypeScript, Node,
esbuild-browser and esbuild-worker legs; `node --test
tools/isolated-consumer.test.mjs` runs the same isolation against the
release surfaces' sample library — the tarball-alone variant runs whole
under the standalone default (its self-containment probe reads the
installed package's own imports), the shared variant installs the packed
`@play-rho/runtime` tarball alongside; `node --test
tools/library-publish.test.mjs` is the publish proof — `npm publish`
against a local registry fixture, `npm install` FROM that registry, the
declared runtime resolving, the program running; and `node --test
tools/libpack.test.mjs` packs and installs two `--shared` sets together,
accepted by `tsc --strict`, run by Node with values crossing both
boundaries. The publish path a third-party library takes is Runbook 4.

The *component* distribution is the third artifact set: `rho build
--component` (or `[build] component = true`) writes the component pair —
the binary component at the output path and its world beside it (one
`.wit` file on a library build, the `deps/` layout on a
`wasi:cli/command` build) — the artifact the rest of the component-model
world (wasmtime, Spin, wasmCloud, hosts and components in any
component-model language) loads. The embed is an offline tool step like
`--wasm-opt`: it resolves `wasm-tools` (`RHO_WASM_TOOLS`, `$PATH`, the
Homebrew locations) and refuses with the install hint when absent — the
component IS the artifact, there is no plain shape to fall back to. The
world's namespace is a producer convention the manifest owns
(`[package] namespace`, default `rho`); the carried set and the refusal
laws are the capability page's `component` row, and the adapters' trust
facts are the security review's component section. Two builds of one
module are byte-identical (the pair's pin,
`packages/cli/test/component.test.mjs`).

### Runbook 2 — the toolchain: the npm packages

The npm publication is `.github/workflows/release.yml`, and it runs on the
tag push. Release cadence and dist-tags are open owner decisions in
`spec/versions.md`, not fixed law; the mechanics below are what the
workflow does, and `tools/release-workflow.test.mjs` keeps it in lockstep
with the package catalogs.

1. The workflow builds and tests the tagged tree on the supported Node
   lines (`pnpm build`, `pnpm typecheck`, `pnpm test`,
   `node tools/claimcheck.mjs`, with the pinned wasm toolchain installed so
   the engine legs execute), runs the full gate (`node
   tools/release-gate.mjs` — the whole list above, from the slow suite with
   its browser, Electron and soak legs through `fuzz` and `freeze`, with
   full git history fetched so the changelog leg can run), and only then
   does anything publish-side start. Every publish job verifies every
   version-locked manifest and the compiler's `VERSION` — read from
   `packages/compiler/src/version.ts`, the single source of truth — against
   the tag, and stops on any mismatch. The verify list equals
   `tools/versions.test.mjs`'s `PACKAGES` (the public packages
   plus `core`, `vscode`, `site` and `realhw` — the manifests that ride the
   one-version law without riding the registry).
2. **Every package in `tools/public-packages.mjs`'s `PUBLIC` list is wired
   to publish** — the one catalog the pack gate, the release workflow and
   the docs all read, and the same set `tools/publish.test.mjs` packs and
   audits. The workflow carries no copy of the list: the publish and pack
   steps run `tools/publish-packages.mjs`, which reads that catalog, and
   the delegation is pinned by `tools/release-workflow.test.mjs`. The
   private packages (`site`, `vscode`, `realhw`) stay out of the registry.
   pnpm substitutes the `workspace:^` ranges — plain `npm pack` does not,
   so release tarballs are always pnpm-built; that is the `pack` gate's law
   (`node --test tools/publish.test.mjs`): published semver, no
   `workspace:` surviving, resolvable `exports`/`bin`, README and LICENSE
   aboard, and a tarball install into a bare prefix serving the shipped
   std. Each package's `prepack` hook builds its own closure (the package
   and its declared workspace dependencies) before its tarball leaves the
   machine — no workspace-wide hook per package, so the publish jobs stay
   inside their timeouts.
3. The publish runs as three bounded shards (a job matrix with its own
   timeout each) over the one catalog. `tools/publish-packages.mjs` asks
   the registry (`npm view`) for each package's exact version first and
   skips the ones already there — a failed run resumes where it stopped,
   and a re-run never publishes a version twice. A registry that cannot
   answer fails the run loudly instead of reading as pre-publication. The
   dist-tag derives from the version: a prerelease version (the hyphen)
   publishes under `--tag alpha`, a plain version under npm's default
   `latest`, so a prerelease never becomes a consumer's default install.
   That is an implementation choice in the driver today, not a committed
   policy; nothing is on npm yet.
4. The whole publish path rehearses without a release: run the workflow by
   hand (workflow_dispatch, `dry_run` on). The shards pass npm's dry-run
   through pnpm — the prepack builds, the pack, the manifest checks, no
   registry write, no credentials — the install smoke then consumes the
   packed tarballs instead of the registry, and no GitHub Release is
   created.
5. After a real publish, `tools/registry-install-smoke.mjs` installs the
   released version of every public package FROM the registry into a fresh
   temp consumer and imports it (a bin-bearing package proves its bins with
   shebangs instead — importing one would execute it; a pure rho source
   package proves its `rho.toml` and source tree). Before the first
   publication the registry has no versions yet, and the smoke skips every
   package by name — a printed skip, never a silent pass; the job that runs
   it says so in its comments. The tarball rehearsal (`--tarballs`, what
   the dry-run feeds it) is the same consumer law against the packed
   output, and `tools/registry-install-smoke.test.mjs` holds the script to
   both shapes offline.
6. The workflow packages the editor extension (runbook 3), and creates the
   GitHub Release with the `.vsix` and the tarballs attached.

Before any tag: decide the release scope (open), move the changelog's
`[Unreleased]` into the release's section, and run `rho api diff <previous>
<candidate>` — exit 0 means only additive/patch changes; a breaking entry
must carry its changelog note and the classification of record.

### Runbook 3 — the editor: the Marketplace package

The editor extension lives at `packages/vscode` — `publisher: play-rho`,
`name: rho`, `private: true` (it never joins the npm publication; the
`pack` gate's law keeps the website and the extension out of the
registry). The extension is SELF-CONTAINED by construction: the build ends
in an esbuild bundle (`packages/vscode/scripts/bundle-extension.mjs`) that
inlines the extension's own modules and its client runtime
(`vscode-languageclient`) into the one `dist/extension.js` the manifest's
`main` names — the archive ships no `node_modules` and its manifest
declares no runtime dependencies, so a fresh machine that installs the
`.vsix` needs nothing but the editor. The flow:

1. The Release workflow packages it with the PINNED `@vscode/vsce` (an
   exact devDependency; `pnpm --filter rho package:vsix` runs it with
   `--no-dependencies`, the payload governed by the manifest's `files`
   whitelist: the bundle, the static contributions, the metadata files).
   The fast suite audits the archive's self-containment on every build
   (`packages/vscode/test/vsix.test.mjs`: the payload, the empty runtime
   dependencies, the bundle markers) — and the release job proves the
   shape a user's machine takes: the archive installs through the editor's
   own CLI into a CLEAN profile (a fresh extensions directory it alone
   occupies) and ACTIVATES in a real editor launched without any
   development extension path (`packages/vscode/test/vsix-install.test.mjs`,
   the `pnpm --filter rho smoke:vsix` leg; locally it uses the machine's
   editor, in CI it runs under `xvfb` with skips refused). The artifact
   lands on the GitHub Release the workflow creates.
2. The Marketplace publish is the owner's manual step: `npx --yes
   @vscode/vsce publish` from `packages/vscode` (the `vsce` personal-access
   token for the `play-rho` publisher configured once), or the same
   release-built `.vsix` uploaded through the publisher's dashboard. The
   version published to the Marketplace is the tag's version — the same
   one-version law the workflow verifies — and the extension's version
   moves with the toolchain's on every release.

### Runbook 4 — a third-party rho library: the npm package

For a rho *library* — yours, not the toolchain's — the artifact is the
npm package `rho build --lib` writes: the module, the generated glue, the
declarations, the `abi.json` and the manifest. The mechanical proof of the
whole story is two gates, and both run the same commands this runbook
names:

- `node --test tools/isolated-consumer.test.mjs` — the install and run
  proof: tarballs installed into a consumer under the OS temp dir (never
  under any repository, so nothing hides behind a workspace
  `node_modules`), `tsc --strict` accepting and refusing, Node running
  with pinned values, an esbuild bundle building and running, and zero
  undeclared imports;
- `node --test tools/library-publish.test.mjs` — the publish proof:
  `npm publish` against a local registry fixture (a loopback server that
  accepts npm's real publish PUTs), then `npm install` of the published
  package FROM that registry into an empty consumer, runtime dependency
  resolving and the program running — the full round trip with no network
  and no real registry.

The steps:

1. **Prerequisites.** A built toolchain (`pnpm build` — the `rho` CLI and
   the compiler are what generate the artifact set), Node >= 24, npm. The
   library is a rho project whose `pub` surface is the library's API; no
   `main` is needed (`--lib` roots the build at the `pub` exports).
2. **Build.** From the project root: `rho build --lib --out dist` writes
   the five-file artifact set — `<name>.wasm`, `<name>.js`, `<name>.d.ts`,
   `<name>.abi.json`, `package.json`. The default shape is the
   standalone, self-contained package: one tarball carrying everything, a
   glue whose runtime machinery rides in the file, no consumer-side core,
   and a manifest whose name/version/description/license come from the
   `[package]` table. `--shared` keeps the dynamic-core shape (the loader
   takes `options.core`, a load without one creates the default core
   through `@play-rho/runtime`); its skeleton manifest asks to be filled
   in.
3. **Fill the manifest in — the shared shape's honesty step.** The
   standalone default's manifest is complete as written; the `--shared`
   skeleton carries the placeholder name/version and the author fills
   them — and **declares the runtime dependency** the glue imports:
   `"dependencies": { "@play-rho/runtime": "^<toolchain version>" }` —
   an undeclared import is the exact hole the `isolated-consumer` gate
   exists to catch (a consumer under a repo roof can silently satisfy it;
   a real one cannot). Version rules: the library versions INDEPENDENTLY
   of the toolchain — its own semver, its own cadence — while the runtime
   range anchors at `^` of the toolchain version the glue was generated
   by; the glue's ABI pair refuses a foreign runtime at load, so a
   toolchain upgrade means regenerating the glue and re-releasing.
4. **Verify the install locally (no network).** `npm pack` from the
   artifact directory, then in an EMPTY consumer outside any repository:
   `npm install <tarball>`, `tsc --strict` on a bare-specifier import, and
   run it. This is variant A of the `isolated-consumer` gate, and under
   the standalone default it runs whole from the tarball alone (its
   self-containment probe reads the installed package's imports — a shape
   that regresses skips those legs by name); the shared variant (B) is the
   gate's shared-shape story: the `--shared` tarball plus the packed
   `@play-rho/runtime` tarball installed alongside, which is what a real
   consumer's `npm install` does once the runtime is on the registry.
5. **Verify the publish locally (no network).** `npm publish --dry-run`
   prints the tarball details without touching any registry. The full
   proof is the local-registry round trip
   (`tools/library-publish.test.mjs`): npm's real publish path against a
   loopback registry fixture, then the published package installed back
   out of that registry — the declared runtime dependency resolving
   through it — and the program running with pinned values.
6. **Publish.** The owner's step, never a gate's: `npm publish --access
   public` from the artifact directory, under the author's own account and
   token. Nothing in the gate runner or these proofs touches the real
   registry; the runbooks stop at the border the runner does.

## Maintenance rules

- A gate added or removed changes **both** this document and `GATES` in
  `tools/release-gate.mjs` in the same commit; the parity test fails
  otherwise.
- A gate's command must exist as written: relative paths are
  repository-root relative, and the parity test checks the files named.
- Keep test counts and ratio numbers out of this file; point at the record
  that owns them. Numbers go stale, records do not.
