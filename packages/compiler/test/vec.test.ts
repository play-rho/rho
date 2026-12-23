import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrModule, IrInstr } from "../src/ir.js";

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
 * - the item-99 widenings, each with its firing pin and its exactness leg:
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
 * - the refusals: a parameter bound (no len call, no length law), a
 *   constant-bound loop, an offset index, integer division, a byte add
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

/** Compile, run main(), assert the printed lines and zero leaks. */
async function runMain(source: string): Promise<string[]> {
  const result = compileOk(source);
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => {
    printed += t;
  });
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, "the run must be leak-free");
  return printed.split("\n");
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
    // The main loop's condition: the windowed `i + 4 <= end` spelling.
    let sawWindowCond = false;
    const walk = (instrs: IrInstr[]): void => {
      for (const ins of instrs) {
        if (ins.k === "while") {
          const last = ins.condInstrs[ins.condInstrs.length - 1]!;
          if (
            last.k === "binop" &&
            last.op === "le" &&
            last.wasm === "i32" &&
            ins.condInstrs.some((c) => c.k === "const" && Number(c.value) === 4)
          ) {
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
    assert.ok(sawWindowCond, "the main loop's condition is `i + 4 <= end` over a 4-step");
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
  it("a parameter bound has no length law: the zip over a plain count stays scalar", () => {
    // The bound must be a receiver's len call — a parameter count proves no
    // window in range, whatever proves the receivers. (The aliasing refusal
    // this shape used to also ride is gone: with a len bound the same zip
    // fires under the min-bound law below.)
    const r = compileOk(`fn add(mut a: Array[f32], mut b: Array[f32], mut c: Array[f32], n: i32) -> i32 {
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}
fn main() -> i32 { 0 }`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a conditional push keeps the scanned stretch's raw push (the staying refusal)", () => {
    // The item-99 widening admits presize's rewritten fill (the pre-sizing
    // constructor, the unchecked store loop, the one post-loop length
    // write) — a fill whose pushes presize could not take keeps the raw
    // push call, and the stretch refuses exactly as before.
    const r = compileOk(`fn main() -> i32 {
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
}`);
    assert.equal(simdNames(r.ir!).length, 0);
    assert.equal(whileCount(r.ir!), 2);
  });

  it("a constant-bound loop has no length law", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut j = 0;
  while j < 1024 {
    a.set(j, a.get(j) + 1.0);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("an offset index refuses (no second induction, no offsets)", () => {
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

  it("integer division refuses (no per-lane trap exists)", () => {
    const r = compileOk(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new(1024, 0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    a.set(j, a.get(j) / 2);
    j += 1;
  }
  0
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a byte add still refuses (the Bytes build's pushes sit in the scanned stretch — item 99's push-built length tracking; the i8x16 wrap map itself is exact)", () => {
    const r = compileOk(`fn main() -> i32 {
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
}`);
    assert.equal(simdNames(r.ir!).length, 0);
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
    const r = compileOk(`fn half(x: f32) -> f32 { x / 2.0 }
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

  it("a length-changing push in the scanned stretch refuses", () => {
    const r = compileOk(`fn main() -> i32 {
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
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a user call in the scanned stretch refuses", () => {
    const r = compileOk(`fn noise(x: i32) -> i32 { x * 3 }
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
}`);
    assert.equal(simdNames(r.ir!).length, 0);
  });

  it("a shorter sibling still traps at its own element (trap parity, the scalar tail's checks)", async () => {
    // The min-bound law bounds the MAIN loop's windows by len(b); the
    // elements past it execute in the tail — the original body with its
    // original checks — so the first trap is the original program's own
    // access, at the same element and span. The pre-widening refusal this
    // shape used to pin is gone: the loop fires, and an ill-sized sibling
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

// -- the item-99 widenings ----------------------------------------------------

describe("vec: the widenings fire", () => {
  it("the two-parameter zip fires under the min-bound law (the conjuncts + the prelude)", () => {
    // The zip the aliasing refusal used to turn away: a and b are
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
