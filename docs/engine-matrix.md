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
| SIMD | `simd` | today's default surface, switchable (`features = []` turns it off; E0213 at the call sites) | the emitted code carries v128 | yes |
| Threads | `threads` | opt-in with codegen: the memory becomes an imported shared memory, the shared region reserves below the heap, std/atomic's primitives expand to single atomic instructions (`#[cfg(threads)]` gates the unit; the off build is byte-identical). What phase 1 answers per engine, below | the build declares it | yes |
| Reserved | `relaxed-simd` | reserved — no codegen yet | the build declares it | yes |
| Reserved | `tail-call` | reserved — no codegen yet | the build declares it | yes |
| Reserved | `memory64` | reserved — no codegen yet | the build declares it | yes |
| Reserved | `js-promise-integration` | reserved — no codegen yet; import-shaped, so validation cannot see it on today's engines | the build declares it | no — the engine answers at instantiate |

Determinism law: a tier that can change results across engines is opt-in
and gives up bit-identity by declaration. `relaxed-simd` is the standing
example — its relaxed multiply-add and truncation instructions let the
engine pick the instruction shape, so results are engine-defined; when its
codegen lands, its docs will say exactly that path gives up bit-identity,
and nothing else in the tier table touches results.

## The engines

The probe grid, answered per engine by `node tools/enginematrix.mjs`
(`--chrome` adds the browser row; the fast leg `tools/enginematrix.test.mjs`
pins the Node row and the wasmtime row when one is on PATH, and the Chrome
row rides `pnpm test:browser` inside `tools/browser-contract.test.mjs`).
The probes are the glue's own bytes — one tiny module per feature whose
validation IS the feature's minimum shape — so a cell here is exactly what
the glue's refusal acts on:

| Engine | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration |
| --- | --- | --- | --- | --- | --- | --- |
| Node (in-process WebAssembly) | yes | yes | yes — the whole tier: shared memory, atomics, `memory.atomic.wait`/`notify` from inside wasm, worker_threads sharing one Memory object | yes | yes | n/a — no probe |
| wasmtime (the parity sweep's reference runtime) | yes | yes | validates, then refused — two walls: a module DEFINING a shared memory fails at instantiate ("shared memory support is disabled for this engine", `-W threads=y -W shared-memory=y` accepts it), and a rho threads module — whose memory is an IMPORT (`rho.memory`, the host-glue contract) — fails earlier still under plain `wasmtime run` with "unknown import: rho::memory has not been defined", because a plain wasmtime command provides no host glue to create the one shared memory. The documented ceiling, never a default build's shape | yes | yes | n/a — no probe |
| Chrome / Chromium (headless, `test:browser`) | yes | yes | yes (the probe validates; the browser pool story — cross-origin isolation headers — is the threads phase plan's, not landed) | yes | yes | n/a — no probe |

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

## The corpus legs

The FEATURE grid above is half the matrix; the program half — every
example, project, std driver and language pin running bit-for-bit
identically under every engine — is the parity sweep:

    node tools/wasmparity.mjs        # the whole corpus, Node + wasmtime
    pnpm test:browser                # the Chrome contract legs

The sweep's exit-status window (wasmtime refuses `proc_exit` codes above
126) and its skip law (a missing engine skips its leg cleanly) are pinned
by `tools/wasmparity.test.mjs` and documented in its header.

## Where the law lives

- The tier table and the probes: `packages/compiler/src/features.ts`.
- The manifest key and the deprecated `simd` alias: `packages/cli/src/manifest.ts`.
- The section recording (ABI v5, the feature block): `packages/compiler/src/wasm/emit.ts`, read by `packages/compiler/src/abi.ts`.
- The host probe and the named refusal: `packages/compiler/src/host.ts` (`RhoFeatureUnsupported`), and the generated glue's probe block in `packages/cli/src/glue.ts`.
- Target selection from browserslist: `packages/cli/src/browserslist.ts` (the SIMD row pinned; reserved tiers are never auto-enabled by a browserslist — explicit configuration only).
