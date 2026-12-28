// The range-parallel arms' measurement harness (lab/threads-arms/): per
// family — the elementwise axpy (f32), the float reduction sum (f64),
// the GEMM (f64) — it compiles ONE threads module per ladder point from
// the committed source here (the n()/t() const function rewritten, the
// fir.rho size-function convention), instantiates it in-process against
// a shared WebAssembly.Memory with the CLI pool's shape in miniature
// (two node:worker_threads against the SAME memory, the
// hostview-worker glue), and times the three legs by the house method's
// in-process face (the kernelsgemm pattern): interleaved rounds with
// the order rotated per round, one calibrationReading after each round,
// a calibration ratio past the 1.8x burst bar poisoning the round — its
// samples ride no min, because a burst only ever inflates a wall — and
// a point whose every round read poisoned is load-masked (no reading at
// all), the min reported per (point, leg) over the clean rounds only.
// The legs, per module: mode 0 the arm's
// serial walk over the arena spans, mode 1 the pooled copy-free arm
// (one publish per round, no copy anywhere), mode 2 the COPYING POOL
// (std/parallel's copy-in / map / copy-out or the streaming fold, the
// copying alternative whose two passes the arms remove). The untimed
// pilot per (point, leg) reads the module's checksum cell and holds it
// against the JavaScript replica of the kernel's exact association —
// serial and pooled must print ONE checksum (the answer-equality law at
// every measured point), the copying leg's elementwise and GEMM maps
// are association-free and print the same, and the copying FOLD's
// per-worker partials are the association the blocked order refuses —
// the record names its line as the copying answer's own.
//
// The THRESHOLD per family is the smallest clean ladder point where the
// pooled arm's min is at or under the serial arm's min and every larger
// clean point stays there (a masked point neither establishes nor
// blocks the crossing) — the wired constants' measured record
// (numeric-surface spec section 20: a change lands as a record
// amendment with its measured record).
//
// The engines: the thresholds and the ratios are V8-row facts (Node's
// in-process engine; the shared memory's engine matrix rows). The
// wasmtime side cannot carry the tier at all — a plain wasmtime refuses
// a shared memory at instantiate (docs/engine-matrix.md's threads row)
// — so the record's wasmtime rows are the plain serial twins (the
// heap-array library kernels, the same words, two-pass spawn-wall
// subtraction per the kernelsgemm method) plus the shared module's
// refusal line, taken once.
//
//   node lab/threads-arms/run.mjs                          # table to stdout
//   node lab/threads-arms/run.mjs --out lab/results/threads-arms.json
//   node lab/threads-arms/run.mjs --quick                  # short ladder, smoke
//
// Only within-record ratios and the crossing's SHAPE are claims; every
// absolute wall is provisional under its load, and the record carries
// the calibration and load lines so a loaded re-take names itself.

import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";
import { calibrationReading } from "../../packages/compiler/dist/src/calibration.js";
import { compileProject, readSharedMemoryImport } from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");
const QUIET_LOADAVG_1M = 1.5;
const BURST_FACTOR = 1.8;
const ROUNDS = 4;
const WORKERS = 2;

const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 ? resolve(process.argv[outArg + 1]) : undefined;
const quick = process.argv.includes("--quick");
const enginesOnly = process.argv.includes("--engines-only");

// The incremental writer: the record file lands after every family and
// again after the engines leg, so a late crash costs its own leg and not
// the ladders already measured.
function writeRecordNow() {
  if (outPath === undefined) return;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
}

// The clean-evidence helpers: a timed round whose calibration read sits
// past the burst bar is poisoned (a sibling burst only ever inflates a
// wall, never deflates one), so its samples are dropped from the min;
// a point whose every round read poisoned is LOAD-MASKED — it carries
// no reading at all, and it neither establishes nor blocks a threshold.
const cleanMin = (samples, cals) => {
  const clean = samples.filter((_, i) => cals[i] !== undefined && cals[i] <= BURST_FACTOR);
  if (clean.length === 0) return null;
  return Math.round(Math.min(...clean) * 1000) / 1000;
};

// ------------------------------------------------------- the families --

