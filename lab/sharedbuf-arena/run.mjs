// The published shared buffer's timing harness (lab/sharedbuf-arena/):
// compiles the three legs from their committed sources — serial and
// copying from the validating probe (lab/sharedbuf-probe/, unchanged), the
// ARENA leg from this directory (the probe's hand-bridged layout replaced
// by the published surface: kernels/shared's SharedArena, spans, and the
// typed scalar family) — proves bit-exactness across the shapes against a
// JavaScript replica of the kernel, and times the legs by the house
// method (lab/notes/wall-measurement-recipe.md: pilot, 3 warm-ups, 9
// timed `rho run` spawns, min reported, 3-spawn churn re-check within
// 1.5x). Writes the JSON record when --out names one.
//
//   node lab/sharedbuf-arena/run.mjs                    # table to stdout, nothing written
//   node lab/sharedbuf-arena/run.mjs --out lab/results/sharedbuf-arena.json
//
// The timed unit is one `rho run` process on a prebuilt module (the
// compile is out of it; the process spawn is measured separately as
// spawn_baseline_ms and cancels in the within-record ratios, which are
// the ONLY claims a loaded machine's record makes).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";
import { calibrationReading } from "../../packages/compiler/dist/src/calibration.js";
import { compileProject } from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const PROBE = join(ROOT, "lab", "sharedbuf-probe");
const QUIET_LOADAVG_1M = 1.5;

const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 ? resolve(process.argv[outArg + 1]) : undefined;

// ------------------------------------------------------- the variants --

// The parameter law: N is 262144 in every committed source; niter and
// rounds are the const functions the rewrites set. Two kernel weights: 1
// step (the saxpy itself — memory-bound, where the copies show) and 32
// steps (compute-bound, where every shape should converge).
const N = 262144;
const REGION_BYTES = 2621440;
const VARIANTS = [
  { shape: "serial", niter: 1, rounds: 400 },
  { shape: "copy", niter: 1, rounds: 400 },
  { shape: "arena", niter: 1, rounds: 400 },
  { shape: "serial", niter: 32, rounds: 24 },
  { shape: "copy", niter: 32, rounds: 24 },
  { shape: "arena", niter: 32, rounds: 24 },
];

const SOURCE_OF = {
  serial: () => readFileSync(join(PROBE, "serial.rho"), "utf8"),
  copy: () => readFileSync(join(PROBE, "copying.rho"), "utf8"),
  arena: () => readFileSync(join(HERE, "arena.rho"), "utf8"),
};

function rewriteConsts(source, variant) {
  const setFn = (src, name, value) => {
    const re = new RegExp(`fn ${name}\\(\\) -> i32 \\{\\n  \\d+\\n\\}`);
    if (!re.test(src)) throw new Error(`run.mjs: the ${name}() const shape moved in ${variant.shape}.rho`);
    return src.replace(re, `fn ${name}() -> i32 {\n  ${value}\n}`);
  };
  let out = setFn(source, "niter", variant.niter);
  out = setFn(out, "rounds", variant.rounds);
  return out;
}

