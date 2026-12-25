#!/usr/bin/env node
/**
 * The pass-widenings A/B (lab/results/widenings.json): one block
 * per widening on its kernel, the era compilers per the strascii pattern —
 * one process loads the BASE compiler dist (master at the lane's merge;
 * the --base path names the commit) and the POST
 * compiler dist (this lane), then alternates work between them so both
 * sides share the machine's load window.
 *
 * Legs:
 * - per-widening kernels: the stage-B allocation loop, the stage-C
 *   scalar-call loop, the unswitch/unroll guard loop, the vec min-bound
 *   pair (two-parameter zip) and push-built Bytes, the vec reduction, and
 *   the escape kernels — compiled by both sides, printed output asserted
 *   equal byte for byte, interleaved rounds (best-of) on V8;
 * - the wasmtime engine leg (Cranelift executes the header loads and the
 *   scalar loops literally where V8's pipeline sometimes absorbs them):
 *   interleaved spawns, best-of-N, with the null-kernel spawn floor
 *   subtracted;
 * - the reference kernels: byte parity + interleaved walls — the
 *   banked-verdict control. The parity set is luma/fnv/mandel, the kernels
 *   the whole lane provably does not touch (any byte drift throws: the
 *   control's value is that identical bytes can only answer identical
 *   walls). fir moved under the lane — the vec reduction claims its tap
 *   loop (acc = acc + coeff*sample is the reduction shape; the extracts
 *   keep the scalar association, so the printed checksum is identical by
 *   law) — so fir rides the measured leg instead: output parity asserted,
 *   bytes and walls recorded with the mover named;
 * - compile time over the corpus: every unit on both sides, alternating,
 *   median of the rounds' totals (the widened scans grew; this says what
 *   that costs);
 * - the calibration: the fixed-kernel reading (calibration.ts) taken before
 *   and after the run, with the 1-minute load average — every wall number
 *   in the record carries both, and a run whose calibration ratio breaches
 *   the load factor names "walls re-take owed" instead of claiming.
 *
 * Usage: pnpm build && node lab/widenings-ab.mjs --base <dist> [--rounds N]
 *        [--out <file>] [--only b,c,unroll,vecpair,vecpush,vecreduce,esc*]
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import os from "node:os";
import {
  calibrationReading,
  SATURATION_LOADAVG_PER_CORE,
} from "../packages/compiler/dist/src/calibration.js";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
const WIDEN = join(REPO, "lab/widen");
const ESC = join(REPO, "lab/esc");
const CORES = os.cpus().length;

const args = parseArgs({
  options: {
    base: { type: "string", default: "/tmp/widen99-base-dist/dist" },
    rounds: { type: "string", default: "7" },
    out: { type: "string" },
    only: { type: "string", default: "" },
    spawns: { type: "string", default: "5" },
  },
});

const base = await import(pathToFileURL(join(args.values.base, "src/index.js")).href);
const post = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);

const resolveDisk = (path, importingFile) => {
  try {
    return readFileSync(resolve(dirname(resolve(importingFile)), path), "utf8");
  } catch {
    return null;
  }
};
const stdScopes = (dir) => [{ dir, dependencies: [{ name: "std", root: join(REPO, "packages", "std", "src") }] }];

function compileWith(comp, text, path) {
  return comp.compile(text, { path, resolve: resolveDisk, scopes: stdScopes(dirname(path)) });
}

/** The kernels each widening block times (path + the engines to run). */
const BLOCKS = [
  { id: "hoist-b", kernel: join(WIDEN, "hoist-b-kernel.rho") },
  { id: "hoist-c", kernel: join(WIDEN, "hoist-c-kernel.rho") },
  { id: "unroll-guard", kernel: join(WIDEN, "unroll-guard-kernel.rho") },
  { id: "vec-minbound-pair", kernel: join(WIDEN, "vec-pair-kernel.rho") },
  { id: "vec-pushbuilt", kernel: join(WIDEN, "vec-push-kernel.rho") },
  { id: "vec-reduce", kernel: join(WIDEN, "vec-reduce-kernel.rho") },
  { id: "escape-fieldrecv", kernel: join(WIDEN, "escape-fieldrecv-kernel.rho") },
  { id: "escape-wholemove", kernel: join(WIDEN, "escape-move-kernel.rho") },
  { id: "escape-merge", kernel: join(WIDEN, "escape-merge-kernel.rho") },
  { id: "escape-dyingmove", kernel: join(WIDEN, "escape-dying-kernel.rho") },
  { id: "escape-boxedenum", kernel: join(ESC, "enum-churn.rho") },
];

