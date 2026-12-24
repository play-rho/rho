/**
 * The library-experience lane: what a JS/TS consumer pays to load and call
 * a rho npm library, measured on the sample conversion library under
 * `lab/libbudget/convertlib/` (built with `rho build --lib`, the dynamic
 * shape — the artifact set the tree ships today; a standalone packaging
 * shape is not in this tree yet, and the record notes that state).
 * Committed record: `results/libbudget.json`.
 *
 * The lane's quantities, each the consumer's own experience:
 *
 * - sizes — the artifact set's bytes, recorded as measured FACTS. The
 *   project does not chase byte sizes: no lever here targets a byte
 *   column, and the levers below target cold start and call
 *   overhead/throughput only.
 * - cold start — one fresh page (Chrome) or fresh process (Node) per
 *   round: the glue module's import (fetch/parse/eval), the runtime
 *   core's compile/instantiate, the library's read/compile/instantiate
 *   and the first export call, each phase its own wall.
 * - boundary — first-call (the first export call into a fresh instance)
 *   and steady-state per-call cost for a scalar i32 pair, a scalar f64
 *   pair, a string in, a string in+out, a Bytes pass-through, a typed f32
 *   pass-through and a composite (struct) return, against a plain JS
 *   function call on the same host as the floor.
 * - kernel — the realistic conversion kernel `toGray` (RGBA8 1920x1080
 *   frame in across the boundary, grayscale out across the boundary, the
 *   lab luma kernel's BT.601 integer weights) timed in Node and in Chrome
 *   against the same transform written in plain JavaScript over the same
 *   input — the boundary's copies stay in the rho column by construction,
 *   which is exactly the consumer's story.
 *
 * The levers (A/B; only what this script actually measures):
 *
 * - bundling shape — the shipped sibling-wasm loader pair against a
 *   single-file embedded-base64 bundle (what an inlining bundler
 *   produces): cold start, both hosts.
 * - `--wasm-opt` — the library module compiled with and without it: cold
 *   start, kernel throughput; sizes recorded as facts.
 * - shared core — two library loads against ONE runtime-core instance
 *   (the dynamic shape's shared-window law) against two loads each with
 *   its own core: cold start, both hosts.
 *
 * THE WALL LAW. Wall-clock numbers are recorded, never asserted, in the
 * measure run: it rides whatever load the box carries — the committed
 * record's `gate` and `loads` name every reading, mins across rounds
 * under the churn guard are the honest floor under load, and the record's
 * `load_note` says plainly whether the quiet bar was met — the same
 * recipe as the lab's other loaded-era records. A uniformly slow clock
 * (the fixed-kernel calibration over its factor) is a dead run, not a
 * provisional record: the script refuses to measure on one, by name, and
 * no flag carries it past that refusal. The ONLY wall asserter is
 * `--gate`, the soft-budget regression gate: it demands the quiet bar
 * (the calibration kernel inside its band AND the 1-minute load average
 * under the recipe's 1.5), the churn probe on every batch, a clock
 * re-validation immediately before asserting, and — on a breach — one
 * more re-measure round on a re-validated quiet clock before it fails.
 * On a loaded machine it skips with the named reason and writes nothing;
 * that skip is the guard working. `--force` carries an operator past the
 * load bar, never past the calibration band.
 *
 * The sample library's README quotes this record: the measured section is
 * generated from the record (never hand-written) by `--readme`, and the
 * lane's test pins the committed README to the committed record.
 *
 * Usage:
 *   pnpm build && node lab/libbudget.mjs                  # measure, write results/libbudget.json, regenerate the README's numbers
 *   node lab/libbudget.mjs --out results/<pass>.json      # record beside the committed file, committed files untouched
 *   node lab/libbudget.mjs --gate                         # the budget gate: exit 0 hold, 1 breach, 2 not quiet / misbiased clock
 *   node lab/libbudget.mjs --gate --force                 # past the load bar only, never past calibration
 *   node lab/libbudget.mjs --readme                       # regenerate the README's measured section from the committed record
 */

import http from "node:http";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LIB_DIR = join(ROOT, "lab", "libbudget", "convertlib");
const RECORD_PATH = join(ROOT, "lab", "results", "libbudget.json");
const README_PATH = join(LIB_DIR, "README.md");
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const COMPILER = join(ROOT, "packages", "compiler", "dist", "src", "index.js");
const CALIBRATION = join(ROOT, "packages", "compiler", "dist", "src", "calibration.js");

/** The recipe's quiet bar (notes/wall-measurement-recipe.md): stay under it. */
export const QUIET_LOADAVG_1M = 1.5;

/** A quiet core answers within a few percent round to round; 1.5x is churn. */
export const CHURN_FACTOR = 1.5;

/** The calibration band this lane's dead-run guard borrows (calibration.ts). */
const CALIBRATION_LOAD_FACTOR = 2.5;

// --- The sample library's fixed shapes ---------------------------------------

/** The conversion kernel's frame: RGBA8 1920x1080 (the lab luma kernel's). */
const FRAME_W = 1920;
const FRAME_H = 1080;

/** The boundary pass-through payload: 256 bytes / 256 f32 elements. */
const ECHO_LEN = 256;

/** The string every string shape carries. */
const SAMPLE_STRING = "conversion boundary";

/** The kernel input's LCG seed (the lab's generator family, seed fixed). */
const LCG_SEED = 123456789;

/** The boundary shapes, one description each, in a fixed order. */
const SHAPES = [
  { name: "js_baseline", desc: "plain JS (a,b)=>a+b", calls: 20000 },
  { name: "i32_i32", desc: "add(i32,i32)->i32", calls: 20000 },
  { name: "f64_f64", desc: "mix(f64,f64)->f64", calls: 20000 },
  { name: "string_in", desc: "count(string)->i32", calls: 5000 },
  { name: "string_in_out", desc: "shout(string)->string", calls: 5000 },
  { name: "bytes_echo", desc: `echoBytes(Bytes[${ECHO_LEN}])->Bytes`, calls: 5000 },
  { name: "f32_echo", desc: `echoF32(f32[${ECHO_LEN}])->f32[]`, calls: 5000 },
  { name: "composite_out", desc: "frameStats(Bytes,w,h)->struct", calls: 5000 },
];

/**
 * The lab's deterministic byte generator — the same 32-bit LCG the four
 * kernels and the compute lane use (`state = state * 1664525 + 1013904223`,
 * bytes `(state >> 16) & 0xFF`), spelled with Math.imul so every host
 * lands the same bits; `(x >> 16) & 0xFF` equals `(x >>> 16) & 0xFF`
 * because the mask reads bits 16..23 either way.
 */
function lcgFrameBytes(len) {
  const out = new Uint8Array(len);
  let state = LCG_SEED | 0;
  for (let i = 0; i < len; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    out[i] = (state >>> 16) & 0xff;
  }
  return out;
}

/**
 * The JavaScript twin of the library's toGray — the same BT.601 integer
 * weights and truncating division, plain loops over the same input. A
 * consumer without rho writes this instead; the kernel section's ratio is
 * the boundary-plus-engine story against it.
 */
function jsToGray(data, w, h) {
  const out = new Uint8Array(w * h);
  const pixels = w * h;
  for (let p = 0; p < pixels; p++) {
    const b = p * 4;
    out[p] = Math.trunc((data[b] * 299 + data[b + 1] * 587 + data[b + 2] * 114) / 1000);
  }
  return out;
}

/** Sum of a Uint8Array — the checksum, exact as a number below 2^53. */
function jsByteSum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) sum += bytes[i];
  return sum;
}

const round2 = (x) => Math.round(x * 100) / 100;
const round4 = (x) => Math.round(x * 10000) / 10000;

// --- The quiet gate (the wall law's pre-flight) -------------------------------

/**
 * The pure gate decision, no wall clock inside, so tests drive it with
 * synthetic numbers: `calibration` a calibrationReading-shaped verdict,
 * `loadavg1m` the 1-minute load average, `force` the operator's explicit
 * quiet leg. Proceeds only when the calibration kernel is inside its band
 * AND the load average sits under the recipe's quiet bar — the same law
 * lab/walls-retake.mjs's gate keeps, the same boundary convention (exactly
 * at the bar is not quiet). `--force` carries past the load bar only: a
 * provably misbiased clock refuses every leg, because an unconditional
 * wall assertion on one is a false red with the guard off.
 */
export function gateDecision({ calibration, loadavg1m, force = false }) {
  if (calibration.verdict === "loaded") {
    return {
      proceed: false,
      message:
        `machine not quiet (calibration ${calibration.ratio.toFixed(2)}x — the fixed kernel read ` +
        `${calibration.observedMs.toFixed(1)}ms against its ${calibration.referenceMs.toFixed(1)}ms quiet reference, ` +
        `over the ${CALIBRATION_LOAD_FACTOR}x band) — a uniformly slow clock biases every wall this lane reads, ` +
        `so nothing is measured or asserted and nothing was written; no flag forces past this guard ` +
        `(if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in the compiler's calibration.ts)`,
    };
  }
  if (loadavg1m < QUIET_LOADAVG_1M) return { proceed: true };
  if (force) return { proceed: true, forced: true };
  return {
    proceed: false,
    message:
      `machine not quiet (calibration ${calibration.ratio.toFixed(2)}x, load ${loadavg1m.toFixed(2)})` +
      ` — the quiet bar is calibration inside its ${CALIBRATION_LOAD_FACTOR}x band AND load < ${QUIET_LOADAVG_1M.toFixed(2)}` +
      ` (notes/wall-measurement-recipe.md); this lane asserts wall-clock only on a quiet machine, ` +
      `so it skips here by name and nothing was written; --force forces past the load bar, never past the calibration band`,
  };
}

/** One reading of the shared calibration kernel plus the load average. */
async function readGate(force) {
  const { calibrationReading } = await import(pathToFileURL(CALIBRATION).href);
  return { decision: gateDecision({ calibration: calibrationReading(), loadavg1m: os.loadavg()[0], force }), reading: calibrationReading() };
}

// --- Timing and churn (every batch's own spread check) ------------------------

/**
 * Time `warmup` untimed rounds, `rounds` timed rounds of `run`, then
 * `churn` re-check rounds whose min must stay within CHURN_FACTOR of the
 * batch min (background load only ever inflates a reading, so the min is
 * the estimator and the re-check is the guard). The verdict is recorded
 * beside every wall this lane writes.
 */
function timedRounds(run, { warmup = 3, rounds = 9, churn = 3 } = {}) {
  for (let i = 0; i < warmup; i++) run();
  const reads = [];
  for (let i = 0; i < rounds; i++) reads.push(run());
  const batchMin = Math.min(...reads);
  const churnReads = [];
  for (let i = 0; i < churn; i++) churnReads.push(run());
  const churnMin = Math.min(...churnReads);
  return { min: batchMin, reads, churnMin, churnOk: churnMin <= batchMin * CHURN_FACTOR };
}

/** The churn probe's shape on a list of already-taken walls (the gate's). */
function churnVerdict(reads) {
  const sorted = [...reads].sort((a, b) => a - b);
  const min = sorted[0];
  const median = sorted[Math.floor(sorted.length / 2)];
  return { churning: median > min * CHURN_FACTOR, min, median };
}

// --- Builds: the sample library and its A/B variants --------------------------

