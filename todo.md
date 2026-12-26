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

### 151. Finish the user-first front door: npm install everywhere, no maintainer narration

**Why.** The README was a 482-line engineering chronicle: it opened with
`pnpm install && pnpm build` and `npm link` because the packages were not
published, taught tarballs until the registry, enumerated the catalog with
stale counts, and ended with repository rules. `tools/readme.test.mjs`
actively forbade `npm install -g @play-rho/cli`. The site landing, the
getting-started copy and their tests repeat the pre-registry narrative
(`not on a registry yet`, tarball steps, `as-if-published` claims), and
package READMEs such as the CLI carry a pre-registry tarball fallback in
their install section. A user arriving from npm sees the maintainers'
release diary instead of how to install and use the product.

**Change.** Make the published npm install the first instruction on every
user entry point, and keep the repository's development workflow in
CONTRIBUTING.md or internal docs. The root README and its test are the
first slice. Finish the rest: rewrite the site landing, getting-started
page, publishing and CLI copy so they install `@play-rho/cli`,
`@play-rho/std` and the extension libraries with npm, with a local
preview/publish flow only where a library author needs it; move the
pre-registry tarball recipe to maintainer docs. Remove maintainer
narration from package README install sections. Replace the tests that
assert transitional wording (`not on a registry yet`, `as-if-published`,
repository-build landing, tarball-only install) with tests that pin the
user install path and forbid checkout/ledger instructions in user
surfaces. Before the release is actually published, the one release-status
note may say what is not yet available; it must not replace the install
instructions or turn the page into a ledger.

**Acceptance.** README, site landing, getting-started page and package
install sections show npm install commands for the actual published
package names; no user-facing install section teaches `pnpm build`,
`npm link`, tarball-only install or a pre-registry recipe; repository
build/test instructions live only in CONTRIBUTING/maintainer docs and are
linked from the README; built-site and README tests assert the install
lines and reject pre-registry/ledger wording; a fresh directory following
the getting-started page succeeds once the 0.1.0 packages are in the
registry, and that registry smoke is recorded before the release is
announced.

### 152. Generate or derive every fact that user docs currently hard-code

**Why.** User and release prose repeats counts that drift:
`README.md` called the workspace tarballs "eleven" while the release
metadata lists twenty-five public packages, `docs/release-gates.md` and
`docs/RELEASE-READINESS.md` hard-code package counts, commit hashes,
dates and check totals, and `AGENTS.md`'s measured check counts and
timings are hand-maintained. `lab/notes/kernels149.md` still publishes a
1.00x table while the refreshed `lab/results/kernels149.json` records
2.9x/5.45x/2.74x gains. Each copy is an independent stale candidate.

**Change.** Give every changing fact one authority and derive or check
the copies: package/library inventories and counts come from
`tools/public-packages.mjs`, `tools/package-catalog.mjs` or the generated
catalog; version lists from the versions metadata; probe/test/status
counts from the generated status and claimcheck outputs; benchmark
numbers from the committed JSON record; commit hashes/dates from git or
generated footers. Rewrite user prose to say "the published packages" and
link the generated reference instead of spelling totals. Move release
ledgers out of the user documentation path and mark them maintainer-only;
their volatile evidence cells should be generated or dated/committed
from evidence, never copied by hand into normative docs. Add a drift
test that scans README, public docs, package READMEs, site copy and
AGENTS.md for hand-written package/test totals, bare commit hashes,
dated measurements and "eleven/twelve/thirteen/25" style inventories,
with generated files exempt by path; benchmark notes must be refreshed
from the current JSON or carry a freshness assertion.

**Acceptance.** Changing the package catalog, version metadata or a
benchmark result requires no hand edit to user prose; generated views
and tests fail when a derived count disagrees with its source; no
user-facing doc hard-codes package/library/test totals, hashes or
dates; the kernels note agrees with the current committed result (or is
generated from it); the drift guard runs green and catches a planted
stale count.

### 153. Source comments and public module docs: caller contracts, not engineering chronicles

