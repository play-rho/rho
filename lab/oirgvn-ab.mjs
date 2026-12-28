/**
 * The optimizer migration step 2's A/B record: the oir-GVN pipeline
 * against the legacy pipeline on numeric-loop-heavy programs.
 *
 *   node lab/oirgvn-ab.mjs --out lab/results/oirgvn.json
 *   node lab/oirgvn-ab.mjs --out lab/results/oirgvn.json --compare lab/results/oirgvn-round1.json
 *
 * Each program compiles through the real pipeline twice (the default
 * legacy engine, then `optPipeline: "oir"`), and both modules run
 * in-process (the `rho run` engine path): one warmup call, then `--reps`
 * timed calls, min and median recorded. The compile wall is sampled
 * separately (the bail path's cost lives there — a function the OIR
 * conversion cannot model pays only the attempted construction). The
 * external `wasmtime` engine adds a second judge when it is on PATH:
 * `wasmtime run` wall per module, min of its own repeats.
 *
 * The machine law (lab/notes/wall-measurement-recipe.md): the 1-minute
 * load average is recorded at the start and end of every leg. This box
 * carries parallel dev lanes, so a quiet window is not assumed — the
 * recipe's alternative holds instead: run the whole A/B twice separated
 * in time, `--compare` the first round's file, and the record carries
 * both rounds' per-program mins with the round-to-round drift named. A
 * verdict is quoted only where the two rounds agree (drift well under
 * the legacy/oir gap being judged); where they disagree, the record says
 * "unstable" and the number is a fact, not a verdict.
 *
 * Acceptance (the ADR's step-2 gate, the perf leg, after the round-2
 * surface law): where the pass fires — straight-line, `if` and
 * `blockScope` bodies; a `while`-bearing function is declined before the
 * conversion is attempted — equal-or-better measured runtime; where it
 * declines, the bytes are the legacy bytes and the runtime is the legacy
 * runtime by construction, so the honest evidence on this loop-heavy set
 * is bytes_differ === false everywhere, the run ratios at 1.0, and the
 * compile wall naming the decline's cost (the pre-conversion scan). The
 * round-1 record (lab/results/oirgvn-round1.json) is the counterfactual:
 * the same set with loops converting, measured under saturation, where
 * the declined functions lost their loop passes' optimizations outright.
 */

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { compileProject, instantiateRho, rhoClockImports } from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { diskResolver } from "../tools/import-resolver.mjs";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { findWasmtime } from "../tools/wasmparity.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The numeric-loop-heavy A/B set: the lab's scalar kernels and the
 * loop-bearing examples' compute shapes. */
const PROGRAMS = [
  { label: "kernels/fir.rho", file: join(ROOT, "lab", "kernels", "fir.rho") },
  { label: "kernels/fnv.rho", file: join(ROOT, "lab", "kernels", "fnv.rho") },
  { label: "kernels/luma.rho", file: join(ROOT, "lab", "kernels", "luma.rho") },
  { label: "kernels/mandel.rho", file: join(ROOT, "lab", "kernels", "mandel.rho") },
  { label: "kernels/f64mix.rho", file: join(ROOT, "lab", "kernels", "f64mix.rho") },
  { label: "examples/loops.rho", file: join(ROOT, "examples", "loops.rho") },
  { label: "examples/sort-once.rho", file: join(ROOT, "examples", "sort-once.rho") },
  { label: "examples/mlp-xor.rho", file: join(ROOT, "examples", "mlp-xor.rho") },
];

/** The vectorizer-active zip shape, inline (the fixture's own source). */
const VEC_ZIP_SOURCE = `fn main() -> i32 {
  let mut a: Array[f32] = Array.new(1024, 0.0);
  let mut b: Array[f32] = Array.new(1024, 0.0);
  let mut c: Array[f32] = Array.new(1024, 0.0);
  let n = a.len();
  let mut j = 0;
  while j < n {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  0
}`;

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT = outIdx >= 0 ? args[outIdx + 1] : "lab/results/oirgvn.json";
const cmpIdx = args.indexOf("--compare");
const COMPARE = cmpIdx >= 0 ? args[cmpIdx + 1] : undefined;
const repsIdx = args.indexOf("--reps");
const REPS = repsIdx >= 0 ? Number(args[repsIdx + 1]) : 21;
const compileSamplesIdx = args.indexOf("--compile-samples");
const COMPILE_SAMPLES = compileSamplesIdx >= 0 ? Number(args[compileSamplesIdx + 1]) : 7;
const wasmtimeRepsIdx = args.indexOf("--wasmtime-reps");
const WASMTIME_REPS = wasmtimeRepsIdx >= 0 ? Number(args[wasmtimeRepsIdx + 1]) : 7;

const load = () => os.loadavg();

