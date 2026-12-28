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
buffers (`kernels/shared`, the threads build's arena). Pure rho; no host, no
unsafe surface, no vector types in any public signature (the SIMD walks live
inside the private cores, behind `#[cfg(simd)]`).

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
fetches. The modules import only each other — no std, no host — and the
package's version is the toolchain's one version. The generated API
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