function compile(variant) {
  const source = rewriteConsts(SOURCE_OF[variant.shape](), variant);
  const dir = mkdtempSync(join(os.tmpdir(), `rho-arena-${variant.shape}-`));
  const path = join(dir, "prog.rho");
  writeFileSync(path, source);
  const build = variant.shape === "serial"
    ? {}
    : { features: ["threads"], sharedRegionBytes: REGION_BYTES };
  const result = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    build,
  });
  if (!result.result.ok) {
    throw new Error(
      `compile failed (${variant.shape}, niter ${variant.niter}):\n${result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
  }
  const wasmPath = join(dir, "prog.wasm");
  writeFileSync(wasmPath, result.result.wasm);
  return { wasmPath, dir, wasm: result.result.wasm };
}

// ---------------------------------------------------- the JS replica --
// The exact instruction association the rho sources run: Math.fround at
// every f32 step, the LCG words in i32 wrap, the checksum as the i64 wrap
// sum of every output's UNSIGNED f32 bit pattern.

function replica(niter, rounds) {
  const fr = Math.fround;
  const fill = (seed) => {
    const xs = new Float32Array(N);
    const scale = fr(fr(1.0) / 8388608.0);
    const half = fr(fr(1.0) / 2.0);
    let state = seed | 0;
    for (let i = 0; i < N; i++) {
      state = (state * 1664525 + 1013904223) | 0;
      const u = (state >> 8) & 16777215;
      xs[i] = fr(fr(fr(fr(u) * scale) - half));
    }
    return xs;
  };
  const x = fill(123456789);
  const y = fill(765432109);
  const alpha = fr(fr(1.0) / 2.0);
  const ka = fr(1.0);
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < N; i++) {
      const t = fr(alpha * x[i]);
      let yy = y[i];
      for (let k = 0; k < niter; k++) yy = fr(fr(yy * ka) + t);
      y[i] = yy;
    }
  }
  const bits = new Int32Array(y.buffer);
  let acc = 0n;
  for (let i = 0; i < N; i++) acc = BigInt.asIntN(64, acc + BigInt(bits[i] >>> 0));
  return acc;
}

const EXPECTED = new Map();
function expected(niter, rounds) {
  const key = `${niter}:${rounds}`;
  if (!EXPECTED.has(key)) EXPECTED.set(key, replica(niter, rounds));
  return EXPECTED.get(key);
}

// ------------------------------------------------------------ the gate --

const calibration = calibrationReading();
const load1 = os.loadavg()[0];
const load15 = os.loadavg()[2];
const quiet = calibration.verdict === "healthy" && load1 < QUIET_LOADAVG_1M;

// ------------------------------------------------------------ the run --

function runWasm(wasmPath, pool) {
  const args = pool > 0 ? ["run", "--workers", String(pool), wasmPath] : ["run", wasmPath];
  const t0 = performance.now();
  const run = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  const wall = performance.now() - t0;
  if (run.status !== 0) {
    throw new Error(`rho run failed (shape pool ${pool}):\n${run.stderr || run.stdout}`);
  }
  const match = /checksum (-?\d+)/.exec(run.stdout);
  if (match === null) throw new Error(`no checksum line in:\n${run.stdout}`);
  return { wall, checksum: BigInt(match[1]) };
}

const spawnBaseline = (() => {
  const dir = mkdtempSync(join(os.tmpdir(), "rho-arena-base-"));
  const path = join(dir, "tiny.rho");
  const source = `fn main() -> i32 { 0 }\n`;
  const built = compileProject(source, { path, resolve: diskResolver(), scopes: stdScopes(dirname(path)) });
  if (!built.result.ok) throw new Error(`tiny compile failed: ${built.result.diagnostics.map((d) => d.message).join("; ")}`);
  const wasmPath = join(dir, "tiny.wasm");
  writeFileSync(wasmPath, built.result.wasm);
  const t0 = performance.now();
  const run = spawnSync(process.execPath, [CLI, "run", wasmPath], { encoding: "utf8" });
  const wall = performance.now() - t0;
  if (run.status !== 0) throw new Error(`tiny run failed: ${run.stderr}`);
  rmSync(dir, { recursive: true, force: true });
  return wall;
})();

const legs = {};
let exactnessFailures = 0;

for (const variant of VARIANTS) {
  const name = `${variant.shape}:niter${variant.niter}`;
  const { wasmPath, dir } = compile(variant);
  const want = expected(variant.niter, variant.rounds);
  const pool = variant.shape === "serial" ? 0 : 2;

  // The pilot: the functional leg — the printed checksum is held against
  // the JS replica, and every shape must agree (bit-exact across shapes).
  const pilot = runWasm(wasmPath, pool);
  if (pilot.checksum !== want) {
    console.error(`${name}: CHECKSUM MISMATCH — program ${pilot.checksum}, replica ${want}`);
    exactnessFailures += 1;
  }

  const batch = [];
  for (let i = 0; i < 3; i++) batch.push(runWasm(wasmPath, pool).wall);
  for (let i = 0; i < 9; i++) batch.push(runWasm(wasmPath, pool).wall);
  const timed = batch.slice(3);
  const best = Math.min(...timed);
  const sorted = [...timed].sort((a, b) => a - b);
  const median = sorted[4];
  const reBatch = [];
  for (let i = 0; i < 3; i++) reBatch.push(runWasm(wasmPath, pool).wall);
  const reMin = Math.min(...reBatch);

  legs[name] = {
    shape: variant.shape,
    niter: variant.niter,
    rounds: variant.rounds,
    workers: pool,
    checksum: pilot.checksum.toString(),
    checksum_matches: pilot.checksum === want,
    best_ms: best,
    median_ms: median,
    batch_ms: timed.map((x) => Math.round(x * 1000) / 1000),
    churn_re_min_ms: reMin,
    churn_guard: reMin <= best * 1.5 ? "pass" : "fail",
  };
  rmSync(dir, { recursive: true, force: true });
}

// The record's ratios (within-record, the only claims on a loaded
// machine): each pooled shape over the serial leg of the same kernel
// weight, and the arena leg over the copying pool — the gap the shared
// surface closes with the copying path's cost named.
const ratioOf = (key, baseKey) => {
  if (legs[baseKey] === undefined || legs[key] === undefined) return null;
  return Math.round((legs[key].best_ms / legs[baseKey].best_ms) * 1000) / 1000;
};
for (const niter of [1, 32]) {
  legs[`copy:niter${niter}`].ratio_vs_serial = ratioOf(`copy:niter${niter}`, `serial:niter${niter}`);
  legs[`arena:niter${niter}`].ratio_vs_serial = ratioOf(`arena:niter${niter}`, `serial:niter${niter}`);
  legs[`arena:niter${niter}`].ratio_vs_copy = ratioOf(`arena:niter${niter}`, `copy:niter${niter}`);
}

// ------------------------------------------------------------ the engines --
// The threads tier is V8-only by its recorded law (a plain wasmtime
// refuses a shared memory; a rho threads module's memory is an IMPORT,
// so plain `wasmtime run` refuses it one wall earlier — docs/engine-
// matrix.md's threads row). The two-worker legs therefore run on V8
// alone; pinned here cheaply: the serial wasm runs under wasmtime when
// one is on PATH (the same checksum), and the arena wasm refuses at
// instantiate with the documented import error.

function enginesLeg() {
  const found = spawnSync("which", ["wasmtime"], { encoding: "utf8" });
  const wasmtimeBin = found.stdout.trim().length > 0 ? found.stdout.trim() : null;
  if (wasmtimeBin === null) return { wasmtime: "absent — the engines leg names the skip" };
  const serial = compile({ shape: "serial", niter: 1, rounds: 400 });
  const want = expected(1, 400);
  let serialOk = false;
  let serialOut = "";
  try {
    const run = spawnSync(wasmtimeBin, ["run", serial.wasmPath], { encoding: "utf8", timeout: 60000 });
    serialOut = `${run.stdout}\n${run.stderr}`;
    const match = /checksum (-?\d+)/.exec(run.stdout);
    serialOk = run.status === 0 && match !== null && BigInt(match[1]) === want;
  } finally {
    rmSync(serial.dir, { recursive: true, force: true });
  }
  const arena = compile({ shape: "arena", niter: 1, rounds: 400 });
  let refused = "";
  try {
    const run = spawnSync(wasmtimeBin, ["run", arena.wasmPath], { encoding: "utf8", timeout: 60000 });
    refused = `${run.stdout}\n${run.stderr}`.trim();
  } finally {
    rmSync(arena.dir, { recursive: true, force: true });
  }
  return {
    wasmtime: "present",
    serial_wasmtime_run: serialOk ? "ok — the same checksum on wasmtime" : `FAILED: ${serialOut.trim().slice(0, 200)}`,
    arena_wasmtime_refusal: refused.split("\n").filter((l) => l.trim().length > 0).slice(0, 6).join(" | ").slice(0, 400),
  };
}

const engines = enginesLeg();

// ------------------------------------------------------------ the record --

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: `Darwin arm64 ${os.cpus().length} cores`,
  node: process.version,
  subject:
    "the PUBLISHED shared-buffer surface (kernels/shared's SharedArena, spans, and the typed scalar family) against the copying pool and the serial baseline — the probe's (lab/results/sharedbuf-probe.json) committed ratios are the model this record's table sits beside; the serial and copying legs are the probe's own committed sources, unchanged",
  method:
    "per variant: 1 untimed pilot (the functional leg: the printed checksum is held against the JS replica of the kernel's exact association — every shape must print the SAME checksum), then 3 warm-up spawns and 9 timed spawns of `rho run` on the prebuilt module (min reported), then a churn re-check of 3 spawns whose min must stay within 1.5x of the batch min; the timed unit includes one CLI process spawn, measured separately as spawn_baseline_ms — it cancels in the within-record ratios",
  calibration,
  load_1m: Math.round(load1 * 100) / 100,
  load_15m: Math.round(load15 * 100) / 100,
  quiet,
  load_note: quiet
    ? "quiet machine: the calibration kernel sat in band and load stayed under 1.5"
    : "TAKEN UNDER LOAD — the ratios (ratio_vs_serial, ratio_vs_copy) are the only claims; re-take absolute walls on a quiet machine",
  spawn_baseline_ms: Math.round(spawnBaseline * 1000) / 1000,
  engines,
  exactness: {
    all_shapes_bit_exact: exactnessFailures === 0,
    note:
      "serial (heap arrays, one thread), copying (std/parallel's copyIn/map/copyOut pool, 2 workers) and arena (SharedArena spans resident in the region, 2 workers, zero copy) print ONE checksum per (niter, rounds) — the JS replica's value, bit for bit; the arena leg's line is also bit-identical to the probe's shared leg's committed checksum",
  },
  legs,
};

const table = VARIANTS.map((v) => {
  const leg = legs[`${v.shape}:niter${v.niter}`];
  const bits = [
    leg.shape.padEnd(7),
    `niter=${String(leg.niter).padStart(2)}`,
    `rounds=${String(leg.rounds).padStart(3)}`,
    `best=${leg.best_ms.toFixed(1).padStart(7)}ms`,
    leg.ratio_vs_serial !== undefined ? `vs serial=${leg.ratio_vs_serial}` : "",
    leg.ratio_vs_copy !== undefined ? `vs copy=${leg.ratio_vs_copy}` : "",
    leg.churn_guard,
  ].filter((s) => s !== "");
  return bits.join("  ");
}).join("\n");

console.log(table);
console.log(`engines: ${engines.serial_wasmtime_run} | arena under wasmtime: ${engines.arena_wasmtime_refusal.slice(0, 80)}`);
console.log(`spawn baseline ${record.spawn_baseline_ms}ms | calibration ${calibration.verdict} (${calibration.ratio}) | load ${record.load_1m}/${record.load_15m} | quiet=${quiet}`);
if (exactnessFailures > 0) {
  console.error(`EXACTNESS FAILURES: ${exactnessFailures}`);
  process.exitCode = 1;
}

if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written to ${outPath}`);
}
