#!/usr/bin/env node
/**
 * The invariant-seed prelude's cure A/B (lab/results/seedprelude-<date>.json).
 *
 * The shape: loops whose counters seed from one loop-invariant parameter
 * row — `let mut i = lo; while i < n` — the abstraction-tax family the
 * range-prelude cure left behind (its route B demanded a numeric constant
 * seed) and the numerics census's sort row rides (the merge tails'
 * `dst[k] = src[i]`, the copy-backs). Three shapes, all spelled the way
 * the library and the drivers spell them:
 *
 * - **copywin** — the twin-counter walk: `dst[k] = src[i]`, both counters
 *   stepping +1 from the same seed. The cure's twin chain prices both
 *   windows under one seed; before it, the second counter's window
 *   refused the prelude whole (the checked state keeps every check).
 * - **walk** — the single-receiver seeded walk (`s += a[i]`), the
 *   reference record's param-bound shape with a non-zero parameter seed.
 * - **sortplain** — the census sort row's own in-driver twin
 *   (mergeSortInto, top-down with copy-back), the shape the census's
 *   `ndarray/numeric.sort-f64` row drives as its plain arm; the
 *   copy-back pass is the cure's elided window there.
 *
 * The states, one lever: `checked` compiles with `boundsSeedOpt: false`
 * (the pre-cure shape — the seed-slot chain refuses, the twins are not
 * computed); `cured` compiles as the tree ships; `unchecked` spells the
 * getUnchecked/setUnchecked hatch — the no-checks floor a bounds cure
 * can at most reach (its cured reading nears it; the checked reading
 * rides above it by the check tax itself).
 *
 * The laws are the taxes harness's: one timed run = one main() call =
 * the fixed fill + reps passes + one checksum line; every arm of a shape
 * prints the SAME checksum integer (the checksum law before any timing);
 * live objects 0 at exit; the V8 leg interleaves the whole shape grid in
 * one process, rotated per round, the per-round calibration kernel
 * poisoning bursty rounds (their samples still ride the min, the round
 * never counts toward the healthy count); the wasmtime leg rotates the
 * arms across clocked spawns (the module's own WASI monotonic clock
 * brackets its rep loop, the process spawn never enters a reading). Only
 * within-record ratios are claims; every absolute wall rides its round's
 * calibration and the machine's 1-minute load at start.
 *
 * Run, through the memory-bounded runner (one heavy command at a time):
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 2400 -- node lab/seedprelude-ab.mjs
 *   (--skip-wasmtime drops the wasmtime leg; the record names it)
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compiler,
  instantiateArmV8,
  runClockedWasmtime,
  plainDriverSource,
  clockedDriverSource,
  detectWasmtime,
  calibrationReading,
  repoScopes,
  repoResolve,
} from "./numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "./numerics/schema.mjs";

const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

const N = 65536;
const REPS_V8 = 200;
const REPS_WASMTIME = 400;
const SORT_N = 4096;
const SORT_REPS_V8 = 40;
const SORT_REPS_WASMTIME = 200;

const SKIP_WASMTIME = process.argv.includes("--skip-wasmtime");
const roundsArg = process.argv.indexOf("--rounds");
const ROUNDS = roundsArg >= 0 ? Number(process.argv[roundsArg + 1]) : 7;
const WT_ROUNDS = roundsArg >= 0 ? Math.max(2, Math.min(4, ROUNDS)) : 2;

// ---------------------------------------------------------------- shapes --

/** The twin-counter copy window. */
const COPYWIN_FN = `
fn copyWindow(mut dst: Array[f32], src: Array[f32], lo: i32, n: i32) -> unit {
  let mut i = lo;
  let mut k = lo;
  while i < n {
    dst[k] = src[i] + 1.0;
    i += 1;
    k += 1;
  }
}`;

