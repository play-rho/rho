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

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `arrays` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `atomic` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `base64` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bench` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bigint` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bits` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bytesio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `case` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `checked` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `clock` | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** |
| `complex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `env` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · |
| `error` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `fmt` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `fs` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · |
| `future` | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hash` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `io` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `iter` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `json` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `log` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · |
| `math` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `mathsimd` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `memory` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `net` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · |
| `omap` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `parallel` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `parse` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `process` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · |
| `props` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `random` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `regex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `securerandom` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · |
| `simd` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `sort` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `stream` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · |
| `test` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `text` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `time` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `toml` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `trap` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `unicode` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `wasm` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

## The @rho-libs packages

The library packages beyond std — installed only when a program needs
them, each versioned with the toolchain (`spec/versions.md`) — carry
units under the same inference. The import spells the dependency key
(`import "graphics/image";`); the capability reading is the unit's own
source, exactly as above. **None of these units ride the browser
playground** — it serves @play-rho/std only — so a program that needs
one compiles with the toolchain's CLI or any manifest project
declaring the package.

### @rho-libs/collections

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `bitset` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `deque` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `lru` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pqueue` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/binary

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `codec` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `inflate` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `io` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `protocol` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/crypto

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `crypto` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/decimal

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `decimal` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/csv

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `csv` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/ini

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ini` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/xml

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `xml` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/graphics

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `color` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `design` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `font` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `geom` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hyphen` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `image` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `linalg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `mesh` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pdf` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `svg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `tex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/audio

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `audio` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `blocks` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `dsp` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `video` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `wav` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/web

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `canvas` | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `midi` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · |
| `serial` | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `webaudio` | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `webcodecs` | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `webgl` | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |
| `webgpu` | · | · | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/nn

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `nn` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/kernels

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `broadcast` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bytes` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `cmath` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `conv` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `convert` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `convolve` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `gemm` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `intvector` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `markers` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `mask` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `matmul` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `mixed` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `ops` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `protocol` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `quant` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `reduce` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `shared` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `smallint` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `vector` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `vectorf32` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/ndarray

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `anyarray` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `array` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `core` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `dense` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `densef32` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `densei32` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `densei64` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `fft` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `linalg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `numeric` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `storage` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/tensors

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `tensors` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/kernels

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `broadcast` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bytes` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `cmath` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `conv` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `convert` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `convolve` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `gemm` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `intvector` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `markers` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `mask` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `matmul` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `mixed` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `ops` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `protocol` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `quant` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `reduce` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `shared` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `smallint` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `vector` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `vectorf32` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/ndarray

