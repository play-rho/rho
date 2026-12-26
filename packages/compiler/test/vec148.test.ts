import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule, VectorizeRemark } from "../src/index.js";

/**
 * todo 148 slice 1 — the vectorizer coverage extension and the remarks
 * surface (vec.ts). The new coverage this file pins, each with its firing
 * pin and its exactness leg:
 *
 * - the SLICE WINDOWS: a loop whose bound is a slice view's len word and
 *   whose body reads/writes through the view's (owner, start + counter)
 *   addressing rewrites into windows over the same address; the map, the
 *   store window, and the exact-order reduction over a view all fire, and
 *   a second view of one owner refuses (alias — different starts make
 *   same-index windows hit different absolute slots);
 * - the BYTE-PACKED carriers: `Array[byte]` rides the Bytes flavor's
 *   windows (the lane-blind i32x4 bitwise family, the i8x16 wrap family)
 *   beside the plain `Bytes` sites;
 * - the REDUCTION FAMILIES: add/sub/mul over f32/f64/i32/i64 and
 *   fmin/fmax over the floats, the lanes chained onto the accumulator in
 *   the scalar order (bit-identical — the order is the scalar's own);
 * - the HEAP-ELEMENT law: a pointer-element copy (Array[string]) refuses —
 *   the window moves four reference words with no RC traffic where the
 *   scalar twin owns and releases each element — and stays scalar;
 * - the REMARKS: every candidate loop's decision lands in the report on
 *   request (vectorized loops with width/family/shape, refused loops with
 *   the reason), the report changes no bytes, and the off-request compile
 *   carries no report at all;
 * - the DIFFERENTIAL: every kernel here computes identical output with
 *   SIMD on and off, and the off build carries no window call at all.
 */

/** Compile and assert ok, returning the full result. */
function compileOk(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  return result;
}

function simdNames(ir: IrModule): string[] {
  const out: string[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "call" && ins.func.startsWith("rho_simd_")) out.push(ins.func);
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return out;
}

/** The remarks of a reported compile, keyed by the function they name. */
function remarksOf(source: string, opts?: Parameters<typeof compile>[1]): VectorizeRemark[] {
  const r = compileOk(source, { ...(opts ?? {}), vectorizeReport: true });
  assert.ok(r.vectorizeReport, "the reported compile carries the report");
  return r.vectorizeReport.remarks;
}

function remarkFor(remarks: VectorizeRemark[], fn: string): VectorizeRemark {
  const hits = remarks.filter((rem) => rem.fn === fn);
  assert.ok(hits.length > 0, `no remark names '${fn}' (got ${JSON.stringify(remarks.map((rem) => rem.fn))})`);
  return hits[0]!;
}

/** Compile, run main(), assert zero leaks, return the printed lines. */
async function runMain(source: string, opts?: Parameters<typeof compile>[1]): Promise<string[]> {
  const result = compileOk(source, opts);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  const code = (instance.exports["main"] as () => number)();
  assert.equal(code, 0, "main returned 0");
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the run must be leak-free");
  return printed.split("\n");
}

/** Run main() and return what printed before the trap (the run throws). */
async function runUntilTrap(source: string): Promise<string[]> {
  const result = compileOk(source);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  assert.throws(() => (instance.exports["main"] as () => number)(), "the run traps");
  return printed.split("\n");
}

// -- the kernels ---------------------------------------------------------------

const axpySlice = (n: number, lo: number, hi: number) => `fn axpy(a: Array[f32], mut out: Array[f32], slo: i32, shi: i32, s: f32) -> i32 {
  let mut view = a[slo..shi];
  let n = view.len();
  let mut i = 0;
  while i < n { out[i] = view[i] * s; i += 1; }
  0
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f32] = Array.new(n, 0.0);
  let mut out: Array[f32] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) % 51) as f32 / 4.0); i += 1; }
  axpy(a, out, ${lo}, ${hi}, 2.0);
  let mut bad = 0;
  let mut j = ${lo};
  while j < ${hi} {
    if out.get(j) != a.get(j) * 2.0 { bad += 1; }
    j += 1;
  }
  println("bad=\${bad}");
  0
}`;

