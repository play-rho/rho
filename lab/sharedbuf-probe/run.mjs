// The shared-buffer probe's harness (the shared numeric buffer's
// validating probe, lab/sharedbuf-probe/): compiles the three legs from
// their committed sources (rewriting the const functions per measured
// variant, the fir.rho size-function convention), proves bit-exactness
// across the shapes against a JavaScript replica of the kernel, times the
// legs by the house method (lab/notes/wall-measurement-recipe.md: pilot,
// 3 warm-ups, 9 timed spawns, min reported, churn re-check), and runs the
// HOST-VIEW leg in-process — the harness playing the embedder: it creates
// the one shared WebAssembly.Memory, instantiates the module twice (main
// here, workerMain in two node:worker_threads against the SAME memory
// object), lets the protocol run, then reads the result through a
// Float32Array cut over the SharedArrayBuffer itself and verifies every
// cell. Zero copy is the point: the host view's bytes ARE the bytes the
// workers wrote — no wasm-side copy, no host-side copy.
//
//   node lab/sharedbuf-probe/run.mjs                    # table to stdout, nothing written
//   node lab/sharedbuf-probe/run.mjs --out <record>     # write the JSON record
//   RHO_SHAREDBUF_LEG=hostview skips the timing loop (the debugging door)
//
// The timed unit is one `rho run` process on a prebuilt module (the
// compile is out of it; the process spawn is measured separately as
// spawn_baseline_ms and cancels in the within-record ratios, which are
// the ONLY claims a loaded machine's record makes).

import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";
import {
  calibrationReading,
} from "../../packages/compiler/dist/src/calibration.js";
import {
  compileProject,
  instantiateRho,
  readSharedMemoryImport,
} from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const QUIET_LOADAVG_1M = 1.5;

const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 ? resolve(process.argv[outArg + 1]) : undefined;

// ------------------------------------------------------- the variants --

// The parameter law: N is 262144 in every committed source; niter and
// rounds are the const functions the rewrites set. Two kernel weights: 1
// step (the saxpy itself — memory-bound, where the copies should show)
// and 32 steps (compute-bound, where every shape should converge).
const N = 262144;
const REGION_BYTES = 2621440;
const VARIANTS = [
  { shape: "serial", niter: 1, rounds: 400 },
  { shape: "copy", niter: 1, rounds: 400 },
  { shape: "shared", niter: 1, rounds: 400 },
  { shape: "serial", niter: 32, rounds: 24 },
  { shape: "copy", niter: 32, rounds: 24 },
  { shape: "shared", niter: 32, rounds: 24 },
];

function rewriteConsts(source, variant) {
  const setFn = (src, name, value) => {
    const re = new RegExp(`fn ${name}\\(\\) -> i32 \\{\\n  \\d+\\n\\}`);
    if (!re.test(src)) throw new Error(`run.mjs: the ${name}() const shape moved in ${variant.shape}.rho`);
    return src.replace(re, `fn ${name}() -> i32 {\n  ${value}\n}`);
  };
  let out = setFn(source, "niter", variant.niter);
  out = setFn(out, "rounds", variant.rounds);
  return out;
}

