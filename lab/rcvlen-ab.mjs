#!/usr/bin/env node
/**
 * Same-process interleaved A/B for the receiver-length dup-resolution lever
 * (lab/results/rcvlen-*.json): one process loads the BASE compiler dist and
 * the POST compiler dist, then alternates work between them so both sides
 * share the machine's load window.
 *
 * Four legs:
 * - wall sanity: the four reference kernels compiled by both sides are
 *   asserted byte-identical, instantiated, and run interleaved (alternating
 *   rounds, best-of) — identical bytes can only answer identical walls, so
 *   this leg pins the harness agreement, not a speedup;
 * - the dup-shape workloads: real corpus programs whose hot loops carry the
 *   resolved compound sites (the census rows) run interleaved with their
 *   full printed output asserted equal byte for byte — the wall side of the
 *   lever's claim on real code;
 * - the wasmtime engine: best-of-5 spawns per side with a null-kernel floor
 *   subtraction — Cranelift executes the redundant header loads literally
 *   where V8's in-process pipeline sometimes eliminates them itself;
 * - compile time: every corpus unit compiles on both sides, alternating
 *   units, median of the rounds' totals — the hoist scan grew a dup
 *   recording and a one-hop resolver, and this leg says what that costs.
 *
 * Usage: pnpm build && node lab/rcvlen-ab.mjs --base <dist> [--rounds 5] [--out <file>]
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    base: { type: "string", default: "/tmp/rcvlen-base/dist" },
    rounds: { type: "string", default: "5" },
    out: { type: "string" },
  },
});

const postDist = join(REPO, "packages/compiler/dist");
const base = await import(pathToFileURL(join(args.values.base, "src/index.js")).href);
const post = await import(pathToFileURL(join(postDist, "src/index.js")).href);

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

// -- the timed set: the four reference kernels (lab/bench-run.mjs's table) ---

const KERNELS = ["fir", "luma", "fnv", "mandel"].map((name) => join(REPO, "lab/kernels", `${name}.rho`));

/** Instantiate a kernel module and return its exports (output is discarded). */
async function instantiate(wasmBytes) {
  const state = { memory: undefined };
  const stubs = {
    wasi_snapshot_preview1: {
      proc_exit: () => undefined,
      // The iovec law (host.ts): total the spans into nwritten, return 0 —
      // rho_print traps unless the reported count matches, so the stub walks
      // the iovecs even though it discards the bytes.
      fd_write: (fd, iovs, iovsLen, nwritten) => {
        const view = new DataView(state.memory.buffer);
        let total = 0;
        for (let i = 0; i < iovsLen; i++) {
          total += view.getUint32(iovs + i * 8 + 4, true);
        }
        view.setUint32(nwritten, total, true);
        return 0;
      },
    },
    rho: { oom: () => { throw new Error("out of memory"); } },
  };
  const { instance } = await WebAssembly.instantiate(wasmBytes, stubs);
  state.memory = instance.exports.memory;
  return instance.exports;
}

// ---- leg 1: byte parity + interleaved wall sanity --------------------------

