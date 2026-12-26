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
pack. Pure rho; no host, no unsafe surface, no vector types in any public
signature (the SIMD walks live inside the private cores, behind
`#[cfg(simd)]`).

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
kernels = { package = "@rho-libs/kernels", version = "^0.1.0" }
```

```sh
npm install @rho-libs/kernels
```

resolves import "kernels/<module>"; under node_modules/@rho-libs/kernels/
(npm installs; the compiler never fetches). The modules import only each
other — no std, no host — and the package's version is the toolchain's
one version. The generated API reference is on the
[package page](https://play-rho.github.io/rho/libs/kernels/).

## The design

Every one-dimensional kernel in this package carries an **explicit vector
arm**: a private core declared twice, the `#[cfg(simd)]` walk through the
builtin vector families (`F64x2`, `F32x4`, `I32x4`) and their unchecked
array
windows, and the `#[cfg(not(simd))]` plain scalar loop that the tail of
every accelerated walk uses too and that a `features = []` build answers
with alone. The `kernels/gemm` matmul cores run the same pair shape at
tile grain — a blocked, register-tiled vector walk beside the plain scalar
spelling (every output cell still takes its k-ascending,
one-multiply-one-add chain in a register accumulator — the vector walk
moves no arithmetic). No kernel leans on the compiler's auto-vectorizer to
honor its speed: the vector operation is the same per-cell IEEE (or wrapping
integer) operation the scalar loop performs, so **results never move** —
every answer is one fixed bit pattern under every build, every engine and
every tail shape, and the package's pins hold every driver's output
byte-identical under both builds. A kernel's speed is the source's stated
class, not the recognizer's coverage.

The matmul cores' tile arithmetic (why four rows per register tile, why the
column blocks, where the remainders go) is stated once on the core pair's
comment in `src/gemm.rho`; the measured records against the hand-written
walks, the plain optimized loops and the SIMD-off baselines — on both
engines and across the small, medium, bulk, non-square and tail-unfriendly
sizes — live in the repository's
[measurement records](https://github.com/play-rho/rho/tree/master/lab/results)
and are held by the calibrated gates in the repository's test suite.

The convolution cores state the same contract at window grain
(`src/conv.rho`): the 2-D walks cover a block of output cells per step on
four `F32x4` accumulators (one kernel splat per tap feeds all four), the
FIR walks a block of output cells per step on four `F64x2` accumulators
over a zero-padded signal, and the same padding's out-of-range taps stay
skipped — never added — so every rim cell keeps the `+0.0` a padded
reimplementation would flip to `-0.0`.

Per operation the contract is:

- **A stated performance class.** Every public operation's doc carries a
  `# Performance` section: **Accelerated** (the window arm under a simd
  build, the scalar loop under `features = []`), or **Scalar** with the
  reason — the float `sum`/`dot` promise the strict left-to-right IEEE
  chain (a wider walk would reassociate it), the closure `map`/`zipMap`
  apply a caller function no vector face exists for, and the integer
  division walks have no lane divide in the wasm SIMD set.
- **Deterministic order, documented.** Integer operations are bit-identical
  under any build. Float reductions and dot accumulate strictly
  left to right (element 0, element 1, …, one multiply then one add per
  element where the formula says so); gemm accumulates each output cell over
  `k` ascending. `+Inf`/`-Inf`/`-0.0` and the float `.min()`/`.max()` NaN handling
  follow the language's own builtin semantics, stated per function.
- **Allocation-free cores.** Every `*Into` function writes into a
  caller-provided output array and allocates nothing (the `std/memory`
  allocation-delta checks in the package's test suite hold this). The
  allocating convenience forms (`fill`, `copy`, `scale`, `add`, …) are
  one-call wrappers over the cores.
- **Typed errors, no traps.** Shape mistakes — a length pair asked to agree,
  an output without room, a zero integer divisor, a negative dimension —
  answer `KerErr` variants carrying the numbers; nothing traps on user input.
- **Aliasing answered per operation.** The one-dimensional cores read only
  same-index cells and write each output cell after its reads, so the output
  array may be the same object as any input (in-place `axpyInto(out, a, x,
  out)` is defined and exact). gemm reads cells other iterations still need:
  its `out` must be a third array, a documented caller obligation (rho has
  no identity test, so the check lives in the caller, not in a runtime
  branch).
- **Integer overflow, stated.** The i32 vector arithmetic follows the
  release wrap rule; the vector instruction has no trap face, so a build
  stamping overflow (`[build] overflow = "trap"` or the debug build) must
  hunt through the scalar arm — spell `features = []` beside the trap knob.
  `intvector`'s `sum`/`dot` accumulate in i64, so realistic inputs never
  wrap at all.

## The modules

| module | element | surface |
| --- | --- | --- |
| `kernels/vector` | `f64` | the full one-dimensional set plus `KerErr` |
| `kernels/vectorf32` | `f32` | the same set, f32 accumulation order |
| `kernels/intvector` | `i32` | the exact set; division checked, dot in `i64` |
| `kernels/gemm` | `f64` / `f32` | row-major dense matmul, `matmul` / `matmulF32`; the cores' gated vector walk beside the scalar twin |
| `kernels/conv` | `f32` / `f64` | the 2-D valid and same convolutions (`conv2dValidF32`, `conv2dSameF32` and their `*Into` forms) and the FIR full convolution (`convolveF64`); the gated vector walks beside the scalar twins, the same padding's taps skipped so the zero answers keep their sign |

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
