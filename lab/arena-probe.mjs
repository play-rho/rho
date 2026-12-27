#!/usr/bin/env node
/**
 * Arena prize probe (lab/results/arena-probe.json) — the memory-layout row,
 * "arena scopes that reset per frame". This is the PROBE the lane law asks
 * for before any lever is built: what does escaping-but-frame-bounded
 * allocation (a game frame's collections, strings and maps) cost through
 * today's pipeline, and what would the same frames cost over a bump
 * allocator that resets at the frame's end?
 *
 * The probe is single-compiler (today's pipeline; there is no lever yet)
 * and the comparison is across LEGS inside each family, interleaved within
 * every timing round so all legs sample the same load window — only
 * within-record ratios are claims, and every absolute wall is provisional
 * under the recorded load:
 *
 *   structs: today   — a fresh Array[Particle] built and dropped per frame
 *                      (the elements escape into the array, so escape
 *                      promotion refuses them and every element pays a
 *                      full alloc/drop lifecycle);
 *            reuse   — the collection hoisted out of the frame loop,
 *                      fields overwritten in place per frame (what a
 *                      performance-aware programmer writes TODAY; the
 *                      honest baseline the lever must beat);
 *            sim     — the arena cost model: one preallocated f64 region,
 *                      a bump offset per frame, reset at the frame's end
 *                      (packed strided accesses, so its delta vs today is
 *                      an UPPER BOUND on the lever's win).
 *   strings: today   — per-frame scratch strings (immutable, so there is
 *                      NO reuse alternative in today's rho);
 *            sim     — a Bytes region bumped per frame with (offset,
 *                      length) handles and the same byte count copied by
 *                      hand (slower per byte than the runtime's concat
 *                      memcpy, so it UNDERSTATES the prize).
 *   map:     today   — a fresh Map[string, i32] with fresh string keys
 *                      built, probed and dropped per frame.
 *   mixed:   today   — per-frame entities holding a nested struct and a
 *                      fresh string each (three heap objects per element).
 *
 * Validity law per run: stdout equality across a family's legs and across
 * rounds, live objects == 0 after every run. Timing: 3 warm-ups then
 * min-of-12 interleaved rounds per family with an 8-round churn re-check
 * (1.5x). Traffic: allocs/dups/drops read from separate counters builds
 * (EmitOptions.counters) so instrumentation never rides the timing modules.
 *
 * Run: node lab/arena-probe.mjs [--rounds N] [--out-dir lab/results]
 *      (--smoke compiles and checks every kernel without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { readFileSync } from "node:fs";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "12" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 8;
const WARMUPS = 3;
const WASMTIME_SPAWNS = 5;

const load0 = osMod.loadavg();

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);

// --- Kernels -----------------------------------------------------------------
//
// Families and their legs. `agreeWith` names the leg whose stdout this leg
// must match byte for byte (the arithmetic is identical; only the allocation
// strategy differs).

const FAMILIES = [
  {
    name: "structs",
    shape: "1000 frames x 64 particles (4 x f64 heap struct): per-frame Array[Particle] built, read, dropped",
    legs: [
      { name: "today", src: readFileSync(join(REPO, "lab/arena/today-structs.rho"), "utf8"), agreeWith: undefined },
      { name: "reuse", src: readFileSync(join(REPO, "lab/arena/reuse-structs.rho"), "utf8"), agreeWith: "today" },
      { name: "sim", src: readFileSync(join(REPO, "lab/arena/sim-structs.rho"), "utf8"), agreeWith: "today" },
    ],
  },
  {
    name: "strings",
    shape: `1000 frames x 64 scratch strings ("p\${i}!"): per-frame Array[string] built, read, dropped`,
    legs: [
      { name: "today", src: readFileSync(join(REPO, "lab/arena/today-strings.rho"), "utf8"), agreeWith: undefined },
      { name: "sim", src: readFileSync(join(REPO, "lab/arena/sim-strings.rho"), "utf8"), agreeWith: "today" },
    ],
  },
  {
    name: "map",
    shape: "1000 frames x a fresh Map[string, i32] of 64 fresh-string entries, probed 64x, dropped with the frame",
    legs: [{ name: "today", src: readFileSync(join(REPO, "lab/arena/today-map.rho"), "utf8"), agreeWith: undefined }],
  },
  {
    name: "mixed",
    shape: "1000 frames x 64 entities (Ent { id, tag: string, pos: Pos }): three heap objects per element, dropped with the frame",
    legs: [{ name: "today", src: readFileSync(join(REPO, "lab/arena/today-mixed.rho"), "utf8"), agreeWith: undefined }],
  },
];

// --- Compile-side ------------------------------------------------------------

function compileKernel(src) {
  const reportSink = {};
  const r = compiler.compile(src, {
    build: { counters: true, onReport: (rep) => { reportSink.rep = rep; } },
  });
  if (!r.ok) throw new Error(`compile failed: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  if (!r.rcVerify?.ok) throw new Error("RC balance check failed");
  const plain = compiler.compile(src);
  if (!plain.ok) throw new Error(`plain compile failed: ${plain.diagnostics.map((d) => d.message).join("; ")}`);
  return { wasm: plain.wasm, bytes: plain.wasm.length, counterWasm: r.wasm, counters: reportSink.rep.counters };
}

const BUILT = new Map();
for (const family of FAMILIES) {
  for (const leg of family.legs) {
    BUILT.set(`${family.name}/${leg.name}`, compileKernel(leg.src));
  }
}

// --- Traffic (separate counters builds; exact, load-independent) -------------

async function trafficRecord() {
  const record = {};
  for (const family of FAMILIES) {
    record[family.name] = {};
    for (const leg of family.legs) {
      const { counterWasm, counters } = BUILT.get(`${family.name}/${leg.name}`);
      const instance = await compiler.instantiateRho(counterWasm, () => {});
      (instance.exports.main)();
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) throw new Error(`${family.name}/${leg.name} leaked ${live} object(s) on the counters build`);
      const view = new DataView(instance.exports.memory.buffer);
      const totals = { allocs: 0, dups: 0, drops: 0 };
      for (let i = 0; i < counters.funcs.length; i++) {
        const cell = counters.base + i * 12;
        totals.allocs += view.getUint32(cell, true);
        totals.dups += view.getUint32(cell + 4, true);
        totals.drops += view.getUint32(cell + 8, true);
      }
      record[family.name][leg.name] = { ...totals, live, per_frame: {} };
      for (const k of ["allocs", "dups", "drops"]) {
        record[family.name][leg.name].per_frame[k] = Math.round((totals[k] / 1000) * 1000) / 1000;
      }
    }
  }
  return record;
}

// --- V8 leg ------------------------------------------------------------------

function round3(n) { return Math.round(n * 1000) / 1000; }

async function v8Leg() {
  const record = {};
  for (const family of FAMILIES) {
    const order = family.legs.map((l) => l.name);
    const sinks = Object.fromEntries(order.map((n) => [n, []]));
    const runners = {};
    for (const leg of family.legs) {
      const wasm = BUILT.get(`${family.name}/${leg.name}`).wasm;
      let printed = "";
      const instance = await compiler.instantiateRho(wasm, (text, fd) => {
        if (fd === 1) printed += text;
      });
      const main = instance.exports.main;
      if (typeof main !== "function") throw new Error(`kernel ${family.name}/${leg.name} has no main`);
      const live = () => instance.exports.__rho_live_objects();
      runners[leg.name] = () => {
        printed = "";
        const t0 = performance.now();
        main();
        const ms = performance.now() - t0;
        const alive = live();
        if (alive !== 0) throw new Error(`${family.name}/${leg.name} leaked ${alive} object(s)`);
        sinks[leg.name].push(printed);
        return { ms };
      };
    }
    for (const r of order) for (let i = 0; i < WARMUPS; i++) runners[r]();
    const times = new Map(order.map((n) => [n, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const name of order) {
        runners[name]();
        times.get(name).push(runners[name]().ms);
      }
    }
    for (const leg of family.legs) {
      const seen = [...new Set(sinks[leg.name])];
      if (seen.length !== 1) throw new Error(`${family.name}/${leg.name} answered different outputs across runs`);
      if (leg.agreeWith !== undefined && sinks[leg.name][0] !== sinks[leg.agreeWith][0]) {
        throw new Error(`${family.name}/${leg.name} stdout differs from ${leg.agreeWith}`);
      }
    }
    const wall = { legs: {}, checksum: sinks[order[0]][0].trim() };
    for (const name of order) {
      const runs = times.get(name);
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      const min = Math.min(...batch);
      const reMin = Math.min(...re);
      wall.legs[name] = {
        min_ms: round3(min),
        re_min_ms: round3(reMin),
        churn_ok: reMin <= min * 1.5,
        all: runs.map(round3),
      };
    }
    wall.ratios = {};
    for (const name of order) {
      if (name === order[0]) continue;
      wall.ratios[`${name}_vs_${order[0]}`] = round3(wall.legs[name].min_ms / wall.legs[order[0]].min_ms);
    }
    record[family.name] = wall;
  }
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
    maxBuffer: 256 * 1024 * 1024,
  });
  return { status: proc.status, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

async function wasmtimeLeg() {
  const version = wasmtimeVersion();
  if (version === undefined) return { skipped: "wasmtime not runnable" };
  const dir = mkdtempSync(join(tmpdir(), "arena-probe-"));
  try {
    const paths = new Map();
    for (const family of FAMILIES) {
      for (const leg of family.legs) {
        const p = join(dir, `${family.name}-${leg.name}.wasm`);
        writeFileSync(p, BUILT.get(`${family.name}/${leg.name}`).wasm);
        paths.set(`${family.name}/${leg.name}`, p);
      }
    }
    const record = { wasmtime: version, families: {} };
    for (const family of FAMILIES) {
      const reference = {};
      for (const leg of family.legs) {
        const one = wasmtimeRun(paths.get(`${family.name}/${leg.name}`));
        reference[leg.name] = one;
        if (one.stderr !== "") throw new Error(`${family.name}/${leg.name} wrote stderr: ${one.stderr}`);
        if (leg.agreeWith !== undefined && one.stdout !== reference[leg.agreeWith].stdout) {
          throw new Error(`${family.name}/${leg.name} stdout differs from ${leg.agreeWith} (wasmtime)`);
        }
      }
      const wantStatus = reference[family.legs[0].name].status;
      const times = new Map(family.legs.map((l) => [l.name, []]));
      for (let i = 0; i < WASMTIME_SPAWNS; i++) {
        for (const leg of family.legs) {
          const t0 = performance.now();
          const one = wasmtimeRun(paths.get(`${family.name}/${leg.name}`));
          const ms = performance.now() - t0;
          if (one.status !== wantStatus) throw new Error(`${family.name}/${leg.name} exited ${one.status}, wanted ${wantStatus}`);
          if (one.stdout !== reference[family.legs[0].name].stdout) throw new Error(`${family.name}/${leg.name} stdout drifted`);
          times.get(leg.name).push(ms);
        }
      }
      const wall = { legs: {} };
      for (const leg of family.legs) {
        wall.legs[leg.name] = { min_ms: round3(Math.min(...times.get(leg.name))), all: times.get(leg.name).map(round3) };
      }
      wall.ratios = {};
      for (const leg of family.legs) {
        if (leg.agreeWith === undefined) continue;
        wall.ratios[`${leg.name}_vs_${family.legs[0].name}`] = round3(
          wall.legs[leg.name].min_ms / wall.legs[family.legs[0].name].min_ms,
        );
      }
      record.families[family.name] = wall;
    }
    return record;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Drive -------------------------------------------------------------------

if (args.values.smoke) {
  console.log("smoke: compile-side checks only");
  for (const family of FAMILIES) {
    for (const leg of family.legs) {
      const b = BUILT.get(`${family.name}/${leg.name}`);
      console.log(`  ${family.name}/${leg.name}: ${b.bytes} B`);
    }
  }
  process.exit(0);
}

const load1 = osMod.loadavg();
const traffic = await trafficRecord();
const v8 = await v8Leg();
const wt = await wasmtimeLeg();
const load2 = osMod.loadavg();

const record = {
  date: new Date().toISOString().slice(0, 10),
  lever: "the memory-layout row — arena scopes that reset per frame: the prize probe (escaping-but-frame-bounded allocation measured through today's pipeline BEFORE any lever, with the bump-allocator cost model hand-simulated beside it)",
  base: "this worktree's compiler (no arena lever exists yet; single-compiler probe)",
  machine: {
    node: process.version,
    cpu: `${osMod.cpus()[0].model} (darwin arm64)`,
    load_note: "Parallel agent lanes run on this machine. The legs interleave inside every round (3 warm-ups, min-of-12, an 8-round churn re-check at 1.5x), so all legs of a family sample the same load window; only within-record ratios are claims and every absolute wall is provisional under the load. The traffic numbers are exact counter reads and load-independent.",
    loadavg_start: load0.map((n) => Math.round(n * 100) / 100),
    loadavg_mid: load1.map((n) => Math.round(n * 100) / 100),
    loadavg_end: load2.map((n) => Math.round(n * 100) / 100),
  },
  method: "Single compiler, legs interleaved per round within each family; stdout equality across a family's legs and live-objects == 0 asserted on every run of every leg. V8: min-of-12 interleaved rounds after 3 warm-ups with an 8-round churn re-check. wasmtime: min of 5 interleaved whole-process spawns per leg (engine startup inside the wall — only ratios are claims). Traffic from separate counters builds (EmitOptions.counters), summed over the module, plus the per-frame rate (1000 frames per run). The sim legs are the bump-allocator cost model: sim-structs also carries packed strided field access (upper bound), sim-strings hand-copies the same byte count through slower per-byte writes (understates).",
  families: {},
  traffic,
  v8,
  wasmtime: wt,
};

for (const family of FAMILIES) {
  record.families[family.name] = {
    shape: family.shape,
    legs: Object.fromEntries(family.legs.map((l) => [l.name, l.agreeWith === undefined ? "today's pipeline" : `cost model (${l.agreeWith}'s arithmetic)`])),
    module_bytes: Object.fromEntries(family.legs.map((l) => [l.name, BUILT.get(`${family.name}/${l.name}`).bytes])),
  };
}

writeFileSync(join(args.values.outDir, "arena-probe.json"), `${JSON.stringify(record, null, 2)}\n`);
console.log("wrote", join(args.values.outDir, "arena-probe.json"));
for (const family of FAMILIES) {
  const v = v8[family.name];
  const t = traffic[family.name];
  const legs = Object.keys(v.legs);
  const walls = legs.map((n) => `${n} ${v.legs[n].min_ms} ms`).join(", ");
  const ratios = Object.entries(v.ratios).map(([k, r]) => `${k} x${r}`).join(", ");
  const churn = legs.map((n) => v.legs[n].churn_ok).every(Boolean) ? "churn ok" : "CHURN GUARD RED";
  console.log(`${family.name}: ${walls} | ${ratios} | ${churn}`);
  for (const n of legs) {
    const tr = t[n];
    console.log(`  ${n}: allocs ${tr.allocs} (per frame ${tr.per_frame.allocs}), dups ${tr.dups}, drops ${tr.drops}`);
  }
}