function compileAt(source, path, engine) {
  const r = compileProject(source, {
    path,
    scopes: [{ dir: dirname(path), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(engine === "oir" ? { optPipeline: "oir" } : {}),
  });
  if (!r.result.ok) {
    throw new Error(`${path} (${engine}) failed to compile: ${r.result.diagnostics.map((d) => d.message).join("; ")}`);
  }
  return { wasm: r.result.wasm, counter: r.result.constProp, live: undefined };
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
  for (let i = 0; i < REPS; i++) {
    const t0 = process.hrtime.bigint();
    main();
    const t1 = process.hrtime.bigint();
    times.push(Number(t1 - t0) / 1e6);
  }
  const liveExport = instance.exports["__rho_live_objects"];
  const live = typeof liveExport === "function" ? liveExport() : undefined;
  const sorted = times.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? sorted[0];
  return { min: sorted[0], median, times, live };
}

/** One wasmtime leg: the module bytes through `wasmtime run`, min of N. */
function wasmtimeLegReps(wasm, bin) {
  const dir = mkdtempSync(join(tmpdir(), "rho-oirgvn-ab-"));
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

function compileWall(source, path, engine) {
  const times = [];
  let wasm;
  let counter;
  for (let i = 0; i < COMPILE_SAMPLES; i++) {
    const t0 = process.hrtime.bigint();
    const r = compileAt(source, path, engine);
    const t1 = process.hrtime.bigint();
    times.push(Number(t1 - t0) / 1e6);
    wasm = r.wasm;
    counter = r.counter;
  }
  const sorted = times.slice().sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], wasm, counter };
}

const stats = (times) => {
  const sorted = times.slice().sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)] };
};

const record = {
  date: new Date().toISOString().slice(0, 10),
  what: "the oir-GVN pipeline vs legacy on numeric-loop-heavy programs (the ADR's step-2 A/B leg)",
  adr: "spec/internals/optimization-ir.md (decision 4, step 2)",
  runner: "node lab/oirgvn-ab.mjs --out lab/results/oirgvn.json [--compare <round1.json>]",
  method: {
    reps: REPS,
    compile_samples: COMPILE_SAMPLES,
    wasmtime_reps: WASMTIME_REPS,
    in_process: "the rho run engine path: fresh instantiate, one warmup call, then timed main() calls; min and median",
    acceptance: "equal-or-better runtime where the pass fires; no runtime regression where it bails (the bytes there are the legacy bytes); the compile wall carries the bail path's cost",
  },
  machine: {
    platform: `${os.platform()} ${os.arch()} ${os.release()}`,
    cpus: os.cpus().length,
    loadavg_start: load(),
    load_note:
      "Parallel dev lanes run on this box; the quiet-window bar is not assumed. The recipe's alternative holds: the whole A/B runs twice separated in time and the record names the round-to-round drift; a verdict is quoted only where the rounds agree.",
  },
  programs: [],
};

const wasmtime = findWasmtime();
if (wasmtime === undefined) {
  record.machine.wasmtime = "not found — the wasmtime leg is absent from this record";
} else {
  record.machine.wasmtime = spawnSync(wasmtime, ["--version"], { encoding: "utf8" }).stdout.trim();
}

/** The corpus-wide bail census: every differential-corpus program once
 * under the oir switch, the conversion split tallied — the honest shape
 * of where the pass fires and where it stands down (the acceptance's
 * no-regression-where-it-bails leg rides these numbers). */
function bailCensus() {
  const corpusDir = join(ROOT, "examples");
  const scopes = [{ dir: corpusDir, dependencies: repoDependencyTable() }];
  let converted = 0;
  let bailed = 0;
  const reasons = {};
  const entries = [];
  const collect = (dir, filter, label, extra) => {
    let files = [];
    try {
      files = readdirSync(dir).filter(filter);
    } catch {
      return;
    }
    for (const f of files) {
      const path = join(dir, f);
      let source;
      try {
        source = readFileSync(path, "utf8");
      } catch {
        continue;
      }
      try {
        const r = compileProject(source, { path, scopes, resolve: diskResolver(), optPipeline: "oir", ...extra });
        if (!r.result.ok) continue;
        converted += r.result.constProp?.oirFuncs ?? 0;
        bailed += r.result.constProp?.bailedFuncs ?? 0;
        for (const [reason, n] of Object.entries(r.result.constProp?.bailReasons ?? {})) {
          reasons[reason] = (reasons[reason] ?? 0) + n;
        }
        entries.push({ label: `${label}/${f}`, oirFuncs: r.result.constProp?.oirFuncs ?? 0, bailedFuncs: r.result.constProp?.bailedFuncs ?? 0 });
      } catch {
        // A program the corpus itself classifies (unbindable imports and
        // the like) is not the census's business.
      }
    }
  };
  collect(join(ROOT, "examples"), (f) => f.endsWith(".rho"), "examples");
  record.bailCensus = {
    what: "the conversion split over examples/*.rho (the corpus-wide shape; the per-program split rides the counters below)",
    converted,
    bailed,
    rate: converted + bailed > 0 ? bailed / (converted + bailed) : undefined,
    reasons,
    entries,
  };
  const reasonLine = Object.entries(reasons).map(([r, n]) => `${r}=${n}`).join(", ") || "none";
  console.log(`bail census: ${converted} converted, ${bailed} bailed (${record.bailCensus.rate !== undefined ? `${(record.bailCensus.rate * 100).toFixed(1)}% bailed` : "n/a"} over examples) — reasons: ${reasonLine}`);
}

