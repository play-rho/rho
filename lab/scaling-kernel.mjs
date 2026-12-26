/**
 * The compile-scaling cadence kernel, as a command — the measurement leg
 * behind test/scaling.test.ts's `manyInstances(8000)` ceiling pin (the
 * ~24k-instance compile whose flat 5,000ms ceiling red on CI at 5,693ms
 * with every clock guard green).
 *
 * What it does, per build:
 *  - materializes one or two refs (git worktree + the repo's tsc, the
 *    pipeline-identity.mjs technique) or takes an already-built dist dir;
 *  - runs the pin's own gate in-process: the calibration kernel
 *    (src/calibration.ts, read from THAT build's dist), the churn probe
 *    over the pin's probe workload (wideStruct(4000)), the compile anchor
 *    check (30ms quiet anchor x 3);
 *  - then times ROUNDS alternating reps of the 24k-instance compile per
 *    build — interleaved when two builds are given, so one load spike hits
 *    both and the mins compare inside one machine window;
 *  - prints one JSON verdict with every reading and the calibration
 *    ratios; the window is valid only when calibration reads healthy
 *    (ratio <= 2.5, the pin's own boundary) and the anchor is not
 *    inflated; `--strict` narrows the validity bar to ratio <= 1.3 for
 *    A/B comparisons that need a near-quiet clock.
 *
 * Usage:
 *   node lab/scaling-kernel.mjs --dist packages/compiler/dist
 *   node lab/scaling-kernel.mjs --ref master
 *   node lab/scaling-kernel.mjs --ref 3eeb76d6e --ref master [--rounds 3] [--strict]
 *   node lab/scaling-kernel.mjs --keep            # keep materialized worktrees
 *
 * Exit 0 = a valid window, numbers comparable. Exit 3 = the window was
 * invalid (calibration loaded / anchor inflated) — re-run in a quieter
 * one; the JSON still carries the readings for the record.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import os from "node:os";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");

// ---------------------------------------------------------------------------
// The pin's own workloads, verbatim from packages/compiler/test/scaling.test.ts
// ---------------------------------------------------------------------------

/** The gate probe's workload: wideStruct(4000), ~20ms quiet. */
function wideStruct(nFields) {
  const decl = `struct S { ${Array.from({ length: nFields }, (_, i) => `f${i}: i32`).join(", ")} }`;
  const lit = `  let s = S { ${Array.from({ length: nFields }, (_, i) => `f${i}: ${i}`).join(", ")} };`;
  return `${decl}
fn main() -> i32 {
${lit}
  let mut acc = 0;
  acc += s.f0;
  acc += s.f1;
  acc += s.f${nFields - 1};
  acc
}`;
}

