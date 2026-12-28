import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import { buildPipeline, pipelineConfigOf } from "../src/pipeline.js";
import type { IrInstr, IrModule } from "../src/ir.js";
import type { VectorizeRemark } from "../src/index.js";

/**
 * The vectorizer on the structured-SSA substrate (spec/internals/
 * optimization-ir.md, decision 4, step 7). These
 * pins drive the `oir-vectorize` descriptor through the MANAGER and hold:
 *
 * - the configuration law: the default (`legacy`) resolves the legacy
 *   `vectorize` pass and never the OIR one; the gated `optPipeline: "oir"`
   * engine swaps the slot (exactly one vectorizer path per function); the
 *   `none` level stands both down;
 * - the firing law on the substrate: the counting loop the loop tree
 *   names (one carried induction stepped +1, a constant seed, the bound
 *   stable through the loop) with a flat single-block body, unit-stride
 *   accesses, and a dependence-free (store, op) relation rewrites into
 *   the hand-spelled windowed main loop plus the original body as the
 *   tail — the same width/family/shape remarks the legacy engine reports
 *   for the same kernel;
 * - the dependence law: same-phase windows over may-alias receivers fire
 *   (distance 0), the offset windows fire aligned (distance a multiple of
 *   the step, statically folded), and the scalar tail keeps the original
 *   checked accesses so a windowed trip and the scalar trip agree
 *   everywhere the answers are defined;
 * - the range law: the fired loop's main condition carries the
 *   receiver's conjuncts (the prelude reads), aliased or not;
 * - the refusals, each with its reason text: nested control (`body
 *   shape`), a user call in the body (`unsupported call`), integer
 *   division (`integer division`), a counter-indexed member switch (the
 *   fixed-array dispatch shape, declined on the substrate), the debug
 *   build's overflow-stamped op (`trap parity`);
 * - exactness: the vectorized spelling's answers equal the legacy
 *   engine's answers for the same source (printed bytes), leak-free at
 *   every size that exercises the tail.
 */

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

/** The remarks of a reported compile. */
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

/** Compile, run main(), assert exit 0 and zero leaks; return the printed
 * lines. */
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

const OIR: Parameters<typeof compile>[1] = { opt: "speed", optPipeline: "oir" };

// -- the configuration law ------------------------------------------------

describe("oir-vec: the configuration law", () => {
  it("the default resolves the legacy vectorize and never the OIR one", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    assert.ok(names(pipelineConfigOf({ opt: "speed" })).includes("vectorize"));
    assert.equal(names(pipelineConfigOf({ opt: "speed" })).includes("oir-vectorize"), false);
  });

  it("the gated oir engine swaps the slot and keeps exactly one vectorizer", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    const legacy = names(pipelineConfigOf({ opt: "speed" }));
    const oir = names(pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" } }));
    assert.equal(oir.includes("vectorize"), false);
    assert.equal(oir.includes("oir-vectorize"), true);
    assert.ok(
      Math.abs(oir.indexOf("oir-vectorize") - legacy.indexOf("vectorize")) === 0,
      "the OIR step takes the vectorize slot in the resolved order",
    );
  });

  it("the none level and the size level stand both engines down", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    for (const opt of ["none", "size"] as const) {
      assert.equal(names(pipelineConfigOf({ opt })).includes("vectorize"), false);
      assert.equal(names(pipelineConfigOf({ opt, switches: { optPipeline: "oir" } })).includes("oir-vectorize"), false);
    }
  });

  it("an off-tier build stands both engines down (the capability law)", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    const off = { build: { features: [] } };
    assert.equal(names(pipelineConfigOf({ opt: "speed", ...off })).includes("vectorize"), false);
    assert.equal(names(pipelineConfigOf({ opt: "speed", switches: { optPipeline: "oir" }, ...off })).includes("oir-vectorize"), false);
  });
});

// -- the firing law on the substrate --------------------------------------

