// The guarded inline enum's calibrated ratio pin: the tree-shaped value
// (an inline enum whose payload slots carry heap handles — the json-tree
// lever) rides its tag-guarded group arrays, and the pin holds the lever's
// reason to exist: the guarded tree spelling is not meaningfully slower
// than the boxed-tree twin (the same tree over heap nodes — the master
// layout). On the reference hardware the guarded spelling wins outright
// (the tree's per-node heap boxes and their RC header traffic disappear —
// the lab/results/perfcure-jsoninline-*.json record carries the measured
// A/B); the bound is deliberately loose, the constprop pin's law: a smoke
// alarm for the lever's reason to exist, not a benchmark.
//
// Master's qualification keeps the swept single-variant reading for now,
// so the lever's json-tree arm (two heap-declaring variants) BOXES and
// the wall times boxed against boxed until the qualpins line's activation
// lands complete over the corpus — the ratio law holds trivially there,
// and the arm-layouts pin below names the layouts so the activation's
// flip reds here first.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, EnumDef, instantiateRho } from "../src/index.js";
import { performance } from "node:perf_hooks";
import { churnReading, revalidateWallPin, skipOnLoadedMachine, skipOnSaturatedMachine, skipWallPin } from "./wall-pins.js";

// The guarded spelling: the node enum's payload slots carry heap handles
// (string; Array[N]) — the qualification admits them, the tag-guarded
// group arrays store the nodes INLINE, and the walk reads them back.
const guarded = `enum N {
  Num(f64),
  Word(string),
  Kids(Array[N]),
}
fn build(depth: i64) -> N {
  if depth <= 0 { N.Word("leaf") } else {
    let mut kids: Array[N] = Array.new();
    kids.push(build(depth - 1));
    kids.push(build(depth - 1));
    N.Kids(kids)
  }
}
fn weigh(n: N, acc: i64) -> i64 {
  match n {
    N.Num(x) => acc + (x as i64),
    N.Word(s) => acc + (s.len() as i64),
    N.Kids(a) => {
      let mut t = acc;
      for k in 0..a.len() { t = weigh(a[k], t); }
      t
    }
  }
}
fn main() -> i64 {
  let tree = build(10);
  weigh(tree, 0)
}`;

// The boxed twin: the SAME tree over HEAP nodes — each node a boxed enum
// (the Pair variant's second payload slot refuses the inline layout, so the
// enum stays boxed and every node is a heap object with an RC header), the
// pointer-array family underneath. The computation is identical.
const boxed = `fn build(depth: i64) -> B {
  if depth <= 0 { B.Word("leaf") } else {
    let mut kids: Array[B] = Array.new();
    kids.push(build(depth - 1));
    kids.push(build(depth - 1));
    B.Kids(kids)
  }
}
fn weigh(n: B, acc: i64) -> i64 {
  match n {
    B.Num(x) => acc + (x as i64),
    B.Word(s) => acc + (s.len() as i64),
    B.Pair(x, s) => acc + (x as i64) + (s.len() as i64),
    B.Kids(a) => {
      let mut t = acc;
      for k in 0..a.len() { t = weigh(a[k], t); }
      t
    }
  }
}
fn main() -> i64 {
  let tree = build(10);
  weigh(tree, 0)
}
enum B {
  Num(f64),
  Word(string),
  Pair(f64, string),
  Kids(Array[B]),
}`;

async function timedMain(source: string): Promise<() => number> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const main = instance.exports["main"] as () => number;
  const answer = main(); // warm-up, and the identity read
  return () => {
    const t0 = performance.now();
    const v = main();
    return performance.now() - t0 + (v === answer ? 0 : Number.NaN);
  };
}

describe("guarded enum: the ratio wall's arm layouts", () => {
  it("names both arms: the json-tree arm boxes under master's law, the boxed twin stays boxed", () => {
    // The wall compares the two trees' wall clock; if the qualifier's
    // answer ever flips (a silent misqualification), the wall would time
    // boxed against boxed and stay green. These asserts name the arms so
    // the flip reds here first (the audit's chosen-layout law; the full
    // pin lives in guarded-enum-qualification.test.ts). Master's law is
    // the swept single-variant reading, so BOTH arms box for now — the
    // qualpins line's slot-identity reading (the guarded arm qualifying)
    // reds this pin the day it lands, which is the pin's job.
    const g = compile(guarded);
    assert.equal(g.ok, true, JSON.stringify(g.diagnostics));
    const gDef = g.ir!.enums.find((e: EnumDef) => e.name === "N")!;
    assert.equal(gDef.inline, undefined, "the json-tree arm boxes: two heap-declaring variants refuse the single-guarded-slot law");
    const b = compile(boxed);
    assert.equal(b.ok, true, JSON.stringify(b.diagnostics));
    const bDef = b.ir!.enums.find((e: EnumDef) => e.name === "B")!;
    assert.equal(bDef.inline, undefined, "the boxed arm keeps the boxed layout (the sweep deletes the refused flag)");
  });
});

describe("guarded enum: the perf pin (the json-tree lever's ratio law)", () => {
  it("the guarded tree spelling stays within 1.15x of the boxed twin", async (t) => {
    // The wall law's three guarded stages (constprop.test.ts's pattern):
    // the calibration gate first — a uniformly slow machine skips before
    // anything compiles — then the churn probe, then the pre-assert
    // re-validation. The two programs alternate per round and each side
    // takes the MIN of its rounds: background load only ever inflates a
    // reading, so the min is the load-robust estimator.
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    const g = await timedMain(guarded);
    const probe = churnReading(() => { g(); });
    if (skipWallPin(t, probe)) return;
    const b = await timedMain(boxed);
    const gAll: number[] = [];
    const bAll: number[] = [];
    const ROUNDS = 5;
    for (let r = 0; r < ROUNDS; r++) {
      gAll.push(g());
      bAll.push(b());
    }
    const gMin = Math.min(...gAll);
    const bMin = Math.min(...bAll);
    if (revalidateWallPin(t, () => { g(); }, probe.min, gAll, bAll)) return;
    assert.ok(
      !Number.isNaN(gMin) && !Number.isNaN(bMin),
      "the timed mains compute identical answers across rounds",
    );
    assert.ok(
      gMin <= bMin * 1.15,
      `guarded tree ${gMin.toFixed(1)}ms over the 1.15x law vs boxed twin ${bMin.toFixed(1)}ms`,
    );
  });
});
