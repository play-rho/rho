/**
 * The numerical cures' A/B runner — the lane's own interleaved judgment of
 * a library cure against the tree it lands on.
 *
 *   node lab/numcure-ab.mjs --rows "cmath.neg" --old /tmp/numcure-old \
 *     --out lab/results/numcure-cmath.json
 *   node lab/numcure-ab.mjs --rows "bytes.interleave,bytes.copy-byte" \
 *     --old /tmp/numcure-old --out lab/results/numcure-bytes.json
 *
 * One invocation = one load window. For every census row the --rows
 * substrings name, both library states ride the SAME harness drivers, the
 * SAME rep counts (read from the committed census record so every A/B
 * rides the row's own take), the same interleaved rotated rounds and the
 * min estimator the census method spells:
 *
 *   old-kernels — the row's lib driver compiled against the --old tree's
 *                 kernels sources (the redirecting resolver answers every
 *                 candidate under the package's src root from the old
 *                 tree; everything else resolves to disk),
 *   old-scalar  — the same driver at features:[] against the old tree,
 *   new-kernels / new-scalar — the tree as it stands.
 *
 * The exactness law is the whole system's: every arm of a row — both
 * states, both builds — prints the same checksum integer, and every arm
 * reads zero live objects at exit. A divergence is a bug, never a rounding
 * story. One calibration reading rides before each round and names a burst
 * past the census's own factor; a burst only ever inflates a wall, so the
 * min estimator stays the claim and the calibration names the window's
 * weather.
 *
 * The wasmtime leg (when not --skip-wasmtime) rides the census's clocked
 * protocol: one spawned wasmtime per arm per round, rotated, min of
 * rounds, the module's own ms reading.
 *
 * The record: the per-row per-state arm walls and the ratio form the
 * floors read (acceleration = scalar/kernels; memoryBound = kernels over
 * the copy row's kernels arm when the run includes it), before and after.
 *
 * Everything runs under the memory-bounded runner (the repo's law):
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout <seconds> -- node lab/numcure-ab.mjs ...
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
import { resolveCandidate } from "../tools/import-resolver.mjs";

const compilerMod = await import(
  new URL("../packages/compiler/dist/src/index.js", import.meta.url).href
);
const compiler = compilerMod;
const calibrationMod = await import(
  new URL("../packages/compiler/dist/src/calibration.js", import.meta.url).href
);
const calibrationReading = calibrationMod.calibrationReading;

const args = parseArgs({
  options: {
    rows: { type: "string", default: "" },
    old: { type: "string", default: "" },
    out: { type: "string", default: "" },
    rounds: { type: "string", default: "3" },
    "wt-rounds": { type: "string", default: "2" },
    "skip-wasmtime": { type: "boolean", default: false },
    census: { type: "string", default: join(REPO, "lab/results/numerics-census.json") },
  },
});

const ROUNDS = Number(args.values.rounds);
const WT_ROUNDS = Number(args.values["wt-rounds"]);
const OLD_ROOT = args.values.old;
const NEEDLES = args.values.rows.split(",").map((s) => s.trim()).filter(Boolean);
if (!NEEDLES.length || !OLD_ROOT || !args.values.out) {
  process.stderr.write("numcure-ab: --rows, --old and --out are required\n");
  process.exit(1);
}

const census = JSON.parse(readFileSync(args.values.census, "utf8"));

/** The libs' source roots the redirect swaps out of: every candidate
 * under a @rho-libs package the old tree carries reads from the old
 * tree, everything else answers on disk. */
const LIB_ROOTS = ["kernels", "ndarray"].map(
  (pkg) => join(REPO, `packages/rho-libs/${pkg}/src/`).split("\\").join("/"),
);

/** The old state's resolver: every candidate inside the redirected
 * package roots reads from the old tree, everything else answers on
 * disk. */
