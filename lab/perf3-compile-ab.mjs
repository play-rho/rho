#!/usr/bin/env node
/**
 * The perf3 round's compile-side A/B, interleaved, one process — the
 * lab/lexparse-ab.mjs pattern (scaling-kernel's technique) applied to the
 * whole-pipeline compile legs the perf3 profile sweep named. Arms:
 * each --ref materializes a worktree at that commit (the shared object
 * store answers; node_modules is symlinked; the repo's own tsc builds the
 * compiler package there) and each --dist takes an already-built tree.
 * Every arm loads its own module graph (`import(url#tag)`), so both arms
 * run inside one heap and one machine window.
 *
 * Workloads (all whole-pipeline `compile()` legs, the shipped API the CLI
 * calls):
 *   kernel-json   lab/kernels/json.rho — the std/json parse kernel;
 *   kernels-conv  tests/kernels/conv.test.rho — the wide-generic conv stack
 *                 over @rho-libs/kernels;
 *   imgkit        showcase/imgkit/main.rho — the heaviest multi-module
 *                 showcase;
 *   nn-train      examples/nn-train.rho — deep-inline numerics;
 *   arc-dial      examples/arc-dial.rho — the graphics-library pull
 *                 (~34k lines of dependency source across many modules).
 *
 * Every leg compiles to a wasm hash recorded per arm; the harness asserts
 * the arms' hashes agree (the byte-identity witness for a memoization-only
 * cure) and names any disagreement in the verdict.
 *
 * Gate (the calibration-anchored law): every arm's own calibration kernel
 * must read healthy or the whole window is poisoned. Bursty churn cancels
 * in the interleaved mins: each round alternates the arm order, every round
 * runs all arms.
 *
 * Output: the JSON verdict on stdout (arm -> per-leg round walls, mins,
 * ratios, wasm hashes) — the record lab/results/perf3-*.json cites.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import os from "node:os";
import { dirname, join, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const KERNELS_DIR = join(ROOT, "lab", "kernels");
const TESTS_KERNELS_DIR = join(ROOT, "tests", "kernels");
const SHOWCASE_DIR = join(ROOT, "showcase");
const EXAMPLES_DIR = join(ROOT, "examples");

// ---------------------------------------------------------------------------
// Ref materialization (scaling-kernel's technique)
// ---------------------------------------------------------------------------

function git(args, cwd = ROOT) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function materialize(ref, dir) {
  const resolved = git(["rev-parse", "--short", ref]);
  git(["worktree", "add", "--detach", dir, resolved]);
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  execFileSync(process.execPath, [TSC, "-b", join(dir, "packages", "compiler")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return resolved;
}

// ---------------------------------------------------------------------------
// One arm's workloads over its own module graph
// ---------------------------------------------------------------------------

async function loadArm(distDir, tag) {
  const compiler = await import(`${pathToFileURL(join(distDir, "src", "index.js")).href}#${tag}`);
  const calibration = await import(`${pathToFileURL(join(distDir, "src", "calibration.js")).href}#${tag}`);
  return { compiler, calibration };
}

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** The five legs: source + the compileProject options each arm's compiler
 * runs under. The resolver and the dependency table are harness-side and
 * identical for every arm; only the compiler module graphs differ. */
