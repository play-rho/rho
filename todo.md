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
- **Every command is memory-bounded.** No agent or lane starts a fuzz,
  test, build, benchmark, profiler or measurement command without a hard
  resident-memory ceiling over its whole process tree: the default is
  2 GiB per process and 4 GiB per command tree, and any heavier run names
  its bounded budget in advance and runs alone. `nice` only lowers
  scheduling priority, and Node's `--max-old-space-size` bounds only the
  JavaScript heap; neither bounds native V8 or WebAssembly compiler
  allocations. A breach kills the whole process group, is recorded as a
  finding with its command and seed, and is never auto-respawned. Until
  the runner below lands, launch heavy commands only behind an external
  resident-memory watchdog that enforces the same law.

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
Keep the two audiences distinct in every install instruction: a plain
JS/TS project consuming a rho-built package uses npm only and has no
`rho.toml`; a project authoring rho source manages its rho imports through
`rho.toml` and `rho add`, never through a second hand-written dependency
entry after npm install.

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

### 163. One rho dependency authority: `rho add` in rho projects, npm-only for JS consumers

**Why.** A rho project currently has no first-class way to add a
dependency: the user runs `npm install @rho-libs/ndarray` (which writes
`package.json` and `node_modules`) and must then hand-edit
`ndarray = { package = "@rho-libs/ndarray", version = "^0.1.0" }` into
`rho.toml` before `import "ndarray/..."` resolves. `rho add` does not
exist. Two declarations for one dependency duplicate the package name,
alias and range, can drift, and leave the npm-first instruction
incomplete for anyone writing rho code. The correction is not to make
the compiler guess rho routes from `package.json`: where rho source
exists, `rho.toml` is the rho dependency authority. Plain JS/TS
projects that consume compiled rho packages contain no rho source and
have no rho manifest at all; they install and call an ordinary npm
package. The boundary also needs to be recognized by every rho tool
that meets a project — Vite/esbuild/webpack plugins, the LSP, `register`
and the CLI — rather than each deciding from package.json or the
current directory.

**Change.** State and implement two non-overlapping project modes.

- **Plain npm project consuming rho-built libraries.** No `.rho` source,
  no `rho.toml`, no rho CLI/plugin/LSP required. `npm install
  @rho-libs/ndarray` (or any published rho package) yields ordinary
  JS/ESM + wasm + `.d.ts` artifacts; TypeScript imports, Vite/esbuild/
  webpack, Node and tests work as with any npm package. The consumer
  never sees `rho add`, a rho manifest or a source dependency table.
- **rho project — any project containing rho source.** `rho.toml` is the
  one authority for rho imports and dependencies. `rho add <package>`
  (and `rho remove`) is the normal way to change them: it edits
  `rho.toml`'s `[dependencies]` (default route = unscoped package
  basename, overridable with an explicit alias; name, package and semver
  recorded once there), installs through the project's package manager
  so `package.json` and the lockfile reflect the installed dependency,
  and for a pure rho library regenerates the projected `package.json`.
  In a mixed Vite/Node app, the npm dependency entry and lockfile are
  updated while authored JS fields (scripts, devDependencies, JS
  dependencies) remain untouched; the rho projection/merge law keeps
  the shared fields consistent and a drift check catches hand edits.
  `rho init` creates a valid rho project with `rho.toml`; adding
  `@play-rho/std` uses the same `rho add` path. `npm install` alone
  installs files but does not declare a rho route: the diagnostic for a
  missing rho dependency names `rho add <package>` (or the exact
  `rho.toml` entry plus install), never silently derives a route from
  `package.json`, npm's hoisted `node_modules`, or a transitive
  dependency. Path/vendored dependencies remain explicit rho.toml
  entries. A dependency-free single-file `rho run` stays a convenience;
  once it has imports or joins a project it gets a manifest.

