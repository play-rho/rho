#!/usr/bin/env node
/**
 * Interleaved A/B for the compile-cache hit path's stat fast path (the
 * optimization-audit finding: the hit path re-read and re-hashed the whole
 * import closure per lookup).
 *
 * Before: `readHit` validated every recorded closure unit with
 * `readFileSync` + UTF-8 decode + sha256 on EVERY lookup — ~2 ms per
 * lookup against the full std closure (the audit's measurement: 65 files,
 * 1.25 MB), amplified by the declaration pass, whose per-unit standalone
 * compiles each re-validated their overlapping std closure across every
 * walked file on a warm session.
 *
 * After: the entry records, beside each file unit's content hash, the
 * (mtimeMs, size, ctimeMs) stat the entry write verified against the
 * content (stat observed, then bytes read and hashed equal to the
 * compile's own hash), so a lookup whose fresh stat still matches trusts
 * the unit without reading or hashing it; the served unit texts
 * materialize lazily, on first access (the trap reports' composite, a
 * debug build's source table). The ctime leg is the unforgable one: mtime
 * and size are userland-settable, so a same-size edit under a restored
 * mtime would forge the pair — the kernel-maintained ctime moves on any
 * write or metadata change and no userland call sets it, so the forged
 * shape refuses into the content hash. Any stat difference — any field,
 * the file gone, or no stat recorded — falls to the full content hash,
 * the exact law the cache always answered by.
 *
 * Three legs, the sides alternating inside every round (uniform load
 * cancels between the legs of a pair; only the ratio is the verdict):
 *
 *   hit — same-process warm `rhoCachedProjectCompile` lookups over the
 *         std-importing fixture (the run path's cache read, isolated from
 *         spawn noise); the deterministic hit evidence is each side's own
 *         rhoCacheStats (hits increment exactly once per round) and the
 *         per-round byte-identity of the served wasm;
 *   dts — same-process declaration-pass walks (13 standalone
 *         `writeStandaloneDeclarations` compiles, each pulling the std
 *         closure through the cache) — the audit's amplification shape;
 *   run — warm `rho run` spawns of the two CLIs (the run-cache warm wall
 *         driver's shape, era CLI against the tree's CLI), stdout identical
 *         and exit 0 per pair.
 *
 * The OLD side is the pristine build of master 6f5ba5b1c snapshotted at
 * lab/.cachestat-old-dist (untracked, gitignored): the lane's only source
 * changes are cache.ts and cli.ts, so the era cli dist rides the current
 * tree's compiler/runtime dist unchanged. To rebuild the snapshot: check
 * that revision out (a worktree serves), `pnpm install --offline
 * --ignore-scripts`, `pnpm --filter @play-rho/cli... run build`, and copy
 * the cli package's dist/, std/ and rho-libs/ over the snapshot, with
 * node_modules symlinked to packages/cli/node_modules so the bare imports
 * resolve. The driver asserts the laws before any timing counts — each
 * side's hits answer that side's own priming bytes exactly, the unit
 * layouts agree, the materialized sources equal the disk texts, the
 * declaration walks write identical bytes, the runs print identical
 * stdout — so a stale snapshot fails loudly.
 *
 * Usage:  node lab/cache-hit-ab.mjs [--hit-rounds N] [--dts-rounds N]
 *         [--run-rounds N] [--json out]
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import os from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const NEW_CLI = join(ROOT, "packages/cli");
const OLD_CLI = join(ROOT, "lab/.cachestat-old-dist");
const OUT = join(ROOT, "lab/results/cache-hit-stat.json");

const args = process.argv.slice(2);
let HIT_ROUNDS = 60;
let DTS_ROUNDS = 20;
let RUN_ROUNDS = 12;
let jsonOut = OUT;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--hit-rounds") HIT_ROUNDS = Number(args[++i]);
  else if (args[i] === "--dts-rounds") DTS_ROUNDS = Number(args[++i]);
  else if (args[i] === "--run-rounds") RUN_ROUNDS = Number(args[++i]);
  else if (args[i] === "--json") jsonOut = args[++i];
}

const sha = (b) => createHash("sha256").update(b).digest("hex");
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

if (!existsSync(join(OLD_CLI, "dist/cache.js"))) {
  console.error(`the era snapshot is missing at ${OLD_CLI} — rebuild it per the header recipe (master 6f5ba5b1c's cli dist, std and rho-libs)`);
  process.exit(1);
}

// The two sides: each an @play-rho/cli-shaped directory (dist + std +
// rho-libs + node_modules), the era one differing from the tree's only in
// the cache/fast-path code under test.
const sides = { old: OLD_CLI, new: NEW_CLI };

// ---------------------------------------------------------------------------
// Fixture: the std-importing project the audit named — the imports pull the
// std closure (57 file units, ~1.2 MB of source here) into every lookup.
// ---------------------------------------------------------------------------

const STD_IMPORTS = [
  "std/json", "std/fmt", "std/arrays", "std/text", "std/math", "std/parse",
  "std/iter", "std/toml", "std/regex", "std/unicode", "std/sort", "std/omap",
  "std/hash", "std/hex", "std/base64", "std/bits", "std/case", "std/checked",
  "std/props", "std/time", "std/clock", "std/log", "std/random", "std/bigint",
  "std/bytesio", "std/stream", "std/error", "std/future", "std/memory",
  "std/simd", "std/atomic",
].map((name) => `import "${name}";`).join("\n");

const scratch = () => mkdtempSync(join(tmpdir(), "rho-cachehit-ab-"));

function writeHitProject(mainBody) {
  const project = join(scratch(), "app");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n');
  writeFileSync(join(project, "src", "main.rho"), `${STD_IMPORTS}\n\nfn main() -> i32 {\n${mainBody}  0\n}\n`);
  return project;
}

const loadavgSamples = [];
const noteLoad = () => loadavgSamples.push(Math.round(os.loadavg()[0] * 10) / 10);

// ---------------------------------------------------------------------------
// Leg 1 (hit): the cache hit path in isolation — warm
// rhoCachedProjectCompile lookups, both sides' cache modules in one process.
// ---------------------------------------------------------------------------

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { STD_ROOT } = await import("./common.mjs");
const { diskResolver: sharedDiskResolver } = await import("../tools/import-resolver.mjs");

const hitProjects = { old: writeHitProject('  println("cache-hit");\n'), new: writeHitProject('  println("cache-hit");\n') };
const hitCache = { old: await import(join(sides.old, "dist/cache.js")), new: await import(join(sides.new, "dist/cache.js")) };

const hitCompileOptions = (project) => ({
  path: join(project, "src", "main.rho"),
  resolve: sharedDiskResolver(),
  scopes: [{ dir: project, dependencies: [{ name: "std", root: STD_ROOT }] }],
});

// One lookup per side. The priming call expects the miss (the cold cache
// compiles exactly once and records); every timed call demands the hit —
// the stored bytes and the stat-validated (before: re-read and re-hashed)
// unit list.
function cacheLookup(side, expectHit) {
  const project = hitProjects[side];
  const file = join(project, "src", "main.rho");
  const source = readFileSync(file, "utf8");
  const outcome = hitCache[side].rhoCachedProjectCompile({
    file,
    source,
    manifestPath: null,
    manifestText: null,
    mode: "run",
    compile: () => {
      const fresh = compiler.compileProject(source, hitCompileOptions(project));
      if (!fresh.result.ok || fresh.result.wasm === undefined) throw new Error("the priming compile failed");
      return { ok: true, wasm: fresh.result.wasm, modules: fresh.modules };
    },
  });
  if (!outcome.ok) throw new Error(`the ${side} leg's lookup failed`);
  if (expectHit && outcome.hit !== true) throw new Error(`the ${side} leg's lookup missed (a warm session must hit)`);
  if (!expectHit && outcome.hit !== false) throw new Error(`the ${side} leg's priming lookup answered a hit (the cache must start cold)`);
  return outcome;
}

const hitLookup = (side) => cacheLookup(side, true);

const hitPriming = {};
const primingWasm = {};
{
  const stats = { old: hitCache.old.rhoCacheStats, new: hitCache.new.rhoCacheStats };
  for (const side of ["old", "new"]) {
    const beforeCompiles = stats[side].compiles;
    const t0 = performance.now();
    const first = cacheLookup(side, false);
    hitPriming[side] = Math.round(performance.now() - t0);
    if (stats[side].compiles - beforeCompiles !== 1) throw new Error("the priming lookup must compile exactly once");
    primingWasm[side] = sha(Buffer.from(first.wasm));
  }
}

const hitWalls = { old: [], new: [] };
const hitPairRatios = [];
{
  for (let i = 0; i < 3; i++) {
    hitLookup("old");
    hitLookup("new");
  }
  for (let round = 0; round < HIT_ROUNDS; round++) {
    const first = round % 2 === 0 ? "old" : "new";
    const second = first === "old" ? "new" : "old";
    const t0 = performance.now();
    const a = hitLookup(first);
    const t1 = performance.now();
    const b = hitLookup(second);
    const t2 = performance.now();
    hitWalls[first].push(t1 - t0);
    hitWalls[second].push(t2 - t1);
    // The pair ratio is always after/before, whichever ran first.
    hitPairRatios.push(first === "old" ? (t2 - t1) / (t1 - t0) : (t1 - t0) / (t2 - t1));
    // The deterministic gates, every round: the hit counters move exactly
    // once per side, and each side's served bytes are that side's own
    // priming bytes (the fixtures sit at different temp paths and the
    // emitter spells the module identity path into the name section, so
    // the cross-side byte compare is meaningless — per-side identity is
    // the load-bearing law).
    const stats = { old: hitCache.old.rhoCacheStats, new: hitCache.new.rhoCacheStats };
    if (stats[first].hits < round + 1 || stats[second].hits < round + 1) throw new Error("the hit counters must move once per side per round");
    if (sha(Buffer.from(a.wasm)) !== primingWasm[first] || sha(Buffer.from(b.wasm)) !== primingWasm[second]) {
      throw new Error("a hit answered bytes other than the priming compile's");
    }
    noteLoad();
  }
}
// The served unit lists must agree on layouts — paths relativized against
// each side's own fixture dir (the abs paths differ by construction) — and
// the lazy sources must materialize to the disk texts.
{
  const a = hitLookup("old");
  const b = hitLookup("new");
  const layoutOf = (outcome, project) =>
    outcome.units.map((u) => [u.path.slice(project.length), u.base, u.isRoot]);
  if (JSON.stringify(layoutOf(a, hitProjects.old)) !== JSON.stringify(layoutOf(b, hitProjects.new))) {
    throw new Error("the sides' unit layouts disagree");
  }
  for (const outcome of [a, b]) {
    for (const unit of outcome.units) {
      // The synthetic runtime modules (core.builtins, the core-raw
      // intrinsic) answer display paths no file backs — their served text
      // is the stored source, nothing to read from disk.
      if (!existsSync(unit.path)) continue;
      if (unit.source !== readFileSync(unit.path, "utf8")) throw new Error(`a served source differs from its disk file: ${unit.path}`);
    }
  }
}
console.log(
  `hit: before ${median(hitWalls.old).toFixed(2)} ms / after ${median(hitWalls.new).toFixed(2)} ms per lookup, median pair ratio ${median(hitPairRatios).toFixed(4)} (${HIT_ROUNDS} pairs)`,
);

// ---------------------------------------------------------------------------
// Leg 2 (dts): the declaration pass — 13 standalone
// writeStandaloneDeclarations compiles per walk, each pulling the std
// closure through its side's cache. This is the audit's amplification
// shape: per-unit lookups over overlapping closures.
// ---------------------------------------------------------------------------

const DTS_FILES = 12;
const dtsProjects = { old: join(scratch(), "app"), new: join(scratch(), "app") };
const dtsEmbed = { old: await import(join(sides.old, "dist/embed.js")), new: await import(join(sides.new, "dist/embed.js")) };

function writeDtsProject(project) {
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "rho.toml"), '[package]\nname = "app"\n');
  writeFileSync(
    join(project, "src", "util.rho"),
    ["pub fn stamp(n: i32) -> i32 {", "  n * 7 + 1", "}", ""].join("\n"),
  );
  for (let i = 0; i < DTS_FILES; i++) {
    writeFileSync(
      join(project, "src", `unit${i}.rho`),
      [
        STD_IMPORTS,
        `import "util" as u;`,
        "",
        `pub fn thing${i}(n: i32) -> i32 {`,
        `  u.stamp(n + ${i})`,
        "}",
        "",
      ].join("\n"),
    );
  }
  return project;
}
for (const side of ["old", "new"]) writeDtsProject(dtsProjects[side]);

const dtsFilesOf = (project) => [
  join(project, "src", "util.rho"),
  ...Array.from({ length: DTS_FILES }, (_, i) => join(project, "src", `unit${i}.rho`)),
];

const dtsOpts = (project) => ({
  host: "cli",
  mode: "release",
  config: join(project, "rho.toml"),
  stdSetting: "[dependencies] std = false in rho.toml",
  generator: "@play-rho/cli",
});

// One declaration-pass walk: every file compiles standalone through the
// cache and its .d.ts lands beside it (written only when the text changes).
// Awaited file by file — the build-start pass runs its compiles
// sequentially, and an un-awaited walk would time promise-firing only.
async function dtsWalk(side) {
  const project = dtsProjects[side];
  for (const file of dtsFilesOf(project)) {
    await dtsEmbed[side].writeStandaloneDeclarations(file, dtsOpts(project));
  }
}

// Prime: one full walk per side (compiles + records + writes). Every walked
// file must answer a .d.ts — a file that refuses silently would hollow the
// leg out. The walks await: an un-awaited walk would both race the priming
// check and time promise-firing only.
const dtsPriming = {};
for (const side of ["old", "new"]) {
  const t0 = performance.now();
  await dtsWalk(side);
  dtsPriming[side] = Math.round(performance.now() - t0);
  for (const file of dtsFilesOf(dtsProjects[side])) {
    if (!existsSync(`${file}.d.ts`)) throw new Error(`the ${side} side's priming walk wrote no declarations for ${file}`);
  }
}

const dtsWalls = { old: [], new: [] };
const dtsPairRatios = [];
for (let i = 0; i < 2; i++) {
  await dtsWalk("old");
  await dtsWalk("new");
}
for (let round = 0; round < DTS_ROUNDS; round++) {
  const first = round % 2 === 0 ? "old" : "new";
  const second = first === "old" ? "new" : "old";
  const t0 = performance.now();
  await dtsWalk(first);
  const t1 = performance.now();
  await dtsWalk(second);
  const t2 = performance.now();
  dtsWalls[first].push(t1 - t0);
  dtsWalls[second].push(t2 - t1);
  dtsPairRatios.push(first === "old" ? (t2 - t1) / (t1 - t0) : (t1 - t0) / (t2 - t1));
  noteLoad();
}
// The walks must have written identical declarations.
{
  for (const file of dtsFilesOf(dtsProjects.old)) {
    const rel = file.slice(dtsProjects.old.length);
    const twin = join(dtsProjects.new, rel);
    if (readFileSync(`${file}.d.ts`, "utf8") !== readFileSync(`${twin}.d.ts`, "utf8")) {
      throw new Error(`the sides' declarations disagree for ${rel}`);
    }
  }
}
console.log(
  `dts: before ${median(dtsWalls.old).toFixed(1)} ms / after ${median(dtsWalls.new).toFixed(1)} ms per walk, median pair ratio ${median(dtsPairRatios).toFixed(4)} (${DTS_ROUNDS} pairs)`,
);

// ---------------------------------------------------------------------------
// Leg 3 (run): warm `rho run` spawns — the run-cache warm wall driver's
// shape, the era CLI against the tree's CLI.
// ---------------------------------------------------------------------------

const runProjects = { old: writeHitProject('  println("cache-run");\n'), new: writeHitProject('  println("cache-run");\n') };

function runOnce(side) {
  const start = performance.now();
  const proc = spawnSync(process.execPath, [join(sides[side], "dist/cli.js"), "run"], {
    encoding: "utf8",
    cwd: runProjects[side],
    maxBuffer: 16 * 1024 * 1024,
  });
  const wall = performance.now() - start;
  if (proc.status !== 0 || proc.stdout !== "cache-run\n") {
    throw new Error(`the ${side} run leg failed (exit ${proc.status}, stdout ${JSON.stringify(proc.stdout)}):\n${proc.stderr}`);
  }
  return { wall, stdout: proc.stdout };
}

const runPriming = {};
for (const side of ["old", "new"]) {
  const t0 = performance.now();
  runOnce(side);
  runPriming[side] = Math.round(performance.now() - t0);
}

const runWalls = { old: [], new: [] };
const runPairRatios = [];
for (let i = 0; i < 2; i++) {
  runOnce("old");
  runOnce("new");
}
  for (let round = 0; round < RUN_ROUNDS; round++) {
    const first = round % 2 === 0 ? "old" : "new";
    const second = first === "old" ? "new" : "old";
    const t0 = performance.now();
    const a = runOnce(first);
    const t1 = performance.now();
    const b = runOnce(second);
    const t2 = performance.now();
    runWalls[first].push(t1 - t0);
    runWalls[second].push(t2 - t1);
    runPairRatios.push(first === "old" ? (t2 - t1) / (t1 - t0) : (t1 - t0) / (t2 - t1));
  if (a.stdout !== b.stdout) throw new Error("the sides' run outputs disagree");
  noteLoad();
}
console.log(
  `run: before ${median(runWalls.old).toFixed(0)} ms / after ${median(runWalls.new).toFixed(0)} ms per warm spawn, median pair ratio ${median(runPairRatios).toFixed(4)} (${RUN_ROUNDS} pairs)`,
);

// ---------------------------------------------------------------------------
// The record.
// ---------------------------------------------------------------------------

// The fixture's recorded closure shape, off the priming entry. The hit
// lookups run file-mode (no manifest), so the cache sits beside the
// source file, not beside the project root.
const shapeOf = (project) => {
  const cache = join(project, "src", ".rho-cache");
  const entryFile = readdirSync(cache).find((f) => f.endsWith(".json"));
  const entry = JSON.parse(readFileSync(join(cache, entryFile), "utf8"));
  let fileUnits = 0;
  let chars = 0;
  let stats = 0;
  let lengths = 0;
  for (const unit of entry.units) {
    if (typeof unit.source === "string") {
      chars += unit.source.length;
    } else {
      fileUnits++;
      if (typeof unit.n === "number") {
        chars += unit.n;
        lengths++;
      }
      if (unit.stat !== undefined) stats++;
    }
  }
  return { units: entry.units.length, fileUnits, totalChars: chars, withStat: stats, withLength: lengths };
};
const shapes = { old: shapeOf(hitProjects.old), new: shapeOf(hitProjects.new) };
// The closure the sides recorded must be the same shape: same unit count,
// same file-unit count. The char total is not cross-side comparable — the
// era entries record no lengths, so the old side's total counts only the
// synthetic sources' text. The new side's completeness gate (every file
// unit rides a verified stat and a recorded length) asserts the fixture
// exercises the fast path on all 57 closure files.
if (shapes.old.units !== shapes.new.units || shapes.old.fileUnits !== shapes.new.fileUnits) {
  throw new Error(`the sides' recorded closures differ: ${JSON.stringify(shapes)}`);
}
if (shapes.new.withStat !== shapes.new.fileUnits || shapes.new.withLength !== shapes.new.fileUnits) {
  throw new Error(`the new side's recorded closure is missing stat side-records: ${JSON.stringify(shapes.new)}`);
}

const loads = () => ({
  samples: loadavgSamples,
  median: median(loadavgSamples),
  first: loadavgSamples[0],
  last: loadavgSamples[loadavgSamples.length - 1],
});

const wallBlock = (walls, ratios, rounds) => ({
  before_ms: walls.old.map((x) => Math.round(x * 100) / 100),
  after_ms: walls.new.map((x) => Math.round(x * 100) / 100),
  before_median_ms: median(walls.old),
  after_median_ms: median(walls.new),
  before_min_ms: Math.min(...walls.old),
  after_min_ms: Math.min(...walls.new),
  median_pair_ratio: median(ratios),
  mean_pair_ratio: ratios.reduce((a, b) => a + b, 0) / ratios.length,
  pairs: rounds,
});

const record = {
  date: new Date().toISOString().slice(0, 10),
  lever:
    "the compile-cache hit path re-read and re-hashed the whole import closure per lookup — readHit did per recorded unit readFileSync + UTF-8 decode + sha256 on every lookup, amplified by the declaration pass whose per-unit standalone compiles each re-validated their overlapping std closure. The cure records, beside each file unit's content hash, the (mtimeMs, size, ctimeMs) stat the entry write verified against the content; a lookup whose fresh stat still matches trusts the unit without reading or hashing it and serves its text lazily, and every other shape falls to the full content hash, the exact law the cache always answered by. The ctime leg keeps the identity unforgable: mtime and size are userland-settable, so a same-size edit under a restored mtime would reproduce the pair a plain mtime+size key serves stale on — the kernel moves ctime on every write or metadata change and no userland call sets it",
  base: "the content-hash-only lookup law, measured as the pristine cli build of master 6f5ba5b1c (the merged master this lane rides; the lane's only source changes are cache.ts and cli.ts) at lab/.cachestat-old-dist, ridden in this same process beside the tree's build",
  post: "the stat fast path at the lane tree: verified (mtimeMs, size, ctimeMs) side-records + lazily-materialized served sources",
  machine: {
    node: process.version,
    cpu: `${os.cpus()[0].model} (darwin arm64)`,
    cores: os.cpus().length,
    load_note:
      "Parallel agent lanes share this machine, so every wall here is inflated and the load varies between rounds. Only the interleaved pair ratios are the verdict, never an absolute wall; the deterministic evidence (per-side hit counters, byte-identity gates) is recorded from the runs themselves.",
    ...loads(),
  },
  method: `Interleaved pairs, the sides alternating which runs first per round, all same-process except the run leg's spawns: hit = warm rhoCachedProjectCompile lookups over the std-importing fixture (${HIT_ROUNDS} pairs, each side's own rhoCacheStats naming exactly one hit per round and the served wasm held to the priming compile's bytes); dts = full writeStandaloneDeclarations walks over 13 std-closure-pulling files (${DTS_ROUNDS} pairs, the .d.ts bytes held identical across the sides); run = warm \`rho run\` spawns of the two CLIs (${RUN_ROUNDS} pairs, stdout identical and exit 0 per pair). The 1-minute load average is sampled between rounds. Priming walls recorded as context only.`,
  fixture: {
    description: "one std-importing project per leg and side (31 std imports pulling the recorded closure below), src/main.rho + rho.toml; the dts fixture adds src/util.rho + 12 unit files each spelling the same 31 imports and standalone-compiled through the cache (the audit's amplification shape: per-unit lookups over one shared closure)",
    recorded_closure: shapes.new,
    recorded_closure_old_side: { units: shapes.old.units, fileUnits: shapes.old.fileUnits, note: "the era entries record no lengths or stats, so only the counts are comparable" },
  },
  priming_ms: { hit: hitPriming, dts: dtsPriming, run: runPriming },
  hit_wall: wallBlock(hitWalls, hitPairRatios, HIT_ROUNDS),
  dts_wall: wallBlock(dtsWalls, dtsPairRatios, DTS_ROUNDS),
  run_wall: wallBlock(runWalls, runPairRatios, RUN_ROUNDS),
  evidence: {
    hit_counter_law: "each side's own rhoCacheStats moved exactly once per priming compile and once per warm lookup (asserted per round)",
    byte_identity: "each side's served wasm equaled that side's own priming compile's bytes on every hit round; the served unit layouts (path relativized to the fixture, base, isRoot) agreed across the sides and every served source materialized to its disk text; the declaration walks wrote identical .d.ts bytes; the run legs printed identical stdout",
    sides: "old = lab/.cachestat-old-dist (master 6f5ba5b1c's cli dist + std + rho-libs, node_modules linked to the tree's per-package links), new = packages/cli at the lane tree",
  },
  validity:
    "Only the within-record interleaved pair ratios are claims; the sides ran in one process (one load window per pair) with the first leg alternating per round. The hit leg isolates readHit; the dts leg measures the audit's amplification shape; the run leg reads through spawn noise (node boot + CLI start dominate) and is the conservative bound. Every wall is a loaded-machine floor.",
};

rmSync(dirname(hitProjects.old), { recursive: true, force: true });
rmSync(dirname(hitProjects.new), { recursive: true, force: true });
rmSync(dtsProjects.old, { recursive: true, force: true });
rmSync(dtsProjects.new, { recursive: true, force: true });
rmSync(dirname(runProjects.old), { recursive: true, force: true });
rmSync(dirname(runProjects.new), { recursive: true, force: true });

writeFileSync(jsonOut, `${JSON.stringify(record, null, 1)}\n`);
console.log(`recorded ${jsonOut}`);
console.log(
  JSON.stringify({
    hit_ratio: Math.round(record.hit_wall.median_pair_ratio * 1000) / 1000,
    dts_ratio: Math.round(record.dts_wall.median_pair_ratio * 1000) / 1000,
    run_ratio: Math.round(record.run_wall.median_pair_ratio * 1000) / 1000,
    load_1m_median: record.machine.median,
  }),
);
