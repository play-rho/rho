# The versioning policy

How the project versions itself: the packages, the language, the standard
library, the module ABI — and how a release is called: the publication
sequence, the freeze criterion and the stability statement. This document
extends the laws that already
existed in code — the compiler's `VERSION` as the single source of truth
(`packages/compiler/src/index.ts`, pinned across packages by
`tools/versions.test.mjs`), the `rho_abi` format pair
(`RHO_ABI_MAJOR`/`RHO_ABI_MINOR` in the section's prologue, enforced by
the reader and the mismatch tests), the
packages law's one-version-per-package rule (a module's version is its
package's `[package]` version, pinned by `tools/versions.test.mjs` and
`tools/packages.test.mjs`) and the diagnostics code allocation
(spec/overview.md §5, "Diagnostics") —
into one written policy.

## The pre-publication clause

Nothing is on the npm registry yet. Every number below is therefore
**pre-publication**: `0.1.0` across the public packages (the list
`tools/publish.test.mjs` pins and the release workflow verifies), ABI pair
1.7 (the numbering restarted at 1.0 when the section gained its record
grammar — the pre-grammar counter's 1..8 are history; the additions since
ride minors, and `spec/internals/abi.md` chapter 1 carries the list).
The first published release fixes both anchors, and from
that moment
the laws in this document bind in full. Before publication the ABI pair
still moves when an addition lands — there is no published module
for a renumber to strand, so no migration shims are needed, and the
development numbering lives only in this repository's history. Publication
changes the cost: a bump becomes a promise kept or broken against real
consumers, and the bump rules below become law.

## Publication and the dist-tags

Publication waits for the pre-publication landing list to land — the
roadmap's open items (the roadmap keeps only what has landed; the working
list is todo.md, whose open items are 80–85, 96, 107–108, 116–118, 120,
123–124, 126 and 132). Nothing reaches the registry before the whole toolchain
clears the gates of docs/release-gates.md. The first published line is
the restart's 0.1.0, and the way to it is graded:

- **Prereleases** are cut as tags `v0.1.0-alpha.N` (N counts from 1) with
  the prerelease version across the public packages and the compiler's
  `VERSION` — the one-version law binds an alpha exactly as it binds a
  release, and the workflow verifies every manifest against the tag
  before anything publishes. They go to npm under the **`alpha`
  dist-tag**: `.github/workflows/release.yml` derives the dist-tag from
  the version it publishes — a version carrying a prerelease identifier
  (the hyphen) publishes with `pnpm publish --tag alpha`. The flag is
  explicit because npm's own default is `latest` for every publish, and
  **`latest` is reserved for 0.1.0** — no prerelease ever takes it. A
  consumer opts into the alpha line with `@play-rho/<pkg>@alpha`; nothing
  installs a prerelease by accident.
- **The release** publishes the plain `0.1.0` under `latest`, after the
  freeze criterion (the next section) has held. Alphas and the release
  ride the same gates: the workflow builds, typechecks, tests and probes
  the tagged tree before the publish job runs, and the pack audit's
  published-semver law accepts a prerelease version exactly as it accepts
  a plain one.

## The freeze criterion

A plain version publishes only after the tree has **frozen**: no breaking
change in the changelog's `[Unreleased]` section for 14 consecutive days,
the syntax index green, and the release-gate run green.

1. **The changelog calm.** A breaking change that lands in Unreleased is
   written under a `### Breaking` subsection — one heading added to the
   changelog's vocabulary so the calm is computable. The criterion reads
   the section's own history: the newest commit whose Unreleased carried
   a breaking entry ends the previous window, and the fourteen days count
   from the commit that removed it. A breaking entry sitting in
   Unreleased today — committed or not — is red on sight.
2. **The syntax index.** `node --test tools/syntax-index.test.mjs` — the
   executable form of the reference (`tests/syntax/`, one program per
   documented construct) compiles, runs, leaks nothing and stays
   formatter-clean.
3. **The gate run.** `node tools/release-gate.mjs` — the whole gate list
   of docs/release-gates.md.

