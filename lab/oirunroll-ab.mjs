/**
 * The optimizer migration step 6's A/B record: the OIR unrolls (the
 * counting-loop and LCG-recurrence judgments on the structured-SSA
 * form) against the legacy MIR unrolls on the examples whose loop
 * counts the two pipelines decide differently, plus the lab kernels as
 * standing controls.
 *
 *   node lab/oirunroll-ab.mjs --out lab/results/oirunroll-round1.json
 *   node lab/oirunroll-ab.mjs --out lab/results/oirunroll-round2.json --compare lab/results/oirunroll-round1.json
 *
 * Both engines compile the same source with `optPipeline` unset (legacy,
 * the default) and `"oir"`; the run legs time main() in process
 * (`rho run`'s engine path: fresh instantiate, one warmup call, then
 * timed calls) and the compile legs sample the full compile wall. The
 * rounds are INTERLEAVED — one round runs legacy then oir, the next the
 * same again — and each side's number is the MIN over the rounds, so a
 * slow lane behind one engine cannot bias the pair (the recipe's
 * no-absolute-wall law: only the per-program legacy/oir ratio is quoted,
 * never a wall). The external `wasmtime` engine adds a second judge per
 * module when it is on PATH, min of its own repeats.
 *
 * The firing census rides the record: per program, the while-node count
 * of the two pipelines' IR bodies (the unrolls are the passes that
 * remove or regroup while nodes; the hoist and strength steps leave
 * them in place), the wasm byte delta, and whether the bytes differ at
 * all (a program whose bytes agree ran the same code — the pass stood
 * down there, and the honest runtime ratio is 1.0).
 */

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { compile, compileProject, rhoClockImports } from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { diskResolver } from "../tools/import-resolver.mjs";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { findWasmtime } from "../tools/wasmparity.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The A/B set: the examples where the pipelines' while counts differ
 * (the unroll's judgment differs there — the firing evidence from the
 * while census over examples/), plus the lab kernels as controls. */
const PROGRAMS = [
  { label: "examples/bounds-and-unchecked.rho", file: join(ROOT, "examples", "bounds-and-unchecked.rho") },
  { label: "examples/collection-literals.rho", file: join(ROOT, "examples", "collection-literals.rho") },
  { label: "examples/function-overloads.rho", file: join(ROOT, "examples", "function-overloads.rho") },
  { label: "examples/primitive-methods.rho", file: join(ROOT, "examples", "primitive-methods.rho") },
  { label: "examples/sets-bytes-maps.rho", file: join(ROOT, "examples", "sets-bytes-maps.rho") },
  { label: "examples/simd-lanes.rho", file: join(ROOT, "examples", "simd-lanes.rho") },
  { label: "examples/slice-walks.rho", file: join(ROOT, "examples", "slice-walks.rho") },
  { label: "examples/slices.rho", file: join(ROOT, "examples", "slices.rho") },
  { label: "kernels/fir.rho", file: join(ROOT, "lab", "kernels", "fir.rho") },
  { label: "kernels/fnv.rho", file: join(ROOT, "lab", "kernels", "fnv.rho") },
];

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT = outIdx >= 0 ? args[outIdx + 1] : "lab/results/oirunroll-round1.json";
const cmpIdx = args.indexOf("--compare");
const COMPARE = cmpIdx >= 0 ? args[cmpIdx + 1] : undefined;
const roundsIdx = args.indexOf("--rounds");
const ROUNDS = roundsIdx >= 0 ? Number(args[roundsIdx + 1]) : 7;
const runRepsIdx = args.indexOf("--reps");
const RUN_REPS = runRepsIdx >= 0 ? Number(args[runRepsIdx + 1]) : 9;
const compileSamplesIdx = args.indexOf("--compile-samples");
const COMPILE_SAMPLES = compileSamplesIdx >= 0 ? Number(args[compileSamplesIdx + 1]) : 3;
const wasmtimeRepsIdx = args.indexOf("--wasmtime-reps");
const WASMTIME_REPS = wasmtimeRepsIdx >= 0 ? Number(args[wasmtimeRepsIdx + 1]) : 5;

const load = () => os.loadavg();

function compileModule(file, engine) {
  const source = readFileSync(file, "utf8");
  const r = compileProject(source, {
    path: file,
    scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(engine === "oir" ? { optPipeline: "oir" } : {}),
  });
  if (!r.result.ok) {
    throw new Error(`${file} (${engine}) failed to compile: ${r.result.diagnostics.map((d) => d.message).join("; ")}`);
  }
  return r.result.wasm;
}

/** The while-node count of one pipeline's compiled IR: the unrolls are
 * the passes that remove or regroup while nodes. */
