import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  instantiateRho,
  TRAP_RECORD_ADDR,
} from "../src/index.js";

/**
 * The abstraction-tax shapes' differential pins — the acceptance half the
 * shapes' own files do not already carry. The ratio pins (V8 and wasmtime)
 * live in taxes-parity.test.ts, the IR reviews beside their cures
 * (field-path-bind.test.ts, leaf-borrow-inline.test.ts,
 * oir-bounds.test.ts), and the field-path, generic-leaf and
 * parameter-bound shapes' opt-level differentials live with those same
 * files. What stayed open is the differential face of:
 *   - the monomorphized TRAIT leaf (cure 2's trait face — the generic
 *     leaf's none-vs-speed differential rides leaf-borrow-inline.test.ts,
 *     the trait face's did not exist);
 *   - the wrapper chain and the non-capturing closure walk (the
 *     abstraction-free acceptance line — the fold changes which code
 *     runs, never what it answers, and no pin held the unfolded levels to
 *     the folded one).
 *
 * The law, per shape: the stdout bytes are identical at `--opt none`,
 * `--opt size` and the default (`speed`), the balance verifier holds at
 * every level, `__rho_live_objects()` answers 0 after every clean run,
 * and an out-of-bounds access through the cured spelling traps at the
 * same first site at every level — the trap record's words (kind, index,
 * length, offset and the message words) agree, and the stdout written
 * before the failure agrees bit for bit. The checksums ride `toBits`
 * relayed through i64: equal printed digits are equal float bit patterns,
 * so the pins carry exact float behavior across the levels the way the
 * corpus's differential matrix carries printed float bytes.
 *
 * The SIMD build axis rides here at the unit level too, for the shapes
 * the corpus matrix does not carry: the vectorizer reaches the tax
 * shapes' loops (the read-only field-path walk's reduction window among
 * them), so each reference shape compiles with the default build and with
 * the SIMD feature surface off and the two builds must print identical
 * checksum bytes and run leak-free. The corpus-wide six-configuration
 * sweep stays the gate lane's (tools/diffmatrix.mjs); these pins hold
 * only the shapes' own rows.
 */

/** Every opt level the unit-level differential law names. `speed` is the
 * default; the explicit spelling compiles to the same pipeline. */
const LEVELS = [
  { opt: "none" as const, name: "none" },
  { opt: "size" as const, name: "size" },
  { opt: "speed" as const, name: "speed" },
];

// ---------------------------------------------------------------------------
// Cure 2's trait face: the axpy loop through the monomorphized Dtype leaf.
// (The reference record's shape-2 spelling; the same body taxes-parity
// times and leaf-borrow-inline reviews.)
// ---------------------------------------------------------------------------

const TRAIT_HELP = `
trait Dtype {
  fn load(mut self, a: Array[f32], i: i32) -> f32;
  fn store(mut self, mut a: Array[f32], i: i32, v: f32);
}

struct F32D {
  pad: i32,
}

impl Dtype for F32D {
  fn load(mut self, a: Array[f32], i: i32) -> f32 {
    return a[i];
  }

  fn store(mut self, mut a: Array[f32], i: i32, v: f32) {
    a[i] = v;
  }
}

fn axpyD[Dt: Dtype](mut y: Array[f32], x: Array[f32], alpha: f32, n: i32, mut d: Dt) {
  let mut i = 0;
  while i < n {
    d.store(y, i, d.load(y, i) + alpha * d.load(x, i));
    i += 1;
  }
}
`;

const TRAIT_RUN = `
${TRAIT_HELP}
fn main() -> i32 {
  let n = 4096;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let d = F32D { pad: 0 };
  let mut r = 0;
  while r < 4 {
    axpyD(y, x, alpha, n, d);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y[k].toBits() as i64);
    k += 1;
  }
  println("ck=\${ck}");
  0
}
`;

/** The trap rides the leaf: the walk stays in range, the one call past the
 * length is the first and only out-of-range access — at `none` through the
 * real monomorphized call, at `speed` through the leaf the inline folded
 * flat. The first trapping site is the source's own, either way. */
const TRAIT_TRAP = `
${TRAIT_HELP}
fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 0.5);
  let mut d = F32D { pad: 0 };
  let mut i = 0;
  while i < n {
    let _ = d.load(a, i);
    i += 1;
  }
  let _ = d.load(a, n);
  0
}
`;

// ---------------------------------------------------------------------------
// The wrapper chain and the non-capturing closure walk (the taxes-parity
// shapes): the fold moves the operations into the caller's loop; the
// unfolded levels run the real calls. One answer, three levels.
// ---------------------------------------------------------------------------

