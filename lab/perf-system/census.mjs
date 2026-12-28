#!/usr/bin/env node
/**
 * THE CENSUS — the numerical performance system's single entry.
 *
 *   node lab/perf-system/census.mjs [--rounds 3] [--warmups 2]
 *        [--wasmtimeRounds 3] [--families a,b] [--ops x,y] [--skipWasmtime]
 *        [--smoke] [--plant <cfg-substring>] [--out <dir>]
 *        [--contractOnly <record.json>] [--check <record.json>]
 *        [--verdict <record.json>] [--plant <cfg-substring>]
 *
 * What one run answers, in order:
 *
 * 1. The V8 phase: for every family in the registry (kernels families
 *    and ndarray paths), compile the family driver under the default
 *    build (the SIMD-enabled tier) and under `features: []` (the
 *    SIMD-off scalar twin), instantiate both in-process, verify the
 *    laws (byte-identical checksum tails across builds AND engines,
 *    the JS TypedArray twin's values against the rho line, live
 *    objects zero after every pass), then take the calibrated
 *    interleaved min-of-rounds per config per arm — the two rho arms
 *    and the JS arm riding the same rounds and the same clock.
 * 2. The probes (still V8): the compiler-side tax loops — the
 *    local-binding plain loop against the field-path, parameter-bound,
 *    per-call-trait and integer-division spellings — measured in the
 *    same rounds; these are the evidence the gap attribution tags rows
 *    with.
 * 3. The wasmtime phase (separate rounds — the harness refuses to
 *    interleave the engines): the same modules re-run per engine round,
 *    min-of-rounds per config, calibration recorded host-side.
 * 4. The host boundary leg: a large array in and out by copy and by
 *    zero-copy view (lab/results/perf-hostbound.json).
 * 5. The contract table + the gap-to-row mapping, generated FROM the
 *    measurements (perf-contract.json + perf-contract.md), with every
 *    promise row marked by the group's rule and every promise miss
 *    either carrying its gap tag or filed as a finding.
 *
 * The verdict mode (`--verdict <record.json>`) is the consumption side
 * of all of it and the release gate's path: it loads a committed
 * record, regenerates the contract from it (never from the committed
 * table files), judges the promise rows by the group's rule, and
 * prints one tally line the gate's verify reads. No measurement, no
 * machine gate, no compiler build — the record on disk is the whole
 * input — so the gate could not run only when the record cannot be
 * read, and that reads red, never green. With `--plant <cfg-substring>`
 * the named readings' scalar arm scales 1.5x in memory before the
 * judgment: the planted breach the gate must turn red (the proof rides
 * in tools/release-gates.test.mjs).
 *
 * Everything a lane launches runs under the memory-bounded runner:
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout <sec> -- node lab/perf-system/census.mjs
 *
 * The engines never share a phase: all V8 work completes before the
 * first wasmtime spawn, so neither engine's calibration can read the
 * other's load window.
 *
 * Replaces lab/results/kernelcons.json and lab/results/nnmig.json's
 * definitions (both marked supersededBy this record): the consumer
 * section below is ONE definition — the whole public call, both sides
 * allocated the same way — judged per row.
 */