function whileCensus(file, engine) {
  const source = readFileSync(file, "utf8");
  const r = compileProject(source, {
    path: file,
    scopes: [{ dir: dirname(file), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(engine === "oir" ? { optPipeline: "oir" } : {}),
  });
  if (!r.result.ok) return -1;
  let whiles = 0;
  const walk = (instrs) => {
    for (const instr of instrs) {
      if (instr.k === "while") {
        whiles++;
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "blockScope") walk(instr.body);
      else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body);
        walk(instr.fallback);
      }
    }
  };
  if (r.result.ir !== undefined) {
    for (const f of r.result.ir.funcs) walk(f.body);
  }
  return whiles;
}

/** One in-process run leg: instantiate fresh, warmup, then timed calls. */
async function runLeg(wasm) {
  let out = "";
  const host = wasiByteImports(
    (bytes) => {
      out += new TextDecoder().decode(bytes);
    },
    () => null,
  );
  const imports = { ...rhoClockImports(), ...host.imports };
  const { instance } = await WebAssembly.instantiate(wasm.slice(), imports);
  host.attach(instance);
  const main = instance.exports["main"];
  main(); // warmup
  const times = [];
  for (let i = 0; i < RUN_REPS; i++) {
    const t0 = process.hrtime.bigint();
    main();
    const t1 = process.hrtime.bigint();
    times.push(Number(t1 - t0) / 1e6);
  }
  const liveExport = instance.exports["__rho_live_objects"];
  const live = typeof liveExport === "function" ? liveExport() : undefined;
  const sorted = times.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? sorted[0];
  return { min: sorted[0], median, live, out };
}

/** One wasmtime leg: the module bytes through `wasmtime run`, min of N. */
function wasmtimeLegReps(wasm, bin) {
  const dir = mkdtempSync(join(tmpdir(), "rho-oirunroll-ab-"));
  const path = join(dir, "module.wasm");
  writeFileSync(path, wasm);
  try {
    const times = [];
    for (let i = 0; i < WASMTIME_REPS; i++) {
      const t0 = process.hrtime.bigint();
      const proc = spawnSync(bin, ["run", path], { stdio: ["ignore", "ignore", "ignore"] });
      const t1 = process.hrtime.bigint();
      if (proc.status === null || proc.error !== undefined) throw new Error(`wasmtime failed: ${proc.error?.message ?? "no status"}`);
      times.push(Number(t1 - t0) / 1e6);
    }
    const sorted = times.slice().sort((a, b) => a - b);
    return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function compileWall(file, engine) {
  const times = [];
  let wasm;
  for (let i = 0; i < COMPILE_SAMPLES; i++) {
    const t0 = process.hrtime.bigint();
    wasm = compileModule(file, engine);
    const t1 = process.hrtime.bigint();
    times.push(Number(t1 - t0) / 1e6);
  }
  const sorted = times.slice().sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], wasm };
}

const stats = (times) => {
  const sorted = times.slice().sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)] };
};

const record = {
  date: new Date().toISOString().slice(0, 10),
  what: "the OIR unrolls (the counting-loop and LCG judgments on the structured-SSA form) vs the legacy MIR unrolls, on the examples whose while counts the pipelines decide differently plus the kernels as controls",
  adr: "spec/internals/optimization-ir.md (decision 4, step 6)",
  runner: `node lab/oirunroll-ab.mjs --out ${OUT} [--compare <round1.json>]`,
  method: {
    rounds: ROUNDS,
    reps_per_leg: RUN_REPS,
    compile_samples: COMPILE_SAMPLES,
    wasmtime_reps: WASMTIME_REPS,
    in_process: "the rho run engine path: fresh instantiate, one warmup call, then timed main() calls; the per-round min feeds the cross-round min",
    interleaving: "each round runs legacy then oir back to back; every quoted number is the MIN over the rounds — a slow lane behind one engine cannot bias the pair",
    acceptance: "no absolute-wall claims: the per-program legacy/oir ratio and the round-to-round drift are the record; where the pass fires the runtime must not regress beyond the drift, where it stands down the bytes agree and the ratio is 1.0",
  },
  machine: {
    platform: `${os.platform()} ${os.arch()} ${os.release()}`,
    cpus: os.cpus().length,
    loadavg_start: load(),
    load_note:
      "Parallel dev lanes run on this box; the quiet-window bar is not assumed. The recipe's alternative holds: run the whole A/B twice separated in time, --compare the rounds, and quote a verdict only where the rounds agree.",
  },
  programs: [],
};

const wasmtime = findWasmtime();
if (wasmtime === undefined) {
  record.machine.wasmtime = "not found — the wasmtime leg is absent from this record";
} else {
  record.machine.wasmtime = spawnSync(wasmtime, ["--version"], { encoding: "utf8" }).stdout.trim();
}