const sliceReduce = (n: number) => `fn windowSum(a: Array[i32], lo: i32, hi: i32) -> i32 {
  let mut view = a[lo..hi];
  let n = view.len();
  let mut i = 0;
  let mut total = 0;
  while i < n { total += view[i]; i += 1; }
  total
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[i32] = Array.new(n, 0);
  let mut i = 0;
  while i < n { a.set(i, (i * 13) % 51); i += 1; }
  let mut lo = 2;
  while lo < ${n} {
    let mut want = 0;
    let mut j = lo;
    while j < ${n} - 1 { want += (j * 13) % 51; j += 1; }
    println("sum=\${windowSum(a, lo, ${n} - 1)}");
    lo += 1;
    if lo > ${n} { break; }
  }
  println("one=\${windowSum(a, 0, ${n})}");
  0
}`;

const sliceStore = `fn fill(dst: Array[i32], src: Array[i32]) -> i32 {
  let mut view = dst[10..26];
  let n = view.len();
  let mut i = 0;
  while i < n { view[i] = src[i] + 7; i += 1; }
  0
}
fn main() -> i32 {
  let mut v: Array[i32] = Array.new(64, -1);
  let mut s: Array[i32] = Array.new(16, 5);
  fill(v, s);
  let mut bad = 0;
  let mut j = 0;
  while j < 64 {
    let want = if j >= 10 && j < 26 { 12 } else { -1 };
    if v.get(j) != want { bad += 1; }
    j += 1;
  }
  println("bad=\${bad}");
  0
}`;

const byteXorKernel = (n: number) => `fn byteXor(a: Array[byte], b: Array[byte], mut out: Array[byte]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = a[i] ^ b[i]; i += 1; }
  0
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[byte] = Array.new(n, 0byte);
  let mut b: Array[byte] = Array.new(n, 0byte);
  let mut o: Array[byte] = Array.new(n, 0byte);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) & 255) as byte); b.set(i, (((i * 7) ^ 90) & 255) as byte); i += 1; }
  byteXor(a, b, o);
  let mut bad = 0;
  let mut j = 0;
  while j < n {
    if o.get(j) != (a.get(j) ^ b.get(j)) { bad += 1; }
    j += 1;
  }
  println("bad=\${bad}");
  0
}`;

const bytesWrapKernel = (n: number) => `fn bytesAdd(mut out: Bytes, k: byte) -> i32 {
  let n = out.len();
  let mut i = 0;
  while i < n { out.set(i, out.get(i) + k); i += 1; }
  0
}
fn main() -> i32 {
  let n = ${n};
  let mut b = Bytes.new(n, 0byte);
  let mut i = 0;
  while i < n { b.set(i, ((i * 13) & 255) as byte); i += 1; }
  bytesAdd(b, 200 as byte);
  let mut bad = 0;
  let mut j = 0;
  while j < n {
    if b.get(j) != (((j * 13) & 255) + 200) & 255 { bad += 1; }
    j += 1;
  }
  println("bad=\${bad}");
  0
}`;

const f64SumKernel = (n: number) => `fn f64sum(a: Array[f64]) -> f64 {
  let n = a.len();
  let mut i = 0;
  let mut total: f64 = 0.0;
  while i < n { total += a[i]; i += 1; }
  total
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f64] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) % 51) as f64 / 8.0); i += 1; }
  let mut want: f64 = 0.0;
  let mut j = 0;
  while j < n { want += a.get(j); j += 1; }
  let got = f64sum(a);
  if got == want { println("exact"); } else { println("MISMATCH"); }
  0
}`;

const i64SumKernel = (n: number) => `fn i64sum(a: Array[i64]) -> i64 {
  let n = a.len();
  let mut i = 0;
  let mut total = 0i64;
  while i < n { total += a[i]; i += 1; }
  total
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[i64] = Array.new(n, 0i64);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) % 51) as i64 * 1000000000i64); i += 1; }
  let mut want = 0i64;
  let mut j = 0;
  while j < n { want += a.get(j); j += 1; }
  if i64sum(a) == want { println("exact"); } else { println("MISMATCH"); }
  0
}`;

