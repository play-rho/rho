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

### 132. `dynamic`: JavaScript values without a declaration

**Why.** Split from item 82. Code with no declaration to write against — a
JSON-shaped host object, an untyped event payload — has no rho type:
`extern "ns" class` (item 80) and the generated `.d.ts` declarations cover
the typed host, not the untyped one.

**Change.** Slices, each green and merged in order. Slices 1–2 are in
(the changelog's Unreleased bullet names them; the item leaves when the
last slice lands):

- Slice 1 — the cheaper answer, tried and recorded: a JSON-shaped host
  value converted at the boundary into `std/json`'s `JsonValue` through
  the boundary's landed element-walking kinds answers most of the need
  with no new type; the record (`lab/results/jsonvalue-boundary.json`)
  states what it answers and what it cannot.
- Slice 2 — the `dynamic` value type for what remains: a JS value held
  opaque, with `dyn.get("x")`, `dyn.set("x", v)`, `dyn.call("m", args)`,
  `dyn.index(i)`, `dyn.has("x")`, the kind taking its number from the
  record grammar's reserved range (item 125) and the security review
  (item 88) covering it. The checker's door set is the surface's law:
  the leaf conversion (`to`) is cut — the fuzz battery exposed
  corruption under its Err-arm build that was not root-caused inside
  the lane's budget — so what remains after this slice is the leaf
  conversion (`dyn.as(T) -> Result[T, …]`, its root cause named in the
  security review's F11), iteration over a JS iterable under `for` (the
  streaming walk), and rho values exposed as JS iterables through the
  runtime package; `Show` for `dynamic` prints the JSON form.

