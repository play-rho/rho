#!/usr/bin/env node
/**
 * The kernels generic-surface perfrev A/B (lab/results/kernels170-perfrev.json)
 * — the perfrev lane's measured record for the two hot-loop lever candidates
 * surveyed in the generic numeric stack:
 *
 *   1. LANDED — matmul.mmTileT: the transpose-flag branch rode every load
 *      (mmOff's `if trans == 1` per access); the lever folds the flags into
 *      two strides per operand before the walks, so the p walk is pure
 *      address arithmetic. Answers are the same integers by construction.
 *      Measured ~1x on V8 (TurboFan folds and hoists the branch) and
 *      ~1.2x on wasmtime (Cranelift does not).
 *   2. ATTEMPTED, REVERTED — reduce's blocked lane schedule: `if lanes == 4`
 *      keeps a compare-plus-branch in every lane iteration in the emitted
 *      IR (a local-bound associated const does not fold in an `if`; the
 *      `match T.Compute.LANES` spelling folds to one arm per instantiation,
 *      the dispatch law). Measured ~1x on BOTH engines — TurboFan and
 *      Cranelift fold the constant compare — so the source churn was
 *      reverted per the no-churn law; the sum configs carry that
 *      measurement with the baseline spelling on both arms.
 *
 * The harness is the retired matmul churn harness's two-checkout pattern
 * (that script is not kept — it imported the deleted dense faces):
 * --baseline
 * names the pre-change checkout; each arm compiles the SAME driver through
 * its own repo-relative resolver and its own compiler dist, in one Node
 * process, interleaved per round so both arms sample the same load window.
 * The two dists must be built from the same commit (the harness asserts
 * nothing about that; the record names both checkouts and their commits).
 *
 * Arms per config:
 *   - `pre`  / `post` — the kernels call under the two checkouts;
 *   - `naive` — the no-library alternative for the same computation
 *     (an unguarded in-driver loop), compiled once (its source names no
 *     kernels module, so both checkouts see the same bytes). The naive
 *     spellings ride the SAME accumulation order as the kernel they face
 *     (gemm: p-ascending chains per cell; sum: the strict left-to-right
 *     `sumSequential` twin), so the checksum line is byte-identical
 *     across every arm — the determinism law holds, a divergence is a bug.
 *
 * One instance PER ARM held across the timed calls (a fresh instance per
 * run measures Liftoff alone); 3 warm-ups, then min-of-5 interleaved
 * rounds (order rotated per round) with one calibrationReading() between
 * rounds; a round past the 1.8 burst bar is recorded but never counted.
 * The machine carries sibling lanes — only within-record ratios are
 * claims, every absolute wall is provisional under its load.
 *
 * An IR leg records, per arm, the instruction-kind census of the audited
 * cores (reduce.sum__f64, matmul.mmTileT__f64): the lever's evidence is
 * the disappeared `if` counts in the hot loops.
 *
 * Usage: node lab/kernels170-perfrev-ab.mjs --baseline <dir> [--rounds 5]
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    baseline: { type: "string" },
    rounds: { type: "string", default: "5" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
  },
});

if (!args.values.baseline) {
  console.error("usage: node lab/kernels170-perfrev-ab.mjs --baseline <pre-change checkout dir> [--rounds 5]");
  process.exit(2);
}
const BASELINE = resolve(args.values.baseline);

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const CALIBRATION_BURST_FACTOR = 1.8;

function gitHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const loadStart = osMod.loadavg();

const postCompiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver: postResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable: postDeps } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const preCompiler = await import(
  pathToFileURL(join(BASELINE, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver: preResolver } = await import(
  pathToFileURL(join(BASELINE, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable: preDeps } = await import(
  pathToFileURL(join(BASELINE, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

// The drivers. `__E__`-spliced knobs: element, zero literal, dims, reps.
// The kernels arms import the package units; the naive arms re-spell the
// same computation with no library, in the SAME accumulation order the
// kernel answers, so one checksum line fits every arm.
function gemmDriver(elem, zero, dim, reps) {
  return `import "kernels/matmul";

fn main() -> i32 {
  let n = ${dim};
  let mut a: Array[${elem}] = Array.new(n * n, ${zero});
  let mut b: Array[${elem}] = Array.new(n * n, ${zero});
  let o: Array[${elem}] = Array.new(n * n, ${zero});
  let mut seed = 1234;
  let mut i = 0;
  while i < n * n {
    seed = seed * 1664525 + 1013904223;
    a[i] = ((seed >> 9 & 1023) - 512) as ${elem} / 64.0;
    b[i] = ((seed >> 13 & 1023) - 512) as ${elem} / 64.0;
    i += 1;
  }
  let asl = a[0..n * n];
  let bsl = b[0..n * n];
  let osl = o[0..n * n];
  let mut checksum = ${zero};
  let mut r = 0;
  while r < ${reps} {
    match matmul.gemmInto[${elem}](osl, asl, bsl, n, n, n, n, n, n, 0, 0) {
      Ok(_) => {
        checksum = checksum + osl.getUnchecked(r % (n * n));
      },
      Err(_) => return 1,
    }
    r += 1;
  }
  println("gemm ${elem} n=${dim} ck=\${checksum}");
  0
}
`;
}

function gemmNaiveDriver(elem, zero, dim, reps) {
  return `fn main() -> i32 {
  let n = ${dim};
  let mut a: Array[${elem}] = Array.new(n * n, ${zero});
  let mut b: Array[${elem}] = Array.new(n * n, ${zero});
  let mut seed = 1234;
  let mut i = 0;
  while i < n * n {
    seed = seed * 1664525 + 1013904223;
    a[i] = ((seed >> 9 & 1023) - 512) as ${elem} / 64.0;
    b[i] = ((seed >> 13 & 1023) - 512) as ${elem} / 64.0;
    i += 1;
  }
  let mut out: Array[${elem}] = Array.new(n * n, ${zero});
  let mut checksum = ${zero};
  let mut r = 0;
  while r < ${reps} {
    let mut ii = 0;
    while ii < n {
      let mut jj = 0;
      while jj < n {
        let mut acc: ${elem} = ${zero};
        let mut p = 0;
        while p < n {
          acc = acc + a[ii * n + p] * b[p * n + jj];
          p += 1;
        }
        out[ii * n + jj] = acc;
        jj += 1;
      }
      ii += 1;
    }
    checksum = checksum + out[r % (n * n)];
    r += 1;
  }
  println("gemm ${elem} n=${dim} ck=\${checksum}");
  0
}
`;
}

function sumDriver(elem, zero, cells, reps, fill) {
  return `import "kernels/reduce";

fn main() -> i32 {
  let n = ${cells};
  let mut a: Array[${elem}] = Array.new(n, ${zero});
  let mut seed = 1234;
  let mut i = 0;
  while i < n {
    seed = seed * 1664525 + 1013904223;
    a[i] = ${fill};
    i += 1;
  }
  let asl = a[0..n];
  let mut checksum = ${zero};
  let mut r = 0;
  while r < ${reps} {
    match reduce.sum[${elem}](asl) {
      Ok(v) => { checksum = checksum + v; },
      Err(_) => return 1,
    }
    r += 1;
  }
  println("sum ${elem} ck=\${checksum}");
  0
}
`;
}

function sumSequentialDriver(elem, zero, cells, reps, fill) {
  return `import "kernels/reduce";

fn main() -> i32 {
  let n = ${cells};
  let mut a: Array[${elem}] = Array.new(n, ${zero});
  let mut seed = 1234;
  let mut i = 0;
  while i < n {
    seed = seed * 1664525 + 1013904223;
    a[i] = ${fill};
    i += 1;
  }
  let asl = a[0..n];
  let mut checksum = ${zero};
  let mut r = 0;
  while r < ${reps} {
    match reduce.sumSequential[${elem}](asl) {
      Ok(v) => { checksum = checksum + v; },
      Err(_) => return 1,
    }
    r += 1;
  }
  println("sum ${elem} ck=\${checksum}");
  0
}
`;
}

function sumNaiveDriver(elem, zero, cells, reps, fill) {
  return `fn main() -> i32 {
  let n = ${cells};
  let mut a: Array[${elem}] = Array.new(n, ${zero});
  let mut seed = 1234;
  let mut i = 0;
  while i < n {
    seed = seed * 1664525 + 1013904223;
    a[i] = ${fill};
    i += 1;
  }
  let mut checksum = ${zero};
  let mut r = 0;
  while r < ${reps} {
    let mut acc: ${elem} = ${zero};
    let mut i = 0;
    while i < n {
      acc = acc + a[i];
      i += 1;
    }
    checksum = checksum + acc;
    r += 1;
  }
  println("sum ${elem} ck=\${checksum}");
  0
}
`;
}

// The fill spellings: the float rows divide the LCG word down into
// [-8, 8); the integer twin fills small raw integers so its i64-bound
// checksum cannot wrap.
const FILL_F64 = "((seed >> 9 & 1023) - 512) as f64 / 64.0";
const FILL_F32 = "((seed >> 9 & 1023) - 512) as f32 / 64.0";
const FILL_I32 = "((seed >> 9 & 15) - 8) as i32";

const CONFIGS = [
  {
    name: "gemm-f64-48",
    reason: "the tile lever's shape: 48x48 f64, four-column block, the mmOff branch rode every p iteration before the lever",
    driver: gemmDriver("f64", "0.0", 48, 400),
    naive: gemmNaiveDriver("f64", "0.0", 48, 400),
  },
  {
    name: "gemm-f32-48",
    reason: "the f32 twin of the tile lever's shape",
    driver: gemmDriver("f32", "0.0", 48, 400),
    naive: gemmNaiveDriver("f32", "0.0", 48, 400),
  },
  {
    name: "gemm-f64-96",
    reason: "the larger tile shape: 96x96 f64, the p walk longer",
    driver: gemmDriver("f64", "0.0", 96, 60),
    naive: gemmNaiveDriver("f64", "0.0", 96, 60),
  },
  {
    name: "sum-f64-1m",
    reason: "the blocked-lane schedule lever's shape: 1M f64 cells, the `if lanes == 4` branch rode every two-cell iteration before the lever",
    fill: FILL_F64,
    driver: sumDriver("f64", "0.0", 1 << 20, 8, FILL_F64),
    naive: sumNaiveDriver("f64", "0.0", 1 << 20, 8, FILL_F64),
    naiveFace: "sumSequential",
    naiveFaceDriver: sumSequentialDriver("f64", "0.0", 1 << 20, 8, FILL_F64),
  },
  {
    name: "sum-f32-1m",
    reason: "the four-lane twin: 1M f32 cells, the branch rode every four-cell iteration",
    fill: FILL_F32,
    driver: sumDriver("f32", "0.0", 1 << 20, 8, FILL_F32),
    naive: sumNaiveDriver("f32", "0.0", 1 << 20, 8, FILL_F32),
    naiveFace: "sumSequential",
    naiveFaceDriver: sumSequentialDriver("f32", "0.0", 1 << 20, 8, FILL_F32),
  },
  {
    name: "sum-i32-1m",
    reason: "the integer twin: 1M i32 cells widening into the i64 accumulator",
    fill: FILL_I32,
    driver: sumDriver("i32", "0", 1 << 20, 8, FILL_I32),
    naive: sumNaiveDriver("i32", "0", 1 << 20, 8, FILL_I32),
    naiveFace: "sumSequential",
    naiveFaceDriver: sumSequentialDriver("i32", "0", 1 << 20, 8, FILL_I32),
  },
];

async function compileArm(compiler, resolver, deps, source, name, dir) {
  const project = compiler.compileProject(source, {
    path: `/${dir}/${name}.rho`,
    scopes: [{ dir: `/${dir}`, dependencies: deps() }],
    resolve: resolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project;
}

async function instantiateArm(compiler, project) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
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

// The IR evidence: the instruction-kind census of one audited core.
function irCensus(project, fnName) {
  const ir = project.ir ?? project.result.ir;
  const fn = ir.funcs.find((f) => f.name === fnName);
  if (fn === undefined) return { missing: true };
  const kinds = {};
  const walk = (instrs) => {
    for (const ins of instrs) {
      kinds[ins.k] = (kinds[ins.k] ?? 0) + 1;
      if (ins.k === "if") { walk(ins.then); walk(ins.else); }
      else if (ins.k === "while") { walk(ins.condInstrs); walk(ins.body); }
      else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  walk(fn.body);
  return kinds;
}

// The wasmtime leg: the same two arms through the external engine (its
// CLI spawn rides every timed run, both arms equally). A round is one
// spawn per arm, alternating; min-of-5 after one warm spawn per arm.
function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim().length > 0 ? "wasmtime" : null;
}

function runWasmtime(wasmtime, path) {
  const t0 = performance.now();
  const proc = spawnSync(wasmtime, ["-W", "unknown-imports-trap", "--invoke", "main", path], {
    encoding: "utf8",
  });
  const ms = performance.now() - t0;
  if (proc.status !== 0) {
    throw new Error(
      `wasmtime ${path} exited ${proc.status} signal ${proc.signal} error ${proc.error}: ${(proc.stderr ?? "").trim()} stdout=${(proc.stdout ?? "").slice(0, 200)}`,
    );
  }
  return ms;
}

const wasmtime = detectWasmtime();

const record = {
  item: "perfrev-kernels170",
  levers: [
    "LANDED — matmul.mmTileT: the transpose flags folded into two strides per operand before the walks (mmOff's `if trans == 1` branch left the p walk; the offsets are the same integers by construction). Measured: ~1x on V8 (TurboFan folds and hoists the flag branch) and ~1.2x on wasmtime (Cranelift does not), per config below.",
    "ATTEMPTED, REVERTED — reduce's blocked lane schedule: the slot updates and the block close re-spelled as `match T.Compute.LANES` (the dispatch law's folded form) instead of `if lanes == 4`, which keeps a compare-plus-branch in every lane iteration in the emitted IR. Measured ~1x on BOTH engines (TurboFan and Cranelift fold the constant compare), so the source churn was reverted per the no-churn law; the sum configs below carry that measurement, their post arm answering with the reverted baseline spelling.",
  ],
  date: new Date().toISOString().slice(0, 10),
  checkouts: {
    pre: { dir: BASELINE, head: gitHead(BASELINE) },
    post: { dir: REPO, head: gitHead(REPO) },
  },
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  wasmtime: wasmtime === null ? "absent (the wasmtime leg skipped)" : `${wasmtime} ${execFileSync(wasmtime, ["--version"], { encoding: "utf8" }).trim()}`,
  method:
    "lab/kernels170-perfrev-ab.mjs — two checkouts of the same workspace compiled side by side in one Node process (--baseline names the pre-change checkout; each arm compiles and links its own kernels package through its own repo-relative resolver; the naive arms name no kernels module and compile once). One timed run = one main() call = the fixed fill + reps passes + one checksum line, spelled identically in every arm; the determinism law holds first (byte-identical checksum lines — both levers move code shape, never arithmetic order). One instance per arm held across the timed calls; 3 warm-ups, then min-of-5 interleaved rounds (order rotated per round) with one calibrationReading() between rounds; a round past the 1.8 burst bar is recorded but never counted. The machine carries sibling lanes: only within-record ratios are claims, every absolute wall provisional under its load. The IR leg records the instruction-kind census of reduce.sum__f64 and matmul.mmTileT__f64 per arm — the levers' evidence is the disappeared `if` counts in the hot loops. When wasmtime is on PATH, a second leg re-runs the pre/post arms through the external engine (one CLI spawn per timed run, alternating, min-of-5 after a warm spawn per arm) so a lever that only an optimizing tier folds on V8 still reads on the engine that executes it.",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working machine; the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  configs: {},
};

for (const config of CONFIGS) {
  const preProject = await compileArm(preCompiler, preResolver, preDeps, config.driver, `${config.name}-pre`, "perfrev-pre");
  const postProject = await compileArm(postCompiler, postResolver, postDeps, config.driver, `${config.name}-post`, "perfrev-post");
  const naiveProject = await compileArm(postCompiler, postResolver, postDeps, config.naive, `${config.name}-naive`, "perfrev-naive");
  const arms = {
    pre: await instantiateArm(preCompiler, preProject),
    post: await instantiateArm(postCompiler, postProject),
    naive: await instantiateArm(postCompiler, naiveProject),
  };
  let naiveFaceArm = null;
  if (config.naiveFaceDriver) {
    const faceProject = await compileArm(postCompiler, postResolver, postDeps, config.naiveFaceDriver, `${config.name}-seq`, "perfrev-seq");
    naiveFaceArm = await instantiateArm(postCompiler, faceProject);
  }

  // The determinism law first: byte-identical checksum lines.
  const names = Object.keys(arms);
  for (const n of names) arms[n].run();
  const outs = names.map((n) => arms[n].lastLine());
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outs)} (a divergence is a bug, not a rounding story)`,
    );
  }
  if (naiveFaceArm) {
    naiveFaceArm.run();
    const faceOut = naiveFaceArm.lastLine();
    if (faceOut !== outs[0]) {
      throw new Error(
        `${config.name}: the naive face (${config.naiveFace}) disagrees with the kernel — ${JSON.stringify([outs[0], faceOut])}`,
      );
    }
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const mins = { pre: Infinity, post: Infinity, naive: Infinity };
  const roundMs = [];
  const calibrations = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
    const times = {};
    for (const n of order) times[n] = arms[n].run();
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    roundMs.push({ times, cal: Number(cal.ratio.toFixed(2)), poisoned });
    calibrations.push({ ratio: Number(cal.ratio.toFixed(2)), verdict: cal.verdict, counted: !poisoned });
    if (poisoned) continue;
    healthy += 1;
    for (const n of order) {
      if (times[n] < mins[n]) mins[n] = times[n];
    }
  }
  if (healthy < ROUNDS) {
    record.burstNote = `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds survived the burst guard in ${attempts} attempts — its mins ride the healthy rounds alone`;
  }
  const ratio = Number((mins.pre / mins.post).toFixed(2));
  const naiveRatio = Number((mins.naive / mins.post).toFixed(2));

  for (const [name, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) {
      throw new Error(`${config.name}/${name}: leaked ${live} live objects`);
    }
  }

  record.configs[config.name] = {
    reason: config.reason,
    checksum: outs[0].trim(),
    minMs: {
      pre: Number(mins.pre.toFixed(2)),
      post: Number(mins.post.toFixed(2)),
      naive: Number(mins.naive.toFixed(2)),
    },
    leverRatio: ratio,
    naiveVsPostRatio: naiveRatio,
    ...(config.naiveFace ? { naiveFace: config.naiveFace, naiveFaceChecksumAgrees: true } : {}),
    rounds: roundMs.map((r) => ({
      ms: Object.fromEntries(Object.entries(r.times).map(([k, v]) => [k, Number(v.toFixed(2))])),
      cal: r.cal,
      counted: !r.poisoned,
    })),
    healthyRounds: healthy,
    attempts,
    calibrationRatios: calibrations,
    irCensus: {
      "reduce.sum__f64": { pre: irCensus(preProject, "reduce.sum__f64"), post: irCensus(postProject, "reduce.sum__f64") },
      "matmul.mmTileT__f64": { pre: irCensus(preProject, "matmul.mmTileT__f64"), post: irCensus(postProject, "matmul.mmTileT__f64") },
    },
  };

  // The wasmtime leg: the same two arms through the external engine, its
  // CLI spawn riding every timed run on both sides equally.
  if (wasmtime !== null) {
    const wtDir = mkdtempSync(join(tmpdir(), "perfrev-wt-"));
    try {
      const preWasm = join(wtDir, `${config.name}-pre.wasm`);
      const postWasm = join(wtDir, `${config.name}-post.wasm`);
      writeFileSync(preWasm, preProject.result.wasm);
      writeFileSync(postWasm, postProject.result.wasm);
      runWasmtime(wasmtime, preWasm);
      runWasmtime(wasmtime, postWasm);
      const wtMins = { pre: Infinity, post: Infinity };
      for (let r = 0; r < 5; r++) {
        const a = runWasmtime(wasmtime, preWasm);
        const b = runWasmtime(wasmtime, postWasm);
        if (a < wtMins.pre) wtMins.pre = a;
        if (b < wtMins.post) wtMins.post = b;
      }
      const wtRatio = Number((wtMins.pre / wtMins.post).toFixed(2));
      record.configs[config.name].wasmtimeMinMs = {
        pre: Number(wtMins.pre.toFixed(1)),
        post: Number(wtMins.post.toFixed(1)),
      };
      record.configs[config.name].wasmtimeLeverRatio = wtRatio;
      console.log(
        `  ${config.name} [wasmtime]: pre ${wtMins.pre.toFixed(0)}ms post ${wtMins.post.toFixed(0)}ms (${wtRatio}x)`,
      );
    } finally {
      rmSync(wtDir, { recursive: true, force: true });
    }
  }
  console.log(
    `${config.name}: pre ${mins.pre.toFixed(1)}ms post ${mins.post.toFixed(1)}ms (${ratio}x) naive ${mins.naive.toFixed(1)}ms (naive/post ${naiveRatio}x) | cal ${calibrations.map((c) => c.ratio).join("/")}`,
  );
}

const loadEnd = osMod.loadavg();
record.loadAverageAtEnd = loadEnd.map((v) => v.toFixed(2)).join(" ");

const outPath = join(args.values.outDir, "kernels170-perfrev.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