/**
 * One `rho build --lib` of the sample library, under `build/` — build
 * outputs, not sources (the tree's ignore rule covers the directory).
 */
function buildLibrary(outName, extraFlags = []) {
  const outDir = join(LIB_DIR, "build", outName);
  const run = spawnSync(process.execPath, [CLI, "build", "--lib", "--out", outDir, ...extraFlags], {
    cwd: LIB_DIR,
    encoding: "utf8",
  });
  if (run.status !== 0) {
    throw new Error(`the sample library's ${outName} build failed (run pnpm build first):\n${run.stderr}`);
  }
  return outDir;
}

const BASE_BUILD = join(LIB_DIR, "build", "base");
const WASMOPT_BUILD = join(LIB_DIR, "build", "wasmopt");

const ARTIFACT_NAMES = ["convertlib.js", "convertlib.wasm", "convertlib.d.ts", "convertlib.abi.json", "package.json"];


/** The runtime package's served shape: its files copied, bare specifier relative. */
const RUNTIME_DIST = join(ROOT, "packages", "runtime", "dist");

/** Copy a directory tree (names only, files expected). */
function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) copyTree(join(from, entry.name), join(to, entry.name));
    else copyFileSync(join(from, entry.name), join(to, entry.name));
  }
}

/**
 * Resolve the glue's bare `@play-rho/runtime` specifier the way a bundler
 * does for a browser build: the runtime package's files staged beside the
 * glue and the import rewritten to its relative path. The same rewritten
 * text runs in Node (a relative specifier resolves there too), so one
 * staging serves both hosts and the sizes stay the pristine build's.
 */
function stageBrowserResolvable(work) {
  copyTree(RUNTIME_DIST, join(work, "runtime"));
  return (text) => text.replace('"@play-rho/runtime"', '"./runtime/index.js"');
}

/** The consumer page the Chrome legs load from (the served origin itself). */
const BLANK_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>libbudget</title></head><body></body></html>\n';

/**
 * The runtime-core module a consumer provisions: the compiler's core
 * provider build over a trivial anchor, its bytes embedded base64 in a
 * one-function ES module that runs on the page and in Node alike (atob
 * and performance are globals on both). Compile and instantiate are timed
 * apart inside, the way the loader itself pays them.
 */
async function buildCoreModule(work) {
  const compiler = await import(pathToFileURL(COMPILER).href);
  const provider = compiler.compile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  if (!provider.ok || provider.wasm === undefined) {
    throw new Error(`the core provider build failed: ${provider.ok ? "no module" : provider.diagnostics.map((d) => d.message).join("; ")}`);
  }
  const b64 = Buffer.from(provider.wasm).toString("base64");
  const coreJs = [
    `// The lab's runtime-core module: the consumer's runtime asset, spelled`,
    `// once for Node and the page alike (atob and performance are globals on both).`,
    `const BYTES = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));`,
    `const wasi = { wasi_snapshot_preview1: { fd_write() { return 4; }, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };`,
    `export async function loadCore() {`,
    `  const t0 = performance.now();`,
    `  const mod = await WebAssembly.compile(BYTES);`,
    `  const compileMs = performance.now() - t0;`,
    `  const t1 = performance.now();`,
    `  const instance = await WebAssembly.instantiate(mod, wasi);`,
    `  const instantiateMs = performance.now() - t1;`,
    `  return { core: instance.exports, compileMs, instantiateMs };`,
    `}`,
    ``,
  ].join("\n");
  writeFileSync(join(work, "core.mjs"), coreJs);
  return { bytes: provider.wasm.length, jsBytes: Buffer.byteLength(coreJs) };
}

/**
 * The single-file bundle variant: the package's own glue with its
 * sibling-file loader tail replaced by an embedded-base64 reader — the
 * shape an inlining bundler produces. String surgery on the generated
 * tail, whose shape this lane pins; a drift fails the run loudly.
 */
function buildEmbeddedGlue(glueText, wasmBytes, outPath) {
  const tailStart = glueText.indexOf("async function __rhoLoadPackageBytes(url) {");
  const defaultStart = glueText.indexOf("export default async function loadConvertlibFromUrl(options) {");
  if (tailStart < 0 || defaultStart < 0 || defaultStart < tailStart) {
    throw new Error("the generated glue's loader tail moved — update the embedded-bundle surgery");
  }
  const b64 = Buffer.from(wasmBytes).toString("base64");
  const head = glueText.slice(0, tailStart);
  const tail = [
    `// The embedded bundle's reader: the module's bytes ride this file,`,
    `// decoded here — one file, no sibling fetch.`,
    `const EMBEDDED_WASM_B64 = ${JSON.stringify(b64)};`,
    `export const EMBEDDED_WASM_B64_EXPORT = EMBEDDED_WASM_B64;`,
    `async function __rhoLoadPackageBytes() {`,
    `  return Uint8Array.from(atob(EMBEDDED_WASM_B64), (c) => c.charCodeAt(0));`,
    `}`,
    ``,
    `export default async function loadConvertlibFromUrl(options) {`,
    `  return loadConvertlib(await __rhoLoadPackageBytes(), options);`,
    `}`,
    ``,
  ].join("\n");
  writeFileSync(outPath, head + tail);
  return Buffer.byteLength(head + tail);
}

// --- The Node cold-start driver -----------------------------------------------

/**
 * The fresh-process driver: one mode per consumer shape, phases timed
 * inside with performance.now, one JSON line on stdout. Spawned fresh per
 * round, so every round is a real cold start. Process boot is the host's,
 * not the library's, and stays out of the phases (the record's method
 * note says so). Paths arrive as file URLs; `live` must answer 0 — a
 * leaking round is a failed round, never a number.
 */
const NODE_DRIVER = `
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
const now = () => performance.now();
const [mode, workUrl] = process.argv.slice(2);
const dir = new URL(".", workUrl).href;
const readBytes = async (name) => readFile(new URL(name, dir));
const wasi = { wasi_snapshot_preview1: { fd_write() { return 4; }, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };
const out = { mode };

async function loadCorePhased() {
  const t0 = now();
  const coreMod = await import(new URL("core.mjs", dir).href);
  const importMs = now() - t0;
  const { core, compileMs, instantiateMs } = await coreMod.loadCore();
  return { core, importMs, compileMs, instantiateMs };
}

async function loadLibPhased(core, pkgDir) {
  const base = pkgDir ?? dir;
  const glue = await import(new URL("convertlib.js", base).href);
  const t0 = now();
  const bytes = await readFile(new URL("convertlib.wasm", base));
  const readMs = now() - t0;
  const t1 = now();
  const mod = await WebAssembly.compile(bytes);
  const compileMs = now() - t1;
  const t2 = now();
  const lib = await glue.loadConvertlib(mod, { core });
  const instantiateMs = now() - t2;
  const t3 = now();
  if (lib.add(2, 3) !== 5) throw new Error("the first call answered wrong");
  const firstCallMs = now() - t3;
  return { lib, glue, readMs, compileMs, instantiateMs, firstCallMs };
}

if (mode === "single") {
  const t0 = now();
  const glue = await import(new URL("convertlib.js", dir).href);
  out.import_glue_ms = now() - t0;
  const c = await loadCorePhased();
  out.import_core_ms = c.importMs;
  out.core_compile_ms = c.compileMs;
  out.core_instantiate_ms = c.instantiateMs;
  const l = await loadLibPhased(c.core);
  out.lib_read_ms = l.readMs;
  out.lib_compile_ms = l.compileMs;
  out.lib_instantiate_ms = l.instantiateMs;
  out.first_call_ms = l.firstCallMs;
  out.total_ms = out.import_glue_ms + c.importMs + c.compileMs + c.instantiateMs + l.readMs + l.compileMs + l.instantiateMs + l.firstCallMs;
  // The consumer's one-liner: the package default export over a fresh
  // instance (the core already provisioned), its whole wall one phase.
  const t1 = now();
  const lib2 = await l.glue.default({ core: c.core });
  if (lib2.add(2, 3) !== 5) throw new Error("the default-export load answered wrong");
  out.default_export_load_ms = now() - t1;
  out.live = lib2.liveObjects() + l.lib.liveObjects();
} else if (mode === "embedded") {
  const c = await loadCorePhased();
  out.import_core_ms = c.importMs;
  out.core_compile_ms = c.compileMs;
  out.core_instantiate_ms = c.instantiateMs;
  const t0 = now();
  const bundle = await import(new URL("convertlib.embedded.js", dir).href);
  out.import_bundle_ms = now() - t0;
  // The phases the bundle's default export folds into one wall: decode,
  // compile, instantiate, first call.
  const t1 = now();
  const bytes = Uint8Array.from(atob(bundle.EMBEDDED_WASM_B64_EXPORT), (ch) => ch.charCodeAt(0));
  out.decode_ms = now() - t1;
  const t2 = now();
  const mod = await WebAssembly.compile(bytes);
  out.compile_ms = now() - t2;
  const t3 = now();
  const lib = await bundle.loadConvertlib(mod, { core: c.core });
  out.instantiate_ms = now() - t3;
  const t4 = now();
  if (lib.add(2, 3) !== 5) throw new Error("the first call answered wrong");
  out.first_call_ms = now() - t4;
  out.total_ms = c.importMs + c.compileMs + c.instantiateMs + out.import_bundle_ms + out.decode_ms + out.compile_ms + out.instantiate_ms + out.first_call_ms;
  const t5 = now();
  const lib2 = await bundle.default({ core: c.core });
  if (lib2.add(2, 3) !== 5) throw new Error("the embedded default-export load answered wrong");
  out.default_export_load_ms = now() - t5;
  out.live = lib2.liveObjects() + lib.liveObjects();
} else if (mode === "two_shared" || mode === "two_separate") {
  const shared = mode === "two_shared";
  const c = await loadCorePhased();
  out.import_core_ms = c.importMs;
  out.core_compile_ms = c.compileMs;
  out.core_instantiate_ms = c.instantiateMs;
  const l1 = await loadLibPhased(c.core);
  const t0 = now();
  const c2 = shared ? { core: c.core, importMs: 0, compileMs: 0, instantiateMs: 0 } : await loadCorePhased();
  out.second_core_ms = shared ? 0 : c2.importMs + c2.compileMs + c2.instantiateMs;
  const l2 = await loadLibPhased(c2.core);
  out.second_load_ms = now() - t0;
  if (l1.lib.add(40, 2) !== 42 || l2.lib.add(40, 2) !== 42) throw new Error("a two-load instance answered wrong");
  out.total_ms = out.import_core_ms + c.compileMs + c.instantiateMs + l1.readMs + l1.compileMs + l1.instantiateMs + l1.firstCallMs + out.second_core_ms + l2.readMs + l2.compileMs + l2.instantiateMs + l2.firstCallMs + out.second_load_ms;
  out.live = l1.lib.liveObjects() + l2.lib.liveObjects();
} else {
  throw new Error("unknown driver mode " + mode);
}
if (out.live !== 0) throw new Error("leaked objects: " + out.live);
console.log(JSON.stringify(out));
`;

// --- The Chrome page scripts ---------------------------------------------------

/**
 * One fresh page per cold-start round. The page script mirrors the Node
 * driver's phases over the served files; every URL carries a unique query
 * string and the server sends no-store, so every round fetches for real.
 */