| Unit | pure | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration | clock | canvas | audio | serial | webcodecs | webgl | webgpu | midi | crypto | console | stream | env | process | debug | net | wasi-streams | wasi-fs | wasi-poll |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `anyarray` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `array` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `core` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `dense` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `densef32` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `densei32` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `densei64` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `fft` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `linalg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `numeric` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `storage` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |

## The columns

- **pure** — no capability recorded: the unit instantiates from the empty import object. The capability test pins it: every unit marked pure here compiles under `features = []` and instantiates from `{}`.
- The wasm tiers (`simd`, the opt-in `threads` and `tail-call` tiers, and the reserved `relaxed-simd`, `memory64`, `js-promise-integration`) are the build's `[build].features` vocabulary — `features.ts` carries the tier table and the per-engine probes (`tail-call`'s codegen — the emitter's `return_call` at the lowered direct tail shapes — records the tier only when a byte went out, like simd's v128 mark). The tables' `exception-handling` column is the panic mode's tier: its switch is `[build] panic = "unwind"`, not the features list, and the recording is per-byte like tail-call's — an abort build emits no EH byte and records nothing, an unwind build records the tier so every glue probes before instantiate and refuses by name (the engine floors live in `lab/results/exception-handling.json`; until every target engine measures clean the default panic mode stays abort). A pure-marked unit whose body is one cfg'd arm throughout (std/atomic) still loads pure — the threads requirement is the build's selection rule, named at every dropped use.
- The host groups (`clock`, `canvas`, `audio`, `serial`, `webcodecs`, `webgl`, `webgpu`, `crypto`, `console`, `stream`, `env`, `debug`) are the built-in `rho_*` import namespaces: a host that cannot bind one refuses the module at instantiate, naming the group. The host-bound units — std's system services and the @rho-libs modules that name a group — say which; every other unit reads none.
- The WASI seam tiers (`wasi-streams`, `wasi-fs`) are preview1's two function sets declared in exactly two std units — fd 0/1/2 (`fd_read`, `fd_write`) in std/stream, the `path_*` file functions and the remaining `fd_*` in std/fs — the host surface the manifest's `[host] wasi` tiers name (`none | streams | fs | full`; absent is `full`). The setting is enforced, not advisory: the print family and `readLine` refuse under `none` at their call sites, a status-returning `main` refuses (its `_start` wrapper imports `proc_exit`; a unit main imports nothing), and an extern declaration whose tier the setting withholds refuses at the declaration (E0302, each naming the setting) — a `none` build instantiates from the empty import object. Hosts bind them per tier: wasmtime natively (a preopen is the fs tier's root), `rho run` over the process's stdio and working directory, the browser shims per page. A host binding neither function of the fs tier refuses the module at instantiate with `RhoFsUnavailable` — the named refusal names the module's fs functions and the fix (bind a shim over `wasi_snapshot_preview1`) — so an fs-tier program under a host with no file system fails with its reason, never a bare missing-import trap; the shared loader (`@play-rho/runtime`'s `instantiateModule`) applies the same gate. The recording follows the imports, not the setting: print's `fd_write` alone records `wasi-streams`, a std/fs call records both tiers, a `none` build records none.
- Conditional compilation is the vocabulary's selection rule: `#[cfg(tier)]` / `#[cfg(not(tier))]` mark an item as one variant of its name (the build compiles exactly the selected variants; a use of a dropped name is the ordinary undefined-name error naming the variant), `#[requires(tier)]` states a function's own contract (E0300, `feature-disabled`, at the use under a build without the tier), and `#![requires(tier)]` states a module's. The same rule selects by the build's TARGET: `#[cfg(target(browser))]` / `#[cfg(target(node))]` / `#[cfg(target(wasm))]` (and the `not` twins) select by the manifest's `[host].target`, with the fallback rule — a target-armed name keeps an arm under the build's target or the build refuses by name (E0303, `target-arm-coverage`). The worked examples are graphics/image's YUV chain cores (`yuvChainInto`, `rgbChainInto`) and nn's kernels — the accelerated arm under `#[cfg(simd)]`, the bit-identical baseline under `#[cfg(not(simd))]`, every pair checked under both builds (the image row copies moved behind `@rho-libs/kernels`' byte-window primitives, so their wrappers carry no pair of their own).

## The build policies

The section's capability list also carries the *build-policy names* —
not needs but decisions stated about the build itself, appended after
the host groups — nine exist today:

- `allow-leaks` — the build opted out of the hosts' exit-time
  live-objects check (`[build] allow-leaks = true`); a conforming host
  reads the record and skips the check.
- `overflow-trap` — a release build turned the i32/i64 `+`/`-`/`*`
  overflow checks on (`[build] overflow = "trap"`); the record is what
  the bench records read.
- `optional-externs` — the module carries at least one kept
  `extern "ns" optional fn ...;` (the protocol, spec/abi.md chapter 8): it
  instantiates on a host that binds none of the group, dispatches a
  bound pair through the module's exported `rho_optional` funcref
  table, and a call to an unbound slot traps with a record naming the
  extern — the program's own `externBound(ns, name)` probe takes the
  rho fallback instead. A host reading the capability list knows the
  module tolerates the group's absence before it instantiates.
- `canonical-flat` — the manifest spelled `[abi] canonical = "flat"`
  (the boundary wire, spec/abi.md chapter 5): every flat-eligible
  composite crossing an export's signature rides the flat wire — one
  wasm value per slot — with the module's own entry validating tags,
  ranges and rich parameters' spans in wasm before the body runs. The
  export rows still describe the shapes; this name is what says the
  wire is their flat expansion. A host that does not implement the
  flat wire refuses a module carrying the name — calling the flat
  wire with the heap convention corrupts the crossing.
- `fn-values` — the boundary carries an `fn` value (the closures-out
  crossing, spec/abi.md chapter 5): a signature hands the host a
  callable built over the module's own `rho_invoke` export, and the
  module-side registration table keeps the closure's environment
  alive until the host releases it through `rho_js_release` — whose
  answer is the table's remaining entries, the pin a test reads. The
  module also carries the boundary region (the invoke area, the
  entry-context save stack, the registration table), and its entries
  save and restore the frame budget per entry depth (chapter 3's
  entry contract).
