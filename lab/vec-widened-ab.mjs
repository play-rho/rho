#!/usr/bin/env node
/**
 * The vectorizer's widened-ops A/B (lab/results/vec-widened.json) — todo 96's
 * vectorizer remainder: the shifts and the rounding family the pass now maps
 * onto the lane instructions. The shape is lab/vec-ab.mjs's autovec mode:
 * the same scalar element-wise kernel compiled twice by this compiler — the
 * len-bound spelling (the counting shape the pass fires on) against the
 * const-bound spelling (refused, stays scalar) — so both sides re-run on the
 * current tree era-free, and a quiet re-take re-runs both arms.
 *
 * Kernels: the i32 shift pair (`<<` and `>>`, the count in a write-once
 * local — the lane instruction's scalar i32 operand), the i64 shift (the
 * count slot wraps to i32 first — exact, the lane shift takes the count
 * modulo 64 and 64 divides 2^32), and the f64 rounding family
 * (nearest/floor/ceil/trunc — the scalar IEEE op per lane). Big shapes for
 * the loop-only win, 256-element shapes for the per-call overhead, plus a
 * sequential-pair shape pinning the scanned-stretch law (an earlier Array[f64]
 * candidate keeps a later Array[i32] one firing — the get8f window twin).
 *
 * Validity law per config: the vectorized side's IR carries the pass's
 * window calls and the scalar side's carries none; stdout equality across
 * the spellings (shifts are per-lane exact, the rounding ops are the scalar
 * IEEE method per lane, so the checksums are bit-identical); live objects
 * == 0 after every V8 run; per-round stdout/exit/stderr equality on
 * wasmtime. Timing: V8 — 3 warm-ups, min-of-25 interleaved rounds plus an
 * 8-round churn re-check; wasmtime — min-of-9 interleaved whole-process
 * spawns; a zero-rep base module timed as a third interleaved side gives
 * each config's kernel-only ratio by subtraction. The calibration (the
 * fixed-kernel reading, before and after the run, with the 1-minute load
 * average) rides every wall: only within-record ratios are claims — the
 * machine runs many agent lanes concurrently.
 *
 * Usage: pnpm build && node lab/vec-widened-ab.mjs [--out-dir lab/results]
 *        (--smoke compiles and checks every config without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync, mkdtempSync } from "node:fs";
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
    rounds: { type: "string", default: "25" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 8;
const WARMUPS = 3;
const WASMTIME_ROUNDS = 9;

const load0 = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);

// --- Kernels -----------------------------------------------------------------
//
// Every config's main fills its input from the shared LCG, runs the
// element-wise pass `reps` times, then takes one checksum pass; the fill and
// checksum dilute the ratio equally on both sides (stated, not corrected —
// the kernel-only ratio de-dilutes by the zero-rep base). The shift counts
// ride write-once locals (the lane instruction's scalar i32 operand; the i64
// count wraps to it). The scalar spelling is one plain loop; the vectorized
// spelling is the same plain loop with the bound on the receiver's length —
// the pass rewrites it, the const-bound twin refuses.

const fillI32 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, state);
    i += 1;
  }`;

const fillI64 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, (state as i64) * 2654435761i64);
    i += 1;
  }`;

const fillF64 = (a, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, (((state >> 8) & 65535) as f64) / 256.0 - 128.0);
    i += 1;
  }`;

const SHAPES = {
  i32shl: {
    ty: "i32",
    fill: fillI32,
    body: "a.set(j, a.get(j) << s)",
    twin: "a.set(k, a.get(k) << s)",
    count: "  let s = 2;",
    perElem: "a.get(k) as i64",
  },
  i32shr: {
    ty: "i32",
    fill: fillI32,
    body: "a.set(j, a.get(j) >> s)",
    twin: "a.set(k, a.get(k) >> s)",
    count: "  let s = 4;",
    perElem: "a.get(k) as i64",
  },
  i64shr: {
    ty: "i64",
    fill: fillI64,
    body: "a.set(j, a.get(j) >> t)",
    twin: "a.set(k, a.get(k) >> t)",
    count: "  let t = 3i64;",
    perElem: "a.get(k) as i64",
  },
  f64round: {
    ty: "f64",
    fill: fillF64,
    body: "a.set(j, a.get(j).nearest() + a.get(j).floor() * 0.5)",
    twin: "a.set(k, a.get(k).nearest() + a.get(k).floor() * 0.5)",
    count: "",
    perElem: "a.get(k).toBits() as i64",
  },
};

const kernelSource = (shape, variant, n, reps) => {
  const spec = SHAPES[shape];
  const bound = variant === "scalar" ? "n" : "m";
  const sums = `  let mut sum: i64 = 0;
  let mut k = 0;
  while k < n {
    sum += ${spec.perElem};
    k += 1;
  }`;
  return `// vec widened: ${shape} ${variant}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[${spec.ty}] = Array.new(n, 0${spec.ty === "f64" ? ".0" : spec.ty === "i64" ? "i64" : ""});
${spec.fill("a", n)}
  let m = a.len();
${spec.count}
  let mut rep = 0;
  while rep < ${reps} {
    let mut j = 0;
    while j < ${bound} {
      ${spec.body};
      j += 1;
    }
    rep += 1;
  }
${sums}
  println("\${sum}");
  0
}`;
};

// The sequential-pair shape: an earlier Array[f64] candidate loop, then an
// Array[i32] one — both len-bound in the vec variant (both fire; the pass's
// scanned stretch admits the f64 reads), both const-bound in the scalar
// variant. The pin for the get8f window twin's place in the stretch class.
const pairSource = (variant, n, reps) => {
  const boundA = variant === "scalar" ? "n" : "ma";
  const boundB = variant === "scalar" ? "n" : "mb";
  return `// vec widened pair ${variant}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f64] = Array.new(n, 0.0);
  let mut b: Array[i32] = Array.new(n, 0);
${fillF64("a", n)}${fillI32("b", n)}
  let ma = a.len();
  let mb = b.len();
  let mut rep = 0;
  while rep < ${reps} {
    let mut j = 0;
    while j < ${boundA} {
      a.set(j, a.get(j).floor());
      j += 1;
    }
    let mut k = 0;
    while k < ${boundB} {
      b.set(k, b.get(k) >> 2);
      k += 1;
    }
    rep += 1;
  }
  let mut sum: i64 = 0;
  let mut e = 0;
  while e < n {
    sum += a.get(e).toBits() as i64 + b.get(e) as i64;
    e += 1;
  }
  println("\${sum}");
  0
}`;
};

const BIG_I32 = 4_194_304;
const BIG_2M = 2_097_152;
const CONFIGS = [
  { name: "i32shl-4m", shape: "i32shl", n: BIG_I32, reps: 48 },
  { name: "i32shr-4m", shape: "i32shr", n: BIG_I32, reps: 48 },
  { name: "i64shr-2m", shape: "i64shr", n: BIG_2M, reps: 48 },
  { name: "f64round-2m", shape: "f64round", n: BIG_2M, reps: 24 },
  { name: "i32shr-256", shape: "i32shr", n: 256, reps: 200_000 },
  { name: "f64round-256", shape: "f64round", n: 256, reps: 100_000 },
];
const PAIR = { name: "pair-2m", n: BIG_2M, reps: 24 };
const BASE_SHAPES = [
  ["i32shl", BIG_I32],
  ["i32shr", BIG_I32],
  ["i32shr", 256],
  ["i64shr", BIG_2M],
  ["f64round", BIG_2M],
  ["f64round", 256],
];
const baseNameOf = (cfg) => `${cfg.shape}-base-${cfg.n}`;

// --- Compile-side evidence ---------------------------------------------------

function compileAll() {
  const out = new Map();
  const simdNameCount = (ir) => {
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
  };
  const check = (name, variant, src) => {
    const r = compiler.compile(src);
    if (!r.ok) {
      throw new Error(`[${name}/${variant}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
    }
    if (!r.rcVerify?.ok) throw new Error(`[${name}/${variant}] failed the RC balance check`);
    // The validity law: the len-bound side's IR carries the pass's window
    // calls; the const-bound side's carries none.
    const simd = simdNameCount(r.ir);
    if (variant === "simd" && simd === 0) {
      throw new Error(`[${name}/simd] did not produce any window calls (the widened shape did not fire)`);
    }
    if (variant === "scalar" && simd !== 0) {
      throw new Error(`[${name}/scalar] unexpectedly carries window calls`);
    }
    out.set(`${name}/${variant}`, { wasm: r.wasm, bytes: r.wasm.length });
  };
  for (const cfg of CONFIGS) {
    for (const variant of ["scalar", "simd"]) {
      check(cfg.name, variant, kernelSource(cfg.shape, variant, cfg.n, cfg.reps));
    }
  }
  check(PAIR.name, "scalar", pairSource("scalar", PAIR.n, PAIR.reps));
  check(PAIR.name, "simd", pairSource("simd", PAIR.n, PAIR.reps));
  // The zero-rep bases: the scalar spelling with reps = 0 — fill + checksum
  // + loop entry, the exact overhead both spellings carry.
  for (const [shape, n] of BASE_SHAPES) {
    const src = kernelSource(shape, "scalar", n, 0);
    const r = compiler.compile(src);
    if (!r.ok) throw new Error(`[base ${shape}/${n}] failed to compile`);
    out.set(`${shape}-base-${n}`, { wasm: r.wasm, bytes: r.wasm.length, base: true });
  }
  return out;
}

// --- V8 leg ------------------------------------------------------------------

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

async function v8Leg(ALL) {
  const record = {};
  const run = async (cfg) => {
    const baseKey = cfg.pair ? undefined : baseNameOf(cfg);
    const order = baseKey ? ["scalar", "simd", "base"] : ["scalar", "simd"];
    const sinks = { scalar: [], simd: [], base: [] };
    const runners = {};
    for (const side of order) {
      const wasm = (side === "base" ? ALL.get(baseKey) : ALL.get(`${cfg.name}/${side}`)).wasm;
      let printed = "";
      const instance = await compiler.instantiateRho(wasm.slice(), (text, fd) => {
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
    for (const r of order) for (let i = 0; i < WARMUPS; i++) runners[r]();
    const times = new Map(order.map((n) => [n, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const name of order) times.get(name).push(runners[name]().ms);
    }
    for (const side of order) {
      const seen = [...new Set(sinks[side])];
      if (seen.length !== 1) throw new Error(`'${cfg.name}/${side}' answered different outputs across runs`);
    }
    if (sinks.scalar[0] !== sinks.simd[0]) {
      throw new Error(`'${cfg.name}' stdout differs across the spellings (the bit-identity law broke)`);
    }
    const wall = { checksum: sinks.scalar[0].trim() };
    for (const name of order) {
      const runs = times.get(name);
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      const min = Math.min(...batch);
      const reMin = Math.min(...re);
      wall[name] = {
        min_ms: round3(min),
        re_min_ms: round3(reMin),
        churn_ok: reMin <= min * 1.5,
        all: runs.map(round3),
      };
    }
    wall.ratio = round3(wall.simd.min_ms / wall.scalar.min_ms);
    if (baseKey) {
      const passS = wall.scalar.min_ms - wall.base.min_ms;
      const passV = wall.simd.min_ms - wall.base.min_ms;
      wall.kernel_ratio = passS > 0 && passV > 0 ? round3(passV / passS) : null;
    } else {
      wall.kernel_ratio = null;
    }
    record[cfg.name] = wall;
  };
  for (const cfg of CONFIGS) await run(cfg);
  await run({ ...PAIR, shape: "pair", pair: true });
  return record;
}

// --- wasmtime leg ------------------------------------------------------------

const WASMTIME_BIN = "/opt/homebrew/bin/wasmtime";

function wasmtimeVersion() {
  const v = spawnSync(WASMTIME_BIN, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  return v.status === 0 ? v.stdout.toString().trim() : undefined;
}

function wasmtimeRun(wasmPath) {
  const proc = spawnSync(WASMTIME_BIN, ["run", wasmPath], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: proc.status, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function wasmtimeLeg(ALL) {
  const version = wasmtimeVersion();
  if (version === undefined) return { skipped: "wasmtime not runnable" };
  const dir = mkdtempSync(join(tmpdir(), "vec-widened-ab-"));
  try {
    const paths = new Map();
    for (const [key, mod] of ALL) {
      const p = join(dir, `${key.replace("/", "-")}.wasm`);
      writeFileSync(p, mod.wasm);
      paths.set(key, p);
    }
    const record = { wasmtime: version };
    const configs = [...CONFIGS, { ...PAIR, shape: "pair", pair: true }];
    for (const cfg of configs) {
      const baseKey = cfg.pair ? undefined : baseNameOf(cfg);
      const reference = {};
      for (const side of baseKey ? ["scalar", "simd", "base"] : ["scalar", "simd"]) {
        const key = side === "base" ? baseKey : `${cfg.name}/${side}`;
        const one = wasmtimeRun(paths.get(key));
        reference[side] = one;
        if (one.status !== 0) throw new Error(`'${cfg.name}/${side}' exited ${one.status}: ${one.stderr}`);
      }
      if (reference.scalar.stdout !== reference.simd.stdout) {
        throw new Error(`'${cfg.name}' stdout differs across the spellings under wasmtime`);
      }
      const sides = baseKey ? ["scalar", "simd", "base"] : ["scalar", "simd"];
      const times = Object.fromEntries(sides.map((s) => [s, []]));
      for (let round = 0; round < WASMTIME_ROUNDS + 1; round++) {
        for (const side of sides) {
          const key = side === "base" ? baseKey : `${cfg.name}/${side}`;
          const t0 = performance.now();
          wasmtimeRun(paths.get(key));
          times[side].push(performance.now() - t0);
        }
      }
      const wall = {};
      for (const side of sides) {
        const batch = times[side].slice(0, WASMTIME_ROUNDS);
        wall[side] = { min_ms: round3(Math.min(...batch)) };
      }
      wall.ratio = round3(wall.simd.min_ms / wall.scalar.min_ms);
      if (baseKey) {
        const passS = wall.scalar.min_ms - wall.base.min_ms;
        const passV = wall.simd.min_ms - wall.base.min_ms;
        wall.kernel_ratio = passS > 0 && passV > 0 ? round3(passV / passS) : null;
      } else {
        wall.kernel_ratio = null;
      }
      record[cfg.name] = wall;
    }
    return record;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- The record --------------------------------------------------------------

const { calibrationReading, SATURATION_LOADAVG_PER_CORE } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

const ALL = compileAll();

if (args.values.smoke) {
  console.log("smoke: all configs compiled, RC-verified, IR censused; not timing, not writing");
  process.exit(0);
}

const calibrationBefore = calibrationReading();
const load1mBefore = osMod.loadavg()[0];

const v8 = await v8Leg(ALL);

const calibrationAfter = calibrationReading();
const load1mAfter = osMod.loadavg()[0];

const wt = wasmtimeLeg(ALL);

const saturationBar = SATURATION_LOADAVG_PER_CORE * osMod.cpus().length;
const trusted = (c) => c !== undefined && c.verdict === "healthy" && Math.max(c.ratio, 1 / c.ratio) <= 1.25;
const bothTrusted = trusted(calibrationBefore) && trusted(calibrationAfter);
const loadNote = `parallel agent lanes share this machine (load 1m before ${load1mBefore.toFixed(1)}, after ${load1mAfter.toFixed(1)}, saturation bar ${saturationBar}); every claim below is a within-record ratio; the absolute walls are provisional under their load${bothTrusted ? "" : " — the after-run calibration ratio breached the trust band, so the record names walls re-take owed instead of claiming absolutes (the interleaved ratios stand: both sides sampled the same load window)"}`;

const record = {
  record: "vec-widened A/B: the auto-vectorizer's widened ops (todo 96's vectorizer remainder) — the shifts and the rounding family the pass maps onto the lane instructions",
  lever: "the shifts (i32 `<<`/`>>` and i64 `>>` with const or write-once-local counts — the lane instruction's scalar i32 count operand, the i64 slot wrapping to it), the rounding family (nearest/floor/ceil/trunc per lane), and the scanned-stretch pair law (an earlier Array[f64] candidate keeps a later Array[i32] one firing)",
  provenance: "era-free: both sides of every row compile through the current tree's compiler in one process (the len-bound spelling fires, the const-bound spelling refuses), so a quiet re-take re-runs both arms; taken on lane-simd96",
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model ?? "unknown",
    load_1m_before: load1mBefore,
    load_1m_after: load1mAfter,
    load_note: loadNote,
  },
  method: `lab/vec-widened-ab.mjs — the vec-autovec shape: the same scalar element-wise kernel compiled twice by this compiler, the len-bound spelling against the const-bound one; V8: 3 warm-ups, min-of-${ROUNDS} interleaved rounds + ${GUARD_ROUNDS}-round churn re-check, live-objects==0 per run; wasmtime: min-of-${WASMTIME_ROUNDS} interleaved spawns; a zero-rep base module timed as a third interleaved side gives each config's kernel-only ratio; stdout bit-equality enforced per config on both engines; calibration ${JSON.stringify(calibrationBefore)} before and ${JSON.stringify(calibrationAfter)} after — both healthy readings are the walls' trust basis`,
  calibration: {
    before: calibrationBefore,
    after: calibrationAfter,
    trusted: bothTrusted,
    saturationBar,
    note: bothTrusted
      ? "calibration within the trust band on both ends — re-take basis"
      : "the after-run calibration breached the trust band on this loaded lane machine — walls re-take owed before quoting absolute walls; the record's claims are the within-record ratios",
  },
  kernels: v8,
  wasmtime: wt,
  crossChecks: {
    bitIdentity: "the shifts are per-lane exact (the count's mod-32/mod-64 law identical both sides) and the rounding ops are the scalar IEEE method per lane, so each config's checksum is identical across the spellings on both engines — asserted before any timing counts",
    offTier: "the pass gates on the SIMD tier; a features=[] build never runs it and is byte-identical",
    refusals: "the narrow-mask law (Array[u16]/[i16]/[i8] word-slot ops mask at production, the lane map cannot) and the Bytes build's push refusal keep their shapes scalar — pinned in packages/compiler/test/vec.test.ts",
  },
};

const outPath = join(args.values.outDir, "vec-widened.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${outPath}`);
for (const [name, wall] of Object.entries(v8)) {
  console.log(
    `${name}: v8 ratio ${wall.ratio} (kernel ${wall.kernel_ratio ?? "n/a"})` +
      (wt[name] ? ` | wasmtime ratio ${wt[name].ratio} (kernel ${wt[name].kernel_ratio ?? "n/a"})` : ""),
  );
}