The npm side of `rho add` is always `package.json`'s **`dependencies`**
table, keyed by the **actual npm package name** and the authored range —
never the rho route alias, never `devDependencies` or `peerDependencies`.
For example `rho add @rho-libs/ndarray` writes
`ndarray = { package = "@rho-libs/ndarray", version = "^0.1.0" }` into
`rho.toml` and `"@rho-libs/ndarray": "^0.1.0"` into `package.json`;
with `--as nd` the rho route becomes `nd` while the package.json key
stays `@rho-libs/ndarray` (no npm `alias` protocol is used). The package
manager installs it and writes the lockfile; `rho` never hand-writes a
lockfile. A pure rho library's package.json is the generated projection
of rho.toml (rho add edits rho.toml, then regenerates that projection);
a mixed app's authored package.json keeps its JS dependencies and
scripts, with rho add/remove touching only the rho dependency keys that
the projection also owns. A rho application without package.json gets a
minimal one from rho add so npm can record the declared dependency.
JS-only tooling (bundler plugins, CLIs, test runners) stays npm-managed
in `devDependencies` and is not a `rho add` concern.

The tools recognize the modes by the presence of rho source and its
project manifest, not by probing package names. When Vite/esbuild/
webpack compiles a `.rho` import, or the LSP opens a rho workspace, it
finds the owning `rho.toml` (walking up from the source), resolves every
rho import through that manifest's dependency table and installed
packages, watches the manifest and the install layout, and reports a
missing `rho.toml` for a project with rho source with a `rho init`/create
manifest cure. A plain JS/TS project without rho sources never invokes
those paths and needs no rho configuration. `rho add`/`rho remove`
update caches and the LSP index in watch mode; missing-package quick
fixes invoke the same operation and never produce a second manual
declaration.

The README and guides split the two stories explicitly: "Use a rho-built
library from JavaScript/TypeScript" is npm-only; "Write rho code" is
`rho init` → `rho add <package>` → import. Package READMEs show the
author-side `[dependencies]` table only as how a rho package declares
its own dependencies, never as something a JS consumer copies. The
modules guide, ecosystem docs, CLI help, scaffolds and examples state
the same law; `npm install` followed by a manual rho.toml edit is no
longer the documented rho-project flow.

**Acceptance.** (1) A fresh plain TS/Vite/Node project can `npm install`
a published rho-built library and import/call it, with no `.rho` file,
no `rho.toml`, no rho CLI/plugin/LSP and no extra declaration.
(2) A fresh rho project: `rho init`, `rho add @rho-libs/ndarray`, then
`import "ndarray/..."` compiles and runs with no manual manifest edit;
the `rho.toml` entry, npm `package.json` dependency and lockfile agree.
(3) `npm install` alone in a rho project does not create a rho route;
the error/quick fix names `rho add <package>` (and the manual two-step
only as the fallback), and no package.json-derivation path exists.
(4) `rho remove` and alias/name options round-trip cleanly; duplicate
aliases, missing installs, wrong package roots and hoisted undeclared
packages refuse by name.
(5) Pure rho libraries still author once in rho.toml and project to
shipped package.json; mixed apps preserve authored JS fields.
(6) Vite/esbuild/webpack plugins, LSP, register and CLI all resolve the
same project manifest; a rho source in a project without rho.toml gets
a named manifest cure, while a plain npm project is untouched.
(7) Drift/import/tool tests pin the mode split and docs contain no
contradictory two-step instruction for rho projects.

### 164. Memory-bounded runner for every spawned command

**Why.** Agent lanes share one machine and invoke `node`, `pnpm`, tests,
benchmarks and profiling scripts directly, with no ceiling on resident
memory. On 2026-12-27 a single unbounded child of the resumed fuzz lane
reached 33.9 GiB physical footprint (38.0 GiB peak) with about 30 GiB
swapped out; the same child under `nice -n 19` still reached 26.6 GiB.
Passing `--max-old-space-size=768` did not stop it, because the growth
was native V8 compiler memory outside the JavaScript heap. The exposure
is not specific to fuzzing: compiler test shards, profilers, benchmark
drivers and the memory-occupancy (`perfmem`) measurement lane spawn the
same kind of processes, and each lane is one forgotten timeout or
pathological input away from exhausting the machine. A written rule is
necessary but not sufficient; the ceiling has to be enforced by the
process that launches the command.

**Change.** Add a memory-bounded command runner under `tools/` and route
every agent-run heavy command through it. It takes a per-process and a
per-process-tree resident-memory budget (defaults 2 GiB and 4 GiB), a
wall-clock budget and the command; it starts the command in its own
process group, samples the physical footprint of every descendant,
terminates the whole group with SIGKILL on the first breach, and exits
with a distinct status that names which budget fired and the observed
peak. It must measure resident/physical memory, not heap reservations or
virtual size, and must fail closed on a host where it cannot observe or
kill a descendant. Every lane's documented fuzz, test, build, bench and
measurement commands use the runner, and a heavier one-off budget is
explicit at the call site rather than implicit in the lane.

