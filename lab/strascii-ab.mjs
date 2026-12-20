#!/usr/bin/env node
/**
 * Interleaved A/B for the string header's ASCII flag (lab/results/strascii.json).
 *
 * The flag itself landed at bfecaa51 (2026-12-13): bit 31 of the capacity
 * word reads 1 exactly when every byte of the string is below 0x80, and
 * charAt / charsCount / chars take byte-indexed fast paths on a flagged
 * string. That landing never committed the lever's performance record —
 * this script supplies it with two kinds of measurement:
 *
 * - the pair legs: the SAME kernel compiled by the compiler one commit
 *   before the flag (--base, bfecaa51^) and by the flag's own commit
 *   (--post, bfecaa51), run interleaved so both sides share the machine's
 *   load window. The flag-served leg (the chars() snapshot build over an
 *   ASCII document — at this era `for c in s` materializes the same
 *   snapshot at entry, so the combined kernel rides the flag too), the
 *   UTF-8-heavy no-regression control, and the combined workload are
 *   separate files under lab/strascii-*.rho, spelled in the surface both
 *   eras accept.
 *
 * - the charAt twins: charAt did not exist as a method before the flag's
 *   commit, so the walk-vs-indexed magnitude is measured WITHIN one
 *   compiler (the repo's own dist) instead: the identical scan over an
 *   ASCII-flagged document (indexed loads) and over a UTF-8-heavy document
 *   (the decode walk from byte 0 that an unflagged string still takes),
 *   interleaved round by round. The ratio is a whole-scan law (linear vs
 *   quadratic in the document), so the record carries the document sizes
 *   and the charAt call counts beside every wall.
 *
 * stdout equality (pair) / round-to-round self-consistency (twins) and
 * live-objects == 0 are asserted before any wall is recorded. Only
 * within-record ratios are claims; the machine load is sampled into the
 * record and every absolute wall is provisional under it.
 *
 * Materialize the era compilers beside this repo (paths are the defaults):
 *   git worktree add --detach /tmp/strascii-base bfecaa51^
 *   git worktree add --detach /tmp/strascii-post bfecaa51
 *   ln -s <this repo>/node_modules /tmp/strascii-base/node_modules  (and post)
 *   (cd /tmp/strascii-base && pnpm --filter @play-rho/compiler build)
 *   (cd /tmp/strascii-post && pnpm --filter @play-rho/compiler build)
 * Then: pnpm build && node lab/strascii-ab.mjs [--rounds 7] [--out lab/results/strascii.json]
 */

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import os from "node:os";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    base: { type: "string", default: "/tmp/strascii-base/packages/compiler/dist" },
    post: { type: "string", default: "/tmp/strascii-post/packages/compiler/dist" },
    rounds: { type: "string", default: "7" },
    out: { type: "string", default: join(REPO, "lab/results/strascii.json") },
  },
});

const ROUNDS = Number(args.values.rounds);
const load0 = os.loadavg();

const base = await import(pathToFileURL(join(args.values.base, "src/index.js")).href);
const post = await import(pathToFileURL(join(args.values.post, "src/index.js")).href);
const tip = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href);

// -- wasm runners -------------------------------------------------------------

function stubs(capture) {
  const state = { memory: undefined };
  return {
    state,
    imports: {
      wasi_snapshot_preview1: {
        proc_exit: () => undefined,
        // The iovec law (host.ts): copy the spans out when capturing, report
        // the count — rho_print traps unless it matches.
        fd_write: (fd, iovs, iovsLen, nwritten) => {
          const view = new DataView(state.memory.buffer);
          let total = 0;
          for (let i = 0; i < iovsLen; i++) {
            const ptr = view.getUint32(iovs + i * 8, true);
            const len = view.getUint32(iovs + i * 8 + 4, true);
            if (capture) {
              for (let b = 0; b < len; b++) capture.push(view.getUint8(ptr + b));
            }
            total += len;
          }
          view.setUint32(nwritten, total, true);
          return 0;
        },
      },
      rho: { oom: () => { throw new Error("out of memory"); } },
    },
  };
}

async function instantiate(wasmBytes, capture) {
  const { state, imports } = stubs(capture);
  const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
  state.memory = instance.exports.memory;
  return instance.exports;
}

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() || "wasmtime";
}

const WASMTIME = detectWasmtime();

