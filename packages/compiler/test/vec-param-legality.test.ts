import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { VectorizeRemark } from "../src/index.js";

/**
 * The vectorizer's legality faces over parameter-carried receivers (the
 * covwave9 lane): the sibling vec files pin their shapes on locally built
 * arrays; these pins attack the same laws where the receivers ride
 * parameters — the caller decides what the receivers name, including one
 * object under two names.
 *
 * - **The aliased same-phase zip through parameters.** `fill(x, x)` names
 *   one object twice; the window law admits the distance-0 shape because
 *   every lane's load reads the cell its own store then writes. The fired
 *   rewrite must answer the scalar twin's bytes at every level — the
 *   noalias-never-absent law's positive face, with the alias present.
 * - **The descending walk.** A `while i > 0` loop is not a counting loop;
 *   the refusal names its reason and the scalar loop answers the oracle's
 *   bytes with the alias present (the refusal must not depend on the
 *   receivers' relationship).
 * - **The reverse write order.** An ascending counter whose store index
 *   descends (`b.set(n - 1 - i, ...)`) refuses; the scalar loop answers.
 * - **The f64 reduction that must not reassociate.** The spec's float law:
 *   no reassociation across the written association order (the reduction
 *   rides the exact-order chain). The program's distinguishing shape:
 *   `1e16 + 1` rounds back to `1e16` (half an ulp, ties-to-even), so the
 *   exact-order sum of [1e16, 1, 1, -1e16] is 0.0, while any tree that
 *   adds the two 1s first reads 2.0. The rewrite FIRES on the shape (the
 *   report says so) and the printed answer must stay the exact-order bytes
 *   at speed with SIMD on and off.
 * - **The integer wrapping reduction.** i32 wrap is the language's own
 *   arithmetic (associative modulo 2^32, but the chain's order still pins
 *   the answer's exactness against a lane-family rewrite); the fired shape
 *   answers the oracle's bytes.
 * - **The odd tail on a fired param-bound shape.** A runtime length of 9
 *   rides two full i32x4 windows plus a one-element tail; the fired
 *   rewrite's tail predicate must answer the oracle's bytes through the
 *   alias.
 */

function compileOk(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  return result;
}

/** The remarks of a reported compile. */
function remarksOf(source: string, opt: "none" | "size" | "speed" = "speed"): VectorizeRemark[] {
  const r = compileOk(source, { opt, vectorizeReport: true });
  assert.ok(r.vectorizeReport, "the reported compile carries the report");
  return r.vectorizeReport.remarks;
}

/** Run main() at one opt level and one SIMD surface, returning the printed
 * bytes, the exit relay and the leak count. */
async function runMain(
  source: string,
  opt: "none" | "size" | "speed",
  simd: boolean,
): Promise<{ printed: string[]; code: number; live: number }> {
  const result = compileOk(source, { opt, ...(simd ? {} : { build: { features: [] } }) });
  const parts: string[] = [];
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    parts.push(t);
  });
  const code = (instance.exports["main"] as () => number)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { printed: parts, code, live };
}

const ALIAS_ZIP = `fn fill(a: Array[i32], mut b: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    b.set(i, a.get(i) * 2 + 1);
    i += 1;
  }
  b.get(0) + b.get(n - 1)
}
fn main() -> i32 {
  let mut x: Array[i32] = Array.new();
  for k in 0..9 { x.push(k + 1); }
  fill(x, x)
}
`;

const DESCENDING = `fn fill(a: Array[i32], mut b: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = n;
  while i > 0 {
    b.set(i - 1, a.get(i - 1) * 2 + 1);
    i -= 1;
  }
  b.get(0) + b.get(n - 1)
}
fn main() -> i32 {
  let mut x: Array[i32] = Array.new();
  for k in 0..9 { x.push(k + 1); }
  fill(x, x)
}
`;

