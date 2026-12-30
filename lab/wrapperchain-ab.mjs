#!/usr/bin/env node
/**
 * The wrapper-chain cures' A/B runner — the inline lane's interleaved
 * judgment of the borrowed region binding and the re-measured body budget
 * against the tree they land on.
 *
 *   node lab/wrapperchain-ab.mjs --rows "numeric.add-f32,bytes.copyInto-byte" \
 *     --old-compiler /tmp/wc-master-era/packages/compiler \
 *     --out lab/results/wrapperchain-cure.json
 *
 * One invocation = one load window. For every census row the --rows
 * substrings name, the SAME harness drivers, arms and rep counts (read
 * from the committed census record) compile under TWO compilers in one
 * process — the --old-compiler tree's dist (the pre-lane pipeline: the
 * moved-argument dup/release chain intact, the 30-instruction gate
 * re-measuring eligibility per fixpoint iteration) and this tree's dist
 * (the cures) — the same interleaved rotated rounds and the min
 * estimator the census method spells:
 *
 *   old-kernels / on-kernels — the row's lib driver under each compiler
 *                 (the census's Scalar face: the features:[] build, where
 *                 the wrapper chain is the measured cost),
 *   old-plain / on-plain — the in-driver plain twin under each compiler,
 *   js — the hand-written TypedArray arm riding the same V8 rounds.
 *
 * The wasmtime leg (when not --skip-wasmtime) rides the census's clocked
 * protocol at the default build: one spawned wasmtime per arm per round,
 * rotated, min of rounds, the module's own ms reading.
 *
 * The exactness law is the whole system's: every arm of a row prints the
 * same checksum integer and every arm reads zero live objects at exit. A
 * divergence is a bug, never a rounding story. One calibration reading
 * rides before each round; a burst only ever inflates a wall, so the min
 * estimator stays the claim and every verdict the record carries is a
 * ratio.
 *
 * Everything runs under the memory-bounded runner (the repo's law):
 *   python3 tools/memwatch.py run --process-mib 8192 --tree-mib 12288 \
 *     --timeout <seconds> -- node lab/wrapperchain-ab.mjs ...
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
  process.stderr.write("wrapperchain-ab: --rows, --old-compiler and --out are required\n");
  process.exit(1);
}

const census = JSON.parse(readFileSync(args.values.census, "utf8"));

const newCompilerMod = await import(
  new URL("../packages/compiler/dist/src/index.js", import.meta.url).href
);
const oldCompilerMod = await import(
  new URL(`${OLD_ROOT}/dist/src/index.js`, `file://${REPO}/`).href
);
const calibrationMod = await import("../packages/compiler/dist/src/calibration.js");
const calibrationReading = calibrationMod.calibrationReading;

const rowId = (r) => `${r.module}.${r.op}-${r.dtype}`;
const matched = ROWS.filter((r) => NEEDLES.some((s) => rowId(r).includes(s)));
if (!matched.length) {
  process.stderr.write(`wrapperchain-ab: no census row matches ${args.values.rows}\n`);
  process.exit(1);
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();

function compileWith(compilerMod, source, name, build) {
  const project = compilerMod.compileProject(source, {
    path: `/wrapperchain-ab/${name}.rho`,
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

/** The census's clocked driver spelling (the wasmtime leg's own source). */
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

