import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule, VectorizeRemark } from "../src/index.js";

/**
 * The offset windows (the perfwin lane's rank-2 lever, evidence
 * `lab/results/kernels.json`'s gemm no-go): an access may index
 * `base + counter` where the base is loop-invariant on the widened loop —
 * a non-negative constant, or a non-heap i32 local nothing under the loop
 * subtree writes — instead of exactly the counter. That is the i-k-j gemm
 * inner walk (`out[oBase + j] += v * b[bBase + j]`), which the exact-index
 * law refused and which read 0.99x SIMD on/off.
 *
 * The laws pinned here, beside every firing pin:
 * - the offset range law: an offset receiver always takes its own widened
 *   min-bound conjunct (`i + step <= len(Y) - base`, gated by
 *   `base >= 0` for a runtime base) — a build proof or a stretch guard's
 *   discharge (`len(Y) >= end`) never covers `base + i + step`;
 * - the alignment law: every (write, read) pair whose window phases are
 *   not provably the same value takes one runtime conjunct
 *   `(baseWrite - baseRead) mod step == 0`; aligned phases replay the
 *   scalar's element chain exactly — aliased receivers included, which the
 *   aliasing pin exercises by passing one array as both `out` and `b` —
 *   and a provably misaligned constant pair refuses (`offset alignment`);
 * - the parameter bound: a plain stable local bounds the trip only when
 *   every site carries an offset base; an exact-index site keeps the old
 *   refusal (`bound is not a length`);
 * - the stretch guards, widened: dimension checks (`m < 0`, `k == 0`) and
 *   product-form length checks (`a.len() < m * k`) admit the scanned
 *   stretch with their exit arms skipped and prove nothing; a condition
 *   naming the bound of a length-bound loop must still be a discharge;
 * - trap parity and the two-arm bit-identity law: every admitted shape
 *   prints the same bytes with SIMD on and off — including the sizes and
 *   dimension triples whose runtime alignment fails and whose tails trap —
 *   and the off-tier build of a refused shape stays byte-identical to the
 *   `features: []` control.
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

function remarksOf(source: string, opts?: Parameters<typeof compile>[1]): VectorizeRemark[] {
  const r = compileOk(source, { vectorizeReport: true, ...opts });
  return r.vectorizeReport?.remarks ?? [];
}

function remarkFor(remarks: VectorizeRemark[], fn: string): VectorizeRemark {
  const found = remarks.filter((m) => m.fn === fn);
  assert.ok(found.length > 0, `no remark for ${fn}: ${JSON.stringify(remarks)}`);
  return found[0]!;
}

/** Count of len calls in one function's body (the reads a min-bound
 * prelude adds on top of the source's own). */
function lenCallsInFn(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "call" && /^rho_(array|bytes)_len(_unchecked)?(_b)?$/.test(ins.func)) n += 1;
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  const f = ir.funcs.find((fn) => fn.name === fnName);
  if (f !== undefined) walk(f.body);
  return n;
}

/** Every `and` binop in one function (the conjunct chain's glue). */
function andsInFn(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "binop" && ins.op === "and" && ins.wasm === "i32") n += 1;
      else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  const f = ir.funcs.find((fn) => fn.name === fnName);
  if (f !== undefined) walk(f.body);
  return n;
}

/** Compile, run main(), assert zero leaks, return the printed bytes. */
async function runMain(source: string, opts?: Parameters<typeof compile>[1]): Promise<string> {
  const result = compileOk(source, opts);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the run must be leak-free");
  return printed;
}

/** Run main() and return its printed bytes plus the trap, if any. */
async function runMainRaw(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compileOk(source, opts);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  let trap: string | undefined;
  try {
    (instance.exports["main"] as () => void)();
  } catch (err) {
    trap = err instanceof Error ? err.message : String(err);
  }
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { printed, trap, live };
}

// -- the firing pins -----------------------------------------------------------