/** The cadence pin's kernel: manyInstances(8000), the ~24k-instance compile. */
function manyInstances(nFns) {
  const parts = [];
  for (let i = 0; i < nFns; i++) parts.push(`struct S${i} { v: i32 }`);
  parts.push(`fn id[T](x: T) -> T { return x; }`);
  for (let i = 0; i < nFns; i++) parts.push(`fn use${i}(s: S${i}) -> i32 { return wrap(s).v; }`);
  parts.push(`fn wrap[T](x: T) -> T { return id(x); }`);
  const calls = Array.from({ length: nFns }, (_, i) => `  total += use${i}(S${i} { v: ${i} });`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
${calls}
  total
}`);
  return parts.join("\n\n");
}

const PROBE_SOURCE = wideStruct(4000);
const KERNEL_SOURCE = manyInstances(8000);

// The scaling.test.ts anchors, restated here so the gate reads one law.
const PROBE_QUIET_ANCHOR_MS = 30;
const PROBE_INFLATION_FACTOR = 3;
const CALIBRATION_LOAD_FACTOR = 2.5;
const STRICT_RATIO = 1.3;

// ---------------------------------------------------------------------------
// Ref materialization (pipeline-identity.mjs's technique)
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
// The gate + the timed kernel, against one build's module graph
// ---------------------------------------------------------------------------

async function loadBuild(distDir, tag) {
  const entry = pathToFileURL(join(distDir, "src", "index.js")).href;
  const calib = pathToFileURL(join(distDir, "src", "calibration.js")).href;
  const compiler = await import(`${entry}#${tag}`);
  const calibration = await import(`${calib}#${tag}`);
  return { compiler, calibration };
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

function compileOk(compiler, source) {
  const r = compiler.compile(source);
  if (r.ok !== true) {
    throw new Error(`compile failed: ${JSON.stringify(r.diagnostics).slice(0, 400)}`);
  }
  return r;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { refs: [], dists: [], rounds: 3, keep: false, strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ref") args.refs.push(argv[++i]);
    else if (a === "--dist") args.dists.push(argv[++i]);
    else if (a === "--rounds") args.rounds = Number(argv[++i]);
    else if (a === "--keep") args.keep = true;
    else if (a === "--strict") args.strict = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (args.refs.length + args.dists.length === 0) args.dists.push(join(ROOT, "packages", "compiler", "dist"));
  return args;
}

const args = parseArgs(process.argv.slice(2));

const builds = [];
let tempDir;
for (const ref of args.refs) {
  if (tempDir === undefined) tempDir = mkdtempSync(join(tmpdir(), "rho-scaling-"));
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

for (const b of builds) {
  b.modules = await loadBuild(b.distDir, b.label);
}

const verdict = {
  shape: "manyInstances(8000)",
  probe: "wideStruct(4000)",
  rounds: args.rounds,
  loadavg1mStart: os.loadavg()[0],
  cores: os.availableParallelism(),
  builds: [],
};

// Gate: calibration first (the pin's law — before this process compiles anything).
const calibBefore = builds[0].modules.calibration.calibrationReading();
verdict.calibrationBefore = calibBefore;

// Per build: one warm-up compile of the probe (the pin warms JIT and module
// caches once per workload), then the churn reading, then the anchor check.
for (const b of builds) {
  compileOk(b.modules.compiler, PROBE_SOURCE);
  const probe = churnReading(() => compileOk(b.modules.compiler, PROBE_SOURCE));
  b.probeMinMs = probe.min;
  b.probeMedianMs = probe.median;
  b.anchorInflated = probe.min > PROBE_QUIET_ANCHOR_MS * PROBE_INFLATION_FACTOR;
}

// The timed kernel: alternating reps so a load spike hits every build.
// The within-round order alternates each round too: the second build of a
// round compiles in a heap the first build's garbage already dirtied, and
// a fixed order would tax the same build every round (measured live: the
// first-position build read ~6-8% under the second at equal load).
const times = builds.map(() => []);
for (let round = 0; round < args.rounds; round++) {
  const order = round % 2 === 0 ? builds.map((_, i) => i) : builds.map((_, i) => builds.length - 1 - i);
  for (const i of order) {
    const t0 = performance.now();
    compileOk(builds[i].modules.compiler, KERNEL_SOURCE);
    times[i].push(performance.now() - t0);
  }
}
const calibAfter = builds[0].modules.calibration.calibrationReading();
verdict.calibrationAfter = calibAfter;
verdict.loadavg1mEnd = os.loadavg()[0];

for (let i = 0; i < builds.length; i++) {
  const sorted = [...times[i]].sort((a, b) => a - b);
  builds[i].kernelRoundsMs = times[i];
  builds[i].kernelMinMs = sorted[0];
  verdict.builds.push({
    label: builds[i].label,
    probeMinMs: round2(builds[i].probeMinMs),
    anchorInflated: builds[i].anchorInflated,
    kernelRoundsMs: times[i].map(round2),
    kernelMinMs: round2(sorted[0]),
  });
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

const worstCalib = Math.max(calibBefore.ratio, calibAfter.ratio);
const anyAnchorInflated = builds.some((b) => b.anchorInflated);
verdict.windowValid = worstCalib <= CALIBRATION_LOAD_FACTOR && !anyAnchorInflated;
verdict.windowStrict = worstCalib <= STRICT_RATIO && !anyAnchorInflated;
if (builds.length === 2) {
  const [a, b] = verdict.builds;
  verdict.delta = {
    slowBuild: b.kernelMinMs >= a.kernelMinMs ? b.label : a.label,
    minMs: Math.min(a.kernelMinMs, b.kernelMinMs),
    maxMs: Math.max(a.kernelMinMs, b.kernelMinMs),
    factor: round2(Math.max(a.kernelMinMs, b.kernelMinMs) / Math.min(a.kernelMinMs, b.kernelMinMs)),
  };
}

console.log(JSON.stringify(verdict, null, 2));

if (tempDir !== undefined && !args.keep) {
  for (let i = 0; i < builds.length && i < args.refs.length; i++) {
    // git worktree remove needs the metadata prune afterwards; rmSync first
    // is simpler and `worktree prune` cleans the registration.
    rmSync(join(tempDir, i.toString()), { recursive: true, force: true });
  }
  execFileSync("git", ["worktree", "prune"], { cwd: ROOT, stdio: "ignore" });
}

if (!verdict.windowValid) {
  console.error(
    `invalid window: calibration ratio ${worstCalib.toFixed(2)}x (valid <= ${CALIBRATION_LOAD_FACTOR}x)${
      anyAnchorInflated ? ", compile anchor inflated" : ""
    } — re-run in a quieter one`,
  );
  process.exit(3);
}
if (args.strict && !verdict.windowStrict) {
  console.error(`window not strict-quiet: calibration ratio ${worstCalib.toFixed(2)}x (strict <= ${STRICT_RATIO}x)`);
  process.exit(3);
}