function chromeColdScript(base, mode) {
  const b = JSON.stringify(base);
  const bust = `?r=${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `
    (async () => {
      const now = () => performance.now();
      const out = { mode: ${JSON.stringify(mode)}, ua: navigator.userAgent };
      const loadCorePhased = async () => {
        const t0 = now();
        const coreMod = await import(${b} + "/core.mjs${bust}");
        const importMs = now() - t0;
        const { core, compileMs, instantiateMs } = await coreMod.loadCore();
        return { core, importMs, compileMs, instantiateMs };
      };
      const loadLibPhased = async (core, pkgDir) => {
        const b2 = pkgDir ?? ${b};
        const glue = await import(b2 + "/convertlib.js${bust}");
        const t0 = now();
        const bytes = await (await fetch(b2 + "/convertlib.wasm${bust}")).arrayBuffer();
        const readMs = now() - t0;
        const t1 = now();
        const mod = await WebAssembly.compile(bytes);
        const compileMs = now() - t1;
        const t2 = now();
        const lib = await glue.loadConvertlib(mod, { core });
        const instantiateMs = now() - t2;
        const t3 = now();
        if (lib.add(2, 3) !== 5) throw new Error("the first call answered wrong");
        const firstCallMs = now() - t3;
        return { lib, glue, readMs, compileMs, instantiateMs, firstCallMs };
      };
      if (${JSON.stringify(mode)} === "single") {
        const t0 = now();
        const glue = await import(${b} + "/convertlib.js${bust}");
        out.import_glue_ms = now() - t0;
        const c = await loadCorePhased();
        out.import_core_ms = c.importMs;
        out.core_compile_ms = c.compileMs;
        out.core_instantiate_ms = c.instantiateMs;
        const l = await loadLibPhased(c.core);
        out.lib_read_ms = l.readMs;
        out.lib_compile_ms = l.compileMs;
        out.lib_instantiate_ms = l.instantiateMs;
        out.first_call_ms = l.firstCallMs;
        out.total_ms = out.import_glue_ms + c.importMs + c.compileMs + c.instantiateMs + l.readMs + l.compileMs + l.instantiateMs + l.firstCallMs;
        const t1 = now();
        const lib2 = await l.glue.default({ core: c.core });
        if (lib2.add(2, 3) !== 5) throw new Error("the default-export load answered wrong");
        out.default_export_load_ms = now() - t1;
        out.live = lib2.liveObjects() + l.lib.liveObjects();
      } else if (${JSON.stringify(mode)} === "embedded") {
        const c = await loadCorePhased();
        out.import_core_ms = c.importMs;
        out.core_compile_ms = c.compileMs;
        out.core_instantiate_ms = c.instantiateMs;
        const t0 = now();
        const bundle = await import(${b} + "/convertlib.embedded.js${bust}");
        out.import_bundle_ms = now() - t0;
        const t1 = now();
        const bytes = Uint8Array.from(atob(bundle.EMBEDDED_WASM_B64_EXPORT), (ch) => ch.charCodeAt(0));
        out.decode_ms = now() - t1;
        const t2 = now();
        const mod = await WebAssembly.compile(bytes);
        out.compile_ms = now() - t2;
        const t3 = now();
        const lib = await bundle.loadConvertlib(mod, { core: c.core });
        out.instantiate_ms = now() - t3;
        const t4 = now();
        if (lib.add(2, 3) !== 5) throw new Error("the first call answered wrong");
        out.first_call_ms = now() - t4;
        out.total_ms = c.importMs + c.compileMs + c.instantiateMs + out.import_bundle_ms + out.decode_ms + out.compile_ms + out.instantiate_ms + out.first_call_ms;
        const t5 = now();
        const lib2 = await bundle.default({ core: c.core });
        if (lib2.add(2, 3) !== 5) throw new Error("the embedded default-export load answered wrong");
        out.default_export_load_ms = now() - t5;
        out.live = lib2.liveObjects() + lib.liveObjects();
      } else {
        const shared = ${JSON.stringify(mode)} === "two_shared";
        const c = await loadCorePhased();
        out.import_core_ms = c.importMs;
        out.core_compile_ms = c.compileMs;
        out.core_instantiate_ms = c.instantiateMs;
        const l1 = await loadLibPhased(c.core);
        const t0 = now();
        const c2 = shared ? { core: c.core, importMs: 0, compileMs: 0, instantiateMs: 0 } : await loadCorePhased();
        out.second_core_ms = shared ? 0 : c2.importMs + c2.compileMs + c2.instantiateMs;
        const l2 = await loadLibPhased(c2.core);
        out.second_load_ms = now() - t0;
        if (l1.lib.add(40, 2) !== 42 || l2.lib.add(40, 2) !== 42) throw new Error("a two-load instance answered wrong");
        out.total_ms = out.import_core_ms + c.compileMs + c.instantiateMs + l1.readMs + l1.compileMs + l1.instantiateMs + l1.firstCallMs + out.second_core_ms + l2.readMs + l2.compileMs + l2.instantiateMs + l2.firstCallMs + out.second_load_ms;
        out.live = l1.lib.liveObjects() + l2.lib.liveObjects();
      }
      if (out.live !== 0) throw new Error("leaked objects: " + out.live);
      return out;
    })()
  `;
}

/**
 * The warm-page script: boundary first-calls on a fresh instance and
 * steady-state per shape, then the kernel with interleaved sides (3
 * warm-ups, min of 9, 3 churn rounds per side), in-page input from the
 * same LCG, checksums and leak counts returned for the run's
 * load-immune assertions.
 */
function chromeWarmScript(base) {
  const b = JSON.stringify(base);
  const shapesLit = JSON.stringify(SHAPES);
  return `
    (async () => {
      const now = () => performance.now();
      const out = { ua: navigator.userAgent };
      const coreMod = await import(${b} + "/core.mjs?w=warm");
      const { core } = await coreMod.loadCore();
      const glue = await import(${b} + "/convertlib.js?w=warm");
      const bytes = await (await fetch(${b} + "/convertlib.wasm?w=warm")).arrayBuffer();
      const lib = await glue.loadConvertlib(bytes, { core });
      const W = ${FRAME_W}, H = ${FRAME_H};
      const STR = ${JSON.stringify(SAMPLE_STRING)};
      const input = new Uint8Array(W * H * 4);
      let st = ${LCG_SEED} | 0;
      for (let i = 0; i < input.length; i++) { st = (Math.imul(st, 1664525) + 1013904223) | 0; input[i] = (st >>> 16) & 0xff; }
      const echoIn = new Uint8Array(${ECHO_LEN});
      for (let i = 0; i < ${ECHO_LEN}; i++) echoIn[i] = i & 0xff;
      const f32In = new Float32Array(${ECHO_LEN});
      for (let i = 0; i < ${ECHO_LEN}; i++) f32In[i] = i * 0.5;
      const JS_ADD = (a, b) => a + b;
      const jsToGray = (data, w, h) => {
        const o = new Uint8Array(w * h);
        for (let p = 0; p < w * h; p++) { const b = p * 4; o[p] = Math.trunc((data[b] * 299 + data[b + 1] * 587 + data[b + 2] * 114) / 1000); }
        return o;
      };
      const jsByteSum = (xs) => { let s = 0; for (let i = 0; i < xs.length; i++) s += xs[i]; return s; };
      const callOf = (name) => {
        switch (name) {
          case "js_baseline": return () => JS_ADD(2, 3);
          case "i32_i32": return () => lib.add(2, 3);
          case "f64_f64": return () => lib.mix(1.5, 2.25);
          case "string_in": return () => lib.count(STR);
          case "string_in_out": return () => lib.shout(STR);
          case "bytes_echo": return () => lib.echoBytes(echoIn);
          case "f32_echo": return () => lib.echoF32(f32In);
          case "composite_out": return () => lib.frameStats(echoIn, 8, 8);
          default: throw new Error("unknown shape " + name);
        }
      };
      // First call per shape on this fresh instance, then steady state:
      // 2 warm-up rounds, min of 7 rounds, 3 churn rounds at ${CHURN_FACTOR}x.
      const shapes = {};
      for (const s of ${shapesLit}) {
        const call = callOf(s.name);
        const t0 = now();
        call();
        const firstNs = (now() - t0) * 1e6;
        const reads = [];
        for (let i = 0; i < 2; i++) call();
        for (let r = 0; r < 7; r++) {
          const ta = now();
          for (let c = 0; c < s.calls; c++) call();
          reads.push(((now() - ta) * 1e6) / s.calls);
        }
        const min = Math.min(...reads);
        const churnReads = [];
        for (let r = 0; r < 3; r++) {
          const ta = now();
          for (let c = 0; c < s.calls; c++) call();
          churnReads.push(((now() - ta) * 1e6) / s.calls);
        }
        const churnMin = Math.min(...churnReads);
        shapes[s.name] = { desc: s.desc, first_call_ns: firstNs, per_call_ns: min, churn_ok: churnMin <= min * ${CHURN_FACTOR} };
      }
      out.boundary = { shapes };
      // The kernel: sides interleaved per round — 3 warm-ups, 9 timed,
      // 3 churn rounds per side.
      const rhoTimed = [], jsTimed = [], rhoChurn = [], jsChurn = [];
      let gray = null, graySum = -1;
      for (let r = 0; r < ${3 + 9 + 3}; r++) {
        const timed = r >= 3 && r < ${3 + 9};
        let t0 = now();
        gray = lib.toGray(input, W, H);
        const rw = now() - t0;
        if (timed) rhoTimed.push(rw); else if (r >= ${3 + 9}) rhoChurn.push(rw);
        t0 = now();
        const g2 = jsToGray(input, W, H);
        const jw = now() - t0;
        if (timed) jsTimed.push(jw); else if (r >= ${3 + 9}) jsChurn.push(jw);
        const s = jsByteSum(g2);
        if (graySum === -1) graySum = s;
        if (s !== graySum) throw new Error("the JS twin's checksum moved");
      }
      const rhoMin = Math.min(...rhoTimed), jsMin = Math.min(...jsTimed);
      const rhoChurnMin = Math.min(...rhoChurn), jsChurnMin = Math.min(...jsChurn);
      const libSum = Number(lib.sumBytes(gray));
      const twinSum = jsByteSum(jsToGray(input, W, H));
      out.kernel = {
        w: W, h: H, input_bytes: input.length,
        rho_min_ms: rhoMin, js_min_ms: jsMin,
        rho_rounds_ms: rhoTimed.map((x) => Math.round(x * 100) / 100),
        js_rounds_ms: jsTimed.map((x) => Math.round(x * 100) / 100),
        rho_churn_ok: rhoChurnMin <= rhoMin * ${CHURN_FACTOR},
        js_churn_ok: jsChurnMin <= jsMin * ${CHURN_FACTOR},
        rho_mib_s: (input.length / 1048576) / (rhoMin / 1000),
        js_mib_s: (input.length / 1048576) / (jsMin / 1000),
        ratio: rhoMin / jsMin,
        checksum_rho: libSum,
        checksum_js: twinSum,
        checksums_equal: libSum === twinSum && libSum === graySum,
        live: lib.liveObjects(),
      };
      if (out.kernel.live !== 0) throw new Error("leaked objects after the kernel leg");
      return out;
    })()
  `;
}

// --- The loopback server --------------------------------------------------------

/** A loopback server over one directory; no-store everywhere, queries busted per page. */
function serveDir(dir) {
  const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".html": "text/html" };
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname).split("..").join("");
    let body;
    try {
      body = readFileSync(join(dir, path));
    } catch {
      res.writeHead(404);
      res.end("no such file");
      return;
    }
    const dot = path.lastIndexOf(".");
    res.writeHead(200, {
      "content-type": dot >= 0 ? types[path.slice(dot)] ?? "application/octet-stream" : "application/octet-stream",
      "cache-control": "no-store",
      // Cross-origin isolation: without it the page clock answers 100us
      // quanta and every wall in the page rides that coarsening; with it
      // Chrome answers ~5us — the same isolation a real consumer app turns
      // on. Everything served here is same-origin, so require-corp is free.
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

// --- Leg implementations shared by measure and gate -----------------------------

/** A minimal WASI shim for the core provider (a library writes nothing). */
const WASI = { wasi_snapshot_preview1: { fd_write() { return 4; }, fd_read() { return new Uint8Array(0); }, proc_exit() {} } };

/**
 * Load the built library in-process (the compiler API provisions the
 * core). Returns the module surface; leak-freedom is the caller's law.
 */
async function loadInProcess(pkgDir) {
  const compiler = await import(pathToFileURL(COMPILER).href);
  const provider = compiler.compile("pub fn anchor() -> i32 {\n  7\n}\n", { build: { coreProvider: true, library: true } });
  if (!provider.ok || provider.wasm === undefined) throw new Error("the core provider build failed");
  const { instance } = await WebAssembly.instantiate(provider.wasm.slice(), WASI);
  const glue = await import(pathToFileURL(join(pkgDir, "convertlib.js")).href);
  const bytes = readFileSync(join(pkgDir, "convertlib.wasm"));
  return { lib: await glue.loadConvertlib(bytes, { core: instance.exports }) };
}

/**
 * The Node A/B for the `--wasm-opt` lever: base and optimized modules
 * interleaved per round (2 warm-ups, min of 5, 2 churn rounds per side)
 * on the same input. The checksums must answer equal — the lever may
 * move the wall and the bytes, never the answer.
 */
async function wasmoptNodeLeg(baseDir, optDir) {
  const { lib } = await loadInProcess(baseDir);
  const { lib: opt } = await loadInProcess(optDir);
  const input = lcgFrameBytes(FRAME_W * FRAME_H * 4);
  const baseWalls = [], optWalls = [], baseChurn = [], optChurn = [];
  let sum = -1;
  for (let r = 0; r < 2 + 5 + 2; r++) {
    const timed = r >= 2 && r < 2 + 5;
    let t0 = performance.now();
    const gb = lib.toGray(input, FRAME_W, FRAME_H);
    const bw = performance.now() - t0;
    if (timed) baseWalls.push(bw); else if (r >= 2 + 5) baseChurn.push(bw);
    t0 = performance.now();
    const go = opt.toGray(input, FRAME_W, FRAME_H);
    const ow = performance.now() - t0;
    if (timed) optWalls.push(ow); else if (r >= 2 + 5) optChurn.push(ow);
    const s = jsByteSum(go);
    if (s !== jsByteSum(gb)) throw new Error("the --wasm-opt module answered a different checksum");
    if (sum === -1) sum = s;
    else if (s !== sum) throw new Error("the wasm-opt leg's checksum moved");
  }
  const baseMin = Math.min(...baseWalls), optMin = Math.min(...optWalls);
  if (Math.min(...baseChurn) > baseMin * CHURN_FACTOR || Math.min(...optChurn) > optMin * CHURN_FACTOR) {
    throw new Error("the wasm-opt A/B churned past its own guard — widen the window and re-run");
  }
  if (lib.liveObjects() !== 0 || opt.liveObjects() !== 0) throw new Error("the wasm-opt leg leaked objects");
  return {
    base_ms: baseMin,
    opt_ms: optMin,
    ratio: round4(optMin / baseMin),
    checksum: sum,
    base_rounds_ms: baseWalls.map(round2),
    opt_rounds_ms: optWalls.map(round2),
  };
}

/**
 * The Node boundary leg: per shape, the first call into each of 3 fresh
 * loads (min), then steady state on the last instance (2 warm-ups, min of
 * `rounds` rounds, 3 churn rounds). Round walls only; the per-call
 * division is recorded.
 */
async function nodeBoundaryLeg(pkgDir, { rounds = 7 } = {}) {
  const shapes = {};
  for (let load = 0; load < 3; load++) {
    const { lib } = await loadInProcess(pkgDir);
    const echoIn = new Uint8Array(ECHO_LEN);
    for (let i = 0; i < ECHO_LEN; i++) echoIn[i] = i & 0xff;
    const f32In = new Float32Array(ECHO_LEN);
    for (let i = 0; i < ECHO_LEN; i++) f32In[i] = i * 0.5;
    const JS_ADD = (a, b) => a + b;
    const callOf = (name) => {
      switch (name) {
        case "js_baseline": return () => JS_ADD(2, 3);
        case "i32_i32": return () => lib.add(2, 3);
        case "f64_f64": return () => lib.mix(1.5, 2.25);
        case "string_in": return () => lib.count(SAMPLE_STRING);
        case "string_in_out": return () => lib.shout(SAMPLE_STRING);
        case "bytes_echo": return () => lib.echoBytes(echoIn);
        case "f32_echo": return () => lib.echoF32(f32In);
        case "composite_out": return () => lib.frameStats(echoIn, 8, 8);
        default: throw new Error(`unknown shape ${name}`);
      }
    };
    for (const s of SHAPES) {
      const t0 = performance.now();
      callOf(s.name)();
      const firstNs = (performance.now() - t0) * 1e6;
      shapes[s.name] = shapes[s.name] ?? { desc: s.desc };
      shapes[s.name].first_call_ns = Math.min(shapes[s.name].first_call_ns ?? Infinity, firstNs);
      if (load === 2) {
        const call = callOf(s.name);
        // The timed unit is one round of `s.calls` calls — the batch is
        // inside the wall, so the per-call division happens on the round.
        const batch = () => {
          const t0 = performance.now();
          for (let c = 0; c < s.calls; c++) call();
          return (performance.now() - t0) * 1e6 / s.calls;
        };
        const t = timedRounds(batch, { warmup: 2, rounds, churn: 3 });
        shapes[s.name].per_call_ns = round4(t.min);
        shapes[s.name].rounds_ns = t.reads.map(round4);
        shapes[s.name].churn_ok = t.churnOk;
      }
    }
    if (lib.liveObjects() !== 0) throw new Error("the boundary leg leaked objects");
  }
  return { shapes };
}

/**
 * The Node kernel leg: sides interleaved per round — 3 warm-ups, min of
 * 9, 3 churn rounds per side. Checksum equality between the library and
 * the twin is asserted (load-immune); walls are only recorded.
 */
async function nodeKernelLeg(pkgDir, { rounds = 9 } = {}) {
  const { lib } = await loadInProcess(pkgDir);
  const input = lcgFrameBytes(FRAME_W * FRAME_H * 4);
  const rhoTimed = [], jsTimed = [], rhoChurn = [], jsChurn = [];
  let graySum = -1;
  for (let r = 0; r < 3 + rounds + 3; r++) {
    const timed = r >= 3 && r < 3 + rounds;
    let t0 = performance.now();
    const gray = lib.toGray(input, FRAME_W, FRAME_H);
    const rw = performance.now() - t0;
    if (timed) rhoTimed.push(rw); else if (r >= 3 + rounds) rhoChurn.push(rw);
    t0 = performance.now();
    const g2 = jsToGray(input, FRAME_W, FRAME_H);
    const jw = performance.now() - t0;
    if (timed) jsTimed.push(jw); else if (r >= 3 + rounds) jsChurn.push(jw);
    const s = jsByteSum(g2);
    if (graySum === -1) graySum = s;
    if (s !== graySum) throw new Error("the JS twin's checksum moved");
  }
  const libSum = Number(lib.sumBytes(lib.toGray(input, FRAME_W, FRAME_H)));
  const twinSum = jsByteSum(jsToGray(input, FRAME_W, FRAME_H));
  if (libSum !== twinSum || libSum !== graySum) throw new Error(`checksum mismatch: lib ${libSum}, twin ${twinSum}, first ${graySum}`);
  if (lib.liveObjects() !== 0) throw new Error("the kernel leg leaked objects");
  const rhoMin = Math.min(...rhoTimed), jsMin = Math.min(...jsTimed);
  return {
    w: FRAME_W, h: FRAME_H, input_bytes: input.length,
    rho_min_ms: rhoMin, js_min_ms: jsMin,
    rho_rounds_ms: rhoTimed.map(round2), js_rounds_ms: jsTimed.map(round2),
    rho_churn_ok: Math.min(...rhoChurn) <= rhoMin * CHURN_FACTOR,
    js_churn_ok: Math.min(...jsChurn) <= jsMin * CHURN_FACTOR,
    rho_mib_s: (input.length / 1048576) / (rhoMin / 1000),
    js_mib_s: (input.length / 1048576) / (jsMin / 1000),
    ratio: rhoMin / jsMin,
    checksum: libSum,
  };
}

// --- The measure run ---------------------------------------------------------------

/**
 * The measure run: builds, Node legs, Chrome legs, the record written with
 * machine and load notes. Wall numbers are recorded, never asserted; the
 * assertions here are the load-immune ones (checksum equality across
 * hosts and variants, leak counts, churn verdicts recorded). The dead-run
 * guard (a uniformly slow calibration clock) refuses before anything
 * measures; the load-bar refusal is recorded and the run proceeds under
 * the loaded-era recipe, labeled in `load_note` — the walls-ledger re-take
 * is what replaces these numbers with quiet ones.
 */
async function measure({ out, force }) {
  // The dead-run guard: a uniformly slow calibration clock biases every
  // wall this lane reads, so the run refuses on one and no flag carries
  // it past. A merely busy machine is the loaded-era recipe's case: the
  // run proceeds, records the refusal reading in the gate section, and
  // labels its numbers in load_note (the walls-ledger re-take replaces
  // them on a quiet machine).
  const { calibrationReading } = await import(pathToFileURL(CALIBRATION).href);
  const reading = calibrationReading();
  if (reading.verdict === "loaded") {
    console.error(gateDecision({ calibration: reading, loadavg1m: os.loadavg()[0], force: false }).message);
    process.exitCode = 2;
    return null;
  }
  const gate = { reading, decision: gateDecision({ calibration: reading, loadavg1m: os.loadavg()[0], force }) };
  const work = mkdtempSync(join(ROOT, "lab", "libbudget", "run-"));
  const workUrl = pathToFileURL(work + "/").href;
  const loads = [];
  const loadAt = (label) => ({ label, load_1m: Number(os.loadavg()[0].toFixed(2)), at: new Date().toISOString().slice(11, 19) });
  loads.push(loadAt("start"));
  try {
    // Stage the artifact sets into the work dir: the base package, the
    // --wasm-opt variant, the runtime-core module, the embedded bundle.
    const baseDir = work;
    writeFileSync(join(baseDir, "blank.html"), BLANK_HTML);
    for (const name of ARTIFACT_NAMES) writeFileSync(join(baseDir, name), readFileSync(join(BASE_BUILD, name)));
    const wasmoptDir = join(work, "pkg-wasmopt");
    mkdirSync(wasmoptDir, { recursive: true });
    for (const name of ARTIFACT_NAMES) writeFileSync(join(wasmoptDir, name), readFileSync(join(WASMOPT_BUILD, name)));
    const core = await buildCoreModule(baseDir);
    writeFileSync(join(wasmoptDir, "core.mjs"), readFileSync(join(baseDir, "core.mjs")));
    writeFileSync(join(wasmoptDir, "blank.html"), BLANK_HTML);
    copyTree(RUNTIME_DIST, join(wasmoptDir, "runtime"));
    const glueText = readFileSync(join(baseDir, "convertlib.js"), "utf8");
    const wasmBytes = readFileSync(join(baseDir, "convertlib.wasm"));
    const embeddedBytes = buildEmbeddedGlue(glueText, wasmBytes, join(baseDir, "convertlib.embedded.js"));
    const resolveBare = stageBrowserResolvable(baseDir);
    writeFileSync(join(baseDir, "convertlib.js"), resolveBare(glueText));
    writeFileSync(join(baseDir, "convertlib.embedded.js"), resolveBare(readFileSync(join(baseDir, "convertlib.embedded.js"), "utf8")));
    writeFileSync(join(wasmoptDir, "convertlib.js"), resolveBare(readFileSync(join(wasmoptDir, "convertlib.js"), "utf8")));

    // Sizes are facts, recorded once: the project does not chase them.
    const sizes = {
      note: "measured facts, not targets — no lever in this record aims at a byte column",
      lib_wasm_bytes: wasmBytes.length,
      lib_glue_js_bytes: Buffer.byteLength(glueText),
      lib_dts_bytes: readFileSync(join(baseDir, "convertlib.d.ts")).length,
      lib_abi_json_bytes: readFileSync(join(baseDir, "convertlib.abi.json")).length,
      core_wasm_bytes: core.bytes,
      core_consumer_js_bytes: core.jsBytes,
      embedded_bundle_js_bytes: embeddedBytes,
      wasmopt_lib_wasm_bytes: readFileSync(join(wasmoptDir, "convertlib.wasm")).length,
      wasmopt_lib_glue_js_bytes: readFileSync(join(wasmoptDir, "convertlib.js")).length,
    };

    // --- Node legs.
    const nodeCold = {
      single: freshRoundsToStats(await nodeColdRounds(workUrl, "single", 5)),
      embedded: freshRoundsToStats(await nodeColdRounds(workUrl, "embedded", 3)),
      two_shared_core: freshRoundsToStats(await nodeColdRounds(workUrl, "two_shared", 3)),
      two_separate_cores: freshRoundsToStats(await nodeColdRounds(workUrl, "two_separate", 3)),
    };
    loads.push(loadAt("after node cold legs"));

    const boundary = { node: await nodeBoundaryLeg(baseDir) };
    loads.push(loadAt("after node boundary leg"));
    const kernel = { node: await nodeKernelLeg(baseDir) };
    loads.push(loadAt("after node kernel leg"));
    const wasmopt = {
      node: await wasmoptNodeLeg(baseDir, wasmoptDir),
      checksum_note: "the --wasm-opt module must answer the base module's exact kernel checksum",
    };
    if (wasmopt.node.checksum !== kernel.node.checksum) {
      throw new Error(`the --wasm-opt module's checksum (${wasmopt.node.checksum}) differs from the base module's (${kernel.node.checksum})`);
    }
    loads.push(loadAt("after wasmopt node leg"));

    // --- Chrome legs.
    const { findBrowser, launchBrowser } = await import("../packages/site/test/browser.mjs");
    const executable = findBrowser();
    if (executable === undefined) {
      const note = "no Chrome or Chromium found (set RHO_BROWSER) — the Chrome legs are skipped and the record carries the Node legs only";
      const record = {
        date: new Date().toISOString().slice(0, 10),
        library: libraryInfo(),
        machine: machineInfo(undefined),
        method: METHOD_TEXT,
        load_note: loadNote(gate, force),
        gate: gateSection(gate, force),
        loads,
        sizes,
        cold_start: { note: "one fresh process (Node) per round; phase mins across rounds; the total is the phases' sum", node: nodeCold },
        boundary,
        kernel,
        levers: { wasmopt: { node: wasmopt.node, chrome_cold: { skipped: note } }, bundling: { node_only: true }, shared_core: { node_only: true } },
        budgets: budgetsFromMeasured({ nodeCold, chromeCold: null, boundary, kernel, allowMissingChrome: true }),
        site_state: SITE_NOTE,
        chrome_leg: note,
      };
      writeRecord(out, record);
      console.log(`chrome: skipped — ${note}`);
      console.log(`record: ${out}`);
      return record;
    }
    const browser = await launchBrowser(executable);
    let chromeCold, warmOut, wasmoptCold;
    try {
      const { server, port } = await serveDir(baseDir);
      const base = `http://127.0.0.1:${port}`;
      try {
        chromeCold = {
          single: freshRoundsToStats(await chromeColdRounds(browser, base, "single", 5)),
          embedded: freshRoundsToStats(await chromeColdRounds(browser, base, "embedded", 3)),
          two_shared_core: freshRoundsToStats(await chromeColdRounds(browser, base, "two_shared", 3)),
          two_separate_cores: freshRoundsToStats(await chromeColdRounds(browser, base, "two_separate", 3)),
        };
      } finally {
        await server.close();
      }
      loads.push(loadAt("after chrome cold legs"));

      const wasmoptServe = await serveDir(wasmoptDir);
      try {
        wasmoptCold = freshRoundsToStats(await chromeColdRounds(browser, `http://127.0.0.1:${wasmoptServe.port}`, "single", 3));
      } finally {
        await wasmoptServe.server.close();
      }
      loads.push(loadAt("after wasmopt chrome leg"));

      const { server: warmServer, port: warmPort } = await serveDir(baseDir);
      try {
        const warmPage = await browser.open({ url: `http://127.0.0.1:${warmPort}/blank.html` });
        warmOut = await warmPage.evaluate(chromeWarmScript(`http://127.0.0.1:${warmPort}`));
        await warmPage.close();
      } finally {
        await warmServer.close();
      }
      loads.push(loadAt("after chrome warm legs"));
    } finally {
      await browser.close();
    }

    boundary.chrome = warmOut.boundary;
    kernel.chrome = warmOut.kernel;
    if (kernel.chrome.checksum_rho !== kernel.node.checksum) {
      throw new Error(`cross-host checksum mismatch: chrome ${kernel.chrome.checksum_rho} vs node ${kernel.node.checksum}`);
    }
    if (!kernel.chrome.checksums_equal) throw new Error("the Chrome page's library and twin checksums disagree");
    wasmopt.chrome_cold = wasmoptCold;
    wasmopt.summary =
      `the optimized module answers ${wasmopt.node.ratio}x the base module's Node kernel wall ` +
      `(${round2(wasmopt.node.opt_ms)} vs ${round2(wasmopt.node.base_ms)} ms) and ${round2(wasmoptCold.total_min_ms)} vs ` +
      `${chromeCold.single.total_min_ms} ms cold start in Chrome — the lever's honest target is the wall, and the wall is what the gate guards; the byte columns in sizes are facts`;

    const record = {
      date: new Date().toISOString().slice(0, 10),
      library: libraryInfo(),
      machine: machineInfo(warmOut.ua),
      method: METHOD_TEXT,
      load_note: loadNote(gate, force),
      gate: gateSection(gate, force),
      loads,
      sizes,
      cold_start: {
        note: "one fresh process (Node) or fresh page (Chrome) per round; phase mins across rounds; the total is the phases' sum, not a separately-timed wall",
        node: nodeCold,
        chrome: chromeCold,
      },
      boundary,
      kernel,
      levers: leversSection({ nodeCold, chromeCold, sizes, wasmopt }),
      budgets: budgetsFromMeasured({ nodeCold, chromeCold, boundary, kernel }),
      site_state: SITE_NOTE,
    };
    writeRecord(out, record);
    summarize(record, out);
    return record;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function freshRoundsToStats(rounds) {
  const totals = rounds.map((r) => r.total_ms);
  const phases = {};
  for (const r of rounds) {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v !== "number") continue;
      phases[k] = Math.min(phases[k] ?? Infinity, v);
    }
  }
  const phaseMin = {};
  for (const [k, v] of Object.entries(phases)) phaseMin[k] = round2(v);
  return { total_min_ms: round2(Math.min(...totals)), phase_min_ms: phaseMin, rounds_total_ms: totals.map(round2), rounds: rounds.length };
}

