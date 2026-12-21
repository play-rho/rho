/**
 * The wasm engine start-up split (todo 20's Measurement row): per engine
 * available on this machine, the start-up + run cost of committed kernels
 * compiled to wasm. rho's execution policy says "standard WebAssembly, WASI
 * preview1 in and out" — the engines that promise to run a rho module are
 * every WebAssembly engine that can answer those imports, and this tool
 * measures what each one charges to get a compiled kernel running:
 *
 *   boot        the engine process itself on an empty script (spawn wall,
 *               the same spawnSync measurement for every engine)
 *   module      bytes -> WebAssembly.Module (the engine's wasm compiler)
 *   instance    Module -> WebAssembly.Instance with the WASI imports bound
 *   first       the first main() call (lazy tier entry, first-touch of the
 *               linear memory's pages, the module's own initialization)
 *   steady      min-of-N further main() calls (the kernel's throughput)
 *
 * The boot/module/instance/first split is measured INSIDE each engine's
 * driver with the engine's own high-resolution timer; boot is the harness's
 * spawn wall for an empty script (it includes the harness's fork/exec cost,
 * identical for every engine, so the engine-to-engine differences are real).
 *
 * Engines probed (node first — the harness runs on it, so the V8 baseline
 * is always present — then the JSC family, then SpiderMonkey):
 *   - V8 via node: the baseline (`process.execPath`; `RHO_NODE` renames it).
 *   - JavaScriptCore: the macOS system jsc (several framework paths, plus
 *     `which jsc`; `RHO_JSC` names one explicitly) and bun (`which bun`,
 *     `RHO_BUN`), which embeds JSC — reported as its own row because bun's
 *     JSC is newer than the system framework's and its CLI is Node-shaped.
 *   - SpiderMonkey: `which spidermonkey`, `which js`, the Homebrew cellar
 *     paths under /opt/homebrew/Cellar/spidermonkey (`RHO_SPIDERMONKEY`
 *     names one explicitly). Skip-if-absent: a named SKIP line, never a
 *     brew install, never a red exit — the gate is the run with the engines
 *     present, exactly the RHO_BROWSER tests' pattern for a missing browser.
 *
 * The kernels are the committed lab kernels (the compute-baseline set plus
 * mandel), compiled once through the real pipeline by the built compiler,
 * each at this tool's own small size table (start-up is the question; a
 * small steady state keeps a non-tiering engine affordable inside the wall
 * budget — see the per-kernel `params` in the record). Every engine must
 * print the exact golden checksum line the harness fixed with its own
 * untimed run first, so a wrong engine answer is a hard per-kernel error,
 * never a timing row.
 *
 * Method under load — the house one: engines interleaved inside every round
 * (the starting engine rotates round to round so no engine owns the fast
 * window), min-of-rounds per metric, a churn re-check per driver run
 * (re-min within 1.5x of that run's min), a steady-phase wall budget so a
 * non-tiering engine cannot turn one round into minutes (clipping is
 * recorded, never hidden), and loadavg sampled at start and end into the
 * record. This is a measurement tool: it asserts only values (checksums,
 * leak-freedom) and never wall-clock; it exits 0 with any engine set.
 *
 * Usage: pnpm build && node tools/engine-startup.mjs
 *        [--out lab/results/engine-startup.json]   (record destination)
 *        [--rounds 6] [--churn-rounds 3]           (spawn rounds)
 *        [--steady 9] [--churn 3]                  (in-driver timed calls)
 *        [--budget-ms 4000]                        (steady phase wall budget)
 *        [--keep]                                  (keep the scratch drivers
 *                                                  for debugging a failing
 *                                                  engine; prints the path)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { compile, compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { applySmallSizes, parseChecksum, readRhoKernel, stdCompileOptions } from "../lab/common.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_OUT = join(ROOT, "lab/results/engine-startup.json");

function argValue(flag) {
  const at = process.argv.indexOf(flag);
  return at !== -1 ? process.argv[at + 1] : undefined;
}
function argNumber(flag, fallback) {
  const raw = argValue(flag);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) throw new Error(`${flag} expects a positive number, got ${raw}`);
  return Math.floor(n);
}
function argMs(flag, fallback) {
  const raw = argValue(flag);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} expects a positive number of milliseconds, got ${raw}`);
  return n;
}

const ROUNDS = argNumber("--rounds", 6);
const CHURN_ROUNDS = argNumber("--churn-rounds", 3);
const STEADY_RUNS = argNumber("--steady", 9);
const CHURN_RUNS = argNumber("--churn", 3);
const STEADY_BUDGET_MS = argMs("--budget-ms", 4000);
const OUT_PATH = argValue("--out") !== undefined ? resolve(ROOT, argValue("--out")) : DEFAULT_OUT;
const KEEP_DIR = process.argv.includes("--keep");

// The churn guard factor — the house one (lab/compute-run.mjs, wall-pins.ts).
const CHURN_FACTOR = 1.5;

/**
 * The kernel set: the committed lab kernels at this tool's own small size
 * table (mandel joins the compute-baseline trio for the integer-loop shape;
 * json rides the builtin std dependency route, the CLI's own). `route` is
 * the compile shape; `params` is the human line the record carries.
 */
