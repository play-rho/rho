# rho — what remains

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the first published line. Numbers are never reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight" beyond the lane names in the Order section. The law lives in the
standard documents only — `spec/` for the language, the ABI, the style and
the versions; `docs/` for the gates, the status and the errors; `lab/results/`
for the measurements — and those are the files this project maintains. A
landing writes its law into the spec and its numbers into a record, then
deletes its item; it never summarizes itself here. Nothing outside this file
may cite a todo item: no "item 52" in a spec chapter, a lab note, a source
comment or a test name — a document that needs the law states the law, and
points at the spec section that holds it.

Revision 2026-12-24 — the first-library milestone. The positioning charter is
general-purpose and host-open (`spec/charter.md`): JavaScript/TypeScript
libraries with a first-class browser experience are the first stage, Node
works with the same package, and wasmtime/component and other hosts follow
through their own artifacts. The 0.1.0 milestone is a usable library
toolchain — write a rho library, publish it to npm, call it from JS/TS
without knowing rho exists — not a language freeze. A 1.0 target is not
planned here. Formats are added one library item at a time when started;
no format list is scheduled in this file.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, and the decision —
  if the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.

## Language

## Toolchain, libraries and distribution

### 118. The engine matrix's first green composite run

**Why.** The repository's GitHub Actions has never run a workflow — no
run is registered. The four legs in
`.github/workflows/engine-matrix.yml` (the Chrome, Firefox and Safari
contract jobs and the nightly JSC bench) exist, and their local
equivalents answer where a machine can — the Chrome contract suite
green, the bench measuring JSC with SpiderMonkey skipping by name, the
Firefox leg skipping by name without a browser, the Safari leg failing
loudly with its one-line cure (`safaridriver --enable`) — but no
composite run has ever answered them, and `docs/engine-matrix.md`'s
Firefox row publishes its cells from the first green run.

**Change.** The workflows ride the repository's first pushed state and
the legs answer on the composite: the three browser jobs and the nightly
bench run green (SpiderMonkey stays out — Mozilla ships no official
prebuilt `jsshell` for the runners), the bench record uploads as its
per-commit artifact, and the Firefox cells land in
`docs/engine-matrix.md` from the green run.

**Acceptance.** The workflow's runs are green on the composite —
`chrome-contract`, `firefox-contract`, `safari-contract` and the nightly
`jsc-bench` — with the bench record uploaded as the
`engine-startup-<commit>` artifact and the Firefox row's cells published
in `docs/engine-matrix.md` from the green run.

### 161. Npm-first installation and end-user documentation

**Why.** A new user cannot install rho from the instructions as the tree
stands. The registry answers E404 for `@play-rho/cli`, `@play-rho/std` and
`@rho-libs/ndarray`; the README discloses that 0.1.0 is unpublished and
sends the reader to a source-build path in CONTRIBUTING that packs a long
list of tarballs with pnpm. The root README is a long language tour,
library-publishing tutorial and maintainer index in one, with
`mkdir ../consumer` and `npm install ../sample/dist/...tgz` in its main
library walkthrough. Deep parent-relative paths are concentrated in site
imports and tooling rather than tracked Markdown, but they show the same
problem: user guidance is organized around a checkout tree instead of
`npm install`. Several public package READMEs are stubs, while others mix
ordinary usage with design essays and maintainer commands.

**Change.** Make npm the primary supported installation: publish the CLI
and required toolchain packages, then the std and extension libraries, so
`npm install -g @play-rho/cli` and `npm install @play-rho/std` work without
a checkout. Treat the publication action as owner-blocked, but prepare and
verify every package and its README first. Rewrite the root README for
someone who has never seen the repository: what rho is, one install
command, one hello-world run, `rho init`, and links to deeper learning;
move type-system detail, repo layout, benchmarks and contribution rules to
CONTRIBUTING or dedicated guides. Remove every `../` path from
new-user-facing instructions; local-tarball recipes belong only in a
maintainer release runbook. Give every public package README the same
short shape: install command, minimal working example, essential API
links and compatibility note, with normal links that work on npm and
GitHub rather than relative escapes out of the package.

**Acceptance.** On a clean machine with only Node and npm, a fresh user
can install the released CLI from the registry, run `rho --version` and
the README's first program, scaffold a project, install a library by
package name and import it without rho sources. Automated checks pin that
the root and every public package README's install commands use the
registry package names, that no new-user instruction contains a
parent-relative filesystem path or source-build workaround, and that
documented snippets compile and run. Source-checkout instructions remain
tested in CONTRIBUTING, not in the user path.

### 162. Evaluate whether the website is needed

**Why.** The website is already a private package, separate from what a
user needs to install and use rho, yet it is woven through the repository.
It is a React/React Router/Vite application with prerendering, generated
API and std pages, a browser playground, compiler bundles, search data,
browser tests and large ignored fixtures. Its preparation script imports
the compiler, CLI helpers, playground and repository tools; root
`pnpm build` always builds it, browser and documentation tests depend on
its assets, and the release ledger and Pages workflow treat it as a gate.
That makes every compiler, CLI, example or documentation change pay a
website-maintenance cost before the first npm release has shipped.

**Change.** Evaluate, before removing or moving anything, whether a
website is needed for 0.1.0 and what it uniquely contributes over the
npm-first README, package READMEs and plain text reference docs. Weigh
the user-facing value (discoverability, playground, generated API pages,
guides) against the maintenance and release cost documented above, and
compare keeping the full site, reducing it to a minimal static docs home,
or deferring it entirely. Record a written recommendation for the owner
with the concrete dependencies and follow-up scope of the chosen option.
This item is an assessment only: it does not design or change the
monorepo. When a finished site exists elsewhere later, this repository
only links to it.

**Acceptance.** An owner-reviewed decision note states whether the
website is needed for 0.1.0, recommends keep, simplify or defer, and
names the measurable costs and benefits behind that choice. No code,
build, workflow, release-gate or external-repository changes are part of
this evaluation.