**Acceptance.** A record states what the `JsonValue` boundary did not
answer (slice 1's record); a `dynamic` reads a nested host object,
calls a method and iterates an array in a recorded-host test (the
reads and the call are pinned; the iteration rides the last slice); the
fuzz covers the kind's type tests; the security review names the kind.

## Toolchain, libraries and distribution

### 133. `rho build --lib` — the self-contained npm library package (standalone)

**Why.** The only library packaging command today writes the dynamic-core
shape: its generated loader requires `options.core` (a core provider build's
exports object), its `package.json` declares no runtime dependency, and
nothing ships a core provider for ordinary users. A JS/TS user installing a
rho library therefore meets rho before calling a single function, and the
first step — write a library, publish it, call it without knowing rho exists —
is not possible. A standalone build is also the simplest web-first library
shape: one wasm carries its own runtime, one generated ES module loads it.

**Change.** Make `rho build --lib` emit a standalone, self-contained npm
package by default:
- static wasm with the runtime embedded (the ordinary `library: true` build;
  no `rho.core` import), written as `<name>.wasm`;
- an ES-module glue `<name>.js` that reads the sibling wasm automatically
  (Node `fs` / browser `fetch`/bundler asset), initializes once, exposes one
  direct named export per exported function/member, keeps the module object
  as the default export, and carries the typed runtime machinery locally
  (vendored runtime JS or an equivalent frozen bundle) so the tarball has no
  undeclared import and no network/registry dependency;
- `<name>.d.ts` with direct named declarations (`export declare const f:
  <Module>["f"]`) plus the existing module/loader declarations;
- a complete `package.json` generated from `rho.toml`/the build: name,
  version, description, `type: "module"`, `exports`, `types`, `files`,
  `engines`, `sideEffects: false`, license and a `rho` marker naming the wasm
  and the standalone shape — no hand-filled placeholder and no undeclared
  runtime import;
- the artifact set `abi.json` and optional source map as today, and the
  `--names` flag retained for library authors profiling their own package.
Keep the existing `load<Name>(source?, options?)`/`compile<Name>` named
exports for hosts that manage bytes/instances themselves, and keep a default
module object whose methods remain validated exactly as before.

**Acceptance.** In a fresh empty directory outside the repository (not
`.scratch`; no upward repo `node_modules`, no `NODE_PATH`), `npm pack` then
`npm install` the standalone tarball alone and offline: `tsc --strict`
accepts a bare-specifier import with direct named calls and refuses a
mis-typed call; Node runs the same program and values round-trip with
`liveObjects() === 0`; a Vite/esbuild bundle runs it in a browser and in a
worker; every argument/return kind already covered by the library tests keeps
its law. `node --test tools/libpack.test.mjs` stays green (updated to the
shared flag where it exercises dynamic linking), and a new isolated consumer
gate covers the default path.

### 134. Core runtime package and the shared/dynamic library shape (`--lib --shared`)

**Why.** The dynamic shape is worth keeping: a library module imports its
runtime from a core instance instead of embedding a copy, so many rho
libraries can share one runtime artifact and later share a heap and link
directly. Today the core provider exists only as a compiler provider-mode
build made transiently by `rho run`, nothing publishes it, and the generated
library loader demands `options.core` from every user. Publishing core and
automatically wiring it inside the generated glue turns a good internal shape
into a zero-configuration library option, while exposing the integration
surface for hosts that want to own the runtime.

**Change.**
- Build and ship the core provider from the toolchain: `@play-rho/runtime`
  carries `core.wasm` (generated during the package build from the compiler's
  `coreProvider: true, library: true` shape, versioned with the toolchain),
  a browser-Node `createCore(options?)` / `loadCore()` API with default WASI
  shims and injectable `imports`/`write`/`read`/memory options, and the core
  version pair. The exact `rho.core` import list, memory growth, heap start
  and type registry stay the ABI's law.
- Add `rho build --lib --shared` (and `--lib --both`; see below): compile the
  module in the dynamic shape (importing `rho.core`, static pool at the
  dynamic window, name section stripped unless `--names`), write the shared
  wasm/glue/declarations/`abi.json`/`package.json`, and declare the
  `@play-rho/runtime` dependency and required `core` pair.
- Generated shared glue acquires a core automatically when `options.core` is
  omitted: it calls the runtime package's `createCore` for the calling
  host (Node/browser/worker), validates the version pair, grows memory over
  the module's static data and raises the shared heap start exactly as the
  explicit path does. `options.core` remains a fully supported override for a
  host-managed/additional core; `options.write`/`read`/`imports` pass
  through. Multiple loads against one core instance keep the existing
  composition law; independently published libraries default to one core
  instance/heap per library (the same compiled `core.wasm` bytes may serve
  several instances). Sharing one heap across independently published binaries
  is not promised here; build-time links (`[link] separate`, binary deps)
  keep their own law.
- Expose the integration surface publicly so a host can own the runtime:
  runtime exports for core creation/loading and version identity, the core
  wasm as a package asset, and generated loader entry points that accept a
  caller-provided core or create a default one. Document the advanced path
  beside the zero-config one.

**Acceptance.** A shared library built with `--shared`, packed and installed
in a fresh consumer app, is callable with no `options.core` and no direct
runtime import by the consumer; the generated glue uses the runtime package
and reports a clear named mismatch when a foreign core has the wrong
major/minor. Two shared libraries in one app both call correctly, the core
wasm bytes are loaded/compiled once through the runtime package, and each
reports zero live objects after disposal. An explicit `options.core` built by
`createCore`/provider mode works for both; custom `imports`/`write`/`read`
reach the core; browser (bundled) and worker legs run. Existing dynamic tests
(`tools/libpack.test.mjs`, CLI library/link suites) pass with `--shared`; the
ABI conformance legs and boundary fuzz stay green; security review covers the
new auto-core/default loader path.

### 135. `rho init --lib` / `rho new --lib` and the library-author workflow

**Why.** A library author today has to hand-write `rho.toml`, a public module,
a test file, the npm build command, and a consumer smoke check before the
first publishable library exists. The first step must be a single scaffold
that already follows every packaging law above.

**Change.** Add a library scaffold (`rho init --lib <dir>` / `rho new --lib
<dir>`, or an equivalent flag) emitting a project with `rho.toml` (package
name/version, library entry, no dead `main`), `src/<name>.rho` with a small
public API, `src/<name>.test.rho` using `std/test`, README, `.gitignore` and
the build scripts/notes for `rho test`, `rho build --lib`, `npm pack` and a
fresh-consumer smoke test. Ship a concise guide: writing a library, the two
shapes (standalone default; shared when sharing a runtime), versioning,
publishing to npm, and how a JS/TS consumer calls it. Update `rho init`'s
existing program template only where the help/docs list the new mode.

**Acceptance.** From an empty temp directory, `rho new --lib sample` →
`rho test` → `rho build --lib` → `npm pack` → install in a separate empty
consumer and call from strict TypeScript and Node succeeds without hand
edits; the scaffold's generated `rho.toml` and package metadata are pinned in
the CLI suite and the README's library section is compiled/tested like its
other examples.

### 136. Isolated publish gate, release pipeline alignment, and third-party library publishing

**Why.** The current consumer gate runs inside the repository's scratch
directory, so Node can climb to the repo's root `node_modules` and hide an
undeclared dependency (the runtime import went unnoticed). The publish
workflow's version check, publish and pack lists emit eight packages while
`tools/publish.test.mjs` declares eleven public packages (runtime,
webpack-plugin and prettier-plugin-rho missing), and the pack runbooks cover
the toolchain and a source zip but not a third-party rho library's npm
release. A JS user cannot install what is not published, and a library
author has no verified publish path.

**Change.**
- Add a truly isolated npm-library gate under `tools/` that creates its
  consumer in `os.tmpdir()` (not under the repo), uses an empty
  `NODE_PATH`/npm cache, packs a sample rho library, installs its tarball
  alone, runs `tsc --strict`, Node and a browser-bundler build (and the shared
  variant with the packed runtime tarball installed alongside), and asserts
  zero undeclared imports. Add it to the release gates and fast suite.
- Align `.github/workflows/release.yml` (version verification, publish and
  pack lists) with the public package list pinned by `tools/publish.test.mjs`,
  including `runtime`, `webpack-plugin` and `prettier-plugin-rho`; fix the
  compiler version source path it reads. Keep `latest`/prerelease tag
  behavior documented where the workflow implements it.
- Write the third-party rho library npm runbook (standalone default and
  shared variant, prerequisites, pack/publish/install verification, version
  and runtime dependency rules) in `docs/release-gates.md`, and add a local
  registry or npm pack/publish/install round-trip proof that requires no
  network. Publishing itself stays an owner step.

**Acceptance.** `node tools/release-gate.mjs --list` and
`node --test tools/release-gates.test.mjs` stay in lockstep; the isolated
gate passes from `/tmp` with no repo resolution on both Node and a browser
bundle; a dry-run/local-registry publish followed by install in an empty
project runs; the release workflow's lists equal the publish gate's public
package list; the runbook is pinned by a test or a checked example.

### 137. Multi-host artifact acceptance: browser, Node and wasmtime/component

**Why.** The first stage is a great browser and Node JS library, with
wasmtime and other hosts painless through their own artifacts. Those outputs
exist in pieces (`--component`, WASI commands, the static/dynamic libraries)
but no single acceptance scenario proves the same rho source delivers all of
them cleanly, nor that bundlers consume the npm library shapes without
manual asset plumbing.

**Change.**
- Pin one sample library/program built from the same source into: the npm
  standalone package and shared package (JS glue for browser + Node), a
  component (`rho build --component`) with synchronous exported functions and
  a WIT world, and a WASI command when a `main` exists.
- Make the bundler integrations consume both npm library shapes: standalone
  as a plain ESM package whose sibling wasm resolves through the bundler's
  asset pipeline, shared with the runtime core asset emitted and deduplicated
  once per app; Vite, esbuild and webpack legs run in Node and the browser
  contract leg. Keep the plugin's existing installed-package marker law and
  document the `shared`/`both` shapes.
- Exercise the component artifact under wasmtime (or the component host the
  toolchain uses) with scalars, strings, records, variants/`Result`/tuples
  where the ABI allows, checking zero leaks across calls. Other component
  import interfaces are not part of this item. wasmtime does not load npm
  JS glue; its path is the component
  and WASI-command artifacts.

**Acceptance.** `scripts`/tests build the sample once and assert all four
artifact paths: strict-TS browser+Node import and call for both npm shapes,
bundled browser run with a single core asset for shared libraries, wasmtime
component calls round-trip bit-exactly and leak-free, and a WASI command
returns its documented exit status. Docs list the host matrix and the exact
commands.

### 138. Library experience budgets: size, cold start, boundary overhead, throughput

**Why.** "Browser-first, excellent experience" and "performance matters" are
promises until measured for library consumers. Existing records cover four
compute kernels and browser-specific platform scenarios; nothing states the
cost a JS/TS user pays to load and call a rho npm library, or how image/file
conversion throughput compares across Node and Chrome.

**Change.** Add a library-experience measurement (lab script + committed
record under `lab/results/` with machine/load notes) using the sample library:
package size (wasm/JS/vendored runtime for standalone; shared lib + runtime),
browser cold load/compile/instantiate time, first-call and steady-state call
overhead for scalars/strings/Bytes/typed arrays, and a realistic conversion
kernel's throughput in Chrome and Node. Set soft budgets/regression gates
following the existing wall-pin/load-gate law; record the A/B for each
optimization lever (for example collocation/bundling, wasm-opt, shared core).
Do not assert wall-clock against a loaded machine.

**Acceptance.** The record exists and is consumed by the lab/site with
machine and load notes; a regression gate fails on a real budget breach
under quiet calibrated conditions and skips with a named reason on a
saturated machine; the sample library's measured numbers are quoted from the
record in its README, not hand-written.

## Standard library, release and cleanup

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
into `docs/engine-matrix.md`.

### 124. The cleanup pass — no work records, no dead comments, no compatibility code

**Why.** The tree carries its own history. Work records sit in comments and
documents — lines matching the census's own patterns over the census's
scope, counted 2026-12-22: 106 citing a todo item, 29 naming a lane, 35
saying "phase N" and 3 "wave" in the planning sense, and 10 TODO/FIXME
notes that are notes to self — and paragraphs narrating what a change
did rather than what the code does. Compatibility code survives a
compatibility problem the project does not have: nothing is published,
yet the glue keeps "the legacy bare
spellings" for an unnamed module (`packages/cli/src/glue.ts:128,746,802,
830,936,1258`), the four deprecated bare constructors and W0202 answer the
retired spellings, the three `../std/<stem>.rho` key layers the module law
was to remove still hold 24 sites under `packages/` and `demo/`, and
the ABI reader tolerates older record shapes. Each of these is a path a
reader must understand, a test must keep green and a new item must work
around.

**Change.** One pass over the whole tree, in three sweeps, each its own
commit, after the in-flight lanes have merged so no file is shared:
1. *Work records.* Every citation of a todo item, a lane, a phase or a
   wave leaves `spec/`, `docs/`, `lab/notes/`, every source comment and
   every test name; the law a citation pointed at is stated where the
   citation stood. TODO/FIXME notes are triaged: a note that describes work
   becomes an item here or is deleted; a note that states a law becomes a
   plain sentence. Narration — "previously", "used to", "no longer",
   "the old shape", dated notes, who-changed-what — is deleted, not
   reworded.
2. *Dead comments.* A comment states a law, a why or a contract — never
   the obvious, never a commit. Comments that restate the code, repeat a
   neighbouring comment, or explain a change rather than the thing are
   removed; the compiler's long narrative headers are rewritten to the law
   they carry (the law stays, the story goes). The std's unit headers keep
   their module doc (`///`) and lose their history. The AGENTS.md law
   "comments are only comments" gains its second half: a comment is also
   never a record.
3. *Compatibility code.* The tree accepts exactly the current spelling and
   the current ABI version, nothing else: the deprecated bare constructors
   and their lint are gone already, the glue's unnamed-
   module legacy branch goes (a module is named or the build refuses), the
   `.rho`-in-an-import tolerance and every "accepts both spellings" path go,
   the `../std/<stem>.rho` key layers and their tests go, the ABI readers
   stop carrying a version history (item 125 gives the section its grammar;
   this sweep removes the narrative), and every
   `compat`/`legacy`/`fallback` identifier is either the law under its
   right name or deleted.
A census test holds the result: the banned vocabulary is narrow and
mechanical — `item \d+`, `lane-`, `TODO`, `FIXME` — and may not appear in
a comment or a document outside this file and the changelog (the law's
own words — `legacy`, `backward`, `deprecat` — name what the code
refuses and stay; the narration words — `previously`, `used to`, `no
longer` — are swept by reading in sweep 2, not by the census), and
`git grep` for the
retired spellings and keys is empty.

**Acceptance.** The census counts read zero for each category over
`packages/*/src`, `tools/`, `spec/`, `docs/`, `lab/notes/` and every
package's sources; `git grep '\.\./std/'` over `packages demo` is empty;
the glue has no unnamed-module branch; an import with `.rho` and a bare
constructor are refused outright with their fixes; the ABI reader refuses
every version but the current one by name; `pnpm build && pnpm test`,
claimcheck, `rho fmt --check` and `rho lint` are green; the site's spec
pages and the errors page regenerate; no comment that states a law was
lost (the pass is reviewed diff by diff, and the reviewers' law is the
header of this file).