for (const program of PROGRAMS) {
  const entry = { label: program.label, rounds: [] };
  const legacyRunMins = [];
  const oirRunMins = [];
  const legacyCompileMins = [];
  const oirCompileMins = [];
  let legacyWasm;
  let oirWasm;
  for (let round = 0; round < ROUNDS; round++) {
    const legacy = compileWall(program.file, "legacy");
    const oir = compileWall(program.file, "oir");
    legacyWasm = legacy.wasm;
    oirWasm = oir.wasm;
    legacyCompileMins.push(legacy.min);
    oirCompileMins.push(oir.min);
    const legacyRun = await runLeg(legacy.wasm);
    const oirRun = await runLeg(oir.wasm);
    if (legacyRun.out !== oirRun.out) {
      entry.stdoutDrift = true;
    }
    legacyRunMins.push(legacyRun.min);
    oirRunMins.push(oirRun.min);
    entry.rounds.push({
      round,
      legacy: { run_min: legacyRun.min, run_median: legacyRun.median, compile_min: legacy.min },
      oir: { run_min: oirRun.min, run_median: oirRun.median, compile_min: oir.min },
    });
  }
  const legacyRun = stats(legacyRunMins);
  const oirRun = stats(oirRunMins);
  const legacyCompile = stats(legacyCompileMins);
  const oirCompile = stats(oirCompileMins);
  entry.legacy = {
    run_min: legacyRun.min,
    run_median: legacyRun.median,
    compile_min: legacyCompile.min,
    compile_median: legacyCompile.median,
    wasm_bytes: legacyWasm.length,
    whiles: whileCensus(program.file, "legacy"),
  };
  entry.oir = {
    run_min: oirRun.min,
    run_median: oirRun.median,
    compile_min: oirCompile.min,
    compile_median: oirCompile.median,
    wasm_bytes: oirWasm.length,
    whiles: whileCensus(program.file, "oir"),
  };
  entry.ratio_run = legacyRun.min > 0 ? legacyRun.min / oirRun.min : undefined;
  entry.ratio_compile = oirCompile.min / legacyCompile.min;
  entry.bytes_differ = Buffer.compare(Buffer.from(legacyWasm), Buffer.from(oirWasm)) !== 0;
  if (wasmtime !== undefined) {
    const wl = wasmtimeLegReps(legacyWasm, wasmtime);
    const wo = wasmtimeLegReps(oirWasm, wasmtime);
    entry.wasmtime = { legacy_min: wl.min, oir_min: wo.min, ratio: wl.min / wo.min };
  }
  record.programs.push(entry);
  console.log(
    `${program.label}: run legacy ${legacyRun.min.toFixed(2)}ms vs oir ${oirRun.min.toFixed(2)}ms (ratio ${(legacyRun.min / oirRun.min).toFixed(3)}), ` +
      `compile legacy ${legacyCompile.min.toFixed(1)}ms vs oir ${oirCompile.min.toFixed(1)}ms (ratio ${(oirCompile.min / legacyCompile.min).toFixed(3)}), ` +
      `whiles legacy ${entry.legacy.whiles} vs oir ${entry.oir.whiles}, bytes differ ${entry.bytes_differ}`,
  );
}

record.loadavg_end = load();
record.tally = {
  programs: record.programs.length,
  bytes_differ: record.programs.filter((p) => p.bytes_differ).length,
  stdout_drift: record.programs.filter((p) => p.stdoutDrift).length,
  while_count_differs: record.programs.filter((p) => p.legacy.whiles !== p.oir.whiles).length,
  run_ratio_ge_1: record.programs.filter((p) => p.ratio_run !== undefined && p.ratio_run >= 0.99).length,
  run_ratio_lt_1: record.programs.filter((p) => p.ratio_run !== undefined && p.ratio_run < 0.99).length,
};

// The round-to-round drift, per program: max spread of the round mins over
// the min (the drift the verdicts must exceed to be quoted).
for (const p of record.programs) {
  const spread = (arr) => (Math.max(...arr) - Math.min(...arr)) / Math.min(...arr);
  p.drift = {
    legacy_run: spread(p.rounds.map((r) => r.legacy.run_min)),
    oir_run: spread(p.rounds.map((r) => r.oir.run_min)),
  };
}

writeFileSync(OUT, JSON.stringify(record, null, 1) + "\n");
console.log(`oirunroll-ab: record written to ${OUT}`);
if (COMPARE !== undefined) {
  try {
    const prev = JSON.parse(readFileSync(COMPARE, "utf8"));
    const prevByLabel = new Map(prev.programs.map((p) => [p.label, p]));
    console.log("round comparison (prev -> this, run ratio):");
    for (const p of record.programs) {
      const q = prevByLabel.get(p.label);
      if (q === undefined) continue;
      console.log(`  ${p.label}: ${q.ratio_run?.toFixed(3)} -> ${p.ratio_run?.toFixed(3)}`);
    }
  } catch (err) {
    console.log(`compare: ${err.message}`);
  }
}
