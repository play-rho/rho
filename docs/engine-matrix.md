# The WebAssembly engine matrix

Engines do not share one wasm. rho's law for that is **feature tiers**:
*baseline* — core wasm plus bulk memory, multi-value, sign extension,
non-trapping float-to-int conversions and reference types, every engine
since 2021 — plus opt-in tiers per optional feature. Everything rho lowers
to the baseline by default; a build declares the tiers it needs in
`rho.toml`'s `[build].features` list, the compiled module's `rho_abi`
section records the tiers its code actually uses, and every host (the
compiler's `instantiateRho`, the generated web glue) probes each recorded
tier with `WebAssembly.validate` over one tiny probe module before
instantiating — refusing by name, never with the engine's bare compile
error.

## The tiers

| Tier | Feature name | Status | Recorded when | Probe |
| --- | --- | --- | --- | --- |
| Baseline | — | the default; everything in rho including std lowers to it | never (no entry means baseline) | — |
| SIMD | `simd` | today's default surface — the fixed-width families through std/simd (`f32x4`, `i32x4`, `f64x2`, `i64x2`, `i16x8`, `i8x16`, the compares, `bitselect`, the convert/trunc_sat/rounding families, the extended loads, the dot) — switchable (`features = []` turns it off; E0213 at the call sites). Floors: Chrome/Edge 91, Firefox 89, Safari/iOS 16.4, Node 16.4, Deno 1.9 — the same cutoffs `packages/cli/src/browserslist.ts` pins | the emitted code carries v128 | yes |
| Threads | `threads` | opt-in with codegen: the memory becomes an imported shared memory, the shared region reserves below the heap, std/atomic's primitives expand to single atomic instructions (`#[cfg(threads)]` gates the unit; the off build is byte-identical). What each engine answers for it, in the grid below | the build declares it | yes |
| Reserved | `relaxed-simd` | reserved — no codegen yet; every browser engine has it since Safari 27.3, Firefox 145 is its own floor, and Wasmer/wasm3 have none (the landscape section below) | the build declares it | yes |
| Reserved | `tail-call` | reserved — no codegen yet; every engine in the grid below has it, Safari 18.2 being the floor (the landscape section below) | the build declares it | yes |
| Exception handling | `exception-handling` | codegen tier whose switch is the panic mode (`[build] panic = "unwind"`): a trap throws the module's trap tag, every cleanup-carrying function carries a `try_table` landing pad, and `defer`/`Drop` run on the trap and exit paths. Recording is per-byte like `tail-call`'s. The DEFAULT stays abort: the floor measurement (`lab/results/exception-handling.json`) refused the probe under plain wasmtime 40 on the measuring machine, and one failing engine keeps every default abort until the matrix answers yes everywhere | the emitted code carries a `try_table`/`throw` (an unwind build only) | yes |
| Reserved | `memory64` | reserved — no codegen yet; the browsers are complete as of Safari 27.3, Wasmer has none (the landscape section below) | the build declares it | yes |
| Reserved | `js-promise-integration` | reserved — no codegen yet; import-shaped, so validation cannot see it on today's engines; Node 26 is on, wasmtime never (it routes async through the component model) | the build declares it | no — the engine answers at instantiate |

Determinism law: a tier that can change results across engines is opt-in
and gives up bit-identity by declaration. `relaxed-simd` is the standing
example — its relaxed multiply-add and truncation instructions let the
engine pick the instruction shape, so results are engine-defined; when its
codegen lands, its docs will say exactly that path gives up bit-identity.
Two measured caveats, recorded by the tier probe
(`lab/relaxsimd-probe.mjs`, record `lab/results/relaxsimd.json`, note
`lab/notes/relaxsimd.md`): first, the proposal's spec change also
re-defined the CORE `f32x4/f64x2` `min`/`max` — a NaN operand or a
+0/-0 pair now returns an implementation-defined choice — so the default
SIMD tier's `f32x4Min`/`f32x4Max`/`f64x2Min`/`f64x2Max` wrappers stand on
measured engine behavior for that corner, not on a spec guarantee
(std/simd's documented law holds on both engines probed); second, the
proposal's madd family answered the FUSED shape on both probed engines
(V8, wasmtime 40) on this FMA-capable CPU while the spec permits either
shape per environment — a non-FMA CPU flips the answer without any
engine change. The probe itself: every one of the nineteen shipped
relaxed opcodes validates and runs default-on on both engines, and all
110 relaxed corner cases plus 95 core-twin corners answered bit-identically
across them; the tier still stays reserved — implementation-defined
answers are a fact of the spec, not of these two engines, and no std
kernel exists whose calls could move to a relaxed op (the capabilities
page's cfg(simd) pairs are unlanded stage-8 units). Nothing else in the
tier table touches results.

## The engines

The probe grid, answered per engine by `node tools/enginematrix.mjs`
(`--chrome` adds the browser row; the fast leg `tools/enginematrix.test.mjs`
pins the Node row and the wasmtime row when one is on PATH, and the Chrome
row rides `pnpm test:browser` inside `tools/browser-contract.test.mjs`; the
Firefox row rides the contract leg
`node --test tools/browser-contract-firefox.test.mjs` through geckodriver).
The probes are the glue's own bytes — one tiny module per feature whose
validation IS the feature's minimum shape — so a cell here is exactly what
the glue's refusal acts on:

| Engine | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Node (in-process WebAssembly) | yes | yes | yes — the whole tier: shared memory, atomics, `memory.atomic.wait`/`notify` from inside wasm, worker_threads sharing one Memory object | yes | yes | yes | n/a — no probe |
| wasmtime (the parity sweep's reference runtime) | yes | yes | validates, then refused — two walls: a module DEFINING a shared memory fails at instantiate ("shared memory support is disabled for this engine", `-W threads=y -W shared-memory=y` accepts it), and a rho threads module — whose memory is an IMPORT (`rho.memory`, the host-glue contract) — fails earlier still under plain `wasmtime run` with "unknown import: rho::memory has not been defined", because a plain wasmtime command provides no host glue to create the one shared memory. The documented ceiling, never a default build's shape | yes | NO — plain wasmtime 40 on the floor-measuring machine refuses the probe (`lab/results/exception-handling.json`); the landscape table's floor is 47, so the cell flips when this machine's runtime catches up. This NO is exactly why the panic default is abort | yes | n/a — no probe |
| Chrome / Chromium (headless, `test:browser`) | yes | yes | yes — the whole tier, page-side now: shared memory, atomics, wait/notify from inside wasm, and the runtime package's worker pool (`spawnRhoWorkerPool`) sharing one `WebAssembly.Memory` — the recorded legs run it (`counter=2000` exact, two workers). The PAGE floor is cross-origin isolation: COOP/COEP response headers are what let a page hold a `SharedArrayBuffer`, which the local preview sends on the routes that need them and GitHub Pages cannot — the playground's threads toggle states that law where it holds. The engine floors are the landscape table's threads row below (Chrome 74, Firefox 79; Safari reads `flag` there and no recorded leg claims it) | yes | yes | yes | n/a — no probe |

Measurement law: every cell whose **Measured** column says **CI** is
re-answered by the engine-matrix workflow on every run of the repository's
CI (`.github/workflows/engine-matrix.yml`), and the job output carries the
measured row — the table below is the published view, not the source. The
cell VALUES below stay the hand measurements until the workflow's first
green run lands them; the mark only says which cells the legs watch. A
cell whose value drifts from a CI leg's answer reds the leg (the legs pin
the published row), so a browser regression is found by CI, not by a user.

| Engine | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | Measured |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Node (in-process WebAssembly) | yes | yes | yes — the whole tier: shared memory, atomics, `memory.atomic.wait`/`notify` from inside wasm, worker_threads sharing one Memory object | yes | yes | yes | n/a — no probe | CI (the fast suite's `enginematrix` leg, every push and PR) |
| wasmtime (the parity sweep's reference runtime) | yes | yes | validates, then refused — two walls: a module DEFINING a shared memory fails at instantiate ("shared memory support is disabled for this engine", `-W threads=y -W shared-memory=y` accepts it), and a rho threads module — whose memory is an IMPORT (`rho.memory`, the host-glue contract) — fails earlier still under plain `wasmtime run` with "unknown import: rho::memory has not been defined", because a plain wasmtime command provides no host glue to create the one shared memory. The documented ceiling, never a default build's shape | yes | NO — plain wasmtime 40 on the floor-measuring machine refuses the probe (`lab/results/exception-handling.json`); the landscape table's floor is 47, so the cell flips when this machine's runtime catches up. This NO is exactly why the panic default is abort | yes | n/a — no probe | hand (the fast leg answers it whenever a wasmtime is on PATH; no CI runner ships one) |
| Chrome / Chromium (headless, `test:browser`) | yes | yes | yes (the probe validates; the browser pool story — cross-origin isolation headers — is the threads phase plan's, not landed) | yes | yes | yes | n/a — no probe | CI (the `chrome-contract` job's matrix row and boundary suite) |
| Firefox (headless, geckodriver) | yes | yes | yes (the probe validates; cross-origin isolation still applies to a real sharedMemory, as everywhere) | yes | yes | yes | n/a — no probe | CI (the `firefox-contract` job's matrix row and boundary suite; cells published from the first green run) |

Safari has no row in this FEATURE grid: its CI leg (the `safari-contract`
job) drives the boundary round-trip contract suites — the value-level half
of the matrix — through the macOS runner's own `safaridriver`, not the
feature probes. The landscape table above is where Safari's feature floors
are recorded; when a probe row for Safari is wanted, it joins the
`safari-contract` job and this grid gets its row.

An engine that answers NO for a tier a module records is refused by name —
that row is what the tier law is for, not a defect. The threads row's
validate/instantiate split is why: the glue's probe answers what
`WebAssembly.validate` can see, and wasmtime's shared-memory refusal
fires one step later, at instantiate — so a threads artifact must never
ship to a plain-wasmtime target, and the tier's opt-in declaration is
what keeps the default build's bytes free of one (the probe matrix and
the design laws: `lab/notes/threads.md`). The browser families'
introduction versions (the numbers the vite plugin's browserslist mapping
pins for target selection) live in
`packages/cli/src/browserslist.ts` with their sources.

## The landscape beyond the tiers

The tier table is what rho lowers to; this section is what the engines
offer, so a tier's promotion can be decided against measured floors rather
than guesses. The numbers are a December 2026 reading of the
[webassembly.org feature table](https://webassembly.org/features/) (its
`features.json`), the same source the SIMD cutoffs in
`packages/cli/src/browserslist.ts` pin — a `flag` cell means the engine has
the proposal behind a switch, a `—` cell that it does not implement it.
Every cell here is the first shipped version unless it says otherwise.

### Standardized, and every browser engine has it

| Proposal | Chrome | Firefox | Safari | Node | Deno | wasmtime | Wasmer | wasm3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| tail-call (`return_call`) | 112 | 121 | 18.2 | 20 | 1.32 | 7.1 | flag | 0.9.0 |
| extended-const | 114 | 112 | 17.4 | 21 | 1.33 | 25 | 7.1 | 0.9.0 |
| memory64 | 133 | 134 | 27.3 | 24 | 2.2 | 30 | — | 0.9.1 |
| relaxed SIMD | 114 | 145 | 27.3 | 21 | 1.33 | 15 | 7.1 | — |
| GC | 119 | 120 | 18.2 | 22 | 1.38 | 47 | — | — |
| typed function references | 119 | 120 | 18 | 22 | 1.38 | 47 | — | 0.9.2 |
| multi-memory | 120 | 125 | — | 22 | 1.38 | 15 | 7.3 | 0.9.1 |
| JS String Builtins | 130 | 134 | 26.2 | flag | 2.1 | — | — | — |
| JS Promise Integration | 137 | 153 | 27 | 26 | 2.3.2 | — | — | — |
| exceptions, final (`exnref`) | 137 | 131 | 18.4 | 24.15 | 2.3.2 | 47 | 6.0 | 0.9.1 |

What this means per tier:

- **`tail-call`** is engine-complete: nothing in the grid below refuses a
  `return_call`. Its codegen, when it lands, lifts the one-return-shape law
  the tail-recursion pass lives under today (a cross-shape tail call can stay
  a call instead of a trampoline); the pass's loop rewrite stays the default
  because it costs nothing at run time.
- **`relaxed-simd`** just closed its browser row: Safari 27.3 and Firefox 145
  are the floors, and the pre-27.3 iOS installed base is why the
  `#[cfg(not(relaxed-simd))]` bit-identical arm is permanent. Wasmer and
  wasm3 refuse the tier outright, so a relaxed artifact never ships to a
  plain-Wasmer target — the same shape as the threads ceiling below.
- **`memory64`** is browser-complete as of Safari 27.3, with Wasmer the one
  hold-out among the runtimes. If stage 7's evaluation lands codegen, the
  browserslist floors are 133 / 134 / 27.3 and the tier stays off for Wasmer
  targets.
- **`js-promise-integration`** is a browser-and-embedder tier by nature:
  wasmtime will never carry it, so its hosts are the web glue, Node 26 and
  Deno 2.3.2. The async surface's own face does not wait for it: the
  async externs' completion form, the `await` state machine and the
  exported async fn's Promise face (the watch/done protocol over the
  module's own imports and plumbing exports) run on every engine the
  baseline serves — the tier's engine-native suspensions are only the
  JS glue's flavor, and that stays deferred with its evaluation record
  (`lab/results/js-promise-integration.json`).

### In standardization

| Proposal | Chrome | Firefox | Safari | Node | Deno | wasmtime | Wasmer | wasm3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| threads | 74 | 79 | flag | 16.4 | 1.9 | 15 | 4.0 | flag |
| wide arithmetic (64×64→128) | flag | flag | flag | flag | flag | 49 | 7.1 | 0.9.2 |
| compact import section | flag | — | — | flag | flag | 0.9.0 | 0.9.0 | — |

- **threads**: the codegen tier exists (the row above); the engine that
  still gates it is Safari, where the proposal sits behind a flag — on top
  of the cross-origin-isolation requirement every browser adds. The tier
  stays opt-in until Safari ships, whatever the other cells say.
- **wide arithmetic** is not a tier: the runtimes all have it (wazero and
  wasm-tools too) and no browser does, so it is a server-first candidate for
  `std/bigint` the day a tier is wanted — a `reserved` row in the table
  above would be a lie until `features.ts` names it.
- **compact import section** is a size-only proposal; it enters the
  conversation at stage 3's size budgets, not before.

### Deliberately not tiers

- **GC** — the engine row is complete, but rho's heap is linear memory with
  the RC pass's own headers; a GC-tier artifact would be a different memory
  model, not a faster one.
- **multi-memory** — Safari has none, and rho's one-memory law has no need
  of a second.
- **legacy exceptions** — the proposal is inactive; wasmtime implemented only
  the final `exnref` shape. A future cross-host catch would be built on the
  final proposal, and then the floors are Chrome 137 / Firefox 131 / Safari
  18.4 / Node 24.15.

### Earlier-stage proposals, for orientation

Stack switching (Chrome and wasmtime behind flags, Wasmer 7.0, wasm-tools —
the base of WASI 0.3's async), ESM integration (Deno 2.1 only), custom page
sizes (wasmtime 0.9.0, Wasmer 0.41, Binaryen — no browser; it would refine
the 64 KiB granularity of `initial-pages`), the extended name section (a
candidate for the rho-native debugger's name needs, tooling only), custom
descriptors, memory control, flexible vectors (SIMD beyond the fixed 128
bits), FP16, acquire-release atomics, compilation hints, shared-everything
threads and the component model (on paper in the engines, real in the tooling —
WASI preview 2 and 3 are built on it, and the 1.0 target keeps it a backlog
item over `rho_abi`).

## The corpus legs

The FEATURE grid above is half the matrix; the program half — every
example, project, std driver and language pin running bit-for-bit
identically under every engine — is the parity sweep:

    node tools/wasmparity.mjs        # the whole corpus, Node + wasmtime

The sweep's exit-status window (wasmtime refuses `proc_exit` codes above
126) and its skip law (a missing engine skips its leg cleanly) are pinned
by `tools/wasmparity.test.mjs` and documented in its header. The browser
contract legs — the boundary round-trips of the scalar boundary items, in
Chrome, Firefox and Safari — are the other program half:

    pnpm test:browser                                   # the Chrome contract legs
    node --test tools/browser-contract-firefox.test.mjs # the same plans under Firefox (geckodriver)
    RHO_SAFARI=1 node --test --test-name-pattern "Safari" \
        tools/browser-contract.test.mjs                 # the Safari boundary suite (safaridriver, opt-in)

Every leg skips by name when its browser or driver is absent (exit 0);
`tools/browser-contract-corpus.mjs` carries the one corpus — the compiled
modules, the boundary plans, the mirrors and the assertions — that all
three drivers share, so a cell here is judged identically per browser.

## The CI legs

The matrix's CI legs (`.github/workflows/engine-matrix.yml`) are the slow
legs the local gate deliberately does not carry; `pnpm build && pnpm test`
stays wall-clock-free and browser-free. The workflow runs:

- **`chrome-contract`** (ubuntu, every push and PR): `pnpm test:browser` —
  the contract suite, the site page test and the vite plugin's browser E2E,
  plus the feature grid's Chrome row inside the contract suite.
- **`firefox-contract`** (ubuntu, every push and PR): Firefox and geckodriver
  from Mozilla's own release channels (the `firefox-latest` installer
  endpoint and Mozilla's geckodriver repository — official prebuilts,
  resolved to the current release at run time), then the Firefox contract
  leg above: the boundary round-trips, the glue round-trips and the
  feature grid's Firefox row.
- **`safari-contract`** (macOS runner, every push and PR): `sudo
  safaridriver --enable`, then the Safari boundary suite under
  `RHO_SAFARI=1`. Safari ships with macOS; nothing is installed.
- **`jsc-bench`** (macOS runner, nightly and on dispatch):
  `node tools/engine-startup.mjs` measures the start-up split
  (boot/module/instance/first/steady) against the runner's own
  JavaScriptCore — the runner ships the engine, and the job never builds
  one. The record (with its machine block and load averages) uploads as an
  artifact named `engine-startup-<commit sha>`, one record per commit, the
  shape the regression flags read. bun and SpiderMonkey ride the same
  tool's skip-if-absent law: measured when present, a named SKIP line when
  not, never a red exit and never an install step.

**Why the bench has no SpiderMonkey row on CI**: Mozilla ships no official
prebuilt `jsshell` for the runners — the official product is Firefox; the
jsshell zips that exist are TaskCluster CI artifacts of in-progress builds,
and Homebrew's `spidermonkey` formula builds from source. Neither is an
official prebuilt, and the bench's law is that CI measures engines the
runner already ships, so the workflow omits the row instead of teaching CI
to build an engine. A machine with a SpiderMonkey on its PATH (or named by
`RHO_SPIDERMONKEY`) measures it locally, skip-if-absent.

The contract jobs fail only on a real contract failure or an engine that
refuses a tier the published row records as yes — a missing browser or
driver skips with its reason named. The bench is not a gate at all: it is
a nightly measurement, judged by the regression flags, not by CI red.

## Where the law lives

- The tier table and the probes: `packages/compiler/src/features.ts`.
- The manifest key and the deprecated `simd` alias: `packages/cli/src/manifest.ts`.
- The section recording (ABI v5, the feature block): `packages/compiler/src/wasm/emit.ts`, read by `packages/compiler/src/abi.ts`.
- The host probe and the named refusal: `packages/compiler/src/host.ts` (`RhoFeatureUnsupported`), and the generated glue's probe block in `packages/cli/src/glue.ts`.
- Target selection from browserslist: `packages/cli/src/browserslist.ts` (the SIMD row pinned; reserved tiers are never auto-enabled by a browserslist — explicit configuration only).
- The shared contract corpus and the drivers: `tools/browser-contract-corpus.mjs` (the boundary plans every browser leg asserts), `tools/firefox-driver.mjs` (the geckodriver transport), `tools/browser-contract-firefox.test.mjs` (the Firefox contract leg and the grid's Firefox row).
- The CI legs of everything above: `.github/workflows/engine-matrix.yml`; the start-up bench the JSC row rides: `tools/engine-startup.mjs`.
