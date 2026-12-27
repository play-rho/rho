#!/usr/bin/env node
/**
 * The perfcure2 lane's A/B: the front-end comment dedup (the parse's own
 * comment stream feeding the doc attach and the comment-reading lints) and
 * the static string pool's byte-exact representation, interleaved, one
 * process — the lab/lexparse-ab.mjs pattern over the lane's own legs.
 *
 *   node --expose-gc lab/perfcure2-ab.mjs --ref <before-sha> --ref <after-sha> [--rounds N] [--out file.json]
 *
 * Arms: each --ref materializes a worktree at that commit (the shared object
 * store answers; node_modules is symlinked; the repo's own tsc builds the
 * compiler package there) and every arm loads its own module graph
 * (`import(url#tag)`), so both arms run inside one heap and one machine
 * window.
 *
 * Legs:
 *   project    examples/parallel-filter.rho through buildProject with the
 *              repo's std scopes — a project build (the loader's doc attach
 *              and, with lints off, the plain check);
 *   singlefile check() over a generated importless, doc-heavy file — the
 *              playground-keystroke path (the single-file doc attach twin);
 *   lints      check() with `lints: { all: true }` over a generated file
 *              dense with redundant widening casts and unwrapOr matches —
 *              both comment-reading lint twins voiced;
 *   poolmem    the allocation leg: gc, then peak heapUsed sampled across
 *              lowerModule + emitWasm of a program embedding a ~1 MB `const`
 *              string — the number[] pool's ~8 host bytes per pool byte
 *              against the Uint8Array's one. Timing-adjacent but read as a
 *              memory delta (the wall legs above carry the no-regression
 *              story); gated by the same calibration kernel as the walls.
 *
 * Gate (the calibration-anchored law, lexparse-ab's): every arm's own
 * calibration kernel must read healthy (ratio <= 2.5 over the in-source
 * quiet anchor) or the whole window is poisoned (exit 3, every ratio void).
 * Bursty churn cancels in the interleaved mins: each round alternates the
 * arm order, every round runs every leg of every arm, mins estimate each
 * arm's quiet-gap cost. A leg whose probe inflates past factor 3 over its
 * quiet band names itself poisoned in the ratios and does not count.
 *
 * Output: a JSON verdict on stdout (arm -> per-leg walls/peaks, mins,
 * ratios) — the record lab/results/perfcure2-2026-12-27.json cites.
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
// Workload sources
// ---------------------------------------------------------------------------

const MID_FILE = join(EXAMPLES_DIR, "parallel-filter.rho");
const MID_SOURCE = readFileSync(MID_FILE, "utf8");

/** A generated importless file dense with `///` doc runs — the keystroke
 * shape: every top-level fn documented, bodies of plain arithmetic so the
 * check dominates and the comment stream is proportionally heavy. */