const CHAIN_HELP = `
fn mapInto(mut out: Array[f32], src: Array[f32], f: (f32) -> f32) {
  let n = src.len();
  let mut i = 0;
  while i < n {
    out[i] = f(src[i]);
    i += 1;
  }
}

fn zipInto(mut out: Array[f32], a: Array[f32], b: Array[f32], f: (f32, f32) -> f32) {
  let n = a.len();
  let mut i = 0;
  while i < n {
    out[i] = f(a[i], b[i]);
    i += 1;
  }
}
`;

const CHAIN_RUN = `
${CHAIN_HELP}
fn double(x: f32) -> f32 {
  return x * 2.0;
}

fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 1.5);
  let mut out: Array[f32] = Array.new(n, 0.0);
  mapInto(out, a, double);
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (out[i].toBits() as i64);
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;

const CLOSURE_RUN = `
${CHAIN_HELP}
fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 1.5);
  let b: Array[f32] = Array.new(n, 2.5);
  let mut out: Array[f32] = Array.new(n, 0.0);
  zipInto(out, a, b, fn(x: f32, y: f32) -> f32 { x + y });
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (out[i].toBits() as i64);
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;

/** The trap through the chain: the core reads `a[i + 1]`, so the final
 * iteration reads one past the length. At `none` the core is a real frame;
 * at `speed` the whole chain splices into the loop. The first trapping
 * site is the same read either way. */
const CHAIN_TRAP = `
fn coreAt(a: Array[f32], i: i32, k: f32) -> f32 {
  let x = a[i];
  let y = a[i + 1];
  return (x + y) * k;
}

fn mapInto(mut out: Array[f32], src: Array[f32], k: f32) -> bool {
  if out.len() != src.len() {
    return false;
  }
  let n = src.len();
  let mut i = 0;
  while i < n {
    out[i] = coreAt(src, i, k);
    i += 1;
  }
  return true;
}

fn main() -> i32 {
  let n = 16;
  let a: Array[f32] = Array.new(n, 1.5);
  let mut out: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < 2 {
    if !mapInto(out, a, 2.0) {
      return 1;
    }
    r += 1;
  }
  0
}
`;

// ---------------------------------------------------------------------------
// The SIMD build axis: the vectorizer reaches the tax shapes' loops, so the
// feature surface on and off must answer the same bytes. The read-only
// field-path walk is the shape the reduction window vectorizes; the trait
// axpy and the parameter-bound walker ride beside it.
// ---------------------------------------------------------------------------

const FIELD_RO_SIMD = `
struct Buf {
  data: Array[f32],
}

fn filled(n: i32, v: f32) -> Buf {
  Buf { data: Array.new(n, v) }
}

fn main() -> i32 {
  let n = 4096;
  let y = filled(n, 1.25);
  let mut s: f32 = 0.0;
  let mut r = 0;
  while r < 4 {
    s = 0.0;
    let mut i = 0;
    while i < n {
      s = s + y.data[i];
      i += 1;
    }
    r += 1;
  }
  let ck: i64 = s.toBits() as i64;
  println("ck=\${ck}");
  0
}
`;

const PARAM_SIMD = `
fn axpyParam(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}
fn main() -> i32 {
  let n = 4096;
  let x: Array[f32] = Array.new(n, 0.5);
  let mut y: Array[f32] = Array.new(n, 1.25);
  let alpha: f32 = 1.25;
  let mut r = 0;
  while r < 4 {
    axpyParam(y, x, alpha, n);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut k = 0;
  while k < n {
    ck = ck + (y[k].toBits() as i64);
    k += 1;
  }
  println("ck=\${ck}");
  0
}
`;

describe("taxes-differential: the shapes answer identically with the SIMD surface on and off", () => {
  it("the vectorizable shapes print identical checksum bytes with the SIMD feature on and off", async () => {
    for (const [name, source] of [
      ["the read-only field-path walk", FIELD_RO_SIMD],
      ["the trait axpy", TRAIT_RUN],
      ["the parameter-bound walker", PARAM_SIMD],
    ] as const) {
      const on = await runAtLevel(source, {}, `${name}, simd on`);
      const off = await runAtLevel(source, { build: { features: [] } }, `${name}, simd off`);
      assert.equal(on.length > 0, true, `${name}: the run must print its checksum`);
      assert.equal(on, off, `${name}: the simd-on and simd-off builds must print identical bytes`);
    }
  });
});

// ---------------------------------------------------------------------------
// The pins.
// ---------------------------------------------------------------------------

/** Compile + run main at one level, asserting the build, the balance
 * verifier, the exit and the zero-live-objects law; answering the stdout
 * bytes. */
async function runAtLevel(
  source: string,
  opts: Parameters<typeof compile>[1],
  label: string,
): Promise<string> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, `${label}: ${JSON.stringify(result.diagnostics)}`);
  assert.ok(result.rcVerify?.ok, `${label}: the balance verifier must hold`);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  const rc = (instance.exports["main"] as () => number)();
  assert.equal(rc, 0, `${label}: main returned ${rc}`);
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, `${label}: the run must be leak-free`);
  return out;
}