import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..", "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    warmups: { type: "string", default: "2" },
    wasmtimeRounds: { type: "string", default: "3" },
    families: { type: "string", default: "" },
    ops: { type: "string", default: "" },
    skipWasmtime: { type: "boolean", default: false },
    smoke: { type: "boolean", default: false },
    plant: { type: "string", default: "" },
    out: { type: "string", default: join(REPO, "lab/results") },
    contractOnly: { type: "string", default: "" },
    check: { type: "string", default: "" },
    verdict: { type: "string", default: "" },
    resume: { type: "string", default: "" },
    wasmtimeOnly: { type: "string", default: "" },
    rustRef: { type: "boolean", default: false },
    rustOnly: { type: "string", default: "" },
    rustWasm: { type: "string", default: "" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = Number(args.values.warmups);
const WASMTIME_ROUNDS = Number(args.values.wasmtimeRounds);
const SMOKE = args.values.smoke;
const OUT = resolve(args.values.out);
// The byte cache: the same generated source under the same build
// compiles to the same module by construction (the driver generator is
// deterministic in the registry), so the wasmtime phase reuses the V8
// phase's bytes and the census pays each family's compile once.
// Declared before the early-exit modes, whose compileSource calls
// reach it.
const wasmCache = new Map();
const loadStart = osMod.loadavg();

// --verdict: the promise floors judged from a committed record — the
// release gate's verdict path. It sits before the compiler import on
// purpose: the record on disk is the whole input, so the mode needs no
// built tree, no measurement and no machine gate (the calibration and
// saturation refusals below guard readings, not judgments over
// committed ones). The output ends in ONE tally line the gate's verify
// reads — `PROMISE rows=<n> pass=<p> miss=<m> unmeasured=<u>
// findings=<f>` — with a `promise-miss`/`promise-unmeasured` line per
// missed floor naming its row. Exit 0 whenever the tally prints (the
// tally is the truth; the gate is the judge), 1 when the record cannot
// be read: an unrun gate is red, never green.
if (args.values.verdict) {
  const { generate, judgePromises } = await import(pathToFileURL(join(LAB, "contract.mjs")).href);
  const recordPath = resolve(args.values.verdict);
  let record;
  try {
    record = JSON.parse(readFileSync(recordPath, "utf8"));
  } catch (e) {
    process.stdout.write(`VERDICT-UNREADABLE: the census record cannot be read at ${recordPath} (${e.message}) — an unrun gate is red, never green\n`);
    process.exit(1);
  }
  if (!record.families || Object.keys(record.families).length === 0) {
    process.stdout.write(`VERDICT-UNREADABLE: the record at ${recordPath} carries no families — an unrun gate is red, never green\n`);
    process.exit(1);
  }
  if (args.values.plant) {
    const rows = applyPlant(record, args.values.plant);
    log(`plant: '${args.values.plant}' scaled ${rows} reading(s)' scalar arm 1.5x in memory (nothing written to disk)`);
  }
  const judged = generate(record);
  const v = judgePromises(judged.contract.rows);
  log(`verdict: ${recordPath} (measured ${record.date ?? "unknown date"}, ${Object.keys(record.families).length} families)`);
  for (const line of v.lines) log(line);
  log(`PROMISE rows=${judged.contract.rows.length} pass=${v.pass.length} miss=${v.miss.length} unmeasured=${v.unmeasured.length} findings=${(judged.contract.findings ?? []).length}`);
  process.exit(0);
}

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);
const { diskResolver } = await import(pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href);
const { repoDependencyTable } = await import(pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href);
const { calibrationReading, SATURATION_LOADAVG_PER_CORE } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

const { buildFamilies, EW_SIZES, repsFor, seedsFor } = await import(pathToFileURL(join(LAB, "registry.mjs")).href);
const { familyDriverSource, parseDriverStdout } = await import(pathToFileURL(join(LAB, "drivers.mjs")).href);
const timing = await import(pathToFileURL(join(LAB, "timing.mjs")).href);
const contract = await import(pathToFileURL(join(LAB, "contract.mjs")).href);
const hostbound = await import(pathToFileURL(join(LAB, "hostbound.mjs")).href);
const rustarms = await import(pathToFileURL(join(LAB, "rustarms.mjs")).href);

const compileScope = [{ dir: "/perf-system", dependencies: repoDependencyTable() }];

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

// ------------------------------------------------------------ modes --

// --check: regenerate the contract from a committed record and compare
// byte for byte with the committed table files — the drift guard.
if (args.values.check) {
  const recordPath = resolve(args.values.check);
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const regenerated = contract.generate(record);
  const tablePath = join(REPO, "lab/results/perf-contract.json");
  const mdPath = join(REPO, "lab/results/perf-contract.md");
  let committedJson;
  let committedMd;
  try {
    committedJson = readFileSync(tablePath, "utf8");
    committedMd = readFileSync(mdPath, "utf8");
  } catch {
    process.stdout.write(`DRIFT: the committed contract table is missing (${tablePath} or ${mdPath}) — run the census first\n`);
    process.exit(1);
  }
  const jsonOk = committedJson === `${JSON.stringify(regenerated.contract, null, 2)}\n`;
  const mdOk = committedMd === regenerated.markdown;
  if (!jsonOk || !mdOk) {
    process.stdout.write(`DRIFT: the committed contract table does not match the record\n  perf-contract.json: ${jsonOk ? "match" : "DRIFT"}\n  perf-contract.md: ${mdOk ? "match" : "DRIFT"}\n`);
    process.exit(1);
  }
  const findings = regenerated.contract.findings ?? [];
  process.stdout.write(`contract table matches the record; findings: ${findings.length}\n`);
  process.exit(0);
}

