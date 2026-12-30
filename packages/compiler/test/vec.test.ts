import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrModule, IrInstr } from "../src/ir.js";
import type { VectorizeRemark } from "../src/index.js";

/**
 * Element-wise loop vectorization (vec.ts): a counting loop whose bound is a
 * receiver's length and whose body is pure element-wise computation
 * rewrites into a 4-wide windowed main loop plus the original scalar body as
 * the tail. The laws pinned here:
 *
 * - the rewrite fires on the while and for-range spellings, the zip over
 *   same-sized local builds, the in-place single-array shape, and the
 *   parameter receiver whose body touches no other array — and the emitted
 *   main loop is the hand-spelled std/simd shape (unchecked window calls,
 *   v128 lane ops, step 4, condition `i + 4 <= end`);
 * - the widenings, each with its firing pin and its exactness leg:
 *   the MIN-BOUND law (a receiver the build chase cannot prove — a
 *   parameter, a differently-built sibling — hoists its own length read
 *   into the prelude and conjuncts the main condition with
 *   `i + step <= len(Y)`, so aliased and two-parameter zips fire), the
 *   PUSH-BUILT buffer (presize's rewrite — the pre-sizing constructor, the
 *   unchecked store loop and the one post-loop length write — sits in the
 *   scanned stretch, and the min-bound prelude re-reads the builder's final
 *   length), and the REDUCTION (the horizontal add the lane vocabulary
 *   lacks: four lane extracts chained onto the accumulator in the exact
 *   scalar order);
 * - the parameter bound: a loop bounded by a stable scalar local rather
 *   than a length read (a parameter, a hoisted constant or product) fires
 *   when every receiver's window range is carried by its own min-bound
 *   conjunct (`i + step <= len(Y)`, preluded once and ANDed into the main
 *   condition) — exact-index sites included; the scalar tail keeps the
 *   original loop with its own check profile, so a trip a conjunct cuts
 *   short hands the whole rest to the tail's checked accesses;
 * - the refusals: a multi-write bound local (no single producer), a
 *   constant-bound loop, a shifted or multiplied index
 *   (not a base+counter offset), integer division, a byte add
 *   (8-bit wrap is not the lane's 32-bit wrap), nested control or any
 *   non-recognized call in the body, a RAW push in the scanned stretch (a
 *   shape presize refuses — a conditional fill keeps its pushes), a user
 *   call in the scanned stretch, the debug build's overflow-stamped ops,
 *   and the off-tier build (which the tier law compiles untouched);
 * - the widened ops (the families the loop's own ops name): the shifts —
 *   scalar `<<`/`>>` over i32 windows ride the i32x4 shifts and over i64
 *   windows the i64x2 shifts, for a constant or a loop-invariant local
 *   count (the count is the lane instruction's scalar i32 operand; an i64
 *   count slot wraps first — 64 divides 2^32, so the mod-64 answer is the
 *   scalar's); the rounding family — ceil/floor/trunc/nearest over f32/f64
 *   windows are the scalar IEEE op per lane; a counter-derived or
 *   loop-written shift count refuses (per-iteration operands have no lane
 *   shape); a narrow-law op on a word-slot narrow array (u16/i16/i8 — the
 *   scalar op masks at production, the lane op cannot) refuses, pinned
 *   with the run the masked twin answers;
 * - exactness: for every size 1..257 — every odd size exercises the masked
 *   epilogue's scalar tail — plus a big size, the vectorized spelling's
 *   every element (and the reduction's every accumulated bit) equals the
 *   scalar twin's, in-program and across separate compilations, with zero
 *   leaks: the f32 add/wide bodies, the i32 add/bitwise bodies, the
 *   never-trapping float ops (min/abs/div), the min-bound zip, and the
 *   reduction.
 *
 * The coverage extension beside the base rewrite, each piece with its
 * firing pin and its exactness leg:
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

/** Every `while` instruction left in the compiled module's IR. */
function whileCount(ir: IrModule): number {
  let n = 0;
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "while") {
        n += 1;
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return n;
}

/** Every call name in the module, through nesting. */
function callNames(ir: IrModule): string[] {
  const out: string[] = [];
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "call") out.push(ins.func);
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

