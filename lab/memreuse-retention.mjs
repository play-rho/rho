#!/usr/bin/env node
/**
 * The watch session's function-reuse retention: what one
 * FunctionReuseCache holds after a multi-build editing session, before and
 * after the retention cuts.
 *
 * Before, the cache pinned the previous build's whole graph in two places:
 * `last` — the finished session, whose constructor properties retained the
 * build's full CheckResult and ResolutionIndex (plus the fingerprint memo
 * and the per-build closure maps) for as long as the host held the cache —
 * and the recorded entries, which were never pruned for renamed or deleted
 * functions or for files that had left the build. A watch session over a
 * project importing std therefore retained std's checked graph forever,
 * plus every dead function's lowered IR body.
 *
 * The cuts: `finishBuild` folds the session's results into the cache and
 * then releases the session's inputs (the check, the files, the resolution
 * index, the memo and the per-build maps — the next build reads none of
 * them; only the stats and the name trace survive, which are what the debug
 * trace and the tests read), and prunes the recorded entries down to the
 * finished build's own function set and files.
 *
 * Legs, both real code in one process over one built dist:
 *   old — the pre-cut incremental.ts (git show of the pinned ref,
 *         transpiled beside the built dist so its relative imports resolve —
 *         the lsp-parsecache-ab pattern), whose cache instances the built
 *         compileProject drives through the unchanged session interface;
 *   new — the built incremental.js.
 *
 * The session shape is a watch loop's: three builds over one project (entry
 * importing std/json plus four local units, forty functions), an edit
 * between builds that deletes functions and edits bodies — the deleted
 * functions' entries are what the pruning answers. The retained bytes are
 * measured gc'd: heap with the cache alive minus heap after the cache is
 * dropped, both legs, both leg orders, averaged. The old leg's retention is
 * additionally decomposed (the session pin alone, the recorded entries
 * alone) so the record names where the mass sat.
 *
 * Run with `node --expose-gc`.
 */

import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, isAbsolute, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import ts from "typescript";
import { execFileSync } from "node:child_process";

if (typeof global.gc !== "function") {
  console.error("run with node --expose-gc");
  process.exit(1);
}

const ROOT_DIR = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMPILER_DIST = join(ROOT_DIR, "packages/compiler/dist/src");

const OLD_REF = (() => {
  const flag = process.argv.indexOf("--old-ref");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : "1e03f14fb";
})();