// --contractOnly: regenerate the contract files from a record.
if (args.values.contractOnly) {
  const record = JSON.parse(readFileSync(resolve(args.values.contractOnly), "utf8"));
  const regenerated = contract.generate(record);
  writeContractFiles(OUT, regenerated);
  log(`contract regenerated into ${OUT}`);
  process.exit(0);
}


// --wasmtimeOnly: the wasmtime phase alone against a committed census
// record (the V8 phase's readings stay as committed; the engines run
// in their own phase by construction here).
if (args.values.wasmtimeOnly) {
  const recordPath = resolve(args.values.wasmtimeOnly);
  const rec = JSON.parse(readFileSync(recordPath, "utf8"));
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 15000 });
  const version = probe.status === 0 ? probe.stdout.trim().split("\n")[0] : null;
  if (!version) {
    process.stdout.write("SKIP: wasmtime not on PATH — the engine rows carry the named skip\n");
    process.exit(3);
  }
  const families = buildFamilies().filter((f) => !f.probeFamily && rec.families[f.id]);
  log(`wasmtime phase for ${families.length} families (${version})`);
  const wtCal = [];
  // The standalone phase parses its own ops filter (the shared one is
  // declared further down, after the early-exit blocks).
  const wtOpFilter = args.values.ops ? args.values.ops.split(",").map((s) => s.trim()) : null;
  for (const family of families) {
    const genOn = familyDriverSource(family, null, { opFilter: wtOpFilter });
    const genOff = familyDriverSource(family, { features: [] }, { opFilter: wtOpFilter });
    if (!genOn || !genOff) continue;
    const onWasm = compileSource(genOn.source, `${family.id}-on`, null);
    const offWasm = compileSource(genOff.source, `${family.id}-off`, { features: [] });
    log(`  ${family.id}: wasmtime`);
    const res = timing.measureFamilyWasmtime({
      family,
      onWasm,
      offWasm,
      rounds: WASMTIME_ROUNDS,
      calibrate: calibration,
      log,
    });
    rec.families[family.id].wasmtime = {
      mins: res.mins,
      rounds: res.rounds,
      engine: "wasmtime",
    };
    wtCal.push(...res.rounds.map((r) => r.cal));
  }
  rec.engines.wasmtime = {
    name: version,
    rounds: WASMTIME_ROUNDS,
    calibrationRatios: wtCal,
    phase: "separate from the V8 phase (no interleaved engine legs)",
    retakenAt: new Date().toISOString().slice(0, 10),
  };
  writeFileSync(recordPath, `${JSON.stringify(rec, null, 2)}\n`);
  const regenerated = contract.generate(rec);
  writeContractFiles(OUT, regenerated);
  log(`wasmtime rows committed into ${recordPath}`);
  process.exit(0);
}

// --rustOnly: the Rust reference phase alone against a committed census
// record — the compute-heavy rows' floor-3 band measured from the
// prebuilt lab/rust module WITHOUT re-taking any rho reading (the
// committed V8/wasmtime readings stay exactly as they are; the phase
// only adds each family's `rust` block and regenerates the contract).
// The band's floor is judged per row in the contract's reference
// column from this data; rows the module carries no arm for keep their
// `reference pending` state.
if (args.values.rustOnly) {
  const recordPath = resolve(args.values.rustOnly);
  const rec = JSON.parse(readFileSync(recordPath, "utf8"));
  const rust = rustarms.loadRustArms(args.values.rustWasm || undefined);
  if (!rust) {
    process.stdout.write("SKIP: the prebuilt Rust reference module is missing — build lab/rust first (cargo build --release --offline --target wasm32-unknown-unknown); rows keep reference pending\n");
    process.exit(3);
  }
  const cal = calibrationReading();
  if (cal.verdict !== "healthy") {
    process.stdout.write(`SKIP: the calibration kernel read ${cal.observedMs.toFixed(1)}ms against the ${cal.referenceMs.toFixed(1)}ms quiet anchor (ratio ${cal.ratio.toFixed(2)}x) — the rust phase refuses a misbiased window like every other\n`);
    process.exit(3);
  }
  const allFamilies = buildFamilies().filter((f) => !f.probeFamily && rec.families[f.id]);
  log(`rust reference phase for ${allFamilies.length} families (${rust.path}, sha256 ${rust.sha256.slice(0, 16)}...)`);
  const phase = await runRustReferencePhase(rec, allFamilies, rust, { rounds: ROUNDS, warmups: WARMUPS, log });
  rec.rust = phase.recordBlock;
  writeFileSync(recordPath, `${JSON.stringify(rec, null, 2)}\n`);
  const regenerated = contract.generate(rec);
  writeContractFiles(OUT, regenerated);
  log(`rust reference rows committed into ${recordPath} (${phase.measured} rows, ${phase.absent} rows keep reference pending)`);
  process.exit(0);
}