`tools/freeze-check.mjs` computes the criterion, and the runner carries
it as the `freeze` gate: leg 1 from the changelog's git history (a
shallow checkout is red for that reason, never green), leg 2 by running
the syntax index, leg 3 being the gate run the check rides in. This is
what the owner's release call (docs/release-gates.md) cites: red freeze,
no release — the remedy is time or the entry's removal, not a mechanics
fix.

## The 0.1.0 stability statement

0.1.0 is the first published line, and it fixes the anchors the
pre-publication clause left floating: the toolchain's `0.1.0` becomes the
published version, the ABI pair the compiler ships when 0.1.0 cuts
(`RHO_ABI_MAJOR`/`RHO_ABI_MINOR`, 1.7 today) is the first published ABI, and
the std units' development numbers become their binding semver (the
section below).

What 0.1.0 stabilizes is **the reference's syntax** — the language
surface spec/overview.md documents, executable as the syntax index
(`tests/syntax/`, pinned by `tools/syntax-index.test.mjs`). "Frozen" here
is the 0.x freeze, not a forever freeze: the surface binds under the
semver section's own rule — `0.x.0` may break, `0.x.y` may not. A
documented construct cannot change or vanish inside a patch; a break must
ride the minor slot, be written under Unreleased's `### Breaking` heading
with its migration note, and move the reference and the syntax index in
the same change — the index turns red first if the docs and the compiler
drift apart.

The standard library rides the toolchain's one version: every library
package (`@play-rho/std` and the `@rho-libs/*` scope) releases at the
toolchain's version — a module's version is its package's `[package]`
version, and the sources carry no version lines of their own (nothing
reads one; the manifest holds the only version). What a unit's change is —
fix, addition, break — still reads exactly as the unit section below
spells it; the verdict lands in the package's one version and the
changelog, not in a per-unit header.

## Breaking after 0.1.0 — the minor slot, then editions

After 0.1.0 a breaking change is a **minor bump with a migration note**:
the version moves 0.1.0 → 0.2.0, the entry under `### Breaking` says what
changed and how to move, and the reference, the syntax index and the
affected docs move in the same change. Removals follow the deprecation
law's patient path (announce, warn, remove no earlier than the next
minor). While the major is 0 this is the semver section's own reading —
the minor is the breaking slot; after 1.0 the same break becomes a major.

The minor slot is the 0.x mechanism, not the long-term one. When a second
breaking change is needed, the honest shape is a **language edition** — a
named generation of the documented surface. An edition is chosen once and
stated in the reference (`spec/1.0-target.md` sketches the 1.0 edition's
frozen shape); a break never lands silently inside an edition's line, and
a program the old edition compiled keeps compiling under it until its
owner chooses to move. The second needed break is the trigger to
formalize the mechanism — edition declarations in the source and the
manifest, the compiler accepting the previous edition for a stated window
— rather than piling breaks into minors; until then, the minor bump plus
the migration note is the whole law.

## One version for the toolchain

All packages carry the same version — the compiler's `VERSION` — and a
release is a tag over all of them at once (`.github/workflows/release.yml`
verifies every package.json against the tag and stops on any mismatch;
`tools/versions.test.mjs` pins the alignment at test time). The version's
**class** (major/minor/patch) is decided by the most demanding change
anywhere in the workspace: if the compiler's week breaks the language, the
whole toolchain bumps its major (or minor, while the major is 0), even if
the vite plugin itself changed nothing. One number, one changelog entry
per release, no per-package version grids to reason about.

## Semantic versioning per package

While the major version is `0`, the minor is the breaking slot: `0.x.0`
may break, `0.x.y` (patch) may not. This is semver's own 0.x rule, and the
project leans on it deliberately — 0.1.x and 0.2.x are announced as
development lines (the roadmap, `spec/roadmap.md`). The rules below describe the
post-1.0 meaning; under 0.x, read "major" as "minor".

