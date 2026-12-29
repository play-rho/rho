#!/usr/bin/env node
/**
 * The OIR form conversion's persistent-environment A/B, interleaved, one
 * process — the lab/lexparse-ab.mjs pattern applied to the whole-pipeline
 * compile (compileProject, the entry `rho run` and tools/wasmparity.mjs
 * both ride).
 *
 *   node --expose-gc lab/formenv-ab.mjs --before <worktree>/packages/compiler/dist [--rounds N] [--out file.json]
 *
 * Arms: AFTER is this worktree's own packages/compiler/dist (the cure:
 * oir/form.ts's persistent environment — the conversion's quadratic
 * env-copying cured by structural sharing). BEFORE is another worktree's
 * built dist at the cure's parent commit, named with --before (the lane
 * convention: ../formperf-base holds the detached parent). Each arm loads
 * its own module graph (`import(url#tag)`), so both arms run inside one
 * heap and one machine window; the resolver and the dependency table are
 * harness-side and identical for every arm.
 *
 * Workloads:
 *   corpus — ten examples/*.rho files (the repo's showcased programs,
 *            compiled standalone through the repo's std scopes, the
 *            wasmparity standalone shape): the real-program leg, each
 *            pulling whole library dependency trees with wide and
 *            loop-heavy functions;
 *   shape  — three generated probes at the cured shape (functions whose
 *            live-slot set grows with the body while every loop/match
 *            join copies it, the conversion's quadratic): wide-locals
 *            (a wide env, few joins — the no-regression sanity) and
 *            loop-heavy at two widths (joins and slots growing
 *            together). The generator is frozen in-source so both arms
 *            compile byte-identical sources.
 *
 * Gate (the calibration-anchored law): every round takes the fixed-kernel
 * calibration reading first; a window whose readings ride past the
 * CALIBRATION_LOAD_FACTOR boundary names itself poisoned in the record
 * (ratios void) instead of passing silently. Bursty churn cancels in the
 * interleaved mins: each round alternates the arm order, every round runs
 * every program on both arms, and the mins estimate each arm's quiet-gap
 * cost. The zero-behavioral-difference law is witnessed in-script: after
 * the rounds, every corpus program is compiled fresh on both arms and run
 * in-process through the wasmparity nodeLeg (the CLI's byte-exact WASI
 * shim), and the run's end, status, stdout, stderr and live-object count
 * must agree byte for byte — any disagreement is a behavioral difference
 * and the script exits 2. The wasm BYTE equality of the two arms is
 * recorded separately (`wasm_identical`) and is NOT the verdict: the
 * persistent environment also reorders adjacent independent home stores
 * (the drop zero-fill sequences) and permutes local indices, which moves
 * the byte length by LEB re-encoding (measured ±16..40 bytes on the
 * package-heavy corpus legs) while every run answers identically.
 *
 * Output: a JSON record on stdout (or --out): machine, node, load
 * averages, rounds, per-round calibration readings, per-program round
 * walls (absolute side data), mins, and the before/after ratio per
 * program with the corpus/shape split. The record
 * lab/results/form-env-penv.json cites this script.
 */

import { performance } from "node:perf_hooks";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const AFTER_DIST = join(ROOT, "packages", "compiler", "dist");

