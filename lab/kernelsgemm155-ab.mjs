#!/usr/bin/env node
/**
 * The kernels-gemm vector-walk A/B (lab/results/kernelsgemm155.json) — the
 * gemm155 lane's measured gate: @rho-libs/kernels' blocked, register-tiled
 * vector matmul core against the three arms the gate names:
 *
 *   1. nn's existing hand-written F32x4 matmul walk (spelled verbatim from
 *      @rho-libs/nn's product.rho matmulImpl, the arm the kernelcons record
 *      measured kernels' old scalar walk against at 6.12x slower) — the
 *      beats-it gate;
 *   2. the plain optimized triple loop (i-k-j, register accumulation, the
 *      baseline spelling the vectorizer is free to widen; in-driver, default
 *      build) — the parity-or-better gate;
 *   3. kernels' own SIMD-off baseline (the same gemm call compiled under
 *      `features: []`, which runs the `#[cfg(not(simd))]` scalar arm) — the
 *      declared-minimum-speedup gate.
 *
 * Two engines: the V8 bench harness (in-process, one instance per arm held
 * across every timed call, the counting basis lab/kernelcons-ab.mjs pinned)
 * and wasmtime (`wasmtime run <module.wasm>`, the `rho run --wasmtime`
 * engine as tools/wasmparity.mjs mirrors it). V8 timing: 3 warm-ups, then
 * min-of-3 interleaved rounds (order rotated per round) with one
 * calibrationReading() between rounds; a calibration ratio past the 1.8x
 * burst bar names the round poisoned in the record, its samples still ride
 * the min (a burst only ever inflates a wall). Wasmtime timing: per-arm
 * pass counts (each arm's work sized to clear the spawn overhead; the V8
 * leg keeps one rep count across a config's arms), and a spawn wall is
 * engine startup plus that module's compile plus the run — so each arm's
 * own two-pass spawn wall (the same source compiled at two passes) is
 * subtracted from its timed wall, the empty-driver wall rides the record
 * beside the numbers, and the comparable figure is the per-pass work the
 * ratios read. The checksum law runs before timing
 * on both engines: byte-identical stdout lines across every arm AND both
 * builds (every arm accumulates k ascending in the exact scalar order, so a
 * divergence is a bug, not a rounding story). The checksum reads the LAST
 * pass's cell (per-pass value), so the wasmtime leg's per-arm pass counts
 * still answer identical lines.
 *
 * Only within-record ratios are claims; every absolute wall is provisional
 * under its load. Usage: pnpm build && node lab/kernelsgemm155-ab.mjs
 * [--rounds 3] [--skip-wasmtime]
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    "skip-wasmtime": { type: "boolean", default: false },
    // The chunk filter for a loaded-machine foreground run: comma-separated
    // config-name substrings; a filtered run's record names the filter so a
    // merge keeps the provenance honest.
    only: { type: "string" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const WASMTIME_ROUNDS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round (the
 * sibling lanes' compile bursts), and that round's verdict counts for
 * nothing — its samples still ride the min. */
const CALIBRATION_BURST_FACTOR = 1.8;

const loadStart = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

const OFF_BUILD = { features: [] };

// ---------------------------------------------------------- sources --

// The scaffolding every side of a config shares: the fresh-output
// allocation (nn's own `built` walk — allocation and fill ride one pass on
// every arm alike), the fixed input fill, and the checksum-of-the-last-pass
// shape (per-pass value, so the wasmtime leg's per-arm pass counts still
// answer byte-identical lines). Only the hot walk differs per side. The
// walk fragments below carry main()'s closing brace; HEAD ends inside it.
const HEAD = [
  "${importLine}",
  "",
  "// The fresh-output allocation nn's own surface spells: one array build",
  "// per pass, every arm alike — the scaffolding is the same text on both",
  "// sides of a config; only the hot walk differs.",
  "fn built(n: i32) -> Array[${elem}] {",
  "  let mut data: Array[${elem}] = Array.new();",
  "  let mut i = 0;",
  "  while i < n {",
  "    data.push(0.0);",
  "    i += 1;",
  "  }",
  "  data",
  "}",
  "",
  "fn main() -> i32 {",
  "  let m = ${m};",
  "  let kk = ${kk};",
  "  let n = ${n};",
  "  let a: Array[${elem}] = Array.new(m * kk, 1.25);",
  "  let b: Array[${elem}] = Array.new(kk * n, 0.5);",
  "  let mut acc: ${elem} = 0.0;",
  "  let mut r = 0;",
  "  while r < ${reps} {",
  "    let mut out = built(m * n);",
];