function oldStateResolve(candidate, importingFile) {
  const slashed = String(candidate).split("\\").join("/");
  for (let i = 0; i < LIB_ROOTS.length; i++) {
    const src = LIB_ROOTS[i];
    if (slashed.startsWith(src)) {
      const oldSrc = join(OLD_ROOT, `packages/rho-libs/${["kernels", "ndarray"][i]}/src/`).split("\\").join("/");
      const remappedImport = typeof importingFile === "string" && importingFile.startsWith(src)
        ? oldSrc + importingFile.slice(src.length)
        : importingFile;
      return resolveCandidate(oldSrc + slashed.slice(src.length), remappedImport);
    }
  }
  return repoResolve(candidate, importingFile);
}

const rowId = (r) => `${r.module}.${r.op}-${r.dtype}`;
const matched = ROWS.filter((r) => NEEDLES.some((s) => rowId(r).includes(s) || r.module.includes(s)));
if (!matched.length) {
  process.stderr.write(`numcure-ab: no census row matches ${args.values.rows}\n`);
  process.exit(1);
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();

// ------------------------------------------------------------------ //
// The shared compile pair: the tree's own state resolves through the
// harness's resolver, the old state through the redirect.
// ------------------------------------------------------------------ //

function compileWith(source, name, build, resolveFn) {
  const project = compiler.compileProject(source, {
    path: `/numcure/${name}.rho`,
    scopes: repoScopes,
    resolve: resolveFn,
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
// The V8 leg: four arms per row in one process, interleaved rotated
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
    "old-kernels": await instantiateArmV8(compileWith(libSrc, `${rowId(row)}-old-kernels`, libBuild, oldStateResolve)),
    "new-kernels": await instantiateArmV8(compileWith(libSrc, `${rowId(row)}-new-kernels`, libBuild, repoResolve)),
    "old-scalar": await instantiateArmV8(compileWith(libSrc, `${rowId(row)}-old-scalar`, scalarBuild, oldStateResolve)),
    "new-scalar": await instantiateArmV8(compileWith(libSrc, `${rowId(row)}-new-scalar`, scalarBuild, repoResolve)),
    // The plain twin does not touch the kernels package (the in-driver
    // loop), so one spelling serves both states. The JS arm rides the
    // same rounds below (its checksum joins the law before timing).
    "plain": await instantiateArmV8(compileWith(plainSrc, `${rowId(row)}-plain`, undefined, repoResolve)),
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
// The wasmtime leg: the census's clocked protocol per state per build.
//
// The clock seam here spells the census's own WASI monotonic reading with
// ONE correction: the census's clockedDriverSource assembles the 64-bit
// timestamp as `high * 2^32 + (low as i64)` — the `as i64` SIGN-extends
// the low word, so every arm whose clocked run crosses 2^31 ns (2.147 s
// of process time) assembles a NEGATIVE timestamp and prints a negative
// ms (the census's magnitude and packInto scalar arms all read negative —
// measured: the raw words land high=0, low=2170316792, assembled
// -2124650504). The mask below zero-extends the low word; the reading is
// the census protocol's own, corrected. The census re-take needs the same
// one-line cure in lab/numerics/harness.mjs (read-only for this lane).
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
    "old-kernels": { wasm: compileWith(libSrc, `${rowId(row)}-wt-old-kernels`, undefined, oldStateResolve) },
    "new-kernels": { wasm: compileWith(libSrc, `${rowId(row)}-wt-new-kernels`, undefined, repoResolve) },
    "old-scalar": { wasm: compileWith(libSrc, `${rowId(row)}-wt-old-scalar`, { features: [] }, oldStateResolve) },
    "new-scalar": { wasm: compileWith(libSrc, `${rowId(row)}-wt-new-scalar`, { features: [] }, repoResolve) },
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
  record: "numcure-ab",
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.hostname()} ${os.arch()} ${os.cpus()[0]?.model ?? ""} ${os.cpus().length} cores`,
  loadAverageAtStart: os.loadavg().map((v) => Number(v.toFixed(2))).join(" "),
  baselines: {
    compiler: `${compiler.name ?? "@play-rho/compiler"} ${compiler.version ?? "workspace"}`,
    wasmtime: wasmtimeBin
      ? { version: wasmtimeBin, flags: "wasmtime run (the census's clocked protocol)" }
      : { present: false, reason: "--skip-wasmtime" },
  },
  method:
    "lab/numcure-ab.mjs — the library cures' A/B: both kernels states (the --old tree beside the tree as it stands) ride the census's own row drivers, arms, rep counts (from the committed census record), interleaved rotated rounds and min estimator in one load window; every arm's checksum must agree with every other and every arm reads zero live objects; one calibration reading rides before each round (the census's own kernel, the burst named, the min estimator the claim)",
  oldTree: OLD_ROOT,
  rows: {},
};

for (const row of matched) {
  const bulkShape = Object.entries(census.rows[rowId(row)].sizes).find(([, e]) => e.bulk);
  if (!bulkShape) {
    process.stderr.write(`numcure-ab: ${rowId(row)} carries no bulk shape — skipped\n`);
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
// scalar/kernels (higher is better); memoryBound = kernels over the copy
// row's kernels arm at the same size and engine (lower is better, bar
// 1.5) — the copy row named beside in --rows so the reference rides the
// same window.
const copyOf = (engine, mod, dtype, sizeKey) => {
  const refRow = record.rows[`${mod}.copy-${dtype}`] ?? record.rows[`${mod}.copyInto-${dtype}`];
  if (!refRow) return undefined;
  return engine === "v8" ? refRow.v8?.minMs?.["new-kernels"] : refRow.wasmtime?.minMs?.["new-kernels"];
};
const copyOfOld = (engine, mod, dtype, sizeKey) => {
  const refRow = record.rows[`${mod}.copy-${dtype}`] ?? record.rows[`${mod}.copyInto-${dtype}`];
  if (!refRow) return undefined;
  return engine === "v8" ? refRow.v8?.minMs?.["old-kernels"] : refRow.wasmtime?.minMs?.["old-kernels"];
};
for (const row of matched) {
  const rec = record.rows[rowId(row)];
  if (!rec) continue;
  const floors = row.floors ?? [];
  const [mod, rest] = [row.module, row.dtype];
  const sizeKey = rec.shape;
  const ratios = {};
  for (const engine of wasmtimeBin ? ["v8", "wasmtime"] : ["v8"]) {
    const ms = engine === "v8" ? rec.v8.minMs : rec.wasmtime.minMs;
    if (floors.includes("acceleration") || floors.includes("parity")) {
      ratios[engine] = {
        acceleration_old: Number((ms["old-scalar"] / ms["old-kernels"]).toFixed(4)),
        acceleration_new: Number((ms["new-scalar"] / ms["new-kernels"]).toFixed(4)),
        kernelsSpeedup: Number((ms["old-kernels"] / ms["new-kernels"]).toFixed(4)),
        scalarSpeedup: Number((ms["old-scalar"] / ms["new-scalar"]).toFixed(4)),
      };
      if (engine === "v8" && floors.includes("parity") && ms.js !== undefined) {
        ratios[engine].parity_old = Number((ms["old-scalar"] / ms.js).toFixed(4));
        ratios[engine].parity_new = Number((ms["new-scalar"] / ms.js).toFixed(4));
        ratios[engine].wrapper_old = Number((ms["old-scalar"] / ms.plain).toFixed(4));
        ratios[engine].wrapper_new = Number((ms["new-scalar"] / ms.plain).toFixed(4));
      }
    }
    if (floors.includes("memoryBound")) {
      const copyNew = copyOf(engine, mod, rest, sizeKey);
      const copyOld = copyOfOld(engine, mod, rest, sizeKey);
      ratios[engine] = {
        ...ratios[engine],
        ...(copyNew !== undefined
          ? {
              memoryBound_old: Number((ms["old-kernels"] / copyOld).toFixed(4)),
              memoryBound_new: Number((ms["new-kernels"] / copyNew).toFixed(4)),
            }
          : {}),
      };
    }
  }
  rec.ratios = ratios;
}

writeFileSync(args.values.out, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${args.values.out}`);