function argOf(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const BEFORE_DIST = pathResolve(argOf("before", join(ROOT, "..", "formperf-base", "packages", "compiler", "dist")));
const ROUNDS = Number(argOf("rounds", "5"));
const OUT = argOf("out", "");

async function loadArm(distDir, tag) {
  const index = await import(`${pathToFileURL(join(distDir, "src", "index.js")).href}#${tag}`);
  const calibration = await import(`${pathToFileURL(join(distDir, "src", "calibration.js")).href}#${tag}`);
  return { index, calibration, distDir };
}

// Harness-side helpers, loaded once from this worktree (identical for
// every arm; the .rho sources they point at are byte-identical on both
// sides of this A/B — the cure touches only packages/compiler/src/oir/form.ts).
const { repoDependencyTable } = await import(pathToFileURL(join(ROOT, "tools", "package-catalog.mjs")).href);
const { diskResolver } = await import(pathToFileURL(join(ROOT, "tools", "import-resolver.mjs")).href);
const resolve = diskResolver();
const table = repoDependencyTable();

// ---------------------------------------------------------------------------
// Workloads
// ---------------------------------------------------------------------------

const EXAMPLES_DIR = join(ROOT, "examples");
const CORPUS = [
  "toml-config.rho",
  "arc-dial.rho",
  "heart-svg.rho",
  "nn-train.rho",
  "regex-log.rho",
  "csv-to-json.rho",
  "json-walk.rho",
  "mlp-xor.rho",
  "lazy-views.rho",
  "leaderboard.rho",
].map((f) => ({ name: `example/${f}`, source: readFileSync(join(EXAMPLES_DIR, f), "utf8"), path: join(EXAMPLES_DIR, f) }));

/** One wide function: N lets, then a loop whose body sums them in chunks. */
function wideLocalsSource(locals, loopTrip) {
  const lets = [];
  for (let i = 0; i < locals; i++) lets.push(`  let v${i} = ${i};`);
  const chunks = [];
  const CH = 40;
  for (let c = 0; c * CH < locals; c++) {
    const terms = [];
    for (let i = c * CH; i < Math.min((c + 1) * CH, locals); i++) terms.push(`v${i}`);
    chunks.push(`    s += ${terms.join(" + ")};`);
  }
  return `fn main() -> i32 {
  let mut s = 0;
${lets.join("\n")}
  let mut i = 0;
  while i < ${loopTrip} {
${chunks.join("\n")}
    i += 1;
  }
  s
}
`;
}

/** One loop-heavy function: many sequential while loops over fresh locals. */
function loopHeavySource(loops) {
  const parts = ["fn main() -> i32 {", "  let mut s = 0;"];
  for (let l = 0; l < loops; l++) {
    parts.push(`  let a${l} = ${l % 7};
  let mut i${l} = 0;
  while i${l} < 3 {
    match i${l} {
      0 => { s += a${l}; },
      _ => { s -= 1; },
    }
    i${l} += 1;
  }`);
  }
  parts.push("  s\n}\n");
  return parts.join("\n");
}

const SHAPES = [
  { name: "shape/wide-locals-1200", source: wideLocalsSource(1200, 5) },
  { name: "shape/loop-heavy-500", source: loopHeavySource(500) },
  { name: "shape/loop-heavy-800", source: loopHeavySource(800) },
];

const PROGRAMS = [...CORPUS, ...SHAPES];

// ---------------------------------------------------------------------------
// The interleaved measurement
// ---------------------------------------------------------------------------

const after = await loadArm(AFTER_DIST, "after");
const before = await loadArm(BEFORE_DIST, "before");
const { nodeLeg } = await import(pathToFileURL(join(ROOT, "tools", "wasmparity.mjs")).href);

/** The worktree commit a dist directory was built from (best effort: the
 * dist path names the tree when git cannot answer). */
function revOf(distDir) {
  try {
    return execFileSync("git", ["-C", pathResolve(distDir, "..", "..", ".."), "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return distDir;
  }
}

function compileOnce(arm, program) {
  const t0 = performance.now();
  const compiled = arm.index.compileProject(program.source, {
    path: program.path ?? join(ROOT, "lab", ".formenv-shape.rho"),
    resolve,
    scopes: [{ dir: EXAMPLES_DIR, dependencies: table }],
  });
  const ms = performance.now() - t0;
  const ok = compiled.result.ok === true;
  const bytes = compiled.result.wasm ? compiled.result.wasm.length : 0;
  return { ms, ok, bytes };
}

if (global.gc) global.gc();
const cal0 = before.calibration.calibrationReading();
const loadStart = os.loadavg()[0];

const samples = new Map(PROGRAMS.map((p) => [p.name, { before: [], after: [] }]));
const calibrationReadings = [];

for (let r = 0; r < ROUNDS; r++) {
  const cal = before.calibration.calibrationReading();
  calibrationReadings.push({ round: r, verdict: cal.verdict, observedMs: cal.observedMs, ratio: cal.ratio });
  const beforeFirst = r % 2 === 0;
  for (const p of PROGRAMS) {
    const first = beforeFirst ? before : after;
    const second = beforeFirst ? after : before;
    const run = (arm, key) => {
      if (global.gc) global.gc();
      const res = compileOnce(arm, p);
      samples.get(p.name)[key].push(res);
    };
    run(first, beforeFirst ? "before" : "after");
    run(second, beforeFirst ? "after" : "before");
  }
}

// The witnesses. Behavioral: both arms must run every corpus program to
// the same end, status, stdout, stderr and live-object count (the shape
// probes only compile — their run adds nothing the corpus legs' witness
// would not already cover). Byte: recorded as side data, not a verdict —
// see the header for the measured byte-layout deltas.
const witnesses = [];
let behaviorMismatch = 0;
let byteMismatch = 0;
for (const p of CORPUS) {
  const rb = compileOnce(before, p);
  const ra = compileOnce(after, p);
  const runB = await nodeLeg(rbWasm(before, p));
  const runA = await nodeLeg(rbWasm(after, p));
  const identical =
    runB.ended === runA.ended &&
    runB.status === runA.status &&
    runB.stdout.equals(runA.stdout) &&
    runB.stderr.equals(runA.stderr) &&
    runB.live === runA.live;
  if (!identical) behaviorMismatch++;
  if (rb.bytes !== ra.bytes || rb.ok !== ra.ok) byteMismatch++;
  witnesses.push({
    program: p.name,
    compile_ok: `${rb.ok}/${ra.ok}`,
    ended: `${runB.ended}/${runA.ended}`,
    status: `${runB.status}/${runA.status}`,
    stdout_bytes: `${runB.stdout.length}/${runA.stdout.length}`,
    live: `${runB.live}/${runA.live}`,
    behavior_identical: identical,
    wasm_identical: rb.bytes === ra.bytes && rb.ok === ra.ok,
    wasm_len: `${ra.bytes}/${rb.bytes}`,
  });
}

function rbWasm(arm, p) {
  return arm.index.compileProject(p.source, {
    path: p.path, resolve, scopes: [{ dir: EXAMPLES_DIR, dependencies: table }],
  }).result.wasm;
}

const min = (arr) => Math.min(...arr);
const records = PROGRAMS.map((p) => {
  const s = samples.get(p.name);
  const beforeMin = min(s.before.map((x) => x.ms));
  const afterMin = min(s.after.map((x) => x.ms));
  return {
    program: p.name,
    before_ms: s.before.map((x) => Math.round(x.ms * 100) / 100),
    after_ms: s.after.map((x) => Math.round(x.ms * 100) / 100),
    before_min_ms: Math.round(beforeMin * 100) / 100,
    after_min_ms: Math.round(afterMin * 100) / 100,
    ratio_before_over_after: Math.round((beforeMin / afterMin) * 100) / 100,
    class: p.name.startsWith("shape/") ? "shape" : "corpus",
  };
});

const corpus = records.filter((r) => r.class === "corpus");
const shapes = records.filter((r) => r.class === "shape");
const geo = (arr) => Math.exp(arr.reduce((acc, r) => acc + Math.log(r.ratio_before_over_after), 0) / arr.length);

const record = {
  title: "oir form: the persistent environment — the conversion's quadratic env-copying cured by structural sharing",
  date: new Date().toISOString().slice(0, 10),
  script: "lab/formenv-ab.mjs",
  arms: {
    before: { rev: revOf(BEFORE_DIST), dist: BEFORE_DIST, note: "the cure's parent commit (the detached base worktree), built from a clean tree" },
    after: { rev: revOf(AFTER_DIST), dist: AFTER_DIST, note: "the formperf worktree's head (the cure 8719a29ae plus its master merges, see rev)" },
  },
  machine: {
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    memory_gib: Math.round(os.totalmem() / 1073741824),
    node: process.version,
    loadavg_1min_start: loadStart,
    loadavg_1min_end: os.loadavg()[0],
  },
  method: {
    form: "interleaved min-of-rounds, one process (node --expose-gc, a forced gc between arms): every round compiles every program on both arms, the arm order alternates per round, the per-program minimum of each arm's walls is the reading, and the ratio is before_min/after_min — the same pattern as lab/lexparse-ab.mjs; absolute walls are machine-readable side data, never the verdict",
    rounds: ROUNDS,
    entry: "compileProject(source, { path, resolve, scopes }) — the whole pipeline at default opt, no cache, exactly the wasmparity standalone shape",
    calibration: "the compiler's own fixed-kernel calibrationReading() once before the run and once per round; a round past CALIBRATION_LOAD_FACTOR names the window poisoned and voids the ratios",
    witness: "after the rounds, both arms compile every corpus program fresh and run it in-process through wasmparity's nodeLeg (the CLI's byte-exact WASI shim): end, status, stdout, stderr and the live-object count must agree exactly — any disagreement exits 2 as a behavioral difference; the wasm byte equality of the two arms is side data (the cure reorders adjacent independent home stores and permutes local indices, moving lengths by LEB re-encoding, measured on the record's date)",
  },
  calibration: { run_start: { verdict: cal0.verdict, observedMs: cal0.observedMs, ratio: cal0.ratio }, per_round: calibrationReadings },
  programs: records,
  summary: {
    corpus_ratio_geometric_mean: Math.round(geo(corpus) * 100) / 100,
    corpus_ratio_min: Math.round(Math.min(...corpus.map((r) => r.ratio_before_over_after)) * 100) / 100,
    corpus_ratio_max: Math.round(Math.max(...corpus.map((r) => r.ratio_before_over_after)) * 100) / 100,
    shape_ratio_min: Math.round(Math.min(...shapes.map((r) => r.ratio_before_over_after)) * 100) / 100,
    shape_ratio_max: Math.round(Math.max(...shapes.map((r) => r.ratio_before_over_after)) * 100) / 100,
    worst_program: records.reduce((worst, r) => (r.ratio_before_over_after < worst.ratio_before_over_after ? r : worst), records[0]).program,
    behavior_mismatches: behaviorMismatch,
    wasm_byte_layout_differences: byteMismatch,
  },
  witnesses,
};

const json = JSON.stringify(record, null, 2);
if (OUT) writeFileSync(OUT, json);
else console.log(json);
if (behaviorMismatch > 0) {
  console.error(`BEHAVIORAL DIFFERENCE: ${behaviorMismatch} corpus program(s) ran differently across arms`);
  process.exit(2);
}
process.exit(calibrationReadings.some((c) => c.verdict !== "healthy") ? 3 : 0);