// main()'s remainder: the per-pass checksum (the LAST pass's cell — a
// per-pass value, so per-arm pass counts answer identical lines), the loop
// close, and the print.
const TAIL = [
  "    acc = out[m * n - 1];",
  "    r += 1;",
  "  }",
  '  println("${acc}");',
  "  0",
  "}",
  "",
];

// nn/product.rho's matmulImpl pair, spelled verbatim (renamed nnWalk; the
// unit's own bounds proof and comments live there).
const WALK_NN_CALL = "    nnWalk(out, a, b, m, kk, n);";
const WALK_NN_WALKS = [
  "#[cfg(simd)]",
  "fn nnWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], m: i32, kk: i32, n: i32) {",
  "  let mut i = 0;",
  "  while i < m {",
  "    let aBase = i * kk;",
  "    let oBase = i * n;",
  "    let mut j = 0;",
  "    while j + 4 <= n {",
  "      let mut accV = F32x4.splat(0.0);",
  "      let mut k = 0;",
  "      while k < kk {",
  "        let aik = F32x4.splat(a[aBase + k]);",
  "        accV = accV + aik * b.loadF32x4Unchecked(k * n + j);",
  "        k += 1;",
  "      }",
  "      out.storeF32x4Unchecked(oBase + j, accV);",
  "      j += 4;",
  "    }",
  "    while j < n {",
  "      let mut k = 0;",
  "      while k < kk {",
  "        out[oBase + j] += a[aBase + k] * b[k * n + j];",
  "        k += 1;",
  "      }",
  "      j += 1;",
  "    }",
  "    i += 1;",
  "  }",
  "}",
  "",
  "#[cfg(not(simd))]",
  "fn nnWalk(mut out: Array[f32], a: Array[f32], b: Array[f32], m: i32, kk: i32, n: i32) {",
  "  let mut i = 0;",
  "  while i < m {",
  "    let aBase = i * kk;",
  "    let oBase = i * n;",
  "    let mut j = 0;",
  "    while j < n {",
  "      let mut k = 0;",
  "      while k < kk {",
  "        out[oBase + j] += a[aBase + k] * b[k * n + j];",
  "        k += 1;",
  "      }",
  "      j += 1;",
  "    }",
  "    i += 1;",
  "  }",
  "}",
  "",
];

// The plain optimized triple loop: the baseline spelling (i-k-j, register
// accumulation, k ascending per cell) the vectorizer is free to widen.
const WALK_PLAIN_CALL = "    plainWalk(out, a, b, m, kk, n);";
const WALK_PLAIN_WALK = [
  "fn plainWalk(mut out: Array[${elem}], a: Array[${elem}], b: Array[${elem}], m: i32, kk: i32, n: i32) {",
  "  let mut i = 0;",
  "  while i < m {",
  "    let aBase = i * kk;",
  "    let oBase = i * n;",
  "    let mut p = 0;",
  "    while p < kk {",
  "      let v = a[aBase + p];",
  "      let bBase = p * n;",
  "      let mut j = 0;",
  "      while j < n {",
  "        out[oBase + j] = out[oBase + j] + v * b[bBase + j];",
  "        j += 1;",
  "      }",
  "      p += 1;",
  "    }",
  "    i += 1;",
  "  }",
  "}",
  "",
];

// The kernels call the adoption spells.
const WALK_GEMM_CALL = [
  "    match gemm.matmulInto${suffix}(out, a, b, m, kk, n) {",
  "      Ok(_) => {},",
  "      Err(_) => return 1,",
  "    }",
];