/** The single-receiver seeded walk. */
const WALK_FN = `
fn sumFrom(a: Array[f32], lo: i32, n: i32) -> f32 {
  let mut s: f32 = 0.0;
  let mut i = lo;
  while i < n {
    s = s + a[i];
    i += 1;
  }
  s
}`;

/** The census sort row's plain twin, verbatim (lab/numerics/table-sort.mjs). */
const MERGE_FN = `
fn mergeSortInto(mut a: Array[f64], mut tmp: Array[f64], lo: i32, hi: i32) -> unit {
  if hi - lo <= 1 {
    return;
  }
  let mid = (lo + hi) / 2;
  mergeSortInto(a, tmp, lo, mid);
  mergeSortInto(a, tmp, mid, hi);
  let mut i = lo;
  let mut j = mid;
  let mut k = lo;
  while i < mid && j < hi {
    if a[i] <= a[j] {
      tmp[k] = a[i];
      i += 1;
    } else {
      tmp[k] = a[j];
      j += 1;
    }
    k += 1;
  }
  while i < mid {
    tmp[k] = a[i];
    i += 1;
    k += 1;
  }
  while j < hi {
    tmp[k] = a[j];
    j += 1;
    k += 1;
  }
  k = lo;
  while k < hi {
    a[k] = tmp[k];
    k += 1;
  }
}`;

/** The hatch spellings: the same walks through the unchecked accessors —
 * the no-checks floor. */
const COPYWIN_UNCHECKED_FN = `
fn copyWindow(mut dst: Array[f32], src: Array[f32], lo: i32, n: i32) -> unit {
  let mut i = lo;
  let mut k = lo;
  while i < n {
    dst.setUnchecked(k, src.getUnchecked(i) + 1.0);
    i += 1;
    k += 1;
  }
}`;

const WALK_UNCHECKED_FN = `
fn sumFrom(a: Array[f32], lo: i32, n: i32) -> f32 {
  let mut s: f32 = 0.0;
  let mut i = lo;
  while i < n {
    s = s + a.getUnchecked(i);
    i += 1;
  }
  s
}`;

const MERGE_UNCHECKED_FN = `
fn mergeSortInto(mut a: Array[f64], mut tmp: Array[f64], lo: i32, hi: i32) -> unit {
  if hi - lo <= 1 {
    return;
  }
  let mid = (lo + hi) / 2;
  mergeSortInto(a, tmp, lo, mid);
  mergeSortInto(a, tmp, mid, hi);
  let mut i = lo;
  let mut j = mid;
  let mut k = lo;
  while i < mid && j < hi {
    if a.getUnchecked(i) <= a.getUnchecked(j) {
      tmp.setUnchecked(k, a.getUnchecked(i));
      i += 1;
    } else {
      tmp.setUnchecked(k, a.getUnchecked(j));
      j += 1;
    }
    k += 1;
  }
  while i < mid {
    tmp.setUnchecked(k, a.getUnchecked(i));
    i += 1;
    k += 1;
  }
  while j < hi {
    tmp.setUnchecked(k, a.getUnchecked(j));
    j += 1;
    k += 1;
  }
  k = lo;
  while k < hi {
    a.setUnchecked(k, tmp.getUnchecked(k));
    k += 1;
  }
}`;