- **`@play-rho/compiler`.**
  - *Patch*: bug fixes, performance, diagnostic wording — previously
    accepted programs still compile to equivalent modules; exports,
    types and option names are only added.
  - *Minor*: language additions (new syntax, new builtins, new std
    methods), new compiler API, new `E`/`W` diagnostic families taking the
    next code in their block, and relaxations (programs the old compiler
    rejected now compile). Nothing a correct consumer does may break.
  - *Major*: anything that can refuse or change behavior for a
    previously working program — a language removal or correction beyond a
    bug fix (unsoundness fixes that change observable output are the
    documented exception, called out in the changelog), an exported API
    removal or rename, a change to the emitted module's contract (the
    memory model, the runtime export surface, the ABI), or a diagnostics
    code's meaning changing.
- **`@play-rho/core`.** The runtime package's version is the toolchain's
  by the one-version law; it declares no independent version of its own.
  Its surface — the runtime the compiler emits into every module, recorded
  in the package's generated `SURFACE.md` — moves only under the ABI's own
  law (spec/abi.md chapters 1–3): the record regenerates with the emitter's
  tables in the same change, and any byte an emitted module gains or loses
  is a compiler-major change by the rule above, never a core-only bump.
- **`@play-rho/cli`.** The `rho` binary's commands and flags, and the
  subpath exports (`./glue`, `./manifest`, `./doc`, `./std`), follow the
  same triple: patch = fixes and output polish, minor = new
  flags/commands/exports and new generated-file niceties, major = a
  removed or renamed command, flag or export shape, or a change to what
  `rho build --lib`/`--web` emit *as a contract* (a generated file's
  public surface). The std units shipped inside the tarball version
  themselves (below); a std unit's breaking bump forces the CLI's bump
  class up with it.
- **`@play-rho/lsp`.** The server's protocol behavior and the `./analysis`
  API: patch = fixes, minor = new capabilities/analyses and additive API,
  major = a removed analysis, a changed diagnostic or method shape, or a
  stricter manifest scanner that now rejects a project the CLI accepts
  (that parity is the law `tools/deps-drift.test.mjs` guards).