**Why.** Item 147 landed only a diet and a style-guide rule; the prose
audit explicitly excludes every source file's comments, so long
development narratives, measurement history and reviewer-directed prose
still sit above compiler passes, std modules and rho-libs sources. The
same commit-history voice appears in internal notes. A comment should
explain the invariant or non-obvious why beside the code it governs, and
public `///` docs should state the caller's contract; neither is a diary.

**Change.** Audit every public `///` block and the largest compiler,
std and rho-libs comment headers against spec/style.md's two shapes.
Keep one-sentence contracts, arguments, returns, errors and lifetimes on
public APIs; move proofs, alternatives considered and measured history
to the reference chapter or `lab/notes/`; delete self-narration and
stale counts. Treat copied measurements in comments as data that must be
removed or generated. Extend the mechanical prose audit with a
source-comment register check (banned historical/ledger markers in
comments, publishable `///` pages rendered by `rho doc`), while keeping
an allowlist for ordinary technical uses. Record a per-area
disposition for the largest comment blocks and have a fresh reader
verify the public API pages read as contracts without consulting the
compiler source.

**Acceptance.** No public `///` module/function page narrates history,
test runs or reviewer commentary; the largest comment blocks are
shortened, moved or justified as invariants; every normative sentence
that was removed lands in the owning reference page; comments contain
no stale hand-copied test/benchmark counts, commit hashes or dates; the
generated API pages render cleanly and the style-guide check plus a
fresh-reader sample review are green.

### 154. Release pipeline hardening: self-contained artifacts and real install gates

**Why.** The release path still has known holes that cannot be deferred
as debt. `packages/vscode` depends on `vscode-languageclient` while the
release workflow packages it with `vsce package --no-dependencies`, so
the VSIX can ship without its runtime dependency. Tag builds run only a
fast subset rather than the full release gate; publish jobs time out at
fifteen minutes while every one of the thirteen library manifests runs a
workspace-wide `prepublishOnly`; there is no dry-run, resumable publish
or post-publish registry installation check. CI installs neither
wasmtime nor wasm-tools/wasm-opt, so those tests silently skip.

**Change.** Make every published artifact self-contained: bundle or
whitelist the VS Code client runtime, pin the vsce version, and add a
clean-profile VSIX install/activation smoke. Pin and install the wasm
toolchain in CI so parity/component/opt tests execute or fail loudly.
Run the complete release gate (browser, soak, Electron, engine matrix
where available) for a release candidate, not only the fast suite.
Replace per-package workspace-wide prepublish hooks with a per-package
prepack build, split publish into bounded resumable jobs with a
dry-run, and add a fresh-registry install/import smoke that verifies
every public package. Update release docs and tests to match the real
workflow; these are release blockers, not post-release debts.

**Acceptance.** A clean machine can install the VSIX and activate the
language server; packed artifacts contain their runtime dependencies;
CI fails or runs the wasm-tool tests with the pinned tools; a dry-run
rehearses the full publish without network credentials, a resumed
publish skips already-published versions safely, and the registry smoke
installs and imports every public package from the real registry; tag
release runs the full gate.

### 155. Make @rho-libs/kernels and @rho-libs/ndarray genuinely fast, with guaranteed accelerated paths

**Why.** `@rho-libs/kernels` is meant to be the shared performance
substrate, and `@rho-libs/ndarray` the high-level numeric library on top
of it. That promise is currently only half met. The refreshed kernels
record shows `add-i32-4096` at 0.98x (about 9x slower than the plain
loop), `copy-f64` at 1.00x (about 2x slower), and f32/f64 reductions,
dot and closure map with no speedup; only f64/f32 axpy and gemm became
real wins. `kernelcons.json` predates the later vectorizer gains and
still shows nn's existing hand-SIMD arms 2-6x faster than kernels, with
only a slight dot-col win and a slightly slower nn.sum adoption.
`lab/notes/kernels149.md` still narrates the superseded 1.00x run. The
root cause is architectural: kernels shipped plain scalar loops and
depended on the still-immature auto-vectorizer, so a wrapper/core call
shape, guard or engine SLP heuristic decides whether the library is fast.
A performance foundation cannot be half done, and its core operations
cannot be delegated to future compiler work.

**Change.** Commit to the shared numeric stack: accelerations belong in
kernels and ndarray, and domain libraries consume them. Every public
kernel/ndarray operation gets an explicit performance class in its API
docs and test manifest:

