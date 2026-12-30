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

<!-- BEGIN GENERATED: perf-comparison (regenerate: `node lab/numerics/tables.mjs`; drift guard: `tools/readme-tables.test.mjs` — never hand-edit between the markers) -->

## Measured performance

Generated by `lab/numerics/tables.mjs` from `lab/results/numerics-census.json` — the record's own header carries the measurement's date, machine, method and baselines (the compiler build, the JS engine, wasmtime and the Rust toolchain where a leg ran); never hand-edited, the drift guard regenerates and compares. Ratios are the claims — the arms ride the same process and the same rounds, so a uniformly slower machine moves both sides alike; absolute walls are provisional under their load and stay in the record. The promise floors — scalar parity at most 1.10x of the JS TypedArray twin of the same work, and an accelerated row at least 2.5x over its own SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy — hold the cut (`spec/internals/numeric-surface.md`, section 18); the other floors are worked to and reported, and an unmet floor appears here as measured, beside its bar, with the compiler gaps the census filed against it. `features=[]` is the SIMD-off scalar build.

### the kernel families

#### `kernels/bytes`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/bytes.fillInto-byte | n=4096 | 0.162x holds | no reading | n/a | promise rows met |
| kernels/bytes.fill-byte | n=4096 | 0.122x holds | no reading | n/a | promise rows met |
| kernels/bytes.copyInto-byte | n=4096 | 3.50x miss (wrapper-chain) | v8 0.668x holds; wasmtime 0.443x holds | n/a | promise miss (parity 3.50x) |
| kernels/bytes.copy-byte | n=4096 | 0.144x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/bytes.addInto-byte | n=4096 | 0.073x holds | v8 0.883x holds; wasmtime 0.012x holds | n/a | promise rows met |
| kernels/bytes.deinterleave3Into-byte | n=4096 | 3.31x miss (param-bound-checks, wrapper-chain) | v8 51.6x miss (vectorizer-refusal, wrapper-chain); wasmtime 10.9x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (parity 3.31x, memoryBound 51.6x, memoryBound 10.9x) |
| kernels/bytes.interleave3Into-byte | n=4096 | 2.54x miss (param-bound-checks) | v8 6.69x miss (vectorizer-refusal); wasmtime 7.56x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (parity 2.54x, memoryBound 6.69x, memoryBound 7.56x) |
| kernels/bytes.packInto-byte | n=4096 | 0.537x holds | v8 5.83x miss (vectorizer-refusal); wasmtime 1.65x miss (vectorizer-refusal) | n/a | promise miss (memoryBound 5.83x, memoryBound 1.65x) |

#### `kernels/gemm`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/gemm.matmulInto-f64 | m=64,k=64,n=64 | 1.48x miss (wrapper-chain) | v8 6.63x holds; wasmtime 26.9x holds | rustBand v8: 0.445x/1.5 holds | promise miss (parity 1.48x) |
| kernels/gemm.matmul-f64 | m=64,k=64,n=64 | 1.41x miss (wrapper-chain) | v8 7.39x holds; wasmtime 10.8x holds | n/a | promise miss (parity 1.41x) |
| kernels/gemm.matmulIntoF32-f32 | m=64,k=64,n=64 | 0.038x holds | v8 9.93x holds; wasmtime 40.1x holds | rustBand v8: 0.297x/1.5 holds | promise rows met |
| kernels/gemm.matmulF32-f32 | m=64,k=64,n=64 | 0.048x holds | v8 8.98x holds; wasmtime 18.8x holds | n/a | promise rows met |