- **`@play-rho/playground`** and **`@play-rho/vite-plugin`**. Framework
  surface: patch = fixes, minor = additive exports/options (a new
  highlight hook, a new plugin option), major = a removed or renamed
  export, an option whose meaning changed, or generated declarations whose
  shape changed (the declarations follow the compiler's ABI, so an ABI
  bump that changes them forces this package's class up too).

## The ABI format version

The `rho_abi` custom section is the module-and-glue contract, and its
format version — the prologue's `abiMajor.abiMinor` pair — is a **separate
counter from the package version**. The numbering restarted at 1.0 when
the section gained its record grammar (the pre-grammar counter's 1..8 are
history), and the law is frozen at spec/abi.md chapter 1: an addition to
the section bumps `RHO_ABI_MINOR` and never refuses a reader at run time;
an incompatible change — the prologue, the record header, the meaning of
a known kind, a core calling-convention rule — bumps `RHO_ABI_MAJOR` and
refuses at load, naming both numbers and the fix. The additions ride
minors — the panic-hook and variadic-exports records, the VALUE-kind
alphabet's growth (the tuple and the table-backed collections), the link
and core records, the fn kind, the handle face, the array-packed kind, the
docs and worker-exports records so far — and `spec/internals/abi.md`
chapter 1's frozen law carries the enumerated list beside the pair.

- The major bumps when the section's layout or the meaning of anything in
  it changes incompatibly: a VALUE encoding, an export-kind semantic, a
  field's offset rule, the prologue, the record header. An addition — a
  new record kind, a new pool node kind, a new VALUE kind — rides the
  minor: an older reader skips what it does not know (the reading law,
  spec/abi.md chapter 2).
- The reader refuses loudly rather than guesses: a module whose prologue
  names a major this reader does not implement, or a malformed section,
  is rejected (`RhoAbiMismatch` from the glue, a refusal from the
  compiler's reader) — never reinterpreted. A higher minor loads. Pinned
  by `tools/reliability.test.mjs`'s ABI-mismatch tests and the compiler's
  `abi.test.ts`.
- The generated declarations and glue carry the pair they were generated
  from, and `rho build --lib` writes it into the artifact set's
  `package.json` (`rho.abi`), so a mismatched module/glue pair is caught
  at the build-time gate and at instantiation, not in production — the
  one place a minor refuses.
- Before publication this pair moves freely with the section; after
  publication it moves only when a *published* ABI changes — an addition
  on the minor, an incompatibility on the major.

## The standard library's packages

The library ships as packages (the packages law, tools/package-catalog.mjs's catalog):
`@play-rho/std` — the default, implicit set every program resolves without
a manifest entry — and the `@rho-libs/*` scope, installed only when a
program needs it (`collections`, `binary`, `crypto`, `decimal`, `csv`,
`ini`, `xml`, `graphics`, `audio`, `web`, `nn`). Every package releases at
the toolchain's version; a module's version is its package's `[package]`
version, and no source carries a `// version:` line
(`tools/versions.test.mjs` pins the absence and the manifest files lists
against the catalog, `tools/packages.test.mjs` pins the disk to the
catalog set-equal both ways).

A unit's change class still reads the same way the per-unit law spelled
it, applied to the package's one version:

- *Patch*: a fix invisible to a correct caller (a wrong result corrected,
  a leak closed, a diagnostic improved) — a positioned refusal that
  replaces a silently wrong answer for input no documented law accepted is
  a correction, not a break.
- *Minor*: additive exports or newly accepted inputs; every existing
  documented behavior keeps its shape and output.
- *Major* (post-publication): a signature, naming or behavioral break;
  while the major is 0 the minor breaks (the 0.x freeze's own reading).

The packages ride the CLI's tarball's release train: a package's modules
ship from its own package root (the npm layout law —
`node_modules/@rho-libs/<pkg>/<module>.rho`), the dependency metadata
names exactly the catalog's edges (graphics: std and binary; every other
package: std), and the changelog records the change under the toolchain
version that carries it.

## Deprecation

Deprecation is announced, mechanical and patient:

1. A deprecated item is marked in its doc comment and, where the compiler
   can see the use, warned about by a `W` lint. (The pre-release carries
   no deprecation — nothing is published, so there is nothing to
   deprecate: the deprecation lint that once warned on the legacy bare
   constructor spellings left with them, and the lint voice returns with
   the 0.1.0 freeze, per the decisions table's Deprecations row.)
2. The changelog entry of the minor that deprecates states the replacement
   and the earliest version that may remove it.
3. Removal happens no earlier than the next major (while 0.x: no earlier
   than the next minor), never silently inside a patch.
4. The spec pages stop teaching the deprecated spelling the same release
   that deprecates it, and the examples never use it.

Diagnostics codes, once allocated, are never reused or re-numbered
(spec/overview.md §5's allocation policy) — a code's meaning is itself a
stable surface, versioned by the same rules.

## How long old versions are fixed

An owner decision, still open, with the proposal the project operates
under until decided: the latest minor of the current major line receives
fixes; the previous minor receives security fixes only; anything older is
expected to upgrade. After 1.0 this page, not a changelog aside, is where
a change to the window is announced.

## Enforcement today, tooling tomorrow

Pinned mechanically now: the version alignment and metadata law
(`tools/versions.test.mjs`), the pack audit's published-semver and
no-`workspace:` law (`tools/publish.test.mjs`), the release workflow's
tag-against-every-manifest check and its dist-tag derivation (a
prerelease version publishes under `alpha`, never `latest`), the ABI
reader's version refusal, the std version-line pin, the diagnostics
census, and the freeze gate (`tools/freeze-check.mjs`, the
changelog-calm and syntax-index legs of the criterion above;
docs/release-gates.md's `freeze` row). The "API stability tooling" is
in: `rho api diff <from.wasm> <to.wasm>` diffs two builds' public
surfaces (the `rho_abi` section's export, type and import tables) and
classifies every change by this policy's classes — breaking, additive,
patch — exiting 0 only additive/patch and 1 breaking; a release runs it
against the previous module before a version is called
(docs/release-gates.md's runbooks), and where a change never reaches a
binary surface — source-only rows of a package's API — the changelog
plus this document remain the classification of record, and a reviewer
cites them by name.