// The config list: the sizes the gate names — small (16/32), medium
// (64/128), 4096-element-scale bulk (64^3, 128^3, 256^3), non-square, and
// tail-unfriendly — on both element widths kernels' gemm ships (nn's arm is
// f32 only; the f64 rows carry the plain and SIMD-off arms). `reps` is the
// V8 leg's pass count (identical across the config's arms); `repsWt` is the
// wasmtime leg's per-arm pass count, sized per arm class so the work clears
// the spawn overhead.
const CONFIGS = [
  {
    name: "gemm155-f32-16",
    reason: "small: 16x16x16 f32 — the tile barely fills (four row panels, all-vector columns)",
    elem: "f32",
    suffix: "F32",
    m: 16,
    kk: 16,
    n: 16,
    nn: true,
    reps: 4000,
    repsWt: { gemm: 40000, nn: 40000, plain: 40000 },
  },
  {
    name: "gemm155-f32-32",
    reason: "small: 32x32x32 f32 — one full row-panel run plus all-vector columns",
    elem: "f32",
    suffix: "F32",
    m: 32,
    kk: 32,
    n: 32,
    nn: true,
    reps: 1200,
    repsWt: { gemm: 12000, nn: 12000, plain: 12000 },
  },
  {
    name: "gemm155-f32-64",
    reason: "medium, and the kernelcons nn-matmul-64 shape: 64x64x64 f32 — the measured 6.12x regression the lane closes",
    elem: "f32",
    suffix: "F32",
    m: 64,
    kk: 64,
    n: 64,
    nn: true,
    reps: 200,
    repsWt: { gemm: 2500, nn: 2000, plain: 200 },
  },
  {
    name: "gemm155-f32-128",
    reason: "medium: 128x128x128 f32 — B (64 KiB) no longer L1-trivial; the 32 KiB column blocks start to matter",
    elem: "f32",
    suffix: "F32",
    m: 128,
    kk: 128,
    n: 128,
    nn: true,
    reps: 40,
    repsWt: { gemm: 400, nn: 250, plain: 25 },
  },
  {
    name: "gemm155-f32-256",
    reason: "bulk: 256x256x256 f32 — B is 256 KiB and the column blocks carry the cache law",
    elem: "f32",
    suffix: "F32",
    m: 256,
    kk: 256,
    n: 256,
    nn: true,
    reps: 4,
    repsWt: { gemm: 30, nn: 15, plain: 6 },
  },
  {
    name: "gemm155-f32-512",
    reason: "bulk-plus: 512x512x512 f32 — B is 1 MiB and every fetch streams; the blocked walk's cache law is the whole game at this size",
    elem: "f32",
    suffix: "F32",
    m: 512,
    kk: 512,
    n: 512,
    nn: true,
    reps: 1,
    repsWt: { gemm: 6, nn: 3, plain: 3 },
  },
  {
    name: "gemm155-f32-tiny-1x1x1",
    reason: "tiny: 1x1x1 f32 — the wrapper and the guard are the whole cost; the vector arm must not tax the singleton",
    elem: "f32",
    suffix: "F32",
    m: 1,
    kk: 1,
    n: 1,
    nn: true,
    reps: 4000,
    repsWt: { gemm: 40000, nn: 40000, plain: 40000 },
  },
  {
    name: "gemm155-f32-tiny-2x3x2",
    reason: "tiny: 2x3x2 f32 — the correctness-pin shape the suites hold; wrapper-bound like the singleton",
    elem: "f32",
    suffix: "F32",
    m: 2,
    kk: 3,
    n: 2,
    nn: true,
    reps: 4000,
    repsWt: { gemm: 40000, nn: 40000, plain: 40000 },
  },
  {
    name: "gemm155-f32-tiny-k1",
    reason: "tiny: 5x1x4 f32 — k == 1, the empty-group walk: every column rides the k tail's scalar terms",
    elem: "f32",
    suffix: "F32",
    m: 5,
    kk: 1,
    n: 4,
    nn: true,
    reps: 4000,
    repsWt: { gemm: 40000, nn: 40000, plain: 40000 },
  },
  {
    name: "gemm155-f32-nonsquare",
    reason: "non-square: 41x50x23 f32 — row panels split at m % 4 = 1, columns end at n % 4 = 3",
    elem: "f32",
    suffix: "F32",
    m: 41,
    kk: 50,
    n: 23,
    nn: true,
    reps: 600,
    repsWt: { gemm: 6000, nn: 6000, plain: 600 },
  },
  {
    name: "gemm155-f32-tail",
    reason: "tail-unfriendly: 33x17x9 f32 — one row beyond the panels, one vector column plus a 1-wide scalar tail",
    elem: "f32",
    suffix: "F32",
    m: 33,
    kk: 17,
    n: 9,
    nn: true,
    reps: 4000,
    repsWt: { gemm: 40000, nn: 40000, plain: 4000 },
  },
  {
    name: "gemm155-f64-64",
    reason: "the f64 twin at 64x64x64: F64x2 lanes, the same tile — the plain loop and kernels' own SIMD-off baseline are the arms (nn ships f32 only)",
    elem: "f64",
    suffix: "",
    m: 64,
    kk: 64,
    n: 64,
    nn: false,
    reps: 120,
    repsWt: { gemm: 1500, plain: 100 },
  },
  {
    name: "gemm155-f64-128",
    reason: "the f64 twin at 128x128x128: the column blocks at the f64 tile width (4096 cells = 32 KiB)",
    elem: "f64",
    suffix: "",
    m: 128,
    kk: 128,
    n: 128,
    nn: false,
    reps: 15,
    repsWt: { gemm: 150, plain: 10 },
  },
  {
    name: "gemm155-f64-256",
    reason: "the f64 twin at bulk: 256x256x256 — the f64 tile is half the lanes wide, so the blocks carry twice the traffic",
    elem: "f64",
    suffix: "",
    m: 256,
    kk: 256,
    n: 256,
    nn: false,
    reps: 2,
    repsWt: { gemm: 16, plain: 4 },
  },
];

