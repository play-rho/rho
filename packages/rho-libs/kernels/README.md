# @rho-libs/kernels

The numeric kernels for rho: the compute primitives — fill/copy, map/zipMap,
scale/axpy, elementwise add/sub/mul/div with scalar-operand forms, exact
reductions, dot and row-major dense matmul — as safe, typed operations over
contiguous `Array[f64]` / `Array[f32]` / `Array[i32]` storage, the
convolution kernels (`kernels/conv`: the 2-D valid and same convolutions
over f32 matrices — the same padding's out-of-range taps are skipped, never
added, so the zero answers keep their sign — and the FIR full convolution
over f64 with the taps-in-`a` shape its walk is built around), plus the
byte-string window kernels over `Bytes` and `Slice[byte]` (`kernels/bytes`):
the row fill/copy, the mod-256 row add behind the PNG defilter's Up filter,
the RGB plane interleave/deinterleave pair and the saturating i32-to-byte
pack, the numeric protocol (`kernels/protocol`: the five traits and one impl
per row of the dtype table), the marker types (`kernels/markers`: the 8-bit
float rows and the packed 4-bit weight blocks), and the shared numeric
buffers (`kernels/shared`, the threads build's arena). Over the dtype
protocol, the generic surface carries every family for every row of the
dtype table: elementwise and math kernels (`kernels/ops`), reductions
(`kernels/reduce`), byte masks and selection (`kernels/mask`), broadcast
kernels (`kernels/broadcast`), small integers (`kernels/smallint`),
storage conversions (`kernels/convert`), GEMM (`kernels/matmul`),
convolutions (`kernels/convolve`), quantization (`kernels/quant`) and
mixed precision (`kernels/mixed`) and the complex rows' dedicated
kernels (`kernels/cmath`). Pure rho; no host, no unsafe surface,
no vector types in any public signature (the SIMD walks live inside the
private cores, behind `#[cfg(simd)]`). The math kernels call `std/math`'s
scalar routines.

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/kernels`.

```sh
rho add @rho-libs/kernels
```

```toml
[dependencies]
kernels = { package = "@rho-libs/kernels", version = "^0.1.0" }
```

`import "kernels/<module>";` then resolves under
`node_modules/@rho-libs/kernels/` — npm installs, the compiler never
fetches. The modules import each other and `std/math` (where a kernel
calls a math routine) — no host — and the package's version is the
toolchain's one version. The generated API
reference is on the
[package page](https://play-rho.github.io/rho/libs/kernels/).

The package's design notes — the explicit vector arms, the stated
per-operation contract and the measurement records the gates hold —
live in the repository's
[ecosystem notes](https://github.com/play-rho/rho/blob/master/docs/ecosystem.md#the-kernels-contract).

## The modules

| module | element | surface |
| --- | --- | --- |
| `kernels/vector` | `f64` | the full one-dimensional set plus `KerErr` |
| `kernels/vectorf32` | `f32` | the same set, f32 accumulation order |
| `kernels/intvector` | `i32` | the exact set; division checked, dot in `i64` |
| `kernels/gemm` | `f64` / `f32` | row-major dense matmul, `matmul` / `matmulF32`; the cores' gated vector walk beside the scalar twin |
| `kernels/conv` | `f32` / `f64` | the 2-D valid and same convolutions (`conv2dValidF32`, `conv2dSameF32` and their `*Into` forms) and the FIR full convolution (`convolveF64`); the gated vector walks beside the scalar twins, the same padding's taps skipped so the zero answers keep their sign |
| `kernels/bytes` | `byte` | byte-string window kernels over `Bytes` and `Slice[byte]`: fill/copy, the mod-256 row add, the RGB plane interleave pair and the saturating i32-to-byte pack |
| `kernels/shared` | threads build | the shared numeric buffers: the arena, generation-counted spans and the typed loads/stores and vector lane windows over shared memory |
| `kernels/protocol` | every dtype row | the numeric protocol: `Cell`, `Numeric`, `Integer`, `Real` and `Dtype`, `DivErr`, the row tag names and one impl per row of the dtype table |
| `kernels/markers` | `f8e4m3` / `f8e5m2` | the 8-bit float marker types and the packed 4-bit weight blocks (`PackedI4`, `PackedU4`) |
| `kernels/convert` | all rows | the 8-bit float codecs, the f16/bf16/f8 buffer conversions to and from f32 with their SIMD lane arms (a stored lane group to one `F32x4` and back, bit-identical to the scalar codecs over every stored pattern), and the 4-bit nibble pack/unpack |
| `kernels/ops` | every dtype row | row dispatch helpers; fill/copy, scale/axpy, add/sub/mul/div/rem and scalar forms with the zero-divisor pre-scan; unary math, activations, min/max and clip |
| `kernels/reduce` | every dtype row | the blocked fixed-order sum/product/dot/norms/mean, the sequential sum/dot spellings, min/max/argmin/argmax/count/any/all |
| `kernels/mask` | every dtype row | comparisons returning byte masks, scalar comparison forms, select, and the mask counts |
| `kernels/broadcast` | every dtype row | strided binary kernels with contiguous, scalar, row/column and general strided walks |
| `kernels/smallint` | i8 / byte / i16 / u16 | wrapping and saturating arithmetic, widening and saturating narrowing, average, Q15 multiply and ordering |
| `kernels/matmul` | every dtype row | generic GEMM with leading dimensions, transpose flags and batching; int8/int16 dot products |
| `kernels/convolve` | every dtype row | generic 2-D valid/same/strided convolution and the FIR full convolution |
| `kernels/quant` | float rows | per-tensor/per-channel int8/uint8 and 8-bit float quantize/dequantize, 4-bit block pack/unpack |
| `kernels/mixed` | f16/bf16/f8/i8/i16 storage | mixed-precision GEMM and 2-D convolution with wide accumulation and the input format stored back — the float GEMM's walk calls the conversions unit's SIMD lane kernels for its quad loads and output stores, no private conversion |
| `kernels/mixed` | f16/bf16/f8/i8/i16 storage | mixed-precision GEMM and 2-D convolution with wide accumulation and the input format stored back |
| `kernels/cmath` | `complex128` / `complex64` | the complex rows' dedicated kernels: conjugate, negate, the real scale, the four-product multiply and multiply-accumulate, and the magnitude/angle pair, bit-identical between the scalar and SIMD lane arms |

## The generic surface contract

Every public function in the generic units carries its performance class
in its documentation: **Accelerated** (an explicit SIMD window walk under
`#[cfg(simd)]` beside the scalar loop the `features = []` build answers
with) or **Scalar** with the stated reason. The floors are the numeric
surface record's: scalar parity at most 1.10x of the equivalent JS
TypedArray loop on large inputs (`features = []`), acceleration at least
2.5x over the same kernel's scalar twin (a memory-bound kernel within
1.5x of the memory copy), storage conversions within 2.0x of the memory
copy (SIMD arms within 1.5x), and mixed precision within 0.50x (int8),
0.60x (int16/f8), 0.75x (f16/bf16) of the same-shape f32 kernel. The
measured records live under the repository's `lab/results/`.