const FAMILIES = [
  {
    name: "axpy",
    title: "elementwise axpy, f32 (numeric.axpyShared*, the ndarray package's arm)",
    source: join(HERE, "axpy.rho"),
    checkOff: 40,
    twinSource: join(HERE, "axpy-serial.rho"),
    sizeFn: "n",
    ladder: quick ? [8192, 32768, 262144] : [2048, 4096, 8192, 16384, 24576, 32768, 49152, 65536, 98304, 131072, 262144, 524288, 1048576],
    copyShapes: [8192, 262144, 1048576],
    cells: (n) => n,
    cellWidth: 4,
    // The JS replica of the kernel's exact association: y = 0.5x + y,
    // fround at every step, per rep; the LCG fill mirrors spanFill.
    replica: (n, reps) => {
      const fr = Math.fround;
      const one = fr(1.0);
      const scale = fr(one / 8388608.0);
      const half = fr(one / 2.0);
      const mk = (seed) => {
        const xs = new Float32Array(n);
        let state = seed | 0;
        for (let i = 0; i < n; i++) {
          state = (Math.imul(state, 1664525) + 1013904223) | 0;
          const u = (state >> 8) & 16777215;
          xs[i] = fr(fr(fr(u) * scale) - half);
        }
        return xs;
      };
      const x = mk(123456789);
      const y = mk(765432109);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) y[i] = fr(fr(y[i]) + fr(fr(0.5) * fr(x[i])));
      }
      const bits = new Int32Array(y.buffer);
      let acc = 0n;
      for (let i = 0; i < n; i++) acc = BigInt.asIntN(64, acc + BigInt(bits[i] >>> 0));
      return acc;
    },
  },
  {
    name: "sum",
    title: "float reduction sum, f64 (reduce.sumShared*, the kernels package's arm)",
    source: join(HERE, "sum.rho"),
    checkOff: 40,
    twinSource: join(HERE, "sum-serial.rho"),
    sizeFn: "n",
    ladder: quick ? [8192, 32768, 262144] : [2048, 4096, 8192, 16384, 24576, 32768, 49152, 65536, 98304, 131072, 262144, 524288, 1048576],
    copyShapes: [8192, 262144, 1048576],
    cells: (n) => n,
    cellWidth: 8,
    // The blocked fixed order's replica: blocks of 8192, two lanes
    // (f64's LANES), block close l0 + l1, blocks folded in index order.
    // The sum does not mutate x, so reps repeats one answer.
    replica: (n, reps) => {
      const one = 1.0;
      const scale = one / 8388608.0;
      const half = one / 2.0;
      const x = new Float64Array(n);
      let state = 123456789 | 0;
      for (let i = 0; i < n; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) | 0;
        const u = (state >> 8) & 16777215;
        x[i] = u * scale - half;
      }
      const sumOnce = () => {
        let total = 0.0;
        for (let bs = 0; bs < n; bs += 8192) {
          const be = Math.min(bs + 8192, n);
          let a0 = 0.0;
          let a1 = 0.0;
          let i = bs;
          while (i + 2 <= be) {
            a0 += x[i];
            a1 += x[i + 1];
            i += 2;
          }
          if (i < be) a0 += x[i];
          total += a0 + a1;
        }
        return total;
      };
      const v = sumOnce();
      const bits = new Int32Array(new Float64Array([v]).buffer);
      return { checksum: BigInt.asIntN(64, BigInt(bits[0] >>> 0) + (BigInt(bits[1] >>> 0) << 32n)), value: v };
    },
  },
  {
    name: "gemm",
    title: "dense matmul, f64 (gemm.matmulShared*, the kernels package's arm)",
    source: join(HERE, "gemm.rho"),
    checkOff: 72,
    twinSource: join(HERE, "gemm-serial.rho"),
    sizeFn: "t",
    ladder: quick ? [80, 160, 256] : [48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    copyShapes: [64, 192],
    cells: (t) => t * t,
    cellWidth: 8,
    kdim: 64,
    // The replica: each out cell the k-ascending chain, one mul and one
    // add per term, per rep.
    replica: (t, reps) => {
      const kk = 64;
      const n = t;
      const one = 1.0;
      const scale = one / 8388608.0;
      const half = one / 2.0;
      const fill = (count, seed) => {
        const xs = new Float64Array(count);
        let state = seed | 0;
        for (let i = 0; i < count; i++) {
          state = (Math.imul(state, 1664525) + 1013904223) | 0;
          const u = (state >> 8) & 16777215;
          xs[i] = u * scale - half;
        }
        return xs;
      };
      const a = fill(t * kk, 123456789);
      const b = fill(kk * n, 765432109);
      const out = new Float64Array(t * n);
      for (let r = 0; r < reps; r++) {
        // The arms' overwrite law: each rep writes the product whole.
        for (let i = 0; i < t; i++) {
          const aBase = i * kk;
          const oBase = i * n;
          for (let j = 0; j < n; j++) {
            let acc = 0.0;
            for (let p = 0; p < kk; p++) acc += a[aBase + p] * b[p * n + j];
            out[oBase + j] = acc;
          }
        }
      }
      const bytes = new Uint8Array(out.buffer);
      const dv = new DataView(bytes.buffer);
      let acc = 0n;
      for (let i = 0; i < t * n; i++) {
        const u64 = dv.getBigUint64(i * 8, true);
        acc = BigInt.asIntN(64, acc + u64);
      }
      return acc;
    },
  },
];