- `handles` — the handle face is present (the handle kind, spec/abi.md
  chapter 5): an exported struct's instances cross as live pointers the
  host class holds across calls — the type's `pub` inherent methods are
  the boundary's method exports (`Type.method`, the exported-type
  rows' method table), and the module carries the `rho_release(ptr)`
  export, the one-release spelling the class's `dispose()` /
  `[Symbol.dispose]()` and the finalizer fallback drive. A handle
  parameter is answered with the class's own live instance and checked
  against it; a handle result wraps, never copies.
- `component` — the component face is on (`rho build --component`, or
  `[build] component = true`): the module's exports speak the canonical
  ABI the component model embeds — flattened parameters, one flat word
  or a layout-area pointer per result — with `cabi_realloc` exported
  beside the API and a `cabi_post_return_<name>` cleanup function per
  area result. The build's WIT world (the `#[export]` surface as
  interface functions) is what a wasmtime-class host binds; the JS
  glue's function names are absent from this build, and a host
  speaking the heap convention to these exports corrupts the
  crossings.
- `extern-handles` — an `extern "ns" type/class` declaration's value
  crosses a signature (the opaque-handle contract, spec/abi.md chapter
  5): the module holds the host's object as a
  `[RC header][namespace][id]` record, its member calls go through the
  `rho_extern_<ns>` functions the host binding implements, and the record's
  last drop fires the `rho.js_release(id)` import — one release per
  object death, so the host's table stays bounded (the count the release
  answers is the table's live entries).
- `dynamic` — the bare `dynamic` type name appears in a signature
  (JavaScript values held opaque, spec/abi.md chapter 5): a
  JavaScript value crosses as a `[RC header][namespace][id]` record over
  the extern handles' own object table and release rule, the module
  drives it through the synthesized `rho_extern_js` functions (`get`,
  `has`, `index`, `set`, `call`, the JSON form's `json`, the `for`
  walk's `iter`/`next`/`doneOf`, and the leaf conversion `as` — one
  function per boundary leaf; the runtime's own bridge, never a user
  binding), and the shell's last drop fires the same
  `rho.js_release(id)` import. The bridge keeps the value opaque: a
  composite is never on the surface — the `as?` cast converts a
  boundary leaf through `Result[T, JsError]`, every other spelling
  refuses.

- `target-wasm` / `target-browser` / `target-node` — the manifest named
  the build target (`[host] target = "browser"`), and the
  conditional-compilation grammar's `#[cfg(target(…))]` arms were
  selected against it: this is the record of WHICH ARM BUILT, read
  straight off the section (the selection rule above; the
  conditional-compilation rules are spec/reference/modules.md's
  conditional compilation section). The
  default target (`wasm`) records nothing — a build that names no
  `[host].target` stays byte-identical to the shape before the
  vocabulary existed.

Which of them a build states is who decides it — every policy in the
list above, none left out. The groups, derived from the same table
that counted them:

- the manifest's own decisions — `allow-leaks`, `overflow-trap`, `component`.
- the manifest's `[abi]` table — `canonical-flat`.
- the source's own shape — `optional-externs`, `fn-values`, `handles`,
  `extern-handles`, `dynamic`.
- the manifest's `[host]` table — `target-wasm`, `target-browser`,
  `target-node`, the record of which cfg(target(…)) arm built (above).
  The section records all of them so every host that runs the module sees
  them — which checks it may skip, which wire it must speak, and which
  arm of every target group compiled.

## The engines

The matrix above is crossed with [the engine matrix](engine-matrix.md)
(which owns the tier grid and its probe rules): an engine runs a unit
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

| Engine | simd | relaxed-simd | threads | tail-call | exception-handling | memory64 | js-promise-integration |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Node (in-process WebAssembly) | yes | yes | yes | yes | yes | yes | n/a — no probe |
| wasmtime (the parity sweep's reference runtime) | yes | yes | yes | yes | yes | yes | n/a — no probe |
| Chrome / Chromium (headless, the browser legs) | yes | yes | yes | yes | yes | yes | n/a — no probe |

- **Node (in-process WebAssembly)** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).
- **wasmtime (the parity sweep's reference runtime)** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).
- **Chrome / Chromium (headless, the browser legs)** — every unit in the matrix runs: the row answers yes to every tier the units name (the pure rows instantiate from the empty import object).

The playground page reads the same rows: its build step renders this
inference over the tree into a per-unit index (the browser row above
crossed with the playground's own host-group binding set), and the std
picker badges every unit the browser playground cannot run with the
capability it names here.