const only = args.values.only.split(",").filter((s) => s.length > 0);
const blocks = only.length > 0 ? BLOCKS.filter((b) => only.includes(b.id)) : BLOCKS;

async function instantiateCapture(wasmBytes) {
  const state = { memory: undefined, out: [] };
  const stubs = {
    wasi_snapshot_preview1: {
      proc_exit: () => undefined,
      fd_write: (fd, iovs, iovsLen, nwritten) => {
        const view = new DataView(state.memory.buffer);
        let total = 0;
        for (let i = 0; i < iovsLen; i++) {
          const ptr = view.getUint32(iovs + i * 8, true);
          const len = view.getUint32(iovs + i * 8 + 4, true);
          for (let b = 0; b < len; b++) state.out.push(view.getUint8(ptr + b));
          total += len;
        }
        view.setUint32(nwritten, total, true);
        return 0;
      },
    },
    rho: { oom: () => { throw new Error("out of memory"); } },
  };
  const { instance } = await WebAssembly.instantiate(wasmBytes, stubs);
  state.memory = instance.exports.memory;
  return { exports: instance.exports, out: state.out };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// -- the calibration + load context (taken around the wall legs) -------------

function loadavg1m() {
  const line = readFileSync("/proc/loadavg", "utf8");
  return Number(line.split(" ")[0]);
}
// darwin has no /proc/loadavg
function loadavg1mDarwin() {
  const out = spawnSync("uptime", { encoding: "utf8" });
  const m = /load averages?:\s*([\d.]+)/.exec(out.stdout ?? "");
  return m ? Number(m[1]) : NaN;
}
const loadNow = () => (existsSync("/proc/loadavg") ? loadavg1m() : loadavg1mDarwin());

const calBefore = calibrationReading();
const loadBefore = loadNow();

// -- leg 1: per-widening kernels, interleaved rounds --------------------------

const results = [];
for (const block of blocks) {
  const path = block.kernel;
  if (!existsSync(path)) {
    results.push({ id: block.id, kernel: path.split("/").pop(), status: "kernel-missing" });
    continue;
  }
  const text = readFileSync(path, "utf8");
  const rb = compileWith(base, text, path);
  const rp = compileWith(post, text, path);
  if (!rb.ok || !rp.ok) {
    results.push({
      id: block.id,
      kernel: path.split("/").pop(),
      status: "compile-failed",
      baseDiag: rb.ok ? [] : rb.diagnostics.map((d) => d.message),
      postDiag: rp.ok ? [] : rp.diagnostics.map((d) => d.message),
    });
    continue;
  }
  const sideBase = await instantiateCapture(rb.wasm.slice());
  const sidePost = await instantiateCapture(rp.wasm.slice());
  const rounds = Number(args.values.rounds);
  const baseRounds = [];
  const postRounds = [];
  let outputEqual = true;
  for (let round = 0; round < rounds; round++) {
    let t0 = performance.now();
    const cBase = sideBase.exports.main();
    baseRounds.push(performance.now() - t0);
    t0 = performance.now();
    const cPost = sidePost.exports.main();
    postRounds.push(performance.now() - t0);
    if (cBase !== cPost) throw new Error(`${block.id}: exit ${cBase} != ${cPost}`);
  }
  const outB = Buffer.from(sideBase.out);
  const outP = Buffer.from(sidePost.out);
  outputEqual = outB.equals(outP);
  if (!outputEqual) throw new Error(`${block.id}: printed output differs between the compilers`);
  const bBest = Math.min(...baseRounds);
  const pBest = Math.min(...postRounds);
  results.push({
    id: block.id,
    kernel: path.split("/").pop(),
    status: "measured",
    baseMs: bBest,
    postMs: pBest,
    ratio: pBest / bBest,
    baseMedianMs: median(baseRounds),
    postMedianMs: median(postRounds),
    baseBytes: rb.wasm.length,
    postBytes: rp.wasm.length,
    outputBytes: outB.length,
    rounds,
  });
}

// -- leg 2: the wasmtime engine (interleaved spawns, null floor) --------------

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() || "wasmtime";
}
const WASMTIME = detectWasmtime();
let wasmtimeLeg = { engine: "unavailable" };
if (WASMTIME !== null) {
  const REPS = Number(args.values.spawns);
  const targets = results.filter((r) => r.status === "measured");
  const pathById = new Map(blocks.map((b) => [b.id, b.kernel]));
  const floorModule = compileWith(
    post,
    "fn main() -> i32 {\n  0\n}\n",
    join(WIDEN, "null.rho"),
  );
  const wasmtimeRun = (wasmBytes) => {
    const dir = mkdtempSync(join(tmpdir(), "rho-widen-"));
    const path = join(dir, "k.wasm");
    try {
      writeFileSync(path, wasmBytes);
      const t0 = performance.now();
      const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], {
        encoding: "utf8",
      });
      const ms = performance.now() - t0;
      if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
      if (proc.status !== 0) throw new Error(`wasmtime exited ${proc.status}: ${proc.stderr.trim()}`);
      return { ms, stdout: proc.stdout };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const floorRuns = [];
  for (let rep = 0; rep < REPS; rep++) floorRuns.push(wasmtimeRun(floorModule.wasm.slice()));
  const floor = Math.min(...floorRuns.map((r) => r.ms));
  const engines = [];
  for (const r of targets) {
    const path = pathById.get(r.id);
    const text = readFileSync(path, "utf8");
    const rb = compileWith(base, text, path);
    const rp = compileWith(post, text, path);
    const baseRuns = [];
    const postRuns = [];
    for (let rep = 0; rep < REPS; rep++) {
      const b = wasmtimeRun(rb.wasm.slice());
      const p = wasmtimeRun(rp.wasm.slice());
      if (b.stdout !== p.stdout) throw new Error(`${r.id}: wasmtime stdout differs between compilers`);
      baseRuns.push(b);
      postRuns.push(p);
    }
    const b = baseRuns.reduce((a, x) => (x.ms < a.ms ? x : a));
    const p = postRuns.reduce((a, x) => (x.ms < a.ms ? x : a));
    engines.push({
      id: r.id,
      baseMs: b.ms,
      postMs: p.ms,
      ratio: p.ms / b.ms,
      netBaseMs: b.ms - floor,
      netPostMs: p.ms - floor,
      netRatio: (p.ms - floor) / (b.ms - floor),
      stdoutBytes: b.stdout.length,
    });
  }
  wasmtimeLeg = { engine: WASMTIME, floorMs: floor, reps: REPS, engines };
}

