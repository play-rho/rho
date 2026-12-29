import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrModule } from "../src/ir.js";

/** Every `while` instruction left in the compiled module's IR. */
function whileCount(ir: IrModule): number {
  let n = 0;
  const walk = (instrs: IrInstrList): void => {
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
type IrInstrList = IrModule["funcs"][number]["body"];

/**
 * The counting-loop unrolls (unroll.ts) and the strength pass's static
 * constant-index fold. Three transformations, each with its boundary:
 *
 * - The FULL unroll: a counting loop whose trip count is a compile-time
 *   constant (a local bound through a single `let`, or an inline literal)
 *   becomes straight-line body copies — one counter const + one copy per
 *   trip value, then one store of the counter's exact exit value `bound`.
 *   The copies observe exactly the original interval start..bound-1, so
 *   the bounds proofs renamed by the range analysis hold verbatim, and the
 *   serial op order of every accumulator is untouched (bit-exact f32).
 *   Measured on the FIR kernel: the straight-line 32-tap MAC runs at
 *   roughly half the 2x group's wall.
 * - The 2x rewrite stays for runtime bounds; the full unroll takes
 *   priority when the trip is constant.
 * - The static fold: an element site whose index is a compile-time
 *   constant has its whole address (pointer + index * stride) folded into
 *   the load/store's memarg offset — the index leaves the address entirely
 *   (`addrNoIdx`); a checked site keeps its index operand for the check.
 *
 * The hazards pinned here are the ones the shape law cannot describe: a
 * conditional counter write hiding in a nested `if` between the init and
 * the loop (the backward init-scan must refuse — a taken branch disproves
 * the assumed start and the group would run iterations the original never
 * did, reading outside the renamed interval), and every refused body shape
 * (push, break, nested container, non-+1 step, oversized trip or body).
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => undefined },
};

async function runMain(source: string): Promise<{ printed: string[]; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => { printed += t; });
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { printed: printed.split("\n"), live };
}

/** A tap-shaped program: `taps` constant, bound through a `let` binding. */
const tapProg = (taps: number, total: number, extra = ""): string => `fn sum() -> i64 {
  let mut a: Array[f32] = Array.new();
  let mut i = 0;
  while i < ${total} {
    a.push(i as f32 * 0.25 - 4.0);
    i += 1;
  }
  let taps = ${taps};
  let mut s: f32 = 0.0;
  let mut k = 0;
  while k < taps {
    s = s + a.get(k) * a.get(${total} - 1 - k);
    k += 1;
  }
  ${extra}
  let bits = s.toBits();
  let mut b: i64 = bits as i64;
  if bits < 0 {
    b += 4294967296;
  }
  b + k as i64
}
fn main() -> i32 {
  println("\${sum()}");
  0
}`;

/** The i32 model of the tap program's f32 sum is not bit-portable, so the
 * expected value is taken from the run at one trip size and the DIFFERENT
 * shapes only have to agree with each other — every transformation below
 * must return the same checksum as the untransformed reference run. */

describe("unroll: the full constant-trip rewrite fires", () => {
  it("a tap-shaped loop with a let-bound trip returns its model value (trip 32, the fir shape)", async () => {
    const { printed, live } = await runMain(tapProg(32, 64));
    assert.equal(live, 0, "leaked objects");
    // The checksum is a u32 reading of the f32 sum, widened: the same value
    // the untransformed shape produces (pinned once, compared below across
    // the equivalent shapes the rewrites may take).
    assert.equal(printed[0], "3276406816");
    // WHITE-BOX PIN: the trip dissolves — exactly one while remains (the
    // fill loop; a push body refuses every unroll). The 2x fallback would
    // leave a group + tail pair (2 whiles for the tap loop, 3 total).
    const checked = compile(tapProg(32, 64), { path: "test-unroll-full.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 1);
  });

  it("an inline literal bound fires the same rewrite (two-instruction condition)", async () => {
    // Same computation, the bound spelled inline: the two-instruction
    // condition form takes the full unroll too.
    const { printed, live } = await runMain(tapProg(32, 64).replace("let taps = 32;\n  ", "").replace("while k < taps", "while k < 32"));
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "3276406816");
  });

  it("the minimum trip (2) fires and the exit state is exact", async () => {
    const { printed, live } = await runMain(tapProg(2, 16));
    assert.equal(live, 0, "leaked objects");
    // trip 2: k ends at 2 exactly; the sum over a[0..2) x a[14..16) reversed.
    assert.equal(printed[0], "1077411842");
  });

  it("the trip guard's boundary: 64 dissolves, 65 keeps a loop", async () => {
    // The guard's exact edge (MAX_FULL_TRIP = 64): a minimal-body counting
    // loop at trip 64 fully unrolls (no while left), and ONE trip more
    // refuses — the 2x fallback's group + tail take over, same answer.
    const tiny = (taps: number): string => `fn main() -> i32 {
  let taps = ${taps};
  let mut s: i32 = 0;
  let mut k = 0;
  while k < taps {
    s = s + 1;
    k += 1;
  }
  println("\${s}");
  0
}`;
    const { printed, live } = await runMain(tiny(64));
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "64");
    const at64 = compile(tiny(64), { path: "test-unroll-trip64.rho" });
    assert.equal(at64.ok, true, JSON.stringify(at64.diagnostics));
    assert.ok(at64.ir);
    assert.equal(whileCount(at64.ir), 0, "trip 64 fully unrolls");
    const over = await runMain(tiny(65));
    assert.equal(over.printed[0], "65");
    const at65 = compile(tiny(65), { path: "test-unroll-trip65.rho" });
    assert.equal(at65.ok, true, JSON.stringify(at65.diagnostics));
    assert.ok(at65.ir);
    assert.equal(whileCount(at65.ir), 2, "trip 65 refuses: the 2x group + tail remain");
  });

  it("the body guard: the tap shape at the max trip refuses the full unroll", async () => {
    // MAX_FULL_INSTRS = 512: the tap body at trip 64 would emit ~15 * 64
    // straight-line instructions — past the cap even though the trip
    // fits — so the full unroll refuses and the 2x rewrite carries it,
    // bit-exact as always.
    const { printed, live } = await runMain(tapProg(64, 128));
    assert.equal(live, 0, "leaked objects");
    const checked = compile(tapProg(64, 128), { path: "test-unroll-body.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 3, "fill loop (1) + the refused tap loop's 2x pair (2)");
  });

  it("the bound may be declared before an enclosing loop (ancestor-list position)", async () => {
    // The trip's proof climbs the loop's ancestor chain: `let taps` sits in
    // the function's root list while the tap loop sits in an outer while's
    // body — the write precedes the container the chain descends through.
    // The runtime-bound twin of the same computation keeps the 2x rewrite:
    // both shapes must print the SAME grand checksum.
    const body = (bound: string): string => `  let mut a: Array[f32] = Array.new();
  let mut i = 0;
  while i < 40 {
    a.push(i as f32 * 0.5 - 9.0);
    i += 1;
  }
  let mut grand: i64 = 0;
  let mut round = 0;
  while round < 3 {
    let mut s: f32 = 0.0;
    let mut k = 0;
    while k < ${bound} {
      s = s + a.get(k + round * 3) * a.get(39 - k - round * 3);
      k += 1;
    }
    let bits = s.toBits();
    let mut b: i64 = bits as i64;
    if bits < 0 {
      b += 4294967296;
    }
    grand += b;
    round += 1;
  }
  grand`;
    const full = `fn sum() -> i64 {
  let taps = 8;
${body("taps")}
}
fn main() -> i32 {
  println("\${sum()}");
  0
}`;
    const twin = `fn sum(taps: i32) -> i64 {
${body("taps")}
}
fn main() -> i32 {
  println("\${sum(8)}");
  0
}`;
    const fullRun = await runMain(full);
    const twinRun = await runMain(twin);
    assert.equal(fullRun.live, 0, "leaked objects (full)");
    assert.equal(twinRun.live, 0, "leaked objects (twin)");
    assert.equal(fullRun.printed[0], twinRun.printed[0], "both shapes must agree");
    // The three rounds' u32 checksums ride one grand sum; the exit state
    // `k = 8` per round is recomputed each round and never observed.
    assert.equal(fullRun.printed[0], "9847930880");
    // WHITE-BOX PIN, the shape the runtime value cannot distinguish: the
    // nested constant-trip loop DISSOLVES. The trip's proof climbs the
    // collection walk's ancestor chain, so this is exactly the case a broken
    // chain (an ancestor-restore sentinel that fires before the children)
    // silently degrades to the 2x fallback over: the program stays correct,
    // the straight-line shape never appears. The compiled IR must hold
    // exactly two whiles — the fill loop (a push body refuses every unroll)
    // and the outer round loop (its body carries the tap loop and an `if`,
    // refusing every rewrite) — and no group/tail pair for the tap loop.
    const checked = compile(full, { path: "test-unroll-ancestor.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 2);
  });
});

describe("unroll: the conditional-counter-write hazard", () => {
  it("a nested write of the counter between init and loop refuses every rewrite", async () => {
    // The shape that once miscompiled: the backward init-scan found the
    // init's constant and the 2x group ran iterations the original never
    // did (an extra body(8) read past the intended interval). Both rewrites
    // must refuse; the loop keeps its plain shape and the run is exact.
    const src = `fn build(a: Array[i32], bump: bool, n: i32) -> i32 {
  let mut k = 0;
  if bump {
    k = 3;
  }
  let mut acc = 0;
  let mut acc2 = 0;
  while k < n {
    acc = acc + a.get(k);
    acc2 = acc2 + a.get(15 - k);
    k += 1;
  }
  acc * 1000 + acc2
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i * 10);
    i += 1;
  }
  println("\${build(a, false, 8)}");
  println("\${build(a, true, 8)}");
  0
}`;
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    assert.deepEqual(printed.slice(0, 2), ["280920", "250500"]);
  });

  it("a conditional write between init and a CONSTANT-bound loop refuses the full unroll", async () => {
    // Same hazard, constant trip: the loop can run FEWER than bound-start
    // iterations (k = 7 skips three of them), so a straight-line block of
    // bound-start copies would read a[7] and beyond — refused.
    const src = `fn build(a: Array[i32], bump: bool) -> i32 {
  let mut k = 0;
  if bump {
    k = 7;
  }
  let mut acc = 0;
  let mut acc2 = 0;
  while k < 8 {
    acc = acc + a.get(k);
    acc2 = acc2 + a.get(15 - k);
    k += 1;
  }
  acc * 1000 + acc2 + k
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i * 10);
    i += 1;
  }
  println("\${build(a, false)}");
  println("\${build(a, true)}");
  0
}`;
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    // bump: k = 7, one iteration: acc = a[7] = 70, acc2 = a[15-7] = a[8] = 80.
    assert.deepEqual(printed.slice(0, 2), ["280928", "70088"]);
  });

  it("a conditional write of the BOUND local refuses the full unroll (single-write law)", async () => {
    // The trip's proof needs the bound's single write to be the constant; a
    // conditional rewrite of the bound makes counts > 1 and the chase stops.
    const src = `fn build(a: Array[i32], flag: bool) -> i32 {
  let mut n = 8;
  if flag {
    n = 3;
  }
  let mut acc = 0;
  let mut acc2 = 0;
  let mut k = 0;
  while k < n {
    acc = acc + a.get(k);
    acc2 = acc2 + a.get(15 - k);
    k += 1;
  }
  acc * 1000 + acc2
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i * 10);
    i += 1;
  }
  println("\${build(a, false)}");
  println("\${build(a, true)}");
  0
}`;
    const { printed, live } = await runMain(src);
    assert.equal(live, 0, "leaked objects");
    assert.deepEqual(printed.slice(0, 2), ["280920", "30420"]);
  });
});

describe("unroll: the refusals keep the loop", () => {
  it("a push in the body refuses (fill shapes are the bulk rewrites' territory)", async () => {
    const { printed, live } = await runMain(`fn fill() -> i64 {
  let mut xs: Array[i32] = Array.new();
  let taps = 8;
  let mut k = 0;
  while k < taps {
    xs.push(k * 3);
    k += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < xs.len() {
    s += xs.get(j) as i64;
    j += 1;
  }
  s + j as i64
}
fn main() -> i32 {
  println("\${fill()}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    // 0+3+...+21 = 84, j exits at 8.
    assert.equal(printed[0], "92");
  });

  it("a break in the body refuses", async () => {
    const { printed, live } = await runMain(`fn run() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i);
    i += 1;
  }
  let mut acc = 0;
  let mut k = 0;
  let taps = 8;
  while k < taps {
    acc += a.get(k);
    if k == 3 {
      break;
    }
    k += 1;
  }
  acc * 10 + k
}
fn main() -> i32 {
  println("\${run()}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    // Break at k == 3: 0+1+2+3 = 6, k exits at 3.
    assert.equal(printed[0], "63");
  });

  it("a step of +2 refuses the +1 shape", async () => {
    const { printed, live } = await runMain(`fn run() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i);
    i += 1;
  }
  let mut acc = 0;
  let mut k = 0;
  let taps = 8;
  while k < taps {
    acc += a.get(k);
    k += 2;
  }
  acc * 10 + k
}
fn main() -> i32 {
  println("\${run()}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    // 0+2+4+6 = 12, k exits at 8.
    assert.equal(printed[0], "128");
  });

  it("a runtime-bound loop keeps the 2x rewrite and stays exact", async () => {
    const { printed, live } = await runMain(`fn run(a: Array[i32], n: i32) -> i32 {
  let mut acc = 0;
  let mut k = 0;
  while k < n {
    acc += a.get(k);
    k += 1;
  }
  acc * 10 + k
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i);
    i += 1;
  }
  println("\${run(a, 8)}");
  println("\${run(a, 0)}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    assert.deepEqual(printed.slice(0, 2), ["288", "0"]);
    // WHITE-BOX PIN: under the substrate the runtime-bound tap loop is the
    // vectorizer's i32x4 reduce (main + tail) — the reduce shape answers a
    // runtime bound through its own mask — and the inliner splices run
    // into main, its copy vectorizing too: the module holds 5 whiles (the
    // refused fill loop, the run body's pair, the inlined copy's pair).
    // The 2x fallback's own law keeps its live pin at the trip guard's
    // boundary (trip 65 keeps the group + tail pair).
    const checked = compile(`fn run(a: Array[i32], n: i32) -> i32 {
  let mut acc = 0;
  let mut k = 0;
  while k < n {
    acc += a.get(k);
    k += 1;
  }
  acc * 10 + k
}
fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 16 {
    a.push(i);
    i += 1;
  }
  run(a, 8);
  0
}`, { path: "test-unroll-2x.rho" });
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.ok(checked.ir);
    assert.equal(whileCount(checked.ir), 5, "fill (1) + run's reduce pair (2) + the inlined copy's pair (2)");
  });

  it("the counter rides a value-struct member write inside the unrolled copies", async () => {
    // Master's value structs made groupSet/groupInit scalar-kind, so the
    // bodies the rewrites clone may carry them: the counter operand inside
    // groupSet's src (and groupInit's member slots) must map to each copy's
    // counter const exactly like a binop read — an unmapped read would see
    // the original counter's pre-exit value instead of the copy's.
    const { printed, live } = await runMain(`value struct Cell { v: i32, w: i32 }
fn run() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 8 {
    a.push(i * 5);
    i += 1;
  }
  let taps = 4;
  let mut c = Cell { v: 0, w: 0 };
  let mut k = 0;
  while k < taps {
    c.v = c.v + a.get(k);
    c.w = k;
    k += 1;
  }
  c.v * 100 + c.w * 10 + k
}
fn main() -> i32 {
  println("\${run()}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    // 0+5+10+15 = 30, c.w = 3 (the last copy's counter), k exits at 4.
    assert.equal(printed[0], "3034");
  });
});

describe("unroll: the size level's full-only face", () => {
  // The slot runs at every optimizing level; the size level keeps only the
  // straight-line full unroll — the face whose replacement is at or under
  // the rolled form's own spelling, so the corpus's size leg (the size
  // level compiles no larger than speed) holds with it running. The growth
  // faces stand down there: the 2x group + verbatim tail duplicates the
  // body, so a runtime-bound loop (no trip) takes no rewrite at size at
  // all, and the oversize-trip refusal stays an ordinary loop instead of
  // falling to the group.
  const sized = (source: string) => compile(source, { opt: "size", path: "test-unroll-size.rho" });

  it("a constant-trip loop dissolves at size exactly as at speed (the shrink face runs)", async () => {
    const tiny = `fn main() -> i32 {
  let taps = 8;
  let mut s: i32 = 0;
  let mut k = 0;
  while k < taps {
    s = s + k;
    k += 1;
  }
  println("\${s}");
  s
}`;
    const atSize = sized(tiny);
    assert.equal(atSize.ok, true, JSON.stringify(atSize.diagnostics));
    assert.ok(atSize.ir);
    assert.equal(whileCount(atSize.ir), 0, "the full unroll dissolves the loop at size too");
    const atSpeed = compile(tiny, { path: "test-unroll-size-speed.rho" });
    assert.equal(atSpeed.ok, true, JSON.stringify(atSpeed.diagnostics));
    assert.ok(atSize.wasm);
    assert.ok(atSpeed.wasm);
    assert.ok(atSize.wasm.length <= atSpeed.wasm.length, "size compiles the dissolved loop no larger than speed");
  });

  it("a runtime-bound loop keeps its shape at size (the 2x growth face stands down)", async () => {
    const runtime = `fn run(n: i32) -> i32 {
  let mut s: i32 = 0;
  let mut k = 0;
  while k < n {
    s = s + k;
    k += 1;
  }
  s
}
fn main() -> i32 {
  println("\${run(10)}");
  0
}`;
    const atSize = sized(runtime);
    assert.equal(atSize.ok, true, JSON.stringify(atSize.diagnostics));
    assert.ok(atSize.ir);
    assert.equal(whileCount(atSize.ir), 1, "no trip, no rewrite: the verbatim loop remains at size");
    const atSpeed = compile(runtime, { path: "test-unroll-size-2x.rho" });
    assert.equal(atSpeed.ok, true, JSON.stringify(atSpeed.diagnostics));
    assert.ok(atSize.wasm);
    assert.ok(atSpeed.wasm);
    assert.ok(atSize.wasm.length < atSpeed.wasm.length, "the 2x group duplicates at speed alone; size stays under it");
  });

  it("the oversize-trip refusal at size stays an ordinary loop (no group fallback)", async () => {
    // Trip 65 refuses the full unroll at every level; at speed the 2x
    // group + tail take over (two whiles), at size the loop stands verbatim.
    const tiny = (taps: number): string => `fn main() -> i32 {
  let taps = ${taps};
  let mut s: i32 = 0;
  let mut k = 0;
  while k < taps {
    s = s + 1;
    k += 1;
  }
  println("\${s}");
  0
}`;
    const atSize = sized(tiny(65));
    assert.equal(atSize.ok, true, JSON.stringify(atSize.diagnostics));
    assert.ok(atSize.ir);
    assert.equal(whileCount(atSize.ir), 1, "size: the refusal leaves the loop verbatim, no group + tail pair");
    const { printed, live } = await (async () => {
      let out = "";
      const instance = await instantiateRho(atSize.wasm!.slice(), (t) => { out += t; });
      (instance.exports["main"] as () => void)();
      const liveNow = (instance.exports["__rho_live_objects"] as () => number)();
      return { printed: out.split("\n"), live: liveNow };
    })();
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed[0], "65");
  });
});

describe("fold: static constant-index sites", () => {
  it("constant-index gets and sets run exactly (checked sites keep their check)", async () => {
    const { printed, live } = await runMain(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 8 {
    a.push(i * 10);
    i += 1;
  }
  a.set(3, 999);
  println("\${a.get(3)}");
  println("\${a.get(0)}");
  println("\${a.get(7)}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    assert.deepEqual(printed.slice(0, 3), ["999", "0", "70"]);
  });

  it("an out-of-range constant index still traps on the checked spelling", async () => {
    // The fold must not move the trap: a.get(9) on a length-8 array traps
    // exactly as the arithmetic path would.
    const result = compile(`fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < 8 {
    a.push(i);
    i += 1;
  }
  let x = a.get(9);
  println("\${x}");
  0
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    assert.throws(() => (instance.exports["main"] as () => void)(), /unreachable|trap/i);
  });

  it("f32 elements round-trip bit-exactly through set/get at constant indexes", async () => {
    // The f32 slot stores raw bits: negative zero, a negative value, two
    // subnormals and a NaN survive the direct f32.load/f32.store path with
    // their bit patterns intact (read back through toBits). The NaN comes
    // from fromBits: a NaN an operation generates (`0.0 / 0.0`) carries the
    // engine's own sign — the wasm spec leaves a generated NaN's sign
    // non-deterministic (x86 hardware answers the negative indefinite NaN
    // where ARM answers the positive canonical one), so the engine's word
    // is not a test expectation; the next test pins the generated NaN
    // relationally.
    const { printed, live } = await runMain(`fn main() -> i32 {
  let mut a: Array[f32] = Array.new();
  let mut i = 0;
  while i < 6 {
    a.push(0.0);
    i += 1;
  }
  a.set(0, -1.5);
  a.set(1, 1e-40);
  a.set(2, f32.fromBits(2143289344));
  a.set(3, -0.0);
  a.set(4, 16777216.0);
  a.set(5, 2.0e-38);
  let mut acc: i64 = 0;
  let mut j = 0;
  while j < 6 {
    let bits = a.get(j).toBits();
    let mut b: i64 = bits as i64;
    if bits < 0 {
      b += 4294967296;
    }
    acc += b;
    j += 1;
  }
  println("\${acc}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    // -1.5 = 0xBFC00000, 1e-40 rounds to 0x000116C2, the fromBits NaN is
    // 0x7FC00000, -0.0 = 0x80000000, 2^24 = 0x4B800000, 2e-38 rounds to
    // 0x00D9C7DD — every pattern is written by the test, so the sum is
    // exact by construction on every engine.
    assert.equal(printed[0], "8788827807");
  });

  it("a NaN the engine generates keeps its own bits through set/get at constant indexes", async () => {
    // `0.0 / 0.0` keeps its runtime instruction (the constprop table never
    // folds a NaN-producing operation) and the wasm spec leaves the
    // generated NaN's sign to the engine. The storage path's obligation is
    // preservation: whatever pattern the engine answered, the set and get
    // at constant indexes carry it through unchanged — compared against
    // the bits captured before the store, on the same engine. The
    // fromBits NaNs ride the same path with their exact sign and payload
    // pinned (a negative sign and a non-canonical payload included).
    const { printed, live } = await runMain(`fn main() -> i32 {
  let nan: f32 = 0.0 / 0.0;
  let mut a: Array[f32] = Array.new();
  let mut i = 0;
  while i < 3 {
    a.push(0.0);
    i += 1;
  }
  a.set(0, nan);
  a.set(1, f32.fromBits(-4194303));
  a.set(2, f32.fromBits(2143294004));
  println("\${a.get(0).toBits() == nan.toBits()}");
  println("\${a.get(1).toBits() == -4194303}");
  println("\${a.get(2).toBits() == 2143294004}");
  0
}`);
    assert.equal(live, 0, "leaked objects");
    assert.deepEqual(printed.slice(0, 3), ["true", "true", "true"]);
  });
});

describe("unroll: the init scan crosses the unswitch guard (the unswitch widening)", () => {
  it("each unswitched copy full-unrolls with its init written before the guard", async () => {
    // The loop unswitching emits two specialized copies under one hoisted
    // guard `if`; each copy's counter init sits before the guard in the
    // parent list, outside a same-list init scan. The widening crosses the
    // guard with the branch-exclusivity law (the sibling arm never executes
    // on this path), finds the init, and each 32-trip copy becomes
    // straight-line body copies — no `while` survives inside either arm.
    const source = `fn main() -> i32 {
  let mut tbl: Array[i32] = Array.new(2, 0);
  tbl.set(0, 1);
  let g = tbl.get(0);
  let mut acc: i64 = 0;
  let mut i = 0;
  let n = 32;
  while i < n {
    if g == 1 {
      acc += (i * 7) as i64;
      acc += (i & 3) as i64;
    } else {
      acc -= (i * 5) as i64;
      acc ^= (i << 1) as i64;
    }
    i += 1;
  }
  (acc + n as i64 + g as i64) as i32
}`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    const main = result.ir!.funcs.find((f) => f.name === "main")!;
    // No `while` survives anywhere in main: both unswitched copies
    // straight-lined (the fill's negative-count guard `if` and the unswitch
    // guard are the only control instructions left).
    const whilesIn = (instrs: IrInstrList): number => {
      let found = 0;
      for (const ins of instrs) {
        if (ins.k === "while") {
          found += 1;
          found += whilesIn(ins.condInstrs);
          found += whilesIn(ins.body);
        } else if (ins.k === "if") {
          found += whilesIn(ins.then);
          found += whilesIn(ins.else);
        } else if (ins.k === "blockScope") found += whilesIn(ins.body);
      }
      return found;
    };
    assert.equal(whilesIn(main.body), 0, "both unswitched copies full-unrolled");
    await instantiateRho(result.wasm!.slice());
  });

  it("a loop nested in a loop's body keeps its same-list init law (no while crossing)", () => {
    // Branch exclusivity is an `if` law only. An inner loop whose init is
    // written ABOVE the outer while re-enters per outer iteration with the
    // counter at its exit value; an init assumed from above the outer loop
    // would be wrong from the second entry on, so the scan refuses and the
    // inner loop stays a loop.
    const source = `fn drive(n: i32) -> i32 {
  let mut total = 0;
  let mut r = 0;
  let trip = 8;
  let mut i = 0;
  while r < n {
    while i < trip {
      total += i;
      i += 1;
    }
    r += 1;
  }
  total
}
fn main() -> i32 {
  drive(4)
}
`;
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const drive = result.ir!.funcs.find((f) => f.name === "drive")!;
    let loops = 0;
    const walk = (instrs: IrInstrList): void => {
      for (const ins of instrs) {
        if (ins.k === "while") {
          loops += 1;
          walk(ins.condInstrs);
          walk(ins.body);
        } else if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        } else if (ins.k === "blockScope") walk(ins.body);
      }
    };
    walk(drive.body);
    // The inner loop stays: its counter's init sits above the outer `while`,
    // and a `while` ancestor never crosses (re-entry sees the exit value).
    assert.ok(loops >= 2, "the outer and inner loops survive (a while ancestor never crosses)");
  });
});