const parity = [];
const wallRoundsBase = new Map();
const wallRoundsPost = new Map();
for (const path of KERNELS) {
  const text = readFileSync(path, "utf8");
  const rb = compileWith(base, text, path);
  const rp = compileWith(post, text, path);
  if (!rb.ok || !rp.ok) throw new Error(`compile failed for ${path}`);
  const identical = Buffer.compare(Buffer.from(rb.wasm), Buffer.from(rp.wasm)) === 0;
  parity.push({ kernel: path.split("/").pop(), bytes: rb.wasm.length, identical });
  if (!identical) throw new Error(`${path}: the timed set must stay byte-identical for this record`);
  const exportsBase = await instantiate(rb.wasm.slice());
  const exportsPost = await instantiate(rp.wasm.slice());
  wallRoundsBase.set(path, []);
  wallRoundsPost.set(path, []);
  for (let round = 0; round < Number(args.values.rounds); round++) {
    let t0 = performance.now();
    const cBase = exportsBase.main();
    wallRoundsBase.get(path).push(performance.now() - t0);
    t0 = performance.now();
    const cPost = exportsPost.main();
    wallRoundsPost.get(path).push(performance.now() - t0);
    if (cBase !== cPost) throw new Error(`${path}: checksum ${cBase} != ${cPost}`);
  }
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
// The contended-machine statistic (the bench-run/strhash convention): best
// of N. A load burst poisons whichever rounds it spans; the minimum is the
// one window that ran clean, on both sides alike.
const best = (xs) => Math.min(...xs);
const walls = KERNELS.map((path) => {
  const b = best(wallRoundsBase.get(path));
  const p = best(wallRoundsPost.get(path));
  return {
    kernel: path.split("/").pop(),
    baseMs: b,
    postMs: p,
    ratio: p / b,
    baseMedianMs: median(wallRoundsBase.get(path)),
    postMedianMs: median(wallRoundsPost.get(path)),
  };
});

// ---- leg 2: the dup-shape workloads (real corpus programs whose hot loops
// carry the resolved compound sites, per the census rows) --------------------

const WORKLOADS = [
  join(REPO, "lab", "rcvlen-kernel.rho"),
  join(REPO, "examples", "40-image-pipeline.rho"),
  join(REPO, "examples", "44-audio-chain.rho"),
].filter((path) => existsSync(path));

async function instantiateCapture(wasmBytes) {
  const state = { memory: undefined, out: [] };
  const stubs = {
    wasi_snapshot_preview1: {
      proc_exit: () => undefined,
      // The iovec law (host.ts): copy the spans out (captured for the
      // equality check) and report the count — rho_print traps otherwise.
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

const workloadWalls = [];
for (const path of WORKLOADS) {
  const text = readFileSync(path, "utf8");
  const rb = compileWith(base, text, path);
  const rp = compileWith(post, text, path);
  if (!rb.ok || !rp.ok) throw new Error(`compile failed for ${path}`);
  const sideBase = await instantiateCapture(rb.wasm.slice());
  const sidePost = await instantiateCapture(rp.wasm.slice());
  const baseRounds = [];
  const postRounds = [];
  for (let round = 0; round < Number(args.values.rounds); round++) {
    let t0 = performance.now();
    const cBase = sideBase.exports.main();
    baseRounds.push(performance.now() - t0);
    t0 = performance.now();
    const cPost = sidePost.exports.main();
    postRounds.push(performance.now() - t0);
    if (cBase !== cPost) throw new Error(`${path}: exit ${cBase} != ${cPost}`);
  }
  if (sideBase.out.length !== sidePost.out.length || sideBase.out.some((b, i) => b !== sidePost.out[i])) {
    throw new Error(`${path}: printed output differs between the compilers`);
  }
  const b = best(baseRounds);
  const p = best(postRounds);
  workloadWalls.push({
    workload: path.split("/").pop(),
    baseMs: b,
    postMs: p,
    ratio: p / b,
    baseMedianMs: median(baseRounds),
    postMedianMs: median(postRounds),
    outputBytes: sideBase.out.length,
  });
}

// ---- leg 3: the wasmtime engine (Cranelift executes the loads literally;
// V8's in-process leg above can hide them behind its own load elimination) --

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() || "wasmtime";
}

const WASMTIME = detectWasmtime();

/** One wasmtime spawn of `main`, wall-clock including process start. */
function wasmtimeRun(wasmBytes) {
  const dir = mkdtempSync(join(tmpdir(), "rho-rcvlen-"));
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
}

let wasmtimeLeg = { engine: "unavailable" };
if (WASMTIME !== null) {
  const REPS = 5;
  const engineTargets = [
    ...WORKLOADS.filter((p) => p.includes("rcvlen-kernel")),
    KERNELS.filter((p) => p.includes("fir"))[0],
  ];
  const floorModule = compileWith(
    post,
    "fn main() -> i32 {\n  0\n}\n",
    join(REPO, "lab", "rcvlen-null.rho"),
  );
  const floorRuns = [];
  for (let rep = 0; rep < REPS; rep++) floorRuns.push(wasmtimeRun(floorModule.wasm.slice()));
  const floor = best(floorRuns.map((r) => r.ms));
  const bestRun = (runs) => runs.reduce((a, b) => (b.ms < a.ms ? b : a));
  const engines = [];
  for (const path of engineTargets) {
    const text = readFileSync(path, "utf8");
    const rb = compileWith(base, text, path);
    const rp = compileWith(post, text, path);
    if (!rb.ok || !rp.ok) throw new Error(`compile failed for ${path}`);
    const baseRuns = [];
    const postRuns = [];
    for (let rep = 0; rep < REPS; rep++) {
      const b = wasmtimeRun(rb.wasm.slice());
      const p = wasmtimeRun(rp.wasm.slice());
      if (b.stdout !== p.stdout) throw new Error(`${path}: wasmtime stdout differs between compilers`);
      baseRuns.push(b);
      postRuns.push(p);
    }
    const b = bestRun(baseRuns);
    const p = bestRun(postRuns);
    engines.push({
      kernel: path.split("/").pop(),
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

// ---- leg 4: compile time over the census corpus ----------------------------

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
        const text = readFileSync(join(dir, "rho.toml"), "utf8");
        const entry = /^\s*entry\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? "src/main.rho";
        units.push(join(dir, entry));
      }
    }
  }
  addDir(join(REPO, "lab/kernels"));
  addDir(join(REPO, "lab/kernels/bench"));
  addDir(join(REPO, "lab/iterlazy"));
  addDir(join(REPO, "lab/strhash"));
  addDir(join(REPO, "packages", "std", "src"));
  return units;
}

const units = corpusUnits();
const rounds = [];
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
  rounds.push({ round, totalBaseMs: totalBase, totalPostMs: totalPost, ratio: totalPost / totalBase, compiled: ok });
}
const compileTime = {
  units: units.length,
  rounds,
  medianRatio: median(rounds.map((r) => r.ratio)),
};

const record = {
  base: args.values.base,
  post: postDist,
  parity,
  walls,
  workloads: workloadWalls,
  wasmtime: wasmtimeLeg,
  compileTime,
};
const json = JSON.stringify(record, null, 2);
if (args.values.out) {
  writeFileSync(args.values.out, json);
  console.log(`A/B written to ${args.values.out}`);
} else {
  console.log(json);
}
