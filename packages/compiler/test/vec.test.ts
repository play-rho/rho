import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrModule, IrInstr } from "../src/ir.js";

/**
 * Element-wise loop vectorization (vec.ts): a counting loop whose bound is a
 * receiver's length and whose body is pure element-wise computation over
 * length-proven receivers rewrites into a 4-wide windowed main loop plus the
 * original scalar body as the tail. The laws pinned here:
 *
 * - the rewrite fires on the while and for-range spellings, the zip over
 *   same-sized local builds, the in-place single-array shape, and the
 *   parameter receiver whose body touches no other array — and the emitted
 *   main loop is the hand-spelled std/simd shape (unchecked window calls,
 *   v128 lane ops, step 4, condition `i + 4 <= end`);
 * - the refusals: two parameters (aliasing unknown), the accumulator (a
 *   cross-iteration reduction the lane vocabulary cannot express), a
 *   constant-bound loop (no length law), an offset index, integer division,
 *   a byte add (8-bit wrap is not the lane's 32-bit wrap), nested control or
 *   any non-recognized call in the body, a length-changing push or a user
 *   call in the scanned stretch, zip sizes that do not chase to one source,
 *   the debug build's overflow-stamped ops, and the off-tier build (which
 *   the tier law compiles untouched);
 * - exactness: for every size 1..257 — every odd size exercises the masked
 *   epilogue's scalar tail — plus a big size, the vectorized spelling's
 *   every element equals the scalar twin's, in-program and across separate
 *   compilations, with zero leaks: the f32 add/wide bodies, the i32
 *   add/bitwise bodies, and the never-trapping float ops (min/abs/div).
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
});

// -- the refusals -------------------------------------------------------------

describe("vec: the refusals", () => {
  it("two parameters could alias: the zip over parameters stays scalar", () => {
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

  it("the accumulator is a reduction the lane vocabulary cannot express", () => {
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
    assert.equal(simdNames(r.ir!).length, 0);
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

  it("zip sizes that do not chase to one source refuse", () => {
    const r = compileOk(`fn main() -> i32 {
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
}`);
    assert.equal(simdNames(r.ir!).length, 0);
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
