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
| `kernels/cmath` | `complex128` / `complex64` | the complex rows' dedicated kernels: copy, conjugate, negate, the real scale, the four-product multiply and multiply-accumulate, and the magnitude/angle pair, bit-identical between the scalar and SIMD lane arms |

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
| kernels/bytes.fillInto-byte | n=4096 | 0.053x holds | no reading | n/a | promise rows met |
| kernels/bytes.fill-byte | n=4096 | 0.113x holds | no reading | n/a | promise rows met |
| kernels/bytes.copyInto-byte | n=4096 | 0.090x holds | v8 0.636x holds; wasmtime 0.576x holds | n/a | promise rows met |
| kernels/bytes.copyInto-byte | n=8 | no reading | no reading | smallArray v8: 15.2x/3 miss | no promise floor at this size |
| kernels/bytes.copy-byte | n=4096 | 0.122x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/bytes.addInto-byte | n=4096 | 0.624x holds | v8 0.803x holds; wasmtime 0.020x holds | n/a | promise rows met |
| kernels/bytes.addInto-byte | n=8 | no reading | no reading | smallArray v8: 5.35x/3 miss | no promise floor at this size |
| kernels/bytes.deinterleave3Into-byte | n=4096 | 0.401x holds | v8 0.513x holds; wasmtime 0.489x holds | n/a | promise rows met |
| kernels/bytes.interleave3Into-byte | n=4096 | 0.572x holds | v8 0.629x holds; wasmtime 0.639x holds | n/a | promise rows met |
| kernels/bytes.packInto-byte | n=4096 | 0.407x holds | v8 0.748x holds; wasmtime 0.910x holds | n/a | promise rows met |

#### `kernels/gemm`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/gemm.matmulInto-f64 | m=64,k=64,n=64 | 0.606x holds | v8 3.77x holds; wasmtime 6.35x holds | rustBand v8: 0.267x/1.5 holds | promise rows met |
| kernels/gemm.matmul-f64 | m=64,k=64,n=64 | 0.559x holds | v8 3.54x holds; wasmtime 6.00x holds | n/a | promise rows met |
| kernels/gemm.matmulIntoF32-f32 | m=64,k=64,n=64 | 0.036x holds | v8 4.63x holds; wasmtime 7.55x holds | rustBand v8: 0.203x/1.5 holds | promise rows met |
| kernels/gemm.matmulIntoF32-f32 | m=8,k=8,n=8 | no reading | no reading | smallArray v8: 2.55x/2 miss | no promise floor at this size |
| kernels/gemm.matmulF32-f32 | m=64,k=64,n=64 | 0.038x holds | v8 4.73x holds; wasmtime 7.32x holds | n/a | promise rows met |

| row | bulk size (threshold cells) | copy-free pooled vs serial (v8; no bar — lower is better) | copying pool vs serial (v8; no bar — lower is better) | copy-free vs copying pool (v8) | equality (the bit-for-bit law) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| kernels/gemm.matmulSharedF64-f64 | m=48,k=64,n=48 (threshold 2304 cells) | 0.777x | 8.06x | 0.096x | serial = pooled bit for bit; copying: the shared arms' one checksum; refill re-proven at the config's rep count | no promise floor (section 20 holds the wired thresholds and the bit-for-bit equality law instead) |
| kernels/gemm.matmulSharedF32-f32 | m=48,k=64,n=48 (threshold 2304 cells) | 0.740x | 8.10x | 0.091x | serial = pooled bit for bit; copying: the shared arms' one checksum; refill re-proven at the config's rep count | no promise floor (section 20 holds the wired thresholds and the bit-for-bit equality law instead) |