// ------------------------------------------------------------ setup --


// --resume: carry a prior partial record's completed families forward
// and measure only the families it lacks (the readings are the
// committed ones; the laws they passed ride beside them).
let priorRecord = null;
if (args.values.resume) {
  priorRecord = JSON.parse(readFileSync(resolve(args.values.resume), "utf8"));
  log(`resume: carrying ${Object.keys(priorRecord.families ?? {}).length} families from ${args.values.resume}`);
}

const famFilter = args.values.families ? args.values.families.split(",").map((s) => s.trim()) : null;
const opFilter = args.values.ops ? args.values.ops.split(",").map((s) => s.trim()) : null;

let families = buildFamilies();
if (famFilter) families = families.filter((f) => famFilter.includes(f.id));
if (SMOKE) {
  // Two tiny kernels end to end: the f64 add row and the f32 dense
  // addInto row, two sizes each, one round, no wasmtime (the smoke's
  // named skip), no probe family.
  families = families.filter((f) => ["kernels-vector-f64", "ndarray-numeric-f32"].includes(f.id));
  families = families.map((f) => ({
    ...f,
    rows: f.rows
      .filter((r) => (f.id === "kernels-vector-f64" ? r.id === "add" : r.id === "addInto"))
      .map((r) => ({ ...r, sizes: r.sizes.includes(8) && r.sizes.includes(4096) ? [8, 4096] : [r.sizes[0]] })),
  }));
}

const saturationBar = SATURATION_LOADAVG_PER_CORE * osMod.cpus().length;
const loadAvg1m = loadStart[0];
if (loadAvg1m >= saturationBar) {
  log(`SKIP: the 1-minute load average ${loadAvg1m.toFixed(2)} sits at or over the saturation bar ${saturationBar.toFixed(0)} — the census refuses a saturated machine (a saturated run kills runners and biases every wall the same way; see the calibration module's header)`);
  process.exit(3);
}
const cal0 = calibrationReading();
if (cal0.verdict !== "healthy") {
  log(`SKIP: the calibration kernel read ${cal0.observedMs.toFixed(1)}ms against the ${cal0.referenceMs.toFixed(1)}ms quiet anchor (ratio ${cal0.ratio.toFixed(2)}x) — the machine is uniformly slow right now and the census skips rather than record a misbiased run`);
  process.exit(3);
}

function calibration() {
  return calibrationReading();
}

// The byte cache: the same generated source under the same build
// compiles to the same module by construction (the driver generator is
// deterministic in the registry), so the wasmtime phase reuses the V8
// phase's bytes and the census pays each family's compile once.
// Declared before the early-exit modes, whose compileSource calls
// reach it.

function compileSource(source, tag, build) {
  const cacheKey = `${tag}|${build ? JSON.stringify(build) : "default"}`;
  const hit = wasmCache.get(cacheKey);
  if (hit) return hit;
  const project = compiler.compileProject(source, {
    path: `/perf-system/${tag}.rho`,
    scopes: compileScope,
    resolve: diskResolver(),
    ...(build !== undefined && build !== null ? { build } : {}),
  });
  if (!project.result.ok || !project.result.wasm) {
    throw new Error(
      `${tag} failed to compile (build ${build ? "features=[]" : "default"}):\n${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).slice(0, 12).join("\n")}`,
    );
  }
  wasmCache.set(cacheKey, project.result.wasm);
  return project.result.wasm;
}

// ------------------------------------------------------------ V8 phase --

