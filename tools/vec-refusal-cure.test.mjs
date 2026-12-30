/**
 * The vectorizer-refusal cure's pins: the checked-slice guard chain and
 * the view phases' own calibrated ratio test, beside the vec predecessors
 * (byteidentity's vec-zip smoke, kernels-perf's window-arm gate).
 *
 * Three laws hold here:
 *
 * - THE REMARKS name every decision: the cure's shapes fire with their
 *   width/family/shape (the guard chain's own copy, the three-view map,
 *   the two-view reduce, the aliased re-sliced pair), and the refusal
 *   texts the walk names are the legacy texts (`body shape` for nested
 *   control, `unsupported call`, `alias` for a get after a set) — one
 *   record reads both engines.
 * - THE RATIO floor is the regression detector's: the widened arm beats
 *   its scalar twin by a deliberately-under-the-reading floor (the
 *   record's measured 1.50x on the big shape; an arm walking scalar
 *   reads ~1.0x and fails with headroom to spare, which is exactly the
 *   failure this gate exists to see). Ratios only, never walls: both
 *   arms sample the same interleaved window in one process, so load
 *   inflates both sides together. The guard law is kernels-perf's own:
 *   the calibration gate and the saturation bar skip with a named
 *   reason, the churn probe refuses a jittery clock, a round whose
 *   calibration reads past the burst bar counts for nothing.
 * - THE RECORD (lab/results/vec-refusal-cure.json) stays coherent: the
 *   A/B's schema fields, the validity laws it states, and the aliased
 *   pair's honest negative named beside its reading.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { calibrationReading, CALIBRATION_LOAD_FACTOR, SATURATION_LOADAVG_PER_CORE } from "../packages/compiler/dist/src/calibration.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const FORCE = process.env.RHO_WALLPINS === "1";

const CHURN_SPREAD_FACTOR = 1.8;
const ROUND_BURST_FACTOR = 1.8;

/** The cure shapes' sources: the guarded-slice spellings the walk now
 * names whole (each core takes Slice parameters — the handle-driven
 * spelling the kernels' cores carry). */
const sources = {
  // the guard chain's own single-view map: load, scale, store on one
  // view (the same-phase law; the guard computations are the check
  // group the walk marks as plumbing).
  guardMap: `fn vscale(mut dst: Slice[f64], n: i32) -> unit {
  let mut v = dst[0..n];
  let mut i = 0;
  while i < n { v[i] = v[i] * 2.5; i += 1; }
}
fn main() -> i32 {
  let d: Array[f64] = Array.new(64, 1.0);
  vscale(d[0..64], 64);
  print(d.get(3));
  0
}`,
  // the three-view map (the kernels' core shape).
  map3: (n) => `fn core(mut z: Slice[f64], a: Slice[f64], b: Slice[f64]) -> unit {
  let mut zv = z[0..${n}];
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let m = zv.len();
  let mut j = 0;
  while j < m { zv[j] = av[j] + bv[j]; j += 1; }
}
fn main() -> i32 {
  let mut z: Array[f64] = Array.new(${n}, 0.0);
  let mut a: Array[f64] = Array.new(${n}, 1.25);
  let mut b: Array[f64] = Array.new(${n}, 2.5);
  let rz = z[0..${n}];
  let ra = a[0..${n}];
  let rb = b[0..${n}];
  core(rz, ra, rb);
  print(z.get(0) + z.get(${n - 1}));
  0
}`,
  // the two-view reduce.
  reduce2: (n) => `fn core(a: Slice[f64], b: Slice[f64]) -> f64 {
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let m = av.len();
  let mut total: f64 = 0.0;
  let mut j = 0;
  while j < m { total += av[j] + bv[j]; j += 1; }
  total
}
fn main() -> i32 {
  let mut a: Array[f64] = Array.new(${n}, 1.5);
  let mut b: Array[f64] = Array.new(${n}, 2.25);
  let ra = a[0..${n}];
  let rb = b[0..${n}];
  print(core(ra, rb));
  0
}`,
  // the aliased pair: one root view re-sliced at two starts — the
  // alignment conjunct holds at runtime (the start difference aligned).
  aliased: (n) => `fn core(mut dst: Slice[f64], src: Slice[f64]) -> unit {
  let m = dst.len();
  let mut wv = dst[0..m];
  let rv = src[0..m];
  let mut j = 0;
  while j < m { wv[j] = rv[j] * 2.0; j += 1; }
}
fn main() -> i32 {
  let mut z: Array[f64] = Array.new(${n}, 1.0);
  let root = z[0..${n}];
  core(root[8..${n}], root[0..${n} - 8]);
  print(z.get(9));
  0
}`,
  // a get after a set in one body: the ordering law's own refusal (the
  // map shape is gets-then-sets; the second statement's get of the first
  // statement's receiver runs after its set).
  getAfterSet: `fn core(mut p: Slice[f64], mut q: Slice[f64]) -> unit {
  let mut pv = p[0..16];
  let mut qv = q[0..16];
  let mut i = 0;
  while i < 16 {
    pv[i] = qv[i] + 1.0;
    qv[i] = pv[i] * 2.0;
    i += 1;
  }
}
fn main() -> i32 {
  let d: Array[f64] = Array.new(16, 0.0);
  let e: Array[f64] = Array.new(16, 0.0);
  core(d[0..16], e[0..16]);
  print(d.get(0));
  0
}`,
};