const REVERSE_WRITE = `fn fill(a: Array[i32], mut b: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    b.set(n - 1 - i, a.get(i) * 2 + 1);
    i += 1;
  }
  b.get(0) + b.get(n - 1)
}
fn main() -> i32 {
  let mut x: Array[i32] = Array.new();
  for k in 0..9 { x.push(k + 1); }
  fill(x, x)
}
`;

const F64_SUM = `fn sum(a: Array[f64]) -> i32 {
  let n = a.len();
  let mut s = 0.0;
  let mut i = 0;
  while i < n { s += a.get(i); i += 1; }
  print(s);
  0
}
fn main() -> i32 {
  let mut a: Array[f64] = Array.new();
  a.push(10000000000000000.0);
  a.push(1.0); a.push(1.0);
  a.push(-10000000000000000.0);
  sum(a)
}
`;

const WRAP_SUM = `fn sum(a: Array[i32]) -> i32 {
  let n = a.len();
  let mut s = 0;
  let mut i = 0;
  while i < n { s += a.get(i); i += 1; }
  print(s);
  0
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(2147483647); a.push(1); a.push(2147483647); a.push(1);
  a.push(2147483647); a.push(1); a.push(2147483647); a.push(1);
  a.push(-4); a.push(-4);
  sum(a)
}
`;

describe("vec-param-legality: the aliased same-phase zip through parameters", () => {
  it("the fired window answers the scalar bytes with one object under two names", async () => {
    // The rewrite fires on the shape (the report says so) and the aliased
    // run answers 22 = 3 + 19 at every level and on both SIMD surfaces —
    // the fired lanes read exactly the cells their own stores write.
    const rems = remarksOf(ALIAS_ZIP).filter((m) => m.fn === "fill");
    assert.equal(rems.length, 1, `exactly one fill remark: ${JSON.stringify(rems)}`);
    assert.equal(rems[0]!.vectorized, true, `the distance-0 alias fires: ${JSON.stringify(rems)}`);
    for (const opt of ["none", "size", "speed"] as const) {
      for (const simd of [true, false]) {
        const face = await runMain(ALIAS_ZIP, opt, simd);
        assert.equal(face.code, 22, `${opt}${simd ? "" : " simd-off"}: ${face.code}`);
        assert.equal(face.live, 0, `${opt}${simd ? "" : " simd-off"}: leaked objects`);
      }
    }
  });
});

describe("vec-param-legality: the refusals keep the scalar loop exact", () => {
  it("a descending walk refuses as not a counting loop and answers with the alias present", async () => {
    const rem = remarksOf(DESCENDING).find((m) => m.fn === "fill")!;
    assert.equal(rem.vectorized, false, `the descending walk stays scalar: ${JSON.stringify(rem)}`);
    assert.equal(rem.reason, "not a counting loop", `the refusal names its law: ${JSON.stringify(rem)}`);
    for (const opt of ["none", "speed"] as const) {
      const face = await runMain(DESCENDING, opt, true);
      assert.equal(face.code, 22, `${opt}: ${face.code}`);
      assert.equal(face.live, 0, `${opt}: leaked objects`);
    }
  });

  it("a reverse write order refuses and answers the interleaved order exactly", async () => {
    const rem = remarksOf(REVERSE_WRITE).find((m) => m.fn === "fill")!;
    assert.equal(rem.vectorized, false, `the reverse write stays scalar: ${JSON.stringify(rem)}`);
    assert.equal(rem.reason, "operand shape", `the refusal names its law: ${JSON.stringify(rem)}`);
    for (const opt of ["none", "speed"] as const) {
      const face = await runMain(REVERSE_WRITE, opt, true);
      // The write order descends while the read order ascends, so the
      // middle iterations read cells the earlier iterations already
      // overwrote — the interleaved order's own value. The oracle reads
      // x[0]=1, x[1]=2, ..., x[8]=3 (i = 8's read of the rewritten tail)
      // and the relay answers b.get(0) + b.get(n-1) = 7 + 3.
      assert.equal(face.code, 10, `${opt}: ${face.code}`);
      assert.equal(face.live, 0, `${opt}: leaked objects`);
    }
  });
});