The error vocabulary is one typed enum, `vector.KerErr`, shared by every
unit: `LengthMismatch(want, got)` and `BufferTooSmall(need, have)` in
cells, `ShapeMismatch(axis, mine, yours)` for a malformed storage length
or stride table, `NegativeDim(dim)`, `DivZero(cell)` (the first zero
divisor, or the signed minimum over -1 on `i32`/`i64`, found by a
pre-scan before any write; `-1` for a scalar divider), `EmptyAxis`,
`BadBlock(block)` and the arena refusals. Float division and remainder
follow IEEE (`+Inf`, `NaN`, signed zero); the float reductions run the
blocked fixed order (blocks of 8192 cells, the per-slot schedule in the vector family, block
results combined in index order), so the answer depends on the cells and
their count alone and not on the build or engine.

<!-- BEGIN GENERATED: perf-comparison (regenerate: `node lab/perf-system/tables.mjs`; drift guard: `tools/readme-tables.test.mjs` — never hand-edit between the markers) -->

## Measured performance

Generated by `lab/perf-system/tables.mjs` from `lab/results/perf-census.json` — the record's own header carries the measurement's date, machine and method; never hand-edited, the drift guard regenerates and compares. The whole contract (every row, the gap-to-row mapping) is the repository's `lab/results/perf-contract.md`. Ratios are the claims; absolute walls are provisional under their load and stay in the record. The promise floors — scalar parity at most 1.10x of the JS TypedArray twin of the same work, an accelerated row at least 2.5x over its own SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy of the same bytes per byte — hold the cut (`spec/internals/numeric-surface.md`, section 18); the other floors are worked to and reported, and an unmet floor appears here as measured, beside its floor. `features=[]` is the SIMD-off scalar build; "SIMD" is the default build's tier. Compute-heavy rows keep the Rust-wasm band `reference pending` exactly as the record scopes it.