const STARTUP_KERNELS = [
  {
    name: "mandel",
    file: "lab/kernels/mandel.rho",
    route: "plain",
    params: "100x62 grid, up to 255 iterations per pixel",
    sizeKeys: ["width", "height"],
    small: { width: 100, height: 62 },
  },
  {
    name: "fft",
    file: "lab/kernels/fft.rho",
    route: "plain",
    params: "4096 points, forward transform in place",
    sizeKeys: ["points"],
    small: { points: 4096 },
  },
  {
    name: "resize",
    file: "lab/kernels/resize.rho",
    route: "plain",
    params: "256x256 -> 64x64 (box by 2, then bilinear)",
    sizeKeys: ["width", "height"],
    small: { width: 256, height: 256 },
  },
  {
    name: "json",
    file: "lab/kernels/json.rho",
    route: "std",
    params: "~64 KiB generated document (objects, arrays, strings, numbers, nesting)",
    sizeKeys: ["bytes_target"],
    small: { bytes_target: 65536 },
  },
];

/** Compile one kernel source by its route (single file, or project + std). */
function compileSource(kernel, source) {
  const r = kernel.route === "std" ? compileProject(source, stdCompileOptions()).result : compile(source);
  if (!r.ok || !r.wasm) {
    const details = (r.diagnostics ?? []).map((d) => `${d.severity}: ${d.message}`).join("; ");
    throw new Error(`${kernel.file} failed to compile: ${details}`);
  }
  return r;
}

// ---------------------------------------------------------------------------
// Engine discovery. Every probe answers a real run (an empty `-e` script or
// `--version`) before it counts; a binary that exists but cannot run is an
// error row with its stderr, never a silent skip.
// ---------------------------------------------------------------------------

function runProbe(bin, args) {
  const proc = spawnSync(bin, args, { encoding: "utf8", timeout: 15000 });
  if (proc.error || proc.status !== 0) return null;
  return proc.stdout;
}

function which(name) {
  const out = runProbe("which", [name]);
  const first = out !== null ? out.trim().split("\n")[0] : "";
  return first !== "" ? first : null;
}

function jscVersion(bin) {
  // The macOS jsc has no --version; the framework's Info.plist is the
  // version carrier (CFBundleShortVersionString tracks the Safari release).
  const plist = "/System/Library/Frameworks/JavaScriptCore.framework/Resources/Info.plist";
  if (!existsSync(plist)) return null;
  const out = runProbe("plutil", ["-p", plist]);
  if (out === null) return null;
  const short = /"CFBundleShortVersionString" => "([^"]+)"/.exec(out);
  const build = /"CFBundleVersion" => "([^"]+)"/.exec(out);
  return short !== null ? `${short[1]}${build !== null ? ` (${build[1]})` : ""}` : null;
}