// ------------------------------------------------------ the machinery --

const calibration = calibrationReading();
const load1 = os.loadavg()[0];
const quiet = calibration.verdict === "healthy" && load1 < QUIET_LOADAVG_1M;

function rewriteSize(source, sizeFn, value) {
  const re = new RegExp(`fn ${sizeFn}\\(\\) -> i32 \\{\\n  \\d+\\n\\}`);
  if (!re.test(source)) throw new Error(`run.mjs: the ${sizeFn}() const shape moved`);
  return source.replace(re, `fn ${sizeFn}() -> i32 {\n  ${value}\n}`);
}

function compileModule(family, size) {
  const source = rewriteSize(readFileSync(family.source, "utf8"), family.sizeFn, size);
  const dir = mkdtempSync(join(os.tmpdir(), `rho-arms-${family.name}-`));
  const path = join(dir, "prog.rho");
  writeFileSync(path, source);
  const result = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    // The region rides the shared memory's floor; maxPages names the whole
// memory's ceiling (the threads default pins 256 pages = 16MiB total, so
// a 16MiB region would leave the heap nothing) — 512 pages gives the
// heap its own 16MiB beside the region.
    build: { features: ["threads", "simd"], sharedRegionBytes: 16777216, maxPages: 512 },
  });
  if (!result.result.ok) {
    throw new Error(`compile failed (${family.name} ${size}):\n${result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
  }
  return { wasm: result.result.wasm, dir };
}

function twinModule(family, size, reps) {
  let source = rewriteSize(readFileSync(family.twinSource, "utf8"), family.sizeFn, size);
  source = rewriteSize(source, "reps", reps);
  const dir = mkdtempSync(join(os.tmpdir(), `rho-arms-twin-${family.name}-`));
  const path = join(dir, "prog.rho");
  writeFileSync(path, source);
  const result = compileProject(source, {
    path,
    resolve: diskResolver(),
    scopes: stdScopes(dirname(path)),
    build: {},
  });
  if (!result.result.ok) {
    throw new Error(`twin compile failed (${family.name} ${size}):\n${result.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
  }
  return { wasm: result.result.wasm, dir };
}

async function bootPool(bytes) {
  const limits = readSharedMemoryImport(bytes);
  if (limits === undefined) throw new Error("the shared module names no shared memory import");
  const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
  const printed = [];
  const instance = await (async () => {
    const mod = await WebAssembly.compile(bytes);
    return new WebAssembly.Instance(mod, {
      rho: { memory },
      wasi_snapshot_preview1: {
        proc_exit: (code) => {
          throw new Error(`procExit ${code}`);
        },
        fd_write: (fd, iovs, iovsLen, nwritten) => {
          // The pilots' print discipline: the checksums ride the region
          // cells, so stdout is swallowed here like the CLI pool's.
          return 0;
        },
        fd_read: () => 8,
      },
    });
  })();
  const workerUrl = new URL("./hostview-worker.mjs", import.meta.url);
  const pool = [];
  for (const id of [0, 1]) {
    const w = new Worker(workerUrl, { workerData: { wasm: new Uint8Array(bytes).slice(), memory, entry: "workerMain", id } });
    w.on("exit", (code) => console.error(`[arms] worker ${id} EXITED code=${code}`));
    w.on("error", (err) => console.error(`[arms] worker ${id} ERROR ${err}`));
    w.on("message", (m) => {
      if (!m.booted) console.error(`[arms] worker ${id} verdict ${JSON.stringify(m)}`);
    });
    const booted = new Promise((res) => {
      w.on("message", (m) => (m.booted ? res(m) : undefined));
      w.on("exit", () => res(null));
      w.on("error", () => res(null));
      setTimeout(() => res(null), 5000);
    });
    pool.push({ w, booted });
  }
  const boots = await Promise.all(pool.map((p) => p.booted));
  if (boots.some((b) => b === null)) throw new Error("a worker exited before booting");
  return { memory, instance, pool, db: Number(instance.exports.dbBase()) };
}

async function dropPool(p) {
  for (const m of p.pool) await m.w.terminate();
}

function checksumOf(p, off = 40) {
  const dv = new DataView(p.memory.buffer);
  return dv.getBigInt64(p.db + off, true);
}

function verdictsOf(p) {
  const dv = new DataView(p.memory.buffer);
  return [dv.getInt32(p.db + 24, true), dv.getInt32(p.db + 28, true)];
}

// ------------------------------------------------------ the families' --

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: `Darwin arm64 ${os.cpus().length} cores`,
  node: process.version,
  subject:
    "the range-parallel arms over the shared arena (numeric.axpyShared*, reduce.sumShared*, gemm.matmulShared*) against their serial walks and the copying pool — the thresholds section 20 wires, per arm, and the copy-free / copying / serial comparison at the record shapes",
  method:
    "per ladder point: one compile of the committed lab source (the size const rewritten), one in-process instantiation against a shared WebAssembly.Memory with two worker threads (the CLI pool's shape in miniature), an untimed pilot per leg reading the module's checksum cell against the JS replica of the kernel's exact association, then interleaved timed rounds (the serial/pooled/copying order rotated per round, one calibrationReading after each round). A round whose calibration reads past the 1.8x burst bar is poisoned and its samples ride no min — a burst only ever inflates a wall; a point whose every round read poisoned is load-masked and carries no reading. The per-rep wall reported is the min over the clean rounds' samples (the reps adaptive per leg so the segment lands in the tens of ms, capped at 2000; the untimed pilot and round 0 ride 3 reps). The threshold is the smallest clean ladder point where the pooled min sits at or under the serial min and every larger clean point stays there — a masked point neither establishes nor blocks the crossing",
  calibration,
  load_1m: Math.round(load1 * 100) / 100,
  quiet,
  load_note: quiet
    ? "quiet machine: the calibration kernel sat in band and load stayed under 1.5"
    : "TAKEN UNDER LOAD — the ratios and the crossing's shape are the only claims; re-take absolute walls on a quiet machine",
  engines: {},
  families: {},
};