- **Accelerated** — carries a real internal SIMD/vector arm under
  `#[cfg(simd)]` (typed vectors or the low-level SIMD surface inside
  the package), a scalar fallback under `#[cfg(not(simd))]` or for
  tails, and a measured contract. It must not rely on the automatic
  vectorizer to honor its performance claim. Wrappers and shape checks
  stay cheap and outside the hot loop; the core is inlined or the
  wrapper folds into it so a helper call does not eat the gain.
- **Scalar** — only where vectorization would change required semantics
  (strict left-to-right f64 sum/dot and arbitrary closure map are
  current examples); labelled scalar convenience, excluded from the
  accelerated list, with the reason and exact order documented. Core
  bulk operations used by nn/audio/graphics/ndarray — fill, copy,
  elementwise arithmetic, scale/axpy, reduction families the hardware
  can lawfully widen, dot, and dense matmul — must be accelerated, not
  excused as scalar.

Deliver in measured slices. First fix integer add, copy/fill and the
remaining f32/f64 elementwise/axpy/gemm gaps with explicit internal
vector arms and wrapper streamlining. Give GEMM a blocked,
register-tiled vector kernel that beats nn's existing hand-written
matmul, not just its scalar baseline. Add i64 and byte/Bytes window
primitives only where a consumer migration needs them. Benchmark
ndarray's elementwise, in-place/Into, reductions and matmul paths
separately from raw kernels, because ndarray's shape/broadcast and
allocation overhead is part of its promise. Retake three-way records
for every operation on V8 and wasmtime, at multiple sizes including
tails, small inputs and 4096-element bulk; require a declared minimum
speedup over the SIMD-off scalar baseline, no slower than the plain
optimized loop, and no slower than the existing hand-written domain
arm it is meant to replace. Regressions fail a calibrated performance
gate; absolute wall numbers live in machine-readable records, not
prose. Rewrite `lab/notes/kernels149.md` from the latest JSON or
generate it, refresh `kernelcons.json`, and remove the D1 "landed
whole / non-gating" wording; no performance debt row remains for 0.1.0.

**Acceptance.** Each accelerated kernel and ndarray path has an
explicit internal vector arm, scalar fallback, and a fresh
three-way/two-engine record showing the declared minimum gain over its
own scalar baseline, parity or better against the plain loop, and
parity or better against the best existing domain alternative; no core
bulk operation above is left scalar; small/tail/empty inputs and
`features=[]` scalar arms stay correct and bit-identical where the law
promises exactness; ndarray benchmark records cover elementwise,
no-temporary/Into, reductions and matmul and show the advertised gains;
kernels notes and consumer records agree with committed results;
calibrated CI/release performance gates fail on a planted regression;
the readiness ledger records actual evidence rather than a deferred
debt.

### 156. Close the public-surface audit findings before release

**Why.** Earlier audits found user-visible rough edges that are still
present and now sit behind a single-item todo: `std/test` keeps typed
`eqBool/eqI32/eqStr/eqBytes/eqF64/eqShow` beside generic `eq`, std
numeric modules keep width-suffixed twins (`add64`, `minI64`, `sumI64`,
`encodeI32`, `parseI32In`), the parser still carries `Ext` as a
"future" reserved pin, the checker still synthesizes `Future$<name>`
types in a language whose docs promise clean async types, and `pub` is
documented as privacy while cross-module imports accept non-pub
declarations. Lint rules and quick fixes remain split between compiler
and LSP. These are product/API consistency issues, not implementation
trivia.

**Change.** Decide and land each one: collapse `std/test` to generic
assertions plus explicit float/approximate helpers; unify numeric APIs
through overloading/methods/defaults where hardware width is not
load-bearing; make `ext` a normal identifier and remove the future-pin
diagnostic; hide synthetic future types from hover/inlay/docs or expose
a designed async surface; settle `pub` semantics (enforce privacy or
document/export exactly what the checker allows) across checker, LSP,
`rho doc` and completion; derive lints and quick fixes from one rule
table with CLI/LSP parity tests. Update specs, diagnostics, docs and
tests in the same change; no item is deferred as "polish debt".

