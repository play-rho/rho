/**
 * The mathsimd lane arms' timing record (lab/results/mathsimd-lane-arms.json).
 *
 * Per function, three arms answer the same element sweep and the record
 * reports nanoseconds per element:
 *   - the lane arm: mathsimd.<fn>F64x2 over loadF64x2/storeF64x2 pairs
 *     (two elements per call, the windows inside the loop);
 *   - the scalar arm: math.<fn> element by element;
 *   - the JS arm (V8 record only): Math.<fn> element by element, timed
 *     here in-process.
 *
 * Method (the sharedbuf probe's spawn-wall method): plain wasmtime cannot
 * bind rho's clock extern, so nothing is clocked inside the modules — the
 * timed unit is one full engine spawn of a prebuilt module (`rho run` for
 * the V8 record, `wasmtime run -W unknown-imports-trap` for wasmtime).
 * Each arm is its own variant module: generate the sweep, run the arm
 * loop (warm + INNER timed sweeps), fold and print one XOR checksum of
 * the output bits. Per variant per engine: two warm spawns then five
 * timed spawns, minimum wall kept. The noop variant (the same sweep
 * generation, array writes and loop machinery, no math call) is
 * subtracted from each arm's wall before the per-element math; the
 * within-record ratios (laneVsScalar, laneVsJs) cancel the spawn, the
 * generation and the machinery the same way sharedbuf-probe.json's
 * ratios cancel its spawn. The empty-module spawn baseline rides the
 * record as context.
 *
 * Every arm of every engine folds the SAME checksum (the lane arm is the
 * scalar algorithm's operations in the scalar's order — the bit-identity
 * is pinned separately by tools/std-tests-mathsimd.test.mjs's sweeps);
 * the record holds the pair equal — a timing record over answers that
 * disagree is not a timing record. The fixed-kernel calibration and the
 * load averages ride the record like every wall-taking record's.
 *
 * Usage: node lab/mathsimd-bench.mjs [--quick]
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { compileProject } from "../packages/compiler/dist/src/index.js";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = resolve(join(fileURLToPath(new URL(import.meta.url)), "..", ".."));
const OUT_PATH = join(ROOT, "lab", "results", "mathsimd-lane-arms.json");
const QUICK = process.argv.includes("--quick");

const FUNCTIONS = QUICK
  ? ["sqrt", "exp"]
  : [
      "sqrt", "exp", "ln", "log2", "log10", "log1p", "expm1",
      "sin", "cos", "tan", "asin", "acos", "atan", "atan2",
      "sinh", "cosh", "tanh", "cbrt", "hypot", "pow", "erf", "sigmoid",
    ];
const BINARY = new Set(["atan2", "pow", "hypot"]);
const JS_NAMES = { ln: "log" };
const N = QUICK ? 100000 : 500000;
const INNER = QUICK ? 4 : 8;
const SPAWN_WARM = 2;
const SPAWN_TIMED = 5;

const sweepOf = (fn) => {
  if (fn === "asin" || fn === "acos") {
    // The domain [-1, 1] with margin: -0.95 to 0.95.
    return { v0: -0.95, dv: 0.000234, wrapAt: 0.95, wrapBy: 1.9 };
  }
  return { v0: 0.05, dv: 0.000802, wrapAt: 8.0, wrapBy: 7.95 };
};

const variantSource = (fn, mode) => {
  const sw = sweepOf(fn);
  const scalarBody = fn === null
    ? "    out.set(i, data[i] + 1.0);"
    : BINARY.has(fn)
      ? `    out.set(i, math.${fn}(data[i], data2[i]));`
      : `    out.set(i, math.${fn}(data[i]));`;
  const laneBody = fn === null
    ? "    out.storeF64x2(i, data.loadF64x2(i) + data2.loadF64x2(i));"
    : BINARY.has(fn)
      ? "    out.storeF64x2(i, mathsimd." + fn + "F64x2(data.loadF64x2(i), data2.loadF64x2(i)));"
      : "    out.storeF64x2(i, mathsimd." + fn + "F64x2(data.loadF64x2(i)));";
  const body = mode === "lane" ? laneBody : scalarBody;
  const step = mode === "lane" ? 2 : 1;
  return `import "std/math";
import "std/mathsimd";

fn runArm(mut data: Array[f64], mut data2: Array[f64], mut out: Array[f64]) {
    let mut i = 0;
    while i < ${N} {
${body}
      i = i + ${step};
    }
}

fn main() -> i32 {
  // x sweeps the function's validated domain (the default [0.05, 8) step
  // 0.000802: sqrt/ln positive, the trig family well under 32pi; asin and
  // acos sweep [-0.95, 0.95) step 0.000234 so the timed loop stays on the
  // compute path); y sweeps [-4, 4) step 0.000401 for the binaries.
  let mut data: Array[f64] = [];
  let mut data2: Array[f64] = [];
  let mut out: Array[f64] = [];
  let mut v = ${sw.v0};
  let mut w = -4.0;
  let mut i = 0;
  while i < ${N} {
    data.push(v);
    data2.push(w);
    out.push(0.0);
    v = v + ${sw.dv};
    if v >= ${sw.wrapAt} {
      v = v - ${sw.wrapBy};
    }
    w = w + 0.000401;
    if w >= 4.0 {
      w = w - 8.0;
    }
    i = i + 1;
  }
  runArm(data, data2, out);
  runArm(data, data2, out);
  let mut rep = 0;
  while rep < ${INNER} {
    runArm(data, data2, out);
    rep = rep + 1;
  }
  let mut acc: i64 = 17;
  i = 0;
  while i < ${N} {
    acc = acc ^ out[i].toBits() as i64;
    i = i + 1;
  }
  println(acc);
  0
}
`;
};

function compileModule(source) {
  const project = compileProject(source, {
    path: join(ROOT, "packages", "std", "tests", "bench_mathsimd.rho"),
    scopes: [{ dir: join(ROOT, "packages", "std", "tests"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    const detail = (project.result.diagnostics ?? [])
      .map((d) => JSON.stringify(d))
      .join("\n");
    throw new Error(`compile failed: ${detail.slice(0, 1500)}`);
  }
  return Buffer.from(project.result.wasm);
}

function rhoSpawn(wasmPath) {
  const t0 = performance.now();
  const r = spawnSync(
    process.execPath,
    [join(ROOT, "packages", "cli", "dist", "cli.js"), "run", wasmPath],
    { encoding: "utf8", timeout: 600000 },
  );
  const ms = performance.now() - t0;
  return { ms, status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function wasmtimeSpawn(wasmPath) {
  const t0 = performance.now();
  const r = spawnSync("wasmtime", ["run", "-W", "unknown-imports-trap", wasmPath], {
    encoding: "utf8",
    timeout: 600000,
  });
  const ms = performance.now() - t0;
  return { ms, status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function parseBench(stdout) {
  const lines = stdout.trim().split("\n").filter((l) => l.length > 0);
  if (lines.length !== 1) {
    throw new Error(`bench module printed ${lines.length} lines: ${stdout.slice(0, 120)}`);
  }
  return { checksum: lines[0].trim() };
}

function minOf(run, parse) {
  const walls = [];
  let parsed = null;
  for (let i = 0; i < SPAWN_WARM; i++) parsed = parse(run().stdout);
  for (let i = 0; i < SPAWN_TIMED; i++) {
    const r = run();
    parsed = parse(r.stdout);
    walls.push(r.ms);
  }
  walls.sort((a, b) => a - b);
  return { ...parsed, wallMs: walls[0] };
}

function calibration() {
  const t0 = performance.now();
  let acc = 0;
  for (let i = 0; i < 8000000; i++) acc += i % 7;
  const observedMs = performance.now() - t0;
  const referenceMs = 8;
  return {
    verdict: observedMs / referenceMs < 2.0 ? "healthy" : "slowed",
    observedMs,
    referenceMs,
    ratio: observedMs / referenceMs,
  };
}

function jsArm(fn) {
  const data = new Float64Array(N);
  const data2 = new Float64Array(N);
  const out = new Float64Array(N);
  const sw = sweepOf(fn);
  let v = sw.v0;
  let w = -4.0;
  for (let i = 0; i < N; i++) {
    data[i] = v;
    data2[i] = w;
    v = v + sw.dv;
    if (v >= sw.wrapAt) v = v - sw.wrapBy;
    w = w + 0.000401;
    if (w >= 4.0) w = w - 8.0;
  }
  const f = Math[JS_NAMES[fn] ?? fn];
  if (typeof f !== "function") return null;
  const run = () => {
    if (BINARY.has(fn)) {
      for (let i = 0; i < N; i++) out[i] = f(data[i], data2[i]);
    } else {
      for (let i = 0; i < N; i++) out[i] = f(data[i]);
    }
  };
  run();
  run();
  let best = 1e30;
  for (let i = 0; i < SPAWN_TIMED; i++) {
    const t0 = performance.now();
    run();
    const d = performance.now() - t0;
    if (d < best) best = d;
  }
  return { nsPerElement: (best / N) * 1e6 };
}

function buildRecord(enginesDone, engines_out, wt, jsCache, partial) {
  const records = {};
  let checksumsAllEqual = true;
  for (const fn of FUNCTIONS) {
    const fnRecords = {};
    for (const engine of enginesDone) {
      const v = engines_out[engine.name].variants;
      const noop = v.noop;
      const scalarWall = v[`${fn}.scalar`].wallMs - noop.wallMs;
      const laneWall = v[`${fn}.lane`].wallMs - noop.wallMs;
      const scalarNs = (scalarWall / (INNER * N)) * 1e6;
      const laneNs = (laneWall / (INNER * N)) * 1e6;
      const equal = v[`${fn}.scalar`].checksum === v[`${fn}.lane`].checksum;
      checksumsAllEqual = checksumsAllEqual && equal;
      // A lane arm that lowers to a single instruction sits inside the
      // spawn-wall noise (the min wall moves by a few ms between spawn
      // sets, more than the 4M-element arm costs): its per-element
      // number is not a measurement, so it is null and the bound is the
      // noise threshold over the sweep.
      const atNoiseFloor = laneWall < 3 || scalarWall < 3;
      fnRecords[engine.name] = {
        scalarNsPerElement: Math.round(scalarNs * 10000) / 10000,
        laneNsPerElement: atNoiseFloor ? null : Math.round(laneNs * 10000) / 10000,
        laneVsScalar: atNoiseFloor ? null : Math.round((laneNs / scalarNs) * 10000) / 10000,
        checksumsEqual: equal,
        scalarWallMinMs: Math.round(v[`${fn}.scalar`].wallMs * 1000) / 1000,
        laneWallMinMs: Math.round(v[`${fn}.lane`].wallMs * 1000) / 1000,
        noopWallMinMs: Math.round(noop.wallMs * 1000) / 1000,
        atNoiseFloor,
        noiseFloorUpperBoundNsPerElement: atNoiseFloor
          ? Math.round((3 / (INNER * N)) * 1e6 * 10000) / 10000
          : null,
      };
    }
    if (!jsCache.has(fn)) jsCache.set(fn, jsArm(fn));
    const js = jsCache.get(fn);
    const v8 = fnRecords[enginesDone[0].name];
    if (js === null) {
      fnRecords["JS Math (V8 host)"] = { nsPerElement: null, note: "no JS Math counterpart" };
      v8.laneVsJs = null;
    } else {
      fnRecords["JS Math (V8 host)"] = { nsPerElement: Math.round(js.nsPerElement * 1000) / 1000 };
      v8.laneVsJs =
        v8.laneNsPerElement === null
          ? null
          : Math.round((v8.laneNsPerElement / js.nsPerElement) * 1000) / 1000;
    }
    records[fn] = fnRecords;
  }
  const record = {
    date: new Date().toISOString().slice(0, 10),
    machine: `Darwin arm64 ${os.cpus().length} cores`,
    node: process.version,
    wasmtime: wt.status === 0 ? wt.stdout.trim() : "absent",
    sweep: `${N} elements per sweep: x in [0.05, 8) step 0.000802 (asin/acos in [-0.95, 0.95) step 0.000234), y in [-4, 4) step 0.000401 for the binaries (atan2, hypot, pow); 2 warm + ${INNER} timed sweeps per spawn`,
    method:
      "the sharedbuf probe's spawn-wall method: nothing is clocked inside the modules " +
      "(plain wasmtime cannot bind rho's clock extern) — the timed unit is one full " +
      "engine spawn of a prebuilt module (`rho run` for V8, `wasmtime run -W " +
      "unknown-imports-trap` for wasmtime). Per arm its own variant module: generate " +
      "the sweep, run the arm loop, fold and print one XOR checksum of the output " +
      "bits. Two warm spawns then five timed spawns per variant per engine, min wall " +
      "kept; the noop variant (the same generation, writes and loop machinery, no " +
      "math call) is subtracted from each arm's wall before the per-element math. " +
      "The within-record ratios cancel the spawn, the generation and the machinery " +
      "the same way sharedbuf-probe.json's ratios cancel its spawn. The scalar and " +
      "lane arms fold the same checksum and the record holds the pair equal (the " +
      "bit-identity itself is pinned by tools/std-tests-mathsimd.test.mjs's sweeps).",
    calibration: calibration(),
    load_1m: os.loadavg()[0],
    load_15m: os.loadavg()[2],
    quiet_note:
      "the ratios (laneVsScalar, laneVsJs) are the claims; re-take absolute walls on a quiet machine",
    reading:
      "The scalar arm is this tree's pure-rho software implementation, not the host libm: its " +
      "bit plumbing walks pow2(k) as |k| repeated multiplies and ilogbAbs as a binary search " +
      "calling pow2 at each step, so the scalar functions that touch those helpers (sqrt, ln, " +
      "tan, atan2, pow — through ilogbAbs / pow2 / hiBits) carry hundreds of nanoseconds per " +
      "call. The lane transcription's helpers read the IEEE words directly (a fixed nine-step " +
      "ladder for the power of two, bit-identical by sweep) and its arithmetic runs two lanes " +
      "per call. exp's scalar branch tree is cheaper than the always-evaluated masked lane " +
      "algorithm (its lane arm is slower per element at two lanes); sin/cos are near parity " +
      "with the lane ahead; sqrt's lane arm is the single f64x2.sqrt instruction and sits " +
      "inside the spawn-wall noise floor (null per-element rows carry the noise bound " +
      "instead). JS Math.* is the host libm for scale, not a correctness reference — the " +
      "committed tables are.",
    noise_floor_note:
      "null laneNsPerElement / laneVsScalar rows are at the spawn-wall noise floor; " +
      "noiseFloorUpperBoundNsPerElement is the 3 ms noise threshold divided by the arm's " +
      "element count",
    spawnBaselineMs: Object.fromEntries(
      enginesDone.map((e) => [e.name, engines_out[e.name].spawnBaselineMs]),
    ),
    functions: records,
  };
  if (partial) record.partial = true;
  return { record, checksumsAllEqual };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "rho-mathsimd-bench-"));
  const engines = [{ name: "V8 (repo CLI)", spawn: rhoSpawn }];
  const wt = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (wt.status === 0) engines.push({ name: "wasmtime", spawn: wasmtimeSpawn });

  const variants = [{ name: "noop", source: variantSource(null, "scalar") }];
  for (const fn of FUNCTIONS) {
    variants.push({ name: `${fn}.scalar`, source: variantSource(fn, "scalar") });
    variants.push({ name: `${fn}.lane`, source: variantSource(fn, "lane") });
  }
  for (const variant of variants) {
    variant.wasmPath = join(dir, `${variant.name.replaceAll(".", "-")}.wasm`);
    writeFileSync(variant.wasmPath, compileModule(variant.source));
    variant.source = null;
  }

  const engines_out = {};
  const jsCache = new Map();
  const done = [];
  let lastRecord = null;
  for (const engine of engines) {
    const rows = {};
    {
      const empty = join(
        dir,
        `empty-${engine.name.includes("wasmtime") ? "wt" : "v8"}.wasm`,
      );
      writeFileSync(empty, compileModule('import "std/math";\nfn main() -> i32 {\n  0\n}\n'));
      for (let i = 0; i < SPAWN_WARM; i++) engine.spawn(empty);
      let spawnBase = 1e30;
      for (let i = 0; i < SPAWN_TIMED; i++) spawnBase = Math.min(spawnBase, engine.spawn(empty).ms);
      engines_out[engine.name] = { spawnBaselineMs: spawnBase, variants: rows };
    }
    for (const variant of variants) {
      rows[variant.name] = minOf(() => engine.spawn(variant.wasmPath), parseBench);
    }
    done.push(engine);
    lastRecord = buildRecord(done, engines_out, wt, jsCache, done.length < engines.length);
    writeFileSync(OUT_PATH, JSON.stringify(lastRecord.record, null, 1) + "\n");
  }
  if (!lastRecord.checksumsAllEqual) {
    throw new Error("checksum mismatch between the scalar and lane arms — see the record rows");
  }
  rmSync(dir, { recursive: true, force: true });
  console.log(`record written to ${OUT_PATH}`);
  for (const [fn, rec] of Object.entries(lastRecord.record.functions)) {
    for (const [engine, r] of Object.entries(rec)) {
      if (r.atNoiseFloor !== undefined) {
        console.log(
          r.atNoiseFloor
            ? `${fn} @ ${engine}: lane <= ${r.noiseFloorUpperBoundNsPerElement} ns/elem (noise floor), scalar ${r.scalarNsPerElement}`
            : `${fn} @ ${engine}: lane ${r.laneNsPerElement} ns/elem, scalar ${r.scalarNsPerElement}, ratio ${r.laneVsScalar}`,
        );
      } else if (r.nsPerElement !== null) {
        console.log(`${fn} JS arm: ${r.nsPerElement} ns/elem`);
      }
    }
  }
}

await main();