const LEGS = {
  "kernel-json": () => ({
    source: read("lab/kernels/json.rho"),
    opts: { path: join(KERNELS_DIR, "json.rho"), resolve: diskResolver(), scopes: [{ dir: KERNELS_DIR, dependencies: repoDependencyTable() }] },
  }),
  "kernels-conv": () => ({
    source: read("tests/kernels/conv.test.rho"),
    opts: { path: join(TESTS_KERNELS_DIR, "conv.test.rho"), resolve: diskResolver(), scopes: [{ dir: TESTS_KERNELS_DIR, dependencies: repoDependencyTable() }] },
  }),
  imgkit: () => ({
    source: read("showcase/imgkit/main.rho"),
    opts: { path: join(SHOWCASE_DIR, "imgkit/main.rho"), resolve: diskResolver(), scopes: [{ dir: join(SHOWCASE_DIR, "imgkit"), dependencies: repoDependencyTable() }] },
  }),
  "nn-train": () => ({
    source: read("examples/nn-train.rho"),
    opts: { path: join(EXAMPLES_DIR, "nn-train.rho"), resolve: diskResolver(), scopes: [{ dir: EXAMPLES_DIR, dependencies: repoDependencyTable() }] },
  }),
  "arc-dial": () => ({
    source: read("examples/arc-dial.rho"),
    opts: { path: join(EXAMPLES_DIR, "arc-dial.rho"), resolve: diskResolver(), scopes: [{ dir: EXAMPLES_DIR, dependencies: repoDependencyTable() }] },
  }),
  // The hoister's own win class: a synthetic module of async fns whose
  // block arms carry await statements inside if/block value expressions —
  // the shape the hoister lifts. Every compile pays collectNames's
  // reflective walk over the whole AST (per module) and the hoister
  // rewrites every body. The kernel legs above carry no async fn at all.
  "async-hoist": (() => {
    let src = "";
    for (let i = 0; i < 80; i++) {
      src += `async fn step${i}(a: i32, b: i32) -> i32 {
  let x = if a > b { await inner(a, b); a + ${i} } else { b - a };
  let y = if x > 0 { let t = await inner(x, a); t * 2 } else { await inner(b, x); x };
  let z = if y < x { y } else { let u = await inner(y, x); u - y };
  return x + y + z;
}
`;
    }
    src += `async fn inner(a: i32, b: i32) -> i32 { return a + b; }
fn main() -> i32 {
  let mut t = 0;
  for i in 0..40 { t += i; }
  step0(t, 1);
  step1(t, 2);
  step2(t, 3);
  return 0;
}
`;
    return () => ({ source: src, opts: {} });
  })(),
};

function legRunner(compiler) {
  const legs = {};
  for (const [name, build] of Object.entries(LEGS)) {
    const { source, opts } = build();
    legs[name] = () => {
      const r = compiler.compile(source, opts);
      if (!r.ok || !r.wasm) {
        throw new Error(`${name} failed to compile: ${r.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ")}`);
      }
      return r.wasm;
    };
  }
  return legs;
}