describe("vec-offset: the offset windows fire", () => {
  /** The offset axpy: every site rides one loop-invariant base local; the
   * bound is a length read of a dedicated provider array (the arrays carry
   * `n + OFF` cells and the walk covers `[OFF, OFF + n)`). */
  const axpyOff = `fn axpyOff(mut out: Array[f64], a: Array[f64], y: Array[f64], c: Array[f64]) -> bool {
  let n = c.len();
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = 1.25 * a[b0 + j] + y[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;

  it("the f64 offset axpy fires: width 2, one base, no alignment guard", () => {
    const rem = remarkFor(remarksOf(axpyOff), "axpyOff");
    assert.equal(rem.vectorized, true, `the offset loop fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 2);
    assert.ok(rem.family!.startsWith("f64x2"), `family: ${rem.family}`);
    assert.ok(rem.family!.includes("f64x2_mul"), `family names the mul: ${rem.family}`);
    // Three offset receivers (out, a, y) — each takes its own widened
    // conjunct, so the prelude carries three len reads beside the source's
    // own. The base is the constant 8 (the const chase folds it), so each
    // conjunct is an `le` plus the chain `and` — no runtime `ok` term.
    const r = compileOk(axpyOff);
    assert.equal(lenCallsInFn(r.ir!, "axpyOff"), 4, "three prelude len reads beside the bound provider's own");
    assert.equal(andsInFn(r.ir!, "axpyOff"), 3, "three widened conjuncts, one chain and each");
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("the f32 twin fires at width 4", () => {
    const src = `fn axpyOff(mut out: Array[f32], a: Array[f32], y: Array[f32], c: Array[f32]) -> bool {
  let n = c.len();
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = 1.5 * a[b0 + j] + y[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "axpyOff");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    assert.ok(rem.family!.startsWith("f32x4"), `family: ${rem.family}`);
  });

  it("the i32 twin fires at width 4", () => {
    const src = `fn addOff(mut out: Array[i32], a: Array[i32], b: Array[i32], c: Array[i32]) -> bool {
  let n = c.len();
  let b0 = 4;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] + b[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "addOff");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    assert.ok(rem.family!.startsWith("i32x4"), `family: ${rem.family}`);
  });

  it("the byte-packed twin fires at width 16", () => {
    const src = `fn xorOff(mut out: Array[byte], a: Array[byte], b: Array[byte], c: Array[byte]) -> bool {
  let n = c.len();
  let b0 = 16;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] ^ b[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "xorOff");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 16);
    assert.ok(rem.family!.startsWith("i32x4"), `family: ${rem.family}`);
  });

  it("the offset reduction fires (the exact-order chain over an offset load)", () => {
    const src = `fn dotOff(a: Array[f64], y: Array[f64], c: Array[f64]) -> f64 {
  let n = c.len();
  let b0 = 8;
  let mut total: f64 = 0.0;
  let mut j = 0;
  while j < n {
    total += a[b0 + j] * y[b0 + j];
    j += 1;
  }
  total
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "dotOff");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 2);
    assert.equal(rem.shape, "reduce");
  });

  it("statically aligned constant bases fire with no alignment conjunct", () => {
    // The only pair's bases are constants 8 apart — (8 - 0) mod 4 == 0
    // folds statically, so the main condition carries no alignment term
    // beyond the receivers' own range conjuncts.
    const src = `fn copyOff(mut out: Array[f32], a: Array[f32], c: Array[f32]) -> bool {
  let n = c.len();
  let mut j = 0;
  while j < n {
    out[j] = a[8 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "copyOff");
    assert.equal(rem.vectorized, true, `the aligned const pair fires: ${JSON.stringify(rem)}`);
    const r = compileOk(src);
    // Two receivers (out exact, a offset by the constant 8 — no runtime
    // `ok` term): one plain conjunct (1 and) plus one widened conjunct
    // (1 and).
    assert.equal(andsInFn(r.ir!, "copyOff"), 2, "one plain and one widened conjunct");
  });

  it("the parameter bound fires when every site carries an offset base", () => {
    // `a.len() - 8` is a binop bound — not a length — but every site rides
    // the base, so the bound is only the trip count.
    const src = `fn scaleOff(mut out: Array[f32], a: Array[f32]) -> bool {
  let n = a.len() - 8;
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] * 2.0;
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "scaleOff");
    assert.equal(rem.vectorized, true, `the binop-bound offset loop fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
  });

  it("a guard's discharge never covers an offset receiver", () => {
    // The wrapper's guards prove `len(Y) >= end` for y and out — an offset
    // receiver needs `base + i + step <= len(Y)`, so both keep their
    // widened conjuncts and no discharge counts.
    const src = `fn axpyChecked(mut out: Array[f64], a: Array[f64], y: Array[f64], c: Array[f64]) -> bool {
  let n = c.len();
  if y.len() != n {
    return false;
  }
  if out.len() < n {
    return false;
  }
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = 1.25 * a[b0 + j] + y[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "axpyChecked");
    assert.equal(rem.vectorized, true, `the guarded offset wrapper fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.guardsDischarged, undefined, "no discharge covers an offset receiver");
    const r = compileOk(src);
    // The guards' own three reads stay; the prelude adds three (one per
    // offset receiver); each conjunct is an le plus the chain and.
    assert.equal(lenCallsInFn(r.ir!, "axpyChecked"), 6, "three source reads plus three prelude reads");
    assert.equal(andsInFn(r.ir!, "axpyChecked"), 3, "three widened conjuncts, no plain one, no discharge");
    assert.ok(simdNames(r.ir!).length > 0);
  });
});

// -- the refusals name the law -------------------------------------------------

describe("vec-offset: the refusals name the law", () => {
  const wrapped = (body: string): string => `fn probe(mut out: Array[f64], a: Array[f64], y: Array[f64], c: Array[f64]) -> bool {
  let n = c.len();
  let mut b0 = 8;
  let mut j = 0;
  while j < n {
${body}
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;

  it("a base written in the loop refuses", () => {
    const src = wrapped("    out[b0 + j] = a[b0 + j] + y[b0 + j];\n    b0 = b0 + 1;");
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "offset base is not invariant");
    assert.equal(simdNames(compileOk(src).ir!).length, 0);
  });

  it("a counter multiple is not an offset (no second induction)", () => {
    const src = wrapped("    out[j] = a[j * 2] + y[j];");
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "access index is not the counter");
  });

  it("a counter sum is not an offset", () => {
    const src = wrapped("    out[j] = a[j + j] + y[j];");
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "access index is not the counter");
  });

  it("a shifted index is not an offset (the subtraction spelling)", () => {
    // The substrate's offset law reads `j - 1` as the counter over a
    // negative constant base — the same shape as `b0 + j` with b0 = -1 —
    // so the refusal names the negative offset, not the index form. The
    // `access index is not the counter` row keeps its own spellings above
    // (the multiple, the counter sum).
    const src = wrapped("    out[j] = a[j - 1] + y[j];");
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "negative constant offset");
  });

  it("a negative constant base refuses", () => {
    const src = `fn probe(mut out: Array[f64], a: Array[f64], y: Array[f64], c: Array[f64]) -> bool {
  let n = c.len();
  let b0 = 0 - 4;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] + y[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "negative constant offset");
  });

  it("one receiver with two bases fires over the forward window distance", async () => {
    // The legacy offset law refused a second base on one receiver
    // (`offset mismatch`). The substrate's range law carries one conjunct
    // per (receiver, base) pair and the dependence law aligns a store-load
    // pair whose distance is a window-step multiple with one runtime
    // conjunct: the read at b1 + j sees the value the write at b0 + (j+4)
    // stores — a window two steps ahead — so every read answers the
    // pre-loop value exactly as the scalar order does. The runtime twin
    // pins it: out starts all 7.0, a is all 1.0, six iterations write
    // out[8..14] = 8.0, and the reads at out[12+j] during the loop all see
    // the untouched 7.0 — the checksum reads 8, 8, 8.
    const src = `fn probe(mut out: Array[f64], a: Array[f64], c: Array[f64]) -> i32 {
  let n = c.len();
  let b0 = 8;
  let b1 = 12;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] + out[b1 + j];
    j += 1;
  }
  out.get(8) as i32 * 100 + out.get(9) as i32 * 10 + out.get(12) as i32
}
fn main() -> i32 {
  let n = 6;
  let mut out: Array[f64] = Array.new(32, 7.0);
  let a: Array[f64] = Array.new(32, 1.0);
  let c: Array[f64] = Array.new(n, 0.0);
  println("\${probe(out, a, c)}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, true, `the two-base window fires: ${JSON.stringify(rem)}`);
    const result = compileOk(src);
    let printed = "";
    const instance = await instantiateRho(result.wasm!.slice(), (t) => {
      printed += t;
    });
    (instance.exports["main"] as () => void)();
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "the run must be leak-free");
    assert.equal(printed, "888\n", "the fired window answers the scalar order's bytes");
  });

  it("a provably misaligned constant pair refuses", () => {
    const src = `fn probe(mut out: Array[f64], a: Array[f64], c: Array[f64]) -> bool {
  let n = c.len();
  let mut j = 0;
  while j < n {
    out[j] = a[1 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "offset alignment");
    assert.equal(simdNames(compileOk(src).ir!).length, 0);
  });

  it("a misaligned pair one step apart refuses at the byte width too", () => {
    const src = `fn probe(mut out: Array[byte], a: Array[byte], c: Array[byte]) -> bool {
  let n = c.len();
  let mut j = 0;
  while j < n {
    out[j] = a[15 + j];
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "offset alignment");
  });

  it("a parameter bound with an exact-index site fires under the min-bound conjuncts", () => {
    // The bound is only a trip count: each receiver's window range comes
    // from its own widened conjunct (`j + 2 <= len(Y)`), read once in the
    // prelude and ANDed into the main condition; the tail keeps the
    // original checked loop.
    const src = `fn probe(mut out: Array[f64], a: Array[f64], n: i32) -> bool {
  let mut j = 0;
  while j < n {
    out[j] = a[j] + 1.0;
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "probe");
    assert.equal(rem.vectorized, true, `the parameter-bound exact loop fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 2);
    const r = compileOk(src);
    // Two receivers (out, a): four len reads — the prelude's min-length
    // decision chain reads each receiver once and the main condition's
    // widened conjunct arms read each receiver again — and three `and`s:
    // one joining the decision chain, the two widened conjuncts.
    assert.equal(lenCallsInFn(r.ir!, "probe"), 4, "the decision chain and the conjunct arms each read every receiver");
    assert.equal(andsInFn(r.ir!, "probe"), 3, "the decision chain's join plus the two widened conjuncts");
    assert.ok(simdNames(r.ir!).length > 0);
  });
});