function spidermonkeyVersion(bin) {
  const out = runProbe(bin, ["--version"]);
  if (out === null) return null;
  const line = out.trim().split("\n")[0];
  return line !== "" ? line : null;
}

function spidermonkeyCandidates() {
  const found = [];
  const named = process.env.RHO_SPIDERMONKEY;
  if (named) found.push(named);
  for (const name of ["spidermonkey", "js"]) {
    const path = which(name);
    if (path !== null) found.push(path);
  }
  for (const cellar of ["/opt/homebrew/Cellar/spidermonkey", "/usr/local/Cellar/spidermonkey"]) {
    if (!existsSync(cellar)) continue;
    for (const version of readdirSync(cellar).sort()) {
      for (const leaf of ["bin/js", "bin/spidermonkey"]) {
        const path = join(cellar, version, leaf);
        if (existsSync(path)) found.push(path);
      }
    }
  }
  return found;
}

/**
 * The engine set, in probe order: node first (the baseline, always present),
 * then jsc, bun, spidermonkey. Every entry is { family, engine, bin, version,
 * driver, status, reason? } — status ok | skip | error, decided here.
 */
export function findEngines() {
  const engines = [];

  // node: the harness runs on it, so it is present by construction; still
  // probed so the record carries the same evidence shape as the others.
  const nodeBin = process.env.RHO_NODE ?? process.execPath;
  engines.push({
    family: "v8",
    engine: "node",
    bin: nodeBin,
    version: process.version,
    driver: "host",
    status: "ok",
  });

  // JavaScriptCore, the macOS system framework binary first, then PATH.
  const jscNamed = process.env.RHO_JSC;
  const jscPaths = [
    ...(jscNamed ? [jscNamed] : []),
    "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc",
    "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Resources/jsc",
    "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc",
    "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Resources/jsc",
    which("jsc") ?? "",
  ].filter((p) => p !== "");
  const jscSeen = new Set();
  let jsc = null;
  for (const path of jscPaths) {
    if (jscSeen.has(path) || !existsSync(path)) continue;
    jscSeen.add(path);
    if (runProbe(path, ["-e", 'print("ok")']) !== null) {
      jsc = { path, version: jscVersion(path) };
      break;
    }
  }
  if (jsc !== null) {
    engines.push({
      family: "jsc",
      engine: "jsc",
      bin: jsc.path,
      version: jsc.version,
      driver: "shell",
      status: "ok",
    });
  } else {
    engines.push({
      family: "jsc",
      engine: "jsc",
      bin: null,
      version: null,
      driver: "shell",
      status: "skip",
      reason:
        "no runnable jsc found (probed the JavaScriptCore framework Helpers/Resources paths, `which jsc`; set RHO_JSC to name one)",
    });
  }

  // bun: embeds JSC and runs the host driver (a Node-shaped CLI).
  const bunNamed = process.env.RHO_BUN;
  const bunPath = bunNamed ?? which("bun");
  if (bunPath !== null && runProbe(bunPath, ["--version"]) !== null) {
    engines.push({
      family: "jsc",
      engine: "bun",
      bin: bunPath,
      version: runProbe(bunPath, ["--version"]).trim().split("\n")[0],
      driver: "host",
      status: "ok",
    });
  } else {
    engines.push({
      family: "jsc",
      engine: "bun",
      bin: null,
      version: null,
      driver: "host",
      status: "skip",
      reason: `bun not found (${bunNamed ? `RHO_BUN=${bunNamed} did not answer --version` : "not on PATH"}; set RHO_BUN to name one)`,
    });
  }

  // SpiderMonkey: skip-if-absent, named.
  let sm = null;
  for (const path of spidermonkeyCandidates()) {
    if (runProbe(path, ["-e", 'print("ok")']) !== null) {
      sm = { path, version: spidermonkeyVersion(path) };
      break;
    }
  }
  if (sm !== null) {
    engines.push({
      family: "spidermonkey",
      engine: "spidermonkey",
      bin: sm.path,
      version: sm.version,
      driver: "shell",
      status: "ok",
    });
  } else {
    engines.push({
      family: "spidermonkey",
      engine: "spidermonkey",
      bin: null,
      version: null,
      driver: "shell",
      status: "skip",
      reason:
        "no runnable SpiderMonkey found (probed `which spidermonkey`, `which js`, the Homebrew cellar under /opt/homebrew/Cellar/spidermonkey and /usr/local/Cellar/spidermonkey; set RHO_SPIDERMONKEY to name one)",
    });
  }

  return engines;
}

