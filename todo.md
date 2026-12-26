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


## Numeric computing

### 148. SIMD for users: compiler vectorization, typed vectors, raw intrinsics last

**Why.** `std/simd` exposes 170 one-line wrappers named after the wasm
instruction families (`f32x4Mul`, `i32x4TruncSatF32x4S`,
`i32x4DotI16x8S`, ...). A single untyped `V128` carries no lane type, so
every operation repeats its family in its name and the checker cannot stop
a float vector from being passed to an integer operation. There are no
vector literals, lane access is tied to compile-time literals, and `V128`
cannot live in a struct, array, enum payload or closure capture. This is an
assembler surface, not the language most performance-minded library authors
should meet. Meanwhile the automatic vectorizer in `compiler/src/vec.ts`
recognizes only a narrow set of counting loops, so std and rho-libs hot
routines carry hand-written `#[cfg(simd)]` arms over the raw wrappers. Most
ordinary scalar loops should be accelerated by the compiler; explicit
vectors are the exception, and wasm mnemonics belong to the implementation.

**Change.** Treat automatic vectorization as the primary SIMD feature and
the raw wasm surface as an internal escape hatch. Slices:

- **Vectorizer coverage.** Extend the loop vectorizer over contiguous
  `Array`, `Bytes` and fixed-array/slice windows for proven-safe pure
  elementwise bodies and reductions: integer arithmetic, lane-exact float
  chains, map/window shapes, tails and empty inputs, and the exact-order
  reduction shapes the bit-identity law admits. Preserve the trap-parity
  law: a widening that would trap earlier, change overflow behavior or
  reorder observable side effects stays scalar. Floating-point
  reassociation is never implied; an opt-in spelling for approximate
  reductions, if added, is a distinct documented mode whose results are
  allowed to differ from the scalar order. A SIMD-off build remains
  byte-identical to today's scalar result for every accepted program.
- **Vectorization remarks.** Give the compiler a readable account of every
  decision on request: loops that vectorized (width and operation family)
  and loops that stayed scalar with the reason (unsupported call, alias,
  bounds, trap parity, integer division, reassociation). The report is a
  diagnostic surface, never a gate on unrelated programs.
- **Typed explicit vectors.** Replace the primary user-facing vector API
  with typed values — a compiler-provided `Vec[T, N]` over the supported
  lane families or typed family values (`F32x4`, `I32x4`, `F64x2`,
  `I16x8`, ...), the choice settled by design. Operators and methods carry
  the lane type: `a * b + c`, splat, checked load/store windows, compile-
  time lane extract/replace, compare masks, conversions, shuffle, dot and
  reductions. Mixing lane families is a type error; vector values stay
  pure values with no heap allocation. Lower every operation to the
  existing V128 emitter machinery with no runtime call in a hot loop.
- **SIMD-off is a first-class build.** `simd` stays default-on but
  optional: `features = []`, a profile that omits it, a bundler target
  whose browserslist predates wasm SIMD, and engines without it all
  produce a scalar-only build. The vectorizer stays disabled when the
  surface is off; a typed vector operation used there refuses at
  compile time through the existing E0213 feature gate, exactly as a
  raw V128 builtin does, never silently emulates or emits V128. Every
  typed operation carries its `#[cfg(simd)]` accelerated definition;
  ordinary scalar code remains the baseline. No public library API is
  feature-gated on `simd`.
- **Demote the raw surface.** Move the wasm-mnemonic functions to an
  explicit low-level module (`std/simd/raw` or an internal primitive
  surface the compiler and tuned kernels import), keep their instruction
  coverage and tests, and stop presenting them as the normal SIMD API in
  README, guide, cookbook or examples. Re-express the std/rho-libs
  accelerated arms (`audio/dsp.convolve`, `audio/audio.resample`,
  `graphics/image` colour converts and the mixer/nn kernels) on the typed
  layer or as ordinary scalar loops for the vectorizer, keeping the
  bit-identical two-arm pins and A/B records.

**Acceptance.** The user guide teaches scalar loops and vectorized library
calls first, never a wasm mnemonic list; an unsupported vector width or a
float/integer family mix is a compile error; typed vector expressions
compile to V128 operations and allocate nothing; the vectorizer report
names both vectorized loops and refused loops with reasons, and new
representative kernels (elementwise map, axpy, dot, exact-order integer
reduction, float chain, padded/tail lengths) show measured speedups over
their scalar baselines with SIMD on/off results identical where the law
promises exactness; existing bit-identical FIR/resampler/YUV pins, the
SIMD library A/B record and the compiler suite stay green; the raw wasm
layer remains tested as an implementation surface; every typed/raw
surface is absent or refuses by name in a `features = []` build while
ordinary scalar programs compile unchanged and add no wasm SIMD feature
to their `rho_abi` record.