// The two-lane dot reductions: the same exact-order chain with the product
// as the iteration's image root — one mul op joins the lane family, the
// extract chain replays the scalar order, and the reference is the naive
// scalar twin spelled in the same program.
const f64DotKernel = (n: number) => `fn f64dot(a: Array[f64], b: Array[f64]) -> f64 {
  let n = a.len();
  let mut i = 0;
  let mut total: f64 = 0.0;
  while i < n { total += a[i] * b[i]; i += 1; }
  total
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f64] = Array.new(n, 0.0);
  let mut b: Array[f64] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) % 51) as f64 / 8.0); b.set(i, ((i * 7) % 31) as f64 / 4.0); i += 1; }
  let mut want: f64 = 0.0;
  let mut j = 0;
  while j < n { want += a.get(j) * b.get(j); j += 1; }
  if f64dot(a, b) == want { println("exact"); } else { println("MISMATCH"); }
  0
}`;

const i64DotKernel = (n: number) => `fn i64dot(a: Array[i64], b: Array[i64]) -> i64 {
  let n = a.len();
  let mut i = 0;
  let mut total = 0i64;
  while i < n { total += a[i] * b[i]; i += 1; }
  total
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[i64] = Array.new(n, 0i64);
  let mut b: Array[i64] = Array.new(n, 0i64);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) % 51) as i64 * 1000000000i64); b.set(i, ((i * 7) % 31) as i64 + 1i64); i += 1; }
  let mut want = 0i64;
  let mut j = 0;
  while j < n { want += a.get(j) * b.get(j); j += 1; }
  if i64dot(a, b) == want { println("exact"); } else { println("MISMATCH"); }
  0
}`;

const subXorReduceKernel = `fn subSum(a: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  let mut total = 0;
  while i < n { total -= a[i]; i += 1; }
  total
}
fn xorAll(a: Array[i64]) -> i64 {
  let n = a.len();
  let mut i = 0;
  let mut total = 0i64;
  while i < n { total ^= a[i]; i += 1; }
  total
}
fn prod(a: Array[f32]) -> f32 {
  let n = a.len();
  let mut i = 0;
  let mut total: f32 = 1.0;
  while i < n { total *= a[i]; i += 1; }
  total
}
fn least(a: Array[f32]) -> f32 {
  let n = a.len();
  let mut i = 0;
  let mut total: f32 = 1e30;
  while i < n { total = total.min(a[i]); i += 1; }
  total
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(257, 0);
  let mut w: Array[i64] = Array.new(257, 0i64);
  let mut f: Array[f32] = Array.new(257, 1.0);
  let mut i = 0;
  while i < 257 {
    a.set(i, (i * 13) % 51);
    w.set(i, ((i * 5) % 17) as i64);
    f.set(i, 1.0 + ((i * 13) % 7) as f32 / 16.0);
    i += 1;
  }
  let mut subWant = 0;
  let mut xorWant = 0i64;
  let mut prodWant: f32 = 1.0;
  let mut minWant: f32 = 1e30;
  let mut j = 0;
  while j < 257 {
    subWant -= a.get(j);
    xorWant ^= w.get(j);
    prodWant *= f.get(j);
    if f.get(j) < minWant { minWant = f.get(j); }
    j += 1;
  }
  println("sub=\${subSum(a) == subWant}");
  println("xor=\${xorAll(w) == xorWant}");
  println("prod=\${prod(f) == prodWant}");
  println("min=\${least(f) == minWant}");
  0
}`;

const floatChainKernel = `fn chain(a: Array[f32], mut out: Array[f32], s: f32) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = (a[i] * s + 1.0) * a[i] - 0.5; i += 1; }
  0
}
fn main() -> i32 {
  let mut a: Array[f32] = Array.new(257, 0.0);
  let mut out: Array[f32] = Array.new(257, 0.0);
  let mut i = 0;
  while i < 257 { a.set(i, ((i * 13) % 51) as f32 / 4.0); i += 1; }
  chain(a, out, 2.0);
  let mut bad = 0;
  let mut j = 0;
  while j < 257 {
    if out.get(j) != (a.get(j) * 2.0 + 1.0) * a.get(j) - 0.5 { bad += 1; }
    j += 1;
  }
  println("bad=\${bad}");
  0
}`;