### the kernel families

#### `kernels/vector` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| add | 4096 | 0.551x pass | pass (gain 4.43x) | 5.07x | small-array: miss (39.23x > 3x) | promise rows met |
| mul | 4096 | 0.099x pass | pass (gain 4.38x) | 5.09x | small-array: miss (45.50x > 3x) | promise rows met |
| div | 4096 | 0.096x pass | pass (gain 4.15x) | 5.09x | small-array: miss (45.77x > 3x) | promise rows met |
| scale | 4096 | 0.651x pass | pass (copy floor, 0.39x per byte) | 5.16x | small-array: miss (38.19x > 3x) | promise rows met |
| addScalar | 4096 | 0.031x pass | pass (copy floor, 0.39x per byte) | 3.48x | small-array: miss (53.47x > 3x) | promise rows met |
| axpy | 4096 | 0.481x pass | pass (copy floor, 0.42x per byte) | 1.96x | small-array: miss (33.65x > 3x) | promise rows met |
| copy | 4096 | 3.877x miss | pass (copy floor, 0.38x per byte) | 3.84x | small-array: miss (48.53x > 3x) | see columns |
| fill | 4096 | 0.774x pass | pass (copy floor, 0.36x per byte) | 1.96x | small-array: miss (5.93x > 3x) | promise rows met |
| sqrt | 4096 | 3980.459x miss | pass (gain 5.17x) | 1.08x | small-array: miss (6907.97x > 3x) | see columns |
| exp | 4096 | 0.476x pass | miss (gain 0.88x) | 1.05x | small-array: miss (89.35x > 3x) | see columns |
| min | 4096 | 0.530x pass | miss (gain 2.25x) | 2.00x | small-array: miss (5.72x > 3x) | see columns |
| sum | 4096 | 0.835x pass | n/a (not declared Accelerated) | n/a | small-array: miss (8.83x > 3x) | promise rows met |
| dot | 4096 | 20.106x miss | n/a (not declared Accelerated) | n/a | small-array: miss (37.25x > 3x) | see columns |
| map-neg | 4096 | 0.050x pass | n/a (not declared Accelerated) | n/a | small-array: miss (104.20x > 3x) | promise rows met |

#### `kernels/vectorf32` — f32

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| add | 4096 | 0.044x pass | pass (gain 8.38x) | 8.15x | small-array: miss (40.40x > 3x) | promise rows met |
| mul | 4096 | 0.034x pass | pass (gain 8.06x) | 8.37x | small-array: miss (46.73x > 3x) | promise rows met |
| div | 4096 | 0.036x pass | pass (gain 8.03x) | 8.21x | small-array: miss (47.97x > 3x) | promise rows met |
| scale | 4096 | 0.537x pass | pass (gain 3.86x) | 8.29x | small-array: miss (38.51x > 3x) | promise rows met |
| axpy | 4096 | 0.448x pass | pass (gain 3.19x) | 3.20x | small-array: miss (34.62x > 3x) | promise rows met |
| copy | 4096 | 8.675x miss | pass (gain 4.73x) | 7.74x | small-array: miss (37.37x > 3x) | see columns |
| sqrt | 4096 | 146.154x miss | miss (copy floor, 175.90x per byte) | 1.07x | small-array: miss (6831.46x > 3x) | see columns |
| exp | 4096 | 0.720x pass | miss (gain 0.46x) | 1.21x | small-array: miss (94.07x > 3x) | see columns |
| sum | 4096 | 0.242x pass | n/a (not declared Accelerated) | n/a | small-array: miss (3.31x > 3x) | promise rows met |
| dot | 4096 | 0.297x pass | n/a (not declared Accelerated) | n/a | small-array: miss (47.75x > 3x) | promise rows met |

