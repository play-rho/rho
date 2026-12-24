#!/usr/bin/env node
/**
 * Per-engine function-size budgets for tier-up (todo 20's Codegen row) —
 * the measurement-first probe: does a wasm function's emitted SIZE change
 * WHEN (or whether) the engine tiers it up, and is there a size past which a
 * hot kernel stays on the slow tier for so long that steady-state walls pay
 * for it? This is a TIER-UP PERFORMANCE question about machine-code quality,
 * not a module-bytes question: nothing here optimizes or judges emitted byte
 * counts as a cost — byte counts appear only as the controlled size axis and
 * as engine-side codegen facts (wire bodysize, native codesize).
 *
 * The engine question splits by the two engines the repo actually runs on:
 * - V8 (Node's in-process WebAssembly, the engine behind `rho run`): Liftoff
 *   baseline, dynamic tier-up to TurboFan governed by --wasm-tiering-budget
 *   (default 13,000,000, documented as "rough approximation of bytes
 *   executed"). The probe compiles one hot element-wise kernel at four
 *   controlled emitted body sizes (~0.5 / 1 / 10 / 100 KiB, padding behind a
 *   never-taken runtime branch — present in the body, absent from every
 *   executed path) and samples per-batch walls from INSIDE the process
 *   through std/clock, looking for the tier-up knee: the batch where the
 *   series settles to its steady state. Calibrations pin the two ceilings
 *   (--liftoff-only = never tiers, --no-liftoff = TurboFan from the start)
 *   so each size's steady state classifies against them; a budget sweep
 *   (budget /4 and x4 on one size) tests the executed-bytes model the flag
 *   documents; --trace-wasm-compilation-times names each function's tier,
 *   its compile time and its native codesize, so TurboFan compile cost —
 *   the other way size could delay the knee — is measured, not guessed.
 * - wasmtime (the external engine `rho run --wasmtime` spawns: `wasmtime
 *   run <module>`, WASI command): the claim under test is that this path
 *   never reaches optimized code in-run ("Liftoff never optimizes"). The
 *   probe times whole-process spawns of the same clock-free kernel program
 *   at three repetition counts under the default engine and under
 *   -O opt-level=0 (unoptimized-quality code whatever the tiering config
 *   does), against a zero-rep base spawn per size that subtracts the
 *   engine's compile+startup: if the default path reached Cranelift-opt
 *   code mid-run, its per-pass cost would improve with rep count and fall
 *   below the opt-0 reference. A very-long-run leg gives tier-up every
 *   chance to show. `wasmtime run --profile=guest` was tried first as
 *   direct tier evidence and writes nothing in the installed build
 *   (wasmtime 40.0.0, homebrew), so the record rests on the walls.
 *
 * The corpus leg grounds the size axis in reality: every examples/*.rho,
 * every lab kernel and every std/tests program compiles through the real
 * compiler's project route and reports its per-function wasm body sizes, so
 * "is any real rho function anywhere near the sizes where the engines'
 * behavior changes" is answered with the toolchain's own output. The vec
 * tie-in compiles the element-wise loop the auto-vectorizer fires on scalar
 * versus vectorized and reports what the pass does to the containing
 * function's emitted body size (its PURPOSE is machine-code quality, the
 * same currency this whole lane trades in).
 *
 * Method: every timed leg runs its configs interleaved round-robin, min of
 * N rounds (>= 10) with re-check rounds whose min must stay within 1.5x the
 * batch min (churn_ok) — the machine runs many lanes concurrently and only
 * within-record ratios and classifications are claims. Validity laws,
 * enforced per leg: the kernel is pure, so every run of a program at a given
 * rep count prints the SAME checksum on both engines and every pad size (the
 * padding never executes), and the per-pass value checksum/reps must agree
 * across every program and engine. No wall number in the record is a claim
 * about the machine; loadavg is recorded.
 *
 * Usage: pnpm build && node lab/tierbudget.mjs [--out lab/results/tierbudget.json]
 *        [--legs=corpus,series,budget,trace,wasmtime,vecdelta] [--smoke]
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, rmSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
const CLI = join(REPO, "packages/cli/dist/cli.js");

const args = parseArgs({
  options: {
    out: { type: "string", default: join(REPO, "lab/results/tierbudget.json") },
    legs: { type: "string", default: "corpus,series,budget,trace,wasmtime,vecdelta" },
    rounds: { type: "string", default: "10" },
    smoke: { type: "boolean", default: false },
  },
});
const SMOKE = args.values.smoke;
const ROUNDS = SMOKE ? 2 : Number(args.values.rounds);
const GUARD_ROUNDS = SMOKE ? 1 : 3;
const LEGS = new Set(args.values.legs.split(","));

const load0 = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { stdCompileOptions } = await import(pathToFileURL(join(LAB, "common.mjs")).href);

// --- The controlled kernel ----------------------------------------------------
//
// One scalar element-wise i32 kernel (fill, add pass, i64 checksum), compiled
// at four pad counts. Each pad statement sits behind `if p == k` and p is 0
// at every call site: the statements are in the emitted body (the size axis)
// and never execute (the checksum and the executed path are pad-independent —
// enforced below). The pass itself is the ordinary len-bound counting shape,
// so the bounds machinery elides and the emitted body is the plain loop the
// engines actually tier.

const N = 8192;
const SERIES_REPS = 25; // kernel passes per timed batch (V8 series leg)
const SERIES_BATCHES = SMOKE ? 60 : 700;
const TRACE_REPS = 6000; // clock-free program, V8 trace leg
const WASM_REPS_A = 20000; // wasmtime short run
const WASM_REPS_B = 100000; // wasmtime long run
const WASM_REPS_C = 400000; // wasmtime very long run (kb100 only)

const kernelSource = (pad) => `// tier probe: hot kernel, pad=${pad}
fn kernel(a: Array[i32], b: Array[i32], mut c: Array[i32], p: i32) -> i64 {
  let n = a.len();
  let mut i = 0;
  let mut s: i64 = 0;
  let mut t = 12345;
  while i < n {
    c.set(i, a.get(i) + b.get(i));
    s += c.get(i) as i64;
    i += 1;
  }
${Array.from({ length: pad }, (_, k) => `  if p == ${k + 1} {
    t = t * 1664525 + (t >> 7) + (t << 3) - (t ^ 1013904223);
  }`).join("\n")}
  s + (t as i64)
}

fn fill() -> Array[i32] {
  let mut a: Array[i32] = Array.new(${N}, 0);
  let mut i = 0;
  let mut state = 123456789;
  while i < ${N} {
    state = state * 1664525 + 1013904223;
    a.set(i, state >> 8);
    i += 1;
  }
  a
}

fn main() -> i32 {
  let a = fill();
  let b = fill();
  let mut c: Array[i32] = Array.new(${N}, 0);
  let mut s: i64 = 0;
  let mut r = 0;
  while r < {REPS} {
    s += kernel(a, b, c, 0);
    r += 1;
  }
  println(s);
  0
}
`;

const seriesSource = (pad, reps = SERIES_REPS, batches = SERIES_BATCHES) => `// tier probe: per-batch series, pad=${pad}
import "std/clock";

${kernelSource(pad).replace(/fn main\(\) -> i32 \{[\s\S]*$/, `fn main() -> i32 {
  let a = fill();
  let b = fill();
  let mut c: Array[i32] = Array.new(${N}, 0);
  let mut acc: i64 = 0;
  let mut batch = 0;
  while batch < ${batches} {
    let t0 = clock.monotonicMs();
    let mut r = 0;
    while r < ${reps} {
      acc += kernel(a, b, c, 0);
      r += 1;
    }
    let t1 = clock.monotonicMs();
    println(((t1 - t0) * 1000.0) as i64);
    batch += 1;
  }
  println(acc);
  0
}
`)}
`;

// The four size configs; `kernelBodyBytes` is filled in from the compiled
// module (the wasm code section is parsed below) — the honest size axis.
const SIZES = [
  { name: "tiny", pad: 0, target: "~0.5 KiB emitted body" },
  { name: "kb1", pad: 15, target: "~1 KiB emitted body" },
  { name: "kb10", pad: 200, target: "~10 KiB emitted body" },
  { name: "kb100", pad: 2100, target: "~100 KiB emitted body" },
];

// --- Wasm section walker: per-function body sizes -----------------------------

function functionBodySizes(wasm) {
  const u8 = wasm;
  let p = 8; // skip magic + version
  const sizes = [];
  const readLeb = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = u8[p++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
  };
  while (p < u8.length) {
    const sectionId = u8[p++];
    const sectionSize = readLeb();
    const sectionEnd = p + sectionSize;
    if (sectionId === 10) {
      const count = readLeb();
      for (let f = 0; f < count; f++) {
        const bodySize = readLeb();
        sizes.push(bodySize);
        p += bodySize;
      }
    }
    p = sectionEnd;
  }
  return sizes;
}

// Compile a source, verify it and return { wasm, sizes, kernelBytes } — the
// kernel is by construction the module's largest function body. Everything
// goes through the project route with the builtin std dependency (the route
// every host registers), so the series program's std/clock import resolves.
function compileProbe(source, label) {
  const r = compiler.compileProject(source, stdCompileOptions()).result;
  if (!r.ok) {
    throw new Error(`[${label}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  }
  if (!r.rcVerify?.ok) throw new Error(`[${label}] failed the RC balance check`);
  const sizes = functionBodySizes(r.wasm);
  return { wasm: r.wasm, sizes, kernelBytes: Math.max(...sizes) };
}

const sizeConfigs = SIZES.map((s) => ({
  ...s,
  compiled: compileProbe(kernelSource(s.pad).replace("{REPS}", "1"), `size/${s.name}`),
  source: (reps) => kernelSource(s.pad).replace("{REPS}", String(reps)),
}));

const seriesConfigs = SIZES.map((s) => ({
  ...s,
  compiled: compileProbe(seriesSource(s.pad), `series/${s.name}`),
}));

// The kernel's wasm body index: the only body that changes between two pad
// counts of the same program (the padding rides exactly one function). The
// series program's main differs from the reps program's, so each family is
// diffed separately — the record's size axis is the reps-family numbers.
function kernelBodyIndexOf(first, second, label) {
  const a = first.compiled.sizes;
  const b = second.compiled.sizes;
  const diff = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) diff.push(i);
  if (diff.length !== 1) {
    throw new Error(`[${label}] pad diff identified ${diff.length} changing bodies, expected exactly 1: ${diff.join(", ")}`);
  }
  return diff[0];
}

const kernelBodyIndex = kernelBodyIndexOf(sizeConfigs[0], sizeConfigs[1], "reps family");
const seriesKernelBodyIndex = kernelBodyIndexOf(seriesConfigs[0], seriesConfigs[1], "series family");

function kernelBytesOf(cfg, index = kernelBodyIndex) {
  return cfg.compiled.sizes[index];
}

// --- Spawning helpers ----------------------------------------------------------

function runCli(rhoPath, v8Flags = []) {
  const t0 = performance.now();
  const proc = spawnSync(process.execPath, [...v8Flags, CLI, "run", rhoPath], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { wallMs: performance.now() - t0, ...proc };
}

// `useRhoCli` walks the repo's own embedding (`rho run --wasmtime`, which
// compiles the .rho itself and spawns `wasmtime run` on the result);
// otherwise the .wasm is handed to wasmtime directly with extra flags.
function runWasmtime(programPath, wasmFlags = [], useRhoCli = false) {
  const t0 = performance.now();
  const cmd = useRhoCli
    ? [CLI, "run", "--wasmtime", programPath]
    : ["run", ...wasmFlags, programPath];
  const proc = spawnSync(useRhoCli ? process.execPath : "wasmtime", cmd, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { wallMs: performance.now() - t0, ...proc };
}

// The series program prints one integer per batch (microseconds) and then
// the acc checksum. Parse and validate.
function parseSeries(stdout, cfg, batches = SERIES_BATCHES) {
  const lines = stdout.trim().split("\n");
  const checksum = lines.at(-1);
  const series = lines.slice(0, -1).map((l) => {
    const v = Number(l);
    if (!Number.isFinite(v) || v < 0) throw new Error(`[${cfg}] bad batch line: ${JSON.stringify(l)}`);
    return v;
  });
  if (series.length !== batches) {
    throw new Error(`[${cfg}] expected ${batches} batch lines, got ${series.length}`);
  }
  return { batches: series, checksum };
}

// Knee analysis. The steady state is the min of the trailing half; the knee
// is the first batch from which a 15-batch window stays at steady level —
// tested twice, strictly (every batch <= 1.35x steady) and robustly (the
// window's median <= 1.30x steady), because the shared machine throws
// spikes into either reading. kneeTimeUs is the executed cost of staying on
// the slow tier: over every batch before the knee, the amount by which the
// batch exceeded the steady batch, summed.
function analyzeSeries(batches) {
  const steady = Math.min(...batches.slice(Math.floor(batches.length / 2)));
  const median = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  let strict = null;
  let robust = null;
  for (let i = 0; i + 15 <= batches.length; i++) {
    const window = batches.slice(i, i + 15);
    if (strict === null && window.every((v) => v <= steady * 1.35)) strict = i;
    if (robust === null && median(window) <= steady * 1.3) robust = i;
  }
  let kneeTimeUs = null;
  if (robust !== null) {
    kneeTimeUs = batches.slice(0, robust).reduce((acc, v) => acc + Math.max(0, v - steady), 0);
  }
  return {
    steadyUs: steady,
    leadingMinUs: Math.min(...batches.slice(0, Math.floor(batches.length / 2))),
    kneeStrict: strict,
    kneeRobust: robust,
    kneeTimeUs,
  };
}

function minOf(arr) {
  return Math.min(...arr);
}

function medianOf(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// Every leg stamps its own load window: the file-level load_note names the
// last run, the per-leg note names the window each leg's numbers rode.
function legLoad() {
  return `loadavg ${osMod.loadavg().map((v) => v.toFixed(1)).join("/")}`;
}

// --- Leg: corpus (compile-only size survey) ------------------------------------

async function legCorpus() {
  const groups = [];
  const collect = (dir, label, rewrite) => {
    const files = [];
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) continue; // manifest projects and the font data dir are not part of this sweep
      if (name.endsWith(".rho") && !name.endsWith(".test.rho")) files.push(p);
    }
    if (files.length) groups.push({ label, files, rewrite });
  };
  collect(join(REPO, "examples"), "examples", null);
  collect(join(REPO, "lab/kernels"), "lab-kernels", null);
  // The std units import each other bare (`import "time";`) — the same
  // reroute as the tests' `../x` spelling routes them through the builtin
  // std scope for this compile-only sweep.
  collect(join(REPO, "packages", "std", "src"), "std-units", (s) =>
    s.replace(/^import "(?!std\/)([a-z]+)";$/gm, 'import "std/$1";'),
  );
  // The std test programs import their units with `import "../x"` — a
  // spelling only the project driver can route. For this compile-only sweep
  // the same sources compile with the imports rerouted through the builtin
  // std scope (`import "std/x"`); the compiled functions are the same code.
  collect(join(REPO, "std/tests"), "std-tests", (s) =>
    s.replace(/^import "\.\.\/([a-z]+)";$/gm, 'import "std/$1";'),
  );

  const all = [];
  const perFile = {};
  const perGroup = {};
  let failed = 0;
  let total = 0;
  for (const g of groups) {
    let compiledCount = 0;
    for (const file of g.files) {
      total += 1;
      const label = file.slice(REPO.length + 1);
      let source;
      try {
        source = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      if (g.rewrite) source = g.rewrite(source);
      let r;
      try {
        r = compiler.compileProject(source, stdCompileOptions()).result;
      } catch {
        r = { ok: false, diagnostics: [] };
      }
      if (!r.ok || !r.wasm) {
        // A file that does not compile through this plain route (a
        // host-dependent fixture, a unit needing another route) is counted,
        // not fatal.
        failed += 1;
        perFile[label] = { compiled: false };
        continue;
      }
      compiledCount += 1;
      const sizes = functionBodySizes(r.wasm);
      for (const s of sizes) all.push(s);
      perFile[label] = { compiled: true, functions: sizes.length, maxBody: Math.max(...sizes) };
    }
    perGroup[g.label] = { files: g.files.length, compiled: compiledCount };
  }
  all.sort((a, b) => a - b);
  const pick = (q) => all[Math.min(all.length - 1, Math.floor(q * all.length))];
  const histogram = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072].map((t) => ({
    overBytes: t,
    count: all.filter((s) => s > t).length,
  }));
  const perFileMax = Object.fromEntries(
    Object.entries(perFile)
      .filter(([, v]) => v.compiled)
      .sort((a, b) => b[1].maxBody - a[1].maxBody)
      .slice(0, 12),
  );
  return {
    note: "compile-only per-function wasm body-size survey over the repo's real rho sources (examples, lab kernels, the std units themselves, the std test programs with their ../ imports rerouted through the std scope)",
    load: legLoad(),
    groups: perGroup,
    files: total,
    compiled: total - failed,
    notCompiledThroughPlainRoute: failed,
    functions: all.length,
    bodyBytes: {
      median: pick(0.5),
      p90: pick(0.9),
      p99: pick(0.99),
      max: all[all.length - 1],
      histogramOver: histogram,
    },
    perFileMax,
  };
}

// --- Leg: series (V8 knee trace) -----------------------------------------------

async function legSeries(rounds) {
  // Interleaved rounds: the default series for every size, the two ceiling
  // calibrations for every size (--liftoff-only = never leaves Liftoff,
  // --no-liftoff = TurboFan from instantiation), and for two sizes the
  // eager-whole-module configuration (--no-wasm-dynamic-tiering) — the
  // comparison that reads whether a DYNAMICALLY tiered function's TurboFan
  // code is the same quality as an eagerly compiled one.
  const seriesLegConfigs = [
    ...seriesConfigs.map((c) => ({ ...c, flags: [], key: c.name })),
    ...seriesConfigs.flatMap((c) => [
      { ...c, flags: ["--liftoff-only"], key: `${c.name}/liftoff-only` },
      { ...c, flags: ["--no-liftoff"], key: `${c.name}/no-liftoff` },
    ]),
    ...seriesConfigs
      .filter((c) => c.name === "tiny" || c.name === "kb10")
      .map((c) => ({ ...c, flags: ["--no-wasm-dynamic-tiering"], key: `${c.name}/no-dyn-tiering` })),
  ];
  const scratch = mkdtempSync(join(tmpdir(), "rho-tier-series-"));
  const results = new Map();
  try {
    for (const c of seriesLegConfigs) {
      const file = join(scratch, `${c.key.replace("/", "-")}.rho`);
      writeFileSync(file, seriesSource(c.pad));
      c.file = file;
      results.set(c.key, { rounds: [], guard: [], checksum: undefined, lastSeries: null });
    }
    for (let round = 0; round < rounds + GUARD_ROUNDS; round++) {
      const isGuard = round >= rounds;
      for (let i = 0; i < seriesLegConfigs.length; i++) {
        const c = seriesLegConfigs[(i + round) % seriesLegConfigs.length];
        const r = runCli(c.file, c.flags);
        if (r.status !== 0) throw new Error(`[${c.key}] rho run exited ${r.status}: ${r.stderr?.slice(0, 400)}`);
        const parsed = parseSeries(r.stdout, c.key);
        const acc = BigInt(parsed.checksum);
        if (results.get(c.key).checksum !== undefined && results.get(c.key).checksum !== acc) {
          throw new Error(`[${c.key}] checksum moved across rounds: ${results.get(c.key).checksum} -> ${acc}`);
        }
        results.get(c.key).checksum = acc;
        (isGuard ? results.get(c.key).guard : results.get(c.key).rounds).push(analyzeSeries(parsed.batches));
        if (!isGuard) results.get(c.key).lastSeries = parsed.batches;
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const out = {};
  for (const c of seriesLegConfigs) {
    const res = results.get(c.key);
    const batchMin = minOf(res.rounds.map((r) => r.steadyUs));
    const reMin = minOf(res.guard.map((r) => r.steadyUs));
    const knees = res.rounds.filter((r) => r.kneeRobust !== null).map((r) => r.kneeRobust);
    const kneeTimes = res.rounds.filter((r) => r.kneeTimeUs !== null).map((r) => r.kneeTimeUs);
    const lead = minOf(res.rounds.map((r) => r.leadingMinUs));
    if (res.checksum === undefined) throw new Error(`[${c.key}] no rounds recorded`);
    out[c.key] = {
      pad: c.pad,
      flags: c.flags,
      kernelBytes: kernelBytesOf(c, seriesKernelBodyIndex),
      checksum: res.checksum.toString(),
      steadyUsMin: batchMin,
      steadyUsReMin: reMin,
      churn_ok: reMin <= 1.5 * batchMin,
      steadyUsAll: res.rounds.map((r) => r.steadyUs),
      kneeStrictAll: res.rounds.map((r) => r.kneeStrict),
      kneeRobustMedian: knees.length ? medianOf(knees) : null,
      kneeRobustAll: res.rounds.map((r) => r.kneeRobust),
      kneeTimeUsMedian: kneeTimes.length ? medianOf(kneeTimes) : null,
      leadingMinUs: lead,
      slowToSteadyRatio: lead > 0 ? lead / batchMin : null,
      lastSeriesUs: res.lastSeries,
    };
  }
  // The validity law: every config's acc is the same passes x kernel value,
  // and the identified kernel body grows monotonically with the pad.
  const checksums = new Set(seriesLegConfigs.map((c) => out[c.key].checksum));
  if (checksums.size !== 1) {
    throw new Error(`series checksums diverged across pads/flags: ${[...checksums].join(", ")}`);
  }
  const padOrder = seriesLegConfigs.filter((c) => !c.flags.length).map((c) => out[c.key].kernelBytes);
  if (!(padOrder[0] < padOrder[1] && padOrder[1] < padOrder[2] && padOrder[2] < padOrder[3])) {
    throw new Error(`kernel body sizes are not monotonic in the pad: ${padOrder.join(", ")}`);
  }
  return {
    configs: out,
    load: legLoad(),
    checksum: [...checksums][0],
    passes: SERIES_BATCHES * SERIES_REPS,
    batches: SERIES_BATCHES,
    passesPerBatch: SERIES_REPS,
  };
}

// --- Leg: budget sweep (V8 --wasm-tiering-budget) -------------------------------
//
// The flag documents its default (13,000,000) as a "rough approximation of
// bytes executed". To see the budget MOVE the trigger, the batch must be
// small enough that the trigger lands mid-series: one kernel pass per batch
// on the tiny kernel puts the default trigger a few batches in, /4 four
// times earlier, x4 four times later — a clean scaling test of the model.

const BUDGET_BATCHES = 400;

async function legBudget(rounds) {
  const budgets = [
    { key: "b3250000", flag: "--wasm-tiering-budget=3250000" },
    { key: "b13000000-default", flag: null },
    { key: "b52000000", flag: "--wasm-tiering-budget=52000000" },
  ];
  const cfg = seriesConfigs.find((c) => c.name === "tiny");
  const scratch = mkdtempSync(join(tmpdir(), "rho-tier-budget-"));
  const results = new Map();
  try {
    for (const b of budgets) {
      const file = join(scratch, `${b.key}.rho`);
      writeFileSync(file, seriesSource(cfg.pad, 1, BUDGET_BATCHES));
      b.file = file;
      results.set(b.key, { rounds: [], guard: [], checksum: undefined });
    }
    for (let round = 0; round < rounds + GUARD_ROUNDS; round++) {
      const isGuard = round >= rounds;
      for (let i = 0; i < budgets.length; i++) {
        const b = budgets[(i + round) % budgets.length];
        const flags = b.flag ? [b.flag] : [];
        const r = runCli(b.file, flags);
        if (r.status !== 0) throw new Error(`[${b.key}] rho run exited ${r.status}: ${r.stderr?.slice(0, 400)}`);
        const parsed = parseSeries(r.stdout, b.key, BUDGET_BATCHES);
        const acc = BigInt(parsed.checksum);
        if (results.get(b.key).checksum !== undefined && results.get(b.key).checksum !== acc) {
          throw new Error(`[${b.key}] checksum moved across rounds`);
        }
        results.get(b.key).checksum = acc;
        (isGuard ? results.get(b.key).guard : results.get(b.key).rounds).push(analyzeSeries(parsed.batches));
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const out = {};
  for (const b of budgets) {
    const res = results.get(b.key);
    const batchMin = minOf(res.rounds.map((r) => r.steadyUs));
    const reMin = minOf(res.guard.map((r) => r.steadyUs));
    const knees = res.rounds.filter((r) => r.kneeRobust !== null).map((r) => r.kneeRobust);
    const kneeTimes = res.rounds.filter((r) => r.kneeTimeUs !== null).map((r) => r.kneeTimeUs);
    out[b.key] = {
      flag: b.flag,
      steadyUsMin: batchMin,
      churn_ok: reMin <= 1.5 * batchMin,
      kneeRobustMedian: knees.length ? medianOf(knees) : null,
      kneeRobustAll: res.rounds.map((r) => r.kneeRobust),
      kneeTimeUsMedian: kneeTimes.length ? medianOf(kneeTimes) : null,
    };
  }
  const sums = new Set(budgets.map((b) => results.get(b.key).checksum.toString()));
  if (sums.size !== 1) throw new Error(`budget-leg checksums diverged: ${[...sums].join(", ")}`);
  return { size: "tiny", passesPerBatch: 1, batches: BUDGET_BATCHES, load: legLoad(), budgets: out };
}

// --- Leg: trace (--trace-wasm-compilation-times) --------------------------------

const TRACE_RE = /Compiled function \S+#(\d+) using (Liftoff|TurboFan), took ([\d.]+) (μs|ms|s) and .*? bytes; bodysize (\d+) codesize (\d+)/;

function toMs(value, unit) {
  return unit === "μs" ? value / 1000 : unit === "ms" ? value : value * 1000;
}

async function legTrace(repeats) {
  const scratch = mkdtempSync(join(tmpdir(), "rho-tier-trace-"));
  const out = {};
  try {
    // The trace events carry a wasm FUNCTION index; the body walker counts
    // defined bodies, which sit after the module's imported functions. The
    // big configs' kernel bodies are unique sizes in their modules, so they
    // pin the offset; every config shares the import set, so the offset is
    // one number — asserted consistent.
    let offset = null;
    for (const s of sizeConfigs) {
      const file = join(scratch, `${s.name}.rho`);
      writeFileSync(file, s.source(TRACE_REPS));
      const kernelBytes = kernelBytesOf(s);
      const uniqueBody = s.compiled.sizes.filter((v) => v === kernelBytes).length === 1;
      const runs = [];
      // Default runs, one --wasm-sync-tier-up run (with tier-up forced
      // synchronous the TurboFan compile happens on the executing thread at
      // the moment the budget trips, so a sync event where the default run
      // shows none separates "the trigger fired" from "the background
      // compile did not land before the program ended"), and one
      // --no-liftoff run (the kernel compiled with TurboFan eagerly at
      // instantiate — its code size reads whether the eager whole-module
      // compile produces different machine code than the tier-up compile,
      // which the series leg's steady states suggest).
      const attempts = [
        ...Array.from({ length: repeats }, () => ({ flags: ["--trace-wasm-compilation-times"], kind: "default" })),
        { flags: ["--trace-wasm-compilation-times", "--wasm-sync-tier-up"], kind: "sync" },
        { flags: ["--trace-wasm-compilation-times", "--no-liftoff"], kind: "eager" },
      ];
      for (const attempt of attempts) {
        const r = runCli(file, attempt.flags);
        if (r.status !== 0) throw new Error(`[trace/${s.name}] exited ${r.status}: ${r.stderr?.slice(0, 400)}`);
        const checksum = r.stdout.trim().split("\n").filter((l) => /^\d+$/.test(l)).at(-1);
        // V8's wasm compilation trace lands on stdout, mixed with the
        // program's own output; the program prints only numbers, so the
        // "Compiled function" lines unambiguously belong to the trace.
        const events = [];
        for (const line of r.stdout.split("\n")) {
          const m = TRACE_RE.exec(line);
          if (m) {
            events.push({
              funcIndex: Number(m[1]),
              tier: m[2],
              compileMs: toMs(Number(m[3]), m[4]),
              bodySize: Number(m[5]),
              codeSize: Number(m[6]),
            });
          }
        }
        let kernelEvents;
        if (uniqueBody) {
          kernelEvents = events.filter((e) => e.bodySize === kernelBytes);
          for (const e of kernelEvents) {
            const off = e.funcIndex - kernelBodyIndex;
            if (offset === null) offset = off;
            if (offset !== off) throw new Error(`[trace/${s.name}] function-index offset moved: ${offset} -> ${off}`);
          }
        } else {
          if (offset === null) throw new Error("[trace] offset not yet derived when needed");
          kernelEvents = events.filter((e) => e.funcIndex === kernelBodyIndex + offset);
          if (kernelEvents.length && kernelEvents.some((e) => e.bodySize !== kernelBytes)) {
            throw new Error(`[trace/${s.name}] kernel event body ${kernelEvents[0].bodySize} != walker body ${kernelBytes}`);
          }
        }
        if (!kernelEvents.length) {
          throw new Error(`[trace/${s.name}] no compile event for the kernel body (${kernelBytes})`);
        }
        const liftoff = kernelEvents.find((e) => e.tier === "Liftoff");
        const turbofan = kernelEvents.find((e) => e.tier === "TurboFan");
        runs.push({
          checksum,
          kind: attempt.kind,
          kernelFuncIndex: kernelEvents[0].funcIndex,
          kernelCompiledBy: kernelEvents.map((e) => e.tier),
          liftoffMs: liftoff?.compileMs ?? null,
          liftoffCodeSize: liftoff?.codeSize ?? null,
          turbofanMs: turbofan?.compileMs ?? null,
          turbofanCodeSize: turbofan?.codeSize ?? null,
          turbofanEventCount: events.filter((e) => e.tier === "TurboFan").length,
        });
      }
      const checksums = new Set(runs.map((r) => r.checksum));
      if (checksums.size !== 1) throw new Error(`[trace/${s.name}] checksums diverged across repeats`);
      out[s.name] = { kernelBodyIndex, kernelBytes, checksum: [...checksums][0], runs };
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { reps: TRACE_REPS, load: legLoad(), sizes: out };
}

// --- Leg: wasmtime (differential walls) ------------------------------------------
//
// Per size: a zero-rep base program (fill + checksum only) and the reps
// program, each spawned under the repo's own embedding (`rho run --wasmtime`)
// and under a direct `wasmtime run -O opt-level=0` of the same compiled
// bytes. The base subtracts the engine's compile+startup; the per-pass cost
// (wall(reps) - wall(base)) / reps is the reading: it must be flat across
// rep counts and flat against the opt-0 reference for "never tiers in-run"
// to hold.

async function legWasmtime(rounds) {
  const scratch = mkdtempSync(join(tmpdir(), "rho-tier-wasmtime-"));
  const legSizes = ["kb1", "kb10", "kb100"];
  const plans = [];
  try {
    for (const name of legSizes) {
      const s = sizeConfigs.find((c) => c.name === name);
      const baseRho = join(scratch, `${name}-base.rho`);
      writeFileSync(baseRho, s.source(0));
      const baseWasm = join(scratch, `${name}-base.wasm`);
      writeFileSync(baseWasm, compileProbe(s.source(0), `wasmtime/${name}/base`).wasm);
      for (const cfg of ["default", "opt0"]) {
        plans.push({
          key: `${name}/base/${cfg}`,
          name,
          reps: 0,
          kind: "base",
          cli: cfg === "default",
          rhoPath: baseRho,
          wasmPath: baseWasm,
        });
      }
      for (const [repsKey, reps] of [["A", WASM_REPS_A], ["B", WASM_REPS_B]]) {
        const rhoPath = join(scratch, `${name}-${repsKey}.rho`);
        writeFileSync(rhoPath, s.source(reps));
        const wasmPath = join(scratch, `${name}-${repsKey}.wasm`);
        writeFileSync(wasmPath, compileProbe(s.source(reps), `wasmtime/${name}/${repsKey}`).wasm);
        for (const cfg of ["default", "opt0"]) {
          plans.push({
            key: `${name}/${repsKey}/${cfg}`,
            name,
            reps,
            kind: "reps",
            cli: cfg === "default",
            rhoPath,
            wasmPath,
          });
        }
      }
    }
    // The very long run: kb100 only — maximal chance for tier-up to show.
    {
      const s = sizeConfigs.find((c) => c.name === "kb100");
      const rhoPath = join(scratch, `kb100-C.rho`);
      writeFileSync(rhoPath, s.source(WASM_REPS_C));
      const wasmPath = join(scratch, `kb100-C.wasm`);
      writeFileSync(wasmPath, compileProbe(s.source(WASM_REPS_C), `wasmtime/kb100/C`).wasm);
      for (const cfg of ["default", "opt0"]) {
        plans.push({
          key: `kb100/C/${cfg}`,
          name: "kb100",
          reps: WASM_REPS_C,
          kind: "long",
          cli: cfg === "default",
          rhoPath,
          wasmPath,
        });
      }
    }
    const results = new Map();
    for (const p of plans) results.set(p.key, { walls: [], guard: [], checksums: new Set() });
    const longRounds = SMOKE ? 2 : ROUNDS;
    for (let round = 0; round < rounds + GUARD_ROUNDS; round++) {
      const isGuard = round >= rounds;
      for (let i = 0; i < plans.length; i++) {
        const p = plans[(i + round) % plans.length];
        if (p.kind === "long" && round >= longRounds) continue;
        const r = runWasmtime(p.cli ? p.rhoPath : p.wasmPath, p.cli ? [] : ["-O", "opt-level=0"], p.cli);
        if (r.status !== 0) {
          throw new Error(`[${p.key}] wasmtime exited ${r.status}: ${r.stderr?.slice(0, 300)}`);
        }
        const checksum = r.stdout.trim();
        results.get(p.key).checksums.add(checksum);
        (isGuard ? results.get(p.key).guard : results.get(p.key).walls).push(r.wallMs);
      }
    }
    const out = {};
    for (const p of plans) {
      const res = results.get(p.key);
      if (res.checksums.size !== 1) throw new Error(`[${p.key}] checksums diverged across rounds`);
      const batchMin = minOf(res.walls);
      const reMin = res.guard.length ? minOf(res.guard) : null;
      out[p.key] = {
        engineConfig: p.cli ? "rho run --wasmtime (wasmtime run defaults)" : "wasmtime run -O opt-level=0",
        reps: p.reps,
        kind: p.kind,
        wallMinMs: batchMin,
        wallReMinMs: reMin,
        churn_ok: reMin === null ? null : reMin <= 1.5 * batchMin,
        wallsAll: res.walls,
        checksum: [...res.checksums][0],
      };
    }
    return { plans: out, reps: { A: WASM_REPS_A, B: WASM_REPS_B, C: WASM_REPS_C }, rounds, longRounds, load: legLoad() };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// --- Leg: the vectorizer's own size delta (tie-in) --------------------------------

function vecSizeDelta() {
  // The exact shapes lab/vec-ab.mjs's autovec mode compiles: the element-wise
  // loop with a constant bound (the pass refuses it — stays scalar) versus
  // the len-bound spelling (the pass fires, 4-wide windows).
  const src = (bound) => `// vec size tie-in
fn main() -> i32 {
  let n = 4194304;
  let mut a: Array[f32] = Array.new(n, 0.0);
  let mut b: Array[f32] = Array.new(n, 0.0);
  let mut c: Array[f32] = Array.new(n, 0.0);
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    a.set(i, (((state >> 8) & 65535) as f32) / 32768.0 - 1.0);
    b.set(i, (((state >> 12) & 65535) as f32) / 65536.0);
    i += 1;
  }
  let m = a.len();
  let mut j = 0;
  while j < ${bound} {
    c.set(j, a.get(j) + b.get(j));
    j += 1;
  }
  let mut sum: i64 = 0;
  let mut k = 0;
  while k < n {
    sum += c.get(k).toBits() as i64;
    k += 1;
  }
  println(sum);
  0
}
`;
  const scalar = compileProbe(src("n"), "vec/scalar");
  const vec = compileProbe(src("m"), "vec/vec");
  // The loop's body: the only body the two spellings change (the pass fires
  // on exactly the len-bound side, asserted through the IR's window calls).
  const diffIdx = [];
  for (let i = 0; i < Math.min(scalar.sizes.length, vec.sizes.length); i++) {
    if (scalar.sizes[i] !== vec.sizes[i]) diffIdx.push(i);
  }
  if (diffIdx.length !== 1) throw new Error(`vec tie-in: ${diffIdx.length} bodies differ, expected 1`);
  const hasWindowCalls = (ir) => {
    let n = 0;
    const walk = (instrs) => {
      for (const ins of instrs) {
        if (ins.k === "call" && ins.func.startsWith("rho_simd_")) n += 1;
        if (ins.k === "while") {
          walk(ins.condInstrs);
          walk(ins.body);
        }
        if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        }
      }
    };
    for (const f of ir.funcs) walk(f.body);
    return n;
  };
  const scalarR = compiler.compileProject(src("n"), stdCompileOptions()).result;
  const vecR = compiler.compileProject(src("m"), stdCompileOptions()).result;
  if (!scalarR.ok || !vecR.ok) throw new Error("vec tie-in failed to compile");
  if (hasWindowCalls(scalarR.ir) !== 0) throw new Error("vec tie-in: the scalar side unexpectedly carries window calls");
  if (hasWindowCalls(vecR.ir) === 0) throw new Error("vec tie-in: the len-bound side did not fire");
  return {
    note: "the auto-vectorizer's own size effect: the same element-wise loop, scalar spelling versus the pass's 4-wide output (the differing body carries fill + loop + checksum)",
    load: legLoad(),
    scalarLoopBody: scalar.sizes[diffIdx[0]],
    vecLoopBody: vec.sizes[diffIdx[0]],
    scalarModuleBytes: scalar.wasm.length,
    vecModuleBytes: vec.wasm.length,
  };
}

// --- Cross-leg validity ------------------------------------------------------------
//
// The kernel is pure: checksum == passes x perPass on every program and
// engine. All timed legs' checksums must agree on that per-pass value.

function crossCheckChecksums(record) {
  const perPass = [];
  if (record.series) perPass.push(["series", BigInt(record.series.checksum) / BigInt(record.series.passes)]);
  if (record.trace) {
    for (const [name, v] of Object.entries(record.trace.sizes)) {
      perPass.push([`trace/${name}`, BigInt(v.checksum) / BigInt(record.trace.reps)]);
    }
  }
  if (record.wasmtime_leg) {
    for (const [key, v] of Object.entries(record.wasmtime_leg.plans)) {
      if (v.reps > 0) perPass.push([`wasmtime/${key}`, BigInt(v.checksum) / BigInt(v.reps)]);
    }
  }
  const values = new Map();
  for (const [label, value] of perPass) {
    const first = values.get(value.toString());
    if (first === undefined) values.set(value.toString(), label);
    else if (first !== label.split("/")[0]) {
      // keep going; the final check is below
    }
  }
  if (values.size === 0) return null; // no timed leg in this run
  if (values.size !== 1) {
    throw new Error(`per-pass checksums disagree across legs/engines: ${JSON.stringify([...values])}`);
  }
  return [...values.keys()][0];
}

// --- Assemble ----------------------------------------------------------------------

async function main() {
  const version = spawnSync(process.execPath, ["--version"], { encoding: "utf8" }).stdout.trim();
  const wasmtimeVersion = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).stdout.trim() || null;

  let record = {};
  try {
    record = JSON.parse(readFileSync(args.values.out, "utf8"));
  } catch {
    record = {};
  }
  record.date = new Date().toISOString().slice(0, 10);
  record.machine =
    "M4 Pro (macOS, arm64), shared machine, many lanes concurrent — walls provisional, within-record ratios and classifications only";
  record.node = version;
  record.wasmtime = wasmtimeVersion;
  record.v8_flags_noted = {
    wasm_tiering_budget_default: 13000000,
    wasm_tiering_budget_doc: "rough approximation of bytes executed",
    wasm_inlining_max_size_default: 500,
    wasm_inlining_max_size_doc: "maximum function size (in wire bytes) that may be inlined",
  };
  record.method =
    "lab/tierbudget.mjs — a controlled hot element-wise kernel compiled at four emitted body sizes " +
    "(padding behind never-taken runtime branches: in the body, absent from the executed path; the " +
    "checksum law proves it never runs, on both engines and every flag config). Legs: corpus " +
    "(compile-only per-function body-size survey over examples, lab kernels, the std units, and the " +
    "std test programs with their ../ imports rerouted through the std scope), series (V8: per-batch " +
    "walls sampled in-process via std/clock; tier-up knee and steady state read against per-size " +
    "--liftoff-only and --no-liftoff ceilings plus --no-wasm-dynamic-tiering on two sizes; interleaved " +
    "rounds, min-of-N >= 10, re-check churn guard), budget (the tiering-budget sweep on the tiny " +
    "kernel at one pass per batch, so the /4 and x4 budgets move the trigger inside the series), " +
    "trace (--trace-wasm-compilation-times: per-function tier, compile time, native codesize; one " +
    "--wasm-sync-tier-up run separates a fired trigger from a background compile that never landed), " +
    "wasmtime (whole-spawn walls under `rho run --wasmtime` vs a direct `wasmtime run -O opt-level=0` " +
    "of the same compiled bytes, zero-rep base subtracting compile+startup, rep counts 20k/100k/400k; " +
    "--profile=guest was tried first and writes nothing in this wasmtime build), vecdelta (what the " +
    "auto-vectorizer does to the containing function's emitted body size). Every timed leg interleaves " +
    "its configs round-robin, min of N >= 10 with re-check rounds at 1.5x; every leg's checksum law " +
    "ties all pads, flags and engines to one per-pass value. This is a TIER-UP PERFORMANCE lane: " +
    "emitted byte counts are the controlled size axis, never a cost being optimized.";
  record.load_note = `loadavg start ${load0.map((v) => v.toFixed(1)).join("/")}`;

  if (LEGS.has("corpus")) {
    console.log("== corpus leg ==");
    record.corpus = await legCorpus();
    console.log(
      `files=${record.corpus.compiled}/${record.corpus.files} functions=${record.corpus.functions} ` +
        `median=${record.corpus.bodyBytes.median}B p90=${record.corpus.bodyBytes.p90}B p99=${record.corpus.bodyBytes.p99}B max=${record.corpus.bodyBytes.max}B`,
    );
  }

  record.sizes = Object.fromEntries(
    sizeConfigs.map((c) => [
      c.name,
      { pad: c.pad, kernelBodyBytes: kernelBytesOf(c), moduleBytes: c.compiled.wasm.length },
    ]),
  );
  console.log("kernel body sizes:", JSON.stringify(record.sizes));

  if (LEGS.has("series")) {
    console.log("== series leg ==");
    record.series = await legSeries(ROUNDS);
    for (const [key, v] of Object.entries(record.series.configs)) {
      console.log(
        `${key.padEnd(20)} body=${String(v.kernelBytes).padStart(6)}B steady=${v.steadyUsMin.toFixed(0)}us ` +
          `knee=${v.kneeRobustMedian} churn_ok=${v.churn_ok} slow/steady=${v.slowToSteadyRatio?.toFixed(2) ?? "-"}`,
      );
    }
  }

  if (LEGS.has("budget")) {
    console.log("== budget leg ==");
    record.budget = await legBudget(ROUNDS);
    for (const [key, v] of Object.entries(record.budget.budgets)) {
      console.log(`${key.padEnd(20)} steady=${v.steadyUsMin.toFixed(0)}us knee=${v.kneeRobustMedian} churn_ok=${v.churn_ok}`);
    }
  }

  if (LEGS.has("trace")) {
    console.log("== trace leg ==");
    record.trace = await legTrace(SMOKE ? 1 : 2);
    for (const [key, v] of Object.entries(record.trace.sizes)) {
      const r = v.runs.find((x) => x.kind === "default");
      const sync = v.runs.find((x) => x.kind === "sync");
      const eager = v.runs.find((x) => x.kind === "eager");
      console.log(
        `${key.padEnd(6)} body=${String(v.kernelBytes).padStart(6)}B liftoff=${r.liftoffMs?.toFixed(2) ?? "-"}ms ` +
          `(code=${r.liftoffCodeSize ?? "-"}B) tierupTurbofan=${r.turbofanMs?.toFixed(2) ?? "-"}ms (code=${r.turbofanCodeSize ?? "-"}B) ` +
          `sync=${sync?.turbofanMs?.toFixed(2) ?? "-"}ms eagerTurbofan=${eager?.turbofanMs?.toFixed(2) ?? "-"}ms ` +
          `(code=${eager?.turbofanCodeSize ?? "-"}B)`,
      );
    }
  }

  if (LEGS.has("wasmtime")) {
    console.log("== wasmtime leg ==");
    record.wasmtime_leg = await legWasmtime(ROUNDS);
    for (const [key, v] of Object.entries(record.wasmtime_leg.plans)) {
      console.log(
        `${key.padEnd(20)} reps=${String(v.reps).padStart(6)} wall=${v.wallMinMs.toFixed(0)}ms churn_ok=${v.churn_ok} [${v.engineConfig}]`,
      );
    }
  }

  if (LEGS.has("vecdelta")) {
    console.log("== vecdelta leg ==");
    record.vecdelta = vecSizeDelta();
    console.log(
      `scalar loop body=${record.vecdelta.scalarLoopBody}B vec loop body=${record.vecdelta.vecLoopBody}B ` +
        `(module ${record.vecdelta.scalarModuleBytes} -> ${record.vecdelta.vecModuleBytes}B)`,
    );
  }

  record.perPassChecksum = crossCheckChecksums(record);
  console.log(`per-pass checksum (all timed legs, both engines): ${record.perPassChecksum}`);

  record.load_note += ` end ${osMod.loadavg().map((v) => v.toFixed(1)).join("/")}`;
  if (!SMOKE) {
    writeFileSync(args.values.out, JSON.stringify(record, null, 1) + "\n");
    console.log(`wrote ${args.values.out}`);
  }
}

await main();
