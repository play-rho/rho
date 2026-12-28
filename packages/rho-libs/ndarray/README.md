# @rho-libs/ndarray

The dense row-major ndarray for rho: one generic handle, `NdArray[T]`,
over the landed storage slot — every row of the kernels' dtype table
(`f64`, `f32`, `f16`, `bf16`, `f8e4m3`, `f8e5m2`, `i64`, `i32`, `i16`,
`i8`, `u64`, `u32`, `u16`, `byte`) plus the mask row `bool`, a user cell
type joining by its own `impl Cell for T` — with the structural surface
(`fromElements`/`from`/`zeros`/`filled`/`scalar`, the bounds-checked
`get`/`set` doors, the typed `tryGet`/`getOr` reads, the O(1) views
`transpose`/`reshape`/`row`/`col`/`window`/`slice`/`sliceRanges`,
`take`/`put`, the `iter`/`rows`/`axisIter`/`windows` iterators, `toBytes`
and `fromBytes`) for every cell row, and the numeric surface —
construction (`ones`/`arange`/`linspace`/`eye`/`identity`/`diag`/
`rand`/`randn`/`randInt`), `astype`, the elementwise family with
broadcasting and its no-temporary `*Into` twins, the unary math and
activations, `pow`/`minimum`/`maximum`/`clip`, the boolean mask family,
the reductions (the blocked fixed order the kernels pin, with the
sequential spellings beside them), the axis reductions with keepdims,
`var`/`std`, `sort`/`argsort`/`searchsorted`/`unique`/`nonzero`,
`dot`/`outer`/`trace`/`matmul` (1-D promotion, transposed views served
by the strided walk, batched), and the statistics family — bounded
`[T: Dtype]` so the mask row and compute-less user cells are refused
with the missing bound named. The operators (`+ - * / %` and unary
`-`) are impls on the handle for every numeric row. Beside them the
erased handle `AnyArray`: one byte buffer, a shape and a dtype tag,
built from bytes with one copy, `asArray[T]()` checked by the tag,
the dtype-free shape/stride/bytes names for data whose row is known
only at run time.

Layered on `@rho-libs/kernels`: the kernels' own cores serve every bulk
path — the vector `*Into` family, the reduction folds, `dot`, the gemm,
the mask compares — while the walks the kernels do not ship are ordinary
loops the vectorizer handles. Views copy zero cells; the answers
allocate their cells and their handle and no metadata object at any
rank; every Into twin writes the caller's buffer whole. Pure rho; no
host, no unsafe surface, no vector types in any signature.

Beside them the `ndarray/linalgGeneric` module is the dense linear algebra, generic over `NdArray[T]`: the LU, Cholesky and Householder QR factorizations answering reusable factor handles with their in-place `*Into` forms, the solvers and least squares riding them, and the derived functions — inverse, determinant, rank, the condition estimate, the matrix power and the pivoted rank-revealing QR — over the two float rows and the two complex rows (the complex rows under the Hermitian law).

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/ndarray`.

```sh
rho add @rho-libs/ndarray
```

```toml
[dependencies]
ndarray = { package = "@rho-libs/ndarray", version = "^0.1.0" }
```

`import "ndarray/<module>";` then resolves under
`node_modules/@rho-libs/ndarray/` — npm installs, the compiler never
fetches. The modules' kernels imports ride the kernels route the
package's own manifest declares — `rho add` installs kernels beside it —
and the package's version is the toolchain's one version. The generated
API reference is on the
[package page](https://play-rho.github.io/rho/libs/ndarray/).

## Example

```rho
import "ndarray/array";