- `kernels/gemm.matmulSharedF64-f64` — no promise floor: the range-parallel arms carry no design-record ratio floor (section 20 holds the thresholds and the bit-for-bit equality law instead) — the serial / copy-free / copying readings ride the row's sizes block
- `kernels/gemm.matmulSharedF32-f32` — no promise floor: the range-parallel arms carry no design-record ratio floor (section 20 holds the thresholds and the bit-for-bit equality law instead) — the serial / copy-free / copying readings ride the row's sizes block
#### `kernels/conv`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/conv.conv2dValidIntoF32-f32 | h=64,w=64,k=3 | 0.090x holds | v8 9.13x holds; wasmtime 10.9x holds | rustBand v8: 0.312x/1.5 holds | promise rows met |
| kernels/conv.conv2dValidF32-f32 | h=64,w=64,k=3 | 3.65x miss (wrapper-chain) | v8 37.5x holds; wasmtime 7.04x holds | n/a | promise miss (parity 3.65x) |
| kernels/conv.conv2dSameIntoF32-f32 | h=64,w=64,k=3 | 2.08x miss (param-bound-checks, wrapper-chain) | v8 30.8x holds; wasmtime 21.1x holds | n/a | promise miss (parity 2.08x) |
| kernels/conv.conv2dSameF32-f32 | h=64,w=64,k=3 | 0.628x holds | v8 6.00x holds; wasmtime 22.4x holds | n/a | promise rows met |
| kernels/conv.convolveF64-f64 | n=4096 | 0.485x holds | v8 0.028x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.022x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.028x, acceleration 0.022x) |

#### `kernels/cmath`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/cmath.negIntoC128-f64 | n=4096 | 1.47x miss (param-bound-checks) | v8 0.836x miss (vectorizer-refusal); wasmtime 0.638x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (parity 1.47x, acceleration 0.836x, acceleration 0.638x) |
| kernels/cmath.negC128-f64 | n=4096 | 0.891x holds | v8 0.937x miss (vectorizer-refusal); wasmtime 0.784x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.937x, acceleration 0.784x) |
| kernels/cmath.conjugateIntoC128-f64 | n=4096 | 1.29x miss (param-bound-checks) | v8 0.849x miss (vectorizer-refusal); wasmtime 0.653x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (parity 1.29x, acceleration 0.849x, acceleration 0.653x) |
| kernels/cmath.conjugateC128-f64 | n=4096 | 0.906x holds | v8 0.873x miss (vectorizer-refusal); wasmtime 0.725x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.873x, acceleration 0.725x) |
| kernels/cmath.realScaleIntoC128-f64 | n=4096 | 1.48x miss (param-bound-checks) | v8 0.853x miss (vectorizer-refusal); wasmtime 0.608x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (parity 1.48x, acceleration 0.853x, acceleration 0.608x) |
| kernels/cmath.realScaleC128-f64 | n=4096 | 0.999x holds | v8 0.963x miss (vectorizer-refusal); wasmtime 0.776x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.963x, acceleration 0.776x) |
| kernels/cmath.mulIntoC128-f64 | n=4096 | 0.675x holds | v8 0.630x miss (vectorizer-refusal); wasmtime 0.457x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.630x, acceleration 0.457x) |
| kernels/cmath.mulC128-f64 | n=4096 | 0.424x holds | v8 0.289x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.599x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.289x, acceleration 0.599x) |
| kernels/cmath.macIntoC128-f64 | n=4096 | 0.644x holds | v8 0.589x miss (vectorizer-refusal); wasmtime 0.602x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.589x, acceleration 0.602x) |
| kernels/cmath.macC128-f64 | n=4096 | 1.05x holds | v8 0.719x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.628x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.719x, acceleration 0.628x) |
| kernels/cmath.magnitudeIntoC128-f64 | n=4096 | no reading | v8 22.6x holds; wasmtime invalid (ratio -33.9066) miss (vectorizer-refusal) | n/a | promise miss (acceleration invalid (ratio -33.9066)) |
| kernels/cmath.magnitudeC128-f64 | n=4096 | no reading | v8 17.7x holds; wasmtime invalid (ratio -30.5565) miss (vectorizer-refusal) | n/a | promise miss (acceleration invalid (ratio -30.5565)) |
| kernels/cmath.phaseIntoC128-f64 | n=4096 | no reading | v8 0.156x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.166x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.156x, acceleration 0.166x) |
| kernels/cmath.phaseC128-f64 | n=4096 | no reading | v8 0.160x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.156x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.160x, acceleration 0.156x) |
| kernels/cmath.negIntoC64-f32 | n=4096 | 0.083x holds | v8 0.804x miss (vectorizer-refusal); wasmtime 0.682x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.804x, acceleration 0.682x) |
| kernels/cmath.negC64-f32 | n=4096 | 0.124x holds | v8 0.885x miss (vectorizer-refusal); wasmtime 0.710x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.885x, acceleration 0.710x) |
| kernels/cmath.conjugateIntoC64-f32 | n=4096 | 0.088x holds | v8 0.661x miss (vectorizer-refusal); wasmtime 0.654x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.661x, acceleration 0.654x) |
| kernels/cmath.conjugateC64-f32 | n=4096 | 0.180x holds | v8 0.967x miss (vectorizer-refusal); wasmtime 0.707x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.967x, acceleration 0.707x) |
| kernels/cmath.realScaleIntoC64-f32 | n=4096 | 0.073x holds | v8 0.936x miss (vectorizer-refusal); wasmtime 0.686x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.936x, acceleration 0.686x) |
| kernels/cmath.realScaleC64-f32 | n=4096 | 0.167x holds | v8 0.857x miss (vectorizer-refusal); wasmtime 0.882x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.857x, acceleration 0.882x) |
| kernels/cmath.mulIntoC64-f32 | n=4096 | 0.059x holds | v8 0.593x miss (vectorizer-refusal); wasmtime 0.548x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.593x, acceleration 0.548x) |
| kernels/cmath.mulC64-f32 | n=4096 | 0.071x holds | v8 0.595x miss (vectorizer-refusal); wasmtime 0.629x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.595x, acceleration 0.629x) |
| kernels/cmath.macIntoC64-f32 | n=4096 | 0.055x holds | v8 0.487x miss (vectorizer-refusal); wasmtime 0.591x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.487x, acceleration 0.591x) |
| kernels/cmath.macC64-f32 | n=4096 | 0.099x holds | v8 0.397x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.717x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.397x, acceleration 0.717x) |
| kernels/cmath.magnitudeIntoC64-f32 | n=4096 | no reading | v8 23.7x holds; wasmtime invalid (ratio -25.9789) miss (vectorizer-refusal) | n/a | promise miss (acceleration invalid (ratio -25.9789)) |
| kernels/cmath.magnitudeC64-f32 | n=4096 | no reading | v8 21.8x holds; wasmtime invalid (ratio -32.9446) miss (vectorizer-refusal) | n/a | promise miss (acceleration invalid (ratio -32.9446)) |
| kernels/cmath.phaseIntoC64-f32 | n=4096 | no reading | v8 0.164x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.158x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.164x, acceleration 0.158x) |
| kernels/cmath.phaseC64-f32 | n=4096 | no reading | v8 0.157x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.168x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (acceleration 0.157x, acceleration 0.168x) |

