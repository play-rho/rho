#!/usr/bin/env node
/**
 * The vectorizer-refusal cure A/B (lab/results/vec-refusal-cure.json) —
 * the checked-slice guard chain and the view phases' own record: the
 * Slice-carried kernel shapes the census's largest gap class rode (the
 * loop vectorizer refused every slice-carried body through the check
 * group) measured SIMD-on against the scalar twin, same source both
 * sides.
 *
 * The arms: the guarded-slice spelling compiled twice by this compiler —
 * the speed build (the pass widens: window calls in the IR) against the
 * features=[] build (the tier off, the scalar twin). The protocol is
 * lab/vec-coverage-ab.mjs's interleaved rounds: kernels timed whole per
 * side per round, the side order alternating per round, the fixed-kernel
 * calibration read per round with the 1-minute load beside it (only
 * within-record ratios are claims; absolute walls are floors). The
 * zero-rep base (fill + checksum + loop entry) rides per build as a
 * third interleaved side and the kernel-only ratio subtracts it. The
 * wasmtime leg spawns the same modules min-of-rounds and names the
 * load; under load its ratios are floors, never claims.
 *
 * Validity law per config: the speed build's IR carries the pass's
 * window calls and the off build's carries none; stdout equality across
 * the arms (the identity law — every shape here answers its scalar twin
 * byte for byte, the suite pins hold it at every sweep size);
 * live objects == 0 after every run.
 *
 * Usage: pnpm build && node lab/vec-refusal-cure-ab.mjs [--out-dir lab/results]
 *        (--smoke compiles and checks every config without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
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
    wtRounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WT_ROUNDS = Number(args.values.wtRounds);
const WARMUPS = 2;

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);

// --- Kernels -----------------------------------------------------------------
//
// Every config's core takes Slice parameters — the handle-driven spelling
// the kernels' cores carry — and the census's refused rows' shapes: the
// three-view map (z[i] = a[i] + b[i]), the width-4 i32 map, the two-view
// reduce, the view axpy with a nonzero start, and the aliased re-sliced
// pair whose distance conjunct holds at runtime. The fill is the shared
// LCG-shaped arithmetic; the checksum dilutes the ratio equally on both
// sides (the kernel-only ratio de-dilutes by the zero-rep base).

const fillF64 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, ((state >> 8) & 65535) as f64 / 256.0);
    i += 1;
  }`;

const fillI32 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, state);
    i += 1;
  }`;

const SHAPES = {
  // the kernels' Slice-carried core: three views, one add per cell.
  map3f64: {
    fill: fillF64,
    core: (n) => `fn core(mut z: Slice[f64], a: Slice[f64], b: Slice[f64]) -> unit {
  let mut zv = z[0..${n}];
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let m = zv.len();
  let mut j = 0;
  while j < m {
    zv[j] = av[j] + bv[j];
    j += 1;
  }
}`,
    call: (n) => `  core(rz[0..${n}], ra[0..${n}], rb[0..${n}]);`,
    prelude: (n) => `  let rz = z[0..${n}];
  let ra = a[0..${n}];
  let rb = b[0..${n}];`,
    arrays: (n) => `  let mut z: Array[f64] = Array.new(${n}, 0.0);
  let mut a: Array[f64] = Array.new(${n}, 0.0);
  let mut b: Array[f64] = Array.new(${n}, 0.0);
${fillF64("z", n)}${fillF64("a", n)}${fillF64("b", n)}`,
    sums: (n) => `  let mut sum: f64 = 0.0;
  let mut k = 0;
  while k < ${n} { sum += z.get(k); k += 1; }`,
    print: `  println("\${sum.toBits()}");`,
  },
  // the width-4 family: three i32 views, mul + add per cell.
  map3i32: {
    fill: fillI32,
    core: (n) => `fn core(mut z: Slice[i32], a: Slice[i32], b: Slice[i32]) -> unit {
  let mut zv = z[0..${n}];
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let m = zv.len();
  let mut j = 0;
  while j < m {
    zv[j] = av[j] * bv[j] + 3;
    j += 1;
  }
}`,
    call: (n) => `  core(rz[0..${n}], ra[0..${n}], rb[0..${n}]);`,
    prelude: (n) => `  let rz = z[0..${n}];
  let ra = a[0..${n}];
  let rb = b[0..${n}];`,
    arrays: (n) => `  let mut z: Array[i32] = Array.new(${n}, 0);
  let mut a: Array[i32] = Array.new(${n}, 0);
  let mut b: Array[i32] = Array.new(${n}, 0);
${fillI32("z", n)}${fillI32("a", n)}${fillI32("b", n)}`,
    sums: (n) => `  let mut sum: i64 = 0;
  let mut k = 0;
  while k < ${n} { sum += z.get(k) as i64; k += 1; }`,
    print: `  println("\${sum}");`,
  },
  // the two-view reduce: the exact-order lane extracts chained onto the
  // accumulator in the scalar order.
  reduce2f64: {
    fill: fillF64,
    core: (n) => `fn core(a: Slice[f64], b: Slice[f64]) -> f64 {
  let av = a[0..${n}];
  let bv = b[0..${n}];
  let m = av.len();
  let mut total: f64 = 0.0;
  let mut j = 0;
  while j < m {
    total += av[j] + bv[j];
    j += 1;
  }
  total
}`,
    call: (n) => `  acc = core(ra[0..${n}], rb[0..${n}]);`,
    prelude: (n) => `  let ra = a[0..${n}];
  let rb = b[0..${n}];`,
    arrays: (n) => `  let mut a: Array[f64] = Array.new(${n}, 0.0);
  let mut b: Array[f64] = Array.new(${n}, 0.0);
${fillF64("a", n)}${fillF64("b", n)}
  let mut acc: f64 = 0.0;`,
    sums: () => `  let sum: f64 = acc;`,
    print: `  println("\${sum.toBits()}");`,
  },
  // the view axpy with a nonzero start: the guard chain rides a runtime
  // offset; the read start is window-aligned so the alignment conjunct
  // holds at runtime and the widened main loop covers the trip (the
  // last cells the windows miss ride the tail, guards included).
  sliceaxpy: {
    fill: fillF64,
    core: () => `fn core(mut out: Slice[f64], inp: Slice[f64]) -> unit {
  let m = inp.len();
  let mut wv = out[0..m];
  let rv = inp[0..m];
  let mut j = 0;
  while j < m {
    wv[j] = rv[j] * 2.0;
    j += 1;
  }
}`,
    call: (n) => `  core(rout[0..${n}], rin[8..${n}]);`,
    prelude: (n) => `  let rout = out[0..${n}];
  let rin = inp[0..${n}];`,
    arrays: (n) => `  let mut out: Array[f64] = Array.new(${n}, 0.0);
  let mut inp: Array[f64] = Array.new(${n}, 0.0);
${fillF64("out", n)}${fillF64("inp", n)}`,
    sums: (n) => `  let mut sum: f64 = 0.0;
  let mut k = 0;
  while k < ${n} { sum += out.get(k); k += 1; }`,
    print: `  println("\${sum.toBits()}");`,
  },
  // the aliased pair: one root view re-sliced at two starts, the write
  // window behind the read window — the distance conjunct holds at
  // runtime (the start difference aligned), the windows replay the
  // scalar's element chain.
  aliased: {
    fill: fillF64,
    core: () => `fn core(mut dst: Slice[f64], src: Slice[f64]) -> unit {
  let m = dst.len();
  let mut wv = dst[0..m];
  let rv = src[0..m];
  let mut j = 0;
  while j < m {
    wv[j] = rv[j] * 2.0;
    j += 1;
  }
}`,
    call: (n) => `  core(root[8..${n}], root[0..${n} - 8]);
  out.set(0, 0.0);
  let mut cpy = 0.0;
  let mut q = 0;
  while q < ${n} { cpy += inp.get(q); q += 1; }
  out.set(1, cpy);`,
    prelude: (n) => `  let root = inp[0..${n}];`,
    arrays: (n) => `  let mut inp: Array[f64] = Array.new(${n}, 0.0);
  let mut out: Array[f64] = Array.new(2, 0.0);
${fillF64("inp", n)}`,
    sums: () => `  let sum: f64 = out.get(0) + out.get(1);`,
    print: `  println("\${sum.toBits()}");`,
  },
};

const kernelSource = (shape, n, reps) => {
  const spec = SHAPES[shape];
  return `// vec refusal cure: ${shape}, n=${n}, reps=${reps}
${spec.core(n)}
fn main() -> i32 {
${spec.arrays(n)}
${spec.prelude !== undefined ? spec.prelude(n) : ""}
  let mut rep = 0;
  while rep < ${reps} {
${spec.call(n)}
    rep += 1;
  }
${spec.sums(n)}
${spec.print}
  0
}`;
};

const BIG_F64 = 2_097_152;
const BIG_I32 = 4_194_304;
const CONFIGS = [
  { name: "map3f64-2m", shape: "map3f64", n: BIG_F64, reps: 24 },
  { name: "map3i32-4m", shape: "map3i32", n: BIG_I32, reps: 24 },
  { name: "reduce2f64-2m", shape: "reduce2f64", n: BIG_F64, reps: 24 },
  { name: "sliceaxpy-2m", shape: "sliceaxpy", n: BIG_F64, reps: 24 },
  { name: "aliased-2m", shape: "aliased", n: BIG_F64, reps: 24 },
  { name: "map3f64-257", shape: "map3f64", n: 257, reps: 120_000 },
];
const WASMTIME_CONFIGS = ["map3f64-2m", "map3i32-4m", "reduce2f64-2m"];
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
  const check = (name, build, src) => {
    const variant = build === undefined ? "simd" : "scalar";
    const r = compiler.compile(src, build === undefined ? undefined : { build });
    if (!r.ok) {
      throw new Error(`[${name}/${variant}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
    }
    if (!r.rcVerify?.ok) throw new Error(`[${name}/${variant}] failed the RC balance check`);
    const simd = simdNameCount(r.ir);
    if (variant === "simd" && simd === 0) {
      throw new Error(`[${name}/simd] did not produce any window calls (the cure did not fire)`);
    }
    if (variant === "scalar" && simd !== 0) {
      throw new Error(`[${name}/scalar] unexpectedly carries window calls`);
    }
    out.set(`${name}/${variant}`, { wasm: r.wasm, src });
  };
  for (const cfg of CONFIGS) {
    const src = kernelSource(cfg.shape, cfg.n, cfg.reps);
    check(cfg.name, undefined, src);
    check(cfg.name, { features: [] }, src);
  }
  // The zero-rep bases per build: fill + checksum + loop entry — the exact
  // overhead each side carries. The base module is stored under every side
  // key the interleaved runner builds from: "base" rides its own speed
  // build, and the simd/scalar keys mirror the rep'd modules so the base
  // config's measure() reads the same map.
  for (const cfg of CONFIGS) {
    const src = kernelSource(cfg.shape, cfg.n, 0);
    const rOn = compiler.compile(src);
    if (!rOn.ok) throw new Error(`[base ${cfg.shape}] failed to compile: ${rOn.diagnostics.map((d) => d.message).join("; ")}`);
    const rOff = compiler.compile(src, { build: { features: [] } });
    if (!rOff.ok) throw new Error(`[base ${cfg.shape}/off] failed to compile`);
    if (simdNameCount(rOn.ir) === 0 || simdNameCount(rOff.ir) !== 0) {
      throw new Error(`[base ${cfg.shape}] the builds' window-call law does not hold`);
    }
    out.set(`${baseNameOf(cfg)}/scalar`, { wasm: rOff.wasm, base: true });
    out.set(`${baseNameOf(cfg)}/simd`, { wasm: rOn.wasm });
    out.set(`${baseNameOf(cfg)}/base`, { wasm: rOn.wasm, base: true });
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
    const order = cfg.base ? ["scalar", "simd", "base"] : ["scalar", "simd"];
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
        main();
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
      throw new Error(`'${cfg.name}' stdout differs across the builds (the identity law broke)`);
    }
    const min = (name) => Math.min(...times.get(name));
    const wall = { checksum: sinks.scalar[0]?.trim() ?? sinks.simd[0].trim() };
    for (const name of ran) wall[name] = { min_ms: round3(min(name)), all: times.get(name).map(round3) };
    if (cfg.base) {
      baseMins.set(cfg.name, { simd: min("simd"), scalar: min("scalar") });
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
  for (const cfg of CONFIGS) await measure({ name: baseNameOf(cfg), base: true, shape: cfg.shape, n: cfg.n });
  // The kernel-only ratio: each build's overhead (fill + checksum + loop
  // entry) subtracted by its OWN zero-rep base's min-of-rounds.
  for (const [name, wall] of Object.entries(record)) {
    if (wall.ratio === undefined || wall.base === undefined) continue;
    const base = baseMins.get(wall.base);
    if (base === undefined) continue;
    const passS = wall.scalar.min_ms - base.scalar;
    const passV = wall.simd.min_ms - base.simd;
    wall.kernel_ratio = passS > 0 && passV > 0 ? round3(passV / passS) : null;
  }
  return { calibrationFactor: CALIBRATION_LOAD_FACTOR, configs: record };
}

// --- wasmtime leg: min-of-rounds spawns, floors under load --------------------

function runWasmtime(wasm, slug) {
  const dir = mkdtempSync(join(tmpdir(), "vec-cure-"));
  const path = join(dir, `${slug.replace(/[^a-zA-Z0-9._-]+/g, "-")}.wasm`);
  try {
    writeFileSync(path, wasm);
    const proc = spawnSync("wasmtime", ["run", path], { encoding: "utf8", timeout: 300000 });
    if (proc.status !== 0) throw new Error(`wasmtime exited ${proc.status}: ${(proc.stderr ?? "").slice(0, 300)}`);
    return proc.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function wasmtimeLeg(ALL) {
  const out = {};
  for (const name of WASMTIME_CONFIGS) {
    const sides = ["simd", "scalar"];
    const times = new Map(sides.map((s) => [s, []]));
    const sinks = new Map(sides.map((s) => [s, new Set()]));
    for (let round = 0; round < WT_ROUNDS; round++) {
      const seq = round % 2 === 0 ? sides : [...sides].reverse();
      for (const side of seq) {
        const mod = ALL.get(`${name}/${side}`);
        const t0 = performance.now();
        const line = runWasmtime(mod.wasm, `${name}-${side}`);
        times.get(side).push(performance.now() - t0);
        sinks.get(side).add(line.trim());
      }
    }
    for (const side of sides) {
      if (sinks.get(side).size !== 1) throw new Error(`[${name}/${side}] wasmtime answered different outputs across rounds`);
    }
    if (sinks.get("simd").values().next().value !== sinks.get("scalar").values().next().value) {
      throw new Error(`[${name}] wasmtime stdout differs across the builds`);
    }
    const min = (s) => Math.min(...times.get(s));
    out[name] = {
      simd_ms: round3(min("simd")),
      scalar_ms: round3(min("scalar")),
      ratio: round3(min("simd") / min("scalar")),
      rounds: times.get("simd").map(round3),
      note: "spawn-inclusive walls (the module's own clock is not read here) — floors only, the V8 in-process leg carries the claim",
    };
  }
  return out;
}

// --- main ---------------------------------------------------------------------

const calibrationMod = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);
const calibrationBefore = calibrationMod.calibrationReading();
const load1mBefore = osMod.loadavg()[0];

console.error(`calibration before ${JSON.stringify(calibrationBefore)}, load 1m ${load1mBefore.toFixed(1)}`);

const ALL = compileAll();
if (args.values.smoke) {
  console.error(`smoke: ${ALL.size} modules compiled and checked, no timing`);
  process.exit(0);
}

const leg = await v8Leg(ALL);

const calibrationAfter = calibrationMod.calibrationReading();
const load1mAfter = osMod.loadavg()[0];
const wt = wasmtimeLeg(ALL);

const record = {
  kernel: "vec-refusal-cure",
  date: new Date().toISOString().slice(0, 10),
  machine: `${osMod.cpus()[0]?.model ?? "unknown"} x ${osMod.cpus().length}`,
  method: `lab/vec-refusal-cure-ab.mjs — the checked-slice guard chain and the view phases' A/B: the Slice-carried kernel shapes the census's largest gap class rode (the vectorizer refused every slice-carried body through the check group) compiled twice by this compiler, the speed build (the pass widens) against the features=[] build (the scalar twin), ${ROUNDS} interleaved rounds per config with the side order alternating and the fixed-kernel calibration read per round (only within-record min-of-rounds ratios are claims, absolute walls are floors); each build's zero-rep base (fill + checksum + loop entry) rides as a third interleaved side and the kernel-only ratio subtracts it; stdout bit-equality and live-objects==0 enforced per run; the speed build's IR carries window calls and the off build's carries none; the wasmtime leg spawns the headline shapes min-of-${WT_ROUNDS} and its spawn-inclusive walls are floors only`,
  calibration: {
    before: calibrationBefore,
    after: calibrationAfter,
    load1mBefore: round3(load1mBefore),
    load1mAfter: round3(load1mAfter),
    factor: leg.calibrationFactor,
  },
  configs: leg.configs,
  wasmtime: wt,
};

const outPath = join(args.values.outDir, "vec-refusal-cure.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);

for (const [name, wall] of Object.entries(leg.configs)) {
  if (wall.base) continue;
  console.log(
    `${name}: simd/scalar ${wall.ratio} (kernel-only ${wall.kernel_ratio ?? "n/a"}) — scalar ${wall.scalar.min_ms}ms simd ${wall.simd.min_ms}ms cal-max ${wall.cal_max}${wall.cal_loaded ? " LOADED" : ""}`,
  );
}
for (const [name, w] of Object.entries(wt)) {
  console.log(`wasmtime ${name}: simd/scalar ${w.ratio} (floors) — scalar ${w.scalar_ms}ms simd ${w.simd_ms}ms`);
}
console.log(`wrote ${outPath}`);
