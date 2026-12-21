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

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `arrays` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `base64` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bench` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bigint` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bits` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `bytesio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `case` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `checked` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `clock` | · | · | · | · | · | · | · | **yes** | · | · | · | · | · | · |
| `fmt` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hash` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `io` | · | · | · | · | · | · | · | · | · | · | · | · | **yes** | · |
| `iter` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `json` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `log` | · | · | · | · | · | · | · | · | · | · | · | **yes** | · | · |
| `math` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `parse` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `props` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `random` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `regex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `securerandom` | · | · | · | · | · | · | · | · | · | · | **yes** | · | · | · |
| `simd` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |
| `sort` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `test` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `text` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `time` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `unicode` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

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

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `bitset` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `deque` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `lru` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `omap` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pqueue` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/binary

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `codec` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `inflate` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `io` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/crypto

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `crypto` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/decimal

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `decimal` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/csv

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `csv` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/ini

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ini` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/xml

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `xml` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/graphics

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `color` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `design` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `font` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `geom` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `hyphen` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `image` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |
| `linalg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `pdf` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `svg` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `tex` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/audio

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `audio` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `dsp` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `video` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |
| `wav` | **pure** | · | · | · | · | · | · | · | · | · | · | · | · | · |

### @rho-libs/web

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `canvas` | · | · | · | · | · | · | · | · | **yes** | · | · | · | · | · |
| `webaudio` | · | · | · | · | · | · | · | · | · | **yes** | · | · | · | · |

### @rho-libs/nn

| Unit | pure | simd | relaxed-simd | threads | tail-call | memory64 | js-promise-integration | clock | canvas | audio | crypto | console | stream | debug |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `nn` | · | **yes** | · | · | · | · | · | · | · | · | · | · | · | · |

## The columns
capability it names here.