#### `kernels/mixed`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/mixed.gemmF16-f16 | m=64,k=64,n=64 | 2.14x miss (wrapper-chain) | v8 0.852x miss (vectorizer-refusal, wrapper-chain); wasmtime 1.62x miss (wrapper-chain) | mixedFraction v8: 13.0x/0.75 miss; mixedFraction wasmtime: 18.3x/0.75 miss | promise miss (parity 2.14x, acceleration 0.852x, acceleration 1.62x) |
| kernels/mixed.gemmBf16-bf16 | m=64,k=64,n=64 | 0.062x holds | v8 0.598x miss (vectorizer-refusal, wrapper-chain); wasmtime 0.682x miss (vectorizer-refusal, wrapper-chain) | mixedFraction v8: 8.81x/0.75 miss; mixedFraction wasmtime: 13.1x/0.75 miss | promise miss (acceleration 0.598x, acceleration 0.682x) |
| kernels/mixed.gemmF8e4m3-f8e4m3 | m=64,k=64,n=64 | 0.161x holds | v8 0.818x miss (vectorizer-refusal, wrapper-chain); wasmtime 1.17x miss (vectorizer-refusal, wrapper-chain) | mixedFraction v8: 14.9x/0.6 miss; mixedFraction wasmtime: 20.3x/0.6 miss | promise miss (acceleration 0.818x, acceleration 1.17x) |
| kernels/mixed.gemmF8e5m2-f8e5m2 | m=64,k=64,n=64 | 1.19x miss (wrapper-chain) | v8 0.712x miss (vectorizer-refusal, wrapper-chain); wasmtime 1.32x miss (wrapper-chain) | mixedFraction v8: 14.7x/0.6 miss; mixedFraction wasmtime: 18.7x/0.6 miss | promise miss (parity 1.19x, acceleration 0.712x, acceleration 1.32x) |
| kernels/mixed.gemmI8-i8 | m=64,k=64,n=64 | 0.347x holds | no reading | mixedFraction v8: 7.34x/0.5 miss; mixedFraction wasmtime: 9.84x/0.5 miss | promise rows met |
| kernels/mixed.gemmI16-i16 | m=64,k=64,n=64 | 0.058x holds | no reading | mixedFraction v8: 5.97x/0.6 miss; mixedFraction wasmtime: 9.37x/0.6 miss | promise rows met |