async function nodeColdRounds(workUrl, mode, count) {
  const driverPath = join(fileURLToPath(workUrl), "driver.mjs");
  writeFileSync(driverPath, NODE_DRIVER);
  const rounds = [];
  for (let i = 0; i < count; i++) {
    const run = spawnSync(process.execPath, [driverPath, mode, workUrl], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`the Node cold driver (${mode}) failed:\n${run.stderr}`);
    rounds.push(JSON.parse(run.stdout));
  }
  return rounds;
}

/**
 * One fresh headless-Chrome page per cold-start round; each round's URLs
 * carry their own cache-busting query, so the fetches are real.
 */
async function chromeColdRounds(browser, base, mode, count) {
  const rounds = [];
  for (let i = 0; i < count; i++) {
    // The page loads from the served origin itself (a consumer page does):
    // an about:blank page has an opaque origin, whose module imports are
    // cross-origin and CORS-refused.
    const page = await browser.open({ url: `${base}/blank.html` });
    try {
      rounds.push(await page.evaluate(chromeColdScript(base, mode)));
    } finally {
      await page.close();
    }
  }
  return rounds;
}

/** The record's library header (the artifact set the tree ships today). */
function libraryInfo() {
  return {
    name: "convertlib",
    source: "lab/libbudget/convertlib (src/main.rho)",
    build: "rho build --lib — the dynamic shape's four-file artifact set plus the package.json skeleton; the runtime core here is the compiler's core provider build, provisioned the way any host provisions it. A standalone packaging shape is not in this tree yet; the record measures the artifact set that exists.",
    exports: ["add", "mix", "shout", "count", "echoBytes", "echoF32", "frameStats", "toGray", "sumBytes"],
    kernel: `toGray: RGBA8 ${FRAME_W}x${FRAME_H} frame in, grayscale out, luma = (r*299 + g*587 + b*114) / 1000 (the lab luma kernel's weights); checksum = the gray bytes' sum, exact`,
  };
}