fn main() -> i32 {
  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${a}");
  println("${a[1, 2]} ${array.len(a)} ${array.rank(a)}");
  let t = array.transpose(a);
  println("${t}");
  0
}
```

Prints `[[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]`, then `6.0 6 2`, then the
transposing view `[[1.0, 4.0], [2.0, 5.0], [3.0, 6.0]]` — a view, zero
cells copied.

The numeric operations are free functions over the same handle, and the
operators are impls:

```rho
import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let a = match array.fromElements[f64]([1.0, 2.0, 3.0, 4.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match array.fromElements[f64]([10.0, 20.0, 30.0, 40.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let c = match numeric.matmul(a, b) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${c}");
  let sa = match numeric.sumAxis(b, 0, false) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${sa} ${array.len(sa)}");
  match numeric.sum(a) {
    Ok(v) => println("${v}"),
    Err(_) => return 1,
  }
  0
}
```

Prints `[[70.0, 100.0], [150.0, 220.0]]`, then `[40.0, 60.0] 2`, then
`10.0`.

The erased handle carries a row it learns at run time:

```rho
import "ndarray/array";
import "ndarray/anyarray";

fn main() -> i32 {
  let a = match array.fromElements[i32]([1, 2, 3, 4], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let e = match anyarray.fromArray(a) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${anyarray.show(e)} tag ${anyarray.dtype(e)}");
  let back = match anyarray.asArray[i32](e) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${back[1, 0]}");
  match anyarray.asArray[f64](e) {
    Ok(_) => println("accepted"),
    Err(_) => println("refused"),
  }
  0
}
```

Prints `i32[2, 2] tag 7`, then `3`, then `refused` — the wrong tag
answers `TagMismatch(found, expected)` and nothing moves.

The package's design notes — the canonical order, the copy rules and
the typed-error contract each operation keeps — live in the
repository's
[ecosystem notes](https://github.com/play-rho/rho/blob/master/docs/ecosystem.md#the-ndarray-design).

## The modules

| module | rows | surface |
| --- | --- | --- |
| `ndarray/storage` | all `Cell` rows | the error vocabulary (`NdError`), the owning buffer (`NdBuffer`) and the two-case storage enum (`NdStorage`) |
| `ndarray/array` | all `Cell` rows | the generic `NdArray[T: Cell]` handle: the structural surface — construction, the bounds-checked doors, the typed reads, the O(1) views, slicing, gather/scatter, the iterators, the bytes doors, the `Show` display — over the storage slot |
| `ndarray/numeric` | all `Dtype` rows | the numeric surface — the constructors, `astype`, the elementwise family with broadcasting and the no-temporary `*Into` twins, the unary math, the masks, the reductions and axis reductions, the statistics, sort/search, `matmul` — as free functions and the operator impls, bounded `[T: Dtype]` |
| `ndarray/anyarray` | all `Dtype` rows | the erased `AnyArray`: bytes + shape + tag, the checked `asArray[T]`, the dtype-free names and views |
| `ndarray/core` | — | the previous generation's shared shape spine (the per-width faces below still ride it) |
| `ndarray/dense` | `f64` | the previous generation's f64 face, riding the same spine through the transition |
| `ndarray/densef32` | `f32` | the same at f32 precision |
| `ndarray/densei32` | `i32` | the same, exact integers |
| `ndarray/densei64` | `i64` | the same, exact wide integers |
| `ndarray/linalgGeneric` | `f64` + `f32` + `complex128` + `complex64` | the dense factorizations and solvers over `NdArray[T: linrow.Row]`: `lu`/`cholesky`/`qr`/`qrPivot` handles with their `*Into` in-place forms, `solve`, `solveLower`/`solveUpper`, `choSolve`, `qrSolve`, `lstSq`, `inv`, `det`, `rank`, `cond`, `matrixPower`, `isPositiveDefinite`, all `Result`-typed over `LinErr`; the complex rows under the Hermitian law |
| `ndarray/array` | all `Cell` rows | the single `NdArray[T: Cell]` handle over the storage slot, its O(1) views, the borrowing accessors, the pin entry point, equality and clone |
| `ndarray/fft` | `complex128` / `complex64` / `f64` / `f32` | the mixed-radix FFT: forward and inverse, complex and real, radix 2, 3 and 5, plans and twiddle tables built once per length, the per-worker plan cache, unsupported lengths answered by `NdError.UnsupportedLength` |

Each module carries the same surface: `from`/`zeros`/`filled` constructors,
the `NdArray` struct with `shape`/`rank`/`len`/`dim`/`get`/`set`/
`reshape`/`flatten`/`toArray`, the `Clone` deep copy, value `==` (shape
gate, then elementwise `==` — a float array holding a NaN is unequal to
itself), the nested `show` display, and the one `NdErr` error — plus the
elementwise family: `add`/`sub`/`mul`/`div` and `addScalar`/`subScalar`/
`mulScalar`/`divScalar` (the integer `div`/`divScalar` answer `Result`,
the float ones ride plain IEEE), `map`/`zipMap`, `eqMask`/`neMask`/`ltMask`/
`leMask`/`gtMask`/`geMask` (a mask is an array of the operands' own width,
each cell exactly 1 where the comparison holds and 0 where it does not),
and the no-temporary forms `addInto`/`subInto`/`mulInto`/`divInto`,
`addScalarInto`/`subScalarInto`/`mulScalarInto`/`divScalarInto`,
`mulAddInto` and `scaleInPlace` — plus the reductions `sum`/`product`/
`min`/`max`/`countTrue`, the linear algebra `dot`/`matmul` and the norms
`norm`/`norm1`/`normInf`, and `transpose` — plus the windows
`window`/`row`/`col` and the broadcasting family `broadcastShape`/
`broadcastTo`, the four broadcast zips `addBroadcast`/`subBroadcast`/
`mulBroadcast`/`divBroadcast`, and their no-temporary twins
`addBroadcastInto`/`subBroadcastInto`/`mulBroadcastInto`/
`divBroadcastInto`. The answers' widths at the
integer modules follow the kernels' own convention: `densei32.sum`,
`product`, `dot` and `norm1`/`normInf` answer i64 (the cells widen into
the chain), `densei32.norm` answers f64; everything else answers the
module's own element type.

The four element faces share one spine: `ndarray/core` carries the
element-type-independent machinery once — the checked construction
rules (`validate`, `broadcastShape`, the join gates), the flat product
arithmetic (`joinedCells`, `reversedShape`), the row-major walks
(`transposeCore`, `windowCore`, `broadcastCopyCore`, `broadcastZipCore`)
and the cell half-reads (`cellsEq`, `showFrom`) — written over shapes
and generic cells, with the refusals carried in its own `ShapeErr` that
each face maps onto its `NdErr` variant for variant at the boundary.

Beside the four element faces, `ndarray/storage` and `ndarray/array` are
the shared storage substrate and the owning handle of the numeric design
record (`spec/internals/numeric-surface.md`, sections 4–9 and 17): one
handle struct over a two-case storage slot with inline shape and stride
tables for rank 8 and below, O(1) views sharing the buffer with
write-through aliasing, the buffer contract's two copies, value equality
(rank, shape and cells; NaN unequal), the borrowing accessors under the
slice scoping rule, and the pin entry point whose arm is selected by the build's
memory flags (`fixed-memory` / shared memory — `#[cfg(fixed-memory)]`,
never a project feature). The handle's structural surface is bounded by
`Cell`, so the storage layer needs no arithmetic protocol.
The generic walks monomorphize per width: the body a face instantiates
is the per-type body the package has always run, so the layout, the
walk order and the allocation shape of every documented path are
unchanged. The type-specific rules stay in the faces: the arithmetic
and its per-function orders, the division rule (IEEE at the float
widths, `Err(NdErr.DivZero)` at the integer widths), the kernels
delegations and the widths the kernels do not ship.

## Elementwise operations

The arithmetic reads like the math it spells: `dense.add(a, b)` is the
readable convenience that answers a new array; `dense.addInto(c, a, b)`
writes the same cells into `c`, the caller's own array, allocating
nothing. The names mirror the kernels' surface beneath them, one layer
down — and they are names by design, not operator spellings: the
operator traits pin every impl's return to the type itself, so an
arithmetic that answers a typed shape error cannot spell `+` without
trapping instead. The fused form composes both registers:
`mulAddInto(c, a, b, c)` is the `c = a * b + c` hot-loop line, one
multiply then one add per cell, no temporary in sight. Comparisons
answer masks — arrays of the operands' own width whose cells are
exactly 1 (true) or 0 (false) — and a mask composes with the arithmetic:
`dense.mul(a, m)` zeroes the masked cells.

```rho
import "ndarray/dense";

fn main() -> i32 {
  let a = match dense.from([1.0, 2.0, 3.0, 4.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match dense.from([10.0, 20.0, 30.0, 40.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let mut c = match dense.zeros([2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.mulAddInto(c, a, b, c) {
    Ok(_) => println("${c}"),
    Err(_) => println("refused"),
  }
  let d = match dense.from([1.0, 3.0, 2.0, 5.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.ltMask(a, d) {
    Ok(m) => println("${m}"),
    Err(_) => println("refused"),
  }
  match dense.addInto(c, a, b) {
    Ok(_) => println("${c}"),
    Err(_) => println("refused"),
  }
  dense.scaleInPlace(c, 2.0);
  println("${c} ${c.len()}");
  0
}
```

Prints `[[10.0, 40.0], [90.0, 160.0]]` — `c` was zero, so the fused form
lands `a * b + c` in place; then `[[0.0, 1.0], [0.0, 1.0]]` — the mask's
cells are exactly 1.0 where `a` is the smaller; then
`[[11.0, 22.0], [33.0, 44.0]]` — the sum written over `c`; then
`[[22.0, 44.0], [66.0, 88.0]] 4` — scaled in place, four cells, no new
array anywhere on the Into path.

Every elementwise operation checks the shapes first: the operands need
the same rank and the same every dimension, and the Into forms need `out`
to match too — `SizeMismatch(want, got)` names the two cell counts, the
refusal lands before any write, and the answers never trap. The tests
compile and run the whole family against hand-computed references at all
four widths (`tests/ndarray`), and the tools leg holds every no-temporary
form to zero real allocations in the generated IR itself.

## Reductions

The reductions read the array's own cells in one pass and answer a
scalar — `dense.sum(a)` is kernels' own fold one layer down. Every float
fold is THE order: cell 0 through cell n-1, one IEEE operation per cell
onto the running value, so each answer is one fixed bit pattern for one
array under every build. The NaN rule is the operation's own: a NaN cell
turns the running value NaN (for `min`/`max`, the builtin's
propagate-on-either-side rule, with the signed zeros ordering by sign).
And there is no empty case anywhere: the checked shape keeps every array
at least one cell, so a fold always has its first cell. `countTrue` counts
the non-zero cells — over one of the six comparisons' masks, exactly the
true cells; a NaN compares non-zero and counts, the signed zeros do not.

```rho
import "ndarray/dense";

fn main() -> i32 {
  let a = match dense.from([1.0, 3.0, 5.0, 7.0, 9.0, 10.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${dense.sum(a)} ${dense.product(a)} ${dense.min(a)} ${dense.max(a)}");
  let b = match dense.from([5.0, 2.0, 8.0, 2.0, 9.0, 12.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.ltMask(a, b) {
    Ok(m) => println("${m} ${dense.countTrue(m)}"),
    Err(_) => println("refused"),
  }
  let v = match dense.from([3.0, 4.0], [2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${dense.norm(v)} ${dense.norm1(a)} ${dense.normInf(a)}");
  0
}
```

Prints `35.0 9450.0 1.0 10.0` — the folds over the six cells; then
`[[1.0, 0.0, 1.0], [0.0, 0.0, 1.0]] 3` — the mask is exactly 1 where `a`
is the smaller, and `countTrue` counts its 1 cells; then `5.0 35.0 10.0`
— the Euclidean norm of the 3-4-5 vector, the L1 and the infinity norms
over `a`'s cells.

## Linear algebra and transpose

`dot` pairs the two arrays' cells by row-major position and rides the
kernels' own multiply-add chain (`densei32.dot` answers the i64 chain,
each pair's product formed at the cells' own width — the kernels' own
shipped rule, stated in the docs; `densei64.dot` is the honest plain
loop, the kernels shipping no i64 width). `matmul` takes rank-2 operands
— `a` (m x k) times `b` (k x n), refusing with `RankMismatch(2, got)` or
`SizeMismatch(aCols, bRows)` before any work — and rides the kernels'
gemm at the float widths entered with the arrays' own flats (the stored
row-major layout the kernel spells; no input copy — a call's whole
allocation story is its answer), the module's own i-k-j loop at i32/i64,
each output cell accumulating over k ascending. The norms fold the same
flat order:
`norm` is the Euclidean square root of the sum of squares, `norm1` the
sum of absolute values, `normInf` the largest. And `transpose` answers a
NEW array — the shape reversed, the cells transposed, one documented
pass — because two ndarrays never share cells and the borrow model
carries no strided view: the copy is the answer, and the round trip
`transpose(transpose(a))` is `a` at every rank, exact.

```rho
import "ndarray/dense";

fn main() -> i32 {
  let a = match dense.from([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match dense.from([7.0, 8.0, 9.0, 10.0, 11.0, 12.0], [3, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.matmul(a, b) {
    Ok(c) => println("${c}"),
    Err(_) => println("refused"),
  }
  let x = match dense.from([1.0, 2.0, 3.0], [3]) {
    Ok(y) => y,
    Err(_) => return 1,
  };
  match dense.dot(x, x) {
    Ok(v) => println("${v}"),
    Err(_) => println("refused"),
  }
  println("${dense.transpose(a)}");
  0
}
```

Prints `[[58.0, 64.0], [139.0, 154.0]]` — the 2x3 by 3x2 product, each
cell the k-ascending sum the kernels' gemm spells; then `14.0` — the
vector's inner product with itself; then
`[[1.0, 4.0], [2.0, 5.0], [3.0, 6.0]]` — the transposing copy, shape
`[3, 2]`, its own cells.

The tests compile and run the whole slice-c surface against
hand-computed references at all four widths (`tests/ndarray`): the exact
integer products and their wrap corners held to the language's own
arithmetic, the float order and NaN rules at both fold ends, the
transpose round trips and its two-direction copy independence, and the
i64 reduction battery through the runtime allocation counter with a zero
delta. The tools leg holds every scalar reduction and `dot` to zero real
allocations in the generated IR, every plain core to no allocation of
any kind, and every slice-c function to its documented callees — a
hidden cells copy would be a call the pin refuses.

## Windows and broadcasting

A window is a read of part of the array, and in this package it answers
its own array. The language has one borrowing view — a slice, a flat
window over an array you hold in a variable — and the type system keeps
it that way on purpose: a slice cannot be stored in a struct, an
`Option` or an array, so no array type can carry a view of another
array's cells, and a strided view (a sub-matrix, a transposing view)
has no representation at all. Rather than hide a copy behind a
view-shaped name, the windows say what they cost: `window(a, start,
size)` answers a NEW array holding the cells it read, `row(a, i)` and
`col(a, j)` answer a rank-1 array per row or column, and every one is
one documented pass with the independence on both sides — a write
through the window never reaches the source, and a write through the
source never reaches the window. The refusals are the package's own
typed shape errors: a window list with the wrong length,
an extent below 1, a start outside its dimension, an extent that
overshoots — each names its numbers, and nothing a caller can pass
traps.

```rho
import "ndarray/dense";

fn main() -> i32 {
  let a = match dense.from([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.row(a, 1) {
    Ok(r) => println("${r}"),
    Err(_) => println("refused"),
  }
  match dense.col(a, 0) {
    Ok(r) => println("${r}"),
    Err(_) => println("refused"),
  }
  match dense.window(a, [0, 1], [2, 2]) {
    Ok(w) => println("${w}"),
    Err(_) => println("refused"),
  }
  match dense.window(a, [0, 2], [2, 2]) {
    Ok(_) => println("ok"),
    Err(dense.NdErr.OutOfBounds(dim, index, size)) => println("refused ${dim} ${index} ${size}"),
    Err(_) => println("refused"),
  }
  0
}
```

Prints `[4.0, 5.0, 6.0]` — the row as its own rank-1 array; then
`[1.0, 4.0]` — the column read down its stride; then
`[[2.0, 3.0], [5.0, 6.0]]` — the right-hand 2x2 block; then
`refused 1 3 3` — the window that would reach past the last column,
naming dimension 1, the last cell it asked for (3), and the dimension's
size (3).

Broadcasting is the shape rule that lets a (3, 1) meet a (1, 4). The
ranks align from the right, a dimension of 1 stretches to its partner's
size, equal dimensions hold, and anything else is a typed shape
refusal — the same rule NumPy spells. `broadcastShape(aShape, bShape)`
names the joined shape; the four broadcast zips `addBroadcast`/
`subBroadcast`/`mulBroadcast`/`divBroadcast` answer the joined-shape
array, each stretched cell computing from the operand cells it follows
(0 along a stretched dimension); `broadcastTo(a, shape)` answers the
array read at a bigger shape. And the no-temporary register carries
over: `addBroadcastInto(out, a, b)` and its twins write the same cells
into `out` — the caller's own array — allocating nothing, with the
whole join gate checked before the first write. Division keeps each
width's own rule: the floats answer infinities per IEEE at a zero
divisor, the integers run the divisor pre-pass and refuse naming the
first zero divisor's cell.

```rho
import "ndarray/dense";

fn main() -> i32 {
  let col = match dense.from([1.0, 2.0, 3.0], [3, 1]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let row = match dense.from([10.0, 20.0, 30.0, 40.0], [1, 4]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.addBroadcast(col, row) {
    Ok(c) => println("${c}"),
    Err(_) => println("refused"),
  }
  let mut out = match dense.zeros([3, 4]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match dense.mulBroadcastInto(out, col, row) {
    Ok(_) => println("${out} ${out.len()}"),
    Err(_) => println("refused"),
  }
  match dense.broadcastShape([3, 1], [1, 4]) {
    Ok(shape) => println("${shape[0]} ${shape[1]}"),
    Err(_) => println("refused"),
  }
  0
}
```

Prints `[[11.0, 21.0, 31.0, 41.0], [12.0, 22.0, 32.0, 42.0],
[13.0, 23.0, 33.0, 43.0]]` — the (3, 1) column meeting the (1, 4) row,
twelve cells, each one add; then `[[10.0, 20.0, 30.0, 40.0],
[20.0, 40.0, 60.0, 80.0], [30.0, 60.0, 90.0, 120.0]] 12` — the outer
product written straight into `out`, no new array anywhere on the Into
path; then `3 4` — the joined shape the rule above names. Same-shape operands
work too: the broadcast zips then answer what the plain `add` answers,
and the plain forms stay the faster spelling, riding the kernels'
widened cores.

The tests compile and run the whole slice-d surface against
hand-computed references at all four widths (`tests/ndarray`): the
windows' cells and their independence both directions, the broadcast
joins and stretches cell by cell, every refusal matched by variant and
payload with the nothing-written proofs, the wrap and NaN corners, and
the Into walk held to a rank-shaped cost — the tools leg's IR walker
pins every `*BroadcastInto` form and every broadcast core to the same
zero-real-allocation contract the rest of the family carries.

## Dense linear algebra (`ndarray/linalgGeneric`)

The `linalgGeneric` module is the factorization-and-solver layer over
`NdArray[T]`, every routine bounded `[T: linrow.Row]` — the served
rows are the two float rows (`f64`, `f32`) and the two complex rows
(`complex128`, `complex64`), one implementation instantiated per row.
The complex rows ride the Hermitian law: Cholesky reads Hermitian
positive definite (`L` lower with `A = L · Lᴴ`), every symmetric or
adjoint notion takes the conjugate transpose, the Householder
reflection carries the leading entry's phase (`−x₀/|x₀| · normx`, the
law that keeps `tau` real), the norms and pivots weigh the modulus,
and the decisions stay in `f64` (`cond` answers `f64` at every row);
on the real rows the conjugate is the identity and the same bodies
fold it away bit for bit. The factorizations
answer reusable objects: `lu` (partial pivoting, the permutation as a
pivot array, `P·A = L·U`) answers `LuFac`, `cholesky` (lower or upper,
one triangle read) answers `CholFac`, `qr` (Householder reflections,
the compact form and the separated `qrQ`/`qrR`) answers `QrFac`, and
`qrPivot` (the norm-revealing column order) answers `QrPivotFac` with
its rank. A handle is solved many times: `luSolve`/`solve` ride the LU,
`solveLower`/`solveUpper` the stored triangles, `choSolve` the
Cholesky, `qrSolve` the least-squares normal system, `qrPivotSolve`
the pivoted one, and `lstSq` answers `LsSol` — the basic solution with
the rank reported. The derived functions are `inv`, `det`, `rank`,
`cond` (the one-norm condition estimate: `est ≤ cond₁ ≤ n·est` on a
healthy run, `Singular` on an exactly singular input),
`matrixPower` (zero, negative — through the LU — and the binary
square-and-multiply), and `isPositiveDefinite` (a Cholesky attempt,
no factor built). Every `*Into` form factors the caller's buffer in
place: `luInto`'s answer and the caller's handle share the one buffer
(assignment shares), and a factorization
refusal leaves the buffer's cells exactly as the walk abandoned them.

Every routine answers `Result` with the one error type `LinErr` —
`ShapeMismatch(axis, got, want)`, `Singular`,
`NotPositiveDefinite`, `RankDeficient(rank)`, `NotFinite` — and the
IEEE rules hold: a NaN or infinite input answers `NotFinite` (each
routine scans its own inputs before any write), `det` underflows to
zero and overflows to an infinity by the same honest rule, and no NaN
or infinity ever reaches a caller as a silent finite wrong answer.

The tolerances are stated numbers with fixed defaults. Every rank
decision compares a pivot against the relative tolerance

```
tol = ||A||∞ · ε · max(m, n)        ε = 2^-53 (f64 row), 2^-24 (f32 row)
```

(`||A||∞` the induced infinity norm, the largest absolute row sum).
Every routine that makes such a decision takes an optional tolerance
argument (`tol: Option[f64]`, default `None`): `None` is the formula's
number, `Some(t)` replaces it whole — `Some(0.0)` is the strict form
where only an exact zero pivot refuses — and a negative value rides as
zero. The defaults are surface: the suites pin them against the
formula.

Each routine's backward error is bounded in the form
`c · ε · max(m, n) · ||A||∞` with the multiple named in the routine's
contract: the partial-pivoting LU family names `c = 2·g` with `g` the
pivoting growth factor the factorization's own pivot magnitudes bound
(partial pivoting's growth on real systems is modest — the tests hold
a growth-2 system), the Householder QR and Cholesky families name the
growth-free `c = 12`, and `det` names the pivot product's `c = 2·g`.
The reference tests hold every solver's relative residual
`||Ax − b|| / (||A||·||x|| + ||b||)` within `100 · ε · max(m, n)`
against systems with known solutions and against an
arbitrary-precision reference (the exact Hilbert-inverse and
determinant tables in `lab/results/linalg-reference.json`, generated
by `lab/linalg-refgen.py`).

Above their measured block thresholds the factorizations run blocked:
the panel through the diagonal rides the unblocked walk, the trailing
update rides the kernels package's generic GEMM (`gemmInto[T]`, the
complex rows included). The thresholds are measured, not guessed —
`lab/results/linalg-blocked.json` records the blocked-vs-unblocked A/B
per family on this surface (the harness re-spells the one tuning
number `linalgBlockTuning` in `src/linalgGeneric.rho` to 0 for its
unblocked arm): the LU floor sits at its measured threshold (below the
floor a routine is the unblocked walk itself), the QR win shows across
the measured range with one row riding the noise boundary, and the
landed QR floor is the conservative choice — the record names the
numbers. The Cholesky A/B's two arms share the
scalar-reduction walks whose rate dominates both walls on this build —
the GEMM update itself is not the bottleneck — so the measured
comparison sits inside the run's noise band and the chol floor keeps
its landed 128 from the earlier face's record, named for re-measure
when the walks' vector tier reaches these reduction chains. Both forms are deterministic — one fixed
bit pattern per input under every build and engine; where the GEMM's
rounded block sum replaces the step-by-step chain the two forms differ
in the last bits, a documented per-form rounding, named in the record.