V8 only — a plain wasmtime refuses a shared memory at instantiate (docs/engine-matrix.md's threads row); the threads tier's readings are V8-row facts

#### `kernels/conv`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/conv.conv2dValidIntoF32-f32 | h=64,w=64,k=3 | 0.499x holds | v8 6.16x holds; wasmtime 5.73x holds | rustBand v8: 0.299x/1.5 holds | promise rows met |
| kernels/conv.conv2dValidF32-f32 | h=64,w=64,k=3 | 0.582x holds | v8 5.94x holds; wasmtime 5.10x holds | n/a | promise rows met |
| kernels/conv.conv2dSameIntoF32-f32 | h=64,w=64,k=3 | 0.595x holds | v8 6.23x holds; wasmtime 6.90x holds | n/a | promise rows met |
| kernels/conv.conv2dSameF32-f32 | h=64,w=64,k=3 | 0.612x holds | v8 5.72x holds; wasmtime 6.51x holds | n/a | promise rows met |
| kernels/conv.convolveF64-f64 | n=4096 | 0.484x holds | v8 2.04x miss (widened-below-bar); wasmtime 2.17x miss (wrapper-chain) | n/a | promise miss (acceleration 2.04x, acceleration 2.17x) |

#### `kernels/cmath`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/cmath.copyIntoC128-f64 | n=4096 | 0.693x holds | v8 0.224x holds; wasmtime 0.228x holds | n/a | promise rows met |
| kernels/cmath.copyC128-f64 | n=4096 | 0.863x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/cmath.negIntoC128-f64 | n=4096 | 0.741x holds | v8 0.242x holds; wasmtime 0.246x holds | n/a | promise rows met |
| kernels/cmath.negC128-f64 | n=4096 | 0.883x holds | v8 1.05x holds; wasmtime 1.02x holds | n/a | promise rows met |
| kernels/cmath.conjugateIntoC128-f64 | n=4096 | 0.701x holds | v8 0.245x holds; wasmtime 0.248x holds | n/a | promise rows met |
| kernels/cmath.conjugateC128-f64 | n=4096 | 0.808x holds | v8 1.03x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/cmath.realScaleIntoC128-f64 | n=4096 | 0.730x holds | v8 0.231x holds; wasmtime 0.249x holds | n/a | promise rows met |
| kernels/cmath.realScaleC128-f64 | n=4096 | 0.859x holds | v8 1.01x holds; wasmtime 1.01x holds | n/a | promise rows met |
| kernels/cmath.mulIntoC128-f64 | n=4096 | 0.347x holds | v8 0.413x holds; wasmtime 0.417x holds | n/a | promise rows met |
| kernels/cmath.mulC128-f64 | n=4096 | 0.594x holds | v8 1.13x holds; wasmtime 1.21x holds | n/a | promise rows met |
| kernels/cmath.macIntoC128-f64 | n=4096 | 0.623x holds | v8 0.799x holds; wasmtime 1.45x holds | n/a | promise rows met |
| kernels/cmath.macC128-f64 | n=4096 | 0.837x holds | v8 1.18x holds; wasmtime 1.30x holds | n/a | promise rows met |
| kernels/cmath.magnitudeIntoC128-f64 | n=4096 | no reading | v8 2.56x holds; wasmtime 3.20x holds | n/a | promise rows met |
| kernels/cmath.magnitudeC128-f64 | n=4096 | no reading | v8 2.44x miss (widened-below-bar); wasmtime 2.54x holds | n/a | promise miss (acceleration 2.44x) |
| kernels/cmath.copyIntoC64-f32 | n=4096 | 0.057x holds | v8 0.230x holds; wasmtime 0.230x holds | n/a | promise rows met |
| kernels/cmath.copyC64-f32 | n=4096 | 0.122x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/cmath.negIntoC64-f32 | n=4096 | 0.061x holds | v8 0.213x holds; wasmtime 0.231x holds | n/a | promise rows met |
| kernels/cmath.negC64-f32 | n=4096 | 0.130x holds | v8 1.04x holds; wasmtime 0.996x holds | n/a | promise rows met |
| kernels/cmath.conjugateIntoC64-f32 | n=4096 | 0.059x holds | v8 0.237x holds; wasmtime 0.229x holds | n/a | promise rows met |
| kernels/cmath.conjugateC64-f32 | n=4096 | 0.125x holds | v8 1.01x holds; wasmtime 0.984x holds | n/a | promise rows met |
| kernels/cmath.realScaleIntoC64-f32 | n=4096 | 0.061x holds | v8 0.219x holds; wasmtime 0.230x holds | n/a | promise rows met |
| kernels/cmath.realScaleC64-f32 | n=4096 | 0.124x holds | v8 0.985x holds; wasmtime 0.990x holds | n/a | promise rows met |
| kernels/cmath.mulIntoC64-f32 | n=4096 | 0.029x holds | v8 0.358x holds; wasmtime 0.343x holds | n/a | promise rows met |
| kernels/cmath.mulC64-f32 | n=4096 | 0.055x holds | v8 1.18x holds; wasmtime 1.12x holds | n/a | promise rows met |
| kernels/cmath.macIntoC64-f32 | n=4096 | 0.047x holds | v8 0.897x holds; wasmtime 1.55x miss (vectorizer-refusal, wrapper-chain) | n/a | promise miss (memoryBound 1.55x) |
| kernels/cmath.macC64-f32 | n=4096 | 0.075x holds | v8 1.20x holds; wasmtime 1.20x holds | n/a | promise rows met |
| kernels/cmath.magnitudeIntoC64-f32 | n=4096 | no reading | v8 2.79x holds; wasmtime 2.74x holds | n/a | promise rows met |
| kernels/cmath.magnitudeC64-f32 | n=4096 | no reading | v8 2.58x holds; wasmtime 2.49x miss (widened-below-bar) | n/a | promise miss (acceleration 2.49x) |
- `kernels/cmath.phaseIntoC128-f64` — no promise floor: the operation declares no design-record ratio floor — its readings ride the row's sizes block
- `kernels/cmath.phaseC128-f64` — no promise floor: the operation declares no design-record ratio floor — its readings ride the row's sizes block
- `kernels/cmath.phaseIntoC64-f32` — no promise floor: the operation declares no design-record ratio floor — its readings ride the row's sizes block
- `kernels/cmath.phaseC64-f32` — no promise floor: the operation declares no design-record ratio floor — its readings ride the row's sizes block

#### `kernels/mixed`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/mixed.gemmF16-f16 | m=64,k=64,n=64 | 0.787x holds | v8 3.15x holds; wasmtime 5.73x holds | mixedFraction v8: 1.83x/0.75 miss; mixedFraction wasmtime: 1.86x/0.75 miss | promise rows met |
| kernels/mixed.gemmBf16-bf16 | m=64,k=64,n=64 | 0.399x holds | v8 3.62x holds; wasmtime 6.48x holds | mixedFraction v8: 1.44x/0.75 miss; mixedFraction wasmtime: 1.54x/0.75 miss | promise rows met |
| kernels/mixed.gemmF8e4m3-f8e4m3 | m=64,k=64,n=64 | 0.456x holds | v8 3.54x holds; wasmtime 6.33x holds | mixedFraction v8: 1.68x/0.6 miss; mixedFraction wasmtime: 1.77x/0.6 miss | promise rows met |
| kernels/mixed.gemmF8e5m2-f8e5m2 | m=64,k=64,n=64 | 0.441x holds | v8 3.30x holds; wasmtime 6.19x holds | mixedFraction v8: 1.74x/0.6 miss; mixedFraction wasmtime: 1.78x/0.6 miss | promise rows met |
| kernels/mixed.gemmI8-i8 | m=64,k=64,n=64 | 0.234x holds | no reading | mixedFraction v8: 1.27x/0.5 miss; mixedFraction wasmtime: 1.93x/0.5 miss | promise rows met |
| kernels/mixed.gemmI16-i16 | m=64,k=64,n=64 | 0.044x holds | no reading | mixedFraction v8: 1.28x/0.6 miss; mixedFraction wasmtime: 1.91x/0.6 miss | promise rows met |

#### `kernels/reduce`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/reduce.sum-f32 | n=4096 | 0.522x holds | no reading | n/a | promise rows met |
| kernels/reduce.sum-f32 | n=8 | no reading | no reading | smallArray v8: 2.97x/3 holds | no promise floor at this size |
| kernels/reduce.dot-f32 | n=4096 | 0.104x holds | no reading | n/a | promise rows met |
| kernels/reduce.dot-f32 | n=8 | no reading | no reading | smallArray v8: 2.39x/3 holds | no promise floor at this size |
| kernels/reduce.sum-f64 | n=4096 | 0.029x holds | no reading | n/a | promise rows met |
| kernels/reduce.sum-f64 | n=8 | no reading | no reading | smallArray v8: 4.20x/3 miss | no promise floor at this size |
| kernels/reduce.dot-f64 | n=4096 | 0.052x holds | no reading | n/a | promise rows met |
| kernels/reduce.dot-f64 | n=8 | no reading | no reading | smallArray v8: 2.64x/3 holds | no promise floor at this size |
| kernels/reduce.sumSequential-f32 | n=4096 | 0.279x holds | no reading | n/a | promise rows met |
| kernels/reduce.mean-f32 | n=4096 | 0.032x holds | no reading | n/a | promise rows met |
| kernels/reduce.min-f32 | n=4096 | 0.339x holds | no reading | n/a | promise rows met |
| kernels/reduce.max-f32 | n=4096 | 0.489x holds | no reading | n/a | promise rows met |
| kernels/reduce.argmin-f32 | n=4096 | 0.726x holds | no reading | n/a | promise rows met |
| kernels/reduce.argmax-f32 | n=4096 | 0.605x holds | no reading | n/a | promise rows met |
| kernels/reduce.norm2-f32 | n=4096 | 0.032x holds | no reading | n/a | promise rows met |

| row | bulk size (threshold cells) | copy-free pooled vs serial (v8; no bar — lower is better) | copying pool vs serial (v8; no bar — lower is better) | copy-free vs copying pool (v8) | equality (the bit-for-bit law) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| kernels/reduce.sumSharedWorker-f64 | n=98304 (threshold 98304 cells) | 0.924x | 8.38x | 0.110x | serial = pooled bit for bit; copying: its own stated checksum (own-fold-order); refill re-proven at the config's rep count | no promise floor (section 20 holds the wired thresholds and the bit-for-bit equality law instead) |
| kernels/reduce.sumSharedPooled-f64 | n=98304 (threshold 98304 cells) | 0.924x | 8.38x | 0.110x | serial = pooled bit for bit; copying: its own stated checksum (own-fold-order); refill re-proven at the config's rep count | no promise floor (section 20 holds the wired thresholds and the bit-for-bit equality law instead) |

V8 only — a plain wasmtime refuses a shared memory at instantiate (docs/engine-matrix.md's threads row); the threads tier's readings are V8-row facts

#### `kernels/vector`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/vector.fillInto-f64 | n=4096 | 0.840x holds | v8 0.294x holds; wasmtime 0.261x holds | n/a | promise rows met |
| kernels/vector.fill-f64 | n=4096 | 0.637x holds | v8 0.675x holds; wasmtime 0.685x holds | n/a | promise rows met |
| kernels/vector.copyInto-f64 | n=4096 | 0.017x holds | v8 0.336x holds; wasmtime 0.301x holds | n/a | promise rows met |
| kernels/vector.copyInto-f64 | n=8 | no reading | no reading | smallArray v8: 3.88x/3 miss | no promise floor at this size |
| kernels/vector.copy-f64 | n=4096 | 0.077x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/vector.scaleInto-f64 | n=4096 | 0.054x holds | v8 0.358x holds; wasmtime 0.298x holds | n/a | promise rows met |
| kernels/vector.scale-f64 | n=4096 | 0.117x holds | v8 0.999x holds; wasmtime 1.02x holds | n/a | promise rows met |
| kernels/vector.axpyInto-f64 | n=4096 | 0.049x holds | v8 0.357x holds; wasmtime 0.388x holds | n/a | promise rows met |
| kernels/vector.axpyInto-f64 | n=8 | no reading | no reading | smallArray v8: 4.38x/3 miss | no promise floor at this size |
| kernels/vector.axpy-f64 | n=4096 | 0.099x holds | v8 0.980x holds; wasmtime 1.12x holds | n/a | promise rows met |
| kernels/vector.addInto-f64 | n=4096 | 0.046x holds | v8 0.341x holds; wasmtime 0.359x holds | n/a | promise rows met |
| kernels/vector.addInto-f64 | n=8 | no reading | no reading | smallArray v8: 5.35x/3 miss | no promise floor at this size |
| kernels/vector.add-f64 | n=4096 | 0.099x holds | v8 0.913x holds; wasmtime 1.11x holds | n/a | promise rows met |
| kernels/vector.subInto-f64 | n=4096 | 0.046x holds | v8 0.331x holds; wasmtime 0.367x holds | n/a | promise rows met |
| kernels/vector.sub-f64 | n=4096 | 0.101x holds | v8 0.963x holds; wasmtime 1.14x holds | n/a | promise rows met |
| kernels/vector.mulInto-f64 | n=4096 | 0.048x holds | v8 0.340x holds; wasmtime 0.364x holds | n/a | promise rows met |
| kernels/vector.mul-f64 | n=4096 | 0.103x holds | v8 0.991x holds; wasmtime 1.13x holds | n/a | promise rows met |
| kernels/vector.divInto-f64 | n=4096 | 0.047x holds | v8 0.340x holds; wasmtime 0.371x holds | n/a | promise rows met |
| kernels/vector.div-f64 | n=4096 | 0.098x holds | v8 1.00x holds; wasmtime 1.14x holds | n/a | promise rows met |
| kernels/vector.addScalarInto-f64 | n=4096 | 0.053x holds | v8 0.356x holds; wasmtime 0.289x holds | n/a | promise rows met |
| kernels/vector.addScalar-f64 | n=4096 | 0.113x holds | v8 1.02x holds; wasmtime 1.03x holds | n/a | promise rows met |
| kernels/vector.subScalarInto-f64 | n=4096 | 0.053x holds | v8 0.352x holds; wasmtime 0.285x holds | n/a | promise rows met |
| kernels/vector.subScalar-f64 | n=4096 | 0.111x holds | v8 0.955x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/vector.mulScalarInto-f64 | n=4096 | 0.050x holds | v8 0.331x holds; wasmtime 0.311x holds | n/a | promise rows met |
| kernels/vector.mulScalar-f64 | n=4096 | 0.111x holds | v8 0.934x holds; wasmtime 0.972x holds | n/a | promise rows met |
| kernels/vector.divScalarInto-f64 | n=4096 | 0.054x holds | v8 0.341x holds; wasmtime 0.290x holds | n/a | promise rows met |
| kernels/vector.divScalar-f64 | n=4096 | 0.110x holds | v8 1.02x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/vector.min-f64 | n=4096 | 0.946x holds | v8 0.482x holds; wasmtime 0.482x holds | n/a | promise rows met |
| kernels/vector.max-f64 | n=4096 | 0.920x holds | v8 0.478x holds; wasmtime 0.525x holds | n/a | promise rows met |
| kernels/vector.countEq-f64 | n=4096 | 0.432x holds | v8 0.366x holds; wasmtime 0.277x holds | n/a | promise rows met |
| kernels/vector.sum-f64 | n=4096 | 0.273x holds | no reading | n/a | promise rows met |
| kernels/vector.dot-f64 | n=4096 | 0.235x holds | no reading | n/a | promise rows met |
| kernels/vector.map-f64 | n=4096 | 0.851x holds | no reading | n/a | promise rows met |
| kernels/vector.zipMap-f64 | n=4096 | 0.295x holds | no reading | n/a | promise rows met |
| kernels/vector.mapInto-f64 | n=4096 | 0.036x holds | no reading | n/a | promise rows met |
| kernels/vector.zipMapInto-f64 | n=4096 | 0.036x holds | no reading | n/a | promise rows met |

#### `kernels/vectorf32`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/vectorf32.fillInto-f32 | n=4096 | 0.062x holds | v8 0.180x holds; wasmtime 0.163x holds | n/a | promise rows met |
| kernels/vectorf32.fill-f32 | n=4096 | 0.073x holds | v8 0.838x holds; wasmtime 0.761x holds | n/a | promise rows met |
| kernels/vectorf32.copyInto-f32 | n=4096 | 0.008x holds | v8 0.209x holds; wasmtime 0.189x holds | n/a | promise rows met |
| kernels/vectorf32.copyInto-f32 | n=8 | no reading | no reading | smallArray v8: 2.85x/3 holds | no promise floor at this size |
| kernels/vectorf32.copy-f32 | n=4096 | 0.066x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/vectorf32.scaleInto-f32 | n=4096 | 0.046x holds | v8 0.242x holds; wasmtime 0.182x holds | n/a | promise rows met |
| kernels/vectorf32.scale-f32 | n=4096 | 0.102x holds | v8 0.991x holds; wasmtime 0.993x holds | n/a | promise rows met |
| kernels/vectorf32.axpyInto-f32 | n=4096 | 0.047x holds | v8 0.235x holds; wasmtime 0.231x holds | n/a | promise rows met |
| kernels/vectorf32.axpyInto-f32 | n=8 | no reading | no reading | smallArray v8: 6.18x/3 miss | no promise floor at this size |
| kernels/vectorf32.axpy-f32 | n=4096 | 0.093x holds | v8 0.995x holds; wasmtime 1.05x holds | n/a | promise rows met |
| kernels/vectorf32.addInto-f32 | n=4096 | 0.044x holds | v8 0.223x holds; wasmtime 0.220x holds | n/a | promise rows met |
| kernels/vectorf32.addInto-f32 | n=8 | no reading | no reading | smallArray v8: 6.28x/3 miss | no promise floor at this size |
| kernels/vectorf32.add-f32 | n=4096 | 0.088x holds | v8 0.955x holds; wasmtime 1.04x holds | n/a | promise rows met |
| kernels/vectorf32.subInto-f32 | n=4096 | 0.044x holds | v8 0.223x holds; wasmtime 0.221x holds | n/a | promise rows met |
| kernels/vectorf32.sub-f32 | n=4096 | 0.093x holds | v8 0.967x holds; wasmtime 1.04x holds | n/a | promise rows met |
| kernels/vectorf32.mulInto-f32 | n=4096 | 0.044x holds | v8 0.223x holds; wasmtime 0.226x holds | n/a | promise rows met |
| kernels/vectorf32.mul-f32 | n=4096 | 0.095x holds | v8 1.02x holds; wasmtime 1.06x holds | n/a | promise rows met |
| kernels/vectorf32.divInto-f32 | n=4096 | 0.044x holds | v8 0.223x holds; wasmtime 0.229x holds | n/a | promise rows met |
| kernels/vectorf32.div-f32 | n=4096 | 0.091x holds | v8 1.01x holds; wasmtime 1.02x holds | n/a | promise rows met |
| kernels/vectorf32.addScalarInto-f32 | n=4096 | 0.047x holds | v8 0.243x holds; wasmtime 0.183x holds | n/a | promise rows met |
| kernels/vectorf32.addScalar-f32 | n=4096 | 0.095x holds | v8 0.974x holds; wasmtime 0.953x holds | n/a | promise rows met |
| kernels/vectorf32.subScalarInto-f32 | n=4096 | 0.048x holds | v8 0.236x holds; wasmtime 0.184x holds | n/a | promise rows met |
| kernels/vectorf32.subScalar-f32 | n=4096 | 0.098x holds | v8 0.953x holds; wasmtime 0.957x holds | n/a | promise rows met |
| kernels/vectorf32.mulScalarInto-f32 | n=4096 | 0.048x holds | v8 0.229x holds; wasmtime 0.192x holds | n/a | promise rows met |
| kernels/vectorf32.mulScalar-f32 | n=4096 | 0.102x holds | v8 1.01x holds; wasmtime 0.937x holds | n/a | promise rows met |
| kernels/vectorf32.divScalarInto-f32 | n=4096 | 0.049x holds | v8 0.238x holds; wasmtime 0.186x holds | n/a | promise rows met |
| kernels/vectorf32.divScalar-f32 | n=4096 | 0.102x holds | v8 0.977x holds; wasmtime 0.980x holds | n/a | promise rows met |
| kernels/vectorf32.min-f32 | n=4096 | 0.333x holds | v8 0.305x holds; wasmtime 0.283x holds | n/a | promise rows met |
| kernels/vectorf32.min-f32 | n=8 | no reading | no reading | smallArray v8: 0.898x/3 holds | no promise floor at this size |
| kernels/vectorf32.max-f32 | n=4096 | 0.339x holds | v8 0.302x holds; wasmtime 0.283x holds | n/a | promise rows met |
| kernels/vectorf32.countEq-f32 | n=4096 | 0.306x holds | v8 0.212x holds; wasmtime 0.172x holds | n/a | promise rows met |
| kernels/vectorf32.sum-f32 | n=4096 | 0.242x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.dot-f32 | n=4096 | 0.272x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.map-f32 | n=4096 | 0.077x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.zipMap-f32 | n=4096 | 0.229x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.mapInto-f32 | n=4096 | 0.036x holds | no reading | n/a | promise rows met |
| kernels/vectorf32.zipMapInto-f32 | n=4096 | 0.035x holds | no reading | n/a | promise rows met |

#### `kernels/intvector`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/intvector.fillInto-i32 | n=4096 | 0.063x holds | v8 0.201x holds; wasmtime 0.164x holds | n/a | promise rows met |
| kernels/intvector.fill-i32 | n=4096 | 0.076x holds | v8 0.864x holds; wasmtime 0.781x holds | n/a | promise rows met |
| kernels/intvector.copyInto-i32 | n=4096 | 0.010x holds | v8 0.221x holds; wasmtime 0.181x holds | n/a | promise rows met |
| kernels/intvector.copy-i32 | n=4096 | 0.076x holds | v8 1.00x holds; wasmtime 1.00x holds | n/a | promise rows met |
| kernels/intvector.addInto-i32 | n=4096 | 0.054x holds | v8 0.229x holds; wasmtime 0.675x holds | n/a | promise rows met |
| kernels/intvector.addInto-i32 | n=8 | no reading | no reading | smallArray v8: 6.59x/3 miss | no promise floor at this size |
| kernels/intvector.add-i32 | n=4096 | 0.102x holds | v8 1.02x holds; wasmtime 1.46x holds | n/a | promise rows met |
| kernels/intvector.subInto-i32 | n=4096 | 0.053x holds | v8 0.233x holds; wasmtime 0.609x holds | n/a | promise rows met |
| kernels/intvector.sub-i32 | n=4096 | 0.107x holds | v8 0.994x holds; wasmtime 1.41x holds | n/a | promise rows met |
| kernels/intvector.mulInto-i32 | n=4096 | 0.053x holds | v8 0.230x holds; wasmtime 0.555x holds | n/a | promise rows met |
| kernels/intvector.mul-i32 | n=4096 | 0.113x holds | v8 1.07x holds; wasmtime 1.44x holds | n/a | promise rows met |
| kernels/intvector.addScalarInto-i32 | n=4096 | 0.059x holds | v8 0.240x holds; wasmtime 0.195x holds | n/a | promise rows met |
| kernels/intvector.addScalar-i32 | n=4096 | 0.125x holds | v8 1.05x holds; wasmtime 0.975x holds | n/a | promise rows met |
| kernels/intvector.subScalarInto-i32 | n=4096 | 0.058x holds | v8 0.251x holds; wasmtime 0.203x holds | n/a | promise rows met |
| kernels/intvector.subScalar-i32 | n=4096 | 0.122x holds | v8 1.05x holds; wasmtime 1.01x holds | n/a | promise rows met |
| kernels/intvector.mulScalarInto-i32 | n=4096 | 0.060x holds | v8 0.251x holds; wasmtime 0.204x holds | n/a | promise rows met |
| kernels/intvector.mulScalar-i32 | n=4096 | 0.127x holds | v8 1.08x holds; wasmtime 1.01x holds | n/a | promise rows met |
| kernels/intvector.divInto-i32 | n=4096 | 0.222x holds | no reading | n/a | promise rows met |
| kernels/intvector.div-i32 | n=4096 | 0.280x holds | no reading | n/a | promise rows met |
| kernels/intvector.divScalarInto-i32 | n=4096 | 0.064x holds | no reading | n/a | promise rows met |
| kernels/intvector.divScalar-i32 | n=4096 | 0.120x holds | no reading | n/a | promise rows met |
| kernels/intvector.sum-i32 | n=4096 | 0.152x holds | no reading | n/a | promise rows met |
| kernels/intvector.dot-i32 | n=4096 | 0.023x holds | no reading | n/a | promise rows met |
| kernels/intvector.min-i32 | n=4096 | 0.764x holds | v8 0.307x holds; wasmtime 0.297x holds | n/a | promise rows met |
| kernels/intvector.max-i32 | n=4096 | 0.764x holds | v8 0.303x holds; wasmtime 0.297x holds | n/a | promise rows met |
| kernels/intvector.countEq-i32 | n=4096 | 0.440x holds | v8 0.226x holds; wasmtime 0.175x holds | n/a | promise rows met |

### the storage conversions

#### `kernels/convert`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| kernels/convert.f16ToF32-f32 | n=4096 | 0.522x holds | no reading | storageConversion v8: 1.60x/2 holds; storageConversion wasmtime: 2.58x/2 miss | promise rows met |
| kernels/convert.f16ToF32-f32 | n=8 | no reading | no reading | smallArray v8: 2.39x/3 holds | no promise floor at this size |
| kernels/convert.f32ToF16-f16 | n=4096 | 0.767x holds | no reading | storageConversion v8: 2.66x/2 miss; storageConversion wasmtime: 2.73x/2 miss | promise rows met |
| kernels/convert.f32ToF16-f16 | n=8 | no reading | no reading | smallArray v8: 1.25x/3 holds | no promise floor at this size |
| kernels/convert.bf16ToF32-f32 | n=4096 | 0.107x holds | no reading | storageConversion v8: 1.13x/2 holds; storageConversion wasmtime: 1.59x/2 holds | promise rows met |
| kernels/convert.bf16ToF32-f32 | n=8 | no reading | no reading | smallArray v8: 3.23x/3 miss | no promise floor at this size |
| kernels/convert.f32ToBf16-bf16 | n=4096 | 0.106x holds | no reading | storageConversion v8: 1.15x/2 holds; storageConversion wasmtime: 1.60x/2 holds | promise rows met |
| kernels/convert.f32ToBf16-bf16 | n=8 | no reading | no reading | smallArray v8: 2.83x/3 holds | no promise floor at this size |
| kernels/convert.f8e4m3ToF32-f32 | n=4096 | 0.238x holds | no reading | storageConversion v8: 1.73x/2 holds; storageConversion wasmtime: 1.84x/2 holds | promise rows met |
| kernels/convert.f8e4m3ToF32-f32 | n=8 | no reading | no reading | smallArray v8: 1.44x/3 holds | no promise floor at this size |
| kernels/convert.f32ToF8e4m3-f8e4m3 | n=4096 | 0.476x holds | no reading | storageConversion v8: 2.42x/2 miss; storageConversion wasmtime: 2.38x/2 miss | promise rows met |
| kernels/convert.f32ToF8e4m3-f8e4m3 | n=8 | no reading | no reading | smallArray v8: 0.971x/3 holds | no promise floor at this size |
| kernels/convert.f8e5m2ToF32-f32 | n=4096 | 0.235x holds | no reading | storageConversion v8: 2.01x/2 miss; storageConversion wasmtime: 1.92x/2 holds | promise rows met |
| kernels/convert.f8e5m2ToF32-f32 | n=8 | no reading | no reading | smallArray v8: 1.63x/3 holds | no promise floor at this size |
| kernels/convert.f32ToF8e5m2-f8e5m2 | n=4096 | 0.446x holds | no reading | storageConversion v8: 2.40x/2 miss; storageConversion wasmtime: 2.43x/2 miss | promise rows met |
| kernels/convert.f32ToF8e5m2-f8e5m2 | n=8 | no reading | no reading | smallArray v8: 0.984x/3 holds | no promise floor at this size |

### the FFT compute row (the unit the record puts it in)

#### `lab/kernels`

| row | bulk size | features=[] vs JS TypedArray (V8; bar <= 1.10x) | accelerated vs its SIMD-off twin / the memory-copy bar (every engine measured) | other floors (worked to, reported; bar/reading) | verdict |
| --- | --- | --- | --- | --- | --- |
| lab/kernels.fft-f64 | points=4096 | 1.03x holds | v8 1.85x miss (widened-below-bar); wasmtime 2.61x holds | rustBand v8: 0.971x/1.5 holds | promise miss (acceleration 1.85x) |
| lab/kernels.fft-f64 | points=65536 | 0.955x holds | v8 1.73x miss (widened-below-bar); wasmtime 2.22x miss (wrapper-chain) | rustBand v8: 1.17x/1.5 holds | promise miss (acceleration 1.73x, acceleration 2.22x) |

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