const record = {
  record: "perf-census — the first SIMD-off-versus-JS-TypedArray census over the kernel and ndarray surface",
  date: new Date().toISOString().slice(0, 10),
  wave: "first census (the Rust-wasm band's reference is a later wave; compute-heavy rows are marked reference pending)",
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
    loadAverageAtStart: loadStart.map((v) => Number(v.toFixed(2))).join(" "),
  },
  method: {
    arms: "for every family and row: rho under the default build (the SIMD-enabled tier), the SAME driver compiled with features: [] (the SIMD-off scalar twin), and the hand-written JS TypedArray twin (whole work, allocation included)",
    countingBasis: "one timed run = one pass over the config's reps loop inside the family driver; the fill rides outside the window; per-config in-module monotonic readings (the WASI clock_time_get binding on V8, the same spelling natively under wasmtime) — the process spawn never enters a reading",
    v8: `one instance per arm held across every pass; ${WARMUPS} warm-up passes, then min-of-${ROUNDS} interleaved healthy rounds (order rotated per round), one calibrationReading() between rounds, a round past the ${timing.CALIBRATION_BURST_FACTOR} burst bar poisoned (named in the record, never counted, retried up to two extra passes); the JS arm rides the same rounds in the same process`,
    wasmtime: `engines in SEPARATE phases (the harness refuses to interleave them): the same module bytes, one spawnSync process per arm per round for ${WASMTIME_ROUNDS} rounds, min-of-rounds per config, the in-module reading so the spawn never enters it, calibration recorded host-side`,
    laws: [
      "checksum tails byte-identical across builds AND engines (the ms field is the only variable part) — a divergence is a bug, not a rounding story",
      "the JS twin's ck/cnt/cell verified against the rho line (exact for the integer fields; the print's own rounding covered by a 1e-6 relative tolerance)",
      "live objects == 0 after every V8 pass",
      "only within-record ratios are claims; every absolute wall is provisional under its load and carries the round's calibration ratio",
    ],
    sizes: "small 8/16/64, medium 128/1000, bulk 2050/4096, tail 4095 (elementwise ladder); per-row shapes where the operation names one (matmul 64^3/128^3 plus nonsquare/remainder shapes, fft powers of two, linalg 64^2/128^2, the broadcast shapes)",
    seedLaw: "per-config input seeds derive from (family, op, size) through the same FNV-1a hash both sides inject; the LCG fill mirrors line for line",
  },
  builds: { on: "default (SIMD tier enabled)", off: "features: [] (the SIMD-off scalar twin)" },
  consumer: {
    definition:
      "ONE consumer definition everywhere: the whole public call is the timed unit — shape gates, the call boundary, and the output allocation the call makes ride inside the pass on the rho side; the JS twin does the whole row's work with the SAME allocation shape (an allocating call's twin allocates its fresh output per pass; an Into call's twin writes a preallocated output). Both sides fill their inputs the same LCG way outside the timed window.",
    supersedes: [
      { record: "lab/results/kernelcons.json", reason: "its definitions were per-adoption A/Bs over bare cores; this record times the whole public call one way" },
      { record: "lab/results/nnmig.json", reason: "its hand side allocated by a push per cell; this record allocates both sides the same way" },
    ],
  },
  families: {},
  probes: null,
  engines: { v8: {}, wasmtime: {} },
  hostBoundary: null,
  findings: [],
  plant: null,
};

// The JS twins' setup per config: built once per family, the fill at
// build time, run per round.
function buildJsSetup(family, opFilter, sizeFilter) {
  const map = new Map();
  for (const op of family.rows) {
    if (opFilter && !opFilter.includes(op.id)) continue;
    for (const size of op.sizes) {
      if (sizeFilter && !sizeFilter.includes(size)) continue;
      const reps = typeof op.reps === "function" ? op.reps(size) : repsFor(size);
      const seeds = seedsFor(family.id, op.id, size);
      const setup = op.js(size, seeds);
      const entry = {
        reps,
        ty: op.ty,
        run: (r) => {
          const res = setup.run(r);
          entry.lastValues = res;
          return res;
        },
        // Twins whose body mutates persistent state name a reset; the
        // timing loop calls it outside the timed span so the counting
        // basis matches the rho pass (which re-fills at every main()).
        reset: setup.reset,
        lastValues: null,
      };
      map.set(`${family.id}.${op.id}@n${size}`, entry);
    }
  }
  return map;
}

for (const [fid, pfam] of Object.entries(priorRecord?.families ?? {})) {
  if (!pfam.probeFamily && pfam.mins && Object.keys(pfam.mins).length > 0) {
    record.families[fid] = pfam;
    families = families.filter((f) => f.id !== fid);
  }
}
log(`census: ${families.length} families to measure, ${Object.keys(record.families).length} carried, V8 phase (rounds=${ROUNDS}, warmups=${WARMUPS})`);
const calibrations = [];

