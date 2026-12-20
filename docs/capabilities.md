# The capability matrix

What each std unit needs, inferred from its parsed body by the
compiler's own walk (`inferSourceCapabilities`, the same one
`rho doc --capabilities` runs): the wasm feature tiers the unit states
with `#[requires(...)]` or uses (the `V128` type, a SIMD builtin call),
and the built-in host groups (`rho_*` import namespaces) its `extern`
declarations read. A unit with none is **pure**: it instantiates from
the empty import object on any baseline engine. The matrix is the
source-level maximal reading; a build's `[build].features` list picks
which cfg'd bodies compile, and the compiled module's `rho_abi` section
records the build-shaped union (ABI v6).

Regenerate with `node tools/capabilities-page.mjs` after changing a std
unit — `tools/capabilities.test.mjs` fails when this file and the
tree disagree, so the page cannot drift from the sources.

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | serial | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `arrays` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `audio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `base64` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bench` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bigint` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bits` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bitset` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bytesio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `canvas` | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · |
| `case` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `checked` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `clock` | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · |
| `codec` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `color` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `crypto` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `csv` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `decimal` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `deque` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `design` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `dsp` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `fmt` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `font` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `geom` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hash` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hyphen` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `image` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `inflate` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `ini` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `io` | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · |
| `iter` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `json` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `linalg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `log` | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · |
| `lru` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `math` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `nn` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `omap` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `parse` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pdf` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pqueue` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `props` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `random` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `regex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `securerandom` | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · |
| `serial` | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · |
| `simd` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `sort` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `svg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `test` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `tex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `text` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `time` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `unicode` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `video` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `wav` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `webaudio` | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · |
| `xml` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `arrays` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `atomic` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `audio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `base64` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bench` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bigint` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bits` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bitset` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bytesio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `canvas` | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · |
| `case` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `checked` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `clock` | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · |
| `codec` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `color` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `crypto` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `csv` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `decimal` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `deque` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `design` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `dsp` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `fmt` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `font` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `geom` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hash` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hyphen` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `image` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |
| `inflate` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `ini` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `io` | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · |
| `iter` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `json` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `linalg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `log` | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · |
| `lru` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `math` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `nn` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |
| `omap` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `parse` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pdf` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pqueue` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `props` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `random` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `regex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `securerandom` | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · |
| `simd` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |
| `sort` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `svg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `test` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `tex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `text` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `time` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `unicode` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `video` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `wav` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `webaudio` | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · |
| `xml` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

## The columns

- **pure** — no capability recorded: the unit instantiates from the empty import object. The capability test pins it: every unit marked pure here compiles under `features = []` and instantiates from `{}`.
- The wasm tiers (`simd` and the reserved `relaxed-simd`, `threads`, `tail-call`, `memory64`, `js-promise-integration`) are the build's `[build].features` vocabulary — `features.ts` carries the tier law and the per-engine probes.
- The host groups (`clock`, `canvas`, `audio`, `serial`, `crypto`, `console`, `stream`, `debug`) are the built-in `rho_*` import namespaces: a host that cannot bind one refuses the module at instantiate, naming the group. The `std/host`-bound units say which; every other unit reads none.
- The wasm tiers (`simd`, the opt-in `threads` tier, and the reserved `relaxed-simd`, `tail-call`, `memory64`, `js-promise-integration`) are the build's `[build].features` vocabulary — `features.ts` carries the tier law and the per-engine probes. A pure-marked unit whose body is one cfg'd arm throughout (std/atomic) still loads pure — the threads requirement is the build's selection law, named at every dropped use.
- The host groups (`clock`, `canvas`, `audio`, `crypto`, `console`, `stream`, `debug`) are the built-in `rho_*` import namespaces: a host that cannot bind one refuses the module at instantiate, naming the group. The `std/host`-bound units say which; every other unit reads none.
- Conditional compilation is the vocabulary's selection law: `#[cfg(tier)]` / `#[cfg(not(tier))]` mark an item as one variant of its name (the build compiles exactly the selected variants; a use of a dropped name is the ordinary undefined-name error naming the variant), `#[requires(tier)]` states a function's own contract (E0213, `feature-disabled`, at the use under a build without the tier), and `#![requires(tier)]` states a module's. The worked examples are std/image's row copies (`copyRow16`, `addPrevRow16`) and std/nn's kernels — the accelerated arm under `#[cfg(simd)]`, the bit-identical baseline under `#[cfg(not(simd))]`, every pair pinned under both builds.

## The engines

The matrix above is crossed with [the engine matrix](engine-matrix.md)
(which owns the tier grid and its probe law): an engine runs a unit
when its probe row answers yes to every tier the unit's maximal set
names — a tier it refuses is a named refusal at validate or
instantiate, never a bare compile error. The host groups are not the
engine's half of the answer: an engine never binds a group, the host
around it does (`rho run` and the site's run paths bind the built-in
groups, crypto where the platform carries it; `instantiateRho` binds
what the caller passes). The grid below is the probes' own answers
for the engines this repo tests — `tools/capabilities.test.mjs` holds
these cells to the live Node probes (and the wasmtime row when one is
on PATH), and `node tools/enginematrix.mjs` re-answers the grid on any
machine.

| Engine | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Node (in-process WebAssembly) | yes | yes | yes | yes | yes | n/a — no probe |
| wasmtime (the parity sweep's reference runtime) | yes | yes | yes | yes | yes | n/a — no probe |
| Chrome / Chromium (headless, the browser legs) | yes | yes | yes | yes | yes | n/a — no probe |

- **Node (in-process WebAssembly)** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).
- **wasmtime (the parity sweep's reference runtime)** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).
- **Chrome / Chromium (headless, the browser legs)** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).

The playground page reads the same rows: its build step renders this
inference over the tree into a per-unit index (the browser row above
crossed with the playground's own host-group binding set), and the std
picker badges every unit the browser playground cannot run with the
capability it names here.