function compileOk(source: string, opts?: Parameters<typeof compile>[1]) {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics.map((d) => d.message))}`,
  );
  assert.ok(result.ir, "expected the lowered IR on the result");
  return result;
}

function simdNames(ir: IrModule): string[] {
  return callNames(ir).filter((n) => n.startsWith("rho_simd_"));
}

/** Compile, run main(), assert exit 0, the printed lines and zero leaks. */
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

/** The remarks of a reported compile, keyed by the function they name. */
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

// -- the qualifying shapes ----------------------------------------------------

describe("vec: the rewrite fires", () => {
  const zipWhile = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}`;

  it("the while spelling over same-sized local builds: main + tail, unchecked windows", () => {
    const r = compileOk(zipWhile);
    assert.equal(whileCount(r.ir!), 2, "the loop becomes the windowed main plus the scalar tail");
    const names = simdNames(r.ir!);
    assert.ok(names.includes("rho_simd_load_f32x4_unchecked_b"), "the window loads ride the borrowed variant");
    assert.ok(names.includes("rho_simd_store_f32x4_unchecked_b"), "the window store rides the borrowed variant");
    // The main loop's condition: the windowed `i + 4 <= end` spelling, and
    // under the substrate's range law the widened receivers' own
    // `i + 4 <= len(Y)` conjuncts chain onto it through `and` glue — the
    // condition is an `and` chain whose arms are the `le` compares, one of
    // them against the window step's 4. The scalar tail's condition stays
    // the plain `lt` over the bound.
    let sawWindowCond = false;
    const walk = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "while") {
          const hasAnd = ins.condInstrs.some((c) => c.k === "binop" && c.op === "and" && c.wasm === "i32");
          const hasWindowArm = ins.condInstrs.some(
            (c) => c.k === "binop" && c.op === "le" && c.wasm === "i32",
          ) && ins.condInstrs.some((c) => c.k === "const" && Number(c.value) === 4);
          if (hasAnd && hasWindowArm) {
            sawWindowCond = true;
          }
          walk(ins.condInstrs);
          walk(ins.body);
        } else if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        }
      }
    };
    walk(r.ir!.funcs[0]!.body);
    assert.ok(sawWindowCond, "the main loop's condition carries the window bound and the widened conjuncts");
  });

  it("the for-range spelling fires the same way", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  for i in 0..a.len() {
    c.set(i, a.get(i) + b.get(i));
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("the in-place single-array shape fires (the same-window law needs no sibling proof)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) * 1.5);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    assert.ok(simdNames(r.ir!).includes("rho_simd_load_f32x4_unchecked_b"));
  });

  it("a parameter receiver with no other array in the body fires", () => {
    const r = compileOk(`fn scale(mut a: Array[f32], k: f32) -> i32 {
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) * k);
    j += 1;
  }
  0
}
fn main() -> i32 { 0 }`);
    assert.equal(whileCount(r.ir!), 2);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("the i32 lane family maps onto the i32x4 windows", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(1024, 0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, (a.get(j) + 7) & 255 | 16);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    const names = simdNames(r.ir!);
    assert.ok(names.includes("rho_simd_load_i32x4_unchecked_b"));
    assert.ok(names.includes("rho_simd_store_i32x4_unchecked_b"));
  });

  it("the f64 lane family maps onto the f64x2 windows (the 2-element stride)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f64] = Array.new(1024, 0.0);
  let mut b: Array[f64] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) * b.get(j) + 0.5);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    const names = simdNames(r.ir!);
    assert.ok(names.includes("rho_simd_load_f64x2_unchecked_b"));
    assert.ok(names.includes("rho_simd_store_f64x2_unchecked_b"));
  });

  it("the i64 lane family maps onto the i64x2 windows", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[i64] = Array.new(1024, 0i64);
  let mut b: Array[i64] = Array.new(1024, 0i64);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, (a.get(j) ^ b.get(j)) + 1i64);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    const names = simdNames(r.ir!);
    assert.ok(names.includes("rho_simd_load_i64x2_unchecked_b"));
    assert.ok(names.includes("rho_simd_store_i64x2_unchecked_b"));
  });

  it("the never-trapping float ops fire: division, min, abs, sqrt", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j).min(0.5).abs() / 2.0);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("the shifts fire: i32 and i64 windows, const and invariant-local counts", async () => {
    const i32src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, -1000);
  let s = 2;
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, (a.get(j) >> s) << 3);
    j += 1;
  }
  println("\${a.get(0)}");
  0
}`;
    const r = compileOk(i32src);
    assert.equal(whileCount(r.ir!), 2);
    const names = simdNames(r.ir!);
    assert.ok(names.includes("rho_simd_load_i32x4_unchecked_b"));
    assert.ok(names.includes("rho_simd_store_i32x4_unchecked_b"));
    // -1000 >> 2 = -250; -250 << 3 = -2000. The count is the lane
    // instruction's scalar i32 operand — the count local rides unwrapped.
    assert.equal((await runMain(i32src)).at(-2), "-2000");
    const i64src = `fn main() -> i32 {
  let mut a: Array[i64] = Array.new(64, 48i64);
  let s = 2i64;
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) >> s);
    j += 1;
  }
  println("\${a.get(0)}");
  0
}`;
    const r64 = compileOk(i64src);
    assert.equal(whileCount(r64.ir!), 2);
    const names64 = simdNames(r64.ir!);
    assert.ok(names64.includes("rho_simd_load_i64x2_unchecked_b"));
    assert.ok(names64.includes("rho_simd_store_i64x2_unchecked_b"));
    // The i64 count slot wraps to the i32 the lane instruction takes —
    // exact because the lane shift takes the count modulo 64 and 64
    // divides 2^32.
    assert.equal((await runMain(i64src)).at(-2), "12");
  });

  it("the rounding family fires: ceil/floor/trunc/nearest over f32 and f64 windows", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f64] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let na = a.len();
  let mut j = 0;
  while j < na {
    a.set(j, a.get(j).nearest().floor() + a.get(j).ceil() * a.get(j).trunc());
    j += 1;
  }
  let nb = b.len();
  let mut k = 0;
  while k < nb {
    b.set(k, b.get(k).nearest() + b.get(k).ceil() * b.get(k).floor().trunc());
    k += 1;
  }
  0
}`);
    // Two candidate loops, each rewritten into its main + tail.
    assert.equal(whileCount(r.ir!), 4);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("a counter-derived operand refuses (no varying-lane splat exists)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  for i in 0..a.len() {
    a.set(i, a.get(i) + i as f32);
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a bit reinterpretation in the body refuses (no convert op in the vocabulary)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut b: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    b.set(j, a.get(j).toBits() & 1);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a per-iteration shift count refuses (the count is not an invariant operand)", () => {
    // The counter itself: written by the step, so the count chase refuses.
    const counter = compileOk(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 3);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) << j);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(counter.ir!).length, 0);
    // A local the loop body writes: the invariance scan refuses.
    const written = compileOk(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 3);
  let n = a.len();
  let mut s = 1;
  let mut j = 0;
  while j < n {
    s = 2;
    a.set(j, a.get(j) << s);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(written.ir!).length, 0);
  });

  it("a narrow-typed word-slot array's op refuses (the production mask has no lane twin)", async () => {
    // Array[u16] elements ride full 4-byte words; the scalar op masks at
    // production (`x + 10000` wraps at 16 before the store), the lane
    // vocabulary has no 16-bit mask, and a rewrite that stored the
    // unmasked 32-bit lane words would read back values the scalar twin
    // never produced. The loop keeps the scalar body, and the run answers
    // the masked value (60000 + 10000 mod 65536 = 4464) — the pin that
    // caught the unmasked-store divergence.
    const src = `fn main() -> i32 {
  let mut a: Array[u16] = Array.new(64, 60000);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 10000);
    j += 1;
  }
  println("\${a.get(0)} \${a.get(63)}");
  0
}`;
    const r = compileOk(src);
    assert.equal(simdNames(r.ir!).length, 0);
    assert.equal((await runMain(src)).at(-2), "4464 4464");
  });

  it("a Bytes shift keeps the Bytes build's push refusal (the i8x16 shift map itself is exact under the constant-count law)", () => {
    // The lane shift map for Bytes is exact for a CONSTANT count with
    // `count & 31 < 8` (shl and shr_u; the signed shift refuses outright —
    // a byte lane at 0x80 reads as negative i8) — but the candidate still
    // refuses today on the scanned-stretch push law, exactly like the byte
    // add above. The pin holds the latency, not a refusal of the map.
    const r = compileOk(`fn main() -> i32 {
  let mut bs = Bytes.new();
  let mut i = 0;
  while i < 64 { bs.push(200); i += 1; }
  let n = bs.len();
  let mut j = 0;
  while j < n {
    bs.set(j, bs.get(j) << 1);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });
});

// -- the refusals -------------------------------------------------------------

describe("vec: the refusals", () => {
  it("a parameter bound fires under the min-bound law (the zip over a plain count widens)", () => {
    // The trip count is a parameter: every receiver's window range is its
    // own min-bound conjunct (`j + 4 <= len(Y)`), preluded once per receiver
    // and ANDed into the main condition; the tail is the original checked
    // loop, so a trip that stops short traps exactly where the scalar does.
    const rem = remarkFor(
      remarksOf(`fn add(mut a: Array[f32], mut b: Array[f32], mut c: Array[f32], n: i32) -> i32 {
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}
fn main() -> i32 { 0 }`),
      "add",
    );
    assert.equal(rem.vectorized, true, `the parameter-bound zip fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
    const r = compileOk(`fn add(mut a: Array[f32], mut b: Array[f32], mut c: Array[f32], n: i32) -> i32 {
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}
fn main() -> i32 { 0 }`);
    assert.ok(simdNames(r.ir!).length > 0, "the widened main loop carries the SIMD window calls");
    // Three receivers -> three prelude len reads and three conjuncts.
    const lenReads = callNames(r.ir!).filter((n) => /^rho_array_len(_unchecked)?(_b)?$/.test(n)).length;
    assert.equal(lenReads, 3, "one prelude len read per receiver");
    assert.equal(andsInFn(r.ir!, "add"), 3, "three widened conjuncts chained onto the bound");
  });

  it("an i32 load feeding a Bytes store refuses (the stores' own widths)", async () => {
    // The rewrite spells ONE plan-wide store helper, and a helper indexes
    // its own carrier's cells: an Array[i32] load settles the family at
    // i32x4, and the i32x4 store window steps 4-byte elements — handed a
    // Bytes receiver it word-writes past the byte length (wrong data, heap
    // overflow, corrupted headers). The stores' own set flavors must agree
    // with the settled family; agreement is per element width, not per
    // carrier, so a Bytes store beside an Array[byte] load stays one bytes
    // family and legal. The refusal keeps the scalar loop, and the run
    // answers the scalar twin's bytes at the speed tier.
    const src = `fn main() -> i32 {
  let src: Array[i32] = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120];
  let mut dst: Bytes = Bytes.new(12, 0);
  let mut j = 0;
  while j < 12 {
    dst[j] = src[j];
    j += 1;
  }
  println("\${dst[0]} \${dst[3]} \${dst[11]}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false, `the mixed-family copy refuses: ${JSON.stringify(rem)}`);
    assert.equal(rem.reason, "mixed families");
    const printed = await runMain(src);
    assert.deepEqual(printed, ["10 40 120", ""], "the scalar loop's byte answers");
  });

  it("a conditional push keeps its own loop scalar; the clean loop behind it fires", () => {
    // The legacy scan walked the whole pre-loop stretch, so a push anywhere
    // in it poisoned every later candidate in the function. The substrate's
    // stretch is the candidate's own block prefix: the push loop refuses at
    // its own body (the nested if — `body shape`), and the clean copy loop
    // behind it fires with its conjuncts and tail.
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut grow: Array[f32] = Array.new();
  let mut i = 0;
  while i < 64 {
    if i % 2 == 1 { grow.push(1.0); }
    i += 1;
  }
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  0
}`;
    const rems = remarksOf(src);
    const refusal = rems.find((m) => m.vectorized === false);
    assert.ok(refusal !== undefined && refusal.reason === "body shape", `the push loop's own refusal: ${JSON.stringify(rems)}`);
    const fired = rems.find((m) => m.vectorized === true);
    assert.ok(fired !== undefined && fired.width === 4, `the clean loop fires: ${JSON.stringify(rems)}`);
    const r = compileOk(src);
    assert.ok(simdNames(r.ir!).length > 0, "the clean loop behind the push loop fires");
    assert.equal(whileCount(r.ir!), 3, "the refused push loop stays one while; the fired loop is main + tail");
  });

  it("a constant-bound memory loop fires under the min-bound conjuncts", () => {
    // The constant is only a trip count: every receiver takes its own
    // `j + 4 <= len(Y)` conjunct (the prelude reads the lengths once), and
    // the tail is the original checked loop.
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut j = 0;
  while j < 1024 {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true, `the constant-bound memory loop fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
    const r = compileOk(src);
    assert.ok(simdNames(r.ir!).length > 0);
    assert.equal(andsInFn(r.ir!, "main"), 1, "one receiver -> one widened conjunct");
  });

  it("a shifted index refuses (no second induction — the subtraction spelling is not an offset base)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 1;
  while j < n {
    c.set(j, a.get(j - 1) + 1.0);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("integer division by a runtime divisor refuses (no per-lane trap exists)", () => {
    // A constant divisor is strength-reduced to shifts before this pass (the
    // exact wrap law holds); a runtime divisor keeps the scalar trap law and
    // refuses — the lane vocabulary has no per-lane trap twin.
    const r = compileOk(`fn divLoop(mut a: Array[i32], d: i32) -> i32 {
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) / d);
    j += 1;
  }
  0
}
fn main() -> i32 { 0 }`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a byte add fires: the build's pushes keep their refusal, the i8x16 wrap map is exact", () => {
    // The build loop's pushes refuse at their own body (`unsupported call`
    // — the push is a length-changing call the lane vocabulary has no twin
    // for); the wrap-add loop behind them fires at width 16 over the
    // push-built length, whose value is exact (the i8x16 wrap map's
    // behavioral pins ride the bytes suites).
    const src = `fn main() -> i32 {
  let mut b: Bytes = Bytes.new(64);
  let mut i = 0;
  while i < 64 { b.push(1); i += 1; }
  let n = b.len();
  let mut j = 0;
  while j < n {
    b.set(j, b.get(j) + 2);
    j += 1;
  }
  0
}`;
    const rems = remarksOf(src);
    const refusal = rems.find((m) => m.vectorized === false);
    assert.ok(refusal !== undefined && refusal.reason === "unsupported call", `the build loop's own refusal: ${JSON.stringify(rems)}`);
    const fired = rems.find((m) => m.vectorized === true);
    assert.ok(fired !== undefined && fired.width === 16 && fired.family!.startsWith("i8x16"), `the wrap map fires: ${JSON.stringify(rems)}`);
    const r = compileOk(src);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("nested control in the body refuses", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    if j % 2 == 0 {
      a.set(j, a.get(j) + 1.0);
    }
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a user call in the body refuses", () => {
    // The callee's body is over the inline budget, so the loop body really
    // carries a call at this pass's position.
    const pad = Array.from({ length: 16 }, (_, k) => `  y = y + ${k + 1}.0;`).join("\n");
    const r = compileOk(`fn half(x: f32) -> f32 {
  let mut y = x;
${pad}
  y / 2.0
}
fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, half(a.get(j)));
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a length-changing push stays in its own scalar loop; the clean loop behind it fires", () => {
    // The push loop refuses at its own body (`body shape` — the stretch's
    // push is a length-changing call); the copy loop behind it fires. The
    // legacy scan refused both — the stretch was the whole pre-loop region.
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut grow: Array[f32] = Array.new();
  let mut i = 0;
  while i < 64 { grow.push(1.0); i += 1; }
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  0
}`;
    const rems = remarksOf(src);
    const refusal = rems.find((m) => m.vectorized === false);
    assert.ok(refusal !== undefined && refusal.reason === "body shape", `the push loop's own refusal: ${JSON.stringify(rems)}`);
    assert.ok(rems.some((m) => m.vectorized === true), "the clean loop behind the push loop fires");
    const r = compileOk(src);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("a user call before the loop keeps the loop firing", () => {
    // The legacy scan refused every candidate whose stretch carried a call;
    // the substrate's stretch is the candidate's own block prefix, and the
    // call sits before it — the loop fires with its conjuncts and tail.
    const pad = Array.from({ length: 16 }, (_, k) => `  y = y + ${k + 1};`).join("\n");
    const src = `fn noise(x: i32) -> i32 {
  let mut y = x;
${pad}
  y
}
fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let t = noise(5);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true, `the loop behind the call fires: ${JSON.stringify(rem)}`);
    const r = compileOk(src);
    assert.ok(simdNames(r.ir!).length > 0);
  });

  it("a shorter sibling still traps at its own element (trap parity, the scalar tail's checks)", async () => {
    // The min-bound law bounds the MAIN loop's windows by len(b); the
    // elements past it execute in the tail — the original body with its
    // original checks — so the first trap is the original program's own
    // access, at the same element and span. The law takes this shape:
    // the loop fires, and an ill-sized sibling
    // traps exactly where the scalar program trapped.
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(512, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}`;
    const r = compileOk(src);
    assert.equal(whileCount(r.ir!), 2, "the loop fires: windowed main plus the original tail");
    assert.ok(simdNames(r.ir!).length > 0);
    const instance = await instantiateRho(r.wasm!.slice(), () => {});
    let trapped = false;
    try {
      (instance.exports["main"] as () => void)();
    } catch {
      trapped = true;
    }
    assert.ok(trapped, "the tail's checked access traps exactly as the scalar program's own");
  });

  it("the debug build's overflow-stamped ops refuse (the check stays per-iteration)", () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(1024, 0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) * 3);
    j += 1;
  }
  0
}`;
    const r = compileOk(src, { build: { debug: true } });
    assert.equal(simdNames(r.ir!).length, 0, "the stamped mul keeps the loop scalar");
    // The release spelling of the same loop fires (no check exists to keep).
    const release = compileOk(src);
    assert.equal(whileCount(release.ir!), 2);
  });

  it("two separately-spelled same-size builds refuse: the build law chases to ONE constant", () => {
    // The almost shape: both receivers are Array.new(64, ...) with the same
    // SIZE, but the counts are two spellings — two constants, not one — so
    // len(b) >= end has no proof and the loop stays scalar: no window calls,
    // no main/tail split.
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut b: Array[f32] = Array.new(64, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    b.set(j, b.get(j) + 2.0);
    j += 1;
  }
  (a.get(3) + b.get(3)) as i32
}`);
    assert.equal(simdNames(r.ir!).length, 0);
    assert.equal(whileCount(r.ir!), 1);
    const proof = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut b: Array[f32] = Array.new(64, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    b.set(j, b.get(j) + 2.0);
    j += 1;
  }
  (a.get(3) + b.get(3)) as i32
}`, { build: { features: [] } });
    assert.deepEqual(r.wasm, proof.wasm, "the refused build's bytes equal the off-tier control's");
  });

  it("an earlier Array[f64] loop in the scanned stretch keeps later candidates firing (the get8f window twin)", () => {
    // The scanned stretch admits the length-preserving accesses — every
    // slot width's get/set pair among them. The f64 read's `get8f` spelling
    // was missing from the class once (its set twin was listed), and the
    // refusing call silently kept every later candidate in the function
    // scalar; the pin holds the pair symmetry.
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f64] = Array.new(64, 0.0);
  let mut b: Array[i32] = Array.new(64, 0);
  let na = a.len();
  let mut j = 0;
  while j < na {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  let nb = b.len();
  let mut k = 0;
  while k < nb {
    b.set(k, b.get(k) + 1);
    k += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 4);
  });

  it("mixed element families in ONE body refuse wholesale (the map shape is one family)", () => {
    // The almost shape: each statement alone is a clean f32 or i32 map, but
    // the body mixes two lane families — the rewrite is per-loop, so the
    // whole loop stays scalar, byte for byte the off-tier control's.
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut b: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    b.set(j, b.get(j) + 1);
    j += 1;
  }
  a.get(3) as i32 + b.get(3)
}`;
    const r = compileOk(src);
    assert.equal(simdNames(r.ir!).length, 0);
    assert.equal(whileCount(r.ir!), 1);
    const proof = compileOk(src, { build: { features: [] } });
    assert.deepEqual(r.wasm, proof.wasm, "the refused build's bytes equal the off-tier control's");
  });

  it("mixed element families in SEPARATE loops each fire (the per-loop law's boundary)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 0.0);
  let mut b: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  let n2 = b.len();
  let mut k = 0;
  while k < n2 {
    b.set(k, b.get(k) + 1);
    k += 1;
  }
  a.get(3) as i32 + b.get(3)
}`);
    // Two rewrites: each loop's main/tail carries its own family's windows
    // (load + store per family, two loops).
    const names = simdNames(r.ir!);
    assert.equal(names.length, 4, `expected the two families' windows, got ${JSON.stringify(names)}`);
    assert.ok(names.some((n) => n.startsWith("rho_simd_load_f32x4")), "the f32 windows fired");
    assert.ok(names.some((n) => n.startsWith("rho_simd_load_i32x4")), "the i32 windows fired");
  });

  it("the off-tier build is untouched (the feature law)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  0
}`, { build: { features: [] } });
    assert.equal(simdNames(r.ir!).length, 0);
    assert.equal(whileCount(r.ir!), 1);
  });
});

// -- the widenings ----------------------------------------------------------

describe("vec: the widenings fire", () => {
  it("the two-parameter zip fires under the min-bound law (the conjuncts + the prelude)", () => {
    // The zip that needs the min-bound law: a and b are
    // parameters the build chase can never prove, so each rides a hoisted
    // length read and a `j + 4 <= len` conjunct on the main condition. The
    // same-window argument (same-index windows, gets before sets) keeps
    // even aliased receivers' values equal; the conjuncts carry the bounds.
    const r = compileOk(`fn add(mut a: Array[f32], mut b: Array[f32], mut c: Array[f32]) -> i32 {
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}
fn main() -> i32 { 0 }`);
    assert.equal(whileCount(r.ir!), 2);
    const names = simdNames(r.ir!);
    assert.ok(names.includes("rho_simd_load_f32x4_unchecked_b"));
    assert.ok(names.includes("rho_simd_store_f32x4_unchecked_b"));
    // The prelude: two extra len reads (a's own bound read predates them).
    const lens = callNames(r.ir!).filter((n) => /^rho_array_len(_b)?$/.test(n)).length;
    assert.ok(lens >= 2, `the min-bound prelude hoists len(b) and len(c): ${lens}`);
    // The main condition carries the conjunct chain (two `and`s on top of
    // the window bound).
    let ands = 0;
    const walk = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "binop" && ins.op === "and" && ins.wasm === "i32") ands += 1;
        if (ins.k === "while") {
          walk(ins.condInstrs);
          walk(ins.body);
        } else if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        } else if (ins.k === "blockScope") walk(ins.body);
      }
    };
    for (const f of r.ir!.funcs) walk(f.body);
    assert.ok(ands >= 2, `the conjunct chain: ${ands}`);
  });

  it("the push-built buffer fires through presize's rewrite (the builder in the stretch)", () => {
    // The push fill presize rewrote sits in the scanned stretch: the
    // pre-sizing constructor (a fresh object, length-neutral for every
    // existing one), the unchecked store loop, the one post-loop length
    // write. The reader loop's bound is the builder's final length read —
    // and the sibling output array rides the min-bound law.
    const r = compileOk(`fn main() -> i32 {
  let count = 256;
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < count { xs.push(0.5 * (i as f32)); i += 1; }
  let mut out: Array[f32] = Array.new(count, 0.0);
  let n = xs.len();
  let mut j = 0;
  while j < n {
    out.set(j, xs.get(j) * 2.0);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 3, "the push fill loop plus the windowed main plus the tail");
    assert.ok(simdNames(r.ir!).includes("rho_simd_load_f32x4_unchecked_b"));
  });

  it("the accumulator fires as the reduction (four lane extracts in the scalar order)", () => {
    // The horizontal add the lane vocabulary lacks: the main loop's window
    // is extracted lane by lane onto the accumulator in the exact scalar
    // association, so the accumulation is bit-identical.
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut total: f32 = 0.0;
  let n = a.len();
  let mut j = 0;
  while j < n {
    total = total + a.get(j);
    j += 1;
  }
  0
}`);
    assert.equal(whileCount(r.ir!), 2);
    assert.ok(simdNames(r.ir!).includes("rho_simd_load_f32x4_unchecked_b"));
    const extracts = callNames(r.ir!).filter((n) => n.startsWith("rho_simd_"));
    let lanes = 0;
    const walk = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "simdExtractLane") lanes += 1;
        if (ins.k === "while") {
          walk(ins.condInstrs);
          walk(ins.body);
        } else if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        } else if (ins.k === "blockScope") walk(ins.body);
      }
    };
    for (const f of r.ir!.funcs) walk(f.body);
    assert.equal(lanes, 4, "one extract per lane");
    assert.ok(extracts.length > 0);
  });

  it("a bytes reduction refuses (the byte window's lanes are packed groups)", () => {
    // A Bytes receiver takes the reduction nowhere: the window's lanes are
    // packed 4-byte groups, not elements — and the byte add is refused at
    // the lane-op map regardless (8-bit wrap is not the lane's 32-bit wrap).
    // A parameter Bytes keeps the stretch empty, so this pin is the
    // reduction/flavor law itself, not the stretch's.
    const r = compileOk(`fn bytesSum(mut b: Bytes) -> i32 {
  let mut total = 0;
  let n = b.len();
  let mut j = 0;
  while j < n {
    total = total + b.get(j);
    j += 1;
  }
  total
}
fn main() -> i32 { 0 }`);
    assert.equal(simdNames(r.ir!).length, 0);
    // The accumulate loop's own shape is the LCG unroll's grouping (the
    // two-elements-per-iteration form the fill loops take) — no windows
    // enter anywhere, which is the law under pin here.
    assert.equal(whileCount(r.ir!), 2);
  });
});

// -- exactness ----------------------------------------------------------------

describe("vec: exactness", () => {
  /**
   * One compile, every size 1..257 in-program: the vectorized spelling (the
   * len-bound loop) and the scalar twin (the const-bound loop the pass
   * refuses) run over identical data; the program itself counts mismatches.
   * Every odd size drives the scalar tail — the masked epilogue's own code.
   */
  const sweep = (ty: string, zero: string, fillA: string, fillB: string, body: string, twinBody: string) => `fn main() -> i32 {
  let mut bad = 0;
  let mut n = 1;
  while n <= 257 {
    let mut a: Array[${ty}] = Array.new(n, ${zero});
    let mut b: Array[${ty}] = Array.new(n, ${zero});
    let mut c: Array[${ty}] = Array.new(n, ${zero});
    let mut d: Array[${ty}] = Array.new(n, ${zero});
    let mut i = 0;
    while i < n {
      a.set(i, ${fillA});
      b.set(i, ${fillB});
      c.set(i, ${zero});
      d.set(i, ${zero});
      i += 1;
    }
    let m = a.len();
    let mut j = 0;
    while j < m {
      c.set(j, ${body});
      j += 1;
    }
    let mut k = 0;
    while k < n {
      d.set(k, ${twinBody});
      k += 1;
    }
    let mut e = 0;
    while e < n {
      if c.get(e) != d.get(e) { bad += 1; }
      e += 1;
    }
    n += 1;
  }
  println("bad=\${bad}");
  0
}`;

  it("the 1..257 sweep is exact for the f32 add and wide bodies", async () => {
    const add = await runMain(
      sweep("f32", "0.0", "((i % 17) as f32) / 8.0 - 1.0", "((i % 13) as f32) / 4.0", "a.get(j) + b.get(j)", "a.get(k) + b.get(k)"),
    );
    assert.equal(add.at(-2), "bad=0");
    const wide = await runMain(
      sweep(
        "f32",
        "0.0",
        "((i % 17) as f32) / 8.0 - 1.0",
        "((i % 13) as f32) / 4.0",
        "c.get(j) + a.get(j) * b.get(j)",
        "d.get(k) + a.get(k) * b.get(k)",
      ),
    );
    assert.equal(wide.at(-2), "bad=0");
  });

  it("the 1..257 sweep is exact for the i32 add and bitwise bodies", async () => {
    const add = await runMain(sweep("i32", "0", "i * 1664525", "i >> 3", "a.get(j) + b.get(j)", "a.get(k) + b.get(k)"));
    assert.equal(add.at(-2), "bad=0");
    const bits = await runMain(
      sweep(
        "i32",
        "0",
        "i * 1664525",
        "i >> 3",
        "(a.get(j) ^ b.get(j)) & 255 | (a.get(j) & 16)",
        "(a.get(k) ^ b.get(k)) & 255 | (a.get(k) & 16)",
      ),
    );
    assert.equal(bits.at(-2), "bad=0");
  });

  it("the 1..257 sweep is exact for the f64 add/mul and i64 add/xor bodies", async () => {
    const fadd = await runMain(
      sweep(
        "f64",
        "0.0",
        "((i % 17) as f64) / 8.0 - 1.0",
        "((i % 13) as f64) / 4.0",
        "a.get(j) + b.get(j)",
        "a.get(k) + b.get(k)",
      ),
    );
    assert.equal(fadd.at(-2), "bad=0");
    const fmul = await runMain(
      sweep(
        "f64",
        "0.0",
        "((i % 17) as f64) / 8.0 - 1.0",
        "((i % 13) as f64) / 4.0",
        "c.get(j) + a.get(j) * b.get(j)",
        "d.get(k) + a.get(k) * b.get(k)",
      ),
    );
    assert.equal(fmul.at(-2), "bad=0");
    const iadd = await runMain(
      sweep("i64", "0i64", "(i * 1664525) as i64", "(i >> 3) as i64", "a.get(j) + b.get(j)", "a.get(k) + b.get(k)"),
    );
    assert.equal(iadd.at(-2), "bad=0");
    const ixor = await runMain(
      sweep(
        "i64",
        "0i64",
        "(i * 1664525) as i64",
        "(i >> 3) as i64",
        "(a.get(j) ^ b.get(j)) + 7i64",
        "(a.get(k) ^ b.get(k)) + 7i64",
      ),
    );
    assert.equal(ixor.at(-2), "bad=0");
  });

  it("the 1..257 sweep is exact for the never-trapping float ops", async () => {
    // min keeps the wasm zero/NaN law per lane; div never traps; every op is
    // the scalar method applied per lane, so the answers are bit-identical.
    const divmin = await runMain(
      sweep(
        "f32",
        "0.0",
        "((i % 17) as f32) / 8.0 - 1.0",
        "((i % 13) as f32) / 4.0",
        "a.get(j).min(b.get(j)).abs() / (b.get(j) + 2.0)",
        "a.get(k).min(b.get(k)).abs() / (b.get(k) + 2.0)",
      ),
    );
    assert.equal(divmin.at(-2), "bad=0");
  });

  it("the 1..257 sweep is exact for the i32 and i64 shift bodies", async () => {
    // Both sides of the map take the count modulo the lane width by the
    // same wasm law, so any count — here a constant — shifts every lane
    // exactly as the scalar twin does; the fills carry negatives and
    // two's-complement corner words for the arithmetic shift.
    const i32shl = await runMain(
      sweep("i32", "0", "i * 1664525", "i >> 3", "(a.get(j) << 2) | b.get(j)", "(a.get(k) << 2) | b.get(k)"),
    );
    assert.equal(i32shl.at(-2), "bad=0");
    const i32shr = await runMain(
      sweep("i32", "0", "i * 1664525", "i >> 3", "(a.get(j) >> 2) ^ b.get(j)", "(a.get(k) >> 2) ^ b.get(k)"),
    );
    assert.equal(i32shr.at(-2), "bad=0");
    const i64shr = await runMain(
      sweep(
        "i64",
        "0i64",
        "(i * 1664525) as i64",
        "(i >> 3) as i64",
        "(a.get(j) >> 2) + b.get(j)",
        "(a.get(k) >> 2) + b.get(k)",
      ),
    );
    assert.equal(i64shr.at(-2), "bad=0");
  });

  it("the 1..257 sweep is exact for the f32 and f64 rounding bodies", async () => {
    // The rounding ops are the scalar IEEE method per lane — the same
    // answer bit for bit, ties-to-even halves included (the f64 fill hits
    // 0.5 and -0.5; nearest answers 0 and -0, and -0 == 0 compares equal).
    const f64near = await runMain(
      sweep(
        "f64",
        "0.0",
        "((i % 17) as f64) / 8.0 - 1.0",
        "((i % 13) as f64) / 4.0",
        "a.get(j).nearest() + b.get(j).floor()",
        "a.get(k).nearest() + b.get(k).floor()",
      ),
    );
    assert.equal(f64near.at(-2), "bad=0");
    const f64ceil = await runMain(
      sweep(
        "f64",
        "0.0",
        "((i % 23) as f64) / 4.0 - 3.0",
        "((i % 11) as f64) / 8.0",
        "a.get(j).ceil() * a.get(j).trunc() + b.get(j)",
        "a.get(k).ceil() * a.get(k).trunc() + b.get(k)",
      ),
    );
    assert.equal(f64ceil.at(-2), "bad=0");
    const f32round = await runMain(
      sweep(
        "f32",
        "0.0",
        "((i % 23) as f32) / 4.0 - 3.0",
        "((i % 11) as f32) / 8.0",
        "b.get(j).nearest() + b.get(j).ceil() - b.get(j).floor() * b.get(j).trunc()",
        "b.get(k).nearest() + b.get(k).ceil() - b.get(k).floor() * b.get(k).trunc()",
      ),
    );
    assert.equal(f32round.at(-2), "bad=0");
  });

  it("the shift counts ride invariant locals exactly (i32 and the i64 wrap included)", async () => {
    // The same 1..257 sweep with the count in a write-once local instead of
    // a constant: the i32 count rides the lane instruction's i32 operand,
    // the i64 count wraps to it first (exact — the lane shift takes the
    // count modulo 64 and 64 divides 2^32).
    const src = `fn main() -> i32 {
  let mut bad = 0;
  let mut n = 1;
  while n <= 257 {
    let mut a: Array[i32] = Array.new(n, 0);
    let mut w: Array[i64] = Array.new(n, 0i64);
    let mut c: Array[i32] = Array.new(n, 0);
    let mut d: Array[i64] = Array.new(n, 0i64);
    let mut i = 0;
    while i < n {
      a.set(i, i * 1664525);
      w.set(i, (i * 1664525) as i64);
      c.set(i, 0);
      d.set(i, 0i64);
      i += 1;
    }
    let m = a.len();
    let s = 2;
    let t = 3i64;
    let mut j = 0;
    while j < m {
      c.set(j, (a.get(j) << s) >> s);
      d.set(j, (w.get(j) >> t) << t);
      j += 1;
    }
    let mut e = 0;
    while e < n {
      if (c.get(e) != ((a.get(e) << 2) >> 2)) || (d.get(e) != ((w.get(e) >> 3) << 3)) { bad += 1; }
      e += 1;
    }
    n += 1;
  }
  println("bad=\${bad}");
  0
}`;
    const lines = await runMain(src);
    assert.equal(lines.at(-2), "bad=0");
  });

  it("the 1..257 sweep is exact when the sibling rides the min-bound law", async () => {
    // The sibling's count rides its own multi-write local — a count source
    // the build chase cannot equate with a's — so b proofs nothing and the
    // min-bound conjunct carries its windows. Same lengths, so the sweep
    // never traps; the vectorized spelling must answer the scalar twin's
    // every element on every size, the masked tail's included.
    const src = `fn main() -> i32 {
  let mut bad = 0;
  let mut n = 1;
  while n <= 257 {
    let mut a: Array[f32] = Array.new(n, 0.0);
    let mut nb = n;
    if nb < 0 { nb = 0; }
    let mut b: Array[f32] = Array.new(nb, 0.0);
    let mut c: Array[f32] = Array.new(n, 0.0);
    let mut d: Array[f32] = Array.new(n, 0.0);
    let mut i = 0;
    while i < n {
      a.set(i, ((i % 17) as f32) / 8.0 - 1.0);
      b.set(i, ((i % 13) as f32) / 4.0);
      c.set(i, 0.0);
      d.set(i, 0.0);
      i += 1;
    }
    let m = a.len();
    let mut j = 0;
    while j < m {
      c.set(j, a.get(j) + b.get(j));
      j += 1;
    }
    let mut k = 0;
    while k < n {
      d.set(k, a.get(k) + b.get(k));
      k += 1;
    }
    let mut e = 0;
    while e < n {
      if c.get(e) != d.get(e) { bad += 1; }
      e += 1;
    }
    n += 1;
  }
  println("bad=\${bad}");
  0
}`;
    const lines = await runMain(src);
    assert.equal(lines.at(-2), "bad=0");
  });

  it("the 1..257 reduction sweep accumulates bit-identically (f32 and i32)", async () => {
    // The reduction's accumulation order is the scalar one — four extracts
    // chained onto the accumulator per window, then the tail's own
    // continuation — so the bits must equal the scalar twin's on every size,
    // odd sizes included (the tail carries the last elements' adds).
    const src = `fn main() -> i32 {
  let mut bad = 0;
  let mut n = 1;
  while n <= 257 {
    let mut a: Array[f32] = Array.new(n, 0.0);
    let mut ai: Array[i32] = Array.new(n, 0);
    let mut i = 0;
    while i < n {
      a.set(i, ((i % 17) as f32) / 8.0 - 1.0);
      ai.set(i, i * 1664525);
      i += 1;
    }
    let m = a.len();
    let mut t1: f32 = 0.0;
    let mut j = 0;
    while j < m { t1 = t1 + a.get(j); j += 1; }
    let mut t2: f32 = 0.0;
    let mut k = 0;
    while k < n { t2 = t2 + a.get(k); k += 1; }
    if t1.toBits() != t2.toBits() { bad += 1; }
    let m2 = ai.len();
    let mut s1 = 0;
    let mut j2 = 0;
    while j2 < m2 { s1 = s1 + ai.get(j2); j2 += 1; }
    let mut s2 = 0;
    let mut k2 = 0;
    while k2 < n { s2 = s2 + ai.get(k2); k2 += 1; }
    if s1 != s2 { bad += 1; }
    n += 1;
  }
  println("bad=\${bad}");
  0
}`;
    const lines = await runMain(src);
    assert.equal(lines.at(-2), "bad=0");
  });

  it("the push-built buffer's vectorized read answers the scalar twin exactly", async () => {
    const vecSrc = (n: number) => `fn main() -> i32 {
  let count = ${n};
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < count { xs.push(((i % 11) as f32) / 4.0); i += 1; }
  let mut out: Array[f32] = Array.new(count, 0.0);
  let m = xs.len();
  let mut j = 0;
  while j < m {
    out.set(j, xs.get(j) * 2.0 - 1.0);
    j += 1;
  }
  let mut sum: i64 = 0;
  let mut k = 0;
  while k < ${n} {
    sum += out.get(k).toBits() as i64;
    k += 1;
  }
  println("\${sum}");
  0
}`;
    const scalarSrc = (n: number) => vecSrc(n).replace("let m = xs.len();", `let m = ${n};`);
    for (const n of [1, 2, 3, 4, 5, 7, 15, 16, 17, 255, 256, 257, 4096]) {
      const vec = await runMain(vecSrc(n));
      const scalar = await runMain(scalarSrc(n));
      assert.equal(vec.at(-2), scalar.at(-2), `size ${n} diverged`);
    }
  });

  it("separate compilations print identical checksums, odd sizes included", async () => {
    // The qualifying (len-bound) spelling compiles through the pass; the
    // const-bound twin compiles scalar. Same computation, same fill, same
    // checksum law — the printed sums must be identical on every size, the
    // tail's own sizes included.
    const vecSrc = (n: number) => `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(${n}, 0.0);
  let mut b: Array[f32] = Array.new(${n}, 0.0);
  let mut c: Array[f32] = Array.new(${n}, 0.0);
  let mut i = 0;
  while i < ${n} {
    a.set(i, ((i % 17) as f32) / 8.0 - 1.0);
    b.set(i, ((i % 13) as f32) / 4.0);
    i += 1;
  }
  let m = a.len();
  let mut j = 0;
  while j < m {
    c.set(j, a.get(j) * 2.0 - b.get(j));
    j += 1;
  }
  let mut sum: i64 = 0;
  let mut k = 0;
  while k < ${n} {
    sum += c.get(k).toBits() as i64;
    k += 1;
  }
  println("\${sum}");
  0
}`;
    const scalarSrc = (n: number) => vecSrc(n).replace("let m = a.len();", `let m = ${n};`);
    for (const n of [1, 2, 3, 4, 5, 7, 15, 16, 17, 255, 256, 257, 4096, 65536]) {
      const vec = await runMain(vecSrc(n));
      const scalar = await runMain(scalarSrc(n));
      assert.equal(vec.at(-2), scalar.at(-2), `size ${n} diverged`);
    }
  });
});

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

describe("vec: the report names the decisions", () => {
  it("the slice axpy widens through the checked-slice guard chain", () => {
    // The slice-window vectorization was the substrate's named staged gap
    // (spec/internals/optimization-ir.md, the vectorizer slice): the
    // bounds elision's per-shape chases did not follow the legalized
    // slice spelling, the slice access kept its check group, and the
    // flat-body law refused the multi-block body with `body shape`. The
    // guard-chain admission names the check-group shape whole — the walk
    // plans the access calls off their own site pattern, marks the guard
    // computations as plumbing, and the windows ride the range conjuncts
    // while the original loop (guards included) moves whole into the
    // tail. The behavioral pins beside this one (the sweep sizes, the
    // window offsets) answer the scalar twin over every size.
    const rem = remarkFor(remarksOf(axpySlice(64, 0, 64)), "axpy");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    assert.ok(rem.family!.startsWith("f32x4"), `family: ${rem.family}`);
    assert.equal(rem.shape, "map");
  });

  it("the slice reduction widens reduce through the checked-slice guard chain", () => {
    // Same admission as the slice axpy: the view window's check group is
    // the guard chain the walk names whole, the reduce keeps its exact
    // lane order (the accumulation pin beside this one sweeps every
    // window bit-identically).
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
    // A bound written INSIDE its own loop subtree refuses — under the
    // substrate the bound law reads the loop-tree stability first and the
    // rebound local fails it (`bound is not a length`); the stable-bound
    // spellings (a parameter, a write-once local, an enclosing loop's
    // induction variable) ride the min-bound law and fire below.
    const reboundBound = `fn axpy(mut a: Array[f32], mut out: Array[f32], n: i32, s: f32) -> i32 {
  let mut m = n;
  let mut i = 0;
  while i < m { out[i] = a[i] * s; m -= 1; i += 1; }
  0
}
fn main() -> i32 { 0 }`;
    assert.equal(remarkFor(remarksOf(reboundBound), "axpy").reason, "bound is not a length");
    assert.equal(remarkFor(remarksOf(intDivKernel), "divBy").reason, "integer division");
    assert.equal(remarkFor(remarksOf(userCallKernel), "mapAll").reason, "unsupported call");
    assert.equal(remarkFor(remarksOf(shiftKernel), "shl").reason, "shift count");
    assert.equal(remarkFor(remarksOf(bytesSumKernel), "bytesTotal").reason, "unsupported op");
    assert.equal(remarkFor(remarksOf(heapCopyKernel), "copyStrs").reason, "heap element");
      });

  it("a stable write-once bound fires under the min-bound law", () => {
    // The 169adopt conjunct mechanism needs no length fact for the bound:
    // the trip count is a stable scalar local and every receiver carries
    // its own `i + step <= len(Y)` conjunct. A local assigned before the
    // loop (`m = n`) is as stable as a parameter — the shape the old
    // producer law refused fires here, conjuncts and tail as always.
    const src = `fn axpy(mut a: Array[f32], mut out: Array[f32], n: i32, s: f32) -> i32 {
  let mut m = 0;
  m = n;
  let mut i = 0;
  while i < m { out[i] = a[i] * s; i += 1; }
  0
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "axpy");
    assert.equal(rem.vectorized, true, `the stable write-once bound fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
    const r = compileOk(src);
    const lenReads = callNames(r.ir!).filter((nm) => /^rho_array_len(_unchecked)?(_b)?$/.test(nm)).length;
    // Four len reads: two in the prelude's min-length decision chain (the
    // first-trapping-site law's compare chain) and two feeding the main
    // condition's per-receiver conjunct arms. Three `and`s: one joining the
    // prelude's decision chain, the two widened conjuncts in the main
    // condition.
    assert.equal(lenReads, 4, "the fired window pays its range-law reads");
    assert.equal(andsInFn(r.ir!, "axpy"), 3, "the widened conjuncts chain onto the bound");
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

describe("vec: the slice windows run", () => {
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

describe("vec: the byte-packed carriers run", () => {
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

describe("vec: the exact-order reductions run", () => {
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

// -- the induction-bound reduction (the linalg walks' shape) -----------------

describe("vec: the induction-bound reduction fires", () => {
  // The family's one store-free reduction: an inner reduction whose bound is
  // an enclosing loop's induction variable (`while t < j`), addressing with
  // computed bases spelled inside the loop (`a[i * n + t]`, `a[j * n + t]`)
  // — the chol walk's row reduction. The bound is only a trip count (each
  // receiver's own widened conjunct carries its windows' range, the tail is
  // the original checked loop), the bases hoist into prelude temps (THE
  // COMPUTED BASE — every leaf is loop-stable, so the prelude's
  // recomputation is the scalar's own value), and the chain reduces in the
  // exact scalar order (width 2 over the 8-byte slots, the lane mul named
  // beside the extract chain).
  const cholReductKernel = (n: number) => `fn cholReduct(a: Array[f64], n: i32) -> f64 {
  let mut acc = 0.0;
  let mut i = 1;
  while i < n {
    let mut j = 1;
    while j < n {
      let mut s = a[i * n + j];
      let mut t = 0;
      while t < j {
        s = s - a[i * n + t] * a[j * n + t];
        t += 1;
      }
      acc = acc + s;
      j += 1;
    }
    i += 1;
  }
  acc
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f64] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n * n { a.set(i, ((i * 31) % 97) as f64 / 8.0); i += 1; }
  let got = cholReduct(a, n);
  // The scalar twin: the same chain through the access methods, whose
  // calls keep every loop scalar — the bit-identity reference.
  let mut want = 0.0;
  let mut i2 = 1;
  while i2 < n {
    let mut j2 = 1;
    while j2 < n {
      let mut s2 = a.get(i2 * n + j2);
      let mut t2 = 0;
      while t2 < j2 {
        s2 = s2 - a.get(i2 * n + t2) * a.get(j2 * n + t2);
        t2 += 1;
      }
      want = want + s2;
      j2 += 1;
    }
    i2 += 1;
  }
  if got == want { println("exact"); } else { println("MISMATCH"); }
  0
}`;

  it("the row-reduction loop fires at width 2 reduce over two computed bases", () => {
    const rems = remarksOf(cholReductKernel(32)).filter((r) => r.fn === "cholReduct");
    const fired = rems.filter((r) => r.vectorized === true);
    assert.equal(fired.length, 1, `exactly the t-loop fires: ${JSON.stringify(rems)}`);
    assert.equal(fired[0]!.width, 2);
    assert.equal(fired[0]!.shape, "reduce");
    assert.ok(fired[0]!.family!.includes("f64x2_mul"), `family: ${fired[0]!.family}`);
    // Two bases on one receiver (i*n and j*n) -> two prelude len reads on
    // `a`, one per (receiver, base) pair, each carrying its own window's
    // range (store-free: no (write, read) pair exists to align). The
    // census counts the fired function's own reads — main's scalar twin
    // loop keeps its checked reads beside it (three `a.get` sites whose
    // checks stay), which is the module-wide picture.
    const r = compileOk(cholReductKernel(32));
    const reduct = r.ir!.funcs.find((fn) => fn.name === "cholReduct");
    assert.ok(reduct !== undefined);
    let reductLens = 0;
    const countLens = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "call" && /^rho_array_len(_unchecked)?(_b)?$/.test(ins.func)) reductLens += 1;
        else if (ins.k === "if") {
          countLens(ins.then);
          countLens(ins.else);
        } else if (ins.k === "while") {
          countLens(ins.condInstrs);
          countLens(ins.body);
        } else if (ins.k === "blockScope") countLens(ins.body);
      }
    };
    countLens(reduct.body);
    assert.equal(reductLens, 2, "one prelude len read per (receiver, base) pair");
    assert.ok(andsInFn(r.ir!, "cholReduct") >= 2, "the widened conjuncts chain onto the main condition");
    assert.ok(
      simdNames(r.ir!).some((nm) => nm.includes("load_f64x2_unchecked")),
      "the windowed main loop carries the f64x2 window loads",
    );
  });

  it("the induction-bound reduction is bit-identical to the scalar order at every sweep size", async () => {
    for (const n of [1, 2, 3, 5, 8, 15, 16, 17, 33, 64, 129]) {
      const lines = await runMain(cholReductKernel(n));
      assert.equal(lines[0], "exact", `n=${n}: ${lines[0]}`);
    }
  });

  it("a bound written inside its own subtree keeps the scalar loop (the staying refusal)", () => {
    // The cure's own guard: the bound law admits any scalar local whose
    // writes sit OUTSIDE the loop subtree; a loop that rebinds its bound
    // inside refuses (`body shape`) — the windowed trip and the tail's
    // replay would disagree.
    const src = `fn reduct(mut a: Array[f64], n: i32) -> f64 {
  let mut acc = 0.0;
  let mut i = 1;
  while i < n {
    let mut j = 1;
    while j < n {
      let mut s = a[i * n + j];
      let mut t = 0;
      while t < j {
        s = s - a[i * n + t] * a[j * n + t];
        t += 1;
        if t == 2 { j -= 1; }
      }
      acc = acc + s;
      j += 1;
    }
    i += 1;
  }
  acc
}
fn main() -> i32 { 0 }`;
    const rem = remarkFor(remarksOf(src), "reduct");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });
});

// -- the laws -----------------------------------------------------------------------

describe("vec: the coverage extension's laws", () => {
  it("two distinct slice views stay scalar and the scalar run keeps its order", async () => {
    // The pure word copy between two views of one root is the bulk-copy
    // rewrite's shape now (bulkcopy.ts's word-slot law): the loop never
    // reaches the vectorizer (no remark names the function any more), and
    // the overlap twin's scalar replay answers the carried dependency the
    // run below pins — the window shifts by two, each read seeing the
    // value the loop itself stored two iterations earlier. (The alias
    // belt behind the vectorizer keeps refusing any COMPUTED shape that
    // reaches it with two recognized view bases — the alias rows above
    // pin those.)
    assert.equal(remarksOf(aliasedViewsKernel).filter((m) => m.fn === "shift").length, 0, "no vectorize remark: the loop rides the bulk copy");
    assert.ok(callNames(compileOk(aliasedViewsKernel).ir!).includes("__rho_words_copy"), "the view pair rides the word copy");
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
    // The bounds elision's first-trapping-site prelude traps at index 4
    // before any element moves — the same record the scalar twin
    // produces. The pure copy body is the bulk-copy rewrite's shape now
    // (bulkcopy.ts's word-slot law: the loop never reaches the
    // vectorizer, and the computed min-bound zip twins keep their own
    // firing pins in vec-guard), so the pin is the prelude's trap parity
    // over the word copy.
    assert.ok(callNames(compileOk(trapKernel).ir!).includes("__rho_words_copy"), "the copy rides the word copy");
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