#### `kernels/vector`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/vector.fillInto-f64 | n=4096 | 0.754x holds | v8 0.310x holds; wasmtime 0.263x holds | n/a | promise rows met |
| kernels/vector.fill-f64 | n=4096 | 0.270x holds | v8 0.682x holds; wasmtime 0.656x holds | n/a | promise rows met |
| kernels/vector.copyInto-f64 | n=4096 | 0.074x holds | v8 0.452x holds; wasmtime 0.319x holds | n/a | promise rows met |
| kernels/vector.copy-f64 | n=4096 | 0.114x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/vector.scaleInto-f64 | n=4096 | 0.060x holds | v8 0.321x holds; wasmtime 0.308x holds | n/a | promise rows met |
| kernels/vector.scale-f64 | n=4096 | 0.123x holds | v8 0.950x holds; wasmtime 1.01x holds | n/a | promise rows met |
| kernels/vector.axpyInto-f64 | n=4096 | 0.053x holds | v8 0.501x holds; wasmtime 0.372x holds | n/a | promise rows met |
| kernels/vector.axpy-f64 | n=4096 | 0.111x holds | v8 1.03x holds; wasmtime 1.06x holds | n/a | promise rows met |
| kernels/vector.addInto-f64 | n=4096 | 0.131x holds | v8 0.371x holds; wasmtime 0.385x holds | n/a | promise rows met |
| kernels/vector.add-f64 | n=4096 | 0.183x holds | v8 1.04x holds; wasmtime 1.11x holds | n/a | promise rows met |
| kernels/vector.subInto-f64 | n=4096 | 0.132x holds | v8 0.498x holds; wasmtime 0.366x holds | n/a | promise rows met |
| kernels/vector.sub-f64 | n=4096 | 0.199x holds | v8 1.55x miss (vectorizer-refusal, wrapper-chain); wasmtime 1.08x holds | n/a | promise miss (memoryBound 1.55x) |
| kernels/vector.mulInto-f64 | n=4096 | 0.127x holds | v8 0.400x holds; wasmtime 0.392x holds | n/a | promise rows met |
| kernels/vector.mul-f64 | n=4096 | 0.190x holds | v8 1.21x holds; wasmtime 1.13x holds | n/a | promise rows met |
| kernels/vector.divInto-f64 | n=4096 | 0.133x holds | v8 0.363x holds; wasmtime 0.413x holds | n/a | promise rows met |
| kernels/vector.div-f64 | n=4096 | 0.185x holds | v8 1.01x holds; wasmtime 1.08x holds | n/a | promise rows met |
| kernels/vector.addScalarInto-f64 | n=4096 | 0.056x holds | v8 0.325x holds; wasmtime 0.309x holds | n/a | promise rows met |
| kernels/vector.addScalar-f64 | n=4096 | 0.121x holds | v8 0.981x holds; wasmtime 1.17x holds | n/a | promise rows met |
| kernels/vector.subScalarInto-f64 | n=4096 | 0.058x holds | v8 0.331x holds; wasmtime 0.300x holds | n/a | promise rows met |
| kernels/vector.subScalar-f64 | n=4096 | 0.122x holds | v8 0.959x holds; wasmtime 0.976x holds | n/a | promise rows met |
| kernels/vector.mulScalarInto-f64 | n=4096 | 0.058x holds | v8 0.338x holds; wasmtime 0.319x holds | n/a | promise rows met |
| kernels/vector.mulScalar-f64 | n=4096 | 0.059x holds | v8 1.01x holds; wasmtime 1.01x holds | n/a | promise rows met |
| kernels/vector.divScalarInto-f64 | n=4096 | 0.064x holds | v8 0.334x holds; wasmtime 0.309x holds | n/a | promise rows met |
| kernels/vector.divScalar-f64 | n=4096 | 0.110x holds | v8 0.961x holds; wasmtime 0.982x holds | n/a | promise rows met |
| kernels/vector.min-f64 | n=4096 | 1.10x holds | v8 0.466x holds; wasmtime 0.485x holds | n/a | promise rows met |
| kernels/vector.max-f64 | n=4096 | 1.00x holds | v8 0.457x holds; wasmtime 0.483x holds | n/a | promise rows met |
| kernels/vector.countEq-f64 | n=4096 | 0.430x holds | v8 0.342x holds; wasmtime 0.259x holds | n/a | promise rows met |
| kernels/vector.sum-f64 | n=4096 | 0.298x holds | no reading | n/a | promise rows met |
| kernels/vector.dot-f64 | n=4096 | 0.276x holds | no reading | n/a | promise rows met |
| kernels/vector.map-f64 | n=4096 | 0.186x holds | no reading | n/a | promise rows met |
| kernels/vector.zipMap-f64 | n=4096 | 0.117x holds | no reading | n/a | promise rows met |
| kernels/vector.mapInto-f64 | n=4096 | 0.038x holds | no reading | n/a | promise rows met |
| kernels/vector.zipMapInto-f64 | n=4096 | 0.036x holds | no reading | n/a | promise rows met |

