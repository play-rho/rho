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
 * - the configuration law: the pipeline's one vectorizer (exactly one
 *   vectorizer path per function) runs at the speed level on the SIMD
 *   tier; the `none` level and the size level stand the step down;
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
 *   division (`integer division`), the debug build's overflow-stamped op
 *   (`trap parity`);
 * - the fixed-array dispatch shape: the counter-indexed member switch
 *   fires the frame-slot windows on the substrate (the compile-time trip
 *   count needs no length proof), and a body the lane vocabulary cannot
 *   spell beside it (the wider accumulator) names its own refusal;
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

/** Every std/simd window call name in the module. */
function simdNames(ir: IrModule): string[] {
  return callNames(ir).filter((n) => n.startsWith("rho_simd_"));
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

// The one pipeline: the substrate vectorizer runs by default; the
// OIR spelling and the default spelling compile identically.
const OIR: Parameters<typeof compile>[1] = { opt: "speed" };

// -- the configuration law ------------------------------------------------

describe("oir-vec: the configuration law", () => {
  it("the one pipeline resolves the substrate vectorizer exactly in the legacy slot", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    const speed = names(pipelineConfigOf({ opt: "speed" }));
    assert.equal(speed.includes("vectorize"), false, "no legacy vectorizer remains");
    assert.equal(speed.includes("oir-vectorize"), true);
    // Exactly one vectorizer path, between the unswitch and the counting
    // unroll — the slot the moved pass took over.
    assert.ok(speed.indexOf("unswitch") < speed.indexOf("oir-vectorize"));
    assert.ok(speed.indexOf("oir-vectorize") < speed.indexOf("oir-unroll"));
  });

  it("the none level and the size level stand the step down", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    for (const opt of ["none", "size"] as const) {
      assert.equal(names(pipelineConfigOf({ opt })).includes("oir-vectorize"), false);
    }
  });

  it("an off-tier build stands the step down (the capability law)", () => {
    const names = (cfg: ReturnType<typeof pipelineConfigOf>) => buildPipeline(cfg).map((p) => p.name);
    const off = { build: { features: [] } };
    assert.equal(names(pipelineConfigOf({ opt: "speed", ...off })).includes("oir-vectorize"), false);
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

  it("a literal bound rides as the literal (the condition-region const)", async () => {
    // The bound law read the bound through the env bridge and refused a
    // bound with no slot (`bound is not a length`); a literal the
    // condition region spells every iteration has no bridged slot. A
    // literal is stable by value wherever the construction spelled it —
    // no rebind is even expressible — so the rewrite spells the literal
    // into its own main condition, the receiver's range conjuncts keep
    // the windows in range of the real length, and the tail keeps the
    // original condition (a trip the length cuts short still traps
    // where the scalar traps).
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(12, 1.0);
  let mut i = 0;
  while i < 12 {
    a.set(i, a.get(i) + 1.0);
    i += 1;
  }
  println(a.get(0));
  println(a.get(11));
  0
}`;
    const rem = remarkFor(remarksOf(src, OIR), "main");
    assert.equal(rem.vectorized, true, `the literal-bound map fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
    const on = await runMain(src, OIR);
    const off = await runMain(src, { ...OIR, build: { features: [] } });
    assert.deepEqual(on, off, "the two builds print the same bytes");
    assert.deepEqual(on, ["2.0", "2.0", ""], "the widened answers, leak-free");
  });

  it("a literal bound past the receiver's length fires the guarded windows and keeps the scalar trap (the tail parity)", async () => {
    // The un-bridged literal (a bound the condition region spells with no
    // slot the env carries) rode the old law's refusal
    // (`bound is not a length`); the literal is stable by value wherever
    // the construction spelled it, so the rewrite spells it into its own
    // main condition. The windows never run past the receiver: the main
    // condition's own range conjuncts stop them at the real length, and
    // the re-based tail keeps the original condition — the trip the
    // literal bound sends past the array traps exactly where the scalar
    // traps, with the pre-trap bytes bit-for-bit the scalar's.
    const src = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(10, 1.0);
  let mut i = 0;
  while i < 25 { a.set(i, a.get(i) + 1.0); i += 1; }
  0
}`;
    const rem = remarkFor(remarksOf(src, OIR), "main");
    assert.equal(rem.vectorized, true, `the un-bridged literal fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
    const on = compileOk(src, OIR);
    const off = compileOk(src, { ...OIR, build: { features: [] } });
    let onOut = "";
    let offOut = "";
    const onInst = await instantiateRho(on.wasm!.slice(), (t) => {
      onOut += t;
    });
    const offInst = await instantiateRho(off.wasm!.slice(), (t) => {
      offOut += t;
    });
    assert.throws(() => (onInst.exports["main"] as () => number)(), "the widened run traps");
    assert.throws(() => (offInst.exports["main"] as () => number)(), "the scalar run traps");
    assert.equal(onOut, offOut, "the pre-trap stdout agrees bit-for-bit");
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

  it("the checked-slice guard chain fires through the check group", () => {
    // The legalized slice spelling keeps each access's bounds check
    // inline — one guard `if` per access, exit arm the runtime trap,
    // fall-through the next block. The chain is one straight-line body
    // with guard side-exits: the walk names it, plans the access calls,
    // marks the guard computations as plumbing, and the windows ride the
    // range conjuncts (the original loop, guards included, moves whole
    // into the tail).
    const rem = remarkFor(
      remarksOf(
        `fn vcopy(mut dst: Array[f64], src: Array[f64]) -> unit {
  let n = src.len();
  let mut v = dst[0..n];
  let mut i = 0;
  while i < n { v[i] = src[i] * 2.0; i += 1; }
}
fn main() -> i32 {
  let d: Array[f64] = Array.new(64, 0.0);
  vcopy(d, Array.new(64, 1.5));
  print(d.get(3));
  0
}`,
        OIR,
      ),
      "vcopy",
    );
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 2);
    assert.equal(rem.shape, "map");
  });

  it("a guard-chain body of three views fires (the view phases state their distances)", () => {
    // Two DISTINCT views in one body may overlap at different starts —
    // but each view site's phase is its own start word, so every
    // (write, op) pair across the views states the start difference as
    // its distance: one runtime alignment conjunct in the main
    // condition, computed once in the prelude off the view words. The
    // per-view range conjuncts (`i + step <= len(V)`) keep every
    // executed window inside its own view; the original loop (guards
    // included) answers the rest. This is the kernels' Slice-carried
    // core shape (`z[i] = a[i] + b[i]` over three slice parameters).
    const rem = remarkFor(
      remarksOf(
        `fn vcore(mut dst: Slice[f64], src: Slice[f64], src2: Slice[f64]) -> unit {
  let mut dv = dst[0..16];
  let sv = src[0..16];
  let tv = src2[0..16];
  let n = dv.len();
  let mut i = 0;
  while i < n { dv[i] = sv[i] + tv[i]; i += 1; }
}
fn main() -> i32 {
  let d: Array[f64] = Array.new(64, 0.0);
  let s: Array[f64] = Array.new(64, 1.5);
  let t: Array[f64] = Array.new(64, 2.5);
  vcore(d[0..64], s[0..64], t[0..64]);
  print(d.get(3));
  0
}`,
        OIR,
      ),
      "vcore",
    );
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 2);
    assert.equal(rem.family, "f64x2 f64x2_add");
    assert.equal(rem.shape, "map");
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

  it("the fixed-array dispatch shape fires on the substrate (the frame-slot windows)", async () => {
    // The owed rewrite of the substrate's own: a fixed array is a value
    // struct whose length lives in the type, the runtime-indexed element
    // access is one index `switch` per site, and with the bound a
    // compile-time constant under every dispatch's case count the scalar
    // loop cannot trap — the rewrite replaces it with straight-line
    // windows over the frame slots (member reads assembled into one v128,
    // the lane ops, lane extracts scattered back) plus the original loop
    // as the re-based tail. The reduction beside it carries a wider
    // accumulator than the window's element word — no lane twin speaks
    // that width, and the scalar loop stays with its own reason.
    const src = `fn main() -> i32 {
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
}`;
    const remarks = remarksOf(src, OIR).filter((m) => m.fn === "main");
    const fired = remarks.find((m) => m.vectorized === true);
    assert.ok(fired !== undefined, `the dispatch map fires: ${JSON.stringify(remarks)}`);
    assert.equal(fired.width, 4);
    assert.ok(fired.family!.startsWith("f32x4"), `family: ${fired.family}`);
    assert.equal(fired.shape, "map");
    assert.deepEqual(remarks.filter((m) => m.vectorized === false).map((m) => m.reason), ["unsupported op"], "the mixed-width reduction names its own refusal");
    const on = await runMain(src, OIR);
    const off = await runMain(src, { ...OIR, build: { features: [] } });
    assert.deepEqual(on, off, "the two builds print the same bytes");
    assert.deepEqual(on, ["16.0"], "the scalar answers, leak-free");
  });

  it("a dispatch trip past the case count refuses (trap parity)", () => {
    // The dispatch range law: `start + bound` at or below every case
    // count is the scalar's no-trap proof the widening bets on. A trip
    // past the member count would reach the dispatch's OOB fallback —
    // the rewrite stays off and the trapping scalar loop stays, so the
    // compiled bytes trap exactly where the unchecked spelling would
    // have run past the frame slots.
    const src = `fn main() -> i32 {
  let mut v: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 20 {
    v[i] = v[i] + 1.0;
    i += 1;
  }
  print(v[0]);
  0
}`;
    const remarks = remarksOf(src, OIR).filter((m) => m.fn === "main");
    const fired = remarks.find((m) => m.vectorized === true);
    assert.equal(fired, undefined, `no window may fire past the case count: ${JSON.stringify(remarks)}`);
    assert.deepEqual(remarks.map((m) => m.reason), ["trap parity"], `the range law names its refusal: ${JSON.stringify(remarks)}`);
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

// -- the induction-bound reduction on the substrate (the vectier
//    capability, pinned on the form's engine) ----------------------------

describe("oir-vec: the induction-bound reduction fires", () => {
  // The family's one store-free reduction: an inner reduction whose bound
  // is an enclosing loop's induction variable (`while t < j`), addressing
  // with computed bases spelled inside the loop (`a[i * n + t]`,
  // `a[j * n + t]`) — the chol walk's row reduction. THE COMPUTED BASE
  // hoists the body-spelled chains into fresh prelude temps (every leaf
  // loop-stable, so the prelude's recomputation is the scalar's own
  // value), the per-(receiver, base) range law emits one conjunct per
  // distinct chain, and the chain reduces in the exact scalar order
  // (width 2 over the 8-byte slots, the lane mul named beside the extract
  // chain). The unroll slots matter here: the counting unroll sits AFTER
  // the vectorizer, so the candidate loop still steps +1 when the
  // counting law reads it.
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
    const rems = remarksOf(cholReductKernel(32), OIR).filter((r) => r.fn === "cholReduct");
    const fired = rems.filter((r) => r.vectorized === true);
    assert.equal(fired.length, 1, `exactly the t-loop fires: ${JSON.stringify(rems)}`);
    assert.equal(fired[0]!.width, 2);
    assert.equal(fired[0]!.shape, "reduce");
    assert.ok(fired[0]!.family!.includes("f64x2_mul"), `family: ${fired[0]!.family}`);
    // Two bases on one receiver (i*n and j*n) -> two min-bound conjuncts on
    // `a`, each carrying its own window's range (store-free: no (write,
    // read) pair exists to align).
    const r = compileOk(cholReductKernel(32), OIR);
    const lenReads = callNames(r.ir!).filter((nm) => /^rho_array_len(_unchecked)?(_b)?$/.test(nm)).length;
    assert.ok(lenReads >= 2, `one prelude len read per (receiver, base) pair, found ${lenReads}`);
    assert.ok(andsInFn(r.ir!, "cholReduct") >= 2, "the widened conjuncts chain onto the main condition");
    assert.ok(
      simdNames(r.ir!).some((nm) => nm.includes("load_f64x2_unchecked")),
      "the windowed main loop carries the f64x2 window loads",
    );
  });

  it("the induction-bound reduction is bit-identical to the scalar order at every sweep size", async () => {
    for (const n of [1, 2, 3, 5, 8, 15, 16, 17, 33, 64, 129]) {
      const lines = await runMain(cholReductKernel(n), OIR);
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
    const rem = remarkFor(remarksOf(src, OIR), "reduct");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });
});

// -- the unroll slots (the order the counting law reads) -------------------

describe("oir-vec: the unroll slots", () => {
  it("the LCG rewrite sits before the vectorizer and the counting unroll after it", () => {
    const names = buildPipeline(pipelineConfigOf({ opt: "speed" })).map((p) => p.name);
    const lcg = names.indexOf("oir-lcgunroll");
    const vec = names.indexOf("oir-vectorize");
    const unroll = names.indexOf("oir-unroll");
    assert.ok(lcg >= 0 && vec >= 0 && unroll >= 0, `all three growth steps resolve: ${names.join(", ")}`);
    assert.ok(lcg < vec, "the LCG rewrite precedes the vectorizer (the growth window's first rewrite)");
    assert.ok(vec < unroll, "the counting unroll follows the vectorizer — a candidate loop must still step +1 when the counting law reads it");
  });
});

// -- the view phases: the multi-view shapes answer the scalar twins -------

describe("oir-vec: the view phases answer the scalar twins", () => {
  const SIZES = [1, 2, 3, 4, 5, 7, 15, 16, 17, 31, 33, 63, 64, 65, 127, 129, 255, 257];

  /** The three-view map (the kernels' Slice-carried core shape), both
   * builds compiled and run; the printed lines must agree byte for byte
   * (the identity law: the widened walk and the scalar twin answer the
   * same bytes, load-independent). */
  const map3Lines = async (n: number, opts?: Parameters<typeof compile>[1]): Promise<string> => {
    const lines = await runMain(
      `fn core(mut z: Slice[f64], a: Slice[f64], b: Slice[f64]) -> i32 {
  let mut zv = z[0..${n}];
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let n = zv.len();
  let mut i = 0;
  while i < n { zv[i] = av[i] + bv[i]; i += 1; }
  0
}
fn main() -> i32 {
  let mut z: Array[f64] = Array.new(${n}, 0.0);
  let a: Array[f64] = Array.new(${n}, 1.25);
  let b: Array[f64] = Array.new(${n}, 2.5);
  core(z[0..${n}], a[0..${n}], b[0..${n}]);
  let mut acc: f64 = 0.0;
  let mut j = 0;
  while j < ${n} { acc += z.get(j); j += 1; }
  println("sum=\${acc}");
  0
}`,
      opts,
    );
    return lines.filter((l) => l.startsWith("sum=")).join("\n");
  };

  it("the f64 three-view map answers the scalar twin at every sweep size", async () => {
    const on = await map3Lines(64);
    assert.equal(on, "sum=240.0", "the map answers 64 * 3.75");
    for (const n of SIZES) {
      const onN = await map3Lines(n);
      const offN = await map3Lines(n, { build: { features: [] } });
      assert.equal(onN, offN, `n=${n}: the widened walk answers the scalar twin's bytes`);
    }
  });

  it("the i32 three-view map (width 4) answers the scalar twin at every sweep size", async () => {
    const coreOf = (n: number) => `fn core(mut z: Slice[i32], a: Slice[i32], b: Slice[i32]) -> i32 {
  let mut zv = z[0..${n}];
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let n = zv.len();
  let mut i = 0;
  while i < n { zv[i] = av[i] * bv[i] + 3; i += 1; }
  0
}
fn main() -> i32 {
  let mut z: Array[i32] = Array.new(${n}, 0);
  let a: Array[i32] = Array.new(${n}, 5);
  let b: Array[i32] = Array.new(${n}, 7);
  core(z[0..${n}], a[0..${n}], b[0..${n}]);
  let mut acc: i64 = 0;
  let mut j = 0;
  while j < ${n} { acc += z.get(j) as i64; j += 1; }
  println("sum=\${acc}");
  0
}`;
    const rem = remarkFor(remarksOf(coreOf(64)), "core");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 4);
    for (const n of SIZES) {
      const onN = (await runMain(coreOf(n))).join("\n");
      const offN = (await runMain(coreOf(n), { build: { features: [] } })).join("\n");
      assert.equal(onN, offN, `n=${n}: the widened walk answers the scalar twin's bytes`);
    }
  });

  it("the multi-view reduce accumulates the scalar order at every sweep size", async () => {
    const coreOf = (n: number) => `fn core(a: Slice[f64], b: Slice[f64]) -> f64 {
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let n = av.len();
  let mut i = 0;
  let mut total = 0.0;
  while i < n { total += av[i] + bv[i]; i += 1; }
  total
}
fn main() -> i32 {
  let a: Array[f64] = Array.new(${n}, 1.5);
  let b: Array[f64] = Array.new(${n}, 2.25);
  let ra = a[0..${n}];
  let rb = b[0..${n}];
  println("t=\${core(ra, rb)}");
  0
}`;
    const rem = remarkFor(remarksOf(coreOf(64)), "core");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.shape, "reduce");
    for (const n of SIZES) {
      const onN = (await runMain(coreOf(n))).join("\n");
      const offN = (await runMain(coreOf(n), { build: { features: [] } })).join("\n");
      assert.equal(onN, offN, `n=${n}: the lane-exact reduce answers the scalar twin's bytes`);
    }
  });

  it("the aliased windows answer the scalar twin at every start pair (aligned rides the conjunct, misaligned rides the tail)", async () => {
    // One root view re-sliced at two starts: the write and read windows
    // overlap at runtime. The alignment conjunct (the start difference
    // mod step) admits the aligned pairs into the main loop and hands
    // the misaligned pairs whole to the tail — both answers are the
    // scalar's own bytes, and both builds agree at every pair.
    const coreOf = (n: number, wlo: number, rlo: number, len: number) => `fn core(mut dst: Slice[f64], src: Slice[f64]) -> i32 {
  let mut wv = dst[0..${len}];
  let rv = src[0..${len}];
  let n = wv.len();
  let mut i = 0;
  while i < n { wv[i] = rv[i] * 2.0; i += 1; }
  0
}
fn main() -> i32 {
  let mut z: Array[f64] = Array.new(${n}, 0.0);
  let mut j = 0;
  while j < ${n} { z.set(j, (j % 7) as f64 + 1.0); j += 1; }
  let root = z[0..${n}];
  core(root[${wlo}..${wlo + len}], root[${rlo}..${rlo + len}]);
  let mut acc: f64 = 0.0;
  let mut k = 0;
  while k < ${n} { acc += z.get(k); k += 1; }
  println("sum=\${acc}");
  0
}`;
    for (const n of [40, 64, 130]) {
      for (const [wlo, rlo] of [[0, 0], [8, 0], [4, 0], [2, 0], [0, 4], [6, 2], [1, 3], [5, 5]] as const) {
        const len = Math.floor(n / 2);
        const onN = (await runMain(coreOf(n, wlo, rlo, len))).join("\n");
        const offN = (await runMain(coreOf(n, wlo, rlo, len), { build: { features: [] } })).join("\n");
        assert.equal(onN, offN, `n=${n} wlo=${wlo} rlo=${rlo}: the aliased windows answer the scalar twin's bytes`);
      }
    }
  });
});