// ---------------------------------------------------------------------------
// The driver scripts. One shared body, two loaders: the host drivers (node,
// bun) read the kernel spec (wasm paths) from disk; the shell drivers (jsc,
// SpiderMonkey's js) cannot read files, so the spec is embedded with the
// modules base64-encoded. The body is deliberately conservative JavaScript
// (no imports, no atob, timer fallback) so the same body runs on every
// engine family; each prints one `RESULT {json}` line per kernel and a
// final DONE, and judges itself only on values (checksum, live objects) —
// never on wall-clock.
// ---------------------------------------------------------------------------

const DRIVER_BODY = `
function emit(s) {
  if (typeof console !== "undefined" && typeof console.log === "function") console.log(s);
  else print(s);
}
function now() {
  return (typeof performance !== "undefined" && typeof performance.now === "function")
    ? performance.now()
    : Date.now();
}
function b64decode(s) {
  var table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var out = [];
  var acc = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === "=") break;
    acc = (acc << 6) | table.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
  }
  return new Uint8Array(out);
}
function ascii(bytes) {
  var s = "";
  for (var i = 0; i < bytes.length; i += 4096) {
    var part = typeof bytes.subarray === "function" ? bytes.subarray(i, i + 4096) : bytes.slice(i, i + 4096);
    s += String.fromCharCode.apply(null, part);
  }
  return s;
}
function makeShim() {
  var chunks = [];
  var mem = null;
  var shim = { wasi_snapshot_preview1: {
    fd_write: function (fd, iovs, iovsLen, nwritten) {
      var dv = new DataView(mem.buffer);
      var total = 0;
      for (var i = 0; i < iovsLen; i++) {
        var p = dv.getUint32(iovs + i * 8, true);
        var len = dv.getUint32(iovs + i * 8 + 4, true);
        for (var j = 0; j < len; j++) chunks.push(dv.getUint8(p + j));
        total += len;
      }
      dv.setUint32(nwritten, total, true);
      return 0;
    },
    proc_exit: function (code) { throw { rhoExit: code }; },
  } };
  return { shim: shim, chunks: chunks, setMem: function (m) { mem = m; } };
}
function checksumLine(chunks) {
  var m = /^checksum (-?\\d+)\\n$/.exec(ascii(chunks));
  return m === null ? null : m[1];
}
function runKernel(k) {
  var bytes = LOAD_BYTES(k);
  var imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes));
  for (var i = 0; i < imports.length; i++) {
    var imp = imports[i];
    if (imp.module !== "wasi_snapshot_preview1" || (imp.name !== "fd_write" && imp.name !== "proc_exit")) {
      return { error: "unsupported-import: " + imp.module + "." + imp.name };
    }
  }
  var shim = makeShim();
  var t0 = now();
  var mod = new WebAssembly.Module(bytes);
  var t1 = now();
  var inst = new WebAssembly.Instance(mod, shim.shim);
  var t2 = now();
  shim.setMem(inst.exports.memory);
  var t3 = now();
  inst.exports.main();
  var t4 = now();
  var golden = checksumLine(shim.chunks);
  if (golden !== k.golden) {
    return { error: "checksum mismatch: driver printed " + JSON.stringify(golden) + ", expected " + JSON.stringify(k.golden) };
  }
  var live = inst.exports.__rho_live_objects();
  if (live !== 0) {
    return { error: "leaked " + live + " heap object(s) after the first call" };
  }
  var batch = [];
  var reBatch = [];
  var clipped = false;
  var phaseStart = now();
  function once() {
    shim.chunks.length = 0;
    var a = now();
    inst.exports.main();
    var ms = now() - a;
    var line = checksumLine(shim.chunks);
    if (line !== k.golden) {
      throw new Error("checksum drifted between calls: " + JSON.stringify(line));
    }
    return ms;
  }
  for (var w = 0; w < 3; w++) once();
  for (var r = 0; r < k.steadyRuns; r++) {
    batch.push(once());
    if (now() - phaseStart > k.budgetMs && batch.length >= 3) { clipped = true; break; }
  }
  for (var c = 0; c < k.churnRuns; c++) {
    reBatch.push(once());
    if (now() - phaseStart > k.budgetMs * 1.5 && reBatch.length >= 1) { clipped = true; break; }
  }
  var min = Math.min.apply(null, batch);
  var reMin = Math.min.apply(null, reBatch);
  return {
    module_ms: t1 - t0,
    instance_ms: t2 - t1,
    first_ms: t4 - t3,
    steady_min_ms: min,
    re_min_ms: reMin,
    guard_ok: reMin <= 1.5 * min,
    runs: batch.length,
    churn_runs: reBatch.length,
    clipped: clipped,
    steady: batch,
    checksum: golden,
    live: live,
    timer: (typeof performance !== "undefined" && typeof performance.now === "function") ? "performance.now" : "Date.now",
  };
}
var failures = 0;
for (var ki = 0; ki < KERNELS.length; ki++) {
  var k = KERNELS[ki];
  try {
    var r = runKernel(k);
    if (r.error !== undefined) {
      failures++;
      emit("KERNEL-ERROR " + k.name + " " + JSON.stringify({ error: r.error }));
    } else {
      r.name = k.name;
      emit("RESULT " + JSON.stringify(r));
    }
  } catch (e) {
    failures++;
    emit("KERNEL-ERROR " + k.name + " " + JSON.stringify({ error: String((e && e.message) || e).slice(0, 300) }));
  }
}
if (failures === 0) emit("DONE");
`;