async function takeRow(row, shape) {
  const cfg = { name: rowId(row), ...shape };
  const entry = census.rows[rowId(row)]?.sizes?.[shape.sizeKey];
  const reps = entry?.reps ?? 400;
  cfg.reps = reps;
  const fill = (src) => src.replace(/\$\{(\w+)\}/g, (w, k) => (cfg[k] !== undefined ? String(cfg[k]) : w));
  const armsSpec = armSources(row, shape, "");
  const libSrc = fill(armsSpec.libSource);
  const plainSrc = fill(armsSpec.plainSource);
  const scalarBuild = armsSpec.scalarArm.rho.build;

  const insts = {
    "old-kernels": await instantiateArmV8(compileWith(oldCompilerMod, libSrc, `${rowId(row)}-old-kernels`, scalarBuild)),
    "on-kernels": await instantiateArmV8(compileWith(newCompilerMod, libSrc, `${rowId(row)}-on-kernels`, scalarBuild)),
    "old-plain": await instantiateArmV8(compileWith(oldCompilerMod, plainSrc, `${rowId(row)}-old-plain`, undefined)),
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
    const ck = line.split(" ")[0];
    if (checksum === null) checksum = ck;
    if (ck !== checksum) {
      throw new Error(
        `${rowId(row)}/${name}: the arms disagree — ${JSON.stringify(line)} vs ${checksum} (a divergence is a bug, not a rounding story)`,
      );
    }
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${rowId(row)}/${name}: ${live} live objects after the run`);
  }

  const names = Object.keys(insts);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  if (jsFn) mins.js = Infinity;
  const rounds = [];
  const calibrationRatios = [];
  for (let round = 0; round < ROUNDS; round++) {
    const cal = calibrationReading();
    calibrationRatios.push(cal.ratio);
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
    rounds.push({ ms });
  }

  const out = {
    reps,
    checksum,
    v8: {
      minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
      healthyRounds: ROUNDS,
      attempts: ROUNDS,
      calibrationRatios,
      rounds,
    },
  };

  if (wasmtimeBin) {
    const cfgWt = { ...shape };
    const repsWt = entry?.repsWasmtime ?? entry?.reps ?? 16000;
    cfgWt.reps = repsWt;
    const spell = (passBody) =>
      clockedSource({
        imports: row.driver.imports,
        helper: row.driver.helper,
        init: row.driver.init,
        passBody,
        sumLines: row.driver.sum(shape),
      }).replace(/\$\{(\w+)\}/g, (w, k) => (cfgWt[k] !== undefined ? String(cfgWt[k]) : w));
    const wtSrc = spell(row.driver.libPass(shape));
    const wtMins = { "old-kernels": Infinity, "on-kernels": Infinity };
    const wtRounds = [];
    let wtChecksum = null;
    for (let round = 0; round < WT_ROUNDS; round++) {
      const rot = round % 2;
      const rotated = rot === 0 ? ["old-kernels", "on-kernels"] : ["on-kernels", "old-kernels"];
      const ms = {};
      for (const n of rotated) {
        const wasm = compileWith(n === "old-kernels" ? oldCompilerMod : newCompilerMod, wtSrc, `${rowId(row)}-wt-${n}`, undefined);
        const r = runClockedWasmtime(["wasmtime", "run"], wasm, `${rowId(row)}-wt-${n}`);
        if (wtChecksum === null) wtChecksum = `ck=${r.ck}`;
        if (`ck=${r.ck}` !== wtChecksum) {
          throw new Error(`${rowId(row)}/${n}: the clocked arms disagree — ck=${r.ck} vs ${wtChecksum}`);
        }
        ms[n] = r.ms;
        wtMins[n] = Math.min(wtMins[n], r.ms);
      }
      wtRounds.push({ ms });
    }
    out.wasmtime = {
      reps: repsWt,
      checksum: wtChecksum,
      minMs: Object.fromEntries(Object.entries(wtMins).map(([k, v]) => [k, Number(v.toFixed(3))])),
      rounds: wtRounds,
    };
  }

  // The ratios, per state per engine: wrapper = lib/plain per tree — the
  // row's library arm (the census's Scalar face) against its in-driver
  // plain twin, the wrapper-chain law's own number; kernelsSpeedup = the
  // pre-lane tree's kernels wall over this tree's (the cure's own
  // speedup). The acceleration floor needs the default-build kernels arm
  // the census rows time it on; this A/B races the Scalar face only, so
  // no acceleration ratio rides the record.
  const v8 = out.v8.minMs;
  out.ratios = {
    wrapper_baseline: Number((v8["old-plain"] / v8["old-kernels"]).toFixed(4)),
    wrapper_cured: Number((v8["on-plain"] / v8["on-kernels"]).toFixed(4)),
    kernelsSpeedup_v8: Number((v8["old-kernels"] / v8["on-kernels"]).toFixed(4)),
    plainSpeedup_v8: Number((v8["old-plain"] / v8["on-plain"]).toFixed(4)),
  };
  if (out.wasmtime) {
    const wt = out.wasmtime.minMs;
    out.ratios.kernelsSpeedup_wasmtime = Number((wt["old-kernels"] / wt["on-kernels"]).toFixed(4));
  }
  return out;
}

const record = {
  schema: "rho-wrapperchain-ab/1",
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.hostname()} ${os.arch()} ${os.cpus()[0]?.model ?? ""} ${os.cpus().length} cores ${Math.round(os.totalmem() / 1073741824)} GiB`,
  loadAverageAtStart: os.loadavg().map((v) => Number(v.toFixed(2))).join(" "),
  baselines: {
    oldCompiler: OLD_ROOT,
    newCompiler: "this tree's packages/compiler/dist",
    oldFace: "the pre-lane pipeline at the lane's base (master 9b6185c0c): the moved-argument dup/release chain intact, INLINE_BODY_BUDGET 30 with the per-iteration eligibility re-measure, no borrowed region binding",
    newFace: "this lane: the borrowed region binding + the body budget at 40 with the eligibility frozen at pass entry",
    node: process.version,
    wasmtime: wasmtimeBin ? String(wasmtimeBin) : { present: false, reason: "--skip-wasmtime" },
  },
  method: {
    countingBasis:
      "one timed run = one main() call = the fixed init + reps passes + one checksum line (the numerics harness's law); the compile sides ride the census's rep counts read from the committed census record",
    interleaving:
      "every state's every arm rides the same rounds in one process, rotated per round; the JS twin rides them too; wasmtime arms rotate across clocked spawns (the module's own ms reading, the spawn never enters it)",
    exactness:
      "every arm of a row — both trees, both engines — prints the same checksum integer and reads zero live objects at exit; a divergence is a bug, never a rounding story",
    estimator:
      "min across rounds, one calibration reading before each round (a burst only ever inflates a wall); every verdict the record carries is a ratio",
  },
  shapes: {},
};

for (const row of matched) {
  if (census.rows[rowId(row)] === undefined) {
    process.stderr.write(`wrapperchain-ab: ${rowId(row)} rides no census record — skipped\n`);
    continue;
  }
  const sizes = census.rows[rowId(row)].sizes;
  const sizeKey = Object.keys(sizes)[0];
  const shape = { ...sizes[sizeKey].shape, sizeKey };
  process.stdout.write(`[${rowId(row)}] V8 arms...`);
  const rec = await takeRow(row, shape);
  process.stdout.write("\n");
  record.shapes[rowId(row)] = {
    question:
      "the wrapper chain the census's wrapper-chain gap names: the library call's own overhead (the shape checks, the boxed Result the *Into spelling answers, the moved-argument drop chain, a core call the inliner declined) against the in-driver plain loop of the same work",
    tax: "wrapper-chain",
    shapeKey: sizeKey,
    ...rec,
  };
  console.log(
    rowId(row),
    JSON.stringify({ v8: rec.v8.minMs, ...(rec.wasmtime ? { wt: rec.wasmtime.minMs } : {}), ratios: rec.ratios }),
  );
}

writeFileSync(args.values.out, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${args.values.out}`);