for (const family of families) {
  const opFilterFam = opFilter;
  const genOn = familyDriverSource(family, null, { opFilter: opFilterFam });
  const genOff = familyDriverSource(family, { features: [] }, { opFilter: opFilterFam });
  if (!genOn || !genOff) continue;

  const t0 = Date.now();
  const onWasm = compileSource(genOn.source, `${family.id}-on`, null);
  const offWasm = compileSource(genOff.source, `${family.id}-off`, { features: [] });
  const compileMs = Date.now() - t0;

  const jsSetup = buildJsSetup(family, opFilterFam);
  log(`  ${family.id}: ${genOn.configs.length} configs, compiled ${compileMs}ms (features: ${JSON.stringify(compiler.readRhoAbi(onWasm).features)} off: ${JSON.stringify(compiler.readRhoAbi(offWasm).features)})`);

  const res = await timing.measureFamilyV8({
    compiler,
    calibration,
    family,
    onWasm,
    offWasm,
    jsSetup,
    rounds: ROUNDS,
    warmups: WARMUPS,
    log,
  });

  if (!res.laws.tailAgree) throw new Error(`${family.id}: the checksum tails disagree across builds — a divergence is a bug, not a rounding story: ${JSON.stringify((res.laws.tailMismatches ?? []).slice(0, 3))}`);
  if ((res.laws.jsAgree ?? []).length > 0) throw new Error(`${family.id}: the JS twin disagrees with the rho line: ${JSON.stringify(res.laws.jsAgree.slice(0, 3))}`);
  if (res.laws.leaks.some((l) => l !== 0)) throw new Error(`${family.id}: live objects after a pass: ${JSON.stringify(res.laws.leaks)}`);

  record.families[family.id] = {
    title: family.title,
    package: family.package,
    module: family.module,
    dtype: family.dtype,
    probeFamily: family.probeFamily ?? false,
    abiFeatures: { on: compiler.readRhoAbi(onWasm).features, off: compiler.readRhoAbi(offWasm).features },
    engine: "v8",
    mins: res.mins,
    rounds: res.rounds,
    healthyRounds: res.healthyRounds,
    attempts: res.attempts,
    configs: genOn.configs,
  };
  calibrations.push(...res.rounds.map((r) => r.cal));
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "perf-census.partial.json"), `${JSON.stringify(record, null, 2)}\n`);
}

// The probes: the tax loops, same rounds, V8 only (the attribution
// evidence the contract generator tags rows with).
{
  const probeFamily = families.find((f) => f.probeFamily);
  if (probeFamily) {
    const gen = familyDriverSource(probeFamily, { features: [] });
    if (gen) {
      const offWasm = compileSource(gen.source, `probes-off`, { features: [] });
      const jsSetup = buildJsSetup(probeFamily, null);
      log(`  probes: ${gen.configs.length} configs (features=[] scalar twins)`);
      const res = await timing.measureFamilyV8({
        compiler,
        calibration,
        family: probeFamily,
        onWasm: offWasm,
        offWasm: offWasm,
        jsSetup,
        rounds: ROUNDS,
        warmups: WARMUPS,
        log,
      });
      record.probes = {
        build: "features=[]",
        mins: res.mins,
        rounds: res.rounds,
        healthyRounds: res.healthyRounds,
        attempts: res.attempts,
        configs: gen.configs,
      };
    }
  }
}

record.engines.v8 = {
  name: "V8 (Node in-process)",
  rounds: ROUNDS,
  warmups: WARMUPS,
  calibrationRatios: calibrations,
};

// The record rides the disk from here on: the V8 census is committed
// BEFORE the wasmtime phase starts, so a wall that runs out mid-phase
// leaves the V8 census and its contract on disk (the wasmtime rows
// then re-take alone under their own named wall).
{
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "perf-census.json"), `${JSON.stringify(record, null, 2)}\n`);
  const partial = contract.generate(record);
  writeFileSync(join(OUT, "perf-contract.json"), `${JSON.stringify(partial.contract, null, 2)}\n`);
  writeFileSync(join(OUT, "perf-contract.md"), partial.markdown);
  log(`committed the V8 census + contract to ${OUT} (wasmtime phase next)`);
}

// ------------------------------------------------------------ wasmtime phase --

