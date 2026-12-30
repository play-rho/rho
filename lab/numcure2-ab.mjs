#!/usr/bin/env node
/**
 * The compiler-side cures' A/B runner — the numcure lane's interleaved
 * judgment of a bounds/RC pass lever against the tree it lands on.
 *
 *   node lab/numcure2-ab.mjs --rows "gemm.matmul" \
 *     --old-compiler /tmp/bce-oldtree --out lab/results/numcure-compound-bounds.json
 *
 * One invocation = one load window. For every census row the --rows
 * substrings name, the SAME harness drivers, arms and rep counts (read
 * from the committed census record) compile under TWO compilers in one
 * process — the --old-compiler tree's dist (the pre-cure pipeline) and
 * this tree's dist (the cure) — the same interleaved rotated rounds and
 * the min estimator the census method spells:
 *
 *   off-kernels / off-scalar — the row's lib driver under the OLD
 *                 compiler, default build and features:[] ,
 *   on-kernels / on-scalar — the same under this tree's compiler,
 *   off-plain / on-plain — the in-driver plain twin under each compiler
 *                 (its own bytes move under a bounds cure, so the wrapper
 *                 ratio rides the matching pair),
 *   js — the hand-written TypedArray arm riding the same V8 rounds.
 *
 * The exactness law is the whole system's: every arm of a row prints the
 * same checksum integer and every arm reads zero live objects at exit. A
 * divergence is a bug, never a rounding story. One calibration reading
 * rides before each round; a burst only ever inflates a wall, so the min
 * estimator stays the claim.
 *
 * The wasmtime leg (when not --skip-wasmtime) rides the census's clocked
 * protocol: one spawned wasmtime per arm per round, rotated, min of
 * rounds, the module's own ms reading.
 *
 * The record: the per-row per-state arm walls and the ratio form the
 * floors read (acceleration = scalar/kernels, parity = scalar/js,
 * wrapper = scalar/plain), before and after.
 *
 * Everything runs under the memory-bounded runner (the repo's law):
 *   python3 tools/memwatch.py run --process-mib 8192 --tree-mib 12288 \
 *     --timeout <seconds> -- node lab/numcure2-ab.mjs ...
 */

import os from "node:os";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { ROWS } from "./numerics/table.mjs";
import {
  armSources,
  instantiateArmV8,
  runClockedWasmtime,
  detectWasmtime,
  repoResolve,
  repoScopes,
  REPO,
} from "./numerics/harness.mjs";

const args = parseArgs({
  options: {
    rows: { type: "string", default: "" },
    "old-compiler": { type: "string", default: "" },
    out: { type: "string", default: "" },
    rounds: { type: "string", default: "3" },
    "wt-rounds": { type: "string", default: "2" },
    "skip-wasmtime": { type: "boolean", default: false },
    census: { type: "string", default: join(REPO, "lab/results/numerics-census.json") },
  },
});

const ROUNDS = Number(args.values.rounds);
const WT_ROUNDS = Number(args.values["wt-rounds"]);
const OLD_ROOT = args.values["old-compiler"];
const NEEDLES = args.values.rows.split(",").map((s) => s.trim()).filter(Boolean);
if (!NEEDLES.length || !OLD_ROOT || !args.values.out) {
  process.stderr.write("numcure2-ab: --rows, --old-compiler and --out are required\n");
  process.exit(1);
}

const census = JSON.parse(readFileSync(args.values.census, "utf8"));

const newCompilerMod = await import(
  new URL("../packages/compiler/dist/src/index.js", import.meta.url).href
);
const oldCompilerMod = await import(
  new URL(`${OLD_ROOT}/packages/compiler/dist/src/index.js`, `file://${REPO}/`).href
);
const calibrationMod = await import(
  new URL("../packages/compiler/dist/src/calibration.js", import.meta.url).href
);
const calibrationReading = calibrationMod.calibrationReading;