function churnReading(run, reps = 5) {
  const reads = [];
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    run();
    reads.push(performance.now() - t0);
  }
  const sorted = [...reads].sort((a, b) => a - b);
  return { min: sorted[0], median: sorted[reps >> 1], reads };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { refs: [], dists: [], rounds: 12, reps: 1, out: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ref") args.refs.push(argv[++i]);
    else if (a === "--dist") args.dists.push(argv[++i]);
    else if (a === "--rounds") args.rounds = Number(argv[++i]);
    else if (a === "--reps") args.reps = Number(argv[++i]);
    else if (a === "--out") args.out = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (args.refs.length + args.dists.length < 2) {
    throw new Error("need two arms: --ref <commit> --dist <dir> (or two --ref commits)");
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

const builds = [];
let tempDir;
for (const ref of args.refs) {
  if (tempDir === undefined) tempDir = mkdtempSync(join(tmpdir(), "rho-perf3-ab-builds-"));
  const dir = join(tempDir, builds.length.toString());
  const resolved = materialize(ref, dir);
  builds.push({ label: `ref:${resolved}`, distDir: join(dir, "packages", "compiler", "dist") });
}
for (const dist of args.dists) {
  if (!existsSync(join(dist, "src", "index.js"))) {
    throw new Error(`${dist} does not carry a built compiler (dist/src/index.js missing)`);
  }
  builds.push({ label: `dist:${dist}`, distDir: dist });
}

for (const [i, b] of builds.entries()) {
  b.modules = await loadArm(b.distDir, b.label);
  b.legs = legRunner(b.modules.compiler);
}

const verdict = {
  method: {
    harness: "lab/perf3-compile-ab.mjs (kept; this block is its own output)",
    legs: "kernel-json = lab/kernels/json.rho; kernels-conv = tests/kernels/conv.test.rho; imgkit = showcase/imgkit/main.rho; nn-train = examples/nn-train.rho; arc-dial = examples/arc-dial.rho — every leg the whole-pipeline compile() the CLI calls, one warm-up per leg per arm before the timed rounds",
    interleaving:
      "all arms in one process (import(url#tag) per build), every round runs every leg of every arm, the arm order alternates per round; the min over the recorded round walls is the quiet-gap estimator under sibling jobs' bursty churn; ratio = first arm's min / last arm's min, above 1.0 = the last arm (the cure build) faster",
    countingBasis:
      "minMs and p27Ms over the recorded roundsMs; the verdict rests on each arm's calibration kernel (uniform inflation poisons every ratio; bursty churn cancels in interleaved mins)",
    bytes:
      "each arm compiles every leg once before the timed rounds and the wasm sha256 is recorded; the arms' hashes must agree — a memoization-only cure's byte-identity witness, any disagreement names itself in bytesAgree",
  },
  legs: Object.keys(LEGS),
  rounds: args.rounds,
  repsPerRound: args.reps,
  cores: os.availableParallelism(),
  loadavg1mStart: os.loadavg()[0],
  builds: [],
};

// Warm-up pass + the byte-identity witness, per arm.
verdict.bytesAgree = true;
const hashes = builds.map(() => ({}));
for (const leg of verdict.legs) {
  let first = undefined;
  for (const [i, b] of builds.entries()) {
    const wasm = b.legs[leg]();
    const h = createHash("sha256").update(wasm).digest("hex");
    hashes[i][leg] = h;
    if (first === undefined) first = h;
    else if (h !== first) verdict.bytesAgree = false;
  }
}
verdict.wasmHashes = Object.fromEntries(
  verdict.legs.map((leg) => [leg, Object.fromEntries(builds.map((b, i) => [b.label, hashes[i][leg]]))]),
);

// Gate: calibration first, per arm.
for (const b of builds) {
  b.calibrationBefore = b.modules.calibration.calibrationReading();
}

// One churn probe per leg per arm (the window's load reading).
for (const b of builds) {
  b.probe = {};
  for (const leg of verdict.legs) {
    b.probe[leg] = churnReading(b.legs[leg], 3);
  }
}

// The timed legs: the arm order alternates per round (a fixed order would
// tax the same arm every round — scaling-kernel's measured live note).
const times = builds.map(() => ({}));
for (const b of builds) for (const leg of verdict.legs) times[builds.indexOf(b)][leg] = [];
for (let round = 0; round < args.rounds; round++) {
  const order = round % 2 === 0 ? builds.map((_, i) => i) : builds.map((_, i) => builds.length - 1 - i);
  for (const leg of verdict.legs) {
    for (const i of order) {
      for (let rep = 0; rep < args.reps; rep++) {
        const t0 = performance.now();
        builds[i].legs[leg]();
        times[i][leg].push(performance.now() - t0);
      }
    }
  }
}
const calibAfter = builds[0].modules.calibration.calibrationReading();
verdict.loadavg1mEnd = os.loadavg()[0];

for (const [i, b] of builds.entries()) {
  const entry = {
    label: b.label,
    calibrationBefore: b.calibrationBefore,
    calibrationAfter: calibAfter,
    calibrationLoaded: b.calibrationBefore.verdict === "loaded" || calibAfter.verdict === "loaded",
    legs: {},
  };
  for (const leg of verdict.legs) {
    const sorted = [...times[i][leg]].sort((a, b2) => a - b2);
    const min = sorted[0];
    const p27 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.27))];
    entry.legs[leg] = {
      roundsMs: times[i][leg].map((v) => Math.round(v * 10) / 10),
      minMs: Math.round(min * 100) / 100,
      p27Ms: Math.round(p27 * 100) / 100,
      probeMinMs: Math.round(b.probe[leg].min * 100) / 100,
    };
  }
  verdict.builds.push(entry);
}

// The A/B verdict: first arm's min over last arm's min, per leg (above 1.0
// = the cure build faster). The window's validity rests on the calibration
// kernel; the byte-identity witness gates separately.
const base = verdict.builds[0];
const last = verdict.builds[verdict.builds.length - 1];
verdict.calibrationHealthy = !base.calibrationLoaded && !last.calibrationLoaded;
verdict.valid = verdict.calibrationHealthy && verdict.bytesAgree;
verdict.ratios = {};
for (const leg of verdict.legs) {
  verdict.ratios[leg] = {
    min: Math.round((base.legs[leg].minMs / last.legs[leg].minMs) * 1000) / 1000,
    p27: Math.round((base.legs[leg].p27Ms / last.legs[leg].p27Ms) * 1000) / 1000,
    valid: verdict.calibrationHealthy,
  };
}

if (tempDir !== undefined) {
  for (const b of builds) {
    if (b.label.startsWith("ref:")) {
      const dir = b.distDir.split("/packages/compiler")[0];
      execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: ROOT });
    }
  }
}

if (args.out !== undefined) {
  mkdirSync(dirname(pathResolve(args.out)), { recursive: true });
  writeFileSync(args.out, JSON.stringify(verdict, null, 2));
  console.error(`wrote ${args.out}`);
}
console.log(JSON.stringify(verdict, null, 2));