// -- exactness: the admitted shapes answer their scalar twins ------------------

describe("vec-offset: the admitted windows stay exact", () => {
  /** The offset axpy over one width family, driven over the odd sizes
   * (every one exercises the scalar tail) and a big size. The arrays carry
   * `n + OFF` cells and the walk covers `[OFF, OFF + n)`; the checksum sums
   * the window the walk wrote. */
  const sweepOf = (ty: "f64" | "f32" | "i32", zero: string, av: string, bv: string, ret: string): string =>
    `fn addOff(mut out: Array[${ty}], a: Array[${ty}], b: Array[${ty}], c: Array[${ty}]) -> bool {
  let n = c.len();
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] + b[b0 + j];
    j += 1;
  }
  true
}
fn driver(n: i32) -> i32 {
  let a: Array[${ty}] = Array.new(n + 8, ${av});
  let b: Array[${ty}] = Array.new(n + 8, ${bv});
  let mut out: Array[${ty}] = Array.new(n + 8, ${zero});
  let c: Array[${ty}] = Array.new(n, ${zero});
  if !addOff(out, a, b, c) {
    return -1;
  }
  let mut acc: ${ty} = ${zero};
  let mut i = 0;
  while i < n {
    acc += out[8 + i];
    i += 1;
  }
  ${ret}
}
fn main() -> i32 {
  let mut total: i32 = 0;
  let mut n = 1;
  while n <= 40 {
    total += driver(n);
    n += 1;
  }
  println("\${total} \${driver(1000)} \${driver(1)} \${driver(2)}");
  0
}`;

  it("the f64 offset axpy answers the scalar twin for every size 1..40 and a big size", async () => {
    let want = 0;
    for (let n = 1; n <= 40; n++) want += Math.floor((7 * n) / 2);
    const printed = await runMain(sweepOf("f64", "0.0", "1.5", "2.0", "acc as i32"));
    assert.equal(printed, `${want} 3500 3 7\n`);
  });

  it("the f32 offset axpy answers the scalar twin for every size 1..40 and a big size", async () => {
    let want = 0;
    for (let n = 1; n <= 40; n++) want += Math.floor((7 * n) / 2);
    const printed = await runMain(sweepOf("f32", "0.0", "1.5", "2.0", "acc as i32"));
    assert.equal(printed, `${want} 3500 3 7\n`);
  });

  it("the i32 offset axpy answers the scalar twin for every size 1..40 and a big size", async () => {
    let want = 0;
    for (let n = 1; n <= 40; n++) want += 7 * n;
    const printed = await runMain(sweepOf("i32", "0", "3", "4", "acc"));
    assert.equal(printed, `${want} 7000 7 14\n`);
  });

  it("the byte offset xor answers the scalar twin for every size 1..40 and a big size", async () => {
    // 3 ^ 5 == 6 per cell.
    let want = 0;
    for (let n = 1; n <= 40; n++) want += 6 * n;
    const src = `fn xorOff(mut out: Array[byte], a: Array[byte], b: Array[byte], c: Array[byte]) -> bool {
  let n = c.len();
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] ^ b[b0 + j];
    j += 1;
  }
  true
}
fn driver(n: i32) -> i32 {
  let a: Array[byte] = Array.new(n + 8, 3byte);
  let b: Array[byte] = Array.new(n + 8, 5byte);
  let mut out: Array[byte] = Array.new(n + 8, 0byte);
  let c: Array[byte] = Array.new(n, 0byte);
  if !xorOff(out, a, b, c) {
    return -1;
  }
  let mut acc: i32 = 0;
  let mut i = 0;
  while i < n {
    acc += out[8 + i] as i32;
    i += 1;
  }
  acc
}
fn main() -> i32 {
  let mut total: i32 = 0;
  let mut n = 1;
  while n <= 40 {
    total += driver(n);
    n += 1;
  }
  println("\${total} \${driver(1000)} \${driver(1)} \${driver(2)}");
  0
}`;
    let wantXor = 0;
    for (let n = 1; n <= 40; n++) wantXor += 6 * n;
    const printed = await runMain(src);
    assert.equal(printed, `${wantXor} 6000 6 12\n`);
  });

  it("two arms per width family: SIMD on and off print the same bytes", async () => {
    const arms = (
      ty: "f64" | "f32" | "i32",
      zero: string,
      av: string,
      bv: string,
    ): string => `fn addOff(mut out: Array[${ty}], a: Array[${ty}], b: Array[${ty}], c: Array[${ty}]) -> bool {
  let n = c.len();
  let b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] + b[b0 + j];
    j += 1;
  }
  true
}
fn main() -> i32 {
  let a: Array[${ty}] = Array.new(4104, ${av});
  let b: Array[${ty}] = Array.new(4104, ${bv});
  let mut out: Array[${ty}] = Array.new(4104, ${zero});
  let c: Array[${ty}] = Array.new(4096, ${zero});
  let mut r = 0;
  let mut acc: ${ty} = ${zero};
  while r < 20 {
    if !addOff(out, a, b, c) {
      return 1;
    }
    acc += out[8 + 4095];
    r += 1;
  }
  println("\${acc}");
  0
}`;
    for (const [ty, zero, av, bv] of [
      ["f64", "0.0", "1.5", "2.25"],
      ["f32", "0.0", "1.5", "2.25"],
      ["i32", "0", "3", "5"],
    ] as const) {
      const on = await runMain(arms(ty, zero, av, bv));
      const off = await runMain(arms(ty, zero, av, bv), { build: { features: [] } });
      assert.equal(on, off, `${ty}: the two arms print the same bytes`);
    }
  });
});

