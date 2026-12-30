#!/usr/bin/env node
/**
 * The compile-time phase profile: where a compile's wall goes, per phase,
 * over a representative corpus — the measurement the compile-time lane's
 * ranking reads (lab/notes/wall-measurement-recipe.md's measurement class;
 * the compiletime-ab.mjs gate pattern carried forward).
 *
 * THE PHASES. The pipeline's compile is discrete at four seams (project.ts's
 * buildProject, lower.ts's lowerModule, pipeline.ts's runPassPipeline,
 * wasm/emit.ts's emitWasm), and this harness drives exactly those exported
 * entry points in the order compileProject wires them (index.ts's
 * compileChecked tail, replicated for the default-build option set the
 * corpus compiles with: no debug, no sourcemap, no reuse, no content
 * build-id — the replication's one self-check leg compiles a seed program
 * through the shipped compileProject too and asserts the bytes equal). The
 * pass pipeline's interior rides the pipeline's own dev instrumentation
 * (pipeline-dev.ts's createPassDev, timing on, changed off — the
 * zero-cost-off switches, driven structurally here exactly as the env
 * spelling drives them), so the per-pass table is the manager's own
 * measurement, not a second timer.
 *
 *   front     buildProject — module load, lex, parse, rewrite, check
 *   lower     lowerModule — the checked program to IR
 *   pipeline  runPassPipeline — every registered pass (per-pass ms inside)
 *   emit      emitWasm — the binary
 *
 * The whole compileProject-shaped tail is wall-clocked too; the phase sum
 * against it names the replication's own overhead (it should sit near the
 * timing calls' cost).
 *
 * THE MACHINE IS LOADED BY DESIGN. This lane runs beside other lanes; the
 * run always rides the loaded-window form (compiletime-ab.mjs's
 * --loaded-window law): the load-shaped refusals (compile kernel
 * ratio/churn, the 1-minute load bar) are recorded at the start, at every
 * round boundary and at the final re-read, and never stop the run; the
 * clock calibration stays calibration-class (a uniformly slow machine is a
 * named skip — no flag forces past it; a concurrently loaded machine with
 * a healthy clock calibration is exactly the window this profile names).
 * The estimator is the same load-robust min: parallel load only ever
 * inflates a reading, so each program's phase time is the MIN across the
 * interleaved rounds, and the RANKING within one run is the valid signal —
 * absolute walls are floors only, and every cross-run comparison names the
 * load it rode.
 *
 * THE CORPUS. Eleven entries, one per representative class:
 * a hello-world floor, three feature-showcase examples, a std test driver
 * (the std imports make the front end carry the library), two lab kernels
 * (a big single-file program and a SIMD/vectorizer surface), the heaviest
 * multi-module showcase, and two synthetic scale shapes (a 2,000-arm match
 * chain, a 600-function inline-heavy program). Every entry compiles at its
 * default opt level ("speed").
 *
 * OUTPUT. A banner carrying the load; one line per round; the per-program
 * phase table (min ms and share of the program's phase sum, phases ranked
 * per program); the corpus-aggregate phase ranking (each phase's summed min
 * over all programs, its share of the summed phase time); the per-pass
 * aggregate for the pipeline's interior (the pass names ranked the same
 * way). `--out <path>` writes the lab/results record: date, what, runner,
 * method (flat protocol string), method_detail (structured: phases, corpus,
 * gate, estimator), machine (load named at start/boundaries/final — the
 * honesty the loaded form owes), programs (per-program phase mins, all
 * rounds, per-pass mins, the wasm sha256 witness), aggregate (phase
 * ranking, pass ranking).
 *
 * COMMANDS.
 *
 *   python3 tools/memwatch.py run --process-mib 12288 --tree-mib 24576 --timeout 1200 -- \
 *     node lab/ctime-profile.mjs --out lab/results/ctime-profile-<date>.json
 *
 * The A/B twin (the same harness, the same corpus, after a cure) writes the
 * ctime-cure record with `--label <before|after>` and compares nothing
 * itself — the ratio form is computed across the two records' files, never
 * inside one process.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";
import {
  CALIBRATION_LOAD_FACTOR,
  calibrationReading,
} from "../packages/compiler/dist/src/calibration.js";
import {
  checkProject,
  compileProject,
  lowerModule,
  emitWasm,
} from "../packages/compiler/dist/src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../packages/compiler/dist/src/pipeline.js";
import { createPassDev } from "../packages/compiler/dist/src/pipeline-dev.js";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The recipe's quiet bar, named beside every reading (never a gate here). */
const QUIET_LOADAVG_1M = 1.5;