function fill(s, vars) {
  let out = s;
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll("${" + k + "}", String(v));
  return out;
}

function fillLines(lines, vars) {
  return lines.map((l) => fill(l, vars));
}

/** The per-side source text: HEAD + the side's walk call + TAIL + the walk
 * definitions, the same scaffolding everywhere, only the hot walk (and the
 * import head) differing. */
function sourceFor(config, side, reps) {
  const base = { m: config.m, kk: config.kk, n: config.n, elem: config.elem, reps };
  const elemBase = { m: config.m, kk: config.kk, n: config.n, elem: config.elem };
  let importLine;
  let call;
  let walks;
  if (side === "nn") {
    importLine = "// (no import — the nn walk rides the builtin family values)";
    call = WALK_NN_CALL;
    walks = WALK_NN_WALKS;
  } else if (side === "plain") {
    importLine = "// (no import — the plain walk is plain scalar source)";
    call = WALK_PLAIN_CALL;
    walks = fillLines(WALK_PLAIN_WALK, elemBase);
  } else {
    importLine = 'import "kernels/gemm";';
    call = null;
    walks = [];
  }
  const head = fillLines(HEAD, { ...base, importLine });
  const gemmCall = fillLines(WALK_GEMM_CALL, { suffix: config.suffix });
  return [...head, ...(call ? [call] : gemmCall), ...TAIL, ...walks];
}