function remarkOf(name, source) {
  const r = compile(source, { opt: "speed", vectorizeReport: true });
  assert.equal(r.ok, true, `${name} failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  return r.vectorizeReport.remarks.filter((rm) => rm.fn !== "main" && rm.fn !== "builtins.panicHookFire");
}

describe("vec-refusal-cure: the remarks name the cure's decisions", () => {
  it("the guard chain's own single-view map fires (width 2)", () => {
    const rems = remarkOf("guardMap", sources.guardMap);
    const rem = rems.find((x) => x.fn === "vscale");
    assert.ok(rem !== undefined, `no remark for vscale: ${JSON.stringify(rems)}`);
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 2);
    assert.equal(rem.family, "f64x2 f64x2_mul");
    assert.equal(rem.shape, "map");
  });

  it("the three-view map fires (the view phases state their distances)", () => {
    const rems = remarkOf("map3", sources.map3(64));
    const rem = rems.find((x) => x.fn === "core");
    assert.ok(rem !== undefined, `no remark for core: ${JSON.stringify(rems)}`);
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 2);
    assert.equal(rem.family, "f64x2 f64x2_add");
    assert.equal(rem.shape, "map");
  });

  it("the two-view reduce fires (the exact-order lane chain)", () => {
    const rems = remarkOf("reduce2", sources.reduce2(64));
    const rem = rems.find((x) => x.fn === "core");
    assert.ok(rem !== undefined, `no remark for core: ${JSON.stringify(rems)}`);
    assert.equal(rem.vectorized, true);
    assert.equal(rem.shape, "reduce");
  });

  it("the aliased re-sliced pair fires (the distance conjunct stated)", () => {
    const rems = remarkOf("aliased", sources.aliased(64));
    const rem = rems.find((x) => x.fn === "core");
    assert.ok(rem !== undefined, `no remark for core: ${JSON.stringify(rems)}`);
    assert.equal(rem.vectorized, true);
    assert.equal(rem.width, 2);
  });

  it("a get after a set refuses with alias (the ordering law's own text)", () => {
    const rems = remarkOf("getAfterSet", sources.getAfterSet);
    const rem = rems.find((x) => x.fn === "core");
    assert.ok(rem !== undefined, `no remark for core: ${JSON.stringify(rems)}`);
    assert.equal(rem.vectorized, false);
    assert.equal(rem.reason, "alias");
  });
});

/** One timed arm: compile, instantiate once, run main (checksum + leak
 * laws held before any timing counts). */
async function instantiateArm(source, build, label) {
  const compiled = compile(source, { opt: "speed", ...(build !== undefined ? { build } : {}) });
  assert.equal(compiled.ok, true, `${label} failed to compile: ${compiled.diagnostics.map((d) => d.message).join("; ")}`);
  let printed = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (t, fd) => {
    if (fd === 1) printed += t;
  });
  const main = instance.exports.main;
  const live = () => instance.exports.__rho_live_objects();
  return {
    run: () => {
      printed = "";
      const t0 = performance.now();
      const rc = main();
      const ms = performance.now() - t0;
      if (rc !== 0) throw new Error(`${label}: main() returned ${rc}`);
      const alive = live();
      if (alive !== 0) throw new Error(`${label}: leaked ${alive} object(s)`);
      return { ms, line: printed.trim() };
    },
    label,
  };
}

function calibrationClassGuards(stage) {
  const cal = calibrationReading();
  if (cal.verdict === "loaded") {
    return `calibration gate (${stage}): the fixed kernel read ${cal.observedMs.toFixed(1)}ms against the ${cal.referenceMs.toFixed(1)}ms anchor (${cal.ratio.toFixed(2)}x, over the ${CALIBRATION_LOAD_FACTOR}x factor) — the machine is uniformly slow right now; re-run on a quiet machine or re-measure the anchor`;
  }
  const load1m = os.loadavg()[0];
  const bar = os.cpus().length * SATURATION_LOADAVG_PER_CORE;
  if (load1m >= bar) {
    return `saturation re-read (${stage}): the 1-minute load average ${load1m.toFixed(1)} sits at or over the bar ${bar.toFixed(0)} (SATURATION_LOADAVG_PER_CORE x cores) — re-run under the bar`;
  }
  return undefined;
}

describe("vec-refusal-cure: the widened walk beats its scalar twin (the ratio floor)", () => {
  const N = 1_048_576;
  const REPS = 12;
  const FLOOR = 1.25; // the record's big-shape reading is 1.50x; an arm walking scalar reads ~1.0x

  it(`the three-view map's speed build reads at least ${FLOOR}x over the features=[] twin`, async (t) => {
    const openGuard = calibrationClassGuards("open");
    if (openGuard !== undefined && !FORCE) {
      t.skip(openGuard);
      return;
    }

    const kernel = `fn core(mut z: Slice[f64], a: Slice[f64], b: Slice[f64]) -> unit {
  let mut zv = z[0..${N}];
  let av = a[0..${N}];
  let bv = b[0..${N}];
  let m = zv.len();
  let mut j = 0;
  while j < m { zv[j] = av[j] + bv[j]; j += 1; }
}
fn main() -> i32 {
  let mut z: Array[f64] = Array.new(${N}, 0.0);
  let mut a: Array[f64] = Array.new(${N}, 1.25);
  let mut b: Array[f64] = Array.new(${N}, 2.5);
  let rz = z[0..${N}];
  let ra = a[0..${N}];
  let rb = b[0..${N}];
  let mut rep = 0;
  while rep < ${REPS} {
    core(rz, ra, rb);
    rep += 1;
  }
  let mut sum: f64 = 0.0;
  let mut k = 0;
  while k < ${N} { sum += z.get(k); k += 1; }
  println("\${sum.toBits()}");
  0
}`;
    const arms = {
      simd: await instantiateArm(kernel, undefined, "map3/simd"),
      scalar: await instantiateArm(kernel, { features: [] }, "map3/scalar"),
    };
    const outs = {};
    for (const [name, arm] of Object.entries(arms)) outs[name] = arm.run().line;
    assert.equal(outs.simd, outs.scalar, `the arms disagree — ${JSON.stringify(outs)} (a divergence is a bug, not a rounding story)`);

    for (const arm of Object.values(arms)) {
      for (let w = 0; w < 2; w++) arm.run();
    }
    // The churn probe: five reps of the faster arm, median vs min.
    const probe = [];
    for (let i = 0; i < 5; i++) probe.push(arms.simd.run().ms);
    probe.sort((x, y) => x - y);
    const spread = probe[2] / Math.max(probe[0], 0.001);
    if (spread > CHURN_SPREAD_FACTOR && !FORCE) {
      t.skip(`churn probe: the workload spread ${spread.toFixed(2)}x past the ${CHURN_SPREAD_FACTOR}x bar — jittery load; re-run on a quiet window`);
      return;
    }

    const names = ["simd", "scalar"];
    const mins = { simd: Infinity, scalar: Infinity };
    let healthy = 0;
    let attempts = 0;
    while (healthy < 3 && attempts < 12) {
      attempts += 1;
      const order = attempts % 2 === 0 ? names : [...names].reverse();
      const times = {};
      for (const n of order) times[n] = arms[n].run().ms;
      const cal = calibrationReading();
      if (cal.ratio <= ROUND_BURST_FACTOR) {
        healthy += 1;
        for (const n of order) {
          if (times[n] < mins[n]) mins[n] = times[n];
        }
      }
    }
    assert.ok(healthy >= 3, `only ${healthy} healthy rounds in ${attempts} attempts — the machine rides a sustained burst; re-run`);
    const ratio = mins.simd / mins.scalar;
    console.log(`vec-refusal-cure/map3-1m: simd/scalar ${ratio.toFixed(3)} (simd ${mins.simd.toFixed(2)}ms scalar ${mins.scalar.toFixed(2)}ms, floor ${FLOOR}x)`);
    assert.ok(
      ratio <= 1 / FLOOR,
      `the widened walk reads ${ratio.toFixed(3)} simd/scalar — past the ${(1 / FLOOR).toFixed(2)} bar (the floor is ${(1 / FLOOR).toFixed(2)}x; an arm walking scalar reads ~1.0x and fails exactly here)`,
    );
  });
});

