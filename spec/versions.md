# The versioning policy

How the project versions its packages, the standard library and the module ABI.
This page keeps only the rules the tree actually relies on today. Release
scheduling, supported-engine floors, long-term support and a future 1.0 scope
are open decisions; see "Open owner decisions" below.

The published state is simple: the `0.1.0` line is the release line —
every package carries `0.1.0`, stamped 2027-01-02 in the changelog — and
the rules below govern every change from it forward. The mechanical checks
below keep the numbers consistent at every commit.

## One version for the toolchain

All `@play-rho/*` packages and the `@rho-libs/*` libraries carry the compiler's
`VERSION` (`packages/compiler/src/version.ts`). One release tag covers all of
them at once, and the workflow verifies every manifest against the tag before
anything publishes; `tools/versions.test.mjs` pins the alignment at test time.
The version's class (major/minor/patch) is decided by the most demanding change
anywhere in the workspace: a breaking compiler or language change moves the
whole toolchain's class, even if a bundler plugin itself did not change. One
number, one changelog entry per release, no per-package version grids.

The public npm packages are exactly the non-private `@play-rho/*` entries listed
in `tools/publish.test.mjs`; the site, the editor extension and the real-hardware
harness are workspace-only.

## Semantic versioning per package

While the major version is `0`, the minor is the breaking slot: `0.x.0` may
break, while `0.x.y` is a fix release. This is semver's own 0.x rule, and the
project leans on it deliberately during development. Under 0.x, read "major"
as "minor" in the rules below; after a 1.0 line is ever declared, the ordinary
semver meanings apply.

- **`@play-rho/compiler`.** Patch: fixes, performance and diagnostic wording;
  previously accepted programs keep their meaning and the public API only grows.
  Minor: language additions or relaxations (new syntax, builtins, std methods,
  compiler API, diagnostic families, or previously rejected programs now
  accepted) with nothing a correct consumer relies on removed. Major: a
  behavior or surface break for an existing program — a language removal, an
  exported API rename/removal, a changed module contract or the meaning of an
  existing diagnostic code. Unsoundness fixes that change observable output are
  called out in the changelog.
- **`@play-rho/core` and `@play-rho/runtime`.** They version with the toolchain
  by the one-version law. Core's surface is the runtime the compiler emits into
  every module, recorded in `packages/core/SURFACE.md`; it moves only under the
  ABI's own law below. The runtime package carries the wire-protocol helpers,
  shims and generated-glue support, so a change to what generated glue depends
  on is at least a CLI/generated-output contract change.
- **`@play-rho/cli`.** Commands, flags and the subpath exports (`./glue`,
  `./manifest`, `./doc`, `./std`, …) follow the same triple: patch = fixes,
  minor = new flags/commands/exports or generated-file additions, major = a
  removed or renamed command, flag or export shape, or a change to what
  `rho build --lib`/`--web`/`--dts` emit as a public contract.
- **`@play-rho/lsp`, `@play-rho/playground` and the bundler/prettier plugins.**
  Patch = fixes and output polish; minor = additive capabilities, options or
  exports; major = a removed/renamed export, an option whose meaning changed,
  generated declaration shapes changing, or a stricter manifest scanner that
  rejects a project the CLI accepts (the CLI/LSP parity is guarded by
  `tools/deps-drift.test.mjs`).

## The ABI format version

The `rho_abi` custom section is the module-and-glue contract. Its format version
is a separate counter from the package version: the toolchain is at `0.1.0`
while the ABI pair 1.9 (`RHO_ABI_MAJOR`/`RHO_ABI_MINOR` in
`packages/compiler/src/abi.ts`) versions the section. The full grammar and
frozen rules live in `spec/abi.md` chapter 1.

- An addition — a new record kind, pool node kind or VALUE kind — bumps the
  minor. An older reader skips what it does not know; a newly added field must
  remain ignorable by existing consumers.
- An incompatible change to the prologue, record header, layout, a VALUE
  encoding, an export-kind meaning, or a field's offset rule bumps the major.
  A reader refuses a differing major by name rather than guessing.