async function compileDriver(lines, name, build) {
  const source = lines.join("\n");
  const project = compiler.compileProject(source, {
    path: `/kernelsgemm155/${name}.rho`,
    scopes: [{ dir: "/kernelsgemm155", dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

/** One instance PER ARM, held across every timed call (a fresh instance per
 * run measures Liftoff alone). The stdout sink accumulates every main()
 * call's line; the checksum law reads the LAST line. */
async function instantiateArm(wasm) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const run = () => {
    const t0 = performance.now();
    const rc = Number(instance.exports.main());
    const ms = performance.now() - t0;
    if (rc !== 0) throw new Error(`main() returned ${rc}`);
    return ms;
  };
  return {
    run,
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

// -------------------------------------------------------- V8 leg --

async function runV8Leg(config) {
  const sides = ["gemm", ...(config.nn ? ["nn"] : []), "plain"];
  const arms = {};
  for (const side of sides) {
    arms[`${side}/on`] = await instantiateArm(
      await compileDriver(sourceFor(config, side, config.reps), `${config.name}-${side}-on`),
    );
    arms[`${side}/off`] = await instantiateArm(
      await compileDriver(
        sourceFor(config, side, config.reps),
        `${config.name}-${side}-off`,
        OFF_BUILD,
      ),
    );
  }

  // The laws first: every arm prints the byte-identical checksum line and
  // leaks nothing — across sides AND builds.
  const outputs = {};
  for (const [name, a] of Object.entries(arms)) {
    a.run();
    outputs[name] = a.lastLine();
    const live = a.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${name}: ${live} live objects after the run`);
  }
  const outs = Object.values(outputs);
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outputs)} (a divergence is a bug, not a rounding story)`,
    );
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const names = Object.keys(arms);
  const mins = {};
  for (const n of names) mins[n] = Infinity;
  const rounds = [];
  const calibrationRatios = [];
  let attempts = 0;
  let healthy = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const ms = {};
    for (const n of rotated) ms[n] = arms[n].run();
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
    );
  }
  return { checksum: outs[0], mins, rounds, calibrationRatios, healthyRounds: healthy, attempts };
}

// -------------------------------------------------- wasmtime leg --

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() ? "wasmtime" : null;
}

function wasmtimeRun(bin, wasmPath) {
  const t0 = performance.now();
  const proc = spawnSync(bin, ["run", wasmPath], { encoding: "utf8", timeout: 120000 });
  const ms = performance.now() - t0;
  if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
  if (proc.status !== 0) {
    throw new Error(`wasmtime exited with ${proc.status}: ${proc.stderr.trim().slice(0, 400)}`);
  }
  return { ms, stdout: proc.stdout };
}

async function runWasmtimeLeg(bin, config) {
  const sides = ["gemm", ...(config.nn ? ["nn"] : []), "plain"];
  // Per-arm pass counts (the config's repsWt table): each arm's work is
  // sized to clear the spawn overhead; the checksum is a per-pass value so
  // the arms still answer byte-identical lines.
  const dir = mkdtempSync(join(tmpdir(), "gemm155-wt-"));
  try {
    const files = {};
    const tinyFiles = {};
    for (const side of sides) {
      const reps = side === "gemm" ? config.repsWt.gemm : config.repsWt[side];
      for (const build of ["on", "off"]) {
        const wasm = await compileDriver(
          sourceFor(config, side, reps),
          `${config.name}-wt-${side}-${build}`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const p = join(dir, `${side}-${build}.wasm`);
        writeFileSync(p, wasm);
        files[`${side}/${build}`] = p;
        // The same arm at two passes: its spawn wall is that module's own
        // compile+startup cost (wasmtime compiles on every spawn, and the
        // gemm-side modules carry the kernels package's units, so a shared
        // empty-module overhead would mischarge them). The per-arm work
        // number is wall(reps) - wall(reps=2), same module, same compile.
        const tiny = await compileDriver(
          sourceFor(config, side, 2),
          `${config.name}-wt-${side}-${build}-tiny`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const tp = join(dir, `${side}-${build}-tiny.wasm`);
        writeFileSync(tp, tiny);
        tinyFiles[`${side}/${build}`] = tp;
      }
    }
    // The checksum law before timing: byte-identical stdout across every
    // arm and build.
    const outputs = {};
    for (const [name, p] of Object.entries(files)) {
      const { stdout } = wasmtimeRun(bin, p);
      outputs[name] = stdout.trim().split("\n").pop() ?? "";
    }
    const outs = Object.values(outputs);
    if (!outs.every((o) => o === outs[0])) {
      throw new Error(
        `${config.name} (wasmtime): the arms disagree — ${JSON.stringify(outputs)}`,
      );
    }
    // Per-arm spawn overhead: the min of three tiny (two-pass) walls, taken
    // BEFORE and again AFTER the timed rounds — a load burst can only
    // inflate a spawn wall, so the min over both windows is the honest
    // floor for the subtraction (a burst during the before-window alone
    // would overcharge the arm and could push its work below zero). The
    // empty-driver wall rides the record beside them for context.
    const emptySource = [
      "fn main() -> i32 {",
      '  println("0.0");',
      "  0",
      "}",
      "",
    ].join("\n");
    const emptyWasm = await compileDriver([emptySource], `${config.name}-wt-empty`);
    const emptyPath = join(dir, "empty.wasm");
    writeFileSync(emptyPath, emptyWasm);
    let overheadEmptyMs = Infinity;
    for (let i = 0; i < 3; i++) {
      overheadEmptyMs = Math.min(overheadEmptyMs, wasmtimeRun(bin, emptyPath).ms);
    }
    const tinyMs = {};
    for (const [name, p] of Object.entries(tinyFiles)) {
      tinyMs[name] = Infinity;
    }

    const names = Object.keys(files);
    const rounds = [];
    const calibrationRatios = [];
    let attempts = 0;
    let healthy = 0;
    const minMs = {};
    for (const n of names) minMs[n] = Infinity;
    const takeTiny = () => {
      for (const [name, p] of Object.entries(tinyFiles)) {
        let m = Infinity;
        for (let i = 0; i < 3; i++) m = Math.min(m, wasmtimeRun(bin, p).ms);
        tinyMs[name] = Math.min(tinyMs[name], m);
      }
    };
    takeTiny();
    while (healthy < WASMTIME_ROUNDS && attempts < WASMTIME_ROUNDS * 3) {
      attempts += 1;
      const rot = attempts % names.length;
      const rotated = [...names.slice(rot), ...names.slice(0, rot)];
      const cal = calibrationReading();
      const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
      calibrationRatios.push({
        ratio: Number(cal.ratio.toFixed(3)),
        verdict: poisoned ? "poisoned" : "healthy",
        counted: !poisoned,
      });
      const ms = {};
      for (const n of rotated) {
        ms[n] = wasmtimeRun(bin, files[n]).ms;
      }
      healthy += poisoned ? 0 : 1;
      for (const n of names) minMs[n] = Math.min(minMs[n], ms[n]);
      rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
    }
    takeTiny();
    return {
      checksum: outs[0],
      overheadEmptyMs: Number(overheadEmptyMs.toFixed(2)),
      overheadPerArmMs: Object.fromEntries(
        Object.entries(tinyMs).map(([k, v]) => [k, Number(v.toFixed(2))]),
      ),
      minMs: Object.fromEntries(names.map((n) => [n, Number(minMs[n].toFixed(2))])),
      workMs: Object.fromEntries(
        names.map((n) => [
          n,
          Number(Math.max(minMs[n] - tinyMs[n], 0).toFixed(3)),
        ]),
      ),
      // The wasmtime legs run per-arm pass counts (sized to clear the spawn
      // overhead), so the comparable number is the per-pass wall — the
      // ratios below are computed from these.
      perPassUs: Object.fromEntries(
        names.map((n) => {
          const reps =
            n.startsWith("gemm/") ? config.repsWt.gemm : config.repsWt[n.split("/")[0]];
          return [n, Number(((Math.max(minMs[n] - tinyMs[n], 0) * 1000) / reps).toFixed(3))];
        }),
      ),
      rounds,
      calibrationRatios,
      healthyRounds: healthy,
      attempts,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ main --

const record = {
  lane: "kernelsgemm155",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/kernelsgemm155-ab.mjs — @rho-libs/kernels' blocked register-tiled vector matmul core (gemm.matmulInto / matmulIntoF32 under the default build) against nn's hand-written F32x4 matmul walk (spelled verbatim from nn/product.rho's matmulImpl, its #[cfg(not(simd))] twin beside it as the pair law), the plain optimized triple loop (i-k-j, register accumulation, in-driver), and kernels' own SIMD-off baseline (the same gemm call compiled under features: [], which runs the #[cfg(not(simd))] scalar arm). Two engines: the V8 harness (one instance per arm held across every timed call; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a calibration ratio past the 1.8x burst bar naming the round poisoned in the record while its samples still ride the min) and wasmtime (wasmtime run <module.wasm>, per-arm pass counts sized to clear the spawn overhead, a measured empty-driver spawn wall subtracted from every wall, the same interleaved-rounds-and-calibration counting with the empty wall recorded beside the numbers). One timed run = one main() call = the fixed fill + the passes + one checksum line; the scaffolding (allocation, guard, checksum) is the same source text on every side — only the hot walk differs; the checksum reads the LAST pass's cell so the wasmtime leg's per-arm pass counts answer identical lines. Laws before timing on both engines: byte-identical checksum lines across every arm AND both builds (every arm accumulates k ascending in the exact scalar order — a divergence is a bug, not a rounding story). Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine shared with sibling lanes; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  kernelDesign: {
    tile: "4 rows x one vector of columns (4x F32x4 / F64x2 register accumulators over one shared B window load per k step)",
    lanes: "128-bit wasm v128: F32x4 for the f32 core, F64x2 for the f64 core",
    columnBlocking:
      "B is visited in column blocks sized to stay near 32 KiB (8192 f32 / 4096 f64 cells) across every row panel: tileCols = max(16, (laneRounded(32768 / elemSize) / k)); blocks run over j only — a k-block boundary would split a cell's accumulation into separately rounded partial sums and break the bit-exact law, a j-block boundary moves no arithmetic",
    tails: "m % 4 rows walk the same tile one row wide; the trailing n mod lane columns take the scalar walk per cell; k is the unit-step loop and has no tail",
    bitExactness:
      "every output cell is written once by a register accumulator that started at +0.0 and took the cell's terms in k ascending order, one IEEE multiply then one IEEE add each — the scalar walk's exact chain, so both arms answer identical bits by construction",
    source: "packages/rho-libs/kernels/src/gemm.rho (the matmulCore / matmulF32Core capability pair's comment carries the tile arithmetic)",
  },
  gates: {
    beatsNnHandArm:
      "the f32 configs' gemm/on over nn/on ratios at every shape of 16 cubed and larger (V8 min walls, wasmtime per-pass work) — every such row must answer under 1.0 to beat the hand arm; the tiny rows (1x1x1, 2x3x2, k == 1) name their wrapper-bound readings beside them (the singleton's gemm wrapper pays the whole-matrix overwrite fill the nn path skips, so its row may read above 1.0 — that is the no-regression question's honest answer, not the beats-it gate)",
    parityOrBetterVsPlain:
      "the gemm/on over plain ratios at the same 16-cubed-and-larger shapes — parity read as 1.05 (five percent of run-to-run noise) at the small shapes, under 1.0 expected at bulk",
    declaredMinimumOverSimdOff: {
      statement:
        "the vector walk answers at least 2.5x over kernels' own SIMD-off baseline (the same call under features: []) at every shape of 64^3 and larger, on both engines; the tiny rows read ~1.0x there (wrapper-bound, the arm is the same walk)",
      gate: "tools/kernelsgemm155.test.mjs holds the 64^3 f32 V8 leg of this line on the fast suite",
    },
  },
  v8: { configs: {} },
  wasmtime: { configs: {} },
};

const CHUNK = args.values.only
  ? args.values.only.split(",").map((x) => x.trim()).filter(Boolean)
  : null;
const configs = CHUNK
  ? CONFIGS.filter((c) => CHUNK.some((frag) => c.name.includes(frag)))
  : CONFIGS;
if (CHUNK) {
  record.chunk = `a foreground chunk of the full run: only ${CHUNK.join(", ")} timed here (${configs.length} of ${CONFIGS.length} configs)`;
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();
if (!wasmtimeBin) {
  console.warn("wasmtime is not on PATH — the wasmtime leg is skipped and the record says so");
  record.wasmtime.skipped = "no wasmtime binary on PATH";
}

for (const config of configs) {
  const v8 = await runV8Leg(config);
  record.v8.configs[config.name] = {
    reason: config.reason,
    checksum: v8.checksum,
    reps: config.reps,
    minMs: Object.fromEntries(Object.entries(v8.mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    rounds: v8.rounds,
    healthyRounds: v8.healthyRounds,
    attempts: v8.attempts,
    calibrationRatios: v8.calibrationRatios,
  };
  console.log(`${config.name} v8: ${JSON.stringify(v8.mins)}`);

  if (wasmtimeBin) {
    const wt = await runWasmtimeLeg(wasmtimeBin, config);
    record.wasmtime.configs[config.name] = {
      reason: config.reason,
      checksum: wt.checksum,
      repsWt: config.repsWt,
      overheadEmptyMs: wt.overheadEmptyMs,
      overheadPerArmMs: wt.overheadPerArmMs,
      minMs: wt.minMs,
      workMs: wt.workMs,
      perPassUs: wt.perPassUs,
      rounds: wt.rounds,
      healthyRounds: wt.healthyRounds,
      attempts: wt.attempts,
      calibrationRatios: wt.calibrationRatios,
    };
    console.log(`${config.name} wasmtime: ${JSON.stringify(wt.workMs)}`);
  }
}

// The three-way ratios, computed from the work-only walls on wasmtime and
// the raw min walls on V8 (allocation is common-mode scaffolding there).
for (const config of configs) {
  const v8c = record.v8.configs[config.name];
  const ratios = {};
  if (config.nn) {
    ratios["gemm over nn (default build, v8)"] = Number(
      (v8c.minMs["gemm/on"] / v8c.minMs["nn/on"]).toFixed(4),
    );
    ratios["gemm over plain (default build, v8)"] = Number(
      (v8c.minMs["gemm/on"] / v8c.minMs["plain/on"]).toFixed(4),
    );
    ratios["gemm over simdOff (v8)"] = Number(
      (v8c.minMs["gemm/on"] / v8c.minMs["gemm/off"]).toFixed(4),
    );
    ratios["plain over nn scalar twin (pair build, v8)"] = Number(
      (v8c.minMs["plain/off"] / v8c.minMs["nn/off"]).toFixed(4),
    );
  } else {
    ratios["gemm over plain (default build, v8)"] = Number(
      (v8c.minMs["gemm/on"] / v8c.minMs["plain/on"]).toFixed(4),
    );
    ratios["gemm over simdOff (v8)"] = Number(
      (v8c.minMs["gemm/on"] / v8c.minMs["gemm/off"]).toFixed(4),
    );
  }
  v8c.ratios = ratios;
  if (wasmtimeBin) {
    const wtc = record.wasmtime.configs[config.name];
    const wr = {};
    const w = (arm) => wtc.perPassUs[arm];
    if (config.nn) {
      wr["gemm over nn (default build, wasmtime)"] = Number((w("gemm/on") / w("nn/on")).toFixed(4));
      wr["gemm over plain (default build, wasmtime)"] = Number(
        (w("gemm/on") / w("plain/on")).toFixed(4),
      );
      wr["gemm over simdOff (wasmtime)"] = Number((w("gemm/on") / w("gemm/off")).toFixed(4));
    } else {
      wr["gemm over plain (default build, wasmtime)"] = Number(
        (w("gemm/on") / w("plain/on")).toFixed(4),
      );
      wr["gemm over simdOff (wasmtime)"] = Number((w("gemm/on") / w("gemm/off")).toFixed(4));
    }
    wtc.ratios = wr;
  }
}

const outPath = join(args.values.outDir, "kernelsgemm155.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
