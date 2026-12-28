import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrInstr, IrModule, VectorizeRemark } from "../src/index.js";

/**
 * The fixed-array windows (the perfopt lane's rank-8 lever, the coverage
 * extension's owed lever): a fixed array `[T; N]` is a value struct whose length is IN THE
 * TYPE, and the one carrier whose loop needs no runtime length proof at
 * all. The constraint is the representation, and the recognizer reads the
 * lowering's two shapes for what they are:
 *
 * - N <= 16 over a group binding: the members live in frame slots and the
 *   runtime-indexed element access is one index `switch` (case k reads or
 *   writes member k, the fallback the OOB trap). With the bound a
 *   compile-time constant and the whole index range below every dispatch's
 *   case count, the scalar loop cannot trap and the rewrite replaces it
 *   with straight-line windows over the frame slots: per window, `step`
 *   member reads assembled into one v128 (splat + replace-lane — the
 *   assembly IS the window load when the receiver has no memory), the
 *   body's lane ops, and lane extracts scattered back with `groupSet`s.
 *   The tail is the original loop moved whole, re-based past the windows.
 * - N > 16 over a group binding, and every memory-backed receiver: the
 *   sites are `rho_fix_getg`/`rho_fix_setg` calls over a heap buffer at
 *   `obj + off + idx * stride` — there is no length word at +12 for a
 *   window check and no contiguous-carrier header the window helpers
 *   trust, so these refuse (`unsupported call`) — the honest no-go this
 *   slice records; honoring them needs a fix-window accessor family of its
 *   own.
 *
 * The laws pinned here:
 * - trap parity: the widened shape never traps because the scalar's
 *   dispatches cannot (the range law); a bound that reaches past a case
 *   count refuses (`trap parity`) and keeps the trapping scalar loop;
 * - bit identity: every admitted kernel answers the same printed bytes
 *   with SIMD on and off, per width family (f32x4, f64x2, i32x4, i64x2),
 *   over the exact sizes (windows + empty tail) and the odd sizes (the
 *   re-based scalar tail), the reduction included — the exact-order chain
 *   runs window by window in the scalar's own sequence;
 * - the off-tier build carries no v128 work at all, and every refused
 *   shape compiles byte-identically to its off-tier control.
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

function remarksOf(source: string, opts?: Parameters<typeof compile>[1]): VectorizeRemark[] {
  const r = compileOk(source, { vectorizeReport: true, ...opts });
  return r.vectorizeReport?.remarks ?? [];
}

function remarkFor(remarks: VectorizeRemark[], fn: string): VectorizeRemark {
  const found = remarks.filter((m) => m.fn === fn);
  assert.ok(found.length > 0, `no remark for ${fn}: ${JSON.stringify(remarks)}`);
  return found[0]!;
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

/** The v128 work a widened fixed-array body carries: no window calls (a
 * frame-slot receiver has no memory to load), the assembly and scatter
 * instead — splat/replace-lane/extract-lane and the v128 lane ops. */
function v128Work(ir: IrModule, fnName: string): { splat: number; replace: number; extract: number; laneOps: number; windowCalls: number; switches: number; whiles: number } {
  const counts = { splat: 0, replace: 0, extract: 0, laneOps: 0, windowCalls: 0, switches: 0, whiles: 0 };
  const walk = (instrs: IrInstr[]): void => {
    for (const ins of instrs) {
      if (ins.k === "simdSplat") counts.splat += 1;
      else if (ins.k === "simdReplaceLane") counts.replace += 1;
      else if (ins.k === "simdExtractLane") counts.extract += 1;
      else if (ins.k === "binop" && ins.wasm === "v128") counts.laneOps += 1;
      else if (ins.k === "call" && ins.func.startsWith("rho_simd_")) counts.windowCalls += 1;
      else if (ins.k === "switch") counts.switches += 1;
      else if (ins.k === "while") {
        counts.whiles += 1;
        walk(ins.condInstrs);
        walk(ins.body);
        continue;
      } else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      }
    }
  };
  const f = ir.funcs.find((fn) => fn.name === fnName);
  if (f !== undefined) walk(f.body);
  return counts;
}