/** Median-vs-min spread that counts as churn (compiletime-ab.mjs's shape). */
const CHURN_FACTOR = 1.5;

/** Warm-up compiles before the timed compile-kernel reps. */
const COMPILE_KERNEL_WARM_REPS = 2;

/** Timed compile-kernel reps; the min is the load-robust estimator. */
const COMPILE_KERNEL_REPS = 5;

/** The compile kernel's pinned quiet anchor (compiletime-ab.mjs's constant). */
const COMPILE_KERNEL_REFERENCE_MS = 7.0;

/**
 * The fixed benchmark module (compiletime-ab.mjs's exact bytes): one loop
 * feeding an array, a second loop walking it with a branch, two prints.
 */
const COMPILE_KERNEL_SOURCE = `fn main() -> i32 {
  let mut acc = 0;
  let mut xs: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    xs.set(i, (i * 7 + 3) % 97);
    i += 1;
  }
  let mut j = 0;
  while j < 64 {
    let v = xs.get(j);
    if v % 2 == 0 {
      acc += v;
    } else {
      acc -= v;
    }
    j += 1;
  }
  print(acc);
  print(xs.len());
  0
}`;

/** One compile of the fixed kernel module. */
function compileKernelOnce() {
  return compileProject(COMPILE_KERNEL_SOURCE, {
    path: join(ROOT, "lab", ".ctime-profile-kernel.rho"),
    modulePath: "ctab/compile-kernel",
    scopes: [{ dir: ROOT, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
}

/** One compile-kernel reading (compiletime-ab.mjs's shape, verbatim). */
function compileKernelReading() {
  for (let i = 0; i < COMPILE_KERNEL_WARM_REPS; i++) {
    const r = compileKernelOnce();
    if (r.result.ok !== true) throw new Error(`the compile kernel module failed to compile: ${JSON.stringify(r.result.diagnostics ?? []).slice(0, 400)}`);
  }
  const reads = [];
  for (let i = 0; i < COMPILE_KERNEL_REPS; i++) {
    const t0 = performance.now();
    const r = compileKernelOnce();
    const dt = performance.now() - t0;
    if (r.result.ok !== true) throw new Error(`the compile kernel module failed to compile: ${JSON.stringify(r.result.diagnostics ?? []).slice(0, 400)}`);
    reads.push(dt);
  }
  const sorted = [...reads].sort((a, b) => a - b);
  const min = sorted[0];
  const median = sorted[sorted.length >> 1];
  return {
    minMs: min,
    medianMs: median,
    reads,
    churning: median > min * CHURN_FACTOR,
    ratio: min / COMPILE_KERNEL_REFERENCE_MS,
    referenceMs: COMPILE_KERNEL_REFERENCE_MS,
  };
}

/** The gate reading: clock calibration, compile kernel, 1-minute load. */
function gateReadings() {
  return {
    kernel: calibrationReading(),
    compileKernel: compileKernelReading(),
    loadavg1m: os.loadavg()[0],
  };
}

/**
 * Whether a gate reading sits outside its quiet band on a load-shaped
 * signal. Recorded at every read; under the profile's always-on
 * loaded-window form it never stops the run — the clock calibration does.
 */
function loadShapeOutOfBand({ compileKernel, loadavg1m }) {
  return compileKernel.ratio > 1.5 || compileKernel.churning || loadavg1m >= QUIET_LOADAVG_1M;
}

// ---------------------------------------------------------------------------
// The corpus. Every entry spells its compile the way the oir-parity corpus
// spells the same class (the scopes' dir carries the std dependency table;
// the display path is checkout-independent so the bytes are stable).
// ---------------------------------------------------------------------------

const diskResolve = diskResolver();
const scopeFor = (dir) => [{ dir, dependencies: repoDependencyTable() }];

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** The 2,000-arm match chain (scaling.test.ts's bigMatch shape at scale). */
function matchChainSource(arms) {
  const lines = [];
  for (let i = 0; i < arms; i++) lines.push(`    ${i} => { return ${i} * 3; }`);
  return `fn classify(x: i32) -> i32 {
  match x {
${lines.join("\n")}
    _ => { return -1; }
  }
}
fn main() -> i32 { return classify(7); }
`;
}

/** The wide inline-heavy program (scaling.test.ts's manyFunctions shape). */
function manyFunctionsSource(nFns) {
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
  return parts.join("\n\n") + "\n";
}

const HELLO = `fn main() -> i32 {
  println("hello, world");
  0
}
`;

const EXAMPLES_DIR = join(ROOT, "examples");
const KERNELS_DIR = join(ROOT, "lab", "kernels");
const TESTS_EXAMPLES_DIR = join(ROOT, "tests", "examples");
const IMGKIT_DIR = join(ROOT, "showcase", "imgkit");

const CORPUS = [
  {
    name: "gen/hello",
    class: "hello-world floor",
    source: HELLO,
    opts: { path: join(ROOT, "lab", "corpus-hello.rho"), modulePath: "corpus/hello.rho" },
  },
  {
    name: "examples/fibonacci",
    class: "small example",
    source: read("examples/fibonacci.rho"),
    opts: { path: join(EXAMPLES_DIR, "fibonacci.rho"), modulePath: "corpus/fibonacci.rho", scopes: scopeFor(EXAMPLES_DIR), resolve: diskResolve },
  },
  {
    name: "examples/word-frequency",
    class: "feature-showcase example (traits, maps, tuples)",
    source: read("examples/word-frequency.rho"),
    opts: { path: join(EXAMPLES_DIR, "word-frequency.rho"), modulePath: "corpus/word-frequency.rho", scopes: scopeFor(EXAMPLES_DIR), resolve: diskResolve },
  },
  {
    name: "examples/nn-train",
    class: "inline-heavy example (every helper a call)",
    source: read("examples/nn-train.rho"),
    opts: { path: join(EXAMPLES_DIR, "nn-train.rho"), modulePath: "corpus/nn-train.rho", scopes: scopeFor(EXAMPLES_DIR), resolve: diskResolve },
  },
  {
    name: "examples/json-walk",
    class: "feature-showcase example (json walk)",
    source: read("examples/json-walk.rho"),
    opts: { path: join(EXAMPLES_DIR, "json-walk.rho"), modulePath: "corpus/json-walk.rho", scopes: scopeFor(EXAMPLES_DIR), resolve: diskResolve },
  },
  {
    name: "tests/examples/collections",
    class: "std test driver (std imports ride the front end)",
    source: read("tests/examples/collections.test.rho"),
    opts: { path: join(TESTS_EXAMPLES_DIR, "collections.test.rho"), modulePath: "corpus/collections.test.rho", scopes: scopeFor(TESTS_EXAMPLES_DIR), resolve: diskResolve, dependencyUnits: ["test"] },
  },
  {
    name: "kernels/json",
    class: "big single-file kernel (parser recursion, scanners)",
    source: read("lab/kernels/json.rho"),
    opts: { path: join(KERNELS_DIR, "json.rho"), modulePath: "corpus/kernels-json.rho", scopes: scopeFor(KERNELS_DIR), resolve: diskResolve },
  },
  {
    name: "kernels/fir-simd",
    class: "SIMD kernel (vectorizer surface)",
    source: read("lab/kernels/fir-simd.rho"),
    opts: { path: join(KERNELS_DIR, "fir-simd.rho"), modulePath: "corpus/kernels-fir-simd.rho", scopes: scopeFor(KERNELS_DIR), resolve: diskResolve },
  },
  {
    name: "showcase/imgkit",
    class: "heaviest multi-module showcase",
    source: read("showcase/imgkit/main.rho"),
    opts: { path: join(IMGKIT_DIR, "main.rho"), modulePath: "corpus/imgkit.rho", scopes: scopeFor(IMGKIT_DIR), resolve: diskResolve },
  },
  {
    name: "gen/match-2000",
    class: "2,000-arm match chain (big-body lowering)",
    source: matchChainSource(2000),
    opts: { path: join(ROOT, "lab", "corpus-match2000.rho"), modulePath: "corpus/match2000.rho" },
  },
  {
    name: "gen/inline-wide-600",
    class: "600-function inline-heavy program",
    source: manyFunctionsSource(600),
    opts: { path: join(ROOT, "lab", "corpus-inlinewide.rho"), modulePath: "corpus/inlinewide.rho" },
  },
];

// ---------------------------------------------------------------------------
// The instrumented compile: compileProject's exact tail for the default
// build, with the four seams timed and the pipeline's per-pass dev on.
// ---------------------------------------------------------------------------

/**
 * One instrumented compile of a corpus entry. Returns the phase times, the
 * per-pass times and the wasm bytes; a compile failure throws (the profile
 * is stated over a corpus that compiles).
 */
function phaseTimedCompile(entry) {
  const opts = entry.opts;
  const moduleDisplayPath = opts.modulePath ?? opts.path;
  const phases = {};
  const passes = {};
  const t0 = performance.now();

  let t = performance.now();
  const project = checkProject(entry.source, opts);
  phases.front = performance.now() - t;
  const checked = project.check;
  if (!checked.ok) {
    throw new Error(`${entry.name}: the front end failed: ${JSON.stringify(checked.diagnostics ?? []).slice(0, 400)}`);
  }

  const lowerOpts = { path: moduleDisplayPath, source: entry.source };
  t = performance.now();
  const ir = lowerModule(checked, lowerOpts);
  phases.lower = performance.now() - t;

  const config = pipelineConfigOf({ ...opts, fnDecls: checked.fnDecls });
  const dev = createPassDev({ timing: true, changed: false });
  t = performance.now();
  const outputs = runPassPipeline(ir, config, undefined, dev);
  phases.pipeline = performance.now() - t;
  for (const record of dev.report.passes) {
    if (record.ms !== undefined) {
      passes[record.name] = (passes[record.name] ?? 0) + record.ms;
    }
  }
  if (outputs.rcVerify === undefined) {
    throw new Error(`${entry.name}: the pass pipeline ran without the balance verifier`);
  }

  t = performance.now();
  const wasm = emitWasm(ir, moduleDisplayPath, undefined);
  phases.emit = performance.now() - t;

  phases.wall = performance.now() - t0;
  return { ok: true, wasm, phases, passes };
}

// ---------------------------------------------------------------------------
// Table helpers.
// ---------------------------------------------------------------------------

function padEnd(s, w) {
  return s.length >= w ? s : s + " ".repeat(w - s.length);
}
function padStart(s, w) {
  return s.length >= w ? s : " ".repeat(w - s.length) + s;
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

function mainSync() {
  const argv = process.argv.slice(2);
  let rounds = 5;
  let outPath;
  let label;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--rounds") rounds = Number(argv[++i]);
    else if (arg === "--out") outPath = argv[++i];
    else if (arg === "--label") label = argv[++i];
    else {
      console.error(`ctime-profile: unknown argument ${arg}`);
      return 2;
    }
  }
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 20) {
    console.error("ctime-profile: --rounds takes an integer 1..20");
    return 2;
  }

  // The self-check leg: the instrumented tail must produce the shipped
  // compileProject's bytes for a seed program, or the profile measures a
  // different compiler than the one the CLI drives.
  const seed = CORPUS[3]; // examples/nn-train — imports, generics, calls
  const shipped = compileProject(seed.source, { ...seed.opts });
  const instrumented = phaseTimedCompile(seed);
  const shippedSha = sha256(shipped.result.wasm);
  const instrumentedSha = sha256(instrumented.wasm);
  if (shipped.result.ok !== true || shippedSha !== instrumentedSha) {
    console.error(
      `ctime-profile: RED — the instrumented tail's bytes (${instrumentedSha}) differ from the shipped compileProject's (${shippedSha}) for ${seed.name}; the profile would measure a different compiler`,
    );
    return 1;
  }
  console.log(`self-check: ${seed.name}'s instrumented tail matches the shipped compileProject's bytes (${shippedSha})`);

  // The start gate. The loaded-window form records and rides the
  // load-shaped readings; the clock calibration is calibration-class.
  let gate = gateReadings();
  if (gate.kernel.verdict !== "healthy") {
    console.log(
      `verdict: machine-uniformly-slow — the calibration kernel ${gate.kernel.observedMs.toFixed(1)}ms vs its quiet reference ${gate.kernel.referenceMs.toFixed(1)}ms (${gate.kernel.ratio.toFixed(1)}x, guard ${CALIBRATION_LOAD_FACTOR}x); no flag forces past this guard`,
    );
    return 2;
  }
  console.log(
    `gate (start): calibration ${gate.kernel.observedMs.toFixed(1)}ms (${gate.kernel.ratio.toFixed(2)}x, healthy), ` +
      `compile kernel min ${gate.compileKernel.minMs.toFixed(1)}ms of ${gate.compileKernel.reads.map((r) => r.toFixed(0)).join("/")} vs anchor ${gate.compileKernel.referenceMs.toFixed(1)}ms (${gate.compileKernel.ratio.toFixed(2)}x${gate.compileKernel.churning ? ", CHURNING" : ""}), ` +
      `load 1m ${gate.loadavg1m.toFixed(2)} (quiet bar ${QUIET_LOADAVG_1M.toFixed(2)}, ${gate.loadavg1m >= QUIET_LOADAVG_1M ? "OVER — the loaded-window form rides" : "quiet"})`,
  );
  const startGate = gate;

  // The interleaved rounds: every program once per round, corpus order.
  /** name -> { rounds: [{phases, passes, wall, sha}], } */
  const readings = new Map();
  for (const entry of CORPUS) readings.set(entry.name, []);
  const boundaryGates = [];
  const started = performance.now();
  for (let round = 1; round <= rounds; round++) {
    if (round > 1) {
      gate = gateReadings();
      boundaryGates.push({
        beforeRound: round,
        kernelRatio: gate.kernel.ratio,
        compileKernelMinMs: gate.compileKernel.minMs,
        compileKernelRatio: gate.compileKernel.ratio,
        compileKernelChurning: gate.compileKernel.churning,
        loadavg1m: gate.loadavg1m,
        outOfBand: loadShapeOutOfBand(gate),
      });
      if (gate.kernel.verdict !== "healthy") {
        console.log(`stopping before round ${round}: the machine went uniformly slow (calibration ${gate.kernel.ratio.toFixed(1)}x); the completed rounds stand`);
        rounds = round - 1;
        break;
      }
    }
    const tRound = performance.now();
    let roundMs = 0;
    for (const entry of CORPUS) {
      const reading = phaseTimedCompile(entry);
      readings.get(entry.name).push({
        phases: reading.phases,
        passes: reading.passes,
        wall: reading.phases.wall,
        sha: sha256(reading.wasm),
      });
      roundMs += reading.phases.wall;
    }
    console.log(
      `round ${round}/${rounds}: ${roundMs.toFixed(0)}ms over ${CORPUS.length} programs, load 1m ${os.loadavg()[0].toFixed(2)} — ${(performance.now() - tRound).toFixed(0)}ms wall`,
    );
  }

  // The final re-read, recorded (the loaded form judges nothing by it).
  gate = gateReadings();
  const finalGate = {
    kernelRatio: gate.kernel.ratio,
    compileKernelMinMs: gate.compileKernel.minMs,
    compileKernelRatio: gate.compileKernel.ratio,
    compileKernelChurning: gate.compileKernel.churning,
    loadavg1m: gate.loadavg1m,
    outOfBand: loadShapeOutOfBand(gate),
  };

  // The witness: every round's bytes for a program must be identical — a
  // nondeterministic compile would make the phase times measure different
  // work.
  const witnessBreaks = [];
  for (const entry of CORPUS) {
    const shas = new Set(readings.get(entry.name).map((r) => r.sha));
    if (shas.size > 1) witnessBreaks.push(`${entry.name}: ${[...shas].join(", ")}`);
  }
  if (witnessBreaks.length > 0) {
    console.error(`ctime-profile: RED — the corpus is not byte-stable across rounds:\n  ${witnessBreaks.join("\n  ")}`);
    return 1;
  }

  // The per-program phase table: min across rounds per phase, the phase
  // share against the phase sum (the wall carries the replication's own
  // overhead and is reported, never ranked).
  const PHASES = ["front", "lower", "pipeline", "emit"];
  const programs = [];
  for (const entry of CORPUS) {
    const rs = readings.get(entry.name).slice(0, rounds);
    const phaseMins = {};
    const phaseAll = {};
    for (const p of PHASES) {
      phaseMins[p] = Math.min(...rs.map((r) => r.phases[p]));
      phaseAll[p] = rs.map((r) => r.phases[p]);
    }
    const wallMin = Math.min(...rs.map((r) => r.wall));
    const phaseSum = PHASES.reduce((s, p) => s + phaseMins[p], 0);
    const passMins = {};
    const passNames = [...new Set(rs.flatMap((r) => Object.keys(r.passes)))].sort();
    for (const name of passNames) {
      passMins[name] = Math.min(...rs.map((r) => r.passes[name] ?? 0));
    }
    const passSum = passNames.reduce((s, n) => s + passMins[n], 0);
    programs.push({ entry, phaseMins, phaseAll, phaseSum, wallMin, passMins, passSum, sha: rs[0].sha });
  }

  // Per-program table, worst phase first.
  console.log(`\nper-program phase table (min across ${rounds} rounds; share of the program's phase sum; phases ranked):`);
  for (const p of programs) {
    const ranked = [...PHASES].sort((a, b) => p.phaseMins[b] - p.phaseMins[a]);
    const parts = ranked.map((name) => `${name} ${p.phaseMins[name].toFixed(0)}ms (${((p.phaseMins[name] / p.phaseSum) * 100).toFixed(0)}%)`);
    console.log(`  ${padEnd(p.entry.name, 26)} ${padStart(p.wallMin.toFixed(0), 7)}ms wall  ${padStart(p.phaseSum.toFixed(0), 7)}ms phases  | ${parts.join("  ")}`);
  }

  // The corpus-aggregate phase ranking: each phase's summed min over the
  // corpus, its share of the summed phase time.
  const totals = Object.fromEntries(PHASES.map((p) => [p, programs.reduce((s, x) => s + x.phaseMins[p], 0)]));
  const grand = PHASES.reduce((s, p) => s + totals[p], 0);
  console.log(`\ncorpus-aggregate phase ranking (summed min over ${programs.length} programs, ${grand.toFixed(0)}ms phase time):`);
  for (const p of [...PHASES].sort((a, b) => totals[b] - totals[a])) {
    console.log(`  ${padEnd(p, 10)} ${padStart(totals[p].toFixed(0), 8)}ms  ${((totals[p] / grand) * 100).toFixed(1)}%`);
  }

  // The pipeline's interior: per-pass aggregate over the corpus.
  const passNames = [...new Set(programs.flatMap((p) => Object.keys(p.passMins)))];
  const passTotals = passNames.map((name) => ({ name, ms: programs.reduce((s, p) => s + (p.passMins[name] ?? 0), 0) }));
  passTotals.sort((a, b) => b.ms - a.ms);
  console.log(`\npipeline interior, per-pass aggregate (summed per-pass min; the pipeline phases total ${totals.pipeline.toFixed(0)}ms):`);
  for (const { name, ms } of passTotals) {
    console.log(`  ${padEnd(name, 22)} ${padStart(ms.toFixed(0), 8)}ms  ${((ms / totals.pipeline) * 100).toFixed(1)}% of pipeline`);
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`\nrun took ${seconds}s`);

  if (outPath !== undefined) {
    const record = {
      date: new Date().toISOString().slice(0, 10),
      what: `the compile-time phase profile${label ? ` (${label})` : ""}: where a compile's wall goes per phase (front/lower/pipeline/emit, the pipeline's interior per pass) over a representative corpus, min across interleaved rounds — the ranking the compile-time lane reads`,
      runner: `node lab/ctime-profile.mjs --rounds ${rounds}${label ? ` --label ${label}` : ""} --out ${outPath}`,
      method:
        `${rounds} interleaved rounds over ${CORPUS.length} representative programs walked in corpus order; the four compile seams timed per compile exactly as compileProject wires them (buildProject front, lowerModule, runPassPipeline with the pipeline's own per-pass dev timing, emitWasm), the replication pinned by a self-check leg that asserts one seed program's instrumented bytes equal the shipped compileProject's; ` +
        `each program's phase time is the min across rounds (parallel load only inflates a reading, so the min is the load-robust estimator) and the RANKING within one run is the valid signal — absolute walls are floors only; ` +
        `the machine is loaded by design (the lane runs beside other lanes) and the run always rides the loaded-window form: the load-shaped gate readings are recorded at the start, at every round boundary and at the final re-read, never stopping the run; the clock calibration stays calibration-class; ` +
        `every program's bytes are asserted identical across rounds (the witness leg)`,
      method_detail: {
        phases: {
          front: "buildProject — module load, lex, parse, rewrite, check",
          lower: "lowerModule — the checked program to IR",
          pipeline: "runPassPipeline — every registered pass; the per-pass times ride the pipeline's own dev controller (createPassDev, timing on, changed off)",
          emit: "emitWasm — the binary",
          wall: "the whole instrumented compile (the phase sum plus the replication's own overhead; reported, never ranked)",
        },
        corpus: programs.map((p) => ({ name: p.entry.name, class: p.entry.class })),
        rounds,
        estimator: "min across rounds per phase per program; corpus aggregate = summed mins; share of phase sum, never of wall",
        gate: {
          form: "loaded-window (always on for this profile): load-shaped readings recorded, never stopping; the clock calibration is calibration-class and a uniformly slow machine is a named skip",
          quiet_bar_named: `1-minute load average, quiet bar ${QUIET_LOADAVG_1M} (named beside every reading; the bar does not gate a loaded-window run)`,
          compile_kernel: `a fixed benchmark module compiled ${COMPILE_KERNEL_WARM_REPS} warm-up + ${COMPILE_KERNEL_REPS} timed times, min against the pinned quiet anchor ${COMPILE_KERNEL_REFERENCE_MS}ms, churn factor ${CHURN_FACTOR}`,
          clock_calibration: "packages/compiler/src/calibration.ts's fixed kernel, healthy verdict required",
          witness: "every program's wasm sha256 must be identical across rounds",
        },
        self_check: `${seed.name}: instrumented tail bytes == shipped compileProject bytes (${shippedSha})`,
      },
      machine: {
        platform: `${os.platform()} ${os.arch()} ${os.release()}`,
        model: os.cpus()[0]?.model ?? "unknown",
        node: process.version,
        cpus: os.cpus().length,
        loadavg_start: startGate.loadavg1m,
        loadavg_end: finalGate.loadavg1m,
        load_note:
          "the machine is loaded by design (this lane runs beside other lanes): the load-shaped readings sit out of band at the start, at the boundaries and at the final re-read, and the loaded-window form rides them — the ranking within one run is the valid signal, absolute walls are floors only",
      },
      gate: {
        start: { kernel_ratio: startGate.kernel.ratio, compile_kernel: { min_ms: Math.round(startGate.compileKernel.minMs * 10) / 10, ratio: Math.round(startGate.compileKernel.ratio * 100) / 100, churning: startGate.compileKernel.churning }, loadavg1m: startGate.loadavg1m, out_of_band: loadShapeOutOfBand(startGate) },
        boundaries: boundaryGates,
        final: finalGate,
      },
      programs: programs.map((p) => ({
        name: p.entry.name,
        class: p.entry.class,
        wall_min_ms: Math.round(p.wallMin),
        phase_min_ms: Object.fromEntries(PHASES.map((name) => [name, Math.round(p.phaseMins[name])])),
        phase_all_rounds_ms: Object.fromEntries(PHASES.map((name) => [name, p.phaseAll[name].map((v) => Math.round(v))])),
        phase_sum_ms: Math.round(p.phaseSum),
        phase_share: Object.fromEntries(PHASES.map((name) => [name, Math.round((p.phaseMins[name] / p.phaseSum) * 1000) / 1000])),
        passes_min_ms: Object.fromEntries(Object.entries(p.passMins).map(([name, v]) => [name, Math.round(v)])),
        pass_sum_ms: Math.round(p.passSum),
        wasm_sha256: p.sha,
      })),
      aggregate: {
        phase_totals_ms: Object.fromEntries(PHASES.map((name) => [name, Math.round(totals[name])])),
        phase_total_ms: Math.round(grand),
        phase_ranking: [...PHASES].sort((a, b) => totals[b] - totals[a]).map((name) => ({ phase: name, ms: Math.round(totals[name]), share: Math.round((totals[name] / grand) * 1000) / 1000 })),
        pass_ranking: passTotals.map((x) => ({ pass: x.name, ms: Math.round(x.ms), share_of_pipeline: Math.round((x.ms / totals.pipeline) * 1000) / 1000 })),
      },
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
    console.log(`record written to ${outPath}`);
  }
  return 0;
}

const ENTRY = fileURLToPath(import.meta.url);
if (process.argv[1] && process.argv[1] === ENTRY) {
  process.exit(await mainSync());
}
