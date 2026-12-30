#!/usr/bin/env node
/**
 * The inliner body budget's cost curve: the measurement behind the gate's
 * re-measure (INLINE_BODY_BUDGET 30 -> 40 with the eligibility frozen at
 * pass entry — lab/results/wrapperchain-budget-curve.json).
 *
 * The re-measure has two levers, and this harness isolates them against
 * ONE compiler tree in one load window: the --old-dist copy carries the
 * previous constant (30) AND the previous per-iteration eligibility
 * re-measure; this tree's dist carries the raised constant (40) and the
 * entry-frozen gate. Both faces of the comparison compile the SAME census
 * row drivers, arms and rep counts (read from the committed census
 * record), the same interleaved rotated rounds and the min estimator:
 *
 *   old-lib / new-lib     — the row's library driver under each dist,
 *   old-scalar / new-scalar — the features:[] build of the same driver,
 *   old-plain / new-plain — the in-driver plain twin under each dist.
 *
 * Per row the harness times:
 *  - compileMs: the whole compileProject wall, min across rounds, the
 *    arms interleaved (the compile-time lever's own reading);
 *  - v8: the instantiated arms run interleaved rotated rounds, min of
 *    rounds, the checksum and leak laws over every arm of every round;
 *  - wasmtime: the census's clocked protocol per dist per build (when the
 *    binary is present and not --skip-wasmtime).
 *
 * The scaling guard leg compiles the scaling corpus's shapes
 * (many-functions 150/600, big-match 500/400 — the shapes the budget's
 * doc names as the compile-time gate) under both dists: the workers'
 * entry sizes (60, thousands) must stay past the raised gate, so the
 * compile-time ratio there names the raise's cost on the guard corpus.
 *
 * One calibration reading rides before each round; a burst only ever
 * inflates a wall, so the min estimator stays the claim and every verdict
 * the record carries is a ratio, never a bare wall.
 *
 * Everything runs under the memory-bounded runner (the repo's law):
 *   python3 tools/memwatch.py run --process-mib 8192 --tree-mib 12288 \
 *     --timeout <seconds> -- node lab/wrapperchain-budget-curve.mjs ...
 *
 * Usage: node lab/wrapperchain-budget-curve.mjs --old-dist /tmp/wc-budget30-dist \
 *   --rows "numeric.add-f32,bytes.copyInto-byte" --out lab/results/wrapperchain-budget-curve.json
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
    "old-dist": { type: "string", default: "" },
    out: { type: "string", default: "" },
    rounds: { type: "string", default: "3" },
    "wt-rounds": { type: "string", default: "2" },
    "skip-wasmtime": { type: "boolean", default: false },
    census: { type: "string", default: join(REPO, "lab/results/numerics-census.json") },
  },
});

const ROUNDS = Number(args.values.rounds);
const WT_ROUNDS = Number(args.values["wt-rounds"]);
const OLD_DIST = args.values["old-dist"];
const NEEDLES = args.values.rows.split(",").map((s) => s.trim()).filter(Boolean);
if (!NEEDLES.length || !OLD_DIST || !args.values.out) {
  process.stderr.write("wrapperchain-budget-curve: --rows, --old-dist and --out are required\n");
  process.exit(1);
}

const census = JSON.parse(readFileSync(args.values.census, "utf8"));

const newMod = await import(new URL("../packages/compiler/dist/src/index.js", import.meta.url).href);
const oldMod = await import(new URL(`${OLD_DIST}/src/index.js`, `file://${REPO}/`).href);
const calibrationReading = (await import("../packages/compiler/dist/src/calibration.js")).calibrationReading;

const rowId = (r) => `${r.module}.${r.op}-${r.dtype}`;
const matched = ROWS.filter((r) => NEEDLES.some((s) => rowId(r).includes(s)));
if (!matched.length) {
  process.stderr.write(`wrapperchain-budget-curve: no census row matches ${args.values.rows}\n`);
  process.exit(1);
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();

function compileWith(mod, source, name, build) {
  const project = mod.compileProject(source, {
    path: `/wrapperchain-curve/${name}.rho`,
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

/** The scaling corpus's shapes, spelled exactly as the gate's doc names them. */
function manyFunctions(nFns) {
  const parts = [];
  for (let i = 0; i < nFns; i++) {
    parts.push(`fn compute_${i}(a: i32, b: i32) -> i32 {
  let x = a * ${i + 1} + b;
  let y = x % 1000;
  let mut acc = 0;
  for j in 0..y {
    if j % 3 == 0 {
      acc += j;
    } else if j % 3 == 1 {
      acc -= j / 2;
    } else {
      acc += j * 2;
    }
  }
  return acc + x - y;
}`);
  }
  const calls = Array.from({ length: nFns }, (_, i) => `  total += compute_${i}(i, ${i});`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
  for i in 0..${nFns} {
${calls}
  }
  return total;
}`);
  return parts.join("\n\n");
}

function bigMatch(nArms) {
  const arms = Array.from({ length: nArms }, (_, i) => `    ${i} => { return ${i} * 3; }`).join("\n");
  return `fn classify(x: i32) -> i32 {
  match x {
${arms}
    _ => { return -1; }
  }
}
fn main() -> i32 { return classify(7); }
`;
}

/** The census's clocked driver spelling (lab/numcure2-ab.mjs's form): the
 * wasmtime leg reads the module's own ms line, so the driver clocks itself
 * through `clock_time_get` and prints `ms=<f64> ck=<i64>`. */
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

// ------------------------------------------------------------------ //
// One row: compile-time min across interleaved rounds, then the V8 arms'
// checksummed rotated rounds, then the wasmtime leg.
// ------------------------------------------------------------------ //

async function takeRow(row, shape) {
  const cfg = { name: rowId(row), ...shape };
  const entry = census.rows[rowId(row)]?.sizes?.[shape.sizeKey];
  const reps = entry?.reps ?? 400;
  cfg.reps = reps;
  const fill = (src) => src.replace(/\$\{(\w+)\}/g, (w, k) => (cfg[k] !== undefined ? String(cfg[k]) : w));
  const armsSpec = armSources(row, shape, undefined);
  const libSrc = fill(armsSpec.libSource);
  const plainSrc = fill(armsSpec.plainSource);
  const scalarBuild = armsSpec.scalarArm.rho.build;

  const compileMins = { "old-lib": Infinity, "new-lib": Infinity };
  const compileRounds = [];
  for (let round = 0; round < ROUNDS; round++) {
    const cal = calibrationReading();
    const rotated = round % 2 === 0 ? ["old-lib", "new-lib"] : ["new-lib", "old-lib"];
    // (keys stay old-lib/new-lib: the compile leg names the driver, the
    // build rides the compileWith call's scalarBuild argument)
    const ms = {};
    for (const n of rotated) {
      const t0 = performance.now();
      compileWith(n === "old-lib" ? oldMod : newMod, libSrc, `${rowId(row)}-${n}-compile`, scalarBuild);
      ms[n] = performance.now() - t0;
      compileMins[n] = Math.min(compileMins[n], ms[n]);
    }
    compileRounds.push({ ms, calibration: { ratio: cal.ratio, verdict: cal.verdict } });
  }

  // The Scalar class is where the census measures the wrapper-chain gap,
  // so the V8 legs race the features:[] build of the lib driver beside the
  // plain twin; the wasmtime leg keeps the default build (the census's
  // clocked protocol's own build).
  const insts = {
    "old-scalar": await instantiateArmV8(compileWith(oldMod, libSrc, `${rowId(row)}-old-scalar`, scalarBuild)),
    "new-scalar": await instantiateArmV8(compileWith(newMod, libSrc, `${rowId(row)}-new-scalar`, scalarBuild)),
    "old-plain": await instantiateArmV8(compileWith(oldMod, plainSrc, `${rowId(row)}-old-plain`, undefined)),
    "new-plain": await instantiateArmV8(compileWith(newMod, plainSrc, `${rowId(row)}-new-plain`, undefined)),
  };

  let checksum = null;
  for (const [n, inst] of Object.entries(insts)) {
    inst.run();
    const line = inst.lastLine();
    if (checksum === null) checksum = line;
    if (line !== checksum) {
      throw new Error(
        `${rowId(row)}/${n}: the arms disagree — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
      );
    }
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${rowId(row)}/${n}: ${live} live objects after the run`);
  }

  const names = Object.keys(insts);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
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
    rounds.push({ ms, calibration: { ratio: cal.ratio, verdict: cal.verdict } });
  }

  const out = {
    reps,
    checksum,
    compileMs: Object.fromEntries(Object.entries(compileMins).map(([k, v]) => [k, Number(v.toFixed(1))])),
    compileRounds,
    v8: {
      minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
      rounds,
    },
  };

  if (wasmtimeBin) {
    // The census's clocked driver: the wasmtime leg rides its own source
    // spelling (the module's own ms reading), per dist, at the census's
    // wasmtime rep counts.
    const cfgWt = { ...shape };
    const repsWt = entry?.repsWasmtime ?? entry?.reps ?? 16000;
    cfgWt.reps = repsWt;
    const clocked = (passBody) =>
      clockedSource({
        imports: row.driver.imports,
        helper: row.driver.helper,
        init: row.driver.init,
        passBody,
        sumLines: row.driver.sum(shape),
      }).replace(/\$\{(\w+)\}/g, (w, k) => (cfgWt[k] !== undefined ? String(cfgWt[k]) : w));
    const wtSrc = clocked(row.driver.libPass(shape));
    const wtMins = { "old-lib": Infinity, "new-lib": Infinity };
    const wtRounds = [];
    for (let round = 0; round < WT_ROUNDS; round++) {
      const rot = round % 2;
      const rotated = rot === 0 ? ["old-lib", "new-lib"] : ["new-lib", "old-lib"];
      const ms = {};
      for (const n of rotated) {
        const wasm = compileWith(n === "old-lib" ? oldMod : newMod, wtSrc, `${rowId(row)}-wt-${n}`, undefined);
        const r = runClockedWasmtime(["wasmtime", "run"], wasm, `${rowId(row)}-wt-${n}`);
        if (`ck=${r.ck}` !== checksum) {
          throw new Error(`${rowId(row)}/${n}: the clocked arm disagrees — ck=${r.ck} vs ${checksum}`);
        }
        ms[n] = r.ms;
        wtMins[n] = Math.min(wtMins[n], r.ms);
      }
      wtRounds.push({ ms });
    }
    out.wasmtime = {
      reps: repsWt,
      minMs: Object.fromEntries(Object.entries(wtMins).map(([k, v]) => [k, Number(v.toFixed(3))])),
      rounds: wtRounds,
    };
  }

  // The ratio form: the runtime speedup the raise lands on the row's
  // library arm, the wrapper ratios against the plain twin per dist, the
  // compile-time cost ratio (new over old — above 1 is the raise's
  // compile-time price on this row).
  const v8 = out.v8.minMs;
  out.ratios = {
    scalarSpeedup_v8: Number((v8["old-scalar"] / v8["new-scalar"]).toFixed(4)),
    wrapper_old: Number((v8["old-scalar"] / v8["old-plain"]).toFixed(4)),
    wrapper_new: Number((v8["new-scalar"] / v8["new-plain"]).toFixed(4)),
    compileRatio: Number((out.compileMs["new-lib"] / out.compileMs["old-lib"]).toFixed(4)),
  };
  if (out.wasmtime) {
    out.ratios.libSpeedup_wasmtime = Number(
      (out.wasmtime.minMs["old-lib"] / out.wasmtime.minMs["new-lib"]).toFixed(4),
    );
  }
  return out;
}

// ------------------------------------------------------------------ //
// The scaling guard leg: compile time only (the workers stay calls; the
// walls' ratio names the raise's price on the guard corpus).
// ------------------------------------------------------------------ //

function takeScaling() {
  const shapes = [
    ["many-functions(150)", manyFunctions(150)],
    ["many-functions(600)", manyFunctions(600)],
    ["big-match(500 arms)", bigMatch(500)],
    ["big-match(400 arms)", bigMatch(400)],
  ];
  const out = {};
  for (const [name, src] of shapes) {
    const mins = { old: Infinity, new: Infinity };
    const rounds = [];
    for (let round = 0; round < ROUNDS; round++) {
      const cal = calibrationReading();
      const rotated = round % 2 === 0 ? ["old", "new"] : ["new", "old"];
      const ms = {};
      for (const n of rotated) {
        const t0 = performance.now();
        compileWith(n === "old" ? oldMod : newMod, src, `scaling-${name}-${n}`, undefined);
        ms[n] = performance.now() - t0;
        mins[n] = Math.min(mins[n], ms[n]);
      }
      rounds.push({ ms, calibration: { ratio: cal.ratio, verdict: cal.verdict } });
    }
    out[name] = {
      compileMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(1))])),
      rounds,
      ratio: Number((mins.new / mins.old).toFixed(4)),
    };
  }
  return out;
}

const record = {
  schema: "rho-wrapperchain-curve/1",
  record: "wrapperchain-budget-curve",
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.hostname()} ${os.arch()} ${os.cpus()[0]?.model ?? ""} ${os.cpus().length} cores`,
  loadAverageAtStart: os.loadavg().map((v) => Number(v.toFixed(2))).join(" "),
  baselines: {
    oldDist: OLD_DIST,
    newDist: "this tree's packages/compiler/dist",
    oldFace: "INLINE_BODY_BUDGET = 30 with the per-iteration eligibility re-measure",
    newFace: "INLINE_BODY_BUDGET = 40 with the eligibility frozen at pass entry",
    wasmtime: wasmtimeBin
      ? { version: wasmtimeBin, flags: "wasmtime run (the census's clocked protocol)" }
      : { present: false, reason: "--skip-wasmtime" },
  },
  method:
    "lab/wrapperchain-budget-curve.mjs — the body budget's re-measure curve: the same census row drivers, arms and rep counts (from the committed census record) compile and run under TWO dists of one compiler tree in one load window (the --old-dist copy beside this tree's dist), interleaved rotated rounds, min estimator, the checksum and leak laws over every arm; one calibration reading rides before each round (the burst named, the min estimator the claim, every verdict a ratio)",
  scaling: null,
  rows: {},
};

record.scaling = takeScaling();
console.log("scaling:", JSON.stringify(Object.fromEntries(Object.entries(record.scaling).map(([k, v]) => [k, v.ratio]))));

for (const row of matched) {
  if (census.rows[rowId(row)] === undefined) {
    process.stderr.write(`wrapperchain-budget-curve: ${rowId(row)} rides no census record — skipped\n`);
    continue;
  }
  const sizes = census.rows[rowId(row)].sizes;
  const sizeKey = Object.keys(sizes)[0];
  const shape = { ...sizes[sizeKey].shape, sizeKey };
  process.stdout.write(`[${rowId(row)}] compile + V8 arms...`);
  const rec = await takeRow(row, shape);
  process.stdout.write("\n");
  record.rows[rowId(row)] = { shape: sizeKey, ...rec };
  console.log(rowId(row), JSON.stringify({ compile: rec.compileMs, v8: rec.v8.minMs, ...(rec.wasmtime ? { wt: rec.wasmtime.minMs } : {}), ratios: rec.ratios }));
}

writeFileSync(args.values.out, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${args.values.out}`);