function docHeavySource(fns) {
  const parts = [];
  for (let i = 0; i < fns; i++) {
    parts.push(`/// Computes a lane-${i} mixing step: the doc run rides the
/// declaration the way the playground's checked examples spell it. The
/// second line keeps the run multi-line so the attach walk reads a real run.
pub fn mix_${i}(x: i32) -> i32 {
  // a plain comment the parser drops and the stream keeps
  let mut acc = x * ${i + 2};
  acc = acc + (x / ${i + 3}) - (x % 97);
  return acc;
}`);
  }
  const calls = Array.from({ length: fns }, (_, i) => `  total += mix_${i}(i);`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
}

/** A generated importless file dense with the two comment-reading lint
 * shapes: redundant widening casts (call-argument and operator slots) and
 * unwrapOr matches, with comments sprinkled between the sites. */
function lintHeavySource(fns) {
  const parts = [
    `// the module header comment the lint file carries
/* a block comment, nested /* like this */ inside */`,
  ];
  for (let i = 0; i < fns; i++) {
    parts.push(`/// Takes an i64 slot the widening absorbs.
fn widen_${i}(v: i64) -> i64 {
  v
}

/// One lint-dense body: casts and matches, comments between every site.
pub fn dense_${i}(x: i32) -> i32 {
  let mut acc = x + ${i};
  // a comment between the sites the fix regions must respect
  acc += widen_${i}(x as i64) as i32;
  let opt: Option[i32] = Some(x);
  let v = match opt {
    Some(k) => k,
    None => ${i + 1},
  };
  acc += v;
  let opt2: Option[i32] = None;
  let w = match opt2 {
    Some(k2) => k2,
    None => 7,
  };
  // another comment, after the second match
  acc += w * 2;
  return acc;
}`);
  }
  const calls = Array.from({ length: fns }, (_, i) => `  total += dense_${i}(i);`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
}

const SINGLE_SOURCE = docHeavySource(140);
const LINT_SOURCE = lintHeavySource(90);

/** The pool leg's program: one ~1 MB `const` string the kept main mentions —
 * the pool's weight rides the constant, so the container change is the only
 * moving part between the arms. */
const POOL_SOURCE = `const BLOB: string = "${"x".repeat(1_000_000)}";

fn main() -> i32 {
  return BLOB.len();
}
`;

// The legs' quiet reference band: min-of-reps observations on this machine
// class (2026-12-27, M4 Pro 12-core, sibling lanes riding 40-90 of load).
// Informational under churn: the window's validity rests on the calibration
// kernel, and a leg whose min-of-reps probe inflates past factor 3 over its
// band names itself poisoned in the ratios. poolmem carries no wall anchor:
// its reading is a peak-heap delta, not a wall.
const ANCHORS = {
  project: { quietMs: 6, factor: 3 },
  singlefile: { quietMs: 10, factor: 3 },
  lints: { quietMs: 20, factor: 3 },
};

// ---------------------------------------------------------------------------
// Ref materialization (lexparse-ab's technique, verbatim)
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
  const api = await import(`${pathToFileURL(join(distDir, "src", "index.js")).href}#${tag}`);
  const project = await import(`${pathToFileURL(join(distDir, "src", "project.js")).href}#${tag}`);
  const checker = await import(`${pathToFileURL(join(distDir, "src", "checker.js")).href}#${tag}`);
  const parser = await import(`${pathToFileURL(join(distDir, "src", "parser.js")).href}#${tag}`);
  const lower = await import(`${pathToFileURL(join(distDir, "src", "lower.js")).href}#${tag}`);
  const emit = await import(`${pathToFileURL(join(distDir, "src", "wasm", "emit", "module.js")).href}#${tag}`);
  const calibration = await import(`${pathToFileURL(join(distDir, "src", "calibration.js")).href}#${tag}`);
  return { api, project, checker, parser, lower, emit, calibration };
}

/** The shared leg context (sources are shared by all arms). */
function makeLegContext() {
  return { dir: EXAMPLES_DIR };
}

function legRunner(modules, tree) {
  const { api, project, checker, parser, lower, emit } = modules;
  const resolve = diskResolver();
  const scopes = [{ dir: EXAMPLES_DIR, dependencies: repoDependencyTable() }];
  return {
    project: () => {
      const r = project.buildProject(MID_SOURCE, {
        path: MID_FILE,
        resolve,
        scopes,
      });
      if (!r.ok) throw new Error("project failed check");
    },
    singlefile: () => {
      const r = api.check(SINGLE_SOURCE, { path: "perfcure2-single.rho" });
      if (!r.ok) throw new Error("singlefile failed check");
    },
    lints: () => {
      const r = api.check(LINT_SOURCE, { path: "perfcure2-lints.rho", lints: { all: true } });
      const linted = r.diagnostics.filter((d) => d.code === "W0203" || d.code === "W0211").length;
      if (!r.ok) throw new Error("lints failed check");
      if (linted < 100) throw new Error(`lints leg went quiet: ${linted} lint sites`);
    },
    // The pool leg answers its own reading: gc, heapUsed, then lowerModule +
    // emitWasm run as one synchronous block (an interval sampler cannot fire
    // inside it), then heapUsed again, gc, and heapUsed a third time. The
    // two deltas are the record: allocDelta (the heap the window grew, the
    // pool's live weight plus its garbage — the number[] pool's ~8 host
    // bytes per pool byte against the Uint8Array's one) and retained (what
    // survives a post-emit gc with the IR module still referenced — its pool
    // field is the one object that differs between the arms). parse and
    // check run before the first gc, so neither arm's reading carries them.
    poolmem: () => {
      const parsed = parser.parse(POOL_SOURCE);
      const checked = checker.checkModule(parsed.module, parsed.diagnostics, {});
      if (typeof globalThis.gc === "function") globalThis.gc();
      const h0 = process.memoryUsage().heapUsed;
      const t0 = performance.now();
      const ir = lower.lowerModule(checked, {});
      const wasm = emit.emitWasm(ir);
      const ms = performance.now() - t0;
      const h1 = process.memoryUsage().heapUsed;
      if (typeof globalThis.gc === "function") globalThis.gc();
      const h2 = process.memoryUsage().heapUsed;
      if (wasm.length < 1_000_000) throw new Error("pool leg: the constant did not ride the pool");
      if (ir.stringPool.bytes.length < 1_000_000) throw new Error("pool leg: pool smaller than the constant");
      return {
        poolBytes: ir.stringPool.bytes.length,
        allocDeltaMB: (h1 - h0) / 1048576,
        retainedMB: (h2 - h0) / 1048576,
        ms,
      };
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
  const args = { refs: [], dists: [], rounds: 12, repsPerRound: 3, out: undefined, keep: false };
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
  if (tempDir === undefined) tempDir = mkdtempSync(join(tmpdir(), "rho-perfcure2-builds-"));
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

const tree = makeLegContext();
const LEGS = ["project", "singlefile", "lints", "poolmem"];
for (const b of builds) {
  b.legs = legRunner(b.modules, tree);
}

const verdict = {
  method: {
    harness: "lab/perfcure2-ab.mjs (the lane's own legs over lexparse-ab's method)",
    legs: "project = examples/parallel-filter.rho through buildProject with the repo std scopes (a project build); singlefile = check() over a generated importless doc-heavy file (the playground-keystroke path, the single-file doc attach twin); lints = check() with lints:{all:true} over a generated file dense with redundant widening casts and unwrapOr matches (both comment-reading lint twins voiced; the leg self-checks the lints stay voiced); poolmem = gc, then peak heapUsed sampled across lowerModule + emitWasm of a program embedding a ~1 MB const string (the pool container's allocation delta; not a wall leg)",
    interleaving: "all arms in one process (import(url#tag) per build), every round runs every leg of every arm, the arm order alternates per round, repsPerRound timed reads per leg per round; the mins are the quiet-gap estimators under the sibling lanes' bursty churn",
    countingBasis: "minMs/p27Ms over the recorded roundsMs (wall legs) and minPeakMB over rounds (poolmem); the verdict rests on each arm's calibration kernel (uniform inflation poisons every ratio; bursty churn cancels in interleaved mins); a leg whose probe inflates past factor 3 over its quiet band names itself poisoned in ratios.<leg>",
  },
  legs: LEGS,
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
  for (const leg of LEGS) b.legs[leg]();
  b.probe = {};
  for (const leg of LEGS) {
    const r = churnReading(b.legs[leg], 5);
    b.probe[leg] = r;
    b.probe[leg].inflated = ANCHORS[leg] !== undefined && r.min > ANCHORS[leg].quietMs * ANCHORS[leg].factor;
  }
}

// The timed legs: alternating reps inside every round, and the arm order
// alternates per round (the second arm rides a dirtied heap; a fixed order
// would tax the same arm every round).
const times = builds.map(() => ({
  project: [],
  singlefile: [],
  lints: [],
  poolmem: [],
  poolmemAllocDeltaMB: [],
  poolmemRetainedMB: [],
  poolPoolBytes: 0,
}));
for (let round = 0; round < args.rounds; round++) {
  const order = round % 2 === 0 ? builds.map((_, i) => i) : builds.map((_, i) => builds.length - 1 - i);
  for (const leg of LEGS) {
    for (const i of order) {
      for (let rep = 0; rep < args.repsPerRound; rep++) {
        const t0 = performance.now();
        const out = builds[i].legs[leg]();
        const dt = performance.now() - t0;
        times[i][leg].push(dt);
        if (leg === "poolmem") {
          times[i].poolmemAllocDeltaMB.push(out.allocDeltaMB);
          times[i].poolmemRetainedMB.push(out.retainedMB);
          times[i].poolPoolBytes = out.poolBytes;
        }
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
  for (const leg of LEGS) {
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
    if (leg === "poolmem") {
      const stat = (reads) => {
        const sorted = [...reads].sort((a, b2) => a - b2);
        return {
          reads: reads.map((v) => Math.round(v * 10) / 10),
          min: sorted.length > 0 ? Math.round(sorted[0] * 10) / 10 : undefined,
          median: sorted.length > 0 ? Math.round(sorted[sorted.length >> 1] * 10) / 10 : undefined,
        };
      };
      entry.legs.poolmem.allocDeltaMB = stat(times[i].poolmemAllocDeltaMB);
      entry.legs.poolmem.retainedMB = stat(times[i].poolmemRetainedMB);
      entry.legs.poolmem.poolBytes = times[i].poolPoolBytes;
    }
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
for (const leg of LEGS) {
  const legPoisoned =
    base.legs[leg].anchorInflated || last.legs[leg].anchorInflated;
  verdict.ratios[leg] = {
    min: Math.round((base.legs[leg].minMs / last.legs[leg].minMs) * 1000) / 1000,
    p27: Math.round((base.legs[leg].p27Ms / last.legs[leg].p27Ms) * 1000) / 1000,
    poisoned: legPoisoned,
    valid: verdict.calibrationHealthy && !legPoisoned,
    ...(leg === "poolmem"
      ? {
          // The allocation verdict: base arm's bytes per after arm's byte for
          // the same 1 MB constant — the number[] pool's ~8x against the
          // Uint8Array's 1x. Not a wall reading; no anchor gates it.
          allocDeltaMBMin:
            base.legs.poolmem.allocDeltaMB.min !== undefined && last.legs.poolmem.allocDeltaMB.min !== undefined
              ? Math.round((base.legs.poolmem.allocDeltaMB.min / last.legs.poolmem.allocDeltaMB.min) * 1000) / 1000
              : undefined,
          retainedMBMin:
            base.legs.poolmem.retainedMB.min !== undefined && last.legs.poolmem.retainedMB.min !== undefined
              ? Math.round((base.legs.poolmem.retainedMB.min / last.legs.poolmem.retainedMB.min) * 1000) / 1000
              : undefined,
          allocDeltaMBAbs: { before: base.legs.poolmem.allocDeltaMB, after: last.legs.poolmem.allocDeltaMB },
          retainedMBAbs: { before: base.legs.poolmem.retainedMB, after: last.legs.poolmem.retainedMB },
        }
      : {}),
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
  writeFileSync(args.out, JSON.stringify(verdict, null, 2));
  console.error(`wrote ${args.out}`);
}

console.log(JSON.stringify(verdict, null, 2));
if (!verdict.calibrationHealthy) {
  console.error("INVALID WINDOW: the calibration kernel read loaded — every ratio here is poisoned; re-run");
  process.exit(3);
}