#### `kernels/vectorf32`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/vectorf32.fillInto-f32 | n=4096 | 0.069x holds | v8 0.223x holds; wasmtime 0.222x holds | n/a | promise rows met |
| kernels/vectorf32.fill-f32 | n=4096 | 0.081x holds | v8 0.783x holds; wasmtime 0.787x holds | n/a | promise rows met |
| kernels/vectorf32.copyInto-f32 | n=4096 | 0.078x holds | v8 0.226x holds; wasmtime 0.213x holds | n/a | promise rows met |
| kernels/vectorf32.copy-f32 | n=4096 | 0.116x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/vectorf32.scaleInto-f32 | n=4096 | 0.056x holds | v8 0.249x holds; wasmtime 0.215x holds | n/a | promise rows met |
| kernels/vectorf32.scale-f32 | n=4096 | 0.108x holds | v8 0.982x holds; wasmtime 0.889x holds | n/a | promise rows met |
| kernels/vectorf32.axpyInto-f32 | n=4096 | 0.049x holds | v8 0.265x holds; wasmtime 0.222x holds | n/a | promise rows met |
| kernels/vectorf32.axpy-f32 | n=4096 | 0.098x holds | v8 1.07x holds; wasmtime 1.07x holds | n/a | promise rows met |
| kernels/vectorf32.addInto-f32 | n=4096 | 0.118x holds | v8 0.270x holds; wasmtime 0.285x holds | n/a | promise rows met |
| kernels/vectorf32.add-f32 | n=4096 | 0.179x holds | v8 1.13x holds; wasmtime 0.899x holds | n/a | promise rows met |
| kernels/vectorf32.subInto-f32 | n=4096 | 0.122x holds | v8 0.328x holds; wasmtime 0.231x holds | n/a | promise rows met |
| kernels/vectorf32.sub-f32 | n=4096 | 0.145x holds | v8 1.06x holds; wasmtime 1.16x holds | n/a | promise rows met |
| kernels/vectorf32.mulInto-f32 | n=4096 | 0.117x holds | v8 0.516x holds; wasmtime 0.251x holds | n/a | promise rows met |
| kernels/vectorf32.mul-f32 | n=4096 | 0.164x holds | v8 1.09x holds; wasmtime 0.962x holds | n/a | promise rows met |
| kernels/vectorf32.divInto-f32 | n=4096 | 0.127x holds | v8 0.289x holds; wasmtime 0.242x holds | n/a | promise rows met |
| kernels/vectorf32.div-f32 | n=4096 | 0.171x holds | v8 1.06x holds; wasmtime 0.885x holds | n/a | promise rows met |
| kernels/vectorf32.addScalarInto-f32 | n=4096 | 0.053x holds | v8 0.239x holds; wasmtime 0.229x holds | n/a | promise rows met |
| kernels/vectorf32.addScalar-f32 | n=4096 | 0.110x holds | v8 0.972x holds; wasmtime 0.894x holds | n/a | promise rows met |
| kernels/vectorf32.subScalarInto-f32 | n=4096 | 0.072x holds | v8 0.245x holds; wasmtime 0.242x holds | n/a | promise rows met |
| kernels/vectorf32.subScalar-f32 | n=4096 | 0.115x holds | v8 1.00x holds; wasmtime 0.857x holds | n/a | promise rows met |
| kernels/vectorf32.mulScalarInto-f32 | n=4096 | 0.054x holds | v8 0.234x holds; wasmtime 0.226x holds | n/a | promise rows met |
| kernels/vectorf32.mulScalar-f32 | n=4096 | 0.099x holds | v8 0.982x holds; wasmtime 1.36x holds | n/a | promise rows met |
| kernels/vectorf32.divScalarInto-f32 | n=4096 | 0.073x holds | v8 0.236x holds; wasmtime 0.217x holds | n/a | promise rows met |
| kernels/vectorf32.divScalar-f32 | n=4096 | 0.090x holds | v8 1.19x holds; wasmtime 0.858x holds | n/a | promise rows met |
| kernels/vectorf32.min-f32 | n=4096 | 0.432x holds | v8 0.286x holds; wasmtime 0.245x holds | n/a | promise rows met |
| kernels/vectorf32.max-f32 | n=4096 | 0.423x holds | v8 0.303x holds; wasmtime 0.282x holds | n/a | promise rows met |
| kernels/vectorf32.countEq-f32 | n=4096 | 0.297x holds | v8 0.214x holds; wasmtime 0.165x holds | n/a | promise rows met |
| kernels/vectorf32.sum-f32 | n=4096 | 0.244x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.dot-f32 | n=4096 | 0.304x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.map-f32 | n=4096 | 0.080x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.zipMap-f32 | n=4096 | 0.232x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.mapInto-f32 | n=4096 | 0.036x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.zipMapInto-f32 | n=4096 | 0.036x holds | no reading | n/a | promise rows met |