describe("vec-refusal-cure: the A/B record stays coherent", () => {
  it("the record exists, carries the schema fields, and states the validity laws", () => {
    const path = join(root, "lab/results/vec-refusal-cure.json");
    assert.ok(existsSync(path), "lab/results/vec-refusal-cure.json is absent — the cure's A/B record is owed");
    const rec = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(rec.kernel, "vec-refusal-cure");
    assert.ok(rec.method.includes("features=[]"), "the method does not name the scalar-twin arm");
    assert.ok(rec.method.includes("bit-equality"), "the method does not name the identity law");
    assert.ok(rec.calibration && rec.calibration.before && rec.calibration.after, "the calibration readings are missing");
    for (const name of ["map3f64-2m", "map3i32-4m", "reduce2f64-2m", "sliceaxpy-2m", "aliased-2m", "map3f64-257"]) {
      const w = rec.configs[name];
      assert.ok(w !== undefined, `the record carries no reading for ${name}`);
      assert.ok(typeof w.ratio === "number", `${name}: the ratio is missing`);
      assert.ok(Array.isArray(w.rounds) && w.rounds.length >= 9, `${name}: the rounds are missing`);
      assert.ok(typeof w.cal_max === "number", `${name}: the per-round calibration is missing`);
      assert.ok(w.scalar && w.simd && typeof w.scalar.min_ms === "number" && typeof w.simd.min_ms === "number", `${name}: the arms' walls are missing`);
    }
    for (const name of ["map3f64-2m", "map3i32-4m", "reduce2f64-2m"]) {
      const w = rec.wasmtime[name];
      assert.ok(w !== undefined && typeof w.ratio === "number", `${name}: the wasmtime floor reading is missing`);
    }
  });
});