const rowId = (r) => `${r.module}.${r.op}-${r.dtype}`;
const matched = ROWS.filter((r) => NEEDLES.some((s) => rowId(r).includes(s) || r.module.includes(s)));
if (!matched.length) {
  process.stderr.write(`numcure2-ab: no census row matches ${args.values.rows}\n`);
  process.exit(1);
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();

function compileWith(compilerMod, source, name, build) {
  const project = compilerMod.compileProject(source, {
    path: `/numcure2/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

// ------------------------------------------------------------------ //
// The V8 leg: seven arms per row in one process, interleaved rotated
// rounds, min of rounds, the checksum and leak laws over every arm.
// ------------------------------------------------------------------ //

async function takeRowV8(row, shape) {
  const cfg = { name: rowId(row), ...shape };
  const reps = census.rows[rowId(row)]?.sizes?.[shape.sizeKey]?.reps ?? 400;
  cfg.reps = reps;
  const fill = (src) => src.replace(/\$\{(\w+)\}/g, (w, k) => (cfg[k] !== undefined ? String(cfg[k]) : w));
  const armsSpec = armSources(row, shape, "");
  const libSrc = fill(armsSpec.libSource);
  const plainSrc = fill(armsSpec.plainSource);
  const libBuild = armsSpec.kernelsArm.rho.build;
  const scalarBuild = armsSpec.scalarArm.rho.build;

  const insts = {
    "off-kernels": await instantiateArmV8(compileWith(oldCompilerMod, libSrc, `${rowId(row)}-off-kernels`, libBuild)),
    "on-kernels": await instantiateArmV8(compileWith(newCompilerMod, libSrc, `${rowId(row)}-on-kernels`, libBuild)),
    "off-scalar": await instantiateArmV8(compileWith(oldCompilerMod, libSrc, `${rowId(row)}-off-scalar`, scalarBuild)),
    "on-scalar": await instantiateArmV8(compileWith(newCompilerMod, libSrc, `${rowId(row)}-on-scalar`, scalarBuild)),
    "off-plain": await instantiateArmV8(compileWith(oldCompilerMod, plainSrc, `${rowId(row)}-off-plain`, undefined)),
    "on-plain": await instantiateArmV8(compileWith(newCompilerMod, plainSrc, `${rowId(row)}-on-plain`, undefined)),
  };

  let checksum = null;
  let jsFn = null;
  if (row.jsRun !== undefined) {
    const first = row.jsRun(cfg)(reps);
    jsFn = () => row.jsRun(cfg)(reps).ms;
    checksum = `ck=${first.ck}`;
  }
  for (const [name, inst] of Object.entries(insts)) {
    inst.run();
    const line = inst.lastLine();
    if (checksum === null) checksum = line;
    if (line !== checksum) {
      throw new Error(
        `${rowId(row)}/${name}: the arms disagree — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
      );
    }
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${rowId(row)}/${name}: ${live} live objects after the run`);
  }

  const names = Object.keys(insts);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  if (jsFn) mins.js = Infinity;
  const rounds = [];
  for (let round = 0; round < ROUNDS; round++) {
    const cal = calibrationReading();
    const rot = round % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) {
      ms[n] = insts[n].run();
      mins[n] = Math.min(mins[n], ms[n]);
    }
    if (jsFn) {
      const js = jsFn();
      ms.js = js;
      mins.js = Math.min(mins.js, js);
    }
    rounds.push({ ms, calibration: { ratio: cal.ratio, verdict: cal.verdict } });
  }
  return {
    reps,
    checksum,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    rounds,
  };
}

// ------------------------------------------------------------------ //
// The wasmtime leg: the census's clocked protocol per compiler state per
// build (the clocked driver's low-word mask rides lab/numcure-ab.mjs's
// corrected spelling).
// ------------------------------------------------------------------ //

function clockedSource({ imports, helper, init, passBody, sumLines }) {
  const lines = [];
  if (helper) lines.push(helper, "");
  for (const i of imports ?? []) lines.push(i);
  if ((imports ?? []).length) lines.push("");
  lines.push(`extern "wasi_snapshot_preview1" fn clock_time_get(clock_id: i32, precision: i64, time_ptr: i32) -> i32;`);
  lines.push(`import "core/raw";`, "");
  lines.push(`fn wasiMonotonicNsInto(mut ts: Bytes) -> i64 {`);
  lines.push(`  let err = clock_time_get(1, 1, raw.bytesPtr(ts));`);
  lines.push(`  if err != 0 {`);
  lines.push(`    return 0;`);
  lines.push(`  }`);
  lines.push(`  (raw.load32(raw.bytesPtr(ts) + 4) as i64) * 1024 * 1024 * 4096 + ((raw.load32(raw.bytesPtr(ts)) as i64) & 4294967295)`);
  lines.push(`}`, "");
  lines.push(`fn main() -> i32 {`);
  for (const l of init ?? []) lines.push(`  ${l}`);
  lines.push(`  let mut ts = Bytes.new(16);`);
  lines.push(`  let t0 = wasiMonotonicNsInto(ts);`);
  lines.push(`  let mut r = 0;`);
  lines.push(`  while r < \${reps} {`);
  for (const l of passBody) lines.push(`    ${l}`);
  lines.push(`    r += 1;`);
  lines.push(`  }`);
  lines.push(`  let t1 = wasiMonotonicNsInto(ts);`);
  lines.push(`  let ms = (t1 - t0) as f64 / 1000000.0;`);
  lines.push(`  let mut ck: i64 = 0;`);
  for (const l of sumLines ?? []) lines.push(`  ${l}`);
  lines.push(`  println("ms=\${ms} ck=\${ck}");`);
  lines.push(`  0`);
  lines.push(`}`, "");
  return lines.join("\n");
}

function takeRowWasmtime(row, shape) {
  const cfgWt = { ...shape };
  const entry = census.rows[rowId(row)]?.sizes?.[shape.sizeKey];
  const reps = entry?.repsWasmtime ?? entry?.reps ?? 16000;
  cfgWt.reps = reps;
  const spell = (passBody) =>
    clockedSource({
      imports: row.driver.imports,
      helper: row.driver.helper,
      init: row.driver.init,
      passBody,
      sumLines: row.driver.sum(shape),
    }).replace(/\$\{(\w+)\}/g, (w, k) => (cfgWt[k] !== undefined ? String(cfgWt[k]) : w));

  const libSrc = spell(row.driver.libPass(shape));
  const prepared = {
    "off-kernels": { wasm: compileWith(oldCompilerMod, libSrc, `${rowId(row)}-wt-off-kernels`, undefined) },
    "on-kernels": { wasm: compileWith(newCompilerMod, libSrc, `${rowId(row)}-wt-on-kernels`, undefined) },
    "off-scalar": { wasm: compileWith(oldCompilerMod, libSrc, `${rowId(row)}-wt-off-scalar`, { features: [] }) },
    "on-scalar": { wasm: compileWith(newCompilerMod, libSrc, `${rowId(row)}-wt-on-scalar`, { features: [] }) },
  };

  const names = Object.keys(prepared);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const rounds = [];
  let checksum = null;
  for (let round = 0; round < WT_ROUNDS; round++) {
    const rot = round % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) {
      const out = runClockedWasmtime(["wasmtime", "run"], prepared[n].wasm, `${rowId(row)}-${n}`);
      ms[n] = out.ms;
      if (checksum === null) checksum = `ck=${out.ck}`;
      if (`ck=${out.ck}` !== checksum) {
        throw new Error(`${rowId(row)}/${n}: the clocked arms disagree — ck=${out.ck} vs ${checksum}`);
      }
      mins[n] = Math.min(mins[n], out.ms);
    }
    rounds.push({ ms });
  }
  return {
    reps,
    checksum,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(3))])),
    rounds,
  };
}

// ------------------------------------------------------------------ //
// The record.
// ------------------------------------------------------------------ //

const record = {
  schema: "rho-numcure/1",
  record: "numcure2-ab",
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.hostname()} ${os.arch()} ${os.cpus()[0]?.model ?? ""} ${os.cpus().length} cores`,
  loadAverageAtStart: os.loadavg().map((v) => Number(v.toFixed(2))).join(" "),
  baselines: {
    oldCompiler: OLD_ROOT,
    newCompiler: "this tree's packages/compiler/dist",
    wasmtime: wasmtimeBin
      ? { version: wasmtimeBin, flags: "wasmtime run (the census's clocked protocol)" }
      : { present: false, reason: "--skip-wasmtime" },
  },
  method:
    "lab/numcure2-ab.mjs — the compiler cures' A/B: the same census row drivers, arms, rep counts (from the committed census record) and interleaved rotated rounds ride TWO compilers in one load window (the --old-compiler tree's dist beside this tree's dist), min estimator, the checksum and leak laws over every arm; one calibration reading rides before each round (the burst named, the min estimator the claim)",
  oldTree: OLD_ROOT,
  rows: {},
};

for (const row of matched) {
  if (census.rows[rowId(row)] === undefined) {
    process.stderr.write(`numcure2-ab: ${rowId(row)} rides no census record — skipped\n`);
    continue;
  }
  const bulkShape = Object.entries(census.rows[rowId(row)].sizes).find(([, e]) => e.bulk);
  if (!bulkShape) {
    process.stderr.write(`numcure2-ab: ${rowId(row)} carries no bulk shape — skipped\n`);
    continue;
  }
  const shape = { ...bulkShape[1].shape, sizeKey: bulkShape[0] };
  process.stdout.write(`[${rowId(row)}] V8 arms...`);
  const v8 = await takeRowV8(row, shape);
  let wt;
  if (wasmtimeBin) {
    process.stdout.write(` wasmtime arms...`);
    wt = takeRowWasmtime(row, shape);
  }
  process.stdout.write("\n");
  record.rows[rowId(row)] = { shape: bulkShape[0], v8, ...(wt ? { wasmtime: wt } : {}) };
  console.log(
    rowId(row),
    JSON.stringify({ v8: v8.minMs, ...(wt ? { wt: wt.minMs } : {}) }),
  );
}

// The floors' ratio form, per state, per engine: acceleration =
// scalar/kernels (higher is better); parity = scalar/js (lower is better,
// bar 1.10); wrapper = scalar/plain.
for (const row of matched) {
  const rec = record.rows[rowId(row)];
  if (!rec) continue;
  const sizeKey = rec.shape;
  const ratios = {};
  for (const engine of wasmtimeBin ? ["v8", "wasmtime"] : ["v8"]) {
    const ms = engine === "v8" ? rec.v8.minMs : rec.wasmtime.minMs;
    const r = {
      acceleration_off: Number((ms["off-scalar"] / ms["off-kernels"]).toFixed(4)),
      acceleration_on: Number((ms["on-scalar"] / ms["on-kernels"]).toFixed(4)),
      kernelsSpeedup: Number((ms["off-kernels"] / ms["on-kernels"]).toFixed(4)),
      scalarSpeedup: Number((ms["off-scalar"] / ms["on-scalar"]).toFixed(4)),
    };
    if (engine === "v8") {
      if (ms.js !== undefined) {
        r.parity_off = Number((ms["off-scalar"] / ms.js).toFixed(4));
        r.parity_on = Number((ms["on-scalar"] / ms.js).toFixed(4));
      }
      if (ms["off-plain"] !== undefined) {
        r.wrapper_off = Number((ms["off-scalar"] / ms["off-plain"]).toFixed(4));
        r.wrapper_on = Number((ms["on-scalar"] / ms["on-plain"]).toFixed(4));
      }
    }
    ratios[engine] = r;
  }
  rec.ratios = ratios;
  rec.sizeKeyNamed = sizeKey;
}

writeFileSync(args.values.out, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${args.values.out}`);