let wasmtimeVersion = null;
if (!args.values.skipWasmtime && !SMOKE) {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 15000 });
  wasmtimeVersion = probe.status === 0 ? probe.stdout.trim().split("\n")[0] : null;
  if (wasmtimeVersion) {
    log(`census: wasmtime phase (${WASMTIME_ROUNDS} rounds, ${wasmtimeVersion}) — engines in their own phase`);
    const wtCal = [];
    for (const family of families) {
      const genOn = familyDriverSource(family, null, { opFilter: opFilter });
      const genOff = familyDriverSource(family, { features: [] }, { opFilter: opFilter });
      if (!genOn || !genOff) continue;
      const onWasm = compileSource(genOn.source, `${family.id}-on`, null);
      const offWasm = compileSource(genOff.source, `${family.id}-off`, { features: [] });
      log(`  ${family.id}: wasmtime`);
      const res = timing.measureFamilyWasmtime({
        family,
        onWasm,
        offWasm,
        rounds: WASMTIME_ROUNDS,
        calibrate: calibration,
        log,
      });
      record.families[family.id].wasmtime = {
        mins: res.mins,
        rounds: res.rounds,
        engine: "wasmtime",
        note: "the sub-64-cell configs' windows are near the spawn-dominated floor is not a concern: the reading is the in-module monotonic delta, the spawn never enters it",
      };
      wtCal.push(...res.rounds.map((r) => r.cal));
    }
    record.engines.wasmtime = {
      name: wasmtimeVersion,
      rounds: WASMTIME_ROUNDS,
      calibrationRatios: wtCal,
      phase: "separate from the V8 phase (no interleaved engine legs)",
    };
  } else {
    record.engines.wasmtime = { skipped: "wasmtime not on PATH", reason: "the engine rows need the wasmtime CLI; the V8 census stands alone" };
    log("  wasmtime not on PATH — the wasmtime rows skip with this named reason");
  }
} else {
  record.engines.wasmtime = SMOKE ? { skipped: "smoke mode" } : { skipped: "--skipWasmtime" };
}

// ------------------------------------------------------------ rust reference --

// The compute-heavy band's floor-3 reference (GEMM, convolution, the
// mixed-precision GEMM, the FFT, the dense factorizations/solves),
// timed from the prebuilt lab/rust module under the same calibrated
// interleaved min-of-rounds law. Every mapped row is verified against
// its JS twin's checksum FIRST (the divergence-is-a-bug law the other
// arms keep); a row the module carries no arm for keeps its
// `reference pending` contract state.
if (args.values.rustRef && !SMOKE) {
  const rust = rustarms.loadRustArms(args.values.rustWasm || undefined);
  if (!rust) {
    record.rust = {
      skipped: "the prebuilt Rust reference module is missing",
      reason: "floor 3's band needs the prebuilt lab/rust module (cargo build --release --offline --target wasm32-unknown-unknown, or refresh lab/rust/prebuilt/lab-kernels.wasm); the compute-heavy rows keep reference pending",
    };
    log("  rust reference: SKIP — the prebuilt lab/rust module is missing (rows keep reference pending)");
  } else {
    log(`census: rust reference phase (${ROUNDS} rounds, ${rust.path.split("/").pop()} sha256 ${rust.sha256.slice(0, 16)}...)`);
    const phase = await runRustReferencePhase(record, families, rust, { rounds: ROUNDS, warmups: WARMUPS, log });
    record.rust = phase.recordBlock;
    log(`  rust reference: ${phase.measured} rows measured, ${phase.absent} rows keep reference pending`);
  }
}

// ------------------------------------------------------------ plant --

if (args.values.plant) {
  // One switch forces a named row's scalar arm slower in the record —
  // the planted breach the gate must read red.
  const planted = applyPlant(record, args.values.plant);
  log(`  planted breach on ${planted} rows matching '${args.values.plant}'`);
}

// ------------------------------------------------------------ host boundary --

if (!SMOKE) {
  log(`census: host boundary leg (copy vs zero-copy view)`);
  record.hostBoundary = await hostbound.measure({ compiler, log });
  // The boundary stands alone as its own record too: the copy door and
  // the zero-copy view door per byte, with the law beside them.
  writeFileSync(
    join(OUT, "perf-hostbound.json"),
    `${JSON.stringify({
      record: "perf-hostbound",
      date: new Date().toISOString().slice(0, 10),
      module: record.hostBoundary.module,
      law: record.hostBoundary.law,
      sizes: record.hostBoundary.sizes,
    }, null, 2)}\n`,
  );
  log(`wrote ${join(OUT, "perf-hostbound.json")}`);
} else {
  record.hostBoundary = { skipped: "smoke mode" };
}

// ------------------------------------------------------------ contract + write --

mkdirSync(OUT, { recursive: true });
const censusPath = join(OUT, "perf-census.json");
writeFileSync(censusPath, `${JSON.stringify(record, null, 2)}\n`);
log(`wrote ${censusPath}`);

const regenerated = contract.generate(record);
writeContractFiles(OUT, regenerated);