/** The record's gate section: the readings the run rode, named. */
function gateSection(gate, force) {
  const load = os.loadavg()[0];
  return {
    verdict: gate.decision.forced ? "proceeded-forced" : "proceeded",
    calibration: {
      observed_ms: round2(gate.reading.observedMs),
      reference_ms: gate.reading.referenceMs,
      ratio: round2(gate.reading.ratio),
      verdict: gate.reading.verdict,
    },
    load_1m: Number(load.toFixed(2)),
    quiet_bar: QUIET_LOADAVG_1M,
    quiet_bar_met: load < QUIET_LOADAVG_1M,
  };
}

/** The site-consumption note: where this record is read. */
const SITE_NOTE =
  "the website renders lab/results/baseline.json only — no lab-records page exists — so this record is consumed by the lab: " +
  "the budget gate (node lab/libbudget.mjs --gate), the walls-ledger row that re-takes it on a quiet machine, and the sample " +
  "library README's generated numbers (node lab/libbudget.mjs --readme); this note is the site branch of the record's consumption law";

function machineInfo(chromeUa) {
  const cpus = os.cpus();
  return {
    node: process.version,
    v8: process.versions.v8,
    cpu: cpus[0]?.model?.trim() ?? "unknown",
    os: `${os.type()} ${os.arch()} ${os.release()}`,
    cores: os.availableParallelism(),
    browser: chromeUa ?? "not read (no browser leg)",
  };
}