**Acceptance.** Each listed surface has one documented law and one
implementation; compiler/LSP/docs agree on `pub`, async hover/inlay
types and lint rules; no stale `future 'ext'` pin remains; generic test
assertions replace the typed family with migrated std/docs/tests;
numeric cleanup keeps hardware-width APIs where they carry ABI/SIMD
meaning and removes accidental suffix twins; full fast suite and docs
checks green.

### 157. Compiler pass manager, shared analyses and per-pass verification (before more optimization passes)

**Why.** Optimization is a hand-unrolled sequence inside `compileChecked`:
every new pass edits the central function, adds another `CompileOptions`
boolean (`boundsCompoundOpt`, `borrowSandwichOpt`, `readOnlyParamsOpt`,
`devirtInterOpt`, ...), and documents its ordering obligations in prose
above the call. Passes mutate the structured slot IR in place; analysis
helpers are per-pass scans (`vec.ts`'s collect, `bounds.ts`'s
`analyzeLoop`, `hoist.ts`'s `scanLoop`, ...), and `irwalk.ts` still notes
four passes once carried byte-identical copies. The only RC verifier run
in the production pipeline is the single `verifyRcBalance` after all
post-insertion passes; there is no per-pass invariant check, pipeline
trace or IR dump between stages. Adding a pass therefore means touching
core compilation, duplicating scans and guessing which earlier rewrite
shaped the input. Every further optimizer improvement — SSA, vectorizer,
inlining, lifetime passes — multiplies this coupling.

**Change.** Extract the current sequence into a real pass pipeline before
more optimization work, without changing behavior: pass descriptors
(name, scope/phase, required IR dialect, analyses consumed/produced,
target/feature prerequisites, configuration), a pipeline builder per
opt level/target, and a manager that runs them in order. Keep the
existing `speed`/`size`/`none` results byte-identical in the extraction
slice. Add shared analysis infrastructure over the current IR — loop and
control structure, local defs/uses, dominating conditions,
effects/purity/escape and bounds facts, vectorization legality/cost —
with caching and explicit invalidation when a pass mutates the module.
Move A/B switches from public compile options into internal pipeline
configuration. Add developer-only instrumentation: per-pass timing,
IR snapshots/dumps, changed-node summaries, a vectorization/pass remark
stream, and `verify-each` (RC balance after insertion, ownership/shape
invariants, verifier checks for passes that rewrite control flow).
Single-pass tests drive registered passes through the manager rather
than reimplementing the pipeline. SSA is not a prerequisite for this
extraction; the manager and analysis interfaces must outlive the IR
change.

**Acceptance.** Default, size and none builds produce byte-identical wasm
before and after the extraction; adding a new pass requires only its
module, descriptor and pipeline registration (no edit to
`compileChecked`'s body), demonstrated by a no-op and a small internal
test pass; the manager prints the resolved order and rejects a pass
whose declared prerequisites are unsatisfied; a planted pass bug is
caught by `verify-each` with the failing pass name, and disabling the
check restores performance; cached analyses are invalidated on mutation
(tested with a mutating pass); existing pass-off A/B switches and their
records still work through internal pipeline configuration; the full
compiler and release gates stay green.

### 158. Optimization IR and SSA migration: an explicit incremental architecture program

**Why.** The mid-level IR's local slots mirror wasm locals and its
control flow is structured; that is convenient for RC insertion and the
wasm emitter (keep it as MIR/LIR), but global dataflow, value numbering,
LICM, alias-aware bounds and loop vectorization are then forced into
per-pass local pattern matching. SSA is the standard substrate for those
analyses, yet a big-bang rewrite before 0.1.0 would risk the working
compiler. Leaving this undecided is also not acceptable: 0.1.0 is the
point where external contracts freeze, while the optimizer architecture
needs a planned evolution rather than more ad-hoc passes.

**Change.** Write and accept an architecture decision record before
starting the migration: compare CFG+SSA with structured SSA/block
arguments (and region/sea-of-nodes alternatives) for a structured wasm
target; separate MIR (typed ownership/RC, memory effects, trap and
region facts preserved) from an optimization IR and a lowering/legalize
step back to structured LIR. Make ownership, alias, effects, bounds and
float/order laws explicit enough that optimization passes do not depend
on lowerer spelling or sit before RC insertion by accident. Introduce
the chosen optimization IR incrementally: first a canonical,
def-use/dominance-bearing form for analyzable regions or functions,
then migrate passes in descending payoff — constant propagation/GVN,
bounds/range, LICM/hoisting, strength reduction, unrolling, then the
SIMD vectorization pass with a target cost model and legal scalar
fallback. Keep the old pipeline and `--opt none` as semantic oracles;
new and old run behind a flag with differential output, trap, NaN/-0 and
leak comparisons until the new path is proven. The ADR names SSA/IR
ownership, the migration order and what remains MIR; no hidden rewrite
after release.

**Acceptance.** The ADR is accepted and linked from `spec/internals/`;
a spike demonstrates canonical SSA (or structured-SSA) construction,
round-trip to wasm and dominance/use-def queries on a real numeric
loop; at least one substantial pass (constant propagation/GVN or the
vectorizer) runs on the new IR with output identical to the old
pipeline on the corpus and equal-or-better measured performance;
ownership/RC/trap/NaN differential tests run both pipelines; the
vectorizer obtains its facts from declared analyses and target/cost
model rather than matched lowerer shapes; `--opt none` remains the
independent scalar oracle. This is scheduled architecture work, not a
deferred debt entry.

### 159. Move nn, audio and graphics off direct SIMD: consumers use kernels/ndarray

**Why.** Nine domain modules currently import `std/simd` and carry
their own hand-written vector arms: audio's `audio.resample` and
`dsp.convolve`, graphics' PNG row filters and YUV converts, and nn's
backward, conv, elementwise, optim and product kernels. That leaves
each domain library responsible for SIMD correctness, bit-exact twins,
feature-off fallbacks and A/B maintenance, duplicates the same
elementwise/axpy/matmul/stencil logic across packages, and lets a
domain-local arm outrun the shared kernels — the opposite of a
performance foundation. Once kernels/ndarray meet their performance
contracts, these libraries should consume them rather than reaching
for raw SIMD.

**Change.** Make the shared numeric stack the only normal SIMD owner.
Inventory every direct SIMD import in `@rho-libs/audio`,
`@rho-libs/graphics` and `@rho-libs/nn` with the operation and shape it
needs, then supply reusable scalar-typed primitives in kernels (or
ndarray where shape semantics belong): f32/f64 axpy, scale and
elementwise update for nn's optimizers; f32/f64 blocked matmul for
product; conv/stencil/window primitives for conv2d/backward and audio
FIR; byte/Bytes window map, interleave/deinterleave and pack kernels
for PNG row filters and YUV converts; reductions and dot where the
order law permits. Migrate in order of size and payoff — nn
matmul/elementwise/optim first, then audio dsp/audio, then graphics
PNG/YUV — only after the corresponding kernel beats the existing arm
and preserves the existing bit-exact and both-builds pins. Domain
modules call kernels/ndarray public APIs only; they import neither
`std/simd` nor raw wasm intrinsics nor package-internal typed-vector
escape hatches. Where a genuinely domain-specific algorithm has no
reusable primitive (for example a data-dependent gather resampler or
a signed-zero/NaN-sensitive activation), keep the special arm only
with a recorded justification: the primitive it cannot express, the
measured gap, why it cannot move behind a reusable kernel, and an
allowlist entry so it stays an explicit exception rather than silent
duplication. The compiled library boundary and tests enforce the
default: only kernels/ndarray (and compiler/raw-layer tests) mention
SIMD internally.

**Acceptance.** `rg`/import-boundary test finds no direct `std/simd`
import or raw vector call in audio, graphics or nn except approved,
recorded exceptions; all migrated paths produce byte-identical results
against their previous SIMD-on and SIMD-off behavior where required;
each migrated path matches or beats the old hand-written arm on both
engines in a fresh `kernelcons` record; nn/audio/graphics retain their
own public APIs unchanged and still run correctly under `features=[]`
through kernels' scalar arms; any exception carries the justification
and A/B evidence; the shared stack is the only default place new SIMD
optimization is implemented.