// -- the gemm inner walk -------------------------------------------------------

describe("vec-offset: the gemm inner walk widens end to end", () => {
  /** matmulInto's own shape: the dimension guards, the product-form length
   * guards, the k == 0 empty check, the zero fill, and the i-k-j walk whose
   * inner loop indexes `oBase + j` and `bBase + j` over a parameter bound.
   * `checked` false spells the guardless bare core (the trap-parity probe
   * needs a shape whose too-short input reaches the loop); `withMain`
   * false leaves the module open for a driver's own main. */
  const gemmSrc = (checked: boolean, withMain = true): string => {
    const guards = checked
      ? `  if m < 0 {
    return -1;
  }
  if k < 0 {
    return -1;
  }
  if n < 0 {
    return -1;
  }
  if a.len() < m * k {
    return -1;
  }
  if b.len() < k * n {
    return -1;
  }
  if out.len() < m * n {
    return -1;
  }
`
      : "";
    return `fn matmulCore(mut out: Array[f64], a: Array[f64], b: Array[f64], m: i32, k: i32, n: i32) -> i32 {
${guards}  let total = m * n;
  let mut t = 0;
  while t < total {
    out[t] = 0.0;
    t += 1;
  }
  if k == 0 {
    return 0;
  }
  let mut i = 0;
  while i < m {
    let aBase = i * k;
    let oBase = i * n;
    let mut p = 0;
    while p < k {
      let v = a[aBase + p];
      let bBase = p * n;
      let mut j = 0;
      while j < n {
        out[oBase + j] = out[oBase + j] + v * b[bBase + j];
        j += 1;
      }
      p += 1;
    }
    i += 1;
  }
  0
}${withMain ? "\nfn main() -> i32 { 0 }" : ""}`;
  };

  it("the checked core's inner loop fires at width 2 and its neighbors refuse", () => {
    const remarks = remarksOf(gemmSrc(true));
    const inner = remarks.filter((m) => m.vectorized === true);
    assert.equal(inner.length, 1, `only the inner walk fires: ${JSON.stringify(remarks)}`);
    assert.equal(inner[0]!.width, 2);
    assert.equal(inner[0]!.shape, "map");
    assert.ok(inner[0]!.family!.includes("f64x2_mul"), `family: ${inner[0]!.family}`);
    assert.ok(inner[0]!.family!.includes("f64x2_add"), `family: ${inner[0]!.family}`);
    const refused = remarks.filter((m) => m.vectorized === false).map((m) => m.reason);
    assert.ok(refused.includes("body shape"), `the fill and the outer walks refuse: ${JSON.stringify(refused)}`);
    assert.ok(simdNames(compileOk(gemmSrc(true)).ir!).length > 0);
  });

  it("the guardless core fires too", () => {
    const inner = remarksOf(gemmSrc(false)).filter((m) => m.vectorized === true);
    assert.equal(inner.length, 1, `only the inner walk fires: ${JSON.stringify(inner)}`);
    assert.equal(inner[0]!.width, 2);
  });

  /** The end-to-end driver: one matmulCore call per shape, checksum on the
   * last cell, sizes chosen so the runtime alignment guard passes (every
   * `n` divisible by the window step), fails per pair (odd `n`), and the
   * zero and singleton shapes ride the early outs. Each cell answers `2k`
   * with a = 1 and b = 2 — the zero fill overwrites every cell before the
   * accumulation, and k == 0 leaves the fill's zeros standing. */
  const gemmEndToEnd = `${gemmSrc(true, false)}
fn main() -> i32 {
  let mut r0 = 0.0;
  let mut r1 = 0.0;
  let mut r2 = 0.0;
  let mut r3 = 0.0;
  let mut r4 = 0.0;
  let mut r5 = 0.0;
  let mut r6 = 0.0;
  let mut r7 = 0.0;
  {
    let a: Array[f64] = Array.new(576, 1.0);
    let b: Array[f64] = Array.new(576, 2.0);
    let mut c: Array[f64] = Array.new(576, 0.5);
    matmulCore(c, a, b, 24, 24, 24);
    r0 = c[575];
  }
  {
    let a: Array[f64] = Array.new(625, 1.0);
    let b: Array[f64] = Array.new(625, 2.0);
    let mut c: Array[f64] = Array.new(625, 0.5);
    matmulCore(c, a, b, 25, 25, 25);
    r1 = c[624];
  }
  {
    let a: Array[f64] = Array.new(676, 1.0);
    let b: Array[f64] = Array.new(676, 2.0);
    let mut c: Array[f64] = Array.new(676, 0.5);
    matmulCore(c, a, b, 26, 26, 26);
    r2 = c[675];
  }
  {
    let a: Array[f64] = Array.new(48, 1.0);
    let b: Array[f64] = Array.new(42, 2.0);
    let mut c: Array[f64] = Array.new(56, 0.5);
    matmulCore(c, a, b, 8, 6, 7);
    r3 = c[55];
  }
  {
    let a: Array[f64] = Array.new(256, 1.0);
    let b: Array[f64] = Array.new(240, 2.0);
    let mut c: Array[f64] = Array.new(240, 0.5);
    matmulCore(c, a, b, 16, 16, 15);
    r4 = c[239];
  }
  {
    let a: Array[f64] = Array.new(3, 1.0);
    let b: Array[f64] = Array.new(1, 2.0);
    let mut c: Array[f64] = Array.new(3, 0.5);
    matmulCore(c, a, b, 3, 1, 1);
    r5 = c[2];
  }
  {
    let a: Array[f64] = Array.new(1, 1.0);
    let b: Array[f64] = Array.new(1, 2.0);
    let mut c: Array[f64] = Array.new(1, 0.5);
    matmulCore(c, a, b, 1, 1, 1);
    r6 = c[0];
  }
  {
    let a: Array[f64] = Array.new(20, 1.0);
    let b: Array[f64] = Array.new(0, 2.0);
    let mut c: Array[f64] = Array.new(20, 0.5);
    matmulCore(c, a, b, 5, 0, 4);
    r7 = c[19];
  }
  println("\${r0} \${r1} \${r2} \${r3} \${r4} \${r5} \${r6} \${r7}");
  0
}`;

  it("the checked core answers bit-identically under both builds across aligned, misaligned and tiny shapes", async () => {
    const on = await runMain(gemmEndToEnd);
    const off = await runMain(gemmEndToEnd, { build: { features: [] } });
    assert.equal(on, off, "the two builds print the same bytes");
    assert.equal(on, "48.0 50.0 52.0 12.0 32.0 2.0 2.0 0.0\n");
  });

  it("the aliased call (one array as both out and b) answers identically under both builds", async () => {
    // gemm's documented caller obligation makes out a third array; the
    // alignment law is what keeps the widened walk value-exact even when a
    // caller breaks it at an aligned phase, so this pin holds both builds
    // to the same bytes with out === b.
    const src = `${gemmSrc(true, false)}
fn main() -> i32 {
  let a: Array[f64] = Array.new(576, 1.0);
  let mut b: Array[f64] = Array.new(576, 2.0);
  matmulCore(b, a, b, 24, 24, 24);
  println("\${b[575]}");
  0
}`;
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off, "the aliased call answers the same bytes under both builds");
  });

  it("a too-short b traps in the tail the same way under both builds", async () => {
    // The guardless core: b carries k * n - 2 cells, so the widened
    // conjunct stops the main loop two cells early and the tail's checked
    // access traps — the same element, the same record, both builds.
    const src = `${gemmSrc(false, false)}
fn main() -> i32 {
  let a: Array[f64] = Array.new(576, 1.0);
  let b: Array[f64] = Array.new(574, 2.0);
  let mut c: Array[f64] = Array.new(576, 0.5);
  matmulCore(c, a, b, 24, 24, 24);
  println("\${c[575]}");
  0
}`;
    const on = await runMainRaw(src);
    const off = await runMainRaw(src, { build: { features: [] } });
    assert.ok(on.trap !== undefined, "the SIMD-on build traps");
    assert.ok(off.trap !== undefined, "the SIMD-off build traps");
    assert.equal(on.trap, off.trap, "the two builds trap with the same record");
    assert.equal(on.printed, off.printed, "the pre-trap output is identical");
    assert.equal(on.live, off.live, "the trapped frames hold the same live objects");
  });

  it("the refused offset shape stays byte-identical to the off-tier control", () => {
    const src = `fn probe(mut out: Array[f64], a: Array[f64], c: Array[f64]) -> bool {
  let n = c.len();
  let mut b0 = 8;
  let mut j = 0;
  while j < n {
    out[b0 + j] = a[b0 + j] + 1.0;
    b0 = b0 + 1;
    j += 1;
  }
  true
}
fn main() -> i32 { 0 }`;
    const refused = compileOk(src);
    const control = compileOk(src, { build: { features: [] } });
    assert.deepEqual(refused.wasm, control.wasm, "the refused build's bytes equal the off-tier control's");
    assert.equal(simdNames(refused.ir!).length, 0);
  });
});