- The reader and the generated glue gate at load: a module whose major differs
  is refused with both versions named; a higher minor loads. `rho build --lib`
  writes the pair into the artifact set's `package.json` (`rho.abi`) and
  `abi.json`, and the bundler build's gate refuses an installed package whose
  marker names a pair the build's runtime does not serve — a foreign major, or
  a minor newer than the runtime's; an older or equal minor loads — so a stale
  package is caught at build time rather than at instantiation in the page.
  The gate is the one place a minor may refuse.
- Before publication the pair moves freely with the section; once published,
  it moves only when the *published* ABI changes. The enumerated history and
  the current counter live in `spec/abi.md` and `spec/internals/abi.md`, not
  here.

## The standard library's packages

The library ships as packages: `@play-rho/std` — an ordinary rho source
package a program declares in its `rho.toml` and installs with npm; nothing
resolves it implicitly — and the `@rho-libs/*` scope,
installed only when a program needs it. Every package
releases at the toolchain's version; a module's version is its package's
`[package]` version, and sources carry no version lines. `tools/versions.test.mjs`
pins the absence and the manifest file lists, while `tools/packages.test.mjs`
pins the disk to the catalog in `tools/package-catalog.mjs`, whose prose view
is `docs/ecosystem.md`'s tables.

A unit's change class reads on the package's one version: *patch* is a fix
invisible to a correct caller (a wrong result corrected, a leak closed, a
diagnostic improved); *minor* is an additive export or newly accepted input with
existing documented behavior unchanged; *major* is a signature, naming or
behavioral break — under 0.x, the minor is the breaking slot. The packages ship
their modules from their own package roots
(`node_modules/@rho-libs/<pkg>/<module>.rho`); the dependency metadata names the
catalog's edges (everything depends on std implicitly; `graphics` also depends
on `binary` and `kernels`, `audio` and `tensors` on `kernels` and `ndarray`,
and `ndarray` and `nn` on `kernels`), and the CLI
tarball carries no library trees — `std` and the `@rho-libs/*` packages install
with npm like any dependency.

## Breaking after 0.1.0 — the minor slot, then editions

After a release, the 0.x rule above is the mechanism: a breaking change is a
minor bump with a migration note in the changelog, and the reference, syntax
index and affected docs move in the same change. While 0.x is current no
separate edition mechanism is promised or designed; if breaking changes later
become frequent enough to need named language generations, that will be a
deliberate future decision with its own design, not a promise hidden in this
policy.

## Deprecation

Deprecation is announced, mechanical and patient: an item is marked in its doc
comment, the compiler warns where it can, and the changelog entry of the minor
that deprecates states the replacement and the earliest version that may remove
it. Removal happens no earlier than the next major (while 0.x: the next minor),
never silently inside a patch. The spec pages stop teaching the deprecated
spelling in the same release, and examples never use it.

The `0.1.0` line is published, so the deprecation law above governs it
from its publication forward: an item deprecated from the line carries
the doc mark, the compiler warning and the changelog entry the law
names. Diagnostics codes, once allocated, are never reused or re-numbered
(`spec/internals/diagnostics.md`'s allocation policy), so a code's meaning is
itself a stable surface, versioned by the same rules. The 0.1.0 numbering is
the release's own allocation, re-arranged once into the clean phase order
before anything published depended on it; the never-reused, never-skipped law
stands from the release forward.

## Open owner decisions

These belong to the project owner and are not settled by this document:

- the scope and timing of the first published line, and the release cadence;
- the supported-engine minimum versions and the support window for old versions
  (`docs/release-gates.md` records what is measured; no minimum is frozen yet);
- whether a 1.0 stability line or language editions are ever declared — no 1.0
  scope, freeze date or edition mechanism is assumed today.

## Enforcement today

Pinned mechanically now: version alignment and package metadata
(`tools/versions.test.mjs`), the pack audit's published-semver and
no-`workspace:` rules (`tools/publish.test.mjs`), the ABI reader's version
refusal and conformance suite (`spec/abi.md` chapter 10,
`tools/abi-conformance.test.mjs`), the std version-line pin, the diagnostics
census, and the API-surface diff tool `rho api diff <from.wasm> <to.wasm>`,
which classifies each change as breaking, additive or patch and exits 0 only
for additive/patch. Where a change never reaches a binary surface — source-only
API rows — the changelog plus this document are the classification of record,
and a reviewer cites them by name.