/** Compile + run main at one level without asserting the exit: answering
 * how the run ended and, on a trap, the record's words. */
async function trapView(
  source: string,
  opts: Parameters<typeof compile>[1],
): Promise<{ ended: "returned" | "trap"; out: string; record: number[] | undefined }> {
  const result = compile(source, opts);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
    out += chunk;
  });
  try {
    (instance.exports["main"] as () => unknown)();
    return { ended: "returned", out, record: undefined };
  } catch {
    const mem = (instance.exports["memory"] as WebAssembly.Memory | undefined) ??
      (instance.exports["mem"] as WebAssembly.Memory | undefined);
    const record = mem !== undefined
      ? [0, 4, 8, 12, 16, 20].map((o) => new DataView(mem.buffer).getInt32(TRAP_RECORD_ADDR + o, true))
      : undefined;
    return { ended: "trap", out, record };
  }
}

describe("taxes-differential: the trait leaf answers identically at every opt level", () => {
  it("the axpy-through-leaf run prints identical checksum bytes at none, size and speed, leak-free at each", async () => {
    const outs: string[] = [];
    for (const level of LEVELS) {
      outs.push(await runAtLevel(TRAIT_RUN, { opt: level.opt }, `opt ${level.name}`));
    }
    assert.equal(outs[0]!.length > 0, true, "the run must print its checksum");
    assert.equal(outs[0], outs[1], "the none and size builds must print identical bytes");
    assert.equal(outs[1], outs[2], "the size and speed builds must print identical bytes");
  });

  it("the out-of-bounds read through the leaf records the same first trapping site at every level", async () => {
    const views = [];
    for (const level of LEVELS) {
      views.push(await trapView(TRAIT_TRAP, { opt: level.opt }));
    }
    for (const [i, v] of views.entries()) {
      assert.equal(v.ended, "trap", `the opt ${LEVELS[i]!.name} build must trap at the out-of-bounds read`);
      assert.equal(v.record![0], 1, "the kind word is the dense-index trap");
      assert.equal(v.record![1], v.record![2], "the first out-of-range index equals the length");
    }
    assert.deepEqual(views[0]!.record, views[1]!.record, "the none and size records must agree word for word");
    assert.deepEqual(views[1]!.record, views[2]!.record, "the size and speed records must agree word for word");
    assert.equal(views[0]!.out, views[1]!.out, "the pre-trap stdout must agree (none vs size)");
    assert.equal(views[1]!.out, views[2]!.out, "the pre-trap stdout must agree (size vs speed)");
  });
});

describe("taxes-differential: the wrapper chain and the closure walk answer identically at every opt level", () => {
  it("the folded chain (speed) and the unfolded chain (none, size) print identical checksum bytes", async () => {
    const outs: string[] = [];
    for (const level of LEVELS) {
      outs.push(await runAtLevel(CHAIN_RUN, { opt: level.opt }, `chain, opt ${level.name}`));
    }
    assert.equal(outs[0], outs[1], "the none and size builds must print identical bytes");
    assert.equal(outs[1], outs[2], "the size and speed builds must print identical bytes");
  });

  it("the non-capturing closure walk prints identical checksum bytes at every level", async () => {
    const outs: string[] = [];
    for (const level of LEVELS) {
      outs.push(await runAtLevel(CLOSURE_RUN, { opt: level.opt }, `closure, opt ${level.name}`));
    }
    assert.equal(outs[0], outs[1], "the none and size builds must print identical bytes");
    assert.equal(outs[1], outs[2], "the size and speed builds must print identical bytes");
  });

  it("the out-of-bounds read through the chain records the same first trapping site at every level", async () => {
    const views = [];
    for (const level of LEVELS) {
      views.push(await trapView(CHAIN_TRAP, { opt: level.opt }));
    }
    for (const [i, v] of views.entries()) {
      assert.equal(v.ended, "trap", `the opt ${LEVELS[i]!.name} build must trap at the out-of-bounds read`);
      assert.equal(v.record![0], 1, "the kind word is the dense-index trap");
      assert.equal(v.record![1], v.record![2], "the first out-of-range index equals the length");
    }
    assert.deepEqual(views[0]!.record, views[1]!.record, "the none and size records must agree word for word");
    assert.deepEqual(views[1]!.record, views[2]!.record, "the size and speed records must agree word for word");
    assert.equal(views[0]!.out, views[1]!.out, "the pre-trap stdout must agree (none vs size)");
    assert.equal(views[1]!.out, views[2]!.out, "the pre-trap stdout must agree (size vs speed)");
  });
});
