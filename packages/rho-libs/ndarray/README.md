# @rho-libs/ndarray

The dense row-major ndarray for rho: shape-checked numeric arrays over flat
`Array[f64]` / `Array[f32]` / `Array[i32]` / `Array[i64]` storage —
construction with a checked shape, bounds-checked `get`/`set`, contiguous
`reshape`/`flatten`, `toArray`/`clone`, value equality, a nested display,
and the elementwise operations — `add`/`sub`/`mul`/`div` with scalar
operand forms, `map`/`zipMap`, comparisons answering masks, and the
no-temporary `*Into`/`mulAddInto`/`scaleInPlace` forms. Layered on
`@rho-libs/kernels`: the f64/f32/i32 arithmetic rides its widened `*Into`
cores (i64 and the per-cell walks are ordinary loops the vectorizer
handles). Pure rho; no host, no unsafe surface, no vector types in any
signature.

## The design

- **One canonical order.** Row-major, the layout kernels' gemm spells: the
  last index varies fastest, dimension `d` steps by the product of the
  dimensions after it. `toArray`'s copy feeds `gemm.matmul` directly.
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
`mulAddInto` and `scaleInPlace`.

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

## License

MIT