/** One shape's pieces: the helper per arm, the shared init/pass/sum. */
function shapeArms(name) {
  if (name === "copywin") {
    return {
      checked: [COPYWIN_FN, { boundsSeedOpt: false }],
      cured: [COPYWIN_FN, {}],
      unchecked: [COPYWIN_UNCHECKED_FN, {}],
      init: [
        `let n = ${N};`,
        "let src: Array[f32] = Array.new(n, 0.5);",
        "let mut dst: Array[f32] = Array.new(n, 0.0);",
      ],
      pass: ["copyWindow(dst, src, 0, n);"],
      sum: [
        `let mut cki = 0;`,
        `while cki < ${N} {`,
        `  ck = ck + (dst[cki].toBits() as i64);`,
        `  cki += 1;`,
        `}`,
      ],
    };
  }
  if (name === "walk") {
    return {
      checked: [WALK_FN, { boundsSeedOpt: false }],
      cured: [WALK_FN, {}],
      unchecked: [WALK_UNCHECKED_FN, {}],
      init: [
        `let n = ${N};`,
        "let a: Array[f32] = Array.new(n, 0.5);",
        "let mut acc: f32 = 0.0;",
      ],
      pass: ["acc = acc + sumFrom(a, 2, n);"],
      sum: ["ck = ck + (acc.toBits() as i64);"],
    };
  }
  // sortplain
  return {
    checked: [MERGE_FN, { boundsSeedOpt: false }],
    cured: [MERGE_FN, {}],
    unchecked: [MERGE_UNCHECKED_FN, {}],
    init: [
      `let n = ${SORT_N};`,
      "let dataA: Array[f64] = Array.new(n, 1.25);",
      "let tmp: Array[f64] = Array.new(n, 0.0);",
    ],
    pass: ["mergeSortInto(dataA, tmp, 0, n);"],
    sum: [
      `let mut cki = 0;`,
      `while cki < ${SORT_N} {`,
      `  ck = ck + dataA[cki].toBits();`,
      `  cki += 1;`,
      `}`,
    ],
  };
}

// ------------------------------------------------------------- compile --

function compileFor(source, name, opts) {
  const project = compiler.compileProject(source, {
    path: `/numerics/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
    ...(opts !== undefined && Object.keys(opts).length > 0 ? opts : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics
        .map((d) => `${d.code}: ${d.message}`)
        .join("; ")}`,
    );
  }
  return project.result.wasm;
}

// ---------------------------------------------------------------- legs --

