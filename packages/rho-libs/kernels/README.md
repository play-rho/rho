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
| `kernels/convert` | all rows | the 8-bit float codecs, the f16/bf16/f8 buffer conversions to and from f32 with their lane arms (a stored lane group to one `F32x4` and back, bit-identical to the scalar codecs over every stored pattern), and the 4-bit nibble pack/unpack |
| `kernels/ops` | every dtype row | row dispatch helpers; fill/copy, scale/axpy, add/sub/mul/div/rem and scalar forms with the zero-divisor pre-scan; unary math, activations, min/max and clip |
| `kernels/reduce` | every dtype row | the blocked fixed-order sum/product/dot/norms/mean, the sequential sum/dot spellings, min/max/argmin/argmax/count/any/all |
| `kernels/mask` | every dtype row | comparisons returning byte masks, scalar comparison forms, select, and the mask counts |
| `kernels/broadcast` | every dtype row | strided binary kernels with contiguous, scalar, row/column and general strided walks |
| `kernels/smallint` | i8 / byte / i16 / u16 | wrapping and saturating arithmetic, widening and saturating narrowing, average, Q15 multiply and ordering |
| `kernels/matmul` | every dtype row | generic GEMM with leading dimensions, transpose flags and batching; int8/int16 dot products |
| `kernels/convolve` | every dtype row | generic 2-D valid/same/strided convolution and the FIR full convolution |
| `kernels/quant` | float rows | per-tensor/per-channel int8/uint8 and 8-bit float quantize/dequantize, 4-bit block pack/unpack |
| `kernels/mixed` | f16/bf16/f8/i8/i16 storage | mixed-precision GEMM and 2-D convolution with wide accumulation and the input format stored back — the float GEMM's walk calls the conversions unit's lane kernels for its quad loads and output stores, no private conversion |
| `kernels/mixed` | f16/bf16/f8/i8/i16 storage | mixed-precision GEMM and 2-D convolution with wide accumulation and the input format stored back |
| `kernels/cmath` | `complex128` / `complex64` | the complex rows' dedicated kernels: conjugate, negate, the real scale, the four-product multiply and multiply-accumulate, and the magnitude/phase pair, bit-identical between the scalar and lane arms |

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