#### `kernels/intvector`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/intvector.fillInto-i32 | n=4096 | 0.070x holds | v8 0.233x holds; wasmtime 0.186x holds | n/a | promise rows met |
| kernels/intvector.fill-i32 | n=4096 | 0.085x holds | v8 0.809x holds; wasmtime 0.733x holds | n/a | promise rows met |
| kernels/intvector.copyInto-i32 | n=4096 | 0.083x holds | v8 0.238x holds; wasmtime 0.243x holds | n/a | promise rows met |
| kernels/intvector.copy-i32 | n=4096 | 0.122x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/intvector.addInto-i32 | n=4096 | 0.124x holds | v8 0.828x holds; wasmtime 0.667x holds | n/a | promise rows met |
| kernels/intvector.add-i32 | n=4096 | 0.206x holds | v8 1.04x holds; wasmtime 1.47x holds | n/a | promise rows met |
| kernels/intvector.subInto-i32 | n=4096 | 0.117x holds | v8 0.279x holds; wasmtime 0.478x holds | n/a | promise rows met |
| kernels/intvector.sub-i32 | n=4096 | 0.180x holds | v8 1.09x holds; wasmtime 1.48x holds | n/a | promise rows met |
| kernels/intvector.mulInto-i32 | n=4096 | 0.147x holds | v8 0.247x holds; wasmtime 0.581x holds | n/a | promise rows met |
| kernels/intvector.mul-i32 | n=4096 | 0.200x holds | v8 1.05x holds; wasmtime 1.57x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (memoryBound 1.57x) |
| kernels/intvector.addScalarInto-i32 | n=4096 | 0.073x holds | v8 0.226x holds; wasmtime 0.258x holds | n/a | promise rows met |
| kernels/intvector.addScalar-i32 | n=4096 | 0.105x holds | v8 0.994x holds; wasmtime 1.08x holds | n/a | promise rows met |
| kernels/intvector.subScalarInto-i32 | n=4096 | 0.067x holds | v8 0.251x holds; wasmtime 0.254x holds | n/a | promise rows met |
| kernels/intvector.subScalar-i32 | n=4096 | 0.137x holds | v8 0.938x holds; wasmtime 1.04x holds | n/a | promise rows met |
| kernels/intvector.mulScalarInto-i32 | n=4096 | 0.071x holds | v8 0.226x holds; wasmtime 0.253x holds | n/a | promise rows met |
| kernels/intvector.mulScalar-i32 | n=4096 | 0.130x holds | v8 0.967x holds; wasmtime 1.03x holds | n/a | promise rows met |
| kernels/intvector.divInto-i32 | n=4096 | 0.260x holds | no reading | n/a | promise rows met |
| kernels/intvector.div-i32 | n=4096 | 0.336x holds | no reading | n/a | promise rows met |
| kernels/intvector.divScalarInto-i32 | n=4096 | 0.100x holds | no reading | n/a | promise rows met |
| kernels/intvector.divScalar-i32 | n=4096 | 0.191x holds | no reading | n/a | promise rows met |
| kernels/intvector.sum-i32 | n=4096 | 0.151x holds | no reading | n/a | promise rows met |
| kernels/intvector.dot-i32 | n=4096 | 0.037x holds | no reading | n/a | promise rows met |
| kernels/intvector.min-i32 | n=4096 | 0.642x holds | v8 0.309x holds; wasmtime 0.318x holds | n/a | promise rows met |
| kernels/intvector.max-i32 | n=4096 | 0.647x holds | v8 0.320x holds; wasmtime 0.373x holds | n/a | promise rows met |
| kernels/intvector.countEq-i32 | n=4096 | 0.454x holds | v8 0.297x holds; wasmtime 0.633x holds | n/a | promise rows met |