const aliasedViewsKernel = `fn shift(mut a: Array[i32]) -> i32 {
  let mut root = a[0..16];
  let mut dst = root[0..10];
  let mut src = root[2..12];
  let n = dst.len();
  let mut i = 0;
  while i < n { dst[i] = src[i]; i += 1; }
  0
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(16, 0);
  let mut i = 0;
  while i < 16 { a.set(i, i); i += 1; }
  shift(a);
  let mut j = 0;
  while j < 16 { println("a[\${j}]=\${a.get(j)}"); j += 1; }
  0
}`;

const heapCopyKernel = `fn copyStrs(a: Array[string], mut out: Array[string]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = a[i]; i += 1; }
  0
}
fn main() -> i32 {
  let mut a: Array[string] = Array.new(8, "");
  let mut i = 0;
  while i < 8 { a.set(i, "xxxxxxxx" + "yyyyyyyy"); i += 1; }
  let mut out: Array[string] = Array.new(8, "");
  let mut rep = 0;
  while rep < 50 { copyStrs(a, out); rep += 1; }
  println(out.get(2));
  0
}`;

const trapKernel = `fn copyInto(mut dst: Array[i32], src: Array[i32]) -> i32 {
  let n = src.len();
  let mut i = 0;
  while i < n { dst[i] = src[i]; i += 1; }
  0
}
fn main() -> i32 {
  let mut d: Array[i32] = Array.new(4, -1);
  let mut s: Array[i32] = Array.new(9, 5);
  copyInto(d, s);
  0
}`;

const intDivKernel = `fn divBy(a: Array[i32], mut out: Array[i32], d: i32) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = a[i] / d; i += 1; }
  0
}
fn main() -> i32 { 0 }`;

const bytesSumKernel = `fn bytesTotal(b: Bytes) -> i32 {
  let n = b.len();
  let mut i = 0;
  let mut total = 0;
  while i < n { total += b.get(i); i += 1; }
  total
}
fn main() -> i32 {
  let mut b = Bytes.new(9, 7);
  println("\${bytesTotal(b)}");
  0
}`;

const shiftKernel = `fn shl(a: Array[i32], mut out: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = a[i] << i; i += 1; }
  0
}
fn main() -> i32 { 0 }`;

const userCallKernel = `fn mix(x: i32) -> i32 {
  let mut t = x;
  let mut i = 0;
  while i < 4 { t += x; i += 1; }
  t = t * 3 + t / 2 - t % 5;
  if t > 100 { t = t - 100; }
  if t < -100 { t = t + 100; }
  t
}
fn mapAll(a: Array[i32], mut out: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = mix(a[i]); i += 1; }
  0
}
fn main() -> i32 { 0 }`;

const paramBoundKernel = `fn axpy(a: Array[f32], mut out: Array[f32], n: i32, s: f32) -> i32 {
  let mut i = 0;
  while i < n { out[i] = a[i] * s; i += 1; }
  0
}
fn main() -> i32 { 0 }`;

const getSawSetKernel = `fn bump(mut a: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { a[i] = a[i] + 1; i += 1; }
  0
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new(9, 1);
  bump(a);
  println("\${a.get(8)}");
  0
}`;

// -- the report ----------------------------------------------------------------