async function takeV8(name, armMap, pieces, reps, rounds) {
  const grid = {};
  let group;
  for (const [armName, [helper, opts]] of Object.entries(armMap)) {
    const source = plainDriverSource({
      imports: [],
      helper,
      init: pieces.init,
      passBody: pieces.pass,
      sumLines: pieces.sum,
    }).replace(/\$\{reps\}/g, String(reps));
    const inst = await instantiateArmV8(compileFor(source, `${name}-v8-${armName}`, opts));
    inst.run();
    const line = inst.lastLine();
    if (group === undefined) group = line;
    if (line !== group) {
      throw new Error(`${name}/${armName}: arms disagree — ${line} vs ${group}`);
    }
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${name}/${armName}: ${live} live objects`);
    grid[armName] = { run: inst.run };
  }
  const names = Object.keys(grid);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundRows = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < rounds && attempts < rounds * 3) {
    attempts += 1;
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) ms[n] = grid[n].run();
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    if (!poisoned) healthy += 1;
    roundRows.push({ round: attempts, cal: Number(cal.ratio.toFixed(3)), poisoned, ms });
  }
  return { group, minMs: mins, rounds: roundRows, healthyRounds: healthy, attempts };
}

async function takeWasmtime(name, armMap, pieces, reps, argv, rounds) {
  const wasm = {};
  let group;
  for (const [armName, [helper, opts]] of Object.entries(armMap)) {
    const source = clockedDriverSource({
      imports: [],
      helper,
      init: pieces.init,
      passBody: pieces.pass,
      sumLines: pieces.sum,
    }).replace(/\$\{reps\}/g, String(reps));
    wasm[armName] = compileFor(source, `${name}-wt-${armName}`, opts);
  }
  const mins = Object.fromEntries(Object.keys(wasm).map((n) => [n, Infinity]));
  const roundRows = [];
  for (let round = 1; round <= rounds; round++) {
    const rot = (round - 1) % Object.keys(wasm).length;
    const names = [...Object.keys(wasm).slice(rot), ...Object.keys(wasm).slice(0, rot)];
    const ms = {};
    for (const n of names) {
      const r = runClockedWasmtime(argv, wasm[n], `${name}-${n}-r${round}`);
      if (group === undefined) group = r.ck;
      if (r.ck !== group) {
        throw new Error(`${name}/${n} (wasmtime): arms disagree — ck=${r.ck} vs ${group}`);
      }
      ms[n] = r.ms;
      mins[n] = Math.min(mins[n], r.ms);
    }
    roundRows.push({ round, ms });
  }
  return { group, minMs: mins, rounds: roundRows };
}

// ---------------------------------------------------------------- main --

const loadStart = os.loadavg();
const wasmtimeVersion = SKIP_WASMTIME ? null : detectWasmtime();
const shapes = {};

for (const name of ["copywin", "walk", "sortplain"]) {
  const pieces = shapeArms(name);
  const armMap = { checked: pieces.checked, cured: pieces.cured, unchecked: pieces.unchecked };
  const entry = { reps: name === "sortplain" ? SORT_REPS_V8 : REPS_V8 };
  entry.v8 = await takeV8(name, armMap, pieces, entry.reps, ROUNDS);
  if (wasmtimeVersion !== null) {
    const wtReps = name === "sortplain" ? SORT_REPS_WASMTIME : REPS_WASMTIME;
    entry.wasmtime = { ...(await takeWasmtime(name, armMap, pieces, wtReps, ["wasmtime", "run"], WT_ROUNDS)), reps: wtReps };
  }
  shapes[name] = entry;
  const v = entry.v8.minMs;
  const fmt = (x) => (typeof x === "number" ? x.toFixed(3) : String(x));
  console.log(
    `${name}: v8 checked=${fmt(v.checked)}ms cured=${fmt(v.cured)}ms unchecked=${fmt(v.unchecked)}ms — checked/cured ${(v.checked / v.cured).toFixed(3)}x, cured/unchecked ${(v.cured / v.unchecked).toFixed(3)}x`,
  );
}

const stamp = new Date().toISOString().slice(0, 10);
const record = {
  schema: "rho-numerics/2",
  record: "gapcures-seedprelude-ab",
  date: stamp,
  what: "the invariant-seed prelude's cure A/B — the seed-slot chain and the +1 twin counters (oir/bounds.ts route B's seed extension) against its boundsSeedOpt off state, the per-shape no-checks floor beside it",
  lever: "ProjectOptions.boundsSeedOpt (the off state = the pre-cure shape; the on state = the tree as it ships)",
  machine: {
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpu: os.cpus()[0]?.model ?? "unknown",
  },
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  laws: {
    timing:
      "calibrated interleaved min-of-rounds: warm-ups, then healthy rounds with the order rotated per round and one calibration reading per round; a round whose calibration ratio passes the 1.8 burst bar is named poisoned while its samples still ride the min (a burst only ever inflates a wall)",
    ratioForm:
      "the before/after ratio reads arms measured in the same process and the same rounds (V8) or the same clocked-spawn protocol (wasmtime), never an absolute wall: a uniformly slowed machine moves both sides alike. Only within-record ratios are claims; every absolute wall is provisional under its load and the record carries the load average and the per-round calibration ratios beside the numbers",
    exactness:
      "every arm prints one checksum line and every arm of a shape must agree byte-identically before any timing; live objects read 0 after every V8 run",
  },
  wasmtime: wasmtimeVersion === null ? "absent (the wasmtime leg skipped; the record names it)" : wasmtimeVersion,
  runner:
    "python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 2400 -- node lab/seedprelude-ab.mjs",
  shapes,
};

const outIdx = process.argv.indexOf("--out");
const outArg = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;
const destPath = outArg !== undefined ? resolve(outArg) : resolve(RESULTS, `seedprelude-${stamp}.json`);
writeFileSync(destPath, `${JSON.stringify(record, null, 1)}\n`);
console.log(`record written to ${destPath}`);