**Acceptance.** Tests drive a parent, a child and a grandchild that each
allocate slowly growing native memory past a small configured cap and
observe the whole group killed, no orphan left behind, the exit status
distinguishing memory from timeout, and an ordinary below-cap command
untouched. Running the incident's fuzz command through the runner stops
it below the configured ceiling instead of growing to tens of gigabytes.
The agent instructions and package scripts name the runner as the only
way lanes launch these commands.

### 165. Fuzz every seed under a memory-bounded child and quarantine the wide-literal seed

**Why.** `tools/fuzz.mjs` runs generated programs in-thread and says
they terminate by construction; only `mut` uses `runCompiledWorker`.
That reasoning bounds CPU loops, not native memory consumed while V8
compiles a generated module. `node tools/fuzz.mjs --mode all --start
9000002000 --seeds 2500` reaches seed `9000002103` in the first 104
draws. Its mode draw selects `stress`, the generator draws kind 10, and
it emits a typed `Array[i32]` literal with 12,416 elements (48,518
source characters, 767,777 wasm bytes, one enormous `main`). Parsing,
lowering, optimizing, emitting, formatting twice and instantiating all
finish near 200 MB; the first `instance.exports.main()` call grows past
3 GiB within about three seconds and a full run was observed at 33.9
GiB footprint. Native sampling puts the growth in V8's lazy Liftoff
compilation. The process dies by SIGKILL, yet the fuzz log prints
progress only every 500 seeds; an auto-respawn supervisor therefore
restarted from the same zero boundary and hit the same seed repeatedly,
and `nice` did not mitigate it. A memory-killed fuzz child is a finding
to preserve, never a window to silently resume.

**Change.** Isolate every executable generated program, starting with
the `stress`, `inflate`, `async` and generated `gen` families, in a
child process under the runner of item 164 with a hard memory budget
and wall timeout. A breach fails or quarantines that seed with its
seed, mode, kind and peak recorded, instead of abandoning it as an
ordinary trap or legal engine boundary. Log the last started seed
before entering the generated program (not only each 500-seed
milestone), and make automatic resumption resume after that seed, never
at the start of the same failing draw; a memory kill must disable
automatic retry of that seed entirely. Do not count a seed as clean
when only its compile or instantiation ran.

**Acceptance.** The original command under the bounded harness reaches
seed `9000002103` and reports it as a memory failure below the
configured ceiling, with the process tree gone and no respawn loop.
Replaying the recorded seed alone reproduces the classification under
the same cap, and an ordinary full-mix window still runs green.

### 166. Cure the wide array literal whose generated `main` exhausts Liftoff on first call

**Why.** The wide-literal stress draw exists at widths up to 30,000 to
exercise the per-element temporary lowering, expecting the module to
compile and then either run cleanly or meet an explicit engine
validation refusal. At seed `9000002103` the rho compiler succeeds, but
the emitted baseline-compiled function is so large that V8's native
Liftoff compiler consumes tens of gigabytes on first call. Profiling
shows normal check/lower/pipeline/format/instantiate phases well under
200 MB; the resident growth is native `MALLOC_SMALL`, the main thread
is in `Builtins_WasmCompileLazy -> Runtime_WasmCompileLazy ->
ExecuteLiftoffCompilation` and its cache-state merges, and
`--liftoff-only` still reproduces it. Whether the durable cure is a
lowering that keeps the array literal's live temporary state bounded,
a different emitted shape for wide literals, or an engine boundary
with a safe generator limit must be settled by minimization, not by
declaring the OOM run clean.

**Change.** Minimize the seed across literal width, element type and
typed versus inferred annotation to find the threshold and the
emitted code-size growth driver; compare the lowering before and after
the recent array/twin changes. Cure the compiler so a source literal
of the affected width emits a function the host can compile inside a
normal memory budget, or, if the boundary is the engine's, pin the
largest safe width with measured evidence and keep the generator on
the safe side. Add the minimized program as a real compile-and-run
regression test inside a bounded child.

**Acceptance.** The minimized wide array literal compiles and returns
the expected sum without the child exceeding its normal memory budget,
seed `9000002103` no longer produces a memory failure in the isolated
replay, and the regression test fails on the pre-cure compiler within
the cap rather than taking down the test host.
