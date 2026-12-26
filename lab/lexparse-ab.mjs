#!/usr/bin/env node
/**
 * The lexer/parser/checker front-end A/B, interleaved, one process — the
 * lab/scaling-kernel.mjs pattern applied to the compile FRONTEND (lex +
 * parse + resolve + check), the path every playground keystroke and every
 * one-shot CLI compile walks.
 *
 *   node lab/lexparse-ab.mjs --ref master --ref <lane-commit> [--dist <dir>] [--rounds N]
 *   node lab/lexparse-ab.mjs --dist packages/compiler/dist          # one arm: readings only
 *
 * Arms: each --ref materializes a worktree at that commit (the shared object
 * store answers; node_modules is symlinked; the repo's own tsc builds the
 * compiler package there) and each --dist takes an already-built tree.
 * Every arm loads its own module graph (`import(url#tag)`), so both arms
 * run inside one heap and one machine window.
 *
 * Workloads (all check-only, no backend):
 *   midsize  examples/parallel-filter.rho through buildProject with the
 *            repo's std scopes — the type-check-on-keystroke analog (what
 *            `rho check examples/parallel-filter.rho` runs);
 *   wide     one generated 20k-arm match file through parse + checkModule —
 *            the parser's recovery paths at their widest;
 *   scale    a generated 150-file project (the lab/incremental-scaling.mjs
 *            shape) through buildProject — the multi-module resolution walk
 *            (the composite merge, the span shift, the namespace rewrite).
 *
 * Gate (the calibration-anchored law): every arm's own calibration kernel
 * must read healthy (ratio <= 2.5 over the in-source quiet anchor) or the
 * whole window is poisoned (exit 3, every ratio void). Bursty churn — the
 * working day's sibling lanes at load 40-150 — cancels in the interleaved
 * mins instead: each round alternates the arm order, every round runs all
 * arms, and the mins estimate each arm's quiet-gap cost. A leg whose probe
 * inflates past factor 3 over its quiet band names itself poisoned in the
 * ratios and does not count.
 *
 * Output: a JSON verdict on stdout (arm -> per-leg round walls, mins,
 * ratios) and the counting basis (rounds, load average, calibration
 * readings, discarded windows) — the record lab/results/lexparse.json
 * cites.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import os from "node:os";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const EXAMPLES_DIR = join(ROOT, "examples");

// ---------------------------------------------------------------------------
// Workloads
// ---------------------------------------------------------------------------

const FILE_COUNT = 150;
const FUNCS_PER_FILE = 10;

const fileSource = (i) => {
  const parts = [];
  for (let f = 0; f < FUNCS_PER_FILE - 1; f++) {
    parts.push(`fn helper_${i}_${f}(x: i32) -> i32 {
  let mut acc = x + ${f};
  for j in 0..x { if j % 3 == 0 { acc += j; } else { acc -= j / 2; } }
  return acc;
}`);
  }
  parts.push(`fn helper_${i}_${FUNCS_PER_FILE - 1}(x: i32) -> i32 {
  let mut acc = x * 2;
  for j in 0..x { acc += j % 7; }
  return acc;
}`);
  const calls = Array.from({ length: FUNCS_PER_FILE - 1 }, (_, f) => `  total += helper_${i}_${f}(x);`).join("\n");
  parts.push(`pub fn entry_${i}(x: i32) -> i32 {
  let mut total = helper_${i}_${FUNCS_PER_FILE - 1}(x);
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
};

function wideMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

const WIDE_SOURCE = wideMatchSource(20000);
const MID_FILE = join(EXAMPLES_DIR, "parallel-filter.rho");
const MID_SOURCE = readFileSync(MID_FILE, "utf8");

// The legs' quiet reference band: min-of-reps observations on the reference
// machine class (2026-12-27, M4 Pro 12-core, master dist, sibling lanes
// riding 40-90 of load). Informational under churn: the window's validity
// rests on the calibration kernel, and a leg whose min-of-reps probe inflates
// past factor 3 over its band names itself poisoned in the ratios.
const ANCHORS = {
  midsize: { quietMs: 3, factor: 3 },
  wide: { quietMs: 14, factor: 3 },
  scale: { quietMs: 34, factor: 3 },
};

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
  const project = await import(`${pathToFileURL(join(distDir, "src", "project.js")).href}#${tag}`);
  const checker = await import(`${pathToFileURL(join(distDir, "src", "checker.js")).href}#${tag}`);
  const parser = await import(`${pathToFileURL(join(distDir, "src", "parser.js")).href}#${tag}`);
  const calibration = await import(`${pathToFileURL(join(distDir, "src", "calibration.js")).href}#${tag}`);
  return { project, checker, parser, calibration };
}

/** Build the scale leg's project tree once (sources are shared by all arms). */
function makeScaleTree() {
  const dir = mkdtempSync(join(tmpdir(), "rho-lexparse-ab-"));
  const lib = join(dir, "lib");
  mkdirSync(lib, { recursive: true });
  for (let i = 0; i < FILE_COUNT; i++) {
    const file = join(lib, `mod${i}.rho`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSyncFlat(file, fileSource(i));
  }
  const imports = Array.from({ length: FILE_COUNT }, (_, i) => `import "lib/mod${i}";`).join("\n");
  const calls = Array.from({ length: FILE_COUNT }, (_, i) => `    total += mod${i}.entry_${i}(i);`).join("\n");
  const root = `${imports}

fn main() -> i32 {
  let mut total = 0;
  for i in 0..${FILE_COUNT} {
${calls}
  }
  return total;
}
`;
  return { dir, root };
}

function writeFileSyncFlat(file, text) {
  writeFileSync(file, text);
}

function legRunner(modules, tree) {
  const { project, checker, parser } = modules;
  // The import resolver and the repo's dependency table are harness-side
  // and identical for every arm: only the compiler module graphs differ.
  const resolve = diskResolver();
  const scaleScopes = [{ dir: tree.dir, dependencies: repoDependencyTable() }];
  const exampleScopes = [{ dir: EXAMPLES_DIR, dependencies: repoDependencyTable() }];
  return {
    midsize: () => {
      const r = project.buildProject(MID_SOURCE, {
        path: MID_FILE,
        resolve,
        scopes: exampleScopes,
      });
      if (!r.ok) throw new Error("midsize failed check");
    },
    wide: () => {
      const parsed = parser.parse(WIDE_SOURCE);
      const checked = checker.checkModule(parsed.module, parsed.diagnostics, {});
      if (!checked.ok) throw new Error("wide failed check");
    },
    scale: () => {
      const r = project.buildProject(tree.root, { path: join(tree.dir, "main.rho"), resolve, scopes: scaleScopes });
      if (!r.ok) throw new Error("scale failed check");
    },
  };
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
  const args = { refs: [], dists: [], rounds: 16, repsPerRound: 3, out: undefined, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ref") args.refs.push(argv[++i]);
    else if (a === "--dist") args.dists.push(argv[++i]);
    else if (a === "--rounds") args.rounds = Number(argv[++i]);
    else if (a === "--reps") args.repsPerRound = Number(argv[++i]);
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--keep") args.keep = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (args.refs.length + args.dists.length === 0) args.dists.push(join(ROOT, "packages", "compiler", "dist"));
  return args;
}

const args = parseArgs(process.argv.slice(2));

const builds = [];
let tempDir;
for (const ref of args.refs) {
  if (tempDir === undefined) tempDir = mkdtempSync(join(tmpdir(), "rho-lexparse-ab-builds-"));
  const dir = join(tempDir, builds.length.toString());
  const resolved = materialize(ref, dir);
  builds.push({ label: `ref:${resolved}`, distDir: join(dir, "packages", "compiler", "dist") });
}
for (const dist of args.dists) {
  if (!existsSync(join(dist, "src", "project.js"))) {
    throw new Error(`${dist} does not carry a built compiler (dist/src/project.js missing)`);
  }
  builds.push({ label: `dist:${dist}`, distDir: dist });
}

for (const [i, b] of builds.entries()) {
  b.modules = await loadArm(b.distDir, b.label);
}

const tree = makeScaleTree();
for (const b of builds) {
  b.legs = legRunner(b.modules, tree);
}

const verdict = {
  method: {
    harness: "lab/lexparse-ab.mjs (kept; this block is its own output)",
    legs: "midsize = examples/parallel-filter.rho through buildProject with the repo std scopes (the type-check-on-keystroke / `rho check` path); wide = a generated 20k-arm match file through parse + checkModule; scale = a generated 150-file project (the lab/incremental-scaling.mjs shape, ~10 fns/file) through buildProject",
    interleaving: "all arms in one process (import(url#tag) per build), every round runs every leg of every arm, the arm order alternates per round, repsPerRound timed reads per leg per round; the mins are the quiet-gap estimators under the sibling lanes' bursty churn",
    countingBasis: "minMs and p27Ms over the recorded roundsMs; the verdict rests on each arm's calibration kernel (uniform inflation poisons every ratio; bursty churn cancels in interleaved mins); a leg whose probe inflates past factor 3 over its quiet band names itself poisoned in ratios.<leg>",
  },
  legs: ["midsize", "wide", "scale"],
  rounds: args.rounds,
  repsPerRound: args.repsPerRound,
  cores: os.availableParallelism(),
  loadavg1mStart: os.loadavg()[0],
  anchors: ANCHORS,
  builds: [],
};

// Gate: calibration first, per arm (each build's own kernel constant).
for (const b of builds) {
  b.calibrationBefore = b.modules.calibration.calibrationReading();
}

// Per arm: one warm-up pass per leg, then the churn reading, then the anchor
// check (an inflated leg anchor poisons that leg's window).
for (const b of builds) {
  for (const leg of verdict.legs) b.legs[leg]();
  b.probe = {};
  for (const leg of verdict.legs) {
    const r = churnReading(b.legs[leg], 5);
    b.probe[leg] = r;
    b.probe[leg].inflated = r.min > ANCHORS[leg].quietMs * ANCHORS[leg].factor;
  }
}

// The timed legs: alternating reps inside every round, and the arm order
// alternates per round (the second arm rides a dirtied heap; a fixed order
// would tax the same arm every round — scaling-kernel's measured live note).
const times = builds.map(() => ({ midsize: [], wide: [], scale: [] }));
for (let round = 0; round < args.rounds; round++) {
  const order = round % 2 === 0 ? builds.map((_, i) => i) : builds.map((_, i) => builds.length - 1 - i);
  for (const leg of verdict.legs) {
    for (const i of order) {
      for (let rep = 0; rep < args.repsPerRound; rep++) {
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
    calibrationLoaded:
      b.calibrationBefore.verdict === "loaded" || calibAfter.verdict === "loaded",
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
      anchorInflated: b.probe[leg].inflated,
    };
  }
  verdict.builds.push(entry);
}

// The A/B verdict: base arm's min over the last arm's min, per leg. The
// window's validity rests on the calibration kernel (the uniform-clock law:
// a uniformly slowed machine poisons every ratio, while bursty churn cancels
// in interleaved mins — the sibling lanes ride at load 40-150 on a working
// day, so the anchor flags name that churn instead of refusing the window).
// A leg whose quiet anchor inflated on either arm names itself poisoned and
// does not count.
const base = verdict.builds[0];
const last = verdict.builds[verdict.builds.length - 1];
verdict.calibrationHealthy =
  !base.calibrationLoaded && !last.calibrationLoaded;
verdict.valid = verdict.calibrationHealthy;
verdict.ratios = {};
for (const leg of verdict.legs) {
  const legPoisoned =
    base.legs[leg].anchorInflated || last.legs[leg].anchorInflated;
  verdict.ratios[leg] = {
    min: Math.round((base.legs[leg].minMs / last.legs[leg].minMs) * 1000) / 1000,
    p27: Math.round((base.legs[leg].p27Ms / last.legs[leg].p27Ms) * 1000) / 1000,
    poisoned: legPoisoned,
    valid: verdict.calibrationHealthy && !legPoisoned,
  };
}

if (!args.keep && tempDir !== undefined) {
  for (const b of builds) {
    if (b.label.startsWith("ref:")) {
      const dir = b.distDir.split("/packages/compiler")[0];
      execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: ROOT });
    }
  }
}

if (args.out !== undefined) {
  mkdirSync(dirname(pathResolve(args.out)), { recursive: true });
  writeFileSyncFlat(args.out, JSON.stringify(verdict, null, 2));
  console.error(`wrote ${args.out}`);
}

console.log(JSON.stringify(verdict, null, 2));
if (!verdict.calibrationHealthy) {
  console.error("INVALID WINDOW: the calibration kernel read loaded — every ratio here is poisoned; re-run");
  process.exit(3);
}
