#!/usr/bin/env node
/**
 * The json kernel cure's A/B: the committed kernel (lab/kernels/json.rho,
 * full 1 MiB document) compiled against TWO std trees — the BEFORE side is
 * master's packages/std/src extracted from the named commit, the AFTER
 * side is the working tree — raced interleaved in one process, with the
 * same kernel's wasmtime spawn leg interleaved beside, and the JS twin
 * measured in the same window for the ratio context.
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 1200 \
 *     -- node lab/jsonkern-ab.mjs [--commit <sha>] [--rounds 12] \
 *     [--out lab/results/jsonkern-ab-<date>.json]
 *
 * The verdict class: calibrated interleaved min-of-rounds. The calibration
 * kernel (packages/compiler/src/calibration.ts, the wall pins' one source
 * of truth) must read machine-fit — a uniformly slow clock refuses the
 * whole run (exit 2, nothing written) — and the 1-minute load average must
 * sit under the walls-retake recipe's quiet bar (1.5) at the start and at
 * every re-read between rounds: this is a measurement record, not a
 * load-robust ranking, so a busy window refuses instead of recording. The
 * V8 leg alternates which side runs first per round; each side's reading
 * is the min across rounds, the checksum re-verified on every run (the
 * identity law: both sides must print the SAME checksum — a divergence
 * fails the run loudly). The wasmtime leg rides the committed spawn
 * protocol (one warm-up spawn per side, then interleaved spawn rounds, the
 * CLI process start inside every timed wall, identically on both sides).
 *
 * THE LOADED WINDOW — an explicit operator override, the tree's
 * RHO_WALLPINS=1 precedent (lab/compiletime-ab.mjs spells the same law):
 * `--loaded-window` forces past ONLY the load bar (at the start and at the
 * between-round re-reads, which record their readings instead of
 * refusing), never past the clock calibration — parallel load only ever
 * inflates a reading, so the interleaved min rides the quietest round the
 * window offered. A loaded take names itself: the record carries
 * `window: "loaded-window"` with every gate reading, and its ratio rides
 * advisory (a quiet re-take re-states it).
 *
 * Measurement, never assertion; the record names every gate reading.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { loadavg } from "node:os";

const LAB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LAB, "..");
const OLD_STD = join(LAB, ".jsonkern-old-std/packages/std/src");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const commit = flag("--commit") ?? spawnSync("git", ["rev-parse", "master"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
const ROUNDS = Number(flag("--rounds", "12"));
const loadedWindow = args.includes("--loaded-window");
const outPath = flag("--out", join(LAB, "results/jsonkern-ab.json"));

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { calibrationReading } = await import(join(ROOT, "packages/compiler/dist/src/calibration.js"));
const { checksumString, parseChecksum, readRhoKernel } = await import(join(LAB, "common.mjs"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));

const TARGET = 1048576;
const QUIET_BAR = 1.5;

const round2 = (x) => Math.round(x * 100) / 100;

function refuse(reason) {
  console.error(`jsonkern-ab: refused — ${reason}`);
  process.exit(2);
}

// ------------------------------------------------------------- gates --

const calibration = calibrationReading();
if (calibration.verdict === "loaded") {
  refuse(
    `the calibration kernel reads loaded (${calibration.observedMs.toFixed(1)}ms vs its quiet reference ${calibration.referenceMs.toFixed(1)}ms — ${calibration.ratio.toFixed(1)}x, guard factor 2.5x); a uniformly slow clock would misrecord both sides`,
  );
}
const loadStart = loadavg()[0];
if (loadStart >= QUIET_BAR && !loadedWindow) {
  refuse(`the 1-minute load average is ${loadStart.toFixed(2)}, over the quiet bar ${QUIET_BAR} — the A/B runs alone on a quiet window (--loaded-window names a loaded take, its ratio advisory)`);
}

// ------------------------------------------------------ the two sides --

const kernelsDir = fileURLToPath(new URL("./kernels/", import.meta.url));
const optionsFor = (stdRoot) => ({
  path: `${kernelsDir}compute-kernel.rho`,
  resolve: diskResolver(),
  scopes: [{ dir: kernelsDir, dependencies: [{ name: "std", root: stdRoot }] }],
});

// The BEFORE side: master's std tree, extracted once from the named
// commit (the snapshot stays on disk in the gitignored scratch dir so the
// record's command reproduces it).
const archive = spawnSync("git", ["archive", commit, "packages/std/src"], { cwd: ROOT, encoding: "buffer", maxBuffer: 1 << 28 });
if (archive.status !== 0) {
  refuse(`git archive ${commit} failed: ${archive.stderr?.toString()}`);
}
rmSync(join(LAB, ".jsonkern-old-std"), { recursive: true, force: true });
mkdirSync(OLD_STD, { recursive: true });
const tarSucceeded = spawnSync("tar", ["-x", "-C", join(LAB, ".jsonkern-old-std")], {
  input: archive.stdout,
  maxBuffer: 1 << 28,
});
if (tarSucceeded.status !== 0) {
  refuse(`the std snapshot extraction failed: ${tarSucceeded.stderr?.toString()}`);
}

const kernelSource = readRhoKernel("json");

function compileSide(name, options) {
  const compiled = compiler.compileProject(kernelSource, options).result;
  if (!compiled.ok || !compiled.wasm) {
    throw new Error(`${name} side failed to compile: ${compiled.diagnostics?.map((d) => d.message).join("; ")}`);
  }
  return compiled.wasm.slice();
}

const wasmOld = compileSide("before", optionsFor(OLD_STD));
const wasmNew = compileSide("after", optionsFor(join(ROOT, "packages/std/src")));

async function instantiateSide(name, wasm) {
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(wasm, (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  instance.exports.main();
  const golden = parseChecksum(captured.text);
  return {
    name,
    instance,
    captured,
    golden,
    run: () => {
      captured.text = "";
      instance.exports.main();
      const line = parseChecksum(captured.text);
      if (line !== golden) throw new Error(`${name} side: checksum drifted between runs`);
      return line;
    },
  };
}

const oldSide = await instantiateSide("before", wasmOld);
const newSide = await instantiateSide("after", wasmNew);
if (oldSide.golden !== newSide.golden) {
  throw new Error(`the sides' checksums diverge: before ${oldSide.golden}, after ${newSide.golden}`);
}

// ------------------------------------------------------------ V8 leg --

for (let i = 0; i < 3; i++) {
  oldSide.run();
  newSide.run();
}
const oldTimes = [];
const newTimes = [];
const loadReadings = [round2(loadStart)];
for (let round = 0; round < ROUNDS; round++) {
  const first = round % 2 === 0 ? oldSide : newSide;
  const second = round % 2 === 0 ? newSide : oldSide;
  let t = performance.now();
  first.run();
  (round % 2 === 0 ? oldTimes : newTimes).push(performance.now() - t);
  t = performance.now();
  second.run();
  (round % 2 === 0 ? newTimes : oldTimes).push(performance.now() - t);
  const load = loadavg()[0];
  loadReadings.push(round2(load));
  if (load >= QUIET_BAR && !loadedWindow) {
    refuse(`the load average rose to ${load.toFixed(2)} mid-run (round ${round}) — the record refuses instead of carrying a contested window`);
  }
}
const oldMin = Math.min(...oldTimes);
const newMin = Math.min(...newTimes);

// ------------------------------------------------------- wasmtime leg --

const wasmtimeVersion = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).stdout?.trim() ?? null;
let wasmtime = null;
if (wasmtimeVersion) {
  const dir = join(LAB, ".jsonkern-scratch");
  mkdirSync(dir, { recursive: true });
  const paths = {
    before: join(dir, "before.wasm"),
    after: join(dir, "after.wasm"),
  };
  writeFileSync(paths.before, wasmOld);
  writeFileSync(paths.after, wasmNew);
  const expectLine = `checksum ${oldSide.golden}`;
  const spawnRun = (path) => {
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], { encoding: "utf8" });
    if (proc.error || proc.status !== 0) {
      throw new Error(`wasmtime failed: ${proc.stderr?.trim() || proc.error?.message}`);
    }
    if (!proc.stdout.includes(expectLine)) {
      throw new Error(`wasmtime checksum mismatch: expected '${expectLine}', got '${proc.stdout.trim()}'`);
    }
  };
  spawnRun(paths.before);
  spawnRun(paths.after);
  const wtOld = [];
  const wtNew = [];
  const WT_ROUNDS = 5;
  for (let round = 0; round < WT_ROUNDS; round++) {
    let t = performance.now();
    spawnRun(paths.before);
    wtOld.push(performance.now() - t);
    t = performance.now();
    spawnRun(paths.after);
    wtNew.push(performance.now() - t);
  }
  wasmtime = {
    version: wasmtimeVersion,
    protocol: "one warm-up spawn per side, then 5 interleaved spawn rounds (the CLI process start inside every wall, identically on both sides); min per side",
    beforeMs: round2(Math.min(...wtOld)),
    afterMs: round2(Math.min(...wtNew)),
    ratio: round2(Math.min(...wtNew) / Math.min(...wtOld)),
  };
  rmSync(dir, { recursive: true, force: true });
}

// ----------------------------------------------------------- JS twin --

const jsonJs = (await import(join(LAB, "kernels/json.mjs"))).checksum;
const jsTimes = [];
for (let i = 0; i < 3; i++) jsonJs(TARGET);
for (let i = 0; i < 9; i++) {
  const t = performance.now();
  jsonJs(TARGET);
  jsTimes.push(performance.now() - t);
}
const jsMin = Math.min(...jsTimes);

const loadEnd = loadavg()[0];

const afterCommit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();

const record = {
  date: new Date().toISOString().slice(0, 10),
  what: "the std/json parse cure (the flat tree build — each open container's own growable array becomes the tree payload at close, no arena, no close copy; the fused member close — one walk proves key-sorted with no duplicate run and skips the sort + dedup; the byte-direct scans — skipWs and the digit walks classify the raw byte without the per-byte char conversion and std/text call)",
  beforeCommit: commit,
  afterCommit,
  kernel: "lab/kernels/json.rho (the full 1 MiB document)",
  method: `calibrated interleaved min-of-rounds, one process: 3 warm-up runs per side, then ${ROUNDS} rounds alternating which side runs first, min per side, the checksum re-verified every run; both sides must print the same checksum; the calibration kernel must read machine-fit and the 1-minute load average must stay under ${QUIET_BAR} at the start and between rounds — a busy window refuses (exit 2, nothing written) unless --loaded-window names the take (the ratio rides advisory; a quiet re-take re-states it)`,
  window: loadedWindow ? "loaded-window" : "quiet",
  gates: {
    calibration: {
      verdict: calibration.verdict,
      observedMs: round2(calibration.observedMs),
      referenceMs: calibration.referenceMs,
      ratio: round2(calibration.ratio),
    },
    loadAverageAtStart: round2(loadStart),
    loadAverageBetweenRounds: loadReadings,
    loadAverageAtEnd: round2(loadEnd),
    quietBar: QUIET_BAR,
  },
  identity: {
    checksum: oldSide.golden,
    identical: oldSide.golden === newSide.golden,
  },
  v8: {
    engine: `node ${process.version}`,
    rounds: ROUNDS,
    beforeMs: round2(oldMin),
    afterMs: round2(newMin),
    afterPerBefore: round2(newMin / oldMin),
  },
  wasmtime,
  js: {
    minMs: round2(jsMin),
    note: "the JS twin (lab/kernels/json.mjs) measured in the same window for the ratio context",
  },
  ratios_js_today: {
    before: round2(oldMin / jsMin),
    after: round2(newMin / jsMin),
  },
};

const text = JSON.stringify(record, null, 2) + "\n";
process.stdout.write(text);
if (outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, text);
  console.error(`jsonkern-ab: wrote ${outPath}`);
}
rmSync(join(LAB, ".jsonkern-old-std"), { recursive: true, force: true });