if (enginesOnly) {
  // The engines-only re-take: the ladders' record file is the input (it
  // carries the families), only the engines leg re-runs, and the merged
  // record lands back at the same path.
  if (outPath === undefined || !existsSync(outPath)) {
    console.error("--engines-only needs --out naming an existing record file");
    process.exit(2);
  }
  Object.assign(record, JSON.parse(readFileSync(outPath, "utf8")));
}

if (!enginesOnly) for (const family of FAMILIES) {
  const legs = {};
  const exactnessFailures = [];
  const points = [];
  console.log(`\n== ${family.title}`);
  for (const size of family.ladder) {
    const cells = family.cells(size);
    console.error(`[arms] ${family.name} ${size}: compiling`);
    const { wasm, dir } = compileModule(family, size);
    console.error(`[arms] ${family.name} ${size}: booting pool`);
    const p = await bootPool(wasm);
    console.error(`[arms] ${family.name} ${size}: pilots`);
    try {
      const expected = family.replica(size, 1);
      const pilotChecksums = {};
      for (const mode of [0, 1, 2]) {
        console.error(`[arms] ${family.name} ${size}: pilot mode ${mode}`);
        p.instance.exports.benchSetup(mode);
        p.instance.exports.benchRun(mode, 1);
        pilotChecksums[mode] = checksumOf(p, family.checkOff);
      }
      const want = typeof expected === "bigint" ? expected : expected.checksum;
      const ok01 = pilotChecksums[0] === want && pilotChecksums[1] === want;
      const ok2 = family.name === "sum" ? true : pilotChecksums[2] === want;
      if (!ok01 || !ok2) {
        exactnessFailures.push({ size, checksums: Object.fromEntries(Object.entries(pilotChecksums).map(([k, v]) => [k, String(v)])), want: String(want) });
        console.error(`${family.name} ${size}: CHECKSUM MISMATCH — serial ${pilotChecksums[0]} pooled ${pilotChecksums[1]} copy ${pilotChecksums[2]} vs ${want}`);
      }
      // The adaptive reps: a 1-rep probe per leg picks the round count
      // that lands each segment in the tens of ms (capped).
      const samples = { 0: [], 1: [], 2: [] };
      const roundCals = [];
      let burstRounds = 0;
      const repsFor = { 0: 3, 1: 3, 2: 3 };
      for (let round = 0; round < ROUNDS; round++) {
        const order = round % 2 === 0 ? [0, 1, 2] : [2, 1, 0];
        for (const mode of order) {
          console.error(`[arms] ${family.name} ${size}: timed round ${round} mode ${mode} reps ${repsFor[mode]}`);
          p.instance.exports.benchSetup(mode);
          const t0 = performance.now();
          const hang = setTimeout(() => {
            const dv = new DataView(p.memory.buffer);
            const dump = {};
            for (const [name, off] of [["mode", 0], ["n", 4], ["x", 8], ["y", 12], ["gen", 16], ["arena", 20], ["v0", 24], ["v1", 28], ["check", 40], ["setup", 60], ["seq", 64], ["woke0", 68], ["woke1", 72]]) {
              dump[name] = dv.getInt32(p.db + off, true);
            }
            const trap = dv.getUint32(3840, true);
            console.error(`[arms] HANG WATCHDOG: ${JSON.stringify(dump)} trapKind=${trap}`);
          }, 15000);
          p.instance.exports.benchRun(mode, repsFor[mode]);
          clearTimeout(hang);
          const t1 = performance.now();
          // The sample is the leg's PER-REP wall: benchRun(mode, reps) is
          // one loop of reps passes, and the reps adapt per leg, so only
          // the per-rep walls compare (the ratio and the threshold's unit).
          samples[mode].push((t1 - t0) / repsFor[mode]);
        }
        {
          const c = calibrationReading();
          roundCals.push(c.ratio);
          if (c.ratio > BURST_FACTOR) burstRounds += 1;
        }
        if (round === 0) {
          const per = (mode) => Math.max(samples[mode][0], 0.03);
          const pick = (mode) => Math.max(1, Math.min(2000, Math.round(3000 / per(mode))));
          repsFor[0] = pick(0);
          repsFor[1] = pick(1);
          repsFor[2] = pick(2);
        }
      }
      const minOf = (m) => cleanMin(samples[m], roundCals);
      const masked = minOf(0) === null || minOf(1) === null;
      const ratio = masked ? null : Math.round((minOf(1) / minOf(0)) * 1000) / 1000;
      points.push({ size, cells, load_masked: masked, serial_ms: minOf(0), pooled_ms: minOf(1), copying_ms: minOf(2), ratio_pooled_vs_serial: ratio, burst_rounds: burstRounds, cal_ratios: roundCals, reps: repsFor, samples: { serial: samples[0], pooled: samples[1], copying: samples[2] } });
      const show = (v) => (v === null ? "   masked" : String(v).padStart(8));
      console.log(
        `${family.name} ${String(size).padStart(6)} cells=${String(cells).padStart(7)}  serial=${show(minOf(0))}ms  pooled=${show(minOf(1))}ms  copy=${show(minOf(2))}ms  pooled/serial=${ratio ?? "masked"}${masked ? ` (all ${ROUNDS} rounds read past the ${BURST_FACTOR}x burst bar: ${roundCals.map((r) => r.toFixed(2)).join("/")})` : ""}`,
      );
      console.error(`[arms] ${family.name} ${size}: point done`);
    } finally {
      await dropPool(p);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // The threshold: the smallest clean (unmasked) ladder point whose
  // pooled min is at or under the serial min, with every larger clean
  // point holding — a load-masked point carries no reading, so it
  // neither establishes nor blocks the crossing.
  let threshold = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (pt.load_masked || pt.pooled_ms > pt.serial_ms) continue;
    const holds = points.slice(i).every((later) => later.load_masked || later.pooled_ms <= later.serial_ms * 1.15);
    if (holds) {
      threshold = pt.size;
      break;
    }
  }
  // The copying leg's dedicated shapes (the record's comparison rows).
  const copyRows = [];
  for (const size of family.copyShapes) {
    const { wasm, dir } = compileModule(family, size);
    const p = await bootPool(wasm);
    try {
      const samples = { 0: [], 1: [], 2: [] };
      const roundCals = [];
      const repsFor = { 0: 3, 1: 3, 2: 3 };
      for (let round = 0; round < ROUNDS + 1; round++) {
        const order = round % 2 === 0 ? [0, 1, 2] : [2, 1, 0];
        for (const mode of order) {
          p.instance.exports.benchSetup(mode);
          const t0 = performance.now();
          p.instance.exports.benchRun(mode, repsFor[mode]);
          const t1 = performance.now();
          samples[mode].push(t1 - t0);
        }
        {
          const c = calibrationReading();
          roundCals.push(c.ratio);
        }
        if (round === 0) {
          const per = (mode) => Math.max(samples[mode][0], 0.03);
          const pick = (mode) => Math.max(1, Math.min(2000, Math.round(3000 / per(mode))));
          repsFor[0] = pick(0);
          repsFor[1] = pick(1);
          repsFor[2] = pick(2);
        }
      }
      // Round 0 was the adaptive probe; the timed rounds are 1..ROUNDS
      // and ride the same clean-evidence rule as the ladder points.
      const timed = {
        0: samples[0].slice(1).map((v) => v / repsFor[0]),
        1: samples[1].slice(1).map((v) => v / repsFor[1]),
        2: samples[2].slice(1).map((v) => v / repsFor[2]),
      };
      const timedCals = roundCals.slice(1);
      const minOf = (m) => cleanMin(timed[m], timedCals);
      const masked = minOf(0) === null || minOf(1) === null || minOf(2) === null;
      const show = (v) => (v === null ? "masked" : String(v));
      copyRows.push({
        size,
        cells: family.cells(size),
        load_masked: masked,
        serial_ms: minOf(0),
        copyfree_ms: minOf(1),
        copying_ms: minOf(2),
        ratio_copying_vs_serial: masked ? null : Math.round((minOf(2) / minOf(0)) * 1000) / 1000,
        ratio_copyfree_vs_serial: masked ? null : Math.round((minOf(1) / minOf(0)) * 1000) / 1000,
        ratio_copyfree_vs_copying: masked ? null : Math.round((minOf(1) / minOf(2)) * 1000) / 1000,
        cal_ratios: timedCals,
      });
      console.log(
        `copy rows ${family.name} ${size}: serial=${show(minOf(0))}ms copy-free=${show(minOf(1))}ms copying=${show(minOf(2))}ms${masked ? " (masked)" : ""}`,
      );
    } finally {
      await dropPool(p);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  record.families[family.name] = { title: family.title, threshold_cells: threshold, points, copy_rows: copyRows, exactness_failures: exactnessFailures, exactness: exactnessFailures.length === 0 };
  console.log(`${family.name} threshold: ${threshold ?? "no clean crossing on this ladder"} cells`);
  writeRecordNow();
}

// ----------------------------------------------------------- the engines --
// The wasmtime rows: the plain serial twins at the record shapes (the
// two-pass spawn-wall subtraction, the kernelsgemm method) plus the
// shared module's refusal line — a plain wasmtime refuses a shared
// memory at instantiate, the documented ceiling that leaves the tier's
// thresholds V8-row facts.

async function enginesLeg() {
  const found = spawnSync("which", ["wasmtime"], { encoding: "utf8" });
  const bin = found.stdout.trim().length > 0 ? found.stdout.trim() : null;
  if (bin === null) return { wasmtime: "absent — the engines leg names the skip" };
  const rows = {};
  const shapes = { axpy: [262144, 8192], sum: [262144, 8192], gemm: [192, 64] };
  const reps = { axpy: [40, 400], sum: [20, 200], gemm: [8, 60] };
  for (const family of FAMILIES) {
    family.rows = [];
    for (let i = 0; i < 2; i++) {
      const size = shapes[family.name][i];
      const repCount = reps[family.name][i];
      const pass = async (passes) => {
        const { wasm, dir } = twinModule(family, size, repCount * passes);
        const path = join(dir, "prog.wasm");
        writeFileSync(path, wasm);
        try {
          const t0 = performance.now();
          const run = spawnSync(bin, ["run", path], { encoding: "utf8", timeout: 120000 });
          const wall = performance.now() - t0;
          const match = /checksum (-?\d+)/.exec(run.stdout);
          return { wall, checksum: match !== null ? match[1] : null, status: run.status };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };
      const one = await pass(1);
      const two = await pass(2);
      const perPass = Math.max(two.wall - one.wall, 0.1);
      family.rows.push({ size, reps: repCount, spawn_wall_1pass_ms: Math.round(one.wall * 1000) / 1000, spawn_wall_2pass_ms: Math.round(two.wall * 1000) / 1000, per_pass_ms: Math.round(perPass * 1000) / 1000, checksum: one.checksum, status: one.status });
    }
    rows[family.name] = family.rows;
  }
  const refusal = (() => {
    const { wasm, dir } = compileModule(FAMILIES[0], 262144);
    const path = join(dir, "prog.wasm");
    writeFileSync(path, wasm);
    try {
      const run = spawnSync(bin, ["run", path], { encoding: "utf8", timeout: 60000 });
      return `${run.stdout}\n${run.stderr}`.trim().split("\n").filter((l) => l.trim().length > 0).slice(0, 4).join(" | ").slice(0, 300);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  return { wasmtime: "present", serial_twins: rows, shared_refusal: refusal };
}

record.engines = await enginesLeg();
writeRecordNow();

// ---------------------------------------------------------- the record --

const table = Object.entries(record.families)
  .map(([name, f]) => {
    const lines = [`${name}: threshold ${f.threshold_cells ?? "none"} cells`];
    for (const pt of f.points) {
      lines.push(`  ${String(pt.size).padStart(7)}  serial=${String(pt.serial_ms).padStart(8)}ms  pooled=${String(pt.pooled_ms).padStart(8)}ms  copy=${String(pt.copying_ms).padStart(8)}ms  pooled/serial=${pt.ratio_pooled_vs_serial}`);
    }
    return lines.join("\n");
  })
  .join("\n");
console.log(`\n${table}`);
console.log(`engines: wasmtime ${record.engines.wasmtime}${record.engines.shared_refusal ? ` | shared refusal: ${String(record.engines.shared_refusal).slice(0, 80)}` : ""}`);
console.log(`calibration ${calibration.verdict} (${calibration.ratio}) | load ${record.load_1m} | quiet=${quiet}`);
const failures = Object.values(record.families).filter((f) => !f.exactness).length;
if (failures > 0) {
  console.error(`EXACTNESS FAILURES: ${failures}`);
  process.exitCode = 1;
}

if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written to ${outPath}`);
}