function loadNote(gate, force) {
  const load = os.loadavg()[0];
  if (gate.decision.forced) {
    return `LOADED-MACHINE NUMBERS — the operator forced past the load bar (load ${load.toFixed(2)} >= ${QUIET_LOADAVG_1M}, calibration healthy); mins across rounds under the churn guard are provisional floors; the walls-ledger row re-takes this record on a quiet machine`;
  }
  if (load < QUIET_LOADAVG_1M) {
    return "quiet machine (the quiet gate passed: calibration inside its band, load under the recipe's bar) — these are quiet-window numbers";
  }
  return `LOADED-MACHINE NUMBERS — the quiet gate refused (calibration ${gate.reading.ratio.toFixed(2)}x, load ${load.toFixed(2)} >= ${QUIET_LOADAVG_1M}); the run proceeded under the lab's loaded-era recipe (mins across interleaved rounds under the churn guard) and these walls are provisional floors; the walls-ledger row re-takes this record on a quiet machine`;
}

function leversSection({ nodeCold, chromeCold, sizes, wasmopt }) {
  return {
    bundling: {
      lever: "bundling shape — the shipped sibling-wasm loader pair against a single-file embedded-base64 bundle (what an inlining bundler produces); cold start is the target, sizes are facts",
      node: {
        sibling_total_ms: nodeCold.single.total_min_ms,
        embedded_total_ms: nodeCold.embedded.total_min_ms,
        ratio: round4(nodeCold.embedded.total_min_ms / nodeCold.single.total_min_ms),
      },
      chrome: {
        sibling_total_ms: chromeCold.single.total_min_ms,
        embedded_total_ms: chromeCold.embedded.total_min_ms,
        ratio: round4(chromeCold.embedded.total_min_ms / chromeCold.single.total_min_ms),
      },
      sizes_fact: {
        sibling_pair_bytes: sizes.lib_glue_js_bytes + sizes.lib_wasm_bytes,
        embedded_bundle_js_bytes: sizes.embedded_bundle_js_bytes,
        note: "facts only — the base64 payload inflates the file by a third; no lever here aims at it",
      },
    },
    wasmopt: {
      node: wasmopt.node,
      chrome_cold: wasmopt.chrome_cold,
      summary: wasmopt.summary,
    },
    shared_core: {
      lever: "shared core — two library loads against ONE runtime-core instance (the dynamic shape's shared-window law) against two loads each with its own core; cold start is the target",
      node: {
        two_shared_core_ms: nodeCold.two_shared_core.total_min_ms,
        two_separate_cores_ms: nodeCold.two_separate_cores.total_min_ms,
        ratio: round4(nodeCold.two_shared_core.total_min_ms / nodeCold.two_separate_cores.total_min_ms),
      },
      chrome: {
        two_shared_core_ms: chromeCold.two_shared_core.total_min_ms,
        two_separate_cores_ms: chromeCold.two_separate_cores.total_min_ms,
        ratio: round4(chromeCold.two_shared_core.total_min_ms / chromeCold.two_separate_cores.total_min_ms),
      },
    },
  };
}

/** Budget multipliers over the measured floors, named in the record. */
const BUDGET_MULTIPLIERS = { wall: 3, perCallNs: 5, throughputDivisor: 2, ratio: 2 };

function budgetsFromMeasured({ nodeCold, chromeCold, boundary, kernel, allowMissingChrome = false }) {
  const checks = [];
  const push = (name, kind, value, unit, note) => checks.push({ name, kind, value, unit, note });
  const chrome = (fn) => {
    if (chromeCold === null) {
      if (!allowMissingChrome) throw new Error("a Chrome budget was derived with no Chrome measurement");
      return;
    }
    fn();
  };
  chrome(() => push("chrome_cold_total_ms", "max", Math.ceil(chromeCold.single.total_min_ms * BUDGET_MULTIPLIERS.wall), "ms", "cold start total, Chrome: measured floor x wall multiplier"));
  push("node_cold_total_ms", "max", Math.ceil(nodeCold.single.total_min_ms * BUDGET_MULTIPLIERS.wall), "ms", "cold start total, Node: measured floor x wall multiplier");
  chrome(() => push("chrome_kernel_rho_ms", "max", Math.ceil(kernel.chrome.rho_min_ms * BUDGET_MULTIPLIERS.wall), "ms", "kernel wall, Chrome: measured floor x wall multiplier"));
  push("node_kernel_rho_ms", "max", Math.ceil(kernel.node.rho_min_ms * BUDGET_MULTIPLIERS.wall), "ms", "kernel wall, Node: measured floor x wall multiplier");
  chrome(() => push("chrome_kernel_ratio", "max", round4(kernel.chrome.ratio * BUDGET_MULTIPLIERS.ratio), "x", "kernel rho/js ratio, Chrome: measured ratio x ratio multiplier"));
  push("node_kernel_ratio", "max", round4(kernel.node.ratio * BUDGET_MULTIPLIERS.ratio), "x", "kernel rho/js ratio, Node: measured ratio x ratio multiplier");
  chrome(() => push("chrome_kernel_throughput_mib_s", "min", Math.floor(kernel.chrome.rho_mib_s / BUDGET_MULTIPLIERS.throughputDivisor), "MiB/s", "kernel throughput floor, Chrome: measured / throughput divisor"));
  push("node_kernel_throughput_mib_s", "min", Math.floor(kernel.node.rho_mib_s / BUDGET_MULTIPLIERS.throughputDivisor), "MiB/s", "kernel throughput floor, Node: measured / throughput divisor");
  for (const [name, shape] of Object.entries(boundary.node.shapes)) {
    push(`node_${name}_per_call_ns`, "max", Math.ceil(shape.per_call_ns * BUDGET_MULTIPLIERS.perCallNs), "ns", `steady per-call cost, node ${name}: measured floor x per-call multiplier`);
  }
  if (chromeCold !== null) {
    for (const [name, shape] of Object.entries(boundary.chrome.shapes)) {
      push(`chrome_${name}_per_call_ns`, "max", Math.ceil(shape.per_call_ns * BUDGET_MULTIPLIERS.perCallNs), "ns", `steady per-call cost, chrome ${name}: measured floor x per-call multiplier`);
    }
  }
  return {
    derived_from:
      "the record's own measured floors x named multipliers — provisional until the walls-ledger re-take supplies quiet numbers; a quiet machine can only answer faster, so a loaded floor with headroom is a valid upper budget, and the gate re-derives nothing: it checks these",
    multipliers: BUDGET_MULTIPLIERS,
    first_call_note: "first-call walls are one-shot samples and carry no budget — the record keeps them as facts",
    checks,
  };
}

const METHOD_TEXT = [
  "Builds: `rho build --lib` twice (base and --wasm-opt) from lab/libbudget/convertlib, the core provider compiled in-process from the built @play-rho/compiler,",
  "the embedded bundle derived from the base glue. Cold start: one fresh Node process (driver in a temp work dir) or one fresh headless-Chrome page per round",
  "(each round's URLs uniquely cache-busted, the loopback server sends no-store); phase mins across rounds; process boot is the host's and stays out of the phases.",
  "Boundary: first call = the first call into each of 3 fresh loads (min); steady = 2 warm-up rounds, min of 7 rounds of fixed call counts (scalars 20000, the rest 5000),",
  "3 churn re-check rounds within 1.5x of the batch min — the verdict recorded. Kernel: sides (library, JavaScript twin) interleaved per round, 3 warm-ups,",
  "min of 9, 3 churn rounds per side; input from the lab's LCG; the checksum (gray bytes' sum) must agree between library and twin in every host and the",
  "wasm-opt variant, and every instance must answer liveObjects() === 0 — the load-immune assertions. All wall numbers are recorded, never asserted, in the",
  "measure run; the budget gate (`--gate`) is the only asserter and demands the quiet bar. Chrome drives through the site tests' browser harness",
  "(packages/site/test/browser.mjs; RHO_BROWSER names the browser when findBrowser() cannot).",
  "The Chrome pages load from the served origin under cross-origin isolation (COOP/COEP): without it the page clock answers 100us quanta;",
  "with it Chrome answers ~5us — the first-call columns ride that quantum, and the Node column is the fine-grained view.",
].join(" ");

function writeRecord(path, record) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
}

function summarize(record, out) {
  const c = record.cold_start;
  console.log(`cold start total (ms): node ${c.node.single.total_min_ms}, chrome ${c.chrome.single.total_min_ms}`);
  console.log(`boundary steady per-call (ns): node add ${record.boundary.node.shapes.i32_i32.per_call_ns}, chrome add ${record.boundary.chrome.shapes.i32_i32.per_call_ns}`);
  console.log(`kernel toGray (ms): node rho ${record.kernel.node.rho_min_ms} / js ${record.kernel.node.js_min_ms}, chrome rho ${record.kernel.chrome.rho_min_ms} / js ${record.kernel.chrome.js_min_ms}`);
  console.log(`checksum ${record.kernel.node.checksum} — equal across hosts and the wasm-opt variant`);
  console.log(`record: ${out}`);
}

// --- The budget gate ---------------------------------------------------------------

/**
 * The pure budget comparison, so tests drive it with synthetic numbers:
 * `values` a name->number map, `checks` the record's budget checks.
 * Every check answers {name, kind, budget, fresh, ok}; a breach names both
 * numbers. No wall clock inside.
 */
export function budgetVerdicts(values, checks) {
  return checks.map((c) => {
    const fresh = values[c.name];
    if (typeof fresh !== "number" || !Number.isFinite(fresh)) {
      return { name: c.name, kind: c.kind, budget: c.value, fresh, ok: false, error: "no fresh measurement" };
    }
    const ok = c.kind === "max" ? fresh <= c.value : fresh >= c.value;
    return { name: c.name, kind: c.kind, budget: c.value, fresh: round4(fresh), ok, unit: c.unit };
  });
}

/**
 * The gate: the quiet bar, then quick re-measurements of every budgeted
 * quantity, the churn probe on every batch, the clock re-validated
 * immediately before asserting, one more re-measure round on a
 * re-validated quiet clock before a breach fails. Exit 0 hold, 1 breach,
 * 2 not quiet / misbiased clock / churn. Nothing is ever written.
 */
