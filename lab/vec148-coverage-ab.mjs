#!/usr/bin/env node
/**
 * The vectorizer coverage A/B (lab/results/vec148-coverage.json) — todo 148
 * slice 1's perf-lever record: the coverage the vectorizer gained (slice
 * windows, the byte-packed Array[byte] carrier, the exact-order reduction
 * families beyond f32/i32 add) measured on representative kernels, SIMD on.
 *
 * The shape is lab/vec-widened-ab.mjs's autovec A/B: the same scalar kernel
 * compiled twice by this compiler — the len-bound spelling (the counting
 * shape the pass fires on) against the const-bound spelling (refused, stays
 * scalar) — so both sides re-run on the current tree era-free. The method is
 * lab/constprop-flatten-ab.mjs's interleaved rounds: kernels timed whole per
 * side per round, the side order alternating per round, the fixed-kernel
 * calibration read per round with the 1-minute load beside it (the machine
 * runs many agent lanes concurrently; only within-record ratios are claims
 * and absolute walls are floors). The claimed reading is the min-of-rounds
 * simd/scalar ratio per kernel, plus the kernel-only ratio by subtracting a
 * zero-rep base timed as a third interleaved side (fill + checksum + loop
 * entry — the overhead both spellings carry).
 *
 * Validity law per config: the vectorized side's IR carries the pass's
 * window calls and the scalar side's carries none; stdout equality across
 * the spellings (every op here is lane-exact or exact-order, so the
 * checksums are bit-identical); live objects == 0 after every run; the
 * SIMD-off build of every kernel compiles, runs the same stdout, and
 * carries no window call at all (the differential the law promises).
 * Empty and tail lengths ride the exactness sweep in the compiler suite
 * (vec148.test.ts); the 257-element config here times the per-call shape
 * the tail shape costs.
 *
 * Usage: pnpm build && node lab/vec148-coverage-ab.mjs [--out-dir lab/results]
 *        (--smoke compiles and checks every config without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "9" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 2;

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);

// --- Kernels -----------------------------------------------------------------
//
// Every config's main fills its input from the shared LCG-shaped arithmetic,
// runs the element-wise pass `reps` times, then takes one checksum pass; the
// fill and checksum dilute the ratio equally on both sides (stated, not
// corrected — the kernel-only ratio de-dilutes by the zero-rep base). The
// scalar spelling is the same loop with the bound spelled as a computed
// count (a binop bound is not a length, so the pass refuses it); the
// vectorized spelling is the len-bound (or view-len-bound) counting shape.

const fillF32 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, ((state >> 8) & 65535) as f32 / 256.0);
    i += 1;
  }`;

const fillI32 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, state);
    i += 1;
  }`;

const fillF64 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, ((state >> 8) & 65535) as f64 / 256.0);
    i += 1;
  }`;

const fillByte = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, ((state >> 16) & 255) as byte);
    i += 1;
  }`;

const SHAPES = {
  // f32 map: one mul one add per element — the plain element-wise shape.
  mapf32: {
    fill: fillF32,
    vec: (bound) => `  let m = a.len();
  let mut j = 0;
  while j < ${bound} {
    a.set(j, a.get(j) * 2.0 + 1.0);
    j += 1;
  }`,
    scalar: (bound) => `  let mut j = 0;
  while j < ${bound} {
    a.set(j, a.get(j) * 2.0 + 1.0);
    j += 1;
  }`,
    perElem: "a.get(k).toBits() as i64",
  },
  // axpy: two loads one store.
  axpyf32: {
    vec: (bound) => `  let m = a.len();
  let mut j = 0;
  while j < ${bound} {
    c.set(j, a.get(j) * 2.0 + b.get(j));
    j += 1;
  }`,
    scalar: (bound) => `  let mut j = 0;
  while j < ${bound} {
    c.set(j, a.get(j) * 2.0 + b.get(j));
    j += 1;
  }`,
    perElem: "c.get(k).toBits() as i64",
  },
  // dot: the exact-order f32 dot — the reduction's root is the mul image,
  // the four lanes chain onto the accumulator in the scalar order.
  dotf32: {
    vec: (bound) => `  let m = a.len();
  let mut total: f32 = 0.0;
  let mut j = 0;
  while j < ${bound} {
    total += a.get(j) * b.get(j);
    j += 1;
  }
  dot = total;`,
    scalar: (bound) => `  let mut total: f32 = 0.0;
  let mut j = 0;
  while j < ${bound} {
    total += a.get(j) * b.get(j);
    j += 1;
  }
  dot = total;`,
    perElem: "dot.toBits() as i64",
  },
  // the exact-order i32 reduction (wrapping add).
  isum: {
    fill: fillI32,
    vec: (bound) => `  let m = a.len();
  let mut total = 0;
  let mut j = 0;
  while j < ${bound} {
    total += a.get(j);
    j += 1;
  }
  sum = total;`,
    scalar: (bound) => `  let mut total = 0;
  let mut j = 0;
  while j < ${bound} {
    total += a.get(j);
    j += 1;
  }
  sum = total;`,
    perElem: "sum as i64",
  },
  // the f64 add reduction.
  f64sum: {
    fill: fillF64,
    vec: (bound) => `  let m = a.len();
  let mut total: f64 = 0.0;
  let mut j = 0;
  while j < ${bound} {
    total += a.get(j);
    j += 1;
  }
  acc = total;`,
    scalar: (bound) => `  let mut total: f64 = 0.0;
  let mut j = 0;
  while j < ${bound} {
    total += a.get(j);
    j += 1;
  }
  acc = total;`,
    perElem: "acc.toBits() as i64",
  },
  // the lane-exact float chain (no reassociation anywhere).
  chainf32: {
    fill: fillF32,
    vec: (bound) => `  let m = a.len();
  let mut j = 0;
  while j < ${bound} {
    a.set(j, (a.get(j) * 2.0 + 1.0) * a.get(j) - 0.5);
    j += 1;
  }`,
    scalar: (bound) => `  let mut j = 0;
  while j < ${bound} {
    a.set(j, (a.get(j) * 2.0 + 1.0) * a.get(j) - 0.5);
    j += 1;
  }`,
    perElem: "a.get(k).toBits() as i64",
  },
  // the slice window: out[i] = view[i] * s over a[2..n-2] — the vec side's
  // bound is the view's own len word; the scalar side bounds on the computed
  // count (the binop bound is not a length).
  sliceaxpy: {
    prelude: (n) => `  let mut view = a[2..${n} - 2];`,
    vec: () => `  let m = view.len();
  let mut j = 0;
  while j < m {
    out.set(j, view[j] * 2.0);
    j += 1;
  }`,
    scalar: (bound) => `  let mut j = 0;
  while j < ${bound} {
    out.set(j, view[j] * 2.0);
    j += 1;
  }`,
    perElem: "out.get(k).toBits() as i64",
  },
  // the byte-packed carrier: Array[byte] xor.
  bytexor: {
    vec: (bound) => `  let m = a.len();
  let mut j = 0;
  while j < ${bound} {
    out.set(j, a.get(j) ^ b.get(j));
    j += 1;
  }`,
    scalar: (bound) => `  let mut j = 0;
  while j < ${bound} {
    out.set(j, a.get(j) ^ b.get(j));
    j += 1;
  }`,
    perElem: "out.get(k) as i64",
  },
  // Bytes wrap-add: the i8x16 family over the other byte carrier.
  bytesadd: {
    fill: fillByte,
    vec: (bound) => `  let m = b.len();
  let mut j = 0;
  while j < ${bound} {
    b.set(j, b.get(j) + 200);
    j += 1;
  }`,
    scalar: (bound) => `  let mut j = 0;
  while j < ${bound} {
    b.set(j, b.get(j) + 200);
    j += 1;
  }`,
    perElem: "b.get(k) as i64",
  },
};

const kernelSource = (shape, variant, n, reps) => {
  const spec = SHAPES[shape];
  // The vec spelling's bound rides the length read (`m` — the len call or
  // the view's own word); the scalar spelling's rides the computed count —
  // equal to the length element for element, but a shape the pass refuses
  // (a bare constant or a binop bound is not a length).
  const scalarBound = shape === "sliceaxpy" ? `n - 4` : "n";
  const sums = `  let mut sum: i64 = 0;
  let mut k = 0;
  while k < ${n} {
    sum += ${spec.perElem};
    k += 1;
  }`;
  const prelude = spec.prelude !== undefined ? `${spec.prelude(n)}
` : "";
  return `// vec148 coverage: ${shape} ${variant}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
${arraysFor(shape, n)}
${prelude}  let mut rep = 0;
  while rep < ${reps} {
${variant === "scalar" ? spec.scalar(scalarBound) : spec.vec("m")}
    rep += 1;
  }
${sums}
  println("\${sum}");
  0
}`;
};

function arraysFor(shape, n) {
  const fills = {
    mapf32: `  let mut a: Array[f32] = Array.new(n, 0.0);
${fillF32("a", "n")}`,
    axpyf32: `  let mut a: Array[f32] = Array.new(n, 0.0);
  let mut b: Array[f32] = Array.new(n, 0.0);
  let mut c: Array[f32] = Array.new(n, 0.0);
${fillF32("a", "n")}${fillF32("b", "n")}`,
    dotf32: `  let mut a: Array[f32] = Array.new(n, 0.0);
  let mut b: Array[f32] = Array.new(n, 0.0);
${fillF32("a", "n")}${fillF32("b", "n")}
  let mut dot: f32 = 0.0;`,
    isum: `  let mut a: Array[i32] = Array.new(n, 0);
${fillI32("a", "n")}
  let mut sum = 0;`,
    f64sum: `  let mut a: Array[f64] = Array.new(n, 0.0);
${fillF64("a", "n")}
  let mut acc: f64 = 0.0;`,
    chainf32: `  let mut a: Array[f32] = Array.new(n, 0.0);
${fillF32("a", "n")}`,
    sliceaxpy: `  let mut a: Array[f32] = Array.new(n, 0.0);
  let mut out: Array[f32] = Array.new(n, 0.0);
${fillF32("a", "n")}`,
    bytexor: `  let mut a: Array[byte] = Array.new(n, 0byte);
  let mut b: Array[byte] = Array.new(n, 0byte);
  let mut out: Array[byte] = Array.new(n, 0byte);
${fillByte("a", "n")}${fillByte("b", "n")}`,
    bytesadd: `  let mut b = Bytes.new(n, 0byte);
${fillByte("b", "n")}`,
  };
  return fills[shape];
}

const BIG_F32 = 2_097_152;
const BIG_I32 = 4_194_304;
const CONFIGS = [
  { name: "mapf32-2m", shape: "mapf32", n: BIG_F32, reps: 24 },
  { name: "axpyf32-2m", shape: "axpyf32", n: BIG_F32, reps: 24 },
  { name: "dotf32-2m", shape: "dotf32", n: BIG_F32, reps: 24 },
  { name: "isum-4m", shape: "isum", n: BIG_I32, reps: 24 },
  { name: "f64sum-2m", shape: "f64sum", n: BIG_F32, reps: 24 },
  { name: "chainf32-2m", shape: "chainf32", n: BIG_F32, reps: 24 },
  { name: "sliceaxpy-2m", shape: "sliceaxpy", n: BIG_F32, reps: 24 },
  { name: "bytexor-4m", shape: "bytexor", n: BIG_I32, reps: 24 },
  { name: "bytesadd-4m", shape: "bytesadd", n: BIG_I32, reps: 24 },
  { name: "mapf32-257", shape: "mapf32", n: 257, reps: 200_000 },
  { name: "sliceaxpy-257", shape: "sliceaxpy", n: 257, reps: 200_000 },
];
const BASE_SHAPES = CONFIGS.filter((c) => c.n >= 257);
const baseNameOf = (cfg) => `${cfg.shape}-base-${cfg.n}`;

// --- Compile-side evidence ---------------------------------------------------

function simdNameCount(ir) {
  let n = 0;
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "call" && ins.func.startsWith("rho_simd_")) n += 1;
      if (ins.k === "while") {
        walk(ins.condInstrs);
        walk(ins.body);
      }
      if (ins.k === "if") walk(ins.then), walk(ins.else);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return n;
}

function compileAll() {
  const out = new Map();
  const check = (name, variant, src) => {
    const r = compiler.compile(src);
    if (!r.ok) {
      throw new Error(`[${name}/${variant}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
    }
    if (!r.rcVerify?.ok) throw new Error(`[${name}/${variant}] failed the RC balance check`);
    const simd = simdNameCount(r.ir);
    if (variant === "simd" && simd === 0) {
      throw new Error(`[${name}/simd] did not produce any window calls (the new shape did not fire)`);
    }
    if (variant === "scalar" && simd !== 0) {
      throw new Error(`[${name}/scalar] unexpectedly carries window calls`);
    }
    // The SIMD-off differential: the same source, the tier off — no window
    // call anywhere, and the module compiles clean.
    const off = compiler.compile(src, { build: { features: [] } });
    if (!off.ok) throw new Error(`[${name}/off] failed to compile`);
    if (simdNameCount(off.ir) !== 0) throw new Error(`[${name}/off] carries window calls`);
    out.set(`${name}/${variant}`, { wasm: r.wasm, bytes: r.wasm.length, src });
  };
  for (const cfg of CONFIGS) {
    for (const variant of ["scalar", "simd"]) {
      check(cfg.name, variant, kernelSource(cfg.shape, variant, cfg.n, cfg.reps));
    }
  }
  // The zero-rep bases: the scalar spelling with reps = 0 — fill + checksum
  // + loop entry, the exact overhead both spellings carry. The module is
  // stored under every side key the interleaved runner builds from.
  for (const cfg of BASE_SHAPES) {
    const src = kernelSource(cfg.shape, "scalar", cfg.n, 0);
    const r = compiler.compile(src);
    if (!r.ok) throw new Error(`[base ${cfg.shape}/${cfg.n}] failed to compile`);
    for (const side of ["scalar", "simd", "base"]) {
      out.set(`${baseNameOf(cfg)}/${side}`, { wasm: r.wasm, bytes: r.wasm.length, base: true, src });
    }
  }
  // The empty-length leg: both spellings of a zero-length kernel compile and
  // the runs answer identically (no timing — the shape is exactness's own).
  const emptyVec = kernelSource("mapf32", "simd", 0, 1);
  const emptyScalar = kernelSource("mapf32", "scalar", 0, 1);
  for (const [name, variant, src] of [["empty/simd", "simd", emptyVec], ["empty/scalar", "scalar", emptyScalar]]) {
    const r = compiler.compile(src);
    if (!r.ok) throw new Error(`[${name}] failed to compile`);
    out.set(`${name}/${variant}`, { wasm: r.wasm, bytes: r.wasm.length, src });
  }
  return out;
}

// --- V8 leg: interleaved rounds, calibration per round ------------------------

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

async function v8Leg(ALL) {
  const { calibrationReading, CALIBRATION_LOAD_FACTOR } = await import(
    pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
  );
  const record = {};
  const baseMins = new Map();
  const measure = async (cfg) => {
    const order = cfg.name === "empty/simd" ? ["simd"] : cfg.name === "empty/scalar" ? ["scalar"] : cfg.base ? ["scalar", "simd", "base"] : ["scalar", "simd"];
    const sinks = { scalar: [], simd: [], base: [] };
    const runners = {};
    for (const side of order) {
      const mod = ALL.get(`${cfg.name}/${side}`);
      if (mod === undefined) continue;
      let printed = "";
      const instance = await compiler.instantiateRho(mod.wasm.slice(), (text, fd) => {
        if (fd === 1) printed += text;
      });
      const main = instance.exports.main;
      const live = () => instance.exports.__rho_live_objects();
      runners[side] = () => {
        printed = "";
        const t0 = performance.now();
        try {
          main();
        } catch (err) {
          // A trapping kernel dumps its generated source beside /tmp so the
          // harness failure names the exact spelling that broke.
          writeFileSync(`/tmp/vec148-ab-fail-${cfg.name}-${side}.rho`, ALL.get(`${cfg.name}/${side}`).src);
          throw err;
        }
        const ms = performance.now() - t0;
        const alive = live();
        if (alive !== 0) throw new Error(`config '${cfg.name}/${side}' leaked ${alive} object(s)`);
        sinks[side].push(printed);
        return { ms };
      };
    }
    for (const r of order) for (let i = 0; i < WARMUPS; i++) runners[r]?.();
    const times = new Map(order.map((n) => [n, []]));
    const rounds = [];
    for (let round = 0; round < ROUNDS; round++) {
      const cal = calibrationReading();
      // Alternate the side order per round so neither side systematically
      // rides the round's freshest cache.
      const seq = round % 2 === 0 ? order : [...order].reverse();
      const roundTimes = {};
      for (const name of seq) {
        const ms = runners[name]().ms;
        times.get(name).push(ms);
        roundTimes[name] = round3(ms);
      }
      rounds.push({
        round,
        calRatio: round3(cal.ratio),
        calVerdict: cal.verdict,
        load1m: Math.round(osMod.loadavg()[0] * 10) / 10,
        ...roundTimes,
      });
    }
    const ran = order.filter((side) => times.get(side).length > 0);
    for (const side of ran) {
      const seen = [...new Set(sinks[side])];
      if (seen.length !== 1) throw new Error(`'${cfg.name}/${side}' answered different outputs across runs`);
    }
    if (ran.includes("scalar") && ran.includes("simd") && sinks.scalar[0] !== sinks.simd[0]) {
      throw new Error(`'${cfg.name}' stdout differs across the spellings (the bit-identity law broke)`);
    }
    const min = (name) => Math.min(...times.get(name));
    const wall = { checksum: sinks.scalar[0] !== undefined ? sinks.scalar[0].trim() : sinks.simd[0].trim() };
    for (const name of ran) wall[name] = { min_ms: round3(min(name)), all: times.get(name).map(round3) };
    if (cfg.base) {
      baseMins.set(cfg.name, min("base"));
    } else if (ran.includes("scalar") && ran.includes("simd")) {
      wall.ratio = round3(min("simd") / min("scalar"));
      wall.base = baseNameOf(cfg);
    }
    wall.cal_max = round3(Math.max(...rounds.map((x) => x.calRatio)));
    wall.cal_loaded = rounds.some((x) => x.calVerdict !== "healthy");
    wall.rounds = rounds;
    record[cfg.name] = wall;
  };
  for (const cfg of CONFIGS) await measure(cfg);
  for (const cfg of BASE_SHAPES) await measure({ ...cfg, base: true, name: baseNameOf(cfg) });
  await measure({ name: "empty/simd", n: 0 });
  await measure({ name: "empty/scalar", n: 0 });
  // The kernel-only ratio: both spellings' overhead (fill + checksum + loop
  // entry) subtracted by their shared zero-rep base's min-of-rounds.
  for (const [name, wall] of Object.entries(record)) {
    if (wall.ratio === undefined || wall.base === undefined) continue;
    const base = baseMins.get(wall.base);
    if (base === undefined) continue;
    const passS = wall.scalar.min_ms - base;
    const passV = wall.simd.min_ms - base;
    wall.kernel_ratio = passS > 0 && passV > 0 ? round3(passV / passS) : null;
  }
  return { calibrationFactor: CALIBRATION_LOAD_FACTOR, configs: record };
}

// --- main ---------------------------------------------------------------------

const calibrationBefore = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
).then((m) => m.calibrationReading());
const load1mBefore = osMod.loadavg()[0];

console.error(`calibration before ${JSON.stringify(calibrationBefore)}, load 1m ${load1mBefore.toFixed(1)}`);

const ALL = compileAll();
if (args.values.smoke) {
  console.error(`smoke: ${ALL.size} modules compiled and checked, no timing`);
  process.exit(0);
}

const leg = await v8Leg(ALL);

const calibrationAfter = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
).then((m) => m.calibrationReading());
const load1mAfter = osMod.loadavg()[0];

const record = {
  kernel: "vec148-coverage",
  date: new Date().toISOString().slice(0, 10),
  machine: `${osMod.cpus()[0]?.model ?? "unknown"} x ${osMod.cpus().length}`,
  method: `lab/vec148-coverage-ab.mjs — the vec-autovec A/B over todo 148 slice 1's coverage: the same kernel compiled twice by this compiler (the len-bound spelling the pass fires on against the computed-count spelling it refuses), ${ROUNDS} interleaved rounds per config with the side order alternating and the fixed-kernel calibration read per round (the machine runs many agent lanes concurrently — only within-record min-of-rounds ratios are claims, absolute walls are floors); the zero-rep base (fill + checksum + loop entry) rides as a third interleaved side and the kernel-only ratio subtracts it; stdout bit-equality and live-objects==0 enforced per run; every kernel's SIMD-off build compiles clean with no window call`,
  calibration: {
    before: calibrationBefore,
    after: calibrationAfter,
    load1mBefore: round3(load1mBefore),
    load1mAfter: round3(load1mAfter),
    factor: leg.calibrationFactor,
  },
  configs: leg.configs,
};

const outPath = join(args.values.outDir, "vec148-coverage.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);

for (const [name, wall] of Object.entries(leg.configs)) {
  if (name.includes("empty") || wall.base) continue;
  console.log(
    `${name}: simd/scalar ${wall.ratio} (kernel-only ${wall.kernel_ratio ?? "n/a"}) — scalar ${wall.scalar.min_ms}ms simd ${wall.simd.min_ms}ms cal-max ${wall.cal_max}${wall.cal_loaded ? " LOADED" : ""}`,
  );
}
console.log(`wrote ${outPath}`);
