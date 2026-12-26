# @rho-libs/ndarray

The dense row-major ndarray for rho: shape-checked numeric arrays over flat
`Array[f64]` / `Array[f32]` / `Array[i32]` / `Array[i64]` storage —
construction with a checked shape, bounds-checked `get`/`set`, contiguous
`reshape`/`flatten`, `toArray`/`clone`, value equality, a nested display,
the elementwise operations — `add`/`sub`/`mul`/`div` with scalar operand
forms, `map`/`zipMap`, comparisons answering masks, and the no-temporary
`*Into`/`mulAddInto`/`scaleInPlace` forms — the scalar reductions
(`sum`/`product`/`min`/`max`/`countTrue`), the linear algebra
(`dot`, `matmul`, the `norm`/`norm1`/`normInf` norms), the transposing
copy, and the windows and broadcasting — `window`/`row`/`col` sub-array
reads, `broadcastTo` and the broadcast zips with their no-temporary
`*BroadcastInto` twins. Layered on `@rho-libs/kernels`: the f64/f32/i32
arithmetic rides its widened cores — the vector `*Into` family, the
reduction folds, `dot` and the gemm — while i64 and the walks the
kernels do not ship are ordinary loops the vectorizer handles. Pure
rho; no host, no unsafe surface, no vector types in any signature.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
ndarray = { package = "@rho-libs/ndarray", version = "^0.1.0" }
```

```sh
npm install @rho-libs/ndarray
```

resolves import "ndarray/<module>"; under node_modules/@rho-libs/ndarray/
(npm installs; the compiler never fetches). The modules' kernels imports
ride the kernels route the package's own manifest declares — npm installs
kernels beside it — and the package's version is the toolchain's one
version. The generated API reference is on the
[package page](https://play-rho.github.io/rho/libs/ndarray/).

## Example

```rho
import "ndarray/dense";

fn main() -> i32 {
  let mut a = match dense.from([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  println("${a}");
  match a.set([1, 2], 9.0) {
    Ok(_) => println("${a.get([1, 2]).unwrapOr(0.0)} ${a.len()}"),
    Err(_) => println("refused"),
  }
  let flat = a.flatten();
  println("${flat} ${flat.rank()}");
  0
}
```

Prints `[[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]`, then `9.0 6`, then
`[1.0, 2.0, 3.0, 4.0, 5.0, 9.0] 1`.

## The design

- **One canonical order.** Row-major, the layout kernels' gemm spells: the
  last index varies fastest, dimension `d` steps by the product of the
  dimensions after it. The array's own flat IS that layout, so `matmul`
  feeds `gemm.matmul` directly — no input copy.
- **No hidden copies.** `get`/`set` are direct flat indexing — nothing
  copies on the accessor path (an allocation walk in the package's test
  wiring holds this). The operations that DO copy say so in their own
  docs: `from` (the array owns its cells), `reshape`/`flatten` (a new array,
  one documented pass), `toArray`, `clone`, and `shape` (the shape is the
  array's own, so reading it answers a fresh array).
- **Two elementwise registers.** The convenience forms — `add` through
  `divScalar`, `map`/`zipMap`, the six mask comparisons — answer a NEW
  array: readable expressions, one documented allocation per answer. The
  no-temporary forms — `addInto`/`subInto`/`mulInto`/`divInto` and their
  scalar twins, the fused `mulAddInto(out, a, b, c)`, and
  `scaleInPlace(a, k)` — write into the caller's own array and allocate
  nothing (the compiled test wiring walks the generated IR and pins zero
  real allocations across the family). `out` may be the same array as any
  input: every core reads each cell before it writes it, so
  `mulAddInto(c, a, b, c)` is the exact `c = a * b + c` idiom and
  `addInto(a, a, b)` is `a += b`.
- **Scalar reductions, one stated rule each.** `sum`, `product`, `min`,
  `max` and `countTrue` read the cells in one pass and answer a scalar —
  nothing copies. Every float fold is the flat row-major order, cell 0
  through cell n-1, one IEEE operation per cell, so each answer is one
  fixed bit pattern under every build; a NaN cell poisons the fold; and
  there is no empty case — the checked shape keeps every array at least
  one cell, so a fold always has its first cell. The integer widths take the
  wide faces: i32 `sum`/`product`/`norm`/`norm1`/`normInf` answer i64 or
  f64 with the cells widened before any product or magnitude forms, and
  i64's MIN magnitude corner answers the language's own abs wrap, stated
  in the docs.
- **The copy is the transpose.** `transpose` answers a NEW array — the
  shape reversed, the cells transposed, one documented pass. Two
  ndarrays never share cells and the borrow model carries no strided
  view, so the copy IS the answer: a transpose hides nothing, and the
  round trip is exact at every rank. `dot`/`matmul` ride the kernels'
  own cores entered with the arrays' own flats — the stored row-major
  layout, no input copy (at the widths the kernels ship none — i64 dot,
  the integer gemms — the plain loop is the honest answer), and every
  refuser checks its shape before any work.
- **A window copies; a broadcast writes its own cells.** The same rule
  shapes the windows and the broadcasting: a rho slice is a borrowed
  flat window that cannot live inside a struct or an `Option`, so no
  array type can carry a view — and a strided view (a sub-matrix, a
  transposing view) has no representation at all. `window`, `row` and
  `col` therefore answer NEW arrays in one documented pass, and a set
  through either side never reaches the other. Broadcasting follows
  NumPy's rule — ranks align from the right, a dimension of 1 stretches,
  anything else is a typed shape refusal: `broadcastShape` names the
  joined shape, `broadcastTo` answers a stretched copy, the four
  broadcast zips answer joined-shape arrays, and the `*BroadcastInto`
  twins write the same cells into the caller's own array, allocating
  nothing. The walks read their sources strided and write their answers
  in the flat row-major order, cell 0 through cell n-1 — one fixed
  result under every build.
- **Typed shape errors, no traps.** Every recoverable mistake — a shape of
  the wrong length, a zero or negative dimension, an index over its
  dimension, a cell-count disagreement, an elementwise shape mismatch —
  answers `NdErr`, matched by variant and payload. Every two-array
  operation gates the shapes first (same rank, same every dimension —
  equal cell counts alone refuse `SizeMismatch(want, got)`), every Into
  form checks before its first write, and nothing a caller can pass traps.
  A zero integer divisor refuses as `DivZero(cell)` naming the first zero
  divisor's flat cell (or `-1` for a scalar divisor) before any write —
  the kernels' own integer-division contract; the language's `MIN / -1`
  corner keeps the language's own trap, exactly as it does through the
  kernels. Float division is plain IEEE: a zero divisor answers an
  infinity or a NaN per cell, never a refusal.
- **Deterministic everything.** One fixed copy order (cell 0, cell 1, …),
  one fixed display (nested brackets, outermost first, cells through the
  language's own number display), per-cell elementwise semantics with no
  cross-cell order to state, and results bit-identical under every build —
  the package has no `std/simd` import and no `#[cfg(simd)]` branch: the
  kernels own the widening, so only speed moves between builds, never a
  shape, an error or a value.

## The modules

| module | element | surface |
| --- | --- | --- |
| `ndarray/core` | — | no array surface: the shared shape spine |
| `ndarray/dense` | `f64` | the full set plus `NdErr` |
| `ndarray/densef32` | `f32` | the same set at f32 precision |
| `ndarray/densei32` | `i32` | the same set, exact integers |
| `ndarray/densei64` | `i64` | the same set, exact wide integers |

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