// -- leg 3: the reference kernels — byte parity + interleaved walls -----------

// The parity control is the kernels the whole lane provably does not touch;
// fir (the vec reduction's tap loop) rides the measured leg below it.
const REFS = ["luma", "fnv", "mandel"].map((name) => join(REPO, "lab/kernels", `${name}.rho`));
const parity = [];
const refWalls = [];
for (const path of REFS) {
  const text = readFileSync(path, "utf8");
  const rb = compileWith(base, text, path);
  const rp = compileWith(post, text, path);
  if (!rb.ok || !rp.ok) throw new Error(`compile failed for ${path}`);
  const identical = Buffer.compare(Buffer.from(rb.wasm), Buffer.from(rp.wasm)) === 0;
  parity.push({ kernel: path.split("/").pop(), bytes: rb.wasm.length, identical });
  if (!identical) throw new Error(`${path}: the reference set must stay byte-identical`);
  const eBase = await instantiateCapture(rb.wasm.slice());
  const ePost = await instantiateCapture(rp.wasm.slice());
  const bRounds = [];
  const pRounds = [];
  for (let round = 0; round < 3; round++) {
    let t0 = performance.now();
    const cB = eBase.exports.main();
    bRounds.push(performance.now() - t0);
    t0 = performance.now();
    const cP = ePost.exports.main();
    pRounds.push(performance.now() - t0);
    if (cB !== cP) throw new Error(`${path}: checksum drift`);
  }
  const bBest = Math.min(...bRounds);
  const pBest = Math.min(...pRounds);
  refWalls.push({ kernel: path.split("/").pop(), baseMs: bBest, postMs: pBest, ratio: pBest / bBest });
}