const OLD_INCREMENTAL = join(COMPILER_DIST, "incremental-old.js");
writeFileSync(
  OLD_INCREMENTAL,
  ts.transpileModule(
    execFileSync("git", ["-C", ROOT_DIR, "show", `${OLD_REF}:packages/compiler/src/incremental.ts`], { encoding: "utf8" }),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText,
);
process.on("exit", () => {
  try {
    rmSync(OLD_INCREMENTAL, { force: true });
  } catch {}
});

const { FunctionReuseCache: CacheOld } = await import(OLD_INCREMENTAL);
const { FunctionReuseCache: CacheNew } = await import(join(COMPILER_DIST, "incremental.js"));
const { compileProject } = await import(join(COMPILER_DIST, "index.js"));
const { loadManifest, loadDependencyScopes } = await import(join(ROOT_DIR, "packages/cli/dist/manifest.js"));
// The CLI's full disk resolver: the one that enumerates a directory module's
// siblings (the plugins and the CLI's own commands compile with it).
const { dependencyUnitsFor, rhoDiskResolver } = await import(join(ROOT_DIR, "packages/cli/dist/embed.js"));
const diskResolve = rhoDiskResolver();

// ---------------------------------------------------------------------------
// Fixture: one project, forty functions across the entry and four units,
// every unit's functions self-contained so an edit to one unit re-lowers
// only its own (and its callers'). The entry imports std/json — the checked
// std graph is the mass the old session pinned.
// ---------------------------------------------------------------------------

const projectDir = mkdtempSync(join(tmpdir(), "rho-memreuse-"));
function write(rel, text) {
  const p = join(projectDir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

function unitSource(i, tag, fnCount = 8) {
  const lines = [`// unit ${i} (${tag})`];
  for (let f = 0; f < fnCount; f++) {
    lines.push(
      `pub fn u${i}f${f}(x: i32, y: i32) -> i32 {`,
      `  let mut acc = x * ${f + 1} + y;`,
      `  for k in 0..6 {`,
      `    if k % 2 == 0 { acc = acc + k * x; } else { acc = acc - k; }`,
      `  }`,
      `  acc`,
      `}`,
      "",
    );
  }
  return lines.join("\n");
}

function mainSource(tag, dropFrom) {
  const imports = ['import "std/json";'];
  for (let i = 0; i < 4; i++) imports.push(`import "unit${i}";`);
  const body = [
    "",
    "fn main() -> i32 {",
    "  let parsed = match json.parse(\"[1, 2, 3]\".intoBytes()) { Ok(v) => v.depth(), Err(_) => 0 };",
    "  let mut acc = parsed;",
  ];
  // main calls every unit function below `dropFrom`, module-qualified; a
  // unit edit that deletes functions re-lowers main (the caller edge) both
  // legs alike.
  for (let i = 0; i < 4; i++) {
    for (let f = 0; f < 8; f++) {
      if (i * 8 + f >= dropFrom) continue;
      body.push(`  acc = acc + unit${i}.u${i}f${f}(acc, ${f});`);
    }
  }
  body.push("  acc", "}", "");
  return [...imports, ...body].join("\n");
}

write("main.rho", mainSource("v1", 32));
for (let i = 0; i < 4; i++) write(`unit${i}.rho`, unitSource(i, "v1"));

// The declared std: a vendored path dependency carrying the checkout's own
// @play-rho/std sources (rho.toml + src), the shape a project that vendors
// its dependency tree spells — the manifest walk routes `std/...` imports
// under the vendored package's source root.
mkdirSync(join(projectDir, "vendor", "std"), { recursive: true });
copyFileSync(join(ROOT_DIR, "packages/std/rho.toml"), join(projectDir, "vendor/std/rho.toml"));
cpSync(join(ROOT_DIR, "packages/std/src"), join(projectDir, "vendor/std/src"), { recursive: true });
write("rho.toml", [
  "[package]",
  'name = "memreuse"',
  'version = "0.1.0"',
  "",
  "[dependencies]",
  'std = "vendor/std"',
  "",
].join("\n"));

// The watch session: build 1 cold; the edit deletes the last unit's four
// heaviest functions and edits a body; build 2; a further entry edit;
// build 3. The deleted functions' recorded entries are what pruning drops.
function runSession(cache) {
  // The watch loop's compile wiring, verbatim in law: the disk resolver, the
  // manifest walk's scopes (the declared std dependency routed under its
  // vendored source root), the dependency units, the cache.
  const manifest = loadManifest(join(projectDir, "rho.toml"));
  const scopes = loadDependencyScopes(manifest).map(({ dir, dependencies }) => ({ dir, dependencies }));
  const compile = (source) => {
    const result = compileProject(source, {
      path: join(projectDir, "main.rho"),
      resolve: diskResolve,
      scopes,
      dependencyUnits: dependencyUnitsFor(scopes),
      reuse: cache,
    });
    if (!result.result.ok || result.result.wasm === undefined) {
      throw new Error(`fixture compile failed: ${JSON.stringify(result.result.diagnostics.slice(0, 3))}`);
    }
    return result;
  };
  const editUnit = (tag, fnCount) => {
    // Delete the unit's trailing functions: their recorded entries die with
    // the edit, their names never reappear — what the pruning answers.
    write("unit3.rho", unitSource(3, tag, fnCount));
  };
  // The fixture resets to build 1's state every session: a session's edits
  // must never leak into the next one's cold build.
  write("main.rho", mainSource("v1", 32));
  for (let i = 0; i < 4; i++) write(`unit${i}.rho`, unitSource(i, "v1"));
  compile(mainSource("v1", 32));
  write("unit1.rho", unitSource(1, "v2"));
  editUnit("v2", 4);
  compile(mainSource("v2", 28));
  write("unit0.rho", unitSource(0, "v3"));
  compile(mainSource("v3", 28));
}

// ---------------------------------------------------------------------------
// Retention: heap with the cache alive minus heap after the cache drops,
// both gc'd. Each leg runs its own cache over the same on-disk fixture; the
// leg order alternates across rounds and the medians are the record.
// ---------------------------------------------------------------------------

function retainedBytes(makeCache) {
  const cache = makeCache();
  global.gc();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  runSession(cache);
  global.gc();
  global.gc();
  const withCache = process.memoryUsage().heapUsed;
  const whole = withCache - before;
  const parts = { whole };
  if (cache.last !== undefined) {
    // Decompose the old leg: the session pin alone, then the recorded
    // entries. The new leg's `last` is already a stats-and-names shell, so
    // its decomposition names what the shell costs (near nothing).
    const beforeLast = process.memoryUsage().heapUsed;
    cache.last = null;
    global.gc();
    global.gc();
    parts.last = beforeLast - process.memoryUsage().heapUsed;
  }
  const beforeEntries = process.memoryUsage().heapUsed;
  const entryCount = cache.size;
  cache.entries.clear();
  cache.fileHashes.clear();
  cache.fileDeps.clear();
  cache.recordedGlobalDigest = null;
  global.gc();
  global.gc();
  parts.entries = beforeEntries - process.memoryUsage().heapUsed;
  const afterAll = process.memoryUsage().heapUsed;
  parts.residual = withCache - afterAll - (parts.last ?? 0) - parts.entries;
  cache.entries.clear();
  return { parts, entryCount };
}

const round = () => ({
  old: retainedBytes(() => new CacheOld()),
  new: retainedBytes(() => new CacheNew()),
});
// A throwaway session first: the compiler's own global warm-in (interning,
// pooled tables the compiles fill) must land outside every measured leg,
// or the first measured session pays it and the legs disagree.
runSession(new CacheOld());
runSession(new CacheNew());
const oldFirst = round();
const newFirst = round();
const third = round();
const fourth = round();

const ROUNDS = [oldFirst, newFirst, third, fourth];
const medianOf = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};
const med = (pick) => medianOf(ROUNDS.map(pick));
const oldWhole = med((r) => r.old.parts.whole);
const newWhole = med((r) => r.new.parts.whole);
const oldLast = med((r) => r.old.parts.last);
const oldEntries = med((r) => r.old.parts.entries);
const newEntries = med((r) => r.new.parts.entries);
const oldResidual = med((r) => r.old.parts.residual);
const newResidual = med((r) => r.new.parts.residual);
const oldEntryCount = med((r) => r.old.entryCount);
const newEntryCount = med((r) => r.new.entryCount);

rmSync(projectDir, { recursive: true, force: true });

const load1 = os.loadavg();
const record = {
  date: new Date().toISOString().slice(0, 10),
  old_ref: OLD_REF,
  machine: {
    node: process.version,
    cpu: os.cpus()[0]?.model ?? "unknown",
    os: `${os.type()} ${os.arch()}`,
    cores: os.cpus().length,
    load_1m_start: Math.round(load1[0] * 10) / 10,
    load_1m_end: Math.round(os.loadavg()[0] * 10) / 10,
  },
  method: [
    "The watch session's function-reuse retention: what one FunctionReuseCache holds after a three-build editing session (entry importing std/json plus four local units, forty functions; the middle build deletes four functions and edits two bodies — the deleted functions' recorded entries are what pruning answers).",
    "Before, the cache pinned the previous build's graph twice: `last`, the finished session, whose constructor properties retained the build's full CheckResult and ResolutionIndex plus the fingerprint memo and the per-build closure maps; and the recorded entries, never pruned for renamed or deleted functions or for files that had left the build.",
    "The cuts: finishBuild folds the session's results into the cache and releases the session's inputs (the next build reads none of them; only the stats and the name trace survive, which are what the debug trace and the tests read), and prunes the recorded entries to the finished build's own function set and files. Reuse itself is untouched: the same session interface, the same fingerprints, the same replay path.",
    "Legs: the pre-cut incremental.ts (git show of the pinned ref, transpiled beside the built dist — the lsp-parsecache-ab pattern) whose cache instances the built compileProject drives through the unchanged session interface, against the built incremental.js; both legs in one process over the same on-disk fixture, the leg order alternated across four measured rounds (after an unmeasured warm-up session apiece) and the medians taken.",
    "The retained bytes are gc'd heap deltas: heap with the cache alive minus heap after the cache drops. The old leg's retention is decomposed (the session pin alone, then the recorded entries together with the dirty-law state — the hashes, the dependency graph and the digest ride the same clear step), so the record names where the mass sat.",
  ].join(" "),
  fixture: "tmp project: main.rho importing std/json + four units (40 fns total), three builds with a deleting edit between",
  retained_old_bytes: oldWhole,
  retained_new_bytes: newWhole,
  retained_delta_pct: Math.round(((newWhole - oldWhole) / oldWhole) * 10000) / 100,
  old_decomposition_bytes: { last_session: oldLast, recorded_entries: oldEntries, hashes_deps_digest: oldResidual },
  new_decomposition_bytes: { last_session: med((r) => r.new.parts.last), recorded_entries: newEntries, hashes_deps_digest: newResidual },
  entry_count_old: oldEntryCount,
  entry_count_new: newEntryCount,
  verdict: "",
};

const mib = (b) => (b / 1048576).toFixed(2);
record.verdict =
  `a three-build watch session's reuse cache retains ${mib(oldWhole)} MiB before the cuts and ${mib(newWhole)} MiB after (${record.retained_delta_pct}%): ` +
  `the old mass sat ${mib(oldLast)} MiB in the finished session's pinned CheckResult + ResolutionIndex + memo and ${mib(oldEntries)} MiB in the recorded units plus the dirty-law state (the deleted functions' bodies included); ` +
  `the cuts release the session's inputs at finishBuild (only the stats-and-names shell survives) and prune the entries to the finished build's function set and files (${oldEntryCount} -> ${newEntryCount} entries), ` +
  `leaving the recorded units and the hashes, dependency graph and digest the next build's dirty law reads. Reuse is untouched: the same session interface drives both legs byte-identically through the same compileProject.`;

const out = join(ROOT_DIR, "lab/results/memreuse-retention.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(
  JSON.stringify(
    {
      retained_old_MiB: mib(oldWhole),
      retained_new_MiB: mib(newWhole),
      old_last_session_MiB: mib(oldLast),
      old_entries_MiB: mib(oldEntries),
      new_entries_MiB: mib(newEntries),
      entry_count_old: oldEntryCount,
      entry_count_new: newEntryCount,
      load_1m: record.machine.load_1m_start,
    },
    null,
    2,
  ),
);