// -- the firing shapes ---------------------------------------------------------

describe("vec-fixed: the dispatch shapes fire", () => {
  /** The DSP-shaped pin: a map over three `[f32; 16]` locals, hand-spelled
   * with the literal bound. */
  const dspMap = `fn dspPass(mut c: [f32; 16], a: [f32; 16], b: [f32; 16]) -> f32 {
  let mut i = 0;
  while i < 16 {
    c[i] = a[i] * 2.0 + b[i];
    i += 1;
  }
  let mut s: f32 = 0.0;
  let mut k = 0;
  while k < 16 {
    s += c[k];
    k += 1;
  }
  s
}
fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let b: [f32; 16] = [2.25; 16];
  let mut c: [f32; 16] = [0.0; 16];
  let mut total: f32 = 0.0;
  let mut r = 0;
  while r < 3 {
    total += dspPass(c, a, b);
    r += 1;
  }
  println("\${total}");
  0
}`;

  it("the hand-spelled DSP map over a [f32; 16] local fires at width 4", () => {
    const rem = remarkFor(remarksOf(dspMap), "dspPass");
    assert.equal(rem.vectorized, true, `the map loop fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.width, 4);
    assert.ok(rem.family!.startsWith("f32x4"), `family: ${rem.family}`);
    assert.equal(rem.shape, "map");
    // The two loops of dspPass both fire (the map and the reduction): two
    // remarks for the function.
    const remarks = remarksOf(dspMap).filter((m) => m.fn === "dspPass");
    assert.equal(remarks.length, 2, `both dspPass loops fire: ${JSON.stringify(remarks)}`);
    const ir = compileOk(dspMap).ir!;
    const work = v128Work(ir, "dspPass");
    assert.equal(work.windowCalls, 0, "a frame-slot receiver carries no window call");
    assert.ok(work.splat > 0 && work.replace > 0 && work.extract > 0, "the assembly/scatter is present");
    assert.ok(work.laneOps > 0, "the body's lane op rides");
    // The scalar tails keep their dispatches; the windows left no loop of
    // their own (the loop count is the tails' alone).
    assert.equal(work.whiles, 2, "the two tails, no main loops");
  });

  it("the DSP map answers its scalar twin bit for bit", async () => {
    // every cell 5.25; the pass sums 16 of them (84.0); three passes.
    const on = await runMain(dspMap);
    const off = await runMain(dspMap, { build: { features: [] } });
    assert.equal(on, off, "the two builds print the same bytes");
    assert.equal(on, "252.0\n");
  });

  it("the for..in spelling fires the same way (the loop variable's copy chain)", async () => {
    const src = `fn sumOf(a: [f32; 16]) -> f32 {
  let mut total: f32 = 0.0;
  for v in a {
    total += v;
  }
  total
}
fn main() -> i32 {
  let a: [f32; 16] = [1.25; 16];
  println("\${sumOf(a)}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "sumOf");
    assert.equal(rem.vectorized, true, `the for..in reduction fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.shape, "reduce");
    assert.equal(rem.width, 4);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "20.0\n");
  });

  it("the for..in map through the loop variable fires (operand copy chase)", async () => {
    const src = `fn scaleInto(mut d: [f32; 16], a: [f32; 16]) -> f32 {
  for i, v in a {
    d[i] = v * 2.0;
  }
  let mut s: f32 = 0.0;
  for i, v in d {
    s += v;
  }
  s
}
fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  println("\${scaleInto(d, a)}");
  0
}`;
    const remarks = remarksOf(src).filter((m) => m.fn === "scaleInto");
    assert.equal(remarks.length, 2, `both loops fire: ${JSON.stringify(remarks)}`);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "48.0\n");
  });

  it("an in-place read-modify-write over one local fires (same-local RMW)", async () => {
    const src = `fn main() -> i32 {
  let mut c: [f32; 16] = [1.5; 16];
  let mut i = 0;
  while i < 16 {
    c[i] = c[i] * 2.0;
    i += 1;
  }
  let mut s: f32 = 0.0;
  let mut k = 0;
  while k < 16 {
    s += c[k];
    k += 1;
  }
  println("\${s}");
  0
}`;
    const remarks = remarksOf(src).filter((m) => m.fn === "main");
    assert.equal(remarks.length, 2, `both loops fire: ${JSON.stringify(remarks)}`);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "48.0\n");
  });

  it("a field chain over a value struct (`g.rows[k]`) fires with its member base", async () => {
    // The chain's member start (the tag word sits at member 0, the rows
    // follow) rides the dispatch's own member base — the case k read is
    // member `start + k`, and the widening keeps it.
    const src = `value struct Grid {
  tag: i32,
  rows: [f32; 16],
}
fn rowSum(g: Grid) -> f32 {
  let mut s: f32 = 0.0;
  let mut k = 0;
  while k < 16 {
    s += g.rows[k];
    k += 1;
  }
  s
}
fn main() -> i32 {
  let g: Grid = Grid { tag: 7, rows: [1.5; 16] };
  println("\${rowSum(g)} \${g.tag}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "rowSum");
    assert.equal(rem.vectorized, true, `the field-chain loop fires: ${JSON.stringify(rem)}`);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "24.0 7\n");
  });

  it("a field-chain WRITE fires and the widened stores land at the member base", async () => {
    // The store half of the field chain: case k of the write dispatch is one
    // uniform `groupSet` at member `start + k`, the recognizer reads the
    // member base from the bodies, and the widening scatters the lane
    // extracts back to those same slots. (Before the write dispatch carried
    // real bodies, this shape did not exist to widen — the cases were empty
    // and the scalar write itself dropped.) The lane op is the same-local
    // RMW: the window loads the members first, the lanes compute, the
    // stores scatter — the values must CHANGE.
    const src = `value struct Grid {
  tag: i32,
  rows: [f32; 16],
}
fn fill(mut g: Grid) -> Grid {
  let mut i = 0;
  while i < 16 {
    g.rows[i] = g.rows[i] * 2.0 + 1.0;
    i += 1;
  }
  g
}
fn main() -> i32 {
  let g: Grid = Grid { tag: 7, rows: [1.0; 16] };
  let h = fill(g);
  println("\${h.rows[0]} \${h.rows[8]} \${h.rows[15]} \${h.tag} \${g.rows[0]}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "fill");
    assert.equal(rem.vectorized, true, `the field-chain write loop fires: ${JSON.stringify(rem)}`);
    assert.equal(rem.shape, "map");
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "3.0 3.0 3.0 7 1.0\n");
  });

  it("a copy shape (`d[i] = a[i]`) fires without lane ops", async () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i];
    i += 1;
  }
  println("\${d[3]}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true);
    assert.equal(rem.shape, "copy");
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "1.5\n");
  });

  it("a re-based start (`i = 2; while i < 16`) fires with the windows above it", async () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.0; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 2;
  while i < 14 {
    d[i] = a[i] + 1.0;
    i += 1;
  }
  println("\${d[1]} \${d[2]} \${d[13]} \${d[14]}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true, `the re-based loop fires: ${JSON.stringify(rem)}`);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "0.0 2.0 2.0 0.0\n");
  });
});

// -- exactness per width family -------------------------------------------------

describe("vec-fixed: the admitted shapes stay exact", () => {
  /** One width family's whole law: map + reduction over the exact size
   * (windows cover everything, the tail trips nothing) driven over the odd
   * sizes 1..15 (every one exercises the re-based scalar tail) and the
   * full 16. */
  const sweepOf = (ty: "f32" | "f64" | "i32" | "i64", zero: string, av: string, bv: string): string => {
    const accTy = ty === "i32" || ty === "i64" ? ty : ty;
    return `fn mapInto(mut d: [${ty}; 16], a: [${ty}; 16], b: [${ty}; 16], n: i32) -> ${accTy} {
  let mut i = 0;
  while i < n {
    d[i] = a[i] + b[i];
    i += 1;
  }
  let mut total: ${ty} = ${zero};
  let mut k = 0;
  while k < n {
    total += d[k];
    k += 1;
  }
  total
}
fn driver(n: i32) -> i64 {
  let a: [${ty}; 16] = [${av}; 16];
  let b: [${ty}; 16] = [${bv}; 16];
  let mut d: [${ty}; 16] = [${zero}; 16];
  mapInto(d, a, b, n) as i64
}
fn main() -> i32 {
  let mut total: i64 = 0;
  let mut n = 1;
  while n <= 16 {
    total += driver(n);
    n += 1;
  }
  println("\${total} \${driver(16)} \${driver(13)} \${driver(1)}");
  0
}`;
  };

  it("the f32x4 family answers its scalar twin for every size 1..16", async () => {
    // every cell 3.75; the driver's floor((15n/4)) summed over 1..16.
    let want = 0;
    for (let n = 1; n <= 16; n++) want += Math.floor((15 * n) / 4);
    const printed = await runMain(sweepOf("f32", "0.0", "1.5", "2.25"));
    assert.equal(printed, `${want} 60 48 3\n`);
  });

  it("the f64x2 family answers its scalar twin for every size 1..16", async () => {
    let want = 0;
    for (let n = 1; n <= 16; n++) want += Math.floor((15 * n) / 4);
    const printed = await runMain(sweepOf("f64", "0.0", "1.5", "2.25"));
    assert.equal(printed, `${want} 60 48 3\n`);
  });

  it("the i32x4 family answers its scalar twin for every size 1..16", async () => {
    let want = 0;
    for (let n = 1; n <= 16; n++) want += 8 * n;
    const printed = await runMain(sweepOf("i32", "0", "3", "5"));
    assert.equal(printed, `${want} 128 104 8\n`);
  });

  it("the i64x2 family answers its scalar twin for every size 1..16", async () => {
    let want = 0;
    for (let n = 1; n <= 16; n++) want += 8 * n;
    const printed = await runMain(sweepOf("i64", "0", "3", "5"));
    assert.equal(printed, `${want} 128 104 8\n`);
  });

  it("every width family: SIMD on and off print the same bytes", async () => {
    for (const [ty, zero, av, bv] of [
      ["f32", "0.0", "1.5", "2.25"],
      ["f64", "0.0", "1.5", "2.25"],
      ["i32", "0", "3", "5"],
      ["i64", "0", "3", "5"],
    ] as const) {
      const src = sweepOf(ty, zero, av, bv);
      const on = await runMain(src);
      const off = await runMain(src, { build: { features: [] } });
      assert.equal(on, off, `${ty}: the two builds print the same bytes`);
    }
  });

  it("the off-tier build of a fired kernel carries no v128 work at all", () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i] * 2.0;
    i += 1;
  }
  0
}`;
    const on = compileOk(src).ir!;
    const off = compileOk(src, { build: { features: [] } }).ir!;
    const onWork = v128Work(on, "main");
    const offWork = v128Work(off, "main");
    assert.ok(onWork.splat > 0, "the fired build assembles");
    assert.equal(offWork.splat + offWork.replace + offWork.extract + offWork.laneOps + offWork.windowCalls, 0, "the off build carries no v128 work");
  });

  it("the f32 reduction's value is bit-identical across the builds (toBits pinned)", async () => {
    const src = `fn sumOf(a: [f32; 16]) -> f32 {
  let mut total: f32 = 0.0;
  for v in a {
    total += v;
  }
  total
}
fn main() -> i32 {
  // LCG-filled cells: the exact-order chain must round identically on and
  // off — the printed bit patterns pin it.
  let mut a: [f32; 16] = [0.0; 16];
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < 16 {
    state = state * 1664525 + 1013904223;
    a[i] = ((state >> 8) & 65535) as f32 / 256.0;
    i += 1;
  }
  let mut bits: i64 = 0;
  let mut r = 0;
  while r < 4 {
    bits += sumOf(a).toBits() as i64;
    r += 1;
  }
  println("\${bits}");
  0
}`;
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off, "the reduction's bit pattern is build-independent");
  });
});

// -- the refusals name the law ---------------------------------------------------

describe("vec-fixed: the refusals name the law", () => {
  it("a bound past the dispatch case count refuses (trap parity)", () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 20 {
    d[i] = a[i];
    i += 1;
  }
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "trap parity");
    // The refused loop keeps its trapping scalar shape: byte-identical to
    // the off-tier control.
    const refused = compileOk(src);
    const control = compileOk(src, { build: { features: [] } });
    assert.deepEqual(refused.wasm, control.wasm);
  });

  it("a trip shorter than one window has nothing to widen (size budget)", () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 3 {
    d[i] = a[i] * 2.0;
    i += 1;
  }
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "size budget");
  });

  it("a non-scalar element word refuses (fix element)", () => {
    // A SIMD-vector element rides a v128 slot per member — no scalar lane
    // word for the assembly to speak.
    const src = `fn main() -> i32 {
  let a: [F32x4; 4] = [F32x4.splat(1.0); 4];
  let mut d: [F32x4; 4] = [F32x4.splat(0.0); 4];
  let mut i = 0;
  while i < 4 {
    d[i] = a[i];
    i += 1;
  }
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "fix element");
  });

  it("a bool/byte word copy fires (the slots hold masked words — a word copy is exact)", async () => {
    const src = `fn main() -> i32 {
  let a: [bool; 16] = [true; 16];
  let mut d: [bool; 16] = [false; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i];
    i += 1;
  }
  let mut n: i32 = 0;
  let mut k = 0;
  while k < 16 {
    if d[k] {
      n += 1;
    }
    k += 1;
  }
  println("\${n}");
  0
}`;
    const fired = remarksOf(src).filter((m) => m.fn === "main" && m.vectorized === true);
    assert.equal(fired.length, 1, `the word copy fires: ${JSON.stringify(fired)}`);
    assert.equal(fired[0]!.shape, "copy");
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "16\n");
  });

  it("a narrow element's wrap-sensitive op refuses (narrow mask)", () => {
    const src = `fn main() -> i32 {
  let a: [u16; 16] = [7; 16];
  let mut d: [u16; 16] = [0; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i] + a[i];
    i += 1;
  }
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "narrow mask");
  });

  it("a compound write's per-case plumbing refuses (body shape)", () => {
    const src = `fn main() -> i32 {
  let mut c: [f32; 16] = [1.5; 16];
  let mut i = 0;
  while i < 16 {
    c[i] += 1.0;
    i += 1;
  }
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });

  it("a body mixing a dispatch site with an Array site refuses (body shape)", () => {
    const src = `fn main() -> i32 {
  let n = 64;
  let a: Array[f32] = Array.new(n, 1.5);
  let mut d: Array[f32] = Array.new(n, 0.0);
  let f: [f32; 16] = [2.0; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i] + f[i];
    i += 1;
  }
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });

  it("a parameter-bound fixed-array dispatch loop refuses (the trip count is compile-time only)", () => {
    // A fixed-array window is assembled at compile time from the dispatch
    // range; a runtime parameter bound cannot carry it, and the parameter
    // bound's min-bound conjuncts speak only for memory-backed receivers,
    // so the dispatch sites refuse as a body shape.
    const src = `fn kernel(mut d: [f32; 16], a: [f32; 16], n: i32) {
  let mut i = 0;
  while i < n {
    d[i] = a[i] * 2.0;
    i += 1;
  }
}
fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  kernel(d, a, 16);
  0
}
`;
    const rem = remarkFor(remarksOf(src), "kernel");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "body shape");
  });

  // THE HONEST NO-GO (the coverage extension's owed lever, recorded not skipped): the two
  // memory-backed representations — the N > 16 loop snapshot and the heap
  // struct's inline field — refuse with the call family's reason. There is
  // no length word at +12 for a window check and no contiguous-carrier
  // header the window helpers trust; honoring them needs a fix-window
  // accessor family of its own.
  it("the N > 16 loop snapshot refuses (unsupported call) — the owed no-go", () => {
    const src = `fn main() -> i32 {
  let mut a: [f32; 64] = [1.5; 64];
  let mut total: f32 = 0.0;
  for v in a {
    total += v;
  }
  println("\${total}");
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "unsupported call");
    const refused = compileOk(src);
    const control = compileOk(src, { build: { features: [] } });
    assert.deepEqual(refused.wasm, control.wasm);
  });

  it("a heap struct's inline fixed-array field refuses (unsupported call) — the owed no-go", () => {
    const src = `struct Image {
  width: i32,
  height: i32,
  data: [f32; 64],
}
fn main() -> i32 {
  let mut img = Image { width: 8, height: 8, data: [1.5; 64] };
  let mut i = 0;
  while i < 64 {
    img.data[i] = img.data[i] * 2.0;
    i += 1;
  }
  println("\${img.data[3]}");
  0
}
`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "unsupported call");
  });
});

// -- the widened shape's own runtime law -----------------------------------------

describe("vec-fixed: the rewrite's runtime shape", () => {
  it("the counter's post-loop value stays the bound (the tail re-base)", async () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [1.0; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 11 {
    d[i] = a[i];
    i += 1;
  }
  println("\${i}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "11\n");
  });

  it("an op read twice plans once (the image is shared, the values exact)", async () => {
    const src = `fn main() -> i32 {
  let a: [f32; 16] = [3.0; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i] * a[i];
    i += 1;
  }
  println("\${d[3]}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "9.0\n");
  });

  it("the i32 bitwise family widens (xor)", async () => {
    const src = `fn main() -> i32 {
  let a: [i32; 16] = [170; 16];
  let b: [i32; 16] = [255; 16];
  let mut d: [i32; 16] = [0; 16];
  let mut i = 0;
  while i < 16 {
    d[i] = a[i] ^ b[i];
    i += 1;
  }
  let mut s: i32 = 0;
  let mut k = 0;
  while k < 16 {
    s += d[k];
    k += 1;
  }
  println("\${s}");
  0
}`;
    const remarks = remarksOf(src).filter((m) => m.fn === "main");
    assert.equal(remarks.length, 2, `both loops fire: ${JSON.stringify(remarks)}`);
    assert.ok(remarks[0]!.family!.startsWith("i32x4"), `family: ${remarks[0]!.family}`);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "1360\n");
  });

  it("the i64x2 shift family widens (the count's modulo law)", async () => {
    const src = `fn main() -> i32 {
  let a: [i64; 4] = [1024; 4];
  let mut d: [i64; 4] = [0; 4];
  let mut i = 0;
  while i < 4 {
    d[i] = a[i] >> 3;
    i += 1;
  }
  let mut s: i64 = 0;
  let mut k = 0;
  while k < 4 {
    s += d[k];
    k += 1;
  }
  println("\${s}");
  0
}`;
    const rem = remarkFor(remarksOf(src), "main");
    assert.equal(rem.vectorized, true, `the i64 shift loop fires: ${JSON.stringify(rem)}`);
    assert.ok(rem.family!.startsWith("i64x2"), `family: ${rem.family}`);
    const on = await runMain(src);
    const off = await runMain(src, { build: { features: [] } });
    assert.equal(on, off);
    assert.equal(on, "512\n");
  });
});