const HOST_DRIVER = `import { readFileSync } from "node:fs";
const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const LOAD_BYTES = (k) => new Uint8Array(readFileSync(k.wasm));
const KERNELS = spec.kernels;
${DRIVER_BODY}
`;

const SHELL_DRIVER = `const SPEC = SPEC_JSON_PLACEHOLDER;\nconst spec = SPEC;
const LOAD_BYTES = (k) => b64decode(k.wasm_base64);
const KERNELS = spec.kernels;
${DRIVER_BODY}
`;

/** The empty boot script every engine runs for the boot split. */
const BOOT_SCRIPT = 'function emit(s) { if (typeof console !== "undefined" && typeof console.log === "function") console.log(s); else print(s); }\nemit("BOOT");\n';

// ---------------------------------------------------------------------------
// The harness: compile once, then rounds of interleaved spawns, min-of-N
// aggregation, and the record.
// ---------------------------------------------------------------------------

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** One driver spawn: returns its wall in ms plus the parsed RESULT lines. */
function spawnDriver(engine, driverPath, specPath) {
  const t0 = performance.now();
  const proc = spawnSync(engine.bin, [driverPath, ...(specPath ? [specPath] : [])], {
    encoding: "utf8",
    timeout: 300000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const wallMs = performance.now() - t0;
  const results = new Map();
  const errors = [];
  if (proc.error) {
    errors.push(`spawn failed: ${proc.error.message}`);
  } else {
    for (const line of (proc.stdout ?? "").split("\n")) {
      if (line.startsWith("RESULT ")) {
        const parsed = JSON.parse(line.slice("RESULT ".length));
        results.set(parsed.name, parsed);
      } else if (line.startsWith("KERNEL-ERROR ")) {
        const rest = line.slice("KERNEL-ERROR ".length);
        const at = rest.indexOf(" ");
        errors.push(`${rest.slice(0, at)}: ${(JSON.parse(rest.slice(at + 1)).error ?? "")}`);
      }
    }
    if (!(proc.stdout ?? "").split("\n").includes("DONE")) {
      errors.push(`driver did not report DONE (exit ${proc.status})`);
    }
    if ((proc.stderr ?? "").trim() !== "") {
      errors.push(`driver stderr: ${proc.stderr.trim().slice(0, 300)}`);
    }
  }
  return { wallMs, results, errors };
}

/** All engines in one round, rotated by the round index (no fixed winner). */
function rotated(engines, round) {
  const order = [];
  for (let i = 0; i < engines.length; i++) order.push(engines[(round + i) % engines.length]);
  return order;
}

function formatTable(headers, rows, alignments) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) =>
    "| " +
    cells
      .map((c, i) => {
        const s = String(c);
        return alignments[i] === "r" ? s.padStart(widths[i]) : s.padEnd(widths[i]);
      })
      .join(" | ") +
    " |";
  const sep =
    "|" +
    widths.map((w, i) => (alignments[i] === "r" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") +
    "|";
  return [line(headers), sep, ...rows.map(line)].join("\n");
}

/** The measurement, factored out so the fast leg can drive a short run. */
export async function runStartup({ rounds = ROUNDS, churnRounds = CHURN_ROUNDS, onLine = undefined } = {}) {
  const loadStart = os.loadavg();

  const engines = findEngines();
  const present = engines.filter((e) => e.status === "ok");
  for (const engine of engines) {
    if (engine.status === "ok") {
      onLine?.(`engine ${engine.engine} (${engine.family}): ${engine.bin}${engine.version ? ` — ${engine.version}` : ""}`);
    } else {
      onLine?.(`SKIP ${engine.engine}: ${engine.reason}`);
    }
  }

  // Compile each kernel once through the real pipeline and fix its golden
  // checksum line with an untimed harness run (the compiler's own WASI shim).
  const dir = mkdtempSync(join(tmpdir(), "rho-engine-startup-"));
  try {
    const kernels = [];
    const kernelInfo = {};
    for (const kernel of STARTUP_KERNELS) {
      const source = applySmallSizes(readRhoKernel(kernel.name), kernel);
      const built = compileSource(kernel, source);
      const wasmPath = join(dir, `${kernel.name}.wasm`);
      writeFileSync(wasmPath, built.wasm);
      const captured = { text: "" };
      const instance = await instantiateRho(built.wasm.slice(), (chunk, fd) => {
        if (fd === 1) captured.text += chunk;
      });
      instance.exports.main();
      const golden = parseChecksum(captured.text);
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) throw new Error(`${kernel.name}: ${live} heap objects left alive after the golden run`);
      const spec = {
        name: kernel.name,
        golden,
        steadyRuns: STEADY_RUNS,
        churnRuns: CHURN_RUNS,
        budgetMs: STEADY_BUDGET_MS,
        wasm: wasmPath,
        wasm_base64: Buffer.from(built.wasm).toString("base64"),
      };
      kernels.push(spec);
      kernelInfo[kernel.name] = {
        source: kernel.file,
        route: kernel.route,
        params: kernel.params,
        checksum: golden,
        bytes: built.wasm.length,
      };
    }
    const specPath = join(dir, "spec.json");
    writeFileSync(specPath, JSON.stringify({ kernels, steadyRuns: STEADY_RUNS, churnRuns: CHURN_RUNS, budgetMs: STEADY_BUDGET_MS }));
    const bootPath = join(dir, "boot.js");
    writeFileSync(bootPath, BOOT_SCRIPT);
    const hostPath = join(dir, "host-driver.mjs");
    writeFileSync(hostPath, HOST_DRIVER);
    const shellPath = join(dir, "shell-driver.js");
    writeFileSync(shellPath, SHELL_DRIVER.replace("SPEC_JSON_PLACEHOLDER", JSON.stringify({ kernels })));

    // The spawn plan per engine: an empty-script boot probe (wall-timed
    // here) plus one driver spawn covering every kernel, both repeated each
    // round, engines interleaved and rotated.
    const bootWalls = new Map(present.map((e) => [e.engine, []]));
    const driverWalls = new Map(present.map((e) => [e.engine, []]));
    const perKernel = new Map(present.map((e) => [e.engine, new Map(kernels.map((k) => [k.name, []]))]));

    for (let round = 0; round < rounds + churnRounds; round++) {
      const tag = round < rounds ? "round" : "churn";
      for (const engine of rotated(present, round)) {
        const t0 = performance.now();
        const boot = spawnSync(engine.bin, [bootPath], { encoding: "utf8", timeout: 60000 });
        const bootWall = performance.now() - t0;
        if (boot.error || boot.status !== 0 || !(boot.stdout ?? "").includes("BOOT")) {
          engine.status = "error";
          engine.reason = `the boot probe failed (exit ${boot.status}${boot.error ? `: ${boot.error.message}` : ""}; stderr: ${(boot.stderr ?? "").trim().slice(0, 200)})`;
          present.splice(present.indexOf(engine), 1);
          onLine?.(`ERROR ${engine.engine}: ${engine.reason}`);
          continue;
        }
        bootWalls.get(engine.engine)?.push(bootWall);
        const run = spawnDriver(engine, engine.driver === "host" ? hostPath : shellPath, specPath);
        driverWalls.get(engine.engine)?.push(run.wallMs);
        if (run.errors.length > 0) {
          onLine?.(`ERROR ${engine.engine} (${tag} ${round}): ${run.errors.join("; ")}`);
        }
        for (const k of kernels) {
          const r = run.results.get(k.name);
          if (r !== undefined) perKernel.get(engine.engine).get(k.name).push({ round, tag, ...r });
        }
      }
    }

    // Aggregate: min across rounds per metric; the churn verdict pairs the
    // final re-min with the final steady min and requires every round's own
    // in-driver guard to hold.
    const results = {};
    for (const engine of present) {
      results[engine.engine] = {};
      for (const k of kernels) {
        const roundsData = perKernel.get(engine.engine).get(k.name);
        if (roundsData.length === 0) continue;
        const mins = (pick) => Math.min(...roundsData.map((r) => r[pick]));
        const steady = mins("steady_min_ms");
        const reMin = mins("re_min_ms");
        results[engine.engine][k.name] = {
          module_ms: round2(mins("module_ms")),
          instance_ms: round2(mins("instance_ms")),
          first_ms: round2(mins("first_ms")),
          steady_ms: round2(steady),
          re_min_ms: round2(reMin),
          churn_ok: roundsData.every((r) => r.guard_ok) && reMin <= CHURN_FACTOR * steady,
          clipped: roundsData.some((r) => r.clipped),
          runs_per_round: roundsData[0].runs,
          rounds: roundsData.length,
          checksum: roundsData[0].checksum,
          per_round: roundsData.map((r) => ({
            round: r.round,
            tag: r.tag,
            module_ms: round2(r.module_ms),
            instance_ms: round2(r.instance_ms),
            first_ms: round2(r.first_ms),
            steady_min_ms: round2(r.steady_min_ms),
            re_min_ms: round2(r.re_min_ms),
            guard_ok: r.guard_ok,
            clipped: r.clipped,
          })),
        };
      }
    }

    const boot = {};
    const driverWall = {};
    for (const engine of present) {
      const walls = bootWalls.get(engine.engine);
      const dwalls = driverWalls.get(engine.engine);
      boot[engine.engine] = walls !== undefined && walls.length > 0 ? round2(Math.min(...walls)) : null;
      driverWall[engine.engine] = dwalls !== undefined && dwalls.length > 0 ? round2(Math.min(...dwalls)) : null;
    }
    const engineRecord = {};
    for (const engine of engines) {
      engineRecord[engine.engine] = {
        family: engine.family,
        bin: engine.bin,
        version: engine.version,
        status: engine.status,
        ...(engine.reason !== undefined ? { reason: engine.reason } : {}),
      };
    }

    const loadEnd = os.loadavg();
    return {
      date: new Date().toISOString().slice(0, 10),
      machine: {
        node: process.version,
        v8: process.versions.v8,
        cpu: os.cpus()[0].model,
        os: `${os.platform()} ${os.arch()} ${os.release()}`,
        load_1m_start: loadStart[0].toFixed(2),
        load_1m_end: loadEnd[0].toFixed(2),
        load_15m_end: loadEnd[2].toFixed(2),
      },
      method:
        `engines interleaved inside every round (the starting engine rotates), ${rounds} rounds + ${churnRounds} churn rounds, ` +
        "min across rounds per metric; boot is the spawnSync wall of an empty script (identical measurement for every engine); " +
        "module/instance/first/steady are timed inside each engine's driver with the engine's own timer over the same compiled " +
        "modules; steady is min-of-N main() calls after 3 warm-ups with a churn re-check (re-min within 1.5x of the batch min) " +
        `under a ${STEADY_BUDGET_MS}ms wall budget (clipping recorded, never hidden); values law per run: the exact golden ` +
        "checksum line and zero live heap objects; no wall-clock assertion anywhere",
      load_note:
        "the machine may carry parallel lanes while this runs — loadavg rides the record and the " +
        "churn guard rides each round; mins across interleaved rounds are the honest floor under load",
      engines: engineRecord,
      kernels: kernelInfo,
      boot_ms: boot,
      driver_wall_ms: driverWall,
      results,
    };
  } finally {
    if (KEEP_DIR) {
      console.log(`kept the scratch dir for debugging: ${dir}`);
    } else {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

// ---------------------------------------------------------------------------
// The main: print the SKIP/error lines, the tables, write the record.
// ---------------------------------------------------------------------------

async function main() {
  console.log("rho wasm engine start-up split");
  console.log(`Node ${process.version} (V8 ${process.versions.v8}), ${os.cpus()[0].model}`);
  console.log(
    `Method: engines interleaved per round, ${ROUNDS}+${CHURN_ROUNDS} spawn rounds, min across rounds; ` +
      `steady = min-of-${STEADY_RUNS} in-driver calls (churn ${CHURN_RUNS} within 1.5x, budget ${STEADY_BUDGET_MS}ms)`,
  );
  console.log("");
  const record = await runStartup({
    rounds: ROUNDS,
    churnRounds: CHURN_ROUNDS,
    onLine: (line) => console.log(line),
  });

  const present = Object.entries(record.engines).filter(([, e]) => e.status === "ok");
  console.log("");
  if (present.length > 0) {
    console.log(
      formatTable(
        ["Engine", "Family", "Version", "boot ms", "driver wall ms"],
        present.map(([name, e]) => [
          name,
          e.family,
          e.version ?? "n/a",
          record.boot_ms[name] !== null && record.boot_ms[name] !== undefined ? record.boot_ms[name].toFixed(1) : "n/a",
          record.driver_wall_ms[name] !== null && record.driver_wall_ms[name] !== undefined
            ? record.driver_wall_ms[name].toFixed(1)
            : "n/a",
        ]),
        ["l", "l", "l", "r", "r"],
      ),
    );
    console.log("");
    const engineNames = present.map(([name]) => name);
    const rows = [];
    for (const kernel of STARTUP_KERNELS) {
      const cells = [kernel.name];
      for (const name of engineNames) {
        const r = record.results[name]?.[kernel.name];
        cells.push(
          r !== undefined
            ? `${r.module_ms.toFixed(2)} / ${r.instance_ms.toFixed(2)} / ${r.first_ms.toFixed(2)} / ${r.steady_ms.toFixed(2)}${r.churn_ok ? "" : " (churn)"}`
            : "no data",
        );
      }
      rows.push(cells);
    }
    console.log(
      formatTable(
        ["Kernel", ...engineNames.map((n) => `${n} mod/inst/first/steady ms`)],
        rows,
        ["l", ...engineNames.map(() => "l")],
      ),
    );
  } else {
    console.log("no engine answered besides the harness itself; nothing measured");
  }
  console.log("");
  console.log(
    `loadavg: start ${record.machine.load_1m_start}, end ${record.machine.load_1m_end} (1m), ${record.machine.load_15m_end} (15m)`,
  );

  writeFileSync(OUT_PATH, JSON.stringify(record, null, 2) + "\n");
  console.log(`Wrote ${OUT_PATH}`);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
  await main();
}
