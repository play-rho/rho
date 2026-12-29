/**
 * The sort rows: `ndarray/numeric.sort` over the f64 row, the family the
 * design record's small-array floor names (multiple 3.0x). The exactness
 * law rides the sort's own order-independence: the checksum sums the
 * SORTED multiset's bit patterns, which no correct sort can change, so
 * the library call, the in-driver merge-sort twin and the JS typed sort
 * answer one integer by construction. The fill is the census's
 * exact-value constant (1.25); the note names what that measures — the
 * walk's skeleton, not branch-dependent behavior — and the plain twin is
 * an order-independent merge sort so neither arm rides the constant
 * fill's best case on a branch-sensitive algorithm.
 */

import { performance } from "node:perf_hooks";
import { defRow, F64, bitsSumF64 } from "./table-base.mjs";

const MERGE_SORT_HELPER = [
  `fn mergeSortInto(mut a: Array[f64], mut tmp: Array[f64], lo: i32, hi: i32) -> unit {`,
  `  if hi - lo <= 1 {`,
  `    return;`,
  `  }`,
  `  let mid = (lo + hi) / 2;`,
  `  mergeSortInto(a, tmp, lo, mid);`,
  `  mergeSortInto(a, tmp, mid, hi);`,
  `  let mut i = lo;`,
  `  let mut j = mid;`,
  `  let mut k = lo;`,
  `  while i < mid && j < hi {`,
  `    if a[i] <= a[j] {`,
  `      tmp[k] = a[i];`,
  `      i += 1;`,
  `    } else {`,
  `      tmp[k] = a[j];`,
  `      j += 1;`,
  `    }`,
  `    k += 1;`,
  `  }`,
  `  while i < mid {`,
  `    tmp[k] = a[i];`,
  `    i += 1;`,
  `    k += 1;`,
  `  }`,
  `  while j < hi {`,
  `    tmp[k] = a[j];`,
  `    j += 1;`,
  `    k += 1;`,
  `  }`,
  `  k = lo;`,
  `  while k < hi {`,
  `    a[k] = tmp[k];`,
  `    k += 1;`,
  `  }`,
  `}`,
].join("\n");

defRow({
  module: "ndarray/numeric",
  op: "sort",
  dtype: F64,
  family: "sort",
  class: "Scalar",
  bound: null,
  floors: ["parity"],
  smalls: true,
  reason: "the sort is a comparison walk; no lane face exists for one",
  note: "the generic sort over the f64 row; the checksum rides the sorted multiset's bit patterns (order-independent, so every correct sort answers one integer); the constant fill measures the walk's skeleton, stated here rather than dressed as branch behavior",
  driver: {
    imports: ['import "ndarray/numeric";', 'import "ndarray/array";'],
    helper: MERGE_SORT_HELPER,
    init: [
      "let n = ${n};",
      "let shape: Array[i32] = [n];",
      "let dataA: Array[f64] = Array.new(n, 1.25);",
      "let a = match array.from[f64](dataA, shape) { Ok(m) => m, Err(_) => return 1 };",
      "let tmp: Array[f64] = Array.new(n, 0.0);",
      "let mut zdata: Array[f64] = Array.new(1, 0.0);",
    ],
    libPass: () => [
      "let z = match numeric.sort(a) { Ok(m) => m, Err(_) => return 1 };",
      "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
    ],
    plainPass: () => ["mergeSortInto(dataA, tmp, 0, n);", "zdata = dataA;"],
    sum: () => [
      "let mut cki = 0;",
      "while cki < n {",
      "  ck = ck + zdata[cki].toBits();",
      "  cki += 1;",
      "}",
    ],
  },
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const a = new Float64Array(n).fill(1.25);
      let z = a;
      for (let r = 0; r < reps; r++) {
        const out = new Float64Array(n).fill(1.25);
        out.sort();
        z = out;
      }
      const ms = performance.now() - t0;
      return { ck: bitsSumF64(z), ms };
    };
  },
});