#### `kernels/intvector` — i32

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| add | 4096 | 1.208x miss | pass (gain 8.77x) | 3.06x | small-array: miss (34.40x > 3x) | see columns |
| mul | 4096 | 1.203x miss | pass (gain 8.73x) | 4.91x | small-array: miss (40.30x > 3x) | see columns |
| copy | 4096 | 8.590x miss | pass (gain 4.01x) | 5.43x | small-array: miss (31.89x > 3x) | see columns |
| addScalar | 4096 | 0.973x pass | pass (gain 6.34x) | 5.02x | small-array: miss (31.55x > 3x) | promise rows met |
| divScalar | 4096 | 0.747x pass | n/a (not declared Accelerated) | n/a | small-array: miss (32.79x > 3x) | promise rows met |
| min | 4096 | 0.644x pass | pass (gain 2.55x) | 4.30x | small-array: miss (6.29x > 3x) | promise rows met |
| countEq | 4096 | 0.501x pass | pass (gain 2.65x) | 7.35x | small-array: miss (6.06x > 3x) | promise rows met |
| sum | 4096 | 0.749x pass | n/a (not declared Accelerated) | n/a | small-array: miss (3.38x > 3x) | promise rows met |

#### `kernels/reduce` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| sum | 4096 | 0.655x pass | miss (gain 1.00x) | 1.00x | small-array: miss (57.56x > 3x) | see columns |
| sumSequential | 4096 | 0.985x pass | n/a (not declared Accelerated) | n/a | small-array: miss (54.49x > 3x) | promise rows met |
| product | 4096 | 0.501x pass | miss (gain 1.00x) | 1.00x | small-array: miss (54.64x > 3x) | see columns |
| mean | 4096 | 0.728x pass | miss (gain 1.00x) | 1.16x | small-array: miss (55.10x > 3x) | see columns |
| norm2 | 4096 | 1.239x miss | miss (gain 1.00x) | 1.00x | small-array: miss (880.89x > 3x) | see columns |
| argmin | 4096 | 1.516x miss | miss (gain 1.00x) | 0.77x | small-array: miss (54.48x > 3x) | see columns |
| count | 4096 | 0.746x pass | miss (gain 1.06x) | 1.00x | small-array: miss (52.29x > 3x) | see columns |
| dot | 4096 | 1.585x miss | miss (gain 1.00x) | 1.00x | small-array: miss (57.71x > 3x) | see columns |

#### `kernels/mask` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| eq | 4096 | 1.149x miss | miss (copy floor, 2.43x per byte) | 1.00x | small-array: miss (51.58x > 3x) | see columns |
| lt | 4096 | 1.563x miss | miss (copy floor, 3.87x per byte) | 1.01x | small-array: miss (53.22x > 3x) | see columns |
| select | 4096 | 0.911x pass | n/a (not declared Accelerated) | n/a | small-array: miss (54.29x > 3x) | promise rows met |
| countMask | 4096 | 0.781x pass | miss (gain 1.01x) | 1.01x | small-array: pass (1.82x <= 3x) | see columns |

