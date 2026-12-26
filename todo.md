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