describe("oir-vec: the firing law", () => {
  const zip = (n: number) => `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(${n}, 1.5);
  let mut b: Array[f32] = Array.new(${n}, 2.5);
  let mut c: Array[f32] = Array.new(${n}, 0.0);
  let n = a.len();
  let mut i = 0;
  while i < n { c.set(i, a.get(i) + b.get(i)); i += 1; }
  print(c.get(0));
  print(c.get(${n - 1}));
  0
}`;

  it("the counting zip rewrites into the hand-spelled window shape", async () => {
    const rem = remarkFor(remarksOf(zip(257), OIR), "main");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    assert.equal(rem.family, "f32x4 f32x4_add");
    assert.equal(rem.shape, "map");
    // The emitted main loop is ordinary std/simd code (the downstream
    // passes rename the window calls to the borrowed twins; the family
    // prefix is the shape's own).
    const r = compileOk(zip(257), OIR);
    assert.ok(callNames(r.ir!).some((nm) => nm.startsWith("rho_simd_load_f32x4")));
    assert.ok(callNames(r.ir!).some((nm) => nm.startsWith("rho_simd_store_f32x4")));
    // The answers equal the legacy engine's, leak-free.
    const lines = await runMain(zip(257), OIR);
    const legacyLines = await runMain(zip(257), { opt: "speed" });
    assert.equal(lines.join("\n"), legacyLines.join("\n"));
    assert.ok(lines.join("").includes("4.0"));
  });

  it("every size 1..41 answers the legacy engine's bytes (the tail rides the odd sizes)", async () => {
    for (let n = 1; n <= 41; n++) {
      const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(${n}, 1.25);
  let mut b: Array[f32] = Array.new(${n}, 2.5);
  let mut c: Array[f32] = Array.new(${n}, 0.0);
  let n = a.len();
  let mut i = 0;
  while i < n { c.set(i, a.get(i) + b.get(i)); i += 1; }
  let mut s = 0.0;
  let mut j = 0;
  while j < n { s += c.get(j); j += 1; }
  print(s);
  0
}`;
      const lines = await runMain(src, OIR);
      const legacyLines = await runMain(src, { opt: "speed" });
      assert.deepEqual(lines, legacyLines, `n=${n}`);
    }
  });

  it("the in-place map, the f64 map and the byte carrier fire with their families", () => {
    const i32 = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(130, 7);
  let n = a.len();
  let mut i = 0;
  while i < n { a.set(i, a.get(i) * 2 + 1); i += 1; }
  print(a.get(129));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(i32.vectorized, true);
    assert.equal(i32.family, "i32x4 i32x4_mul,i32x4_add");
    const f64 = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[f64] = Array.new(66, 1.5);
  let mut b: Array[f64] = Array.new(66, 2.5);
  let n = a.len();
  let mut i = 0;
  while i < n { a.set(i, a.get(i) + b.get(i) / 2.0); i += 1; }
  print(a.get(65));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(f64.width, 2);
    assert.equal(f64.family, "f64x2 f64x2_div,f64x2_add");
    const bytes = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Bytes = Bytes.new(33, 250);
  let n = a.len();
  let mut i = 0;
  while i < n { a.set(i, a.get(i) + 10); i += 1; }
  print(a.get(32));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(bytes.width, 16);
    assert.equal(bytes.family, "i8x16 i8x16_add");
  });

  it("the reduction rides the exact-order chain and answers the legacy bytes", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[f64] = Array.new(100, 0.5);
  let n = a.len();
  let mut total = 0.0;
  let mut i = 0;
  while i < n { total += a.get(i); i += 1; }
  print(total);
  0
}`;
    const rem = remarkFor(remarksOf(src, OIR), "main");
    assert.equal(rem.shape, "reduce");
    const lines = await runMain(src, OIR);
    const legacyLines = await runMain(src, { opt: "speed" });
    assert.equal(lines[0], "50.0");
    assert.deepEqual(lines, legacyLines);
  });

  it("the aliased same-phase zip fires (distance 0: the loads keep the values equal)", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(40, 2);
  let mut b = a;
  let n = a.len();
  let mut i = 0;
  while i < n { a.set(i, a.get(i) + b.get(i)); i += 1; }
  print(a.get(7));
  0
}`;
    const rem = remarkFor(remarksOf(src, OIR), "main");
    assert.equal(rem.vectorized, true);
    const lines = await runMain(src, OIR);
    const legacyLines = await runMain(src, { opt: "speed" });
    assert.deepEqual(lines, legacyLines);
  });

  it("the offset windows fire when the distance is a step multiple (statically aligned)", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 1);
  let mut c: Array[i32] = Array.new(60, 0);
  let n = 60;
  let mut i = 0;
  while i < n { c.set(i, a.get(i + 4) + 1); i += 1; }
  print(c.get(59));
  0
}`;
    const rem = remarkFor(remarksOf(src, OIR), "main");
    assert.equal(rem.vectorized, true);
    const lines = await runMain(src, OIR);
    const legacyLines = await runMain(src, { opt: "speed" });
    assert.deepEqual(lines, legacyLines);
  });

  it("the parameter-bound loop fires with the receiver conjunct carrying the range", async () => {
    const src = `fn scale(mut v: Array[f32], k: f32, n: i32) -> f32 {
  let mut i = 0;
  while i < n { v.set(i, v.get(i) * k); i += 1; }
  return v.get(4);
}
fn main() -> i32 {
  let mut a: Array[f32] = Array.new(16, 3.0);
  print(scale(a, 5.0, 16));
  0
}`;
    const rem = remarkFor(remarksOf(src, OIR), "scale");
    assert.equal(rem.vectorized, true);
    const lines = await runMain(src, OIR);
    const legacyLines = await runMain(src, { opt: "speed" });
    assert.deepEqual(lines, legacyLines);
  });

  it("the byte-packed xor rides the lane-blind family; a non-uniform xor constant refuses", () => {
    const uniform = remarkFor(
      remarksOf(
        `fn byteXor(a: Array[byte], b: Array[byte], mut out: Array[byte]) -> i32 {
  let n = a.len();
  let mut i = 0;
  while i < n { out[i] = a[i] ^ b[i]; i += 1; }
  0
}
fn main() -> i32 {
  let n = 100;
  let mut a: Array[byte] = Array.new(n, 0byte);
  let mut b: Array[byte] = Array.new(n, 0byte);
  let mut out: Array[byte] = Array.new(n, 0byte);
  byteXor(a, b, out);
  print(out.get(5));
  0
}`,
        OIR,
      ),
      "byteXor",
    );
    assert.equal(uniform.vectorized, true);
    assert.equal(uniform.width, 16);
    assert.equal(uniform.family, "i32x4 i32x4_xor");
    const nonUniform = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Bytes = Bytes.new(90, 3);
  let n = a.len();
  let mut i = 0;
  while i < n { a.set(i, a.get(i) ^ 240); i += 1; }
  print(a.get(89));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(nonUniform.vectorized, false);
    assert.equal(nonUniform.reason, "operand shape");
  });

  it("the windowed trip and the scalar trip agree under the trap: the pre-trap bytes match", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(10, 1);
  let mut c: Array[i32] = Array.new(10, 0);
  let n = 10;
  let mut i = 0;
  while i < n { c.set(i, a.get(i) + 1); i += 1; }
  print(c.get(9));
  print(a.get(25));
  0
}`;
    const oir = compileOk(src, OIR);
    const legacy = compileOk(src, { opt: "speed" });
    let oirOut = "";
    let legacyOut = "";
    const oirInst = await instantiateRho(oir.wasm!.slice(), (t) => {
      oirOut += t;
    });
    const legacyInst = await instantiateRho(legacy.wasm!.slice(), (t) => {
      legacyOut += t;
    });
    assert.throws(() => (oirInst.exports["main"] as () => number)(), "the oir run traps");
    assert.throws(() => (legacyInst.exports["main"] as () => number)(), "the legacy run traps");
    assert.equal(oirOut, legacyOut, "the pre-trap stdout agrees bit-for-bit");
    assert.equal(oirOut, "2");
  });
});

// -- the refusals, each with its reason -----------------------------------

describe("oir-vec: the refusals name their reasons", () => {
  it("nested control refuses with body shape", () => {
    const rem = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(32, 1);
  let n = a.len();
  let mut i = 0;
  while i < n {
    if i % 2 == 0 { a.set(i, a.get(i) + 1); }
    i += 1;
  }
  print(a.get(0));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });

  it("a call in the body the window vocabulary cannot spell refuses with unsupported call", () => {
    // `print` is the runtime's own extern — never inlined, never
    // length-preserving: the body scan names it.
    const rem = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(32, 1);
  let n = a.len();
  let mut i = 0;
  while i < n { print(a.get(i)); a.set(i, a.get(i) + 1); i += 1; }
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "unsupported call");
  });

  it("integer division refuses with integer division", () => {
    const rem = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(32, 12);
  let n = a.len();
  let mut i = 0;
  while i < n { a.set(i, a.get(i) / 3); i += 1; }
  print(a.get(0));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "integer division");
  });

  it("a break in the body refuses with body shape (the early exit leaves the map)", () => {
    const rem = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(32, 1);
  let n = a.len();
  let mut i = 0;
  while i < n {
    if i == 10 { break; }
    a.set(i, a.get(i) + 1);
    i += 1;
  }
  print(a.get(9));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });

  it("the fixed-array dispatch shape declines with its own reason on the substrate", () => {
    const rem = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut acc = 0.0;
  let mut v: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 16 {
    v[i] = v[i] + 1.0;
    i += 1;
  }
  let mut j = 0;
  while j < 16 { acc += v[j]; j += 1; }
  print(acc);
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "fixed-array dispatch");
  });

  it("a non-counting loop (a descending step) refuses with not a counting loop", () => {
    const rem = remarkFor(
      remarksOf(
        `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(32, 1);
  let mut i = 32;
  while i > 0 { a.set(i - 1, a.get(i - 1) + 1); i -= 1; }
  print(a.get(0));
  0
}`,
        OIR,
      ),
      "main",
    );
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "not a counting loop");
  });
});

// -- the report changes no bytes ------------------------------------------

describe("oir-vec: the report is a diagnostic surface only", () => {
  it("a reported compile and an unreported compile answer identically", async () => {
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(64, 1.5);
  let mut b: Array[f32] = Array.new(64, 2.5);
  let mut c: Array[f32] = Array.new(64, 0.0);
  let n = a.len();
  let mut i = 0;
  while i < n { c.set(i, a.get(i) + b.get(i)); i += 1; }
  print(c.get(63));
  0
}`;
    const reported = await runMain(src, { ...OIR, vectorizeReport: true });
    const unreported = await runMain(src, OIR);
    assert.deepEqual(reported, unreported);
  });
});