describe("vec-param-legality: the reductions stay exact-order", () => {
  it("the fired f64 reduction prints the exact-order bytes, never the reassociated tree", async () => {
    // The rewrite fires on the shape; the association-order law says the
    // answer must still be the scalar left-to-right bytes. The shape
    // distinguishes: exact order reads 0.0 (1e16 + 1 rounds back), any
    // first-pair tree reads 2.0.
    const rems = remarksOf(F64_SUM).filter((m) => m.fn === "sum");
    assert.equal(rems.length, 1, `exactly one sum remark: ${JSON.stringify(rems)}`);
    assert.equal(rems[0]!.vectorized, true, `the reduction fires: ${JSON.stringify(rems)}`);
    for (const opt of ["none", "size", "speed"] as const) {
      for (const simd of [true, false]) {
        const face = await runMain(F64_SUM, opt, simd);
        assert.equal(face.code, 0, `${opt}${simd ? "" : " simd-off"}: exit relay`);
        assert.deepEqual(face.printed, ["0.0"], `${opt}${simd ? "" : " simd-off"}: the exact-order bytes, not ${JSON.stringify(face.printed)}`);
        assert.equal(face.live, 0, `${opt}${simd ? "" : " simd-off"}: leaked objects`);
      }
    }
  });

  it("the fired i32 reduction wraps exactly at every level and surface", async () => {
    // Four (INT32_MAX + 1) pairs wrap to 4 * INT32_MIN; the two -4s land
    // the sum at -8 — the printed bytes must be the oracle's at every
    // level, SIMD on and off.
    const rems = remarksOf(WRAP_SUM).filter((m) => m.fn === "sum");
    assert.equal(rems.length, 1, `exactly one sum remark: ${JSON.stringify(rems)}`);
    assert.equal(rems[0]!.vectorized, true, `the reduction fires: ${JSON.stringify(rems)}`);
    for (const opt of ["none", "size", "speed"] as const) {
      for (const simd of [true, false]) {
        const face = await runMain(WRAP_SUM, opt, simd);
        assert.deepEqual(face.printed, ["-8"], `${opt}${simd ? "" : " simd-off"}: ${JSON.stringify(face.printed)}`);
        assert.equal(face.live, 0, `${opt}${simd ? "" : " simd-off"}: leaked objects`);
      }
    }
  });
});

describe("vec-param-legality: the fired odd tail through aliased parameters", () => {
  it("nine aliased elements ride two windows and a one-element tail exactly", async () => {
    // Length 9 (a runtime snapshot): two full i32x4 windows plus the
    // one-element tail, over one object under two names. The tail's
    // predicate must keep the ninth cell exact.
    const src = `fn fill(a: Array[i32], mut b: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n {
    b.set(i, a.get(i) + 7);
    i += 1;
  }
  let mut s = 0;
  let mut k = 0;
  while k < n { s = s * 10 + b.get(k); k += 1; }
  s
}
fn main() -> i32 {
  let mut x: Array[i32] = Array.new();
  for k in 0..9 { x.push(k + 1); }
  fill(x, x)
}
`;
    const fired = remarksOf(src).filter((m) => m.fn === "fill" && m.vectorized === true);
    assert.equal(fired.length, 1, `exactly one fired fill remark: ${JSON.stringify(fired)}`);
    assert.equal(fired[0]!.shape, "map", `the param-bound zip fires as a map: ${JSON.stringify(fired)}`);
    for (const opt of ["none", "speed"] as const) {
      const face = await runMain(src, opt, true);
      // Cells 1..9 become 8..16; the relay folds them with s*10+v:
      // 8, 89, 900, 9011, 90122, 901233, 9012344, 90123455, 901234566.
      assert.equal(face.code, 901234566, `${opt}: ${face.code}`);
      assert.equal(face.live, 0, `${opt}: leaked objects`);
    }
  });
});