function compile(variant) {
  const source = rewriteConsts(readFileSync(join(HERE, `${variant.shape === "copy" ? "copying" : variant.shape}.rho`), "utf8"), variant);
  const dir = mkdtempSync(join(os.tmpdir(), `rho-sharedbuf-${variant.shape}-`));
  const path = join(dir, "prog.rho");
  writeFileSync(path, source);
  const build = variant.shape === "serial"
    ? {}
    : { features: ["threads"], sharedRegionBytes: REGION_BYTES };
  const result = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    build,
  });
  if (!result.result.ok) {
    throw new Error(
      `compile failed (${variant.shape}, niter ${variant.niter}):\n${result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
  }
  const wasmPath = join(dir, "prog.wasm");
  writeFileSync(wasmPath, result.result.wasm);
  return { wasmPath, dir, wasm: result.result.wasm };
}

// ---------------------------------------------------- the JS replica --
// The exact instruction association the rho sources run: Math.fround at
// every f32 step, the LCG words in i32 wrap, the checksum as the i64 wrap
// sum of every output's UNSIGNED f32 bit pattern (the rho side's
// `if bits < 0 { b64 += 4294967296 }`). Returns the checksum and the
// final y (the host-view leg verifies every cell of it).

function replica(niter, rounds) {
  const fr = Math.fround;
  const fill = (seed) => {
    const xs = new Float32Array(N);
    const scale = fr(fr(1.0) / 8388608.0);
    const half = fr(fr(1.0) / 2.0);
    let state = seed | 0;
    for (let i = 0; i < N; i++) {
      state = (state * 1664525 + 1013904223) | 0;
      const u = (state >> 8) & 16777215;
      xs[i] = fr(fr(fr(u * scale) - half));
    }
    return xs;
  };
  const x = fill(123456789);
  const y = fill(765432109);
  const alpha = fr(fr(1.0) / 2.0);
  const ka = fr(1.0);
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < N; i++) {
      const t = fr(alpha * x[i]);
      let yy = y[i];
      for (let k = 0; k < niter; k++) yy = fr(fr(yy * ka) + t);
      y[i] = yy;
    }
  }
  const bits = new Int32Array(y.buffer);
  let acc = 0n;
  for (let i = 0; i < N; i++) acc = BigInt.asIntN(64, acc + BigInt(bits[i] >>> 0));
  return { checksum: acc, y, x };
}

const EXPECTED = new Map();
function expected(niter, rounds) {
  const key = `${niter}:${rounds}`;
  if (!EXPECTED.has(key)) EXPECTED.set(key, replica(niter, rounds));
  return EXPECTED.get(key);
}

// ------------------------------------------------------------ the gate --

const calibration = calibrationReading();
const load1 = os.loadavg()[0];
const load15 = os.loadavg()[2];
const quiet = calibration.verdict === "healthy" && load1 < QUIET_LOADAVG_1M;

// ------------------------------------------------------------ the run --

function runWasm(wasmPath, pool) {
  const args = pool > 0 ? ["run", "--workers", String(pool), wasmPath] : ["run", wasmPath];
  const t0 = performance.now();
  const run = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  const wall = performance.now() - t0;
  if (run.status !== 0) {
    throw new Error(`rho run failed (shape pool ${pool}):\n${run.stderr || run.stdout}`);
  }
  const match = /checksum (-?\d+)/.exec(run.stdout);
  if (match === null) throw new Error(`no checksum line in:\n${run.stdout}`);
  return { wall, checksum: BigInt(match[1]) };
}

const spawnBaseline = (() => {
  const dir = mkdtempSync(join(os.tmpdir(), "rho-sharedbuf-base-"));
  const path = join(dir, "tiny.rho");
  const source = `fn main() -> i32 { 0 }\n`;
  const built = compileProject(source, { path, resolve: diskResolver(), scopes: stdScopes(dirname(path)) });
  if (!built.result.ok) throw new Error(`tiny compile failed: ${built.result.diagnostics.map((d) => d.message).join("; ")}`);
  const wasmPath = join(dir, "tiny.wasm");
  writeFileSync(wasmPath, built.result.wasm);
  const t0 = performance.now();
  const run = spawnSync(process.execPath, [CLI, "run", wasmPath], { encoding: "utf8" });
  const wall = performance.now() - t0;
  if (run.status !== 0) throw new Error(`tiny run failed: ${run.stderr}`);
  rmSync(dir, { recursive: true, force: true });
  return wall;
})();

const legs = {};
let exactnessFailures = 0;
// RHO_SHAREDBUF_LEG=hostview skips the timing loop (the host-view and
// engines legs still run) — the debugging door, not a record mode.
const HOSTVIEW_ONLY = process.env.RHO_SHAREDBUF_LEG === "hostview";

for (const variant of HOSTVIEW_ONLY ? [] : VARIANTS) {
  const name = `${variant.shape}:niter${variant.niter}`;
  const { wasmPath, dir } = compile(variant);
  const want = expected(variant.niter, variant.rounds).checksum;
  const pool = variant.shape === "serial" ? 0 : 2;

  // The pilot: the functional leg — the printed checksum is held against
  // the JS replica, and every shape must agree (bit-exact across shapes).
  const pilot = runWasm(wasmPath, pool);
  if (pilot.checksum !== want) {
    console.error(`${name}: CHECKSUM MISMATCH — program ${pilot.checksum}, replica ${want}`);
    exactnessFailures += 1;
  }

  const batch = [];
  for (let i = 0; i < 3; i++) batch.push(runWasm(wasmPath, pool).wall);
  for (let i = 0; i < 9; i++) batch.push(runWasm(wasmPath, pool).wall);
  const timed = batch.slice(3);
  const best = Math.min(...timed);
  const sorted = [...timed].sort((a, b) => a - b);
  const median = sorted[4];
  const reBatch = [];
  for (let i = 0; i < 3; i++) reBatch.push(runWasm(wasmPath, pool).wall);
  const reMin = Math.min(...reBatch);

  legs[name] = {
    shape: variant.shape,
    niter: variant.niter,
    rounds: variant.rounds,
    workers: pool,
    checksum: pilot.checksum.toString(),
    checksum_matches: pilot.checksum === want,
    best_ms: best,
    median_ms: median,
    batch_ms: timed.map((x) => Math.round(x * 1000) / 1000),
    churn_re_min_ms: reMin,
    churn_guard: reMin <= best * 1.5 ? "pass" : "fail",
  };
  rmSync(dir, { recursive: true, force: true });
}

// The record's ratios (within-record, the only claims on a loaded
// machine): each pooled shape over the serial leg of the same kernel
// weight, and the shared leg over the copying pool — the gap the shared
// memory section exists to close.
const ratioOf = (key, baseKey) => {
  if (legs[baseKey] === undefined || legs[key] === undefined) return null;
  return Math.round((legs[key].best_ms / legs[baseKey].best_ms) * 1000) / 1000;
};
if (!HOSTVIEW_ONLY) {
  for (const niter of [1, 32]) {
    legs[`copy:niter${niter}`].ratio_vs_serial = ratioOf(`copy:niter${niter}`, `serial:niter${niter}`);
    legs[`shared:niter${niter}`].ratio_vs_serial = ratioOf(`shared:niter${niter}`, `serial:niter${niter}`);
    legs[`shared:niter${niter}`].ratio_vs_copy = ratioOf(`shared:niter${niter}`, `copy:niter${niter}`);
  }
}

// -------------------------------------------------------- the engines --
// The threads tier is V8-only by its recorded law (a plain wasmtime
// refuses a shared memory; a rho threads module's memory is an IMPORT,
// so plain `wasmtime run` refuses it one wall earlier — docs/engine-
// matrix.md's threads row). The two-worker legs therefore run on V8
// alone; pinned here cheaply: the serial wasm runs under wasmtime when
// one is on PATH (the same checksum), and the shared wasm refuses at
// instantiate with the documented import error.

function enginesLeg() {
  const wasmtimeBin = (() => {
    const found = spawnSync("which", ["wasmtime"], { encoding: "utf8" });
    const path = found.stdout.trim();
    return path.length > 0 ? path : null;
  })();
  if (wasmtimeBin === null) return { wasmtime: "absent — the engines leg names the skip" };
  const serial = compile({ shape: "serial", niter: 1, rounds: 400 });
  const want = expected(1, 400).checksum;
  let serialOk = false;
  let serialOut = "";
  try {
    const run = spawnSync(wasmtimeBin, ["run", serial.wasmPath], { encoding: "utf8", timeout: 60000 });
    serialOut = `${run.stdout}\n${run.stderr}`;
    const match = /checksum (-?\d+)/.exec(run.stdout);
    serialOk = run.status === 0 && match !== null && BigInt(match[1]) === want;
  } finally {
    rmSync(serial.dir, { recursive: true, force: true });
  }
  const shared = compile({ shape: "shared", niter: 1, rounds: 400 });
  let refused = "";
  try {
    const run = spawnSync(wasmtimeBin, ["run", shared.wasmPath], { encoding: "utf8", timeout: 60000 });
    refused = `${run.stdout}\n${run.stderr}`.trim();
  } finally {
    rmSync(shared.dir, { recursive: true, force: true });
  }
  return {
    wasmtime: "present",
    serial_wasmtime_run: serialOk ? "ok — the same checksum on wasmtime" : `FAILED: ${serialOut.trim().slice(0, 200)}`,
    shared_wasmtime_refusal: refused.split("\n").filter((l) => l.trim().length > 0).slice(0, 6).join(" | ").slice(0, 400),
  };
}

const engines = enginesLeg();

// --------------------------------------------------- the host-view leg --
// The embedder's read of the result through its own view: one shared
// WebAssembly.Memory, the module instantiated in THIS thread (main) and
// in two worker threads (workerMain) against the SAME memory object, the
// protocol left to the program, then a Float32Array cut over the
// SharedArrayBuffer at the exported buffer addresses — every cell of y
// held against the replica's array, x held at its fill values. This is
// the "host reading the result through its view" half of the probe: no
// wasm-side copy (the workers wrote the cells in place) and no host-side
// copy (the view IS the shared bytes).

async function hostViewLeg() {
  const variant = { shape: "shared", niter: 1, rounds: 400 };
  const { wasm, dir } = compile(variant);
  const bytes = wasm;
  const limits = readSharedMemoryImport(bytes);
  if (limits === undefined) throw new Error("host-view leg: the shared module names no shared memory import");
  const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });

  // main in this thread: print swallowed (the replica holds the answer;
  // the line is captured and compared anyway).
  const printed = [];
  const instance = await instantiateRho(bytes, (line) => printed.push(line), null, { memory });

  // The workers: the CLI pool's shape — spawned BEFORE main runs, each
  // against the SAME memory object.
  const workerUrl = new URL("./hostview-worker.mjs", import.meta.url);
  const workerBytes = new Uint8Array(bytes); // one copy per post (a posted view's store is copied)
  const pool = [0, 1].map((id) => {
    const w = new Worker(workerUrl, {
      workerData: { wasm: workerBytes.slice(), memory, entry: "workerMain", id },
    });
    const messages = [];
    const verdict = new Promise((res) => {
      w.on("message", (m) => (m.booted ? messages.push(m) : res(m)));
      w.on("error", (e) => res({ ok: false, message: String(e) }));
      w.on("exit", (code) => res(code === 0 ? { ok: true } : { ok: false, message: `worker exited ${code}` }));
    });
    const booted = new Promise((res, rej) => {
      w.on("error", rej);
      w.on("exit", (code) => res(null));
      const poll = () => (messages.length > 0 ? res(messages[0]) : setTimeout(poll, 25));
      poll();
    });
    return { id, w, verdict, booted };
  });

  // The boot gate: both workers must have instantiated (against the shared
  // memory) before main runs — a worker that cannot boot names its failure
  // here instead of starring as a watchdog spent budget later.
  const boots = await Promise.all(pool.map((p) => p.booted));
  if (boots.some((b) => b === null)) {
    throw new Error(`host-view leg: a worker exited before booting: ${JSON.stringify(boots)}`);
  }

  const ret = await (async () => {
    try {
      return instance.exports.main();
    } catch (err) {
      // Diagnostics before the throw: the shared cells from the JS side
      // (fill flag at base+0, done flags at +4/+8 — base is probeXPtr-64)
      // and whatever verdicts arrive in a short grace.
      const view = new DataView(memory.buffer);
      const regionBase = Number(instance.exports.probeXPtr()) - 64;
      const grace = await Promise.race([
        Promise.all(pool.map((p) => p.verdict)).then((vs) => ({ verdicts: vs })),
        new Promise((res) => setTimeout(() => res({}), 3000)),
      ]);
      for (const p of pool) p.w.terminate();
      throw new Error(
        `host-view leg: main trapped: ${err instanceof Error ? err.message : String(err)}; main printed: ${JSON.stringify(printed.join(""))}; cells: fill=${view.getInt32(regionBase, true)} done=${view.getInt32(regionBase + 4, true)},${view.getInt32(regionBase + 8, true)}; verdicts: ${JSON.stringify(grace.verdicts ?? "none within 3s")}`,
      );
    }
  })();
  const verdicts = await Promise.all(pool.map((p) => p.verdict));
  for (const p of pool) p.w.unref();

  const failed = verdicts.filter((v) => !v.ok);
  if (failed.length > 0) throw new Error(`host-view leg: worker failed: ${failed.map((f) => f.message).join("; ")}`);
  if (ret !== 0) throw new Error(`host-view leg: main returned ${ret}`);

  // The views: the addresses are the program's exported layout constants.
  const xPtr = Number(instance.exports.probeXPtr());
  const yPtr = Number(instance.exports.probeYPtr());
  const xv = new Float32Array(memory.buffer, xPtr, N);
  const yv = new Float32Array(memory.buffer, yPtr, N);
  const want = expected(variant.niter, variant.rounds);

  let yMismatches = 0;
  let firstBadY = -1;
  for (let i = 0; i < N; i++) {
    if (yv[i] !== want.y[i]) {
      if (firstBadY < 0) firstBadY = i;
      yMismatches += 1;
    }
  }
  let xMismatches = 0;
  for (let i = 0; i < N; i++) {
    if (xv[i] !== want.x[i]) xMismatches += 1;
  }

  const line = printed.join("").trim();
  const wantLine = `checksum ${want.checksum.toString()}`;
  const result = {
    buffers: 2,
    workers: 2,
    copies_of_bulk_data: 0,
    memory_shared: memory.buffer.constructor.name,
    initial_pages: limits.initial,
    maximum_pages: limits.maximum,
    x_ptr: xPtr,
    y_ptr: yPtr,
    cells_verified: N * 2,
    y_mismatches: yMismatches,
    x_mismatches: xMismatches,
    main_printed: line,
    printed_matches_replica: line === wantLine,
    ok: yMismatches === 0 && xMismatches === 0 && line === wantLine,
  };
  rmSync(dir, { recursive: true, force: true });
  return result;
}

const hostView = await hostViewLeg();

// ------------------------------------------------------------ the record --

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: `Darwin arm64 ${os.cpus().length} cores`,
  node: process.version,
  method:
    "per variant: 1 untimed pilot (the functional leg: the printed checksum is held against the JS replica of the kernel's exact association — every shape must print the SAME checksum), then 3 warm-up spawns and 9 timed spawns of `rho run` on the prebuilt module (min reported), then a churn re-check of 3 spawns whose min must stay within 1.5x of the batch min; the timed unit includes one CLI process spawn, measured separately as spawn_baseline_ms — it cancels in the within-record ratios",
  calibration,
  load_1m: Math.round(load1 * 100) / 100,
  load_15m: Math.round(load15 * 100) / 100,
  quiet,
  load_note: quiet
    ? "quiet machine: the calibration kernel sat in band and load stayed under 1.5"
    : "TAKEN UNDER LOAD — the ratios (ratio_vs_serial, ratio_vs_copy) are the only claims; re-take absolute walls on a quiet machine",
  spawn_baseline_ms: Math.round(spawnBaseline * 1000) / 1000,
  exactness: {
    all_shapes_bit_exact: exactnessFailures === 0,
    note:
      "serial (heap arrays, one thread), copying (std/parallel's copyIn/map/copyOut pool, 2 workers) and shared (region-resident buffers, 2 workers, zero copy) print ONE checksum per (niter, rounds) — the JS replica's value, bit for bit",
  },
  engines,
  host_view: hostView,
  legs,
};

const table = HOSTVIEW_ONLY
  ? "(timings skipped — RHO_SHAREDBUF_LEG=hostview)"
  : VARIANTS.map((v) => {
      const leg = legs[`${v.shape}:niter${v.niter}`];
      const bits = [
        leg.shape.padEnd(7),
        `niter=${String(leg.niter).padStart(2)}`,
        `rounds=${String(leg.rounds).padStart(3)}`,
        `best=${leg.best_ms.toFixed(1).padStart(7)}ms`,
        leg.ratio_vs_serial !== undefined ? `vs serial=${leg.ratio_vs_serial}` : "",
        leg.ratio_vs_copy !== undefined ? `vs copy=${leg.ratio_vs_copy}` : "",
        leg.churn_guard,
      ].filter((s) => s !== "");
      return bits.join("  ");
    }).join("\n");

console.log(table);
console.log(`engines: ${engines.serial_wasmtime_run} | shared under wasmtime: ${engines.shared_wasmtime_refusal.slice(0, 80)}`);
console.log(`spawn baseline ${record.spawn_baseline_ms}ms | calibration ${calibration.verdict} (${calibration.ratio}) | load ${record.load_1m}/${record.load_15m} | quiet=${quiet}`);
console.log(`host view: ${hostView.ok ? "OK" : "FAILED"} — ${hostView.cells_verified} cells over the SharedArrayBuffer (${hostView.memory_shared}), y mismatches ${hostView.y_mismatches}, x mismatches ${hostView.x_mismatches}, main printed the replica's line: ${hostView.printed_matches_replica}`);
if (exactnessFailures > 0) {
  console.error(`EXACTNESS FAILURES: ${exactnessFailures}`);
  process.exitCode = 1;
}
if (!hostView.ok) process.exitCode = 1;

if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written to ${outPath}`);
}
