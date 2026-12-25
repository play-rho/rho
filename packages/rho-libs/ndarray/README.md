# @rho-libs/ndarray

The dense row-major ndarray for rho: shape-checked numeric arrays over flat
`Array[f64]` / `Array[f32]` / `Array[i32]` / `Array[i64]` storage —
construction with a checked shape, bounds-checked `get`/`set`, contiguous
`reshape`/`flatten`, `toArray`/`clone`, value equality and a nested display.
Layered on `@rho-libs/kernels`: the f64/f32/i32 copies ride its widened
`copyInto` (the i64 copy is an ordinary loop — kernels ships no i64 width).
Pure rho; no host, no unsafe surface, no vector types in any signature.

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
- **Typed shape errors, no traps.** Every recoverable mistake — a shape of
  the wrong length, a zero or negative dimension, an index over its
  dimension, a cell-count disagreement — answers `NdErr`, matched by
  variant and payload. A refused `set` checks every dimension before its
  write, so the array keeps its cells. Nothing a caller can pass traps.
- **Deterministic everything.** One fixed copy order (cell 0, cell 1, …),
  one fixed display (nested brackets, outermost first, cells through the
  language's own number display), and results bit-identical under every
  build — the package is a pure datastructure layer.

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
itself), the nested `show` display, and the one `NdErr` error.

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

## License

MIT