- `kernels/reduce.sumSharedWorker-f64` — no promise floor: the range-parallel arms carry no design-record ratio floor (section 20 holds the thresholds and the bit-for-bit equality law instead) — the serial / copy-free / copying readings ride the row's sizes block
- `kernels/reduce.sumSharedPooled-f64` — no promise floor: the range-parallel arms carry no design-record ratio floor (section 20 holds the thresholds and the bit-for-bit equality law instead) — the serial / copy-free / copying readings ride the row's sizes block

### the storage conversions

#### `kernels/convert`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/convert.f16ToF32-f32 | n=4096 | 0.586x holds | no reading | storageConversion v8: 2.33x/2 miss; storageConversion wasmtime: 1.73x/2 holds | promise rows met |
| kernels/convert.f32ToF16-f16 | n=4096 | 0.696x holds | no reading | storageConversion v8: 2.67x/2 miss; storageConversion wasmtime: 2.37x/2 miss | promise rows met |
| kernels/convert.bf16ToF32-f32 | n=4096 | 0.207x holds | no reading | storageConversion v8: 2.03x/2 miss; storageConversion wasmtime: 1.54x/2 holds | promise rows met |
| kernels/convert.f32ToBf16-bf16 | n=4096 | 0.185x holds | no reading | storageConversion v8: 1.23x/2 holds; storageConversion wasmtime: 1.62x/2 holds | promise rows met |
| kernels/convert.f8e4m3ToF32-f32 | n=4096 | 0.277x holds | no reading | storageConversion v8: 2.13x/2 miss; storageConversion wasmtime: 1.61x/2 holds | promise rows met |
| kernels/convert.f32ToF8e4m3-f8e4m3 | n=4096 | 0.367x holds | no reading | storageConversion v8: 2.61x/2 miss; storageConversion wasmtime: 2.15x/2 miss | promise rows met |
| kernels/convert.f8e5m2ToF32-f32 | n=4096 | 0.219x holds | no reading | storageConversion v8: 2.41x/2 miss; storageConversion wasmtime: 1.69x/2 holds | promise rows met |
| kernels/convert.f32ToF8e5m2-f8e5m2 | n=4096 | 0.380x holds | no reading | storageConversion v8: 2.71x/2 miss; storageConversion wasmtime: 2.31x/2 miss | promise rows met |

### the FFT compute row (the unit the record puts it in)

#### `lab/kernels`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| lab/kernels.fft-f64 | points=4096 | 1.07x holds | v8 1.02x miss (vectorizer-refusal); wasmtime 1.04x miss (vectorizer-refusal, wrapper-chain) | rustBand v8: 2.00x/1.5 miss | promise miss (acceleration 1.02x, acceleration 1.04x) |
| lab/kernels.fft-f64 | points=65536 | 0.930x holds | v8 0.997x miss (vectorizer-refusal); wasmtime 1.00x miss (vectorizer-refusal, wrapper-chain) | rustBand v8: 1.97x/1.5 miss | promise miss (acceleration 0.997x, acceleration 1.00x) |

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