async function runGate({ force }) {
  const gate = await readGate(force);
  if (!gate.decision.proceed) {
    console.error(gate.decision.message);
    return 2;
  }
  if (!existsSync(RECORD_PATH)) {
    console.error(`no committed record at ${RECORD_PATH} — measure first`);
    return 2;
  }
  const record = JSON.parse(readFileSync(RECORD_PATH, "utf8"));
  const checks = record.budgets?.checks;
  if (!Array.isArray(checks) || checks.length === 0) {
    console.error("the committed record carries no budget checks — measure first");
    return 2;
  }
  if (!existsSync(CLI) || !existsSync(COMPILER)) {
    console.error("the built toolchain is missing — run pnpm build first");
    return 2;
  }
  if (!existsSync(join(BASE_BUILD, "convertlib.wasm")) || !existsSync(join(WASMOPT_BUILD, "convertlib.wasm"))) {
    buildLibrary("base");
    buildLibrary("wasmopt", ["--wasm-opt"]);
  }

  const work = mkdtempSync(join(ROOT, "lab", "libbudget", "gate-"));
  const values = {};
  const skips = [];
  try {
    const workUrl = pathToFileURL(work + "/").href;
    const baseDir = work;
    for (const name of ARTIFACT_NAMES) writeFileSync(join(baseDir, name), readFileSync(join(BASE_BUILD, name)));
    writeFileSync(join(baseDir, "blank.html"), BLANK_HTML);
    await buildCoreModule(baseDir);
    const resolveBare = stageBrowserResolvable(baseDir);
    writeFileSync(join(baseDir, "convertlib.js"), resolveBare(readFileSync(join(baseDir, "convertlib.js"), "utf8")));

    // The probe workload: the gate's own floor for the mid-gate clock
    // re-read (a few calibration-kernel reps timed now, re-read before
    // the assert).
    const { calibrationReading } = await import(pathToFileURL(CALIBRATION).href);
    const probe = () => {
      let acc = 0;
      for (let i = 0; i < 200000; i++) acc = (acc + Math.imul(i, 2654435761)) | 0;
      return acc;
    };
    const probeFloor = timedRounds(probe, { warmup: 2, rounds: 3, churn: 0 }).min;

    // Node cold (3 fresh processes) + churn.
    const nodeCold = await nodeColdRounds(workUrl, "single", 3);
    const nodeChurn = churnVerdict(nodeCold.map((r) => r.total_ms));
    if (nodeChurn.churning) skips.push(`node cold rounds spread ${round2(nodeChurn.median / nodeChurn.min)}x over ${CHURN_FACTOR}x (min ${round2(nodeChurn.min)}ms) — churn`);
    else values.node_cold_total_ms = nodeChurn.min;

    // Boundary (reduced) + churn verdicts per shape.
    const bnd = await nodeBoundaryLeg(baseDir, { rounds: 5 });
    for (const [name, shape] of Object.entries(bnd.shapes)) {
      if (!shape.churn_ok) skips.push(`node boundary ${name} churned past ${CHURN_FACTOR}x — churn`);
      else values[`node_${name}_per_call_ns`] = shape.per_call_ns;
    }

    // Kernel (reduced) + churn per side.
    const kn = await nodeKernelLeg(baseDir, { rounds: 5 });
    if (!kn.rho_churn_ok) skips.push(`node kernel rho churned past ${CHURN_FACTOR}x — churn`);
    else {
      values.node_kernel_rho_ms = kn.rho_min_ms;
      values.node_kernel_ratio = round4(kn.ratio);
      values.node_kernel_throughput_mib_s = round2(kn.rho_mib_s);
    }

    // Chrome legs, when a browser exists; without one the Chrome budgets
    // answer "no fresh measurement" by name and the Node verdicts still
    // run (a browser-less machine cannot check a browser budget).
    let chromeSkipped = null;
    const { findBrowser, launchBrowser } = await import("../packages/site/test/browser.mjs");
    const executable = findBrowser();
    if (executable === undefined) {
      chromeSkipped = "no Chrome or Chromium found (set RHO_BROWSER) — the Chrome budgets answer 'no fresh measurement'";
    } else {
      const browser = await launchBrowser(executable);
      const { server, port } = await serveDir(baseDir);
      try {
        const base = `http://127.0.0.1:${port}`;
        const cold = await chromeColdRounds(browser, base, "single", 3);
        const coldChurn = churnVerdict(cold.map((r) => r.total_ms));
        if (coldChurn.churning) skips.push(`chrome cold rounds spread ${round2(coldChurn.median / coldChurn.min)}x over ${CHURN_FACTOR}x (min ${round2(coldChurn.min)}ms) — churn`);
        else values.chrome_cold_total_ms = coldChurn.min;

        const warm = await browser.open({ url: `${base}/blank.html` });
        const pageOut = await warm.evaluate(chromeWarmScript(base));
        await warm.close();
        if (!pageOut.kernel.rho_churn_ok) skips.push(`chrome kernel rho churned past ${CHURN_FACTOR}x — churn`);
        else {
          values.chrome_kernel_rho_ms = pageOut.kernel.rho_min_ms;
          values.chrome_kernel_ratio = round4(pageOut.kernel.ratio);
          values.chrome_kernel_throughput_mib_s = round2(pageOut.kernel.rho_mib_s);
        }
        if (pageOut.kernel.checksum_rho !== kn.checksum) throw new Error(`cross-host checksum mismatch: chrome ${pageOut.kernel.checksum_rho} vs node ${kn.checksum}`);
        for (const [name, shape] of Object.entries(pageOut.boundary.shapes)) {
          if (!shape.churn_ok) skips.push(`chrome boundary ${name} churned past ${CHURN_FACTOR}x — churn`);
          else values[`chrome_${name}_per_call_ns`] = shape.per_call_ns;
        }
      } finally {
        await server.close();
        await browser.close();
      }
    }

    // The clock re-validation, immediately before asserting: the
    // calibration kernel re-read plus the gate probe against its
    // gate-time floor. Either signal saying the clock changed skips the
    // assert — a budget verdict on a drifted clock is exactly the false
    // red the wall law exists to prevent.
    const reRead = calibrationReading();
    const probeRe = timedRounds(probe, { warmup: 1, rounds: 3, churn: 0 });
    if (reRead.verdict === "loaded") {
      console.error(`clock drifted mid-gate (calibration re-read ${reRead.ratio.toFixed(2)}x) — the budgets are not asserted and nothing was written (RHO_LIBBUDGET-note: the re-validation is calibration-class; no flag bypasses it)`);
      return 2;
    }
    if (probeRe.min > probeFloor * CHURN_FACTOR) {
      console.error(`clock drifted mid-gate (gate probe re-read ${round2(probeRe.min)}ms against its ${round2(probeFloor)}ms floor) — the budgets are not asserted and nothing was written`);
      return 2;
    }

    if (chromeSkipped) skips.push(chromeSkipped);
    let verdicts = budgetVerdicts(values, checks);
    const breached = verdicts.filter((v) => !v.ok);
    if (breached.length > 0) {
      // One more re-measure round per breached quantity, on the
      // re-validated quiet clock, before the failure lands: load inflates
      // a reading, never deflates it, so the min across batches is the
      // honest number.
      const revalidate = calibrationReading();
      if (revalidate.verdict === "loaded") {
        console.error(`a budget breached but the clock re-validation read loaded (${revalidate.ratio.toFixed(2)}x) — not asserted, nothing decided`);
        return 2;
      }
      const extra = await reMeasureBreached({ work, workUrl, baseDir, breached, checks, values });
      verdicts = budgetVerdicts(values, checks);
    }
    const stillBreached = verdicts.filter((v) => !v.ok);
    printGate(verdicts, skips);
    if (stillBreached.length > 0) {
      console.error(`BUDGET BREACH: ${stillBreached.length} check(s) over budget on a quiet, re-validated clock — the gate fails`);
      return 1;
    }
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * One more re-measure round for every breached quantity (3 more cold
 * rounds or pages, 5 more kernel rounds, 2 more boundary rounds), mins
 * folded into `values`. Called only on a re-validated quiet clock.
 */
async function reMeasureBreached({ workUrl, baseDir, breached, values }) {
  const names = new Set(breached.map((v) => v.name));
  if (names.has("node_cold_total_ms")) {
    const rounds = await nodeColdRounds(workUrl, "single", 3);
    const churn = churnVerdict(rounds.map((r) => r.total_ms));
    if (!churn.churning) values.node_cold_total_ms = Math.min(values.node_cold_total_ms ?? Infinity, churn.min);
  }
  const nodeBoundaryNames = [...names].filter((n) => n.startsWith("node_") && n.endsWith("_per_call_ns"));
  if (nodeBoundaryNames.length > 0) {
    const bnd = await nodeBoundaryLeg(baseDir, { rounds: 2 });
    for (const name of nodeBoundaryNames) {
      const shape = bnd.shapes[name.slice("node_".length, -"_per_call_ns".length)];
      if (shape?.churn_ok) values[name] = Math.min(values[name] ?? Infinity, shape.per_call_ns);
    }
  }
  if (names.has("node_kernel_rho_ms") || names.has("node_kernel_ratio") || names.has("node_kernel_throughput_mib_s")) {
    const kn = await nodeKernelLeg(baseDir, { rounds: 5 });
    if (kn.rho_churn_ok) {
      values.node_kernel_rho_ms = Math.min(values.node_kernel_rho_ms ?? Infinity, kn.rho_min_ms);
      values.node_kernel_ratio = Math.min(values.node_kernel_ratio ?? Infinity, round4(kn.ratio));
      values.node_kernel_throughput_mib_s = Math.max(values.node_kernel_throughput_mib_s ?? 0, round2(kn.rho_mib_s));
    }
  }
  const chromeNames = [...names].filter((n) => n.startsWith("chrome_"));
  if (chromeNames.length === 0) return;
  const { findBrowser, launchBrowser } = await import("../packages/site/test/browser.mjs");
  const executable = findBrowser();
  if (executable === undefined) return;
  const browser = await launchBrowser(executable);
  const { server, port } = await serveDir(baseDir);
  try {
    const base = `http://127.0.0.1:${port}`;
    if (chromeNames.includes("chrome_cold_total_ms")) {
      const cold = await chromeColdRounds(browser, base, "single", 3);
      const churn = churnVerdict(cold.map((r) => r.total_ms));
      if (!churn.churning) values.chrome_cold_total_ms = Math.min(values.chrome_cold_total_ms ?? Infinity, churn.min);
    }
    const warmNeeded = chromeNames.some((n) => n.startsWith("chrome_kernel") || n.includes("_per_call_ns"));
    if (warmNeeded) {
      const warm = await browser.open({ url: `${base}/blank.html` });
      const pageOut = await warm.evaluate(chromeWarmScript(base));
      await warm.close();
      if (pageOut.kernel.rho_churn_ok) {
        if (names.has("chrome_kernel_rho_ms")) values.chrome_kernel_rho_ms = Math.min(values.chrome_kernel_rho_ms ?? Infinity, pageOut.kernel.rho_min_ms);
        if (names.has("chrome_kernel_ratio")) values.chrome_kernel_ratio = Math.min(values.chrome_kernel_ratio ?? Infinity, round4(pageOut.kernel.ratio));
        if (names.has("chrome_kernel_throughput_mib_s")) values.chrome_kernel_throughput_mib_s = Math.max(values.chrome_kernel_throughput_mib_s ?? 0, round2(pageOut.kernel.rho_mib_s));
      }
      for (const [name, shape] of Object.entries(pageOut.boundary.shapes)) {
        const key = `chrome_${name}_per_call_ns`;
        if (names.has(key) && shape.churn_ok) values[key] = Math.min(values[key] ?? Infinity, shape.per_call_ns);
      }
    }
  } finally {
    await server.close();
    await browser.close();
  }
}

function printGate(verdicts, skips) {
  for (const skip of skips) console.log(`skip: ${skip}`);
  for (const v of verdicts) {
    const state = v.ok ? "ok" : "BREACH";
    console.log(`${v.name.padEnd(40)} ${String(v.fresh).padStart(10)} ${String(v.budget).padStart(10)} ${v.unit ?? ""}  ${state}`);
  }
}

// --- The README generation -----------------------------------------------------------

/**
 * The README's measured section, generated from the record — the sample
 * library's numbers are never hand-written. Pure text of the record in,
 * section text out; the test pins the committed README to it.
 */
export function readmeNumbers(record) {
  const L = [];
  const c = record.cold_start;
  const k = record.kernel;
  L.push(`Every number here is generated from the lane's committed record (\`lab/results/${record.date ? "libbudget" : "libbudget"}.json\`, ${record.date}) — never hand-written; regenerate with \`node lab/libbudget.mjs --readme\`. ${record.load_note}`);
  L.push("");
  L.push("Sizes (measured facts, not targets — the project does not chase byte sizes):");
  L.push("");
  L.push("| Artifact | Bytes |");
  L.push("| --- | ---: |");
  L.push(`| convertlib.wasm (the library module) | ${record.sizes.lib_wasm_bytes.toLocaleString("en-US")} |`);
  L.push(`| convertlib.js (the loader glue) | ${record.sizes.lib_glue_js_bytes.toLocaleString("en-US")} |`);
  L.push(`| convertlib.d.ts | ${record.sizes.lib_dts_bytes.toLocaleString("en-US")} |`);
  L.push(`| convertlib.abi.json | ${record.sizes.lib_abi_json_bytes.toLocaleString("en-US")} |`);
  L.push(`| runtime core (provider wasm) | ${record.sizes.core_wasm_bytes.toLocaleString("en-US")} |`);
  L.push(`| runtime core (consumer module) | ${record.sizes.core_consumer_js_bytes.toLocaleString("en-US")} |`);
  L.push(`| embedded single-file bundle (glue + module) | ${record.sizes.embedded_bundle_js_bytes.toLocaleString("en-US")} |`);
  L.push(`| --wasm-opt module (fact only) | ${record.sizes.wasmopt_lib_wasm_bytes.toLocaleString("en-US")} |`);
  L.push("");
  L.push("Cold start (phase mins across fresh processes / fresh pages; total = the phases' sum):");
  L.push("");
  L.push("| Host | import glue | core compile | core instantiate | lib read | lib compile | lib instantiate | first call | total |");
  L.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const [host, side] of [["Node", c.node.single], ["Chrome", c.chrome.single]]) {
    const p = side.phase_min_ms;
    L.push(`| ${host} | ${p.import_glue_ms ?? p.import_core_ms} | ${p.core_compile_ms} | ${p.core_instantiate_ms} | ${p.lib_read_ms} | ${p.lib_compile_ms} | ${p.lib_instantiate_ms} | ${p.first_call_ms} | ${side.total_min_ms} |`);
  }
  L.push("");
  L.push("Boundary (first call into a fresh instance; steady state = min per-call over 7 rounds of fixed counts, churn-guarded):");
  L.push("");
  L.push("| Shape | Node first (ns) | Node steady (ns) | Chrome first (ns) | Chrome steady (ns) |");
  L.push("| --- | ---: | ---: | ---: | ---: |");
  for (const s of SHAPES) {
    const n = record.boundary.node.shapes[s.name];
    const ch = record.boundary.chrome.shapes[s.name];
    L.push(`| ${n.desc} | ${Math.round(n.first_call_ns)} | ${Math.round(n.per_call_ns)} | ${Math.round(ch.first_call_ns)} | ${Math.round(ch.per_call_ns)} |`);
  }
  L.push("");
  L.push(`Conversion kernel \`toGray\` (RGBA8 ${k.node.w}x${k.node.h}, ${Math.round(k.node.input_bytes / 1048576)} MiB in):`);
  L.push("");
  L.push("| Host | rho library | JS twin | rho/JS | rho MiB/s | checksum (equal everywhere) |");
  L.push("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const [host, side] of [["Node", k.node], ["Chrome", k.chrome]]) {
    L.push(`| ${host} | ${round2(side.rho_min_ms)} ms | ${round2(side.js_min_ms)} ms | ${round2(side.ratio)} | ${round2(side.rho_mib_s)} | ${side.checksum ?? k.node.checksum} |`);
  }
  L.push("");
  L.push("Levers (A/B, measured; every byte column above is a fact, not a target):");
  L.push("");
  const lv = record.levers;
  L.push(`- bundling shape: the embedded single-file bundle loads at ${lv.bundling.node.ratio}x the sibling pair's wall in Node, ${lv.bundling.chrome.ratio}x in Chrome (cold-start totals ${lv.bundling.node.embedded_total_ms} vs ${lv.bundling.node.sibling_total_ms} ms Node, ${lv.bundling.chrome.embedded_total_ms} vs ${lv.bundling.chrome.sibling_total_ms} ms Chrome).`);
  L.push(`- --wasm-opt: ${lv.wasmopt.summary}`);
  L.push(`- shared core: two loads against one core ride ${lv.shared_core.node.ratio}x the two-core wall in Node, ${lv.shared_core.chrome.ratio}x in Chrome (${lv.shared_core.node.two_shared_core_ms} vs ${lv.shared_core.node.two_separate_cores_ms} ms Node, ${lv.shared_core.chrome.two_shared_core_ms} vs ${lv.shared_core.chrome.two_separate_cores_ms} ms Chrome).`);
  L.push("");
  L.push(`Soft budgets ride the record's \`budgets\` block (${record.budgets.derived_from}); \`node lab/libbudget.mjs --gate\` is the regression gate and asserts them only on a quiet, calibrated machine.`);
  L.push("");
  return L.join("\n");
}

/** Replace the README's generated section (between the lane's markers). */
export function regenerateReadme(readmeText, section) {
  const begin = "<!-- generated:libbudget begin -->";
  const end = "<!-- generated:libbudget end -->";
  const at = readmeText.indexOf(begin);
  const to = readmeText.indexOf(end);
  if (at < 0 || to < 0 || to < at) {
    throw new Error("the README's generated-section markers moved — the section between them is the record's, regenerate against the current markers");
  }
  return readmeText.slice(0, at + begin.length) + "\n" + section + readmeText.slice(to);
}

// --- Main -----------------------------------------------------------------------------

/**
 * The smoke run: the builds plus one round of every Node leg with reduced
 * counts, checksum equality asserted, no wall recorded — the shape check
 * that precedes any timed run.
 */
async function smokeRun() {
  const work = mkdtempSync(join(ROOT, "lab", "libbudget", "smoke-"));
  const workUrl = pathToFileURL(work + "/").href;
  try {
    const baseDir = work;
    writeFileSync(join(baseDir, "blank.html"), BLANK_HTML);
    for (const name of ARTIFACT_NAMES) writeFileSync(join(baseDir, name), readFileSync(join(BASE_BUILD, name)));
    const wasmoptDir = join(work, "pkg-wasmopt");
    mkdirSync(wasmoptDir, { recursive: true });
    for (const name of ARTIFACT_NAMES) writeFileSync(join(wasmoptDir, name), readFileSync(join(WASMOPT_BUILD, name)));
    await buildCoreModule(baseDir);
    writeFileSync(join(wasmoptDir, "core.mjs"), readFileSync(join(baseDir, "core.mjs")));
    buildEmbeddedGlue(readFileSync(join(baseDir, "convertlib.js"), "utf8"), readFileSync(join(baseDir, "convertlib.wasm")), join(baseDir, "convertlib.embedded.js"));
    const resolveBare = stageBrowserResolvable(baseDir);
    writeFileSync(join(baseDir, "convertlib.js"), resolveBare(readFileSync(join(baseDir, "convertlib.js"), "utf8")));
    writeFileSync(join(baseDir, "convertlib.embedded.js"), resolveBare(readFileSync(join(baseDir, "convertlib.embedded.js"), "utf8")));

    const nodeCold = await nodeColdRounds(workUrl, "single", 1);
    if (nodeCold[0].live !== 0) throw new Error("the cold round leaked");
    console.log(`smoke node cold single: total ${round2(nodeCold[0].total_ms)}ms (one round, untimed verdict)`);
    for (const mode of ["embedded", "two_shared", "two_separate"]) {
      const r = await nodeColdRounds(workUrl, mode, 1);
      if (r[0].live !== 0) throw new Error(`the ${mode} round leaked`);
      console.log(`smoke node cold ${mode}: total ${round2(r[0].total_ms)}ms`);
    }
    const bnd = await nodeBoundaryLeg(baseDir, { rounds: 2 });
    const kn = await nodeKernelLeg(baseDir, { rounds: 2 });
    const wo = await wasmoptNodeLeg(baseDir, wasmoptDir);
    if (kn.checksum !== wo.checksum) throw new Error("the wasm-opt module's checksum disagrees with the base module's");
    console.log(`smoke boundary shapes: ${Object.keys(bnd.shapes).length}, kernel checksum ${kn.checksum} equal across the base and --wasm-opt modules`);
    console.log("smoke ok");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes("--force") || process.env.RHO_LIBBUDGET_FORCE === "1";
  const outAt = args.indexOf("--out");
  const out = outAt >= 0 ? join(ROOT, args[outAt + 1]) : RECORD_PATH;

  if (args.includes("--readme")) {
    const record = JSON.parse(readFileSync(RECORD_PATH, "utf8"));
    writeFileSync(README_PATH, regenerateReadme(readFileSync(README_PATH, "utf8"), readmeNumbers(record)));
    console.log(`README regenerated from ${RECORD_PATH}`);
    return;
  }

  if (args.includes("--gate")) {
    process.exitCode = await runGate({ force });
    return;
  }

  if (args.includes("--smoke")) {
    // Compiles and checks without timing: the builds, one cold round per
    // Node mode, reduced boundary and kernel legs, checksum equality.
    // The family's smoke convention; the walls stay untimed.
    buildLibrary("base");
    buildLibrary("wasmopt", ["--wasm-opt"]);
    await smokeRun();
    return;
  }

  // The measure run: builds first (the committed tree carries sources, not
  // artifacts), then the legs.
  buildLibrary("base");
  buildLibrary("wasmopt", ["--wasm-opt"]);
  const record = await measure({ out, force });
  if (record === null) return; // the dead-run guard refused; the reason is printed
  if (out === RECORD_PATH) {
    writeFileSync(README_PATH, regenerateReadme(readFileSync(README_PATH, "utf8"), readmeNumbers(record)));
    console.log("README numbers regenerated from the fresh record");
  } else {
    console.log("record written beside the committed file — the README pins the committed record and was left alone");
  }
}

// The lane's script is also a library of its pure pieces (the gate
// decision, the budget verdicts, the README generation) — the lane's test
// imports them, so the run starts only when this file IS the entry point.
const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) await main();