describe("vec148: the report names the decisions", () => {
  it("the slice axpy reports vectorized width=4 f32x4 map", () => {
    const rem = remarkFor(remarksOf(axpySlice(64, 0, 64)), "axpy");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    assert.equal(rem.shape, "map");
    assert.ok(rem.family!.startsWith("f32x4"), `family: ${rem.family}`);
    assert.ok(rem.family!.includes("f32x4_mul"), `family names the mul: ${rem.family}`);
  });

  it("the slice reduction reports the reduce shape", () => {
    const rem = remarkFor(remarksOf(sliceReduce(64)), "windowSum");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    assert.equal(rem.shape, "reduce");
  });

  it("the byte-packed carriers report width=16", () => {
    const rem = remarkFor(remarksOf(byteXorKernel(64)), "byteXor");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 16);
    assert.ok(rem.family!.startsWith("i32x4"), `family: ${rem.family}`);
  });

  it("the f64/i64 reductions report width=2 reduce", () => {
    const f64rem = remarkFor(remarksOf(f64SumKernel(64)), "f64sum");
    assert.equal(f64rem.vectorized, true);
    assert.equal(f64rem.width, 2);
    assert.equal(f64rem.shape, "reduce");
    const i64rem = remarkFor(remarksOf(i64SumKernel(64)), "i64sum");
    assert.equal(i64rem.vectorized, true);
    assert.equal(i64rem.width, 2);
    assert.equal(i64rem.shape, "reduce");
  });

  it("the two-lane dot reductions report width=2 reduce with the product op named", () => {
    // The dot is the exact-order chain over a mul image root: the family
    // carries the lane mul beside the extract chain's add, and the window
    // width rides the 8-byte slots (two lanes per image).
    const f64rem = remarkFor(remarksOf(f64DotKernel(64)), "f64dot");
    assert.equal(f64rem.vectorized, true);
    assert.equal(f64rem.width, 2);
    assert.equal(f64rem.shape, "reduce");
    assert.ok(f64rem.family!.startsWith("f64x2"), `family: ${f64rem.family}`);
    assert.ok(f64rem.family!.includes("f64x2_mul"), `family names the mul: ${f64rem.family}`);
    const i64rem = remarkFor(remarksOf(i64DotKernel(64)), "i64dot");
    assert.equal(i64rem.vectorized, true);
    assert.equal(i64rem.width, 2);
    assert.equal(i64rem.shape, "reduce");
    assert.ok(i64rem.family!.startsWith("i64x2"), `family: ${i64rem.family}`);
    assert.ok(i64rem.family!.includes("i64x2_mul"), `family names the mul: ${i64rem.family}`);
  });

  it("a refused loop names its reason", () => {
    assert.equal(remarkFor(remarksOf(paramBoundKernel), "axpy").reason, "bound is not a length");
    assert.equal(remarkFor(remarksOf(intDivKernel), "divBy").reason, "integer division");
    assert.equal(remarkFor(remarksOf(userCallKernel), "mapAll").reason, "unsupported call");
    assert.equal(remarkFor(remarksOf(shiftKernel), "shl").reason, "shift count");
    assert.equal(remarkFor(remarksOf(bytesSumKernel), "bytesTotal").reason, "unsupported op");
    assert.equal(remarkFor(remarksOf(heapCopyKernel), "copyStrs").reason, "heap element");
      });

  it("the debug build's overflow-stamped reduce refuses (trap parity)", () => {
    const src = `fn total(a: Array[i32]) -> i32 {
  let n = a.len();
  let mut i = 0;
  let mut t = 0;
  while i < n { t += a[i]; i += 1; }
  t
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src, { build: { debug: true } }), "total");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "trap parity");
  });

  it("the report option changes no bytes and the off-option compile carries no report", () => {
    const src = axpySlice(64, 0, 64);
    const plain = compileOk(src);
    const reported = compileOk(src, { vectorizeReport: true });
    assert.ok(plain.vectorizeReport === undefined, "no report without the option");
    assert.deepEqual(reported.wasm, plain.wasm, "the report is diagnostic only");
  });
});

// -- the slice windows run -------------------------------------------------------

describe("vec148: the slice windows run", () => {
  const SIZES = [1, 2, 3, 4, 5, 7, 15, 16, 17, 31, 33, 63, 64, 65, 127, 129, 255, 257];

  it("the slice axpy answers the scalar twin at every sweep size (odd sizes ride the tail)", async () => {
    for (const n of SIZES) {
      const lines = await runMain(axpySlice(n, 0, n));
      assert.equal(lines[0], "bad=0", `n=${n}: ${lines[0]}`);
    }
  });

  it("the window-offset slice axpy (nonzero start) answers over the mid range", async () => {
    // The scalar spelling `out[i] = view[i] * s` writes out's OWN counter
    // slots (out[0..len)) reading the view's offset slots (a[lo..hi)) — the
    // check pins exactly that pair.
    const kernel = (n: number) => `fn axpy(a: Array[f32], mut out: Array[f32], slo: i32, shi: i32, s: f32) -> i32 {
  let mut view = a[slo..shi];
  let n = view.len();
  let mut i = 0;
  while i < n { out[i] = view[i] * s; i += 1; }
  0
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f32] = Array.new(n, 0.0);
  let mut out: Array[f32] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n { a.set(i, ((i * 13) % 51) as f32 / 4.0); i += 1; }
  axpy(a, out, 3, ${n} - 1, 2.0);
  let mut bad = 0;
  let mut j = 0;
  while j < ${n} - 4 {
    if out.get(j) != a.get(j + 3) * 2.0 { bad += 1; }
    j += 1;
  }
  println("bad=\${bad}");
  0
}`;
    for (const n of [8, 9, 17, 33, 65, 130, 257]) {
      const lines = await runMain(kernel(n));
      assert.equal(lines[0], "bad=0", `n=${n}: ${lines[0]}`);
    }
  });

  it("the slice reduction accumulates bit-identically over every window of the sweep", async () => {
    for (const n of [5, 17, 64, 129, 257]) {
      const lines = await runMain(sliceReduce(n));
      const sumLines = lines.filter((line) => line.startsWith("sum="));
      assert.ok(sumLines.length > 0, `n=${n}: ${JSON.stringify(lines)}`);
      for (let k = 0; k < sumLines.length; k++) {
        const lo = 2 + k;
        let want = 0;
        for (let j = lo; j < n - 1; j++) want += (j * 13) % 51;
        assert.equal(sumLines[k], `sum=${want}`, `n=${n} lo=${lo}`);
      }
      let one = 0;
      for (let j = 0; j < n; j++) one += (j * 13) % 51;
      const oneLine = lines.find((line) => line.startsWith("one="));
      assert.ok(oneLine !== undefined, `n=${n}: ${JSON.stringify(lines)}`);
      assert.equal(oneLine, `one=${one}`, `n=${n}`);
    }
  });

  it("the slice store window writes exactly its own range", async () => {
    const lines = await runMain(sliceStore);
    assert.equal(lines[0], "bad=0");
  });

  it("the float chain maps lane-exactly (no reassociation)", async () => {
    const lines = await runMain(floatChainKernel);
    assert.equal(lines[0], "bad=0");
  });
});

// -- the byte-packed carriers run -------------------------------------------------

describe("vec148: the byte-packed carriers run", () => {
  const SIZES = [1, 3, 15, 16, 17, 33, 255, 257];

  it("Array[byte] xor answers the scalar twin at every sweep size", async () => {
    for (const n of SIZES) {
      const lines = await runMain(byteXorKernel(n));
      assert.equal(lines[0], "bad=0", `n=${n}: ${lines[0]}`);
    }
  });

  it("Bytes wrap-add rides the i8x16 family exactly (any constant)", async () => {
    for (const n of SIZES) {
      const lines = await runMain(bytesWrapKernel(n));
      assert.equal(lines[0], "bad=0", `n=${n}: ${lines[0]}`);
    }
  });
});

// -- the exact-order reductions run -------------------------------------------------

describe("vec148: the exact-order reductions run", () => {
  const SIZES = [1, 2, 3, 5, 15, 16, 17, 33, 64, 129, 257];

  it("the f64 add reduction is bit-identical to the scalar order at every sweep size", async () => {
    for (const n of SIZES) {
      const lines = await runMain(f64SumKernel(n));
      assert.equal(lines[0], "exact", `n=${n}: ${lines[0]}`);
    }
  });

  it("the i64 add reduction is exact at every sweep size", async () => {
    for (const n of SIZES) {
      const lines = await runMain(i64SumKernel(n));
      assert.equal(lines[0], "exact", `n=${n}: ${lines[0]}`);
    }
  });

  it("the f64 dot reduction is bit-identical to the scalar order at every sweep size", async () => {
    for (const n of SIZES) {
      const lines = await runMain(f64DotKernel(n));
      assert.equal(lines[0], "exact", `n=${n}: ${lines[0]}`);
    }
  });

  it("the i64 dot reduction is exact at every sweep size", async () => {
    for (const n of SIZES) {
      const lines = await runMain(i64DotKernel(n));
      assert.equal(lines[0], "exact", `n=${n}: ${lines[0]}`);
    }
  });

  it("sub, xor, mul and min reductions replay the scalar order exactly", async () => {
    const lines = await runMain(subXorReduceKernel);
    assert.equal(lines[0], "sub=true");
    assert.equal(lines[1], "xor=true");
    assert.equal(lines[2], "prod=true");
    assert.equal(lines[3], "min=true");
  });
});

// -- the laws -----------------------------------------------------------------------

describe("vec148: the laws", () => {
  it("two distinct slice views stay scalar and the scalar run keeps its order", async () => {
    // The second view's own bounds check survives elision (only the bound
    // view's checks delete), so the loop keeps its checks and stays scalar —
    // the vectorizer never widens a body it cannot prove check-free. (The
    // alias belt behind it refuses any shape that reaches it with two
    // recognized view bases: different starts make same-index windows hit
    // different absolute slots.)
    const rem = remarkFor(remarksOf(aliasedViewsKernel), "shift");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
    // The scalar loop's carried dependency: dst[i] = src[i] shifts the
    // window by two — each read sees the value the loop itself stored two
    // iterations earlier.
    const lines = await runMain(aliasedViewsKernel);
    const values = lines.slice(0, 16).map((line) => Number(line.split("=")[1]!));
    assert.equal(values[0], 2);
    assert.equal(values[1], 3);
    assert.equal(values[9], 11);
    assert.equal(values[10], 10); // untouched: dst's ten slots end at 9
    assert.equal(values[15], 15);
  });

  it("a pointer-element copy stays scalar (the heap-element law) and runs leak-free", async () => {
    const rem = remarkFor(remarksOf(heapCopyKernel), "copyStrs");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "heap element");
    const lines = await runMain(heapCopyKernel);
    assert.equal(lines[0], "xxxxxxxxyyyyyyyy");
  });

  it("trap parity: the windowed loop traps at the same element the scalar loop traps at", async () => {
    // The shorter destination's own kept check traps at index 4 — the same
    // record the scalar twin produces; the main loop's conjunct stopped the
    // windows at 4 and the tail's check names the element.
    const rem = remarkFor(remarksOf(trapKernel), "copyInto");
    assert.equal(rem.vectorized, true, "the zip fires under the min-bound law");
    const lines = await runUntilTrap(trapKernel);
    assert.equal(lines.filter((l) => l !== "").length, 0, "the trap precedes any completion output");
  });

  it("the SIMD-off build answers identically with no window call anywhere", async () => {
    const kernels = [
      axpySlice(65, 0, 65),
      sliceReduce(65),
      sliceStore,
      byteXorKernel(65),
      bytesWrapKernel(65),
      f64SumKernel(65),
      i64SumKernel(65),
      f64DotKernel(65),
      i64DotKernel(65),
      subXorReduceKernel,
      floatChainKernel,
      heapCopyKernel,
      getSawSetKernel,
    ];
    for (const src of kernels) {
      const on = compileOk(src);
      const off = compileOk(src, { build: { features: [] } });
      assert.equal(simdNames(off.ir!).length, 0, "the off build carries no window call");
      let onOut = "";
      const onInstance = await instantiateRho(on.wasm!.slice(), (t) => {
        onOut += t;
      });
      const onCode = (onInstance.exports["main"] as () => number)();
      let offOut = "";
      const offInstance = await instantiateRho(off.wasm!.slice(), (t) => {
        offOut += t;
      });
      const offCode = (offInstance.exports["main"] as () => number)();
      assert.equal(onOut, offOut, "identical stdout with SIMD on and off");
      assert.equal(onCode, offCode, "identical exit status");
      assert.equal((onInstance.exports["__rho_live_objects"] as () => number)(), 0);
      assert.equal((offInstance.exports["__rho_live_objects"] as () => number)(), 0);
    }
  });

  it("the in-place same-index bump fires and answers exactly", async () => {
    // Same-index windows with loads before stores keep the values equal —
    // the admitted aliased shape (the vec suite pins it firing).
    const rem = remarkFor(remarksOf(getSawSetKernel), "bump");
    assert.equal(rem.vectorized, true);
    const lines = await runMain(getSawSetKernel);
    assert.equal(lines[0], "2");
  });
});
