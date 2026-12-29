# @rho-libs/ndarray

The dense row-major ndarray for rho: one generic handle, `NdArray[T]`,
over the storage slot — every row of the kernels' dtype table
(`f64`, `f32`, `f16`, `bf16`, `f8e4m3`, `f8e5m2`, `i64`, `i32`, `i16`,
`i8`, `u64`, `u32`, `u16`, `byte`, `complex128`, `complex64`) plus the
mask row `bool`, a user cell type joining by its own `impl Cell for T`.
The structural half — construction (`from` of an element array,
`fromElements` of the nested literal, `zeros`, `filled`, `scalar` (the
rank-0 spelling); `ones` and the rest of the value constructions are
the numeric half's), the shape and
stride accessors (`shape`/`rank`/`len`/`dim`/`strides`/`isContiguous`),
the bracket indexing with its typed
`tryGet`/`getOr` reads beside it, the O(1) views
(`transpose`/`reshape`/`row`/`col`/`window`/`slice`/`sliceRanges`/`flip`/
`roll`/`squeeze`/`expandDims`/`swapAxes`/`permuteAxes`/`broadcastTo`),
gather/scatter (`take`/`put`), the shape surgery
(`concat`/`stack`/`split`/`arraySplit`/`tile`/`repeat`/`fromRows`), the
iterators (`iter`/`rows`/`axisIter`/`windows`), the cell out (`toArray`),
and the byte access — is bounded `[T: Cell]`, so it serves
every row including the mask and the user's own cells. The numeric half
is bounded `[T: Dtype]`: construction (`ones`/`arange`/`linspace`/
`eye`/`identity`/`diag`/`rand`/`randn`/`randInt`), `astype`, the
elementwise family — broadcasting built into the shape gate, with the
no-temporary `*Into` twins — the unary math and activations,
`pow`/`minimum`/`maximum`/`clip`, the boolean mask family, the
reductions (the blocked fixed order the kernels pin, the sequential
spellings beside them), the axis reductions with keepdims and negative
axes, `var`/`std`, the median/percentile/quantile family and its
NaN-skipping twins, `sort`/`argsort`/`searchsorted`/`unique`/
`nonzero`/`flatnonzero`, `cumsum`/`cumprod` and their axis forms,
`dot`/`outer`/`trace`/`norm`/`norm1`/`normInf`, `matmul` (1-D
promotion, batching, strided views served by the strided walk), and
`allClose`. The operators (`+ - * / %` and unary `-`) are impls on the
handle for every numeric row. The mask row and a compute-less user cell
are refused by the numeric half with the missing bound named — a
compile-time refusal, not a run-time one.

Layered on `@play-rho/std` and `@rho-libs/kernels`: the kernels' own
cores serve every bulk path — the vector `*Into` family, the reduction
folds, `dot`, the gemm, the mask compares — while the walks the kernels
do not ship are ordinary loops the vectorizer handles. Views copy zero
cells; a fresh answer allocates its cells and its handle and no
metadata object at any rank; every Into twin writes the caller's buffer
whole. Pure rho; no host, no unsafe surface, no vector types in any
signature.

Beside them the `ndarray/linalggeneric` module is the dense linear
algebra, generic over `NdArray[T]`: the LU, Cholesky and Householder QR
factorizations answering reusable factor handles with their in-place
`*Into` forms, the solvers and least squares riding them, and the
derived functions — inverse, determinant, rank, the condition estimate,
the matrix power and the pivoted rank-revealing QR — over the two float
rows and the two complex rows (the complex rows under the Hermitian
convention). The `ndarray/fft` module is the mixed-radix FFT over the complex
and real rows.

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
  let mut a = match array.fromElements([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${a}");
  a[1, 2] = 9.0;
  println("${a[1, 2]} ${array.len(a)}");
  let flat = match array.flatten(a) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${flat} ${array.rank(flat)}");
  0
}
```

Prints `[[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]` — the handle's nested text;
then `9.0 6` — the bracket write took effect and `len` is the cell count;
then `[1.0, 2.0, 3.0, 4.0, 5.0, 9.0] 1` — the rank-1 flattening of the
same cells.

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
| `ndarray/storage` | all `Cell` rows | the error vocabulary (`NdError` with its `errText`/`errCode`), the owning buffer (`NdBuffer`) and the two-case storage enum (`NdStorage.Owning`/`Shared`) |
| `ndarray/array` | all `Cell` rows | the generic `NdArray[T: Cell]` handle: construction, bracket indexing and the typed reads, the O(1) views, slicing, gather/scatter, the shape surgery, the iterators, the byte access, the pin entry point, the `Show` display, the operator impls' structural side |
| `ndarray/numeric` | all `Dtype` rows | the numeric surface — the constructors, `astype`, the elementwise family with broadcasting in the shape gate and the no-temporary `*Into` twins, the unary math, the masks, the reductions and axis reductions, the median/quantile family and its NaN twins, sort/search, `dot`/`matmul`, `allClose` — as free functions and the operator impls, bounded `[T: Dtype]` |
| `ndarray/anyarray` | all rows + the mask | the erased `AnyArray`: bytes + shape + tag under the kernels' protocol encoding, the checked `asArray[T]` and `asMask`, the dtype-free shape/stride/bytes names and O(1) views |
| `ndarray/linalggeneric` | `f64` + `f32` + `complex128` + `complex64` | the dense factorizations and solvers over `NdArray[T: linrow.Row]`: `lu`/`cholesky`/`qr`/`qrPivot` handles with their `*Into` in-place forms, `solve`, `solveLower`/`solveUpper`, `choSolve`, `qrSolve`, `qrPivotSolve`, `lstSq`, `inv`, `det`, `rank`, `cond`, `matrixPower`, `isPositiveDefinite`, all `Result`-typed over `LinErr`; the complex rows under the Hermitian convention |
| `ndarray/fft` | `complex128` / `complex64` / `f64` / `f32` | the mixed-radix FFT: forward and inverse, complex and real, radix 2, 3 and 5, plans and twiddle tables built once per length, unsupported lengths answered by `NdError.UnsupportedLength` |

## The dtype table

One table names every row the package serves; the kernels' protocol
carries it and the erased handle's tags are its own encoding (the same
encoding the tensor container writes). `Store` is the cell's storage
type, `slots` the storage-array entries one cell occupies (the packed
narrow integers carry two byte slots per cell — `slotWidth`/`runSlots`
are the sizing helpers), `Compute` the arithmetic width the numeric half
computes in, `Acc` the reduction accumulator (the narrow rows reduce in
their compute width; only the eight wide rows carry a wider
accumulator).

| row | tag | bytes | store | slots | compute | accumulator |
| --- | --- | --- | --- | --- | --- | --- |
| `f64` | 0 | 8 | `f64` | 1 | `f64` | `f64` |
| `f32` | 1 | 4 | `f32` | 1 | `f32` | `f32` |
| `f16` | 2 | 2 | `f16` | 1 | `f32` | — |
| `bf16` | 3 | 2 | `bf16` | 1 | `f32` | — |
| `f8e4m3` | 4 | 1 | `byte` | 1 | `f32` | — |
| `f8e5m2` | 5 | 1 | `byte` | 1 | `f32` | — |
| `i64` | 6 | 8 | `i64` | 1 | `i64` | `i64` |
| `i32` | 7 | 4 | `i32` | 1 | `i32` | `i64` |
| `i16` | 8 | 2 | `byte` | 2 | `i32` | — |
| `i8` | 9 | 1 | `byte` | 1 | `i32` | — |
| `u64` | 10 | 8 | `u64` | 1 | `u64` | `u64` |
| `u32` | 11 | 4 | `u32` | 1 | `u32` | `i64` |
| `u16` | 12 | 2 | `byte` | 2 | `i32` | — |
| `byte` | 13 | 1 | `byte` | 1 | `i32` | — |
| `complex128` | 14 | 16 | `complex128` | 1 | `complex128` | `complex128` |
| `complex64` | 15 | 8 | `complex64` | 1 | `complex64` | `complex64` |
| `bool` (the mask row) | 16 | 1 | `byte` | 1 | — (no `Dtype` impl) | — |

The mask row answers the structural surface and the mask family's own
names; the numeric operations refuse it by the missing `Dtype` bound.
A user cell joins the structural surface with its own
`impl Cell for T` in the user's module — `Store`, `WIDTH`, `TAG`, the
element-indexed `load`/`store`, and the two allocation faces: a
`zeroStore` seed (the default refuses) and a `storeSlots` multiple (the
default is one slot per cell; a cell wider than its store declares its
own).

## Handles, views, copies

An `NdArray[T]` is a handle over a storage slot: an owning buffer, or a
shared span (`fromShared(span, shape)` builds the shared case — the
arena's own hand-out, its lifetime the arena's law; `spanOf` carries a
kernels' span into the storage slot's own value under the threads
build). The shape and stride tables ride inline (rank 8 and below;
a construction above the cap answers `BadShape`). Assignment shares the
buffer — `let t = array.transpose(a);` is an O(1) view, zero cells
copied — and writes through a view land in the shared buffer:

```rho
import "ndarray/array";

fn main() -> i32 {
  let mut a = match array.fromElements([1.0, 2.0, 3.0, 4.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let mut t = array.transpose(a);
  t[0, 1] = 7.0;
  println("${a} ${t}");
  println("${array.isContiguous(a)} ${array.sameBuffer(a, t)}");
  0
}
```

Prints `[[1.0, 3.0], [2.0, 4.0]] [[1.0, 7.0], [2.0, 4.0]]` — one buffer
read at two shapes; then `true true` — the base walks contiguous and
the view shares it. A view's holder binds `let mut` when it writes. The
copy twins are named for what they cost: `copy` and `reshapeCopy` and
the `flatten`/`ravel` pair answer fresh arrays, as does `toArray` (the
cells' plain `Array[T]`, one copy out; `from` is its one copy in);
`reshape` itself is the
O(1) re-stride and refuses a window that does not walk contiguous
cells (`NotContiguous`) — the copy twins are where a strided window
goes when a fresh array is wanted. `toBytes`/`fromBytes` (and the mask
row's `maskToBytes`/`maskFromBytes`) are the byte access: one copy out,
one copy in, the row's own little-endian cell encoding. `sameBuffer`
answers whether two handles ride one storage (the allocation serial's
own identity), `sameShape` the shape equality, `fill` the constant bulk
write into a handle the caller owns, `pin` detaches a contiguous
window's cells for the duration of a call in the pin-proof build
(`NotPinnable` over a shared span or outside the build), and the
borrowing accessors hand a loop's kernels the cells as slices —
`asSlice` over a buffer, `rowSlice`/`windowSlice` over a handle's
window — the compile-checked scope law refusing a second root or a
temporary. The sizing helpers are `slotWidth`/`runSlots` (the store
slots a run of cells occupies) and `cellWidth` (the row's byte width);
`cellTotal` and `hasEmptyAxis` read the shape's story.

## Indexing

The bracket indexing reads and writes one cell at every arity 1..8 —
`a[i]`, `a[i, j]`, up to `a[i, j, k, l, m, n, o, p]` — bounds-checked
against the handle's own shape, the index form trapping on an
overshoot (a program error, like a list index out of range). The typed
reads answer an `Option` instead — `tryGet1`..`tryGet4` are `None` past
the axis, the fallback forms `getOr1`..`getOr4` answer the caller's
value there — and the checked accessors that carry numbers (`take`/`put`,
the window family) name `OutOfBounds(axis, index, length)` in their
`Result`, before anything moves. There is no index-array accessor in the
surface — a program that holds its indices in an `Array[i32]` spells
`take` (a fresh array of the gathered cells) or `put` (a fresh array
with the cells replaced); the flat bracket walks the handle's own
row-major order, so it reads a transposed or sliced view's cells at
their view positions.

```rho
import "ndarray/array";

fn main() -> i32 {
  let mut a = match array.fromElements([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [3, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let t = array.transpose(a);
  println("${t[0, 2]} ${t[1, 0]}");
  match array.tryGet2(t, 3, 0) {
    None => println("refused"),
    Some(v) => println("${v}"),
  }
  match array.take(t, [4, 1]) {
    Ok(p) => println("${p}"),
    Err(_) => println("take refused"),
  }
  0
}
```

Prints `5.0 2.0` — the transposed view read at its own positions (the
base's `a[2, 0]` and `a[0, 1]`); then `refused` — the typed read is
`None` past the axis; then `[4.0, 3.0]` — the gathered cells in the
picked order. A view writes need the `mut` binding the handles section
names; every accessor checks before it writes, so a refused call leaves the
buffer exactly as it was.

## Elementwise operations

The arithmetic reads like the math it spells: `numeric.add(a, b)`
answers a new array; `numeric.addInto(c, a, b)` writes the same cells
into `c`, the caller's own array, allocating nothing. The names mirror
the kernels' surface beneath them, one layer down — and they are names
by design, not operator spellings: the operator traits pin every impl's
return to the type itself, so an arithmetic that answers a typed shape
error cannot spell `+` without trapping instead. The shapes broadcast:
the operands' shapes join by the rule NumPy spells (ranks align from
the right, a length-1 axis stretches), `out` must BE the joined shape,
and an operand that does not already walk the joined shape expands into
it once — the broadcast's one copy, the walk's documented cost. The
fused forms compose registers: `mulAddInto(c, a, b, c)` is the
`c = a * b + c` hot-loop line, `axpyInto(y, a, x, y)` the scaled sum,
`scaleAddInto` its reverse reading — and the threads build carries the
shared-span face of the axpy family beside them (`axpyShared` and its
worker/pooled arms over a live arena span, the span cells written in
place). Comparisons answer masks — arrays of the mask row whose cells
are exactly the true or the false cell: `eq`/`neMask`/`lt`/`le`/`gt`/
`ge` between two arrays, the `*ScalarMask` twins beside them — and a
mask composes with the arithmetic: `numeric.mul(a, m)` zeroes the
masked cells.

```rho
import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let a = match array.fromElements([1.0, 2.0, 3.0, 4.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match array.fromElements([10.0, 20.0, 30.0, 40.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let mut c = match array.zeros[f64]([2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.mulAddInto(c, a, b, c) {
    Ok(_) => println("${c}"),
    Err(_) => println("refused"),
  }
  let d = match array.fromElements([1.0, 3.0, 2.0, 5.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.lt(a, d) {
    Ok(m) => println("${m}"),
    Err(_) => println("refused"),
  }
  match numeric.addInto(c, a, b) {
    Ok(_) => println("${c}"),
    Err(_) => println("refused"),
  }
  match numeric.mulScalarInto(c, c, 2.0) {
    Ok(_) => println("${c} ${array.len(c)}"),
    Err(_) => println("refused"),
  }
  0
}
```

Prints `[[10.0, 40.0], [90.0, 160.0]]` — `c` was zero, so the fused form
lands `a * b + c` in place; then `[[true, false], [false, true]]` — the
mask is true exactly where `a` is the smaller; then
`[[11.0, 22.0], [33.0, 44.0]]` — the sum written over `c`; then
`[[22.0, 44.0], [66.0, 88.0]] 4` — scaled in place, four cells, no new
array anywhere on the Into path.

Every elementwise operation checks the shapes first: the operands'
shapes must broadcast and the Into forms need `out` to BE the joined
shape — `ShapeMismatch`/`SizeMismatch` name the disagreement, the
refusal lands before any write, and the answers never trap. Division
keeps each row's own rule: the float rows answer infinities per IEEE at
a zero divisor, the integer rows run the divisor pre-pass and refuse
`DivZero(at)` naming the first offending cell — the `rem` family the
same. The scalar twins (`addScalar`, `subScalar`, `mulScalar`,
`divScalar`, `remScalar` and their Into forms) take the row's compute
value on one side; `map`/`zipMap` take the caller's function over the
row's compute type; the unary family is `neg`/`abs`/`sqrt`/`exp`/`ln`/
`log2`/`log10`/`floor`/`ceil`/`round` plus the activations `relu`/
`sigmoid`/`tanh`; `pow`/`powScalar`, `minimum`/`maximum` and `clip`
round out the family. The tests compile and run the whole family
against hand-computed references at every row (`tests/ndarray`), and
the tools leg holds every no-temporary form to zero real allocations in
the generated IR itself.

## Reductions

The reductions read the array's cells in one pass — `numeric.sum(a)` is
kernels' own fold one layer down. The whole-array numeric family is
`sum`/`product`/`min`/`max`/`mean`/`var`/`std`/`argmin`/`argmax`; the
mask row's logical family is `any`/`all`/`countTrue` (with `notMask`
the negation); every
answer rides the row's accumulator law. Every float fold is THE order: cell 0
through cell n-1, one IEEE operation per cell onto the running value,
so each answer is one fixed bit pattern for one array under every
build. The sequential spellings (`sumSequential`, `dotSequential`) are
beside them for the caller who wants the unblocked chain explicitly.
The NaN rule is the operation's own: a NaN cell turns the running value
NaN (for `min`/`max`, the builtin's propagate-on-either-side rule, with
the signed zeros ordering by sign); the `nan*` twins (`nanSum`,
`nanMean`, `nanMin`, `nanMax`, `nanProduct`, `nanArgmin`, `nanArgmax`,
`nanVar`, `nanStd`, `nanMedian`) drop NaN cells instead, and an
all-NaN window answers the NaN value through the operation's own rule;
`anyNan` answers whether the row holds a NaN cell at all.
`countTrue` counts the true cells of a mask. An empty axis answers the
operation's identity where one exists (`sum` 0, `product` 1 — the
axis forms answering the same-shaped empty) and `EmptyAxis` where the
operation cannot define one (`min`, `max`, `mean`).

```rho
import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let a = match array.fromElements([1.0, 3.0, 5.0, 7.0, 9.0, 10.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.sum(a) {
    Ok(v) => println("${v}"),
    Err(_) => println("refused"),
  }
  let b = match array.fromElements([5.0, 2.0, 8.0, 2.0, 9.0, 12.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.lt(a, b) {
    Ok(m) => println("${m} ${numeric.countTrue(m)}"),
    Err(_) => println("refused"),
  }
  let v = match array.fromElements([3.0, 4.0], [2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let nv = match numeric.norm(v) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let n1 = match numeric.norm1(a) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let ni = match numeric.normInf(a) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${nv} ${n1} ${ni}");
  0
}
```

Prints `35.0` — the fold over the six cells; then
`[[true, false, true], [false, false, true]] 3` — the mask is true
where `a` is the smaller, and `countTrue` counts its true cells; then
`5.0 35.0 10.0` — the Euclidean norm of the 3-4-5 vector, the L1 and
the infinity norms over `a`'s cells.

The axis family carries every reduction along one axis: negative axes
count from the last (`-1` is the fastest axis), `keepdims` holds the
rank with length-1 axes at the reduced positions, and the answers are
fresh arrays. `sumAxis`/`productAxis`/`minAxis`/`maxAxis`/`meanAxis`/
`varAxis`/`stdAxis`/`anyAxis`/`allAxis`/`argminAxis`/`argmaxAxis`/
`countAxis` cover the fold family; `cumsumAxis`/`cumprodAxis` walk the
running prefixes along an axis; the median family — `median`,
`percentile` (and the exact `percentileLower`/`percentileHigher`/
`percentileNearest` beside the interpolating `percentileMidpoint`),
`quantile`, and the axis forms — sorts a copy per window and
interpolates at the stated convention (`BadQuantile` outside 0..1).
The interpolating family answers the float row — `median`/`percentile`/
`quantile`/`percentileMidpoint` answer `f64` and their axis forms
answer `NdArray[f64]`, so an integer window's interpolated median is
the exact half rather than the row's cast truncation (the
interpolation law's own rule) — and the exact variants answer the
row's own compute. A NaN cell in the window answers NaN — the folds'
own propagation rule, the `nanMedian` twin (and `nanMedianAxis`)
beside it for the skipping reading. `var`/`std` and their
`varSample`/`stdSample` forms state the denominator in the name (the
population forms over n, the sample forms over n−1).
`allClose(a, b, rtol, atol)` is the tolerance rule —
`|a − b| ≤ atol + rtol·|b|` with the defaults `rtol = 1e-5`,
`atol = 1e-8` as surface (`None` takes the default, `Some(t)`
replaces it whole); a NaN pair answers false.

## Linear algebra

`dot` pairs the two rank-1 arrays' cells by position and rides the
kernels' multiply-add chain (a non-rank-1 operand answers
`RankMismatch(1, got)`; the i32 row's `dot` answers the i64 chain, the
kernels' own shipped rule). `outer` answers the rank-2 product of two
vectors, `trace` the main-diagonal sum. `matmul` takes rank-2 operands —
`a` (m x k) times `b` (k x n), refusing with `RankMismatch(2, got)` or
`SizeMismatch(aCols, bRows)` before any work — and rides the kernels'
gemm at the float widths entered with the arrays' own flats (no input
copy — a call's whole allocation story is its answer). A rank-1 operand
is promoted by the vector rule: `m · v` answers the matrix-vector
product, `v · m` the vector-matrix one, `v · w` the dot; batched
operands ride the leading axes as a batch of matrices; a transposed
view is served by the strided walk — the view's own strides, no
re-striding copy. `matmulAs` computes in a promoted row and answers in
another; `matmulMixed` serves the mixed float pairs.

```rho
import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let m = match array.fromElements([2.0, 1.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let n = match array.fromElements([7.0, 8.0, 9.0, 10.0, 11.0, 12.0], [3, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.matmul(m, n) {
    Ok(c) => println("${c}"),
    Err(_) => println("refused"),
  }
  let x = match array.fromElements([1.0, 2.0, 3.0], [3]) {
    Ok(y) => y,
    Err(_) => return 1,
  };
  match numeric.dot(x, x) {
    Ok(v) => println("${v}"),
    Err(_) => println("refused"),
  }
  println("${array.transpose(m)}");
  0
}
```

Prints `[[56.0, 62.0], [139.0, 154.0]]` — the 2x3 by 3x2 product, each
cell the k-ascending sum the kernels' gemm spells; then `14.0` — the
vector's inner product with itself; then
`[[2.0, 4.0], [1.0, 5.0], [3.0, 6.0]]` — the transposing view, shape
`[3, 2]`, the same cells read at the reversed axes, zero cells copied
and the round trip `array.transpose(array.transpose(a))` is `a`.

## Windows, slices and broadcasting

A window is a view: `window(a, start, size)`, `row(a, i)`, `col(a, j)`,
`slice`, `sliceRanges`, `rowSlice` answer handles sharing the source's
buffer at a sub-shape — O(1), zero cells copied, writes through the
window landing in the source and writes through the source landing in
the window (the handles section's aliasing rule). The refusals are the
package's own typed errors: a window list with the wrong length
(`RankMismatch`), an extent below 1 or a start outside its dimension
(`OutOfBounds`, rendered `index 2 out of bounds on axis 1 of length 3`
by `storage.errText`) — each names its numbers, and nothing a caller
can pass traps. `flip` reverses an axis in place as a view, `roll` rotates it,
`take`/`put` are the copies (gather and scatter), and `maskedPick`/
`pickWhere` select by a mask.

```rho
import "ndarray/array";
import "ndarray/storage";

fn main() -> i32 {
  let mut a = match array.fromElements([10.0, 20.0, 30.0, 40.0, 50.0, 60.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match array.row(a, 1) {
    Ok(r) => println("${r}"),
    Err(_) => println("refused"),
  }
  match array.col(a, 0) {
    Ok(r) => println("${r}"),
    Err(_) => println("refused"),
  }
  match array.window(a, [0, 1], [2, 2]) {
    Ok(w) => println("${w}"),
    Err(_) => println("refused"),
  }
  match array.window(a, [0, 2], [2, 2]) {
    Ok(_) => println("ok"),
    Err(e) => println("refused ${storage.errText(e)}"),
  }
  0
}
```

Prints `[40.0, 50.0, 60.0]` — the row as its own rank-1 view; then
`[10.0, 40.0]` — the column read down its stride; then
`[[20.0, 30.0], [50.0, 60.0]]` — the right-hand 2x2 block, still a view
of `a`'s buffer; then `refused ndarray: index 2 out of bounds on axis 1 of
length 3` — the window that would reach past the last column, naming
the offending start (2), the axis (1), and the axis's length (3).

Broadcasting is the shape rule that lets a (3, 1) meet a (1, 4), and it
lives in the elementwise gate itself: `numeric.add(col, row)` answers
the joined shape, each stretched cell computing from the operand cells
it follows (0 along a stretched dimension), and the Into forms write
the joined shape into `out` — `out` must BE the joined shape, the join
gate checked before the first write. `array.broadcastTo(a, shape)` is
the view: the same cells read at a bigger shape (`isBroadcast` names
whether a handle rides stretched axes). Division keeps each row's own
rule: the floats answer infinities per IEEE at a zero divisor, the
integers refuse `DivZero` naming the first zero divisor's cell.

```rho
import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let col = match array.fromElements([1.0, 2.0, 3.0], [3, 1]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let row = match array.fromElements([10.0, 20.0, 30.0, 40.0], [1, 4]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.add(col, row) {
    Ok(c) => println("${c}"),
    Err(_) => println("refused"),
  }
  let mut out = match array.zeros[f64]([3, 4]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match numeric.mulInto(out, col, row) {
    Ok(_) => println("${out} ${array.len(out)}"),
    Err(_) => println("refused"),
  }
  let stretched = match array.broadcastTo(row, [3, 4]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${array.isBroadcast(stretched)} ${array.len(stretched)}");
  0
}
```

Prints `[[11.0, 21.0, 31.0, 41.0], [12.0, 22.0, 32.0, 42.0],
[13.0, 23.0, 33.0, 43.0]]` — the (3, 1) column meeting the (1, 4) row,
twelve cells, each one add; then `[[10.0, 20.0, 30.0, 40.0],
[20.0, 40.0, 60.0, 80.0], [30.0, 60.0, 90.0, 120.0]] 12` — the outer
product written straight into `out`, no new array anywhere on the Into
path; then `true 12` — the stretched view of the four-cell row.

## Sorting and selection

`sort` answers a sorted copy, `argsort` the permutation that sorts —
both deterministic: equal cells keep their row-major order (a stable
insertion walk), and a NaN sorts to the end of a float row with its own
flat order kept. The axis forms `sortAxis`/`argsortAxis` sort each
window along one axis (negative axes normalized, strided and offset
views serving their own windows, the NaN placement per window).
`searchsorted` locates insertions in a sorted rank-1 array — a NaN
target inserts at the NaN tail (the array's length when it holds none,
the first NaN cell's position when it does). `unique` answers the
distinct cells in ascending order — the sorted unique — with a NaN tail
answering one NaN; `nonzero`/`flatnonzero` name where the truth lives,
and `take`/`put` gather and scatter by index lists (`OutOfBounds`
naming the first offending index). The tests pin the tie orders, the
NaN placement and the determinism across both engines.

## Shape surgery

`concat` joins along an existing axis, `stack` raises a new one,
`split`/`arraySplit` cut one axis into pieces, `tile` repeats whole,
`repeat` repeats each cell, `fromRows` builds from equal-length rows
(`RaggedLiteral` names the ragged one), `squeeze` drops length-1 axes,
`expandDims` inserts them, `swapAxes`/`permuteAxes` reorder axes as
views, `reshapeCopy`/`flatten`/`ravel`/`copy` are the copies, and
`iter`/`rows`/`axisIter`/`windows` walk the cells and the sub-views.
Every rank moves through the cap-8 gate with the same `BadShape`
refusal.

## The erased handle

`ndarray/anyarray` is the dtype-free face for data whose row is known
only at run time — a file's header, a host's message. `AnyArray` holds
one byte buffer, the shape and the row-major strides, the rank, and the
dtype tag in the kernels' protocol encoding (the same encoding the
tensor container writes; `tagOf[T]()` names a row's tag and
`widthOfTag`/`tagName` carry the table). The
shape, strides, rank, cell count and bytes in and out are all available
without knowing the dtype, and the views (`transpose`, `reshape`,
`flatten`, `squeeze`, `expandDims`) are the same O(1) re-strides the
typed half carries. `fromCellBytes(bytes, shape, tag)` copies the bytes
in once and refuses an unknown tag, a shape-rule breach, or a byte
length disagreeing with `cells * widthOfTag(tag)`; `fromArray` rides
the typed half's own `toBytes`; `asArray[T]()` checks the tag first
(`TagMismatch(found, expected)` before any cell moves), then decodes
through the typed half's `fromBytes` — the row's checked decode. The
honest copy classes: a whole contiguous window decodes in one copy, a
window cut rides the byte access first (two copies), and the zero-copy
alias needs a shared-storage bridge the checker's store-typed
parameters do not yet spell — the concrete handover function
`array.owningBytes(bytes, shape, offset)` is where a byte-store owner
hands its own array over with nothing copied (the byte-stored rows of
the table: the f8 markers, the narrow integers, `byte`, and the mask
row). `asMask` is the mask row's own function, decoding through the mask
row's normalize rule (any nonzero byte is the true cell). A strided
erased window refuses `NotContiguous` where a decode needs a
contiguous run — `flatten` or the byte access cut one first.

## Dense linear algebra (`ndarray/linalggeneric`)

The `linalggeneric` module is the factorization-and-solver layer over
`NdArray[T]`, every routine bounded `[T: linrow.Row]` — the served
rows are the two float rows (`f64`, `f32`) and the two complex rows
(`complex128`, `complex64`), one implementation instantiated per row.
The complex rows ride the Hermitian convention: Cholesky reads Hermitian
positive definite (`L` lower with `A = L · Lᴴ`), every symmetric or
adjoint notion takes the conjugate transpose, the Householder
reflection carries the phase of the leading entry (`−x₀/|x₀| · normx`,
the choice that keeps `tau` real), the norms and pivots weigh the
modulus, and the decisions stay in `f64` (`cond` answers `f64` at every
row);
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
number `linalgBlockTuning` in `src/linalggeneric.rho` to 0 for its
unblocked arm): the LU floor sits at its measured threshold (n = 128;
block width 64; below the floor a routine is the unblocked walk
itself), the QR win shows from n = 128 to 256 across runs — the
n = 128 point rides the noise boundary — and the recorded QR floor is
the conservative 256. The Cholesky A/B's two arms share the
scalar-reduction walks whose rate dominates both walls on this build —
the GEMM update itself is not the bottleneck — so the measured
comparison sits inside the run's noise band and the chol floor keeps
its recorded 128 from the earlier face's record, named for re-measure
when the walks' vector tier reaches these reduction chains. Both forms are deterministic — one fixed
bit pattern per input under every build and engine; where the GEMM's
rounded block sum replaces the step-by-step chain the two forms differ
in the last bits, a documented per-form rounding, named in the record.

```rho
import "ndarray/array";
import "ndarray/linalggeneric";

fn main() -> i32 {
  let a = match array.fromElements[f64]([2.0, 1.0, 1.0, 3.0], [2, 2]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match array.fromElements[f64]([5.0, 10.0], [2, 1]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  match linalggeneric.solve(a, b) {
    Ok(x) => println("${x}"),
    Err(e) => println("refused: ${linalggeneric.errText(e)}"),
  }
  match linalggeneric.det(a) {
    Ok(d) => println("${d}"),
    Err(e) => println("refused: ${linalggeneric.errText(e)}"),
  }
  0
}
```

Prints `[[1.0], [3.0]]` — the solve of the 2x2 (2·1 + 1·3 = 5,
1·1 + 3·3 = 10, the exact answer, one column of right-hand sides in,
one column of solution out); then `5.0` — the determinant
2·3 − 1·1. `rho test tests/ndarray` compiles and runs the suites that
pin the whole surface.

## The error matrix

One error type, `ndarray/storage`'s `NdError`, carried by every typed
function in the package; `errText` renders the line, `errCode` the stable
ordinal. Every refusal lands before any write — a refused call leaves
the buffer exactly as it was.

| variant | payloads | answers where |
| --- | --- | --- |
| `DivZero` | `(at)` the flat cell position | the integer `div`/`rem` families and the broadcast forms at a zero divisor |
| `RankMismatch` | `(want, got)` | `dot` (rank 1), `matmul` (rank 2), a window/index list of the wrong length |
| `BadShape` | `(position, value)` | a negative dimension, an overflowing product, a rank above the cap of 8 |
| `OutOfBounds` | `(axis, index, length)` | the typed reads (`tryGet*`/`getOr*`), `take`/`put`, the window family's overshoot |
| `SizeMismatch` | `(want, got)` | a length disagreeing with a shape's cell count (`from`/`fromBytes`, `concat` widths, `matmul` inner axes) |
| `ShapeMismatch` | `(axis, mine, yours)` | a per-axis disagreement (`concat`'s outer axes, an Into `out` not the joined shape) |
| `NotContiguous` | — | a view-only name over a strided window (`reshape`, the erased decode); the copy twin is named in prose |
| `ZeroStrideWrite` | `(axis)` | a bulk write whose `out` carries a zero stride (order-dependent answers refused) |
| `RaggedLiteral` | — | a nested literal with unequal lengths along one axis |
| `TagMismatch` | `(stored, expected)` | the erased handle's tag checks (`asArray`, `asMask`, `fromCellBytes` on an unknown tag — expected `-1`) |
| `EmptyAxis` | — | an axis of length zero where cells were required (`min`, `max`, `mean` over an empty axis) |
| `BadAxis` | `(axis)` | an axis position outside `-rank..rank-1` |
| `BadQuantile` | `(q)` | a quantile outside `0..1` |
| `NotPinnable` | — | `pin` outside a pin-proof build or over a shared span |
| `SpanStale` | — | a shared span's generation passed (its arena handed the block out again) |
| `ArenaFull` | — | the shared arena has no room for the request |
| `UnsupportedLength` | `(length)` | a length the operation refuses (the FFT's unsupported radices) |

## What 0.1 does not promise

The surface above is the whole 0.1 surface. Deliberately absent, each a
named future direction rather than an oversight: `einsum` and
`tensordot` (spell `matmul` over reshaped views, or an explicit axis
loop); sparse, banded and structured storage (the handle is dense
row-major only); eigenvalues, singular values and eigenvectors (the
linalg layer serves factorizations and solvers; decompositions beyond
LU/Cholesky/QR are not provided); masked arrays with a stored mask
(the mask family composes explicit masks; no operation carries one
implicitly); structured or object dtypes (a row is one `Cell` type;
a user struct joins whole as a cell, not field-wise); a `base` link on
a view (views share buffers by value semantics; there is no parent pointer
and no refcount cycle); character or string arithmetic on an array
(cells are `Cell` rows; strings are not a row); an index-array `get`/
`set` accessor (bracket indexing and `take`/`put` are the spellings);
GPU, JIT or host-format rides (the package compiles to standard
WebAssembly and serves the same artifact on every host); and a
zero-copy erased-to-typed alias (the checker's store-typed parameters
do not yet spell the bridge — `array.owningBytes` is the zero-copy
handover where a byte-store owner exists).

## Performance classes

Every bulk path rides the kernels' vector cores one layer down, and the
package's own promise is parity-or-better against the naive loop a
consumer could hand-roll, at or under the parity bar on both engines —
the per-config verdicts and their method live in
`lab/results/ndarray.json` (the A/B over the naive rho loop and naive
JS on V8, and over naive rho on wasmtime). The generic surface's
whole-program legs and their calibration are recorded in
the repository's `lab/results/` beside the other dated records. The
allocation classes are rules, not measurements: a fresh answer allocates its cells and its
handle and no metadata object at any rank; every Into twin, accessor
and view construction is held to zero real allocations in the
generated IR by the tools leg; the buffer rule is the two copies (one
in at construction, one out at the byte access). The linear algebra's
blocked thresholds and their measured A/B live in
`lab/results/linalg-blocked.json`, the exact references in
`lab/results/linalg-reference.json`.

<!-- BEGIN GENERATED: perf-comparison (regenerate: `node lab/perf-system/tables.mjs`; drift guard: `tools/readme-tables.test.mjs` — never hand-edit between the markers) -->

## Measured performance

Generated by `lab/perf-system/tables.mjs` from `lab/results/perf-census.json` — the record's own header carries the measurement's date, machine and method; never hand-edited, the drift guard regenerates and compares. The whole contract (every row, the gap-to-row mapping) is the repository's `lab/results/perf-contract.md`. Ratios are the claims; absolute walls are provisional under their load and stay in the record. The promise floors — scalar parity at most 1.10x of the JS TypedArray twin of the same work, an accelerated row at least 2.5x over its own SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy of the same bytes per byte — hold the cut (`spec/internals/numeric-surface.md`, section 18); the other floors are worked to and reported, and an unmet floor appears here as measured, beside its floor. `features=[]` is the SIMD-off scalar build; "SIMD" is the default build's tier. Compute-heavy rows keep the Rust-wasm band `reference pending` exactly as the record scopes it.

### the dense-array paths

#### `ndarray/dense` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| add | 4096 | 1.065x pass | pass (copy floor, 1.26x per byte) | 2.15x | small-array: miss (162.47x > 3x) | promise rows met |
| mul | 4096 | 0.148x pass | pass (copy floor, 1.31x per byte) | 2.15x | small-array: miss (167.90x > 3x) | promise rows met |
| addScalar | 4096 | 0.849x pass | pass (copy floor, 1.19x per byte) | 1.23x | small-array: miss (124.13x > 3x) | promise rows met |
| addInto | 4096 | 1.191x miss | pass (gain 4.39x) | 3.99x | small-array: miss (80.90x > 3x) | see columns |
| mulAddInto | 4096 | 2.133x miss | miss (copy floor, 3.60x per byte) | 1.02x | small-array: miss (61.70x > 3x) | see columns |
| scaleInPlace | 4096 | 0.864x pass | pass (copy floor, 0.36x per byte) | 1.68x | small-array: miss (33.91x > 3x) | promise rows met |
| sum | 4096 | 0.823x pass | miss (gain 0.99x) | 1.00x | small-array: miss (5.98x > 3x) | see columns |
| dot | 4096 | 0.955x pass | miss (gain 1.00x) | 1.00x | small-array: miss (60.74x > 3x) | see columns |
| min | 4096 | 0.538x pass | miss (gain 2.05x) | 1.99x | small-array: miss (8.28x > 3x) | see columns |
| transpose-64 | 4096 | 4.790x miss | n/a (not declared Accelerated) | n/a | small-array: miss (20185.35x > 3x) | see columns |
| matmul-64 | 4096 | 0.618x pass | pass (gain 8.16x) | 9.23x | small-array: miss (374913.24x > 2x) | reference pending (Rust band) |
| matmul-128 | 16384 | 0.582x pass | pass (gain 8.03x) | 9.34x | small-array: miss (2879494.34x > 2x) | reference pending (Rust band) |
| addBroadcast-1000x3 | 3000 | 7.593x miss | miss (copy floor, 22.66x per byte at the copy's nearest measured size n=2050) | 0.99x | small-array: miss (35373.13x > 3x) | see columns |

#### `ndarray/densef32` — f32

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| add | 4096 | 1.490x miss | pass (gain 2.61x) | 2.37x | small-array: miss (168.34x > 3x) | see columns |
| addInto | 4096 | 1.218x miss | pass (gain 7.69x) | 5.82x | small-array: miss (76.98x > 3x) | see columns |
| sum | 4096 | 0.244x pass | miss (gain 1.00x) | 0.98x | small-array: miss (5.21x > 3x) | see columns |
| matmul-64 | 4096 | 0.264x pass | pass (gain 15.08x) | 16.27x | small-array: miss (376410.82x > 2x) | reference pending (Rust band) |
| matmul-128 | 16384 | 0.419x pass | pass (gain 15.64x) | 17.30x | small-array: miss (2881077.90x > 2x) | reference pending (Rust band) |

#### `ndarray/numeric` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| sort-64 | 64 | 2.912x miss | n/a (not declared Accelerated) | n/a | small-array: miss (2410.56x > 3x) | see columns |
| sort-1000 | 1000 | 15.243x miss | n/a (not declared Accelerated) | n/a | small-array: miss (291363.91x > 3x) | see columns |
| sort-4096 | 4096 | 36.263x miss | n/a (not declared Accelerated) | n/a | small-array: miss (4613211.46x > 3x) | see columns |

### the dense linear algebra

#### `ndarray/linalg` — f64

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| lu-solve-64 | 16384 | 1.718x miss | miss (gain 1.42x) | 1.32x | small-array: miss (146678.73x > 2x) | reference pending (Rust band) |
| lu-solve-128 | 16384 | 1.745x miss | miss (gain 1.43x) | 1.37x | small-array: miss (146080.73x > 2x) | reference pending (Rust band) |
| cholesky-solve-64 | 16384 | 1.939x miss | miss (gain 1.57x) | 1.83x | small-array: miss (82345.42x > 2x) | reference pending (Rust band) |
| cholesky-solve-128 | 16384 | 1.908x miss | miss (gain 1.59x) | 1.81x | small-array: miss (78014.08x > 2x) | reference pending (Rust band) |

### the FFT rows (the unit the record puts them in)

#### `ndarray/fft` — complex128

| row | bulk n | features=[] vs JS TypedArray (V8; bar <= 1.10x) | SIMD vs its scalar twin (V8; bar >= 2.5x, memory-bound within 1.5x of the copy) | SIMD vs its scalar twin (wasmtime) | other floors (worked to, reported) | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| transformC128-64 | 64 | 4.657x miss | miss (gain 1.02x) | 1.00x | small-array: miss (3180.15x > 2x) | reference pending (Rust band) |
| transformC128-1024 | 1024 | 4.688x miss | miss (gain 1.03x) | 1.00x | small-array: miss (71006.39x > 2x) | reference pending (Rust band) |
| transformC128-4096 | 4096 | 4.597x miss | miss (gain 0.98x) | 1.00x | small-array: miss (323935.97x > 2x) | reference pending (Rust band) |
| transformC128-16384 | 16384 | 4.006x miss | miss (gain 0.95x) | 1.00x | small-array: miss (1458209.60x > 2x) | reference pending (Rust band) |

### the threads path

The census record carries no rows for this area — nothing is measured here, so nothing is claimed; the block regenerates with the rows when a census measures them.

<!-- END GENERATED: perf-comparison -->

## Tests

`tests/ndarray/` compiles and runs the whole surface through the real
compiler: the per-row bodies instantiating every row of the table, the
user cell suite, the byte pins, the view and offset rules, the error
matrix matched by variant and payload, the memory pins (the steady-state
allocation counts and the leak-free exit), and the linalg batteries
over the exact reference tables. The leg runs on both engines — V8 and
wasmtime — through `tools/ndarray-tests.test.mjs`.

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included; the float and i32 arithmetic rides the
shared [`@play-rho/kernels`](https://www.npmjs.com/package/@rho-libs/kernels)
cores, which npm installs beside this package.

## License

MIT