```rho
import "ndarray/array";
import "ndarray/linalgGeneric";

fn main() -> i32 {
  let a = match array.fromElements[f64]([2.0, 1.0, 1.0, 3.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match array.fromElements[f64]([5.0, 10.0], [2, 1]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match linalgGeneric.solve(a, b) {
    Ok(x) => println("${x}"),
    Err(e) => println("refused: ${linalgGeneric.errText(e)}"),
  }
  match linalgGeneric.det(a) {
    Ok(d) => println("${d}"),
    Err(e) => println("refused: ${linalgGeneric.errText(e)}"),
  }
  0
}
```

Prints `[[1.0], [3.0]]` — the solve of the 2x2 (2·1 + 1·3 = 5,
1·1 + 3·3 = 10, the exact answer, one column of right-hand sides in,
one column of solution out); then `5.0` — the determinant
2·3 − 1·1. `rho test tests/ndarray` compiles and runs the suites that
pin the whole surface.

The tests compile and run the whole surface (`tests/ndarray/
linalg-*.test.rho`): the exact small systems bit for bit at both float
widths and at the complex width (the Hermitian dyadic factor, the
compact form's phase-law beta, the `Qᴴ·Q = I` reconstruction, the
blocked legs' residuals against the tolerance law), the `P·A = L·U`
and `Q·R` reconstructions, every typed refusal
matched by variant and payload with the partial-state guarantee, the forced
pivot swap and the growth-2 system, the Hilbert systems against the
exact reference tables, the tolerance boundary one epsilon either way,
the in-place buffer sharing, and the derived battery — rank,
the condition estimate within its Hager factor, the matrix powers, the
pivoted QR's rank reveal and permutation.

## The threads arm

`numeric.axpyShared*` is the package's range-parallel elementwise arm:
over a `kernels/shared` arena's spans the workers read `x` and write `y`
in place in the shared memory region — no copy anywhere — with the fixed
contiguous split giving one output range to exactly one worker
(`docs/threads.md` is the tier's reference; the `spec/reference/stdlib.md`
threads section is the arena's law). The arm answers bit for bit what
the serial walk answers, pinned at one, two and four workers
(`tests/threads/kernels/axpy-workers.rho` through
`tools/threads.test.mjs`), and a calibrated ratio pin
(`tools/threads-arm-gate.test.mjs`) reds when a regression drops the
split or grows a copy.

The driver runs the serial walk below its threshold and publishes one
chunk to the pool at or above it. The threshold is the measured record's
(`lab/results/threads-arms.json`, `lab/threads-arms/` the harness): on
the record machine the per-call crossing sits at 131072 cells — below it
the publish/park/wake round trip costs more than the walk — with the
pooled arm reading 0.84x of serial at 262144 cells and 0.70x at the
ladder's top, while the copying pool's copy-in/copy-out alternative runs
orders of magnitude slower at the same shapes (the record's comparison
rows). A change to the constant lands as a record amendment with its
measured record, per the numeric-surface spec's policy.

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included; the float and i32 arithmetic rides the
shared [`@rho-libs/kernels`](https://www.npmjs.com/package/@rho-libs/kernels)
cores, which npm installs beside this package.

## License

MIT