function wasmtimeRun(wasmBytes) {
  const dir = mkdtempSync(join(tmpdir(), "rho-strascii-"));
  const path = join(dir, "k.wasm");
  try {
    writeFileSync(path, wasmBytes);
    const t0 = performance.now();
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], {
      encoding: "utf8",
    });
    const ms = performance.now() - t0;
    if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    if (proc.status !== 0) throw new Error(`wasmtime exited ${proc.status}: ${proc.stderr.trim()}`);
    return { ms, stdout: proc.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const best = (xs) => Math.min(...xs);

// -- pair legs: base vs post on the same kernel file --------------------------

const PAIR_KERNELS = [
  "strascii-kernel.rho", // the combined workload: chars() snapshots + snapshot for-loops over both documents
  "strascii-chars-ascii.rho", // the snapshot-build leg over ASCII
  "strascii-charscount.rho", // the sharpest payoff leg: one chars_count per scan
  "strascii-chars-mixed.rho", // the no-regression control: unflagged document
];

const pairWalls = [];
// The scan repetitions each pair kernel runs inside main() — the per-call
// arithmetic in the note derives from these beside the recorded walls.
const PAIR_SCANS = {
  "strascii-kernel.rho": 3000,
  "strascii-chars-ascii.rho": 4000,
  "strascii-charscount.rho": 50000,
  "strascii-chars-mixed.rho": 4000,
};
for (const name of PAIR_KERNELS) {
  const path = join(LAB, name);
  const text = readFileSync(path, "utf8");
  const rb = base.compile(text);
  const rp = post.compile(text);
  if (!rb.ok || !rp.ok) {
    throw new Error(`${name}: compile failed — base ${rb.ok}, post ${rp.ok}`);
  }
  const exportsBase = await instantiate(rb.wasm.slice(), []);
  const exportsPost = await instantiate(rp.wasm.slice(), []);
  // Two untimed mains per side: tier-up decides how fast a module's hot loops
  // run, and under a loaded machine the tiering itself is what swings the
  // walls — warm both sides alike before any window is timed.
  for (let warm = 0; warm < 2; warm++) {
    exportsBase.main();
    exportsPost.main();
  }
  const baseRounds = [];
  const postRounds = [];
  for (let round = 0; round < ROUNDS; round++) {
    let t0 = performance.now();
    const exitBase = exportsBase.main();
    baseRounds.push(performance.now() - t0);
    t0 = performance.now();
    const exitPost = exportsPost.main();
    postRounds.push(performance.now() - t0);
    if (exitBase !== exitPost) throw new Error(`${name}: exit ${exitBase} != ${exitPost}`);
  }
  const outBase = [];
  const outPost = [];
  await instantiate(rb.wasm.slice(), outBase).then((e) => e.main());
  await instantiate(rp.wasm.slice(), outPost).then((e) => e.main());
  if (Buffer.compare(Buffer.from(outBase), Buffer.from(outPost)) !== 0) {
    throw new Error(`${name}: printed output differs between the compilers`);
  }
  const liveBase = exportsBase.__rho_live_objects();
  const livePost = exportsPost.__rho_live_objects();
  if (liveBase !== 0 || livePost !== 0) {
    throw new Error(`${name}: leak — live base ${liveBase}, post ${livePost}`);
  }
  const b = best(baseRounds);
  const p = best(postRounds);
  pairWalls.push({
    kernel: name,
    baseBytes: rb.wasm.length,
    postBytes: rp.wasm.length,
    baseMs: b,
    postMs: p,
    ratio: p / b,
    baseMedianMs: median(baseRounds),
    postMedianMs: median(postRounds),
    stdout: Buffer.from(outBase).toString().trim().replace(/\n/g, " | "),
  });
}

// -- pair legs under wasmtime (Cranelift runs the decode walk literally) ------

let pairWasmtime = { engine: "unavailable" };
if (WASMTIME !== null) {
  const REPS = 5;
  const floorRuns = [];
  const floorModule = tip.compile("fn main() -> i32 {\n  0\n}\n");
  if (!floorModule.ok) throw new Error("null kernel failed to compile");
  for (let rep = 0; rep < REPS; rep++) floorRuns.push(wasmtimeRun(floorModule.wasm.slice()));
  const floor = best(floorRuns.map((r) => r.ms));
  const engines = [];
  for (const name of PAIR_KERNELS) {
    const path = join(LAB, name);
    const text = readFileSync(path, "utf8");
    const rb = base.compile(text);
    const rp = post.compile(text);
    if (!rb.ok || !rp.ok) throw new Error(`${name}: compile failed for the engine leg`);
    const baseRuns = [];
    const postRuns = [];
    for (let rep = 0; rep < REPS; rep++) {
      const b = wasmtimeRun(rb.wasm.slice());
      const p = wasmtimeRun(rp.wasm.slice());
      if (b.stdout !== p.stdout) throw new Error(`${name}: wasmtime stdout differs between the compilers`);
      baseRuns.push(b);
      postRuns.push(p);
    }
    const b = best(baseRuns.map((r) => r.ms));
    const p = best(postRuns.map((r) => r.ms));
    engines.push({
      kernel: name,
      baseMs: b,
      postMs: p,
      ratio: p / b,
      netBaseMs: b - floor,
      netPostMs: p - floor,
      // A post side at or under the spawn floor has no net window to ratio —
      // the leg is too fast for the engine's process cost (charsCount's
      // flagged answer). null says exactly that.
      netRatio: p > floor * 1.1 ? (p - floor) / (b - floor) : null,
    });
  }
  pairWasmtime = { engine: WASMTIME, floorMs: floor, reps: REPS, engines };
}

// -- the charAt twins: one compiler, flagged scan vs decode-walk scan ---------

const TWIN_KERNELS = {
  ascii: join(LAB, "strascii-charat-ascii.rho"),
  mixed: join(LAB, "strascii-charat-mixed.rho"),
};
const twinText = {};
const twinWasm = {};
const twinDocs = {
  // The documents' sizes, from the kernels' own constants: the ASCII line is
  // 44 bytes per line, the mixed line 28 characters / 35 bytes per line.
  ascii: { lines: 93, bytes: 4092, chars: 4092 },
  mixed: { lines: 93, bytes: 3255, chars: 2604 },
};
for (const [name, path] of Object.entries(TWIN_KERNELS)) {
  twinText[name] = readFileSync(path, "utf8");
  const rt = tip.compile(twinText[name]);
  if (!rt.ok) throw new Error(`${name}: tip compile failed — ${rt.diagnostics.map((d) => d.message).join("; ")}`);
  twinWasm[name] = rt.wasm;
}

const twinExports = {};
const twinRounds = { ascii: [], mixed: [] };
for (const [name, wasm] of Object.entries(twinWasm)) {
  twinExports[name] = await instantiate(wasm.slice(), []);
}
// The same two-warm-up law as the pair legs: tier both twins before timing.
for (let warm = 0; warm < 2; warm++) {
  twinExports.ascii.main();
  twinExports.mixed.main();
}
const twinFirst = {};
for (let round = 0; round < ROUNDS; round++) {
  for (const name of ["ascii", "mixed"]) {
    const t0 = performance.now();
    const exit = twinExports[name].main();
    twinRounds[name].push(performance.now() - t0);
    if (exit !== 0) throw new Error(`charat-${name}: exit ${exit}`);
    const live = twinExports[name].__rho_live_objects();
    if (live !== 0) throw new Error(`charat-${name}: leak — ${live} live objects`);
  }
}
for (const name of ["ascii", "mixed"]) {
  const out = [];
  const out2 = [];
  await instantiate(twinWasm[name].slice(), out).then((e) => e.main());
  await instantiate(twinWasm[name].slice(), out2).then((e) => e.main());
  if (Buffer.compare(Buffer.from(out), Buffer.from(out2)) !== 0) {
    throw new Error(`charat-${name}: printed output moved across rounds`);
  }
  twinFirst[name] = Buffer.from(out).toString().trim().replace(/\n/g, " | ");
}

const asciiMs = best(twinRounds.ascii);
const mixedMs = best(twinRounds.mixed);
const REPS = { ascii: 400, mixed: 16 };
const charatV8 = {
  asciiMs,
  mixedMs,
  ratio: mixedMs / asciiMs,
  asciiMedianMs: median(twinRounds.ascii),
  mixedMedianMs: median(twinRounds.mixed),
  perCall: {
    asciiNsPerCall: (asciiMs * 1e6) / (REPS.ascii * twinDocs.ascii.chars),
    mixedNsPerCall: (mixedMs * 1e6) / (REPS.mixed * twinDocs.mixed.chars),
  },
  asciiStdout: twinFirst.ascii,
  mixedStdout: twinFirst.mixed,
};

let charatWasmtime = { engine: "unavailable" };
if (WASMTIME !== null) {
  const REPS5 = 5;
  const runs = { ascii: [], mixed: [] };
  const stdouts = { ascii: new Set(), mixed: new Set() };
  for (let rep = 0; rep < REPS5; rep++) {
    for (const name of ["ascii", "mixed"]) {
      const r = wasmtimeRun(twinWasm[name].slice());
      stdouts[name].add(r.stdout);
      runs[name].push(r.ms);
    }
  }
  for (const name of ["ascii", "mixed"]) {
    if (stdouts[name].size !== 1) throw new Error(`charat-${name}: wasmtime stdout moved across spawns`);
  }
  const a = best(runs.ascii);
  const m = best(runs.mixed);
  charatWasmtime = {
    engine: WASMTIME,
    asciiMs: a,
    mixedMs: m,
    ratio: m / a,
    perCall: {
      asciiNsPerCall: (a * 1e6) / (REPS.ascii * twinDocs.ascii.chars),
      mixedNsPerCall: (m * 1e6) / (REPS.mixed * twinDocs.mixed.chars),
    },
  };
}

// -- compile time over the both-era corpus ------------------------------------

const COMPILE_CORPUS = [
  ...PAIR_KERNELS.map((name) => join(LAB, name)),
  join(LAB, "kernels/mandel.rho"),
];
const compileRounds = [];
for (let round = 0; round < 3; round++) {
  let totalBase = 0;
  let totalPost = 0;
  for (const path of COMPILE_CORPUS) {
    const text = readFileSync(path, "utf8");
    let t0 = performance.now();
    base.compile(text);
    totalBase += performance.now() - t0;
    t0 = performance.now();
    post.compile(text);
    totalPost += performance.now() - t0;
  }
  compileRounds.push({ round, totalBaseMs: totalBase, totalPostMs: totalPost, ratio: totalPost / totalBase });
}
const compileTime = {
  units: COMPILE_CORPUS.length,
  rounds: compileRounds,
  medianRatio: median(compileRounds.map((r) => r.ratio)),
};

// -- record -------------------------------------------------------------------

const record = {
  lever: "string header ASCII flag — the committed measurement (premise audit + pair A/B + charAt twins)",
  base: { dist: args.values.base, commit: "bfecaa51^ (6a0ab25b, pre-flag)" },
  post: { dist: args.values.post, commit: "bfecaa51 (the flag's landing)" },
  tip: join(REPO, "packages/compiler/dist"),
  node: process.version,
  wasmtime: WASMTIME,
  rounds: ROUNDS,
  load: { start: load0, end: os.loadavg(), cpus: os.cpus().length },
  pairScans: PAIR_SCANS,
  pairWalls,
  pairWasmtime,
  charat: {
    docs: twinDocs,
    repsPerScan: REPS,
    v8: charatV8,
    wasmtime: charatWasmtime,
  },
  compileTime,
};

const json = JSON.stringify(record, null, 2);
if (args.values.out) {
  writeFileSync(args.values.out, json);
  console.log(`A/B written to ${args.values.out}`);
} else {
  console.log(json);
}

console.log("");
console.log("pair legs (base bfecaa51^ vs post bfecaa51, V8 best-of-" + ROUNDS + "):");
for (const w of pairWalls) {
  console.log(`  ${w.kernel.padEnd(28)} base ${w.baseMs.toFixed(1)}ms  post ${w.postMs.toFixed(1)}ms  ratio ${w.ratio.toFixed(3)}`);
}
if (pairWasmtime.engines) {
  console.log("pair legs under " + pairWasmtime.engine + " (net of spawn floor " + pairWasmtime.floorMs.toFixed(0) + "ms):");
  for (const w of pairWasmtime.engines) {
    const net = w.netRatio === null ? "post below floor" : w.netRatio.toFixed(3);
    console.log(`  ${w.kernel.padEnd(28)} base ${w.netBaseMs.toFixed(1)}ms  post ${w.netPostMs.toFixed(1)}ms  net ratio ${net}`);
  }
}
console.log("charAt twins (tip compiler, flagged vs decode walk):");
console.log(`  V8       ascii ${charatV8.asciiMs.toFixed(1)}ms  mixed ${charatV8.mixedMs.toFixed(1)}ms  ratio ${charatV8.ratio.toFixed(1)}x  (per call: ${charatV8.perCall.asciiNsPerCall.toFixed(0)}ns vs ${charatV8.perCall.mixedNsPerCall.toFixed(0)}ns)`);
if (charatWasmtime.engine) {
  console.log(`  ${charatWasmtime.engine.padEnd(8)} ascii ${charatWasmtime.asciiMs.toFixed(1)}ms  mixed ${charatWasmtime.mixedMs.toFixed(1)}ms  ratio ${charatWasmtime.ratio.toFixed(1)}x  (per call: ${charatWasmtime.perCall.asciiNsPerCall.toFixed(0)}ns vs ${charatWasmtime.perCall.mixedNsPerCall.toFixed(0)}ns)`);
}
console.log(`compile time (both-era corpus, median ratio): ${compileTime.medianRatio.toFixed(3)}`);