const promiseMisses = (regenerated.contract.rows ?? []).filter((r) => r.promise && r.verdicts.parity.verdict !== "pass");
log(`contract: ${regenerated.contract.rows.length} rows, promise-parity misses: ${promiseMisses.length}, findings: ${(regenerated.contract.findings ?? []).length}`);

process.exit(0);

function writeContractFiles(dir, regenerated) {
  writeFileSync(join(dir, "perf-contract.json"), `${JSON.stringify(regenerated.contract, null, 2)}\n`);
  writeFileSync(join(dir, "perf-contract.md"), regenerated.markdown);
  log(`wrote ${join(dir, "perf-contract.json")}`);
  log(`wrote ${join(dir, "perf-contract.md")}`);
}

/** The Rust reference phase over one record and a family list: verify
 * every mapped row's checksum against its JS twin (throw on a
 * divergence — a bug, never a rounding story), then take the
 * calibrated interleaved min-of-rounds per row. Answers the per-family
 * `rust` blocks and the record-level block (module provenance + the
 * phase's method note). Rows without a mapped arm are counted absent —
 * their contract state stays `reference pending`. */
async function runRustReferencePhase(record, familyList, rust, { rounds, warmups, log }) {
  let measured = 0;
  let absent = 0;
  const recordBlock = {
    module: {
      name: "lab-kernels (the lab/rust crate's wasm32-unknown-unknown release build)",
      path: rust.path,
      sha256: rust.sha256,
    },
    method: `the export call alone is the timed unit (performance.now around it, the JS arm's clock), ${warmups} warm-up passes then min-of-${rounds} interleaved rounds, one calibrationReading between rounds, a round past the ${rustarms.CALIBRATION_BURST_FACTOR} burst bar poisoned and retried up to two extra passes; every row's checksum verified against its JS twin at the 1e-6 relative law BEFORE timing (bit-identical expected on every family but the FFT, whose twiddles ride Rust's libm)`,
    rounds,
    warmups,
    families: {},
  };
  for (const family of familyList) {
    const rows = rustarms.rustArmRows([family]);
    if (rows.length === 0) continue;
    log(`  ${family.id}: rust reference (${rows.length} readings)`);
    const mins = {};
    const notes = {};
    let healthy = 0;
    let attempts = 0;
    for (const row of rows) {
      const op = family.rows.find((r) => r.id === row.op);
      // The law first: the arm's values against the JS twin's.
      const v = rustarms.verifyRow(rust, op, row);
      if (v.skipped) {
        absent += 1;
        log(`    ${row.cfgId}: no rust arm — reference pending`);
        continue;
      }
      if (!v.ok) {
        throw new Error(`${row.cfgId}: the Rust reference disagrees with its JS twin: ${JSON.stringify(v.failures)} — a divergence is a bug, not a rounding story`);
      }
      const m = rustarms.measureRow({ rust, op, row, rounds, warmups, calibrate: calibration, log });
      mins[row.cfgId] = { ms: m.ms, rounds: m.rounds, healthyRounds: m.healthyRounds, attempts: m.attempts };
      notes[row.cfgId] = m.note;
      healthy = Math.max(healthy, m.healthyRounds);
      attempts = Math.max(attempts, m.attempts);
      measured += 1;
    }
    if (Object.keys(mins).length > 0) {
      record.families[family.id].rust = { mins, notes, healthyRounds: healthy, attempts };
      recordBlock.families[family.id] = Object.keys(mins).length;
    }
  }
  return { recordBlock, measured, absent };
}

/** The plant: scale a named config's scalar-arm reading 1.5x in the
 * record and mark it — the planted breach the gate must read red. The
 * needle is a cfgId substring, so one spelling (the named kernel at one
 * size) plants exactly; the whole-census mode passes a family-wide
 * needle when it wants the band. Nothing is written to disk: the
 * verdict mode applies this to the loaded record in memory, and the
 * full-census mode applies it to the measured record before the final
 * write. Returns the count of planted readings. */
function applyPlant(record, needle) {
  let planted = 0;
  for (const fam of Object.values(record.families)) {
    for (const [cfgId, mins] of Object.entries(fam.mins ?? {})) {
      if (cfgId.includes(needle) && Number.isFinite(mins.off)) {
        mins.off = mins.off * 1.5;
        mins.planted = true;
        planted += 1;
      }
    }
  }
  record.plant = { needle, rows: planted, note: "the named rows' scalar arm is scaled 1.5x in this record — the contract must read them red" };
  return planted;
}