const entries = [
  ...PROGRAMS.map((p) => ({ label: p.label, source: readFileSync(p.file, "utf8"), path: p.file })),
  { label: "inline/vec-zip.rho", source: VEC_ZIP_SOURCE, path: join(ROOT, "examples", "vec-zip.rho") },
];

bailCensus();

for (const entry of entries) {
  const started = load();
  const legacyC = compileWall(entry.source, entry.path, "legacy");
  const oirC = compileWall(entry.source, entry.path, "oir");
  const legacyR = await runLeg(legacyC.wasm);
  const oirR = await runLeg(oirC.wasm);
  const program = {
    label: entry.label,
    loadavg: [started, load()],
    bytes_differ: !Buffer.from(legacyC.wasm).equals(Buffer.from(oirC.wasm)),
    counters: {
      legacy: { folded: legacyC.counter?.folded, cse: legacyC.counter?.cse },
      oir: {
        folded: oirC.counter?.folded,
        cse: oirC.counter?.cse,
        oirFuncs: oirC.counter?.oirFuncs,
        bailedFuncs: oirC.counter?.bailedFuncs,
      },
    },
    compile_ms: {
      legacy: { min: legacyC.min, median: legacyC.median },
      oir: { min: oirC.min, median: oirC.median },
    },
    run_ms: {
      legacy: { min: legacyR.min, median: legacyR.median, reps: REPS },
      oir: { min: oirR.min, median: oirR.median, reps: REPS },
      ratio_min: oirR.min / legacyR.min,
    },
    live_objects: { legacy: legacyR.live, oir: oirR.live },
  };
  if (wasmtime !== undefined) {
    const wl = wasmtimeLegReps(legacyC.wasm, wasmtime);
    const wo = wasmtimeLegReps(oirC.wasm, wasmtime);
    program.wasmtime_ms = {
      legacy: wl,
      oir: wo,
      ratio_min: wo.min / wl.min,
    };
  }
  record.programs.push(program);
  const w = wasmtime !== undefined ? ` wasmtime min ${program.wasmtime_ms.legacy.min.toFixed(0)} -> ${program.wasmtime_ms.oir.min.toFixed(0)}` : "";
  console.log(
    `${entry.label}: legacy ${legacyR.min.toFixed(1)}ms -> oir ${oirR.min.toFixed(1)}ms (x${program.run_ms.ratio_min.toFixed(3)}), compile ${legacyC.min.toFixed(0)} -> ${oirC.min.toFixed(0)}ms, oirFuncs ${program.counters.oir.oirFuncs}/${program.counters.oir.bailedFuncs}${w}`,
  );
}

// The round-to-round stability leg: when --compare names a previous
// round, every program's in-process min is held against that round's.
if (COMPARE !== undefined) {
  const prev = JSON.parse(readFileSync(COMPARE, "utf8"));
  const deltas = [];
  for (const program of record.programs) {
    const before = prev.programs.find((p) => p.label === program.label);
    if (before === undefined) continue;
    const drift = Math.abs(program.run_ms.legacy.min - before.run_ms.legacy.min) / before.run_ms.legacy.min;
    const driftOir = Math.abs(program.run_ms.oir.min - before.run_ms.oir.min) / before.run_ms.oir.min;
    deltas.push({ label: program.label, legacy_round_drift: drift, oir_round_drift: driftOir });
  }
  const worst = Math.max(...deltas.map((d) => Math.max(d.legacy_round_drift, d.oir_round_drift)));
  record.stability = {
    compared_against: COMPARE,
    worst_round_drift: worst,
    verdict: worst < 0.12 ? "stable — the rounds agree within 12%; the ratios are quotable" : "unstable — the rounds disagree; the numbers are facts, not verdicts",
    per_program: deltas,
  };
  record.machine.loadavg_end = load();
  console.log(`stability vs ${COMPARE}: worst round drift ${(worst * 100).toFixed(1)}% — ${record.stability.verdict}`);
} else {
  record.machine.loadavg_end = load();
}

writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
const byteIdentical = record.programs.filter((p) => !p.bytes_differ).length;
console.log(
  `wrote ${OUT} (${record.programs.length} programs, byte-identical on ${byteIdentical}, loadavg ${record.machine.loadavg_start.map((x) => x.toFixed(1)).join("/")} -> ${record.machine.loadavg_end.map((x) => x.toFixed(1)).join("/")})`,
);
