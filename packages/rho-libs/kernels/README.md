# @rho-libs/kernels

The numeric kernels for rho: the compute primitives — fill/copy, map/zipMap,
scale/axpy, elementwise add/sub/mul/div with scalar-operand forms, exact
reductions, dot and row-major dense matmul — as safe, typed operations over
contiguous `Array[f64]` / `Array[f32]` / `Array[i32]` storage. Pure rho; no
host, no unsafe surface, no vector types in any signature.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
kernels = { package = "@rho-libs/kernels", version = "^0.1.0" }
```

resolves import "kernels/<module>"; under node_modules/@rho-libs/kernels/
(npm installs; the compiler never fetches). The modules import only each
other — no std, no host — and the package's version is the toolchain's
one version (spec/versions.md).

## The design

Every hot loop in this package is **plain scalar code** — a simple counting
loop over one or more whole arrays, no explicit vector spelling, no step-4
window — with one documented exception: the `kernels/gemm` matmul cores run
a blocked, register-tiled vector walk under `#[cfg(simd)]` beside the plain
scalar spelling under `#[cfg(not(simd))]`. The pair is the capability
contract `std/simd` spells: one private name per width, the build's
features list picks the arm, and the arms answer identical bits (every
output cell still takes its k-ascending, one-multiply-one-add chain in a
register accumulator — the vector walk moves no arithmetic). Everywhere
else the
compiler's element-wise loop vectorizer owns
the widening: where a loop's shape is one it can prove safe (and under the
default SIMD tier) it rewrites the loop into a windowed main pass plus the
scalar tail, bit-identically. Where it cannot, the same source stays scalar
and still answers the documented order. A kernel's speed may therefore move
with the compiler's vectorizer coverage; its **results never do** — every
operation's accumulation order is fixed by this package's source and holds
under every build, every engine and every vectorizer.

The matmul cores' tile arithmetic (why four rows per register tile, why the
32 KiB column blocks, where the remainders go) is stated once on the core
pair's comment in `src/gemm.rho`; the measured three-way records — against
nn's hand-written F32x4 walk, the plain optimized triple loop, and this
package's own SIMD-off baseline, on both engines and across the small,
medium, bulk, non-square and tail-unfriendly sizes — live in
`lab/results/kernelsgemm155.json`, and the fast suite's calibrated gate
holds the declared minimum speedup (`tools/kernelsgemm155.test.mjs`).

Per operation the contract is:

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

## The modules

| module | element | surface |
| --- | --- | --- |
| `kernels/vector` | `f64` | the full one-dimensional set plus `KerErr` |
| `kernels/vectorf32` | `f32` | the same set, f32 accumulation order |
| `kernels/intvector` | `i32` | the exact set; division checked, dot in `i64` |
| `kernels/gemm` | `f64` / `f32` | row-major dense matmul, `matmul` / `matmulF32`; the cores' gated vector walk beside the scalar twin |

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

## License

MIT