// The reached reference: fir — the vec reduction claimed its tap loop
// (association-preserving, the printed checksum identical by law), so the
// bytes legitimately move; the leg asserts the output parity, records both
// sides' bytes and the interleaved walls, and names the mover.
const FIR = join(REPO, "lab/kernels", "fir.rho");
{
  const text = readFileSync(FIR, "utf8");
  const rb = compileWith(base, text, FIR);
  const rp = compileWith(post, text, FIR);
  if (!rb.ok || !rp.ok) throw new Error(`compile failed for ${FIR}`);
  const eBase = await instantiateCapture(rb.wasm.slice());
  const ePost = await instantiateCapture(rp.wasm.slice());
  const bRounds = [];
  const pRounds = [];
  let outputsEqual = true;
  for (let round = 0; round < 3; round++) {
    let t0 = performance.now();
    const cB = eBase.exports.main();
    bRounds.push(performance.now() - t0);
    t0 = performance.now();
    const cP = ePost.exports.main();
    pRounds.push(performance.now() - t0);
    if (cB !== cP) throw new Error(`${FIR}: checksum drift`);
  }
  const outB = Buffer.from(eBase.out);
  const outP = Buffer.from(ePost.out);
  outputsEqual = outB.equals(outP);
  if (!outputsEqual) throw new Error(`${FIR}: printed output differs between the compilers`);
  const bBest = Math.min(...bRounds);
  const pBest = Math.min(...pRounds);
  refWalls.push({
    kernel: "fir",
    baseMs: bBest,
    postMs: pBest,
    ratio: pBest / bBest,
    baseBytes: rb.wasm.length,
    postBytes: rp.wasm.length,
    byteParity: false,
    note: "the vec reduction claims the tap loop (association-preserving; mover: commit 4ccd41a0)",
  });
}

// -- leg 4: compile time over the corpus --------------------------------------

function corpusUnits() {
  const units = [];
  const addDir = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".rho")).sort()) {
      units.push(join(dir, name));
    }
  };
  addDir(join(REPO, "examples"));
  const projects = join(REPO, "examples/projects");
  if (existsSync(projects)) {
    for (const name of readdirSync(projects).sort()) {
      const dir = join(projects, name);
      if (statSync(dir).isDirectory() && existsSync(join(dir, "rho.toml"))) {
        const entry = /^\s*entry\s*=\s*"([^"]+)"/m.exec(readFileSync(join(dir, "rho.toml"), "utf8"))?.[1] ?? "src/main.rho";
        units.push(join(dir, entry));
      }
    }
  }
  addDir(join(REPO, "lab/kernels"));
  addDir(join(REPO, "lab/kernels/bench"));
  addDir(join(REPO, "packages", "std", "src"));
  return units;
}
const units = corpusUnits();
const compileRounds = [];
for (let round = 0; round < 3; round++) {
  let totalBase = 0;
  let totalPost = 0;
  let ok = 0;
  for (const path of units) {
    const text = readFileSync(path, "utf8");
    let t0 = performance.now();
    const rb = compileWith(base, text, path);
    const tb = performance.now() - t0;
    t0 = performance.now();
    const rp = compileWith(post, text, path);
    const tp = performance.now() - t0;
    if (rb.ok && rp.ok) ok += 1;
    totalBase += tb;
    totalPost += tp;
  }
  compileRounds.push({ round, totalBaseMs: totalBase, totalPostMs: totalPost, ratio: totalPost / totalBase, compiled: ok });
}

const calAfter = calibrationReading();
const loadAfter = loadNow();
const saturated = loadBefore > SATURATION_LOADAVG_PER_CORE * CORES || loadAfter > SATURATION_LOADAVG_PER_CORE * CORES;

const record = {
  base: args.values.base,
  post: join(REPO, "packages/compiler/dist"),
  calibration: {
    before: calBefore,
    after: calAfter,
    load1mBefore: loadBefore,
    load1mAfter: loadAfter,
    saturationBar: SATURATION_LOADAVG_PER_CORE * CORES,
    note:
      calBefore.ratio > 2.5 || calAfter.ratio > 2.5 || saturated
        ? "walls re-take owed: the run's calibration ratio or load average breached the trust band — the within-record interleaved ratios stand as the machine's own comparison, no absolute wall is claimed"
        : "calibration within the trust band on both ends",
  },
  blocks: results,
  wasmtime: wasmtimeLeg,
  referenceParity: parity,
  referenceWalls: refWalls,
  compileTime: { units: units.length, rounds: compileRounds, medianRatio: median(compileRounds.map((r) => r.ratio)) },
};
const json = JSON.stringify(record, null, 2);
if (args.values.out) {
  writeFileSync(args.values.out, json);
  console.log(`A/B written to ${args.values.out}`);
} else {
  console.log(json);
}