#### `kernels/broadcast` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| add | 16384 | 1.642x miss | miss (copy floor, 7.01x per byte at the copy's nearest measured size n=4096) | 0.92x | small-array: miss (283.35x > 3x) | see columns |
| mul | 16384 | 0.167x pass | miss (copy floor, 6.10x per byte at the copy's nearest measured size n=4096) | 0.93x | small-array: miss (284.50x > 3x) | see columns |

#### `kernels/bytes` — byte

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| fill | 4096 | 0.373x pass | pass (copy floor, 0.06x per byte) | 1.02x | small-array: miss (23.51x > 3x) | promise rows met |
| copy | 4096 | 37.667x miss | pass (gain 15.84x) | 19.49x | small-array: miss (25.99x > 3x) | see columns |
| add | 4096 | 1.720x miss | pass (gain 32.19x) | 26.94x | small-array: miss (38.30x > 3x) | see columns |
| pack | 4096 | 3.846x miss | pass (gain 94.76x) | 67.29x | small-array: miss (57.38x > 3x) | see columns |

#### `kernels/smallint` — byte

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| addWrap | 4096 | 1.601x miss | miss (copy floor, 2.89x per byte) | 1.00x | small-array: miss (102.95x > 3x) | see columns |
| satAdd | 4096 | 1.861x miss | miss (copy floor, 4.30x per byte) | 0.97x | small-array: miss (105.50x > 3x) | see columns |
| widen | 4096 | 1.069x pass | pass (copy floor, 1.30x per byte) | 1.00x | small-array: miss (43.38x > 3x) | promise rows met |
| q15Mul | 4096 | 1.385x miss | miss (copy floor, 1.90x per byte) | 1.00x | small-array: miss (28.38x > 3x) | see columns |

#### `kernels/cmath` — complex128

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| mulC128 | 4096 | 0.691x pass | miss (gain 0.57x) | 0.49x | small-array: miss (48.59x > 3x) | see columns |
| macC128 | 4096 | 1.064x pass | miss (gain 0.63x) | 0.53x | small-array: miss (63.62x > 3x) | see columns |
| magnitudeC128 | 4096 | 2161.391x miss | pass (gain 45.69x) | 80.28x | small-array: miss (12355.19x > 3x) | see columns |

#### `kernels/convolve, kernels/conv` — f32

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| fir-32x4096 | 4096 | 1.183x miss | miss (gain 0.51x) | 1.00x | small-array: miss (281807.72x > 2x) | reference pending (Rust band) |
| conv2dValid-64x64x3x3 | 4096 | 1.492x miss | miss (gain 1.03x) | 1.03x | small-array: miss (93939.46x > 2x) | reference pending (Rust band) |
| conv2dValid-128x128x3x3 | 16384 | 1.518x miss | miss (gain 1.04x) | 1.03x | small-array: miss (389289.56x > 2x) | reference pending (Rust band) |
| conv2dSame-64x64x5x5 | 4096 | 0.758x pass | miss (gain 1.00x) | 1.10x | small-array: miss (263954.87x > 2x) | reference pending (Rust band) |

#### `kernels/gemm` — f64/f32

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| matmul-f64-64 | 4096 | 1.409x miss | pass (gain 8.52x) | 9.83x | small-array: miss (377741.63x > 2x) | reference pending (Rust band) |
| matmul-f64-128 | 16384 | 1.358x miss | pass (gain 8.19x) | 9.72x | small-array: miss (2884924.05x > 2x) | reference pending (Rust band) |
| matmul-f64-ns | 6240 | 1.535x miss | pass (gain 6.83x) | 7.21x | small-array: miss (157743.98x > 2x) | reference pending (Rust band) |
| matmulF32-64 | 4096 | 0.637x pass | pass (gain 16.88x) | 18.31x | small-array: miss (379569.30x > 2x) | reference pending (Rust band) |
| matmulF32-128 | 16384 | 0.526x pass | pass (gain 16.40x) | 17.05x | small-array: miss (2878855.55x > 2x) | reference pending (Rust band) |
| matmulF32-rem | 4095 | 0.757x pass | pass (gain 3.63x) | 3.48x | small-array: miss (50039.03x > 2x) | reference pending (Rust band) |
| plain-loop-f64-64 | 4096 | 0.426x pass | n/a (not declared Accelerated) | n/a | small-array: miss (113656.79x > 2x) | reference pending (Rust band) |

#### `kernels/mixed` — f16/bf16

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| gemmF16-64 | 4096 | 0.289x pass | miss (gain 1.60x) | 1.63x | small-array: miss (932799.11x > 3x); mixed-precision: miss (26.001x > 0.75x of the same-shape f32 kernel) | reference pending (Rust band) |
| gemmBf16-64 | 4096 | 0.052x pass | miss (gain 0.52x) | 0.70x | small-array: miss (228603.56x > 3x); mixed-precision: miss (19.427x > 0.75x of the same-shape f32 kernel) | reference pending (Rust band) |

#### `kernels/quant` — f32/i8

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| quantI8 | 4096 | 0.266x pass | miss (gain 1.00x) | 1.00x | small-array: miss (2121.17x > 3x) | see columns |
| dequantI8 | 4096 | 1.224x miss | miss (gain 1.00x) | 0.99x | small-array: miss (1418.57x > 3x) | see columns |

### the storage conversions

#### `kernels/convert` — f16/bf16/f8

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| f16ToF32 | 4096 | 0.155x pass | miss (copy floor, 1.95x per byte) | 1.70x | small-array: miss (32.19x > 3x); conversion: off 15.50x (<= 2x), on 10.04x (<= 1.5x) | see columns |
| f32ToF16 | 4096 | 0.198x pass | miss (copy floor, 2.56x per byte) | 1.67x | small-array: miss (37.86x > 3x); conversion: off 22.50x (<= 2x), on 13.17x (<= 1.5x) | see columns |
| bf16ToF32 | 4096 | 0.190x pass | miss (copy floor, 1.55x per byte) | 1.96x | small-array: miss (33.86x > 3x); conversion: off 14.57x (<= 2x), on 7.99x (<= 1.5x) | see columns |
| f32ToBf16 | 4096 | 0.129x pass | miss (copy floor, 1.61x per byte) | 1.92x | small-array: miss (33.58x > 3x); conversion: off 12.44x (<= 2x), on 8.28x (<= 1.5x) | see columns |
| f8e4m3ToF32 | 4096 | 0.240x pass | miss (copy floor, 1.75x per byte) | 3.81x | small-array: miss (36.66x > 3x); conversion: off 20.31x (<= 2x), on 9.03x (<= 1.5x) | see columns |

<!-- END GENERATED: perf-comparison -->

The threads arms ride the same record discipline: the float reduction
(`reduce.sumShared*`) and the dense matmul (`gemm.matmulShared*`) run
copy-free over `kernels/shared` arena spans above their measured
thresholds — the driver runs the serial walk below, publishes one chunk
to the pool above, and the fixed contiguous split gives one output range
to exactly one worker. The thresholds are the measured record's
(`lab/results/threads-arms.json`, `lab/threads-arms/` the harness; a
change lands as a record amendment with its measured record, per the
numeric-surface spec's policy), the pooled answers equal the serial
answers bit for bit at one, two and four workers
(`tests/threads/kernels/` through `tools/threads.test.mjs`), and the
record's copy-free / copying / serial comparison rows name why the
thresholds exist: the copying pool's two passes erase the second core
for any kernel that is not compute-heavy, while the pooled arms read
well under serial at the record's large shapes.

## Example

```rho
import "kernels/vector";
import "kernels/gemm";

fn main() -> i32 {
  let x: Array[f64] = [1.0, 2.0, 3.0, 4.0];
  let y: Array[f64] = [10.0, 20.0, 30.0, 40.0];
  let mut z: Array[f64] = Array.new(4, 0.0);
  match vector.axpyInto(z, 2.0, x, y) {
    Ok(_) => println("${vector.sum(z)} ${vector.dot(x, y).unwrapOr(0.0)}"),
    Err(_) => println("shape mismatch refused"),
  }
  let a: Array[f64] = [1.0, 2.0, 3.0, 4.0];
  let b: Array[f64] = [5.0, 6.0, 7.0, 8.0];
  match gemm.matmul(a, b, 2, 2, 2) {
    Ok(c) => println("${c[0]} ${c[1]} ${c[2]} ${c[3]}"),
    Err(_) => println("shape refused"),
  }
  if vector.sum(z) != 120.0 {
    return 1;
  }
  0
}
```

Prints `120.0 300.0`, then `19.0 22.0 43.0 50.0`.

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included; the vector arms answer on engines with wasm
SIMD and the scalar twins run everywhere, with identical results either way.

## License

MIT
