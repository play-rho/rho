#!/usr/bin/env node
/**
 * Interleaved A/B for the LSP analysis job's parsed-module supply: the
 * per-keystroke parse of the unchanged import closure.
 *
 * After the reuse landing (lab/results/lsp-analysis-reuse.json) a keystroke
 * pays ONE load of the import closure — but the load still re-lexes and
 * re-parses every imported unit whose text did not move, and only the open
 * buffer's own text did. The change gives the compiler's loader a
 * `parsedModules` supply: the session cache of imported units' parse
 * results, consulted before the parse and refilled by the loader's own
 * fresh parses, every entry validated against the served text. The check
 * itself still runs; only the parse of an unchanged unit is skipped.
 *
 * Legs, both real code in one process over one built dist:
 *   old — the pre-supply `analysisJob.ts` (git show of the pinned ref,
 *         transpiled beside the built dist so its relative imports resolve —
 *         the lsp-analysis-ab pattern); its io carries no supply;
 *   new — the built `analysisJob.js`, its io carrying the bounded
 *         `createParsedModuleCache()` the session would hold, persistent
 *         across rounds exactly as the server's cache is across keystrokes.
 *
 * The driver alternates which leg runs first every round (the paired-ratio
 * verdict: uniform load cancels between the legs of a pair; only the ratio
 * is the verdict, never an absolute wall). Legs:
 *
 *   keystroke  — the reuse record's shape: a root importing std/json, a
 *                directory module, util.rho and N generated units, its text
 *                changed per round; the whole closure unchanged (N = 24).
 *   parse_only — the same keystroke wall swept over N (4, 12, 24, 48): the
 *                check work is identical on both sides, so the pair ratio
 *                isolates the parse of the N unchanged imports.
 *   dependents — the reanalyzeDependentsOf shape: the root's text fixed,
 *                one imported unit's text changed per round; only that unit
 *                re-parses on the new leg.
 *
 * Honesty gates before any timing: a fingerprint check pins the two legs to
 * equal published diagnostics (spans included), imported groups and table
 * sizes; the timed rounds assert the new leg's cache records nothing on the
 * keystroke legs (every unit rode the cache — the wall delta IS the parse
 * elimination) and exactly one record per round on the dependents leg (the
 * moved unit, parsed once).
 *
 * Retention: the cache's own mass is measured gc'd after priming over the
 * N=24 closure, and the six-document retention rides the reuse record's
 * shape. Run with `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, unlinkSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import ts from "typescript";
import { execFileSync } from "node:child_process";

const ROOT_DIR = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LSP_DIST = join(ROOT_DIR, "packages/lsp/dist/src");

// The old leg's source: the pre-supply analysis job, pinned by ref (the
// composite this tree started from) and overridable for a retake.
const OLD_REF = (() => {
  const flag = process.argv.indexOf("--old-ref");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : "806e49a24";
})();

const OLD_JOB = join(LSP_DIST, "analysisJob-old.js");
writeFileSync(
  OLD_JOB,
  ts.transpileModule(
    execFileSync("git", ["-C", ROOT_DIR, "show", `${OLD_REF}:packages/lsp/src/analysisJob.ts`], { encoding: "utf8" }),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText,
);
process.on("exit", () => {
  try {
    unlinkSync(OLD_JOB);
  } catch {}
});

const { runAnalysis: runAnalysisOld } = await import(OLD_JOB);
const newJob = await import(join(LSP_DIST, "analysisJob.js"));
const { runAnalysis: runAnalysisNew, createParsedModuleCache } = newJob;
const { projectScopesFor } = await import(join(LSP_DIST, "manifest.js"));

// ---------------------------------------------------------------------------
// Fixture: one project, a root importing std/json (a seven-file directory
// module), a local directory module, util.rho, and N generated file units.
// The parse_only leg sweeps N; the primary legs ride N = 24.
// ---------------------------------------------------------------------------

const N_VALUES = [4, 12, 24, 48];
const PRIMARY_N = 24;

const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-parsecache-"));
function write(rel, text) {
  const p = join(projectDir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
write("util.rho", [
  "pub fn twice(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
  "pub fn label(x: i32) -> string {",
  "  \"v\" + str(x)",
  "}",
  "",
].join("\n"));
write("shapes/mod.rho", [
  "pub fn area(w: i32, h: i32) -> i32 {",
  "  scale(w * h)",
  "}",
  "",
].join("\n"));
write("shapes/geom.rho", [
  "pub fn scale(x: i32) -> i32 {",
  "  x * 100",
  "}",
  "",
].join("\n"));
// The generated units: a few pub fns each, enough source that a parse is a
// parse (dozens of statements), none importing anything.
function unitSource(i) {
  const lines = [
    `// generated unit ${i}: the parse_only sweep's unchanged mass`,
    "pub struct P" + i + " {",
    "  a: i32,",
    "  b: i32,",
    "}",
    "",
  ];
  for (let f = 0; f < 6; f++) {
    lines.push(
      `pub fn f${i}_${f}(x: i32, y: i32) -> i32 {`,
      `  let p = P${i} { a: x + ${f}, b: y * ${f + 1} };`,
      `  let mut acc = p.a;`,
      `  for k in 0..8 {`,
      `    if k % 2 == 0 { acc = acc + k * p.b; } else { acc = acc - k; }`,
      `  }`,
      `  acc`,
      `}`,
      "",
    );
  }
  lines.push(`pub fn top${i}(x: i32) -> i32 {`, `  f${i}_0(x, x + 1) + f${i}_1(x, 2)`, `}`, "");
  return lines.join("\n");
}
for (const n of N_VALUES) {
  for (let i = 0; i < n; i++) write(`unit${i}.rho`, unitSource(i));
}

function rootSource(n, tag) {
  const imports = ['import "std/json";', 'import "shapes";', 'import "util";'];
  for (let i = 0; i < n; i++) imports.push(`import "unit${i}";`);
  const body = [
    "",
    `fn main${tag}() -> i32 {`,
    `  let packed = util.twice(${10 + n});`,
    `  let mut acc = packed + shapes.area(2, 3);`,
    `  for i in 0..${Math.max(1, n)} {`,
    `    acc = acc + unit0.top0(i);`,
    ...(n > 1 ? [`    acc = acc + unit${n - 1}.top${n - 1}(i);`] : []),
    `  }`,
    `  acc`,
    `}`,
    "",
  ];
  return [...imports, ...body].join("\n");
}

for (const n of N_VALUES) write(`main${n}.rho`, rootSource(n, n));

// ---------------------------------------------------------------------------
// The resolver: the production inline law, served from a warmed map (the
// keystroke in production answers from the mtime-keyed read cache, so no
// disk I/O belongs in the timed region beyond what both legs pay alike).
// The lsp-analysis-ab resolver, verbatim in law.
// ---------------------------------------------------------------------------

const warmed = new Map();
function warm(path) {
  if (warmed.has(path)) return warmed.get(path);
  if (!existsSync(path)) {
    warmed.set(path, null);
    return null;
  }
  warmed.set(path, readFileSync(path, "utf8"));
  return warmed.get(path);
}
function rhoSiblings(dir) {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".rho") && n !== "mod.rho" && !n.endsWith(".test.rho"))
      .sort();
  } catch {
    return [];
  }
}
/** The resolver law over a source map: `map` is the warmed global by
 * default; the dependents leg overlays one moved unit's text per round. */
function resolverFor(onServe, map = warmed) {
  const read = (path) => {
    if (map.has(path)) return map.get(path);
    return warm(path);
  };
  return (path, importingFile) => {
    if (importingFile === "<root>") return null;
    const baseDir = dirname(pathResolve(importingFile));
    const candidate = pathResolve(baseDir, path);
    const text = read(candidate);
    if (text === null || text === undefined) {
      onServe(candidate, { kind: "absent" });
      return null;
    }
    onServe(candidate, { kind: "disk", mtimeMs: 1 });
    const display = candidate.split(sep).join("/");
    if (basename(candidate) !== "mod.rho") {
      return { source: text, display };
    }
    const dir = dirname(candidate);
    const files = [{ path: display, source: text }];
    for (const name of rhoSiblings(dir)) {
      const sibling = read(join(dir, name));
      if (sibling !== null && sibling !== undefined) {
        files.push({ path: join(dir, name).split(sep).join("/"), source: sibling });
        onServe(join(dir, name), { kind: "disk", mtimeMs: 1 });
      } else {
        onServe(join(dir, name), { kind: "absent" });
      }
    }
    return { entry: display, files };
  };
}

const scopes = projectScopesFor(join(projectDir, `main${PRIMARY_N}.rho`));
const rootPathOf = (n) => join(projectDir, `main${n}.rho`);

function specFor(n, text) {
  return {
    rootPath: rootPathOf(n),
    rootText: text,
    scopes,
    lintAll: false,
  };
}

/** A put-counting wrapper over the session cache: the timed legs' honesty
 * gate asserts exactly what each shape must record. */
function counted(cache) {
  const puts = [];
  return {
    puts,
    supply: {
      get: (path) => cache.get(path),
      put: (path, entry) => {
        puts.push(path);
        cache.put(path, entry);
      },
    },
  };
}

function ioFor(supply, resolve) {
  return {
    io: {
      resolve: resolve ?? resolverFor(() => {}),
      onServe: () => {},
      ...(supply !== undefined ? { parsedModules: supply } : {}),
      checkpoint: () => {},
    },
  };
}

// ---------------------------------------------------------------------------
// Sanity: both legs answer the same program (the new leg on a cold cache —
// correctness cannot depend on warmth). Spans included: the supply must
// replay a unit's diagnostics and import spans at the exact offsets a fresh
// parse produces.
// ---------------------------------------------------------------------------

function contentFingerprint(result) {
  if (result.status !== "ok") return result.status;
  return {
    published: result.published.map((d) => [d.message, d.start, d.end, d.code]),
    groups: result.importedGroups.map((g) => [g.path.split("/").pop(), g.diagnostics.length]),
    diag: result.state.diagnostics.map((d) => [d.message, d.start, d.end]),
    items: result.state.module.items.length,
    fns: result.state.analysis?.functions?.size ?? -1,
    modules: (result.state.project?.modules ?? []).map((m) => [
      m.path,
      m.base,
      m.imports.map((i) => [i.path, i.span.start]),
    ]),
  };
}

{
  const cache0 = createParsedModuleCache();
  const spec = specFor(PRIMARY_N, rootSource(PRIMARY_N, PRIMARY_N));
  const oldResult = runAnalysisOld(spec, ioFor().io);
  const newResult = runAnalysisNew(spec, ioFor(cache0).io);
  const a = JSON.stringify(contentFingerprint(oldResult));
  const b = JSON.stringify(contentFingerprint(newResult));
  if (a !== b) {
    console.error(`LEGS DISAGREE\nold: ${a.slice(0, 400)}\nnew: ${b.slice(0, 400)}`);
    process.exit(1);
  }
  console.log(`legs agree: ${a.length}-byte fingerprint (spans included)`);
}

// ---------------------------------------------------------------------------
// The wall legs: interleaved pairs, the median of the paired ratios is the
// verdict. Each round times one pair — old then new on even rounds, new
// then old on odd rounds — each leg on its own near-identical keystroke,
// exactly the reuse record's driver shape.
// ---------------------------------------------------------------------------

const median = (xs) => {
  const s = [...xs].sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * One wall leg. `roundSpec(i, warm)` answers the round's spec (the warm-up
 * rounds share one text; the timed rounds keystroke per round).
 * `cache` is the leg's session cache, persistent across rounds.
 */
function wallLeg(label, { warm, rounds, roundSpec, cache }) {
  const countedNew = counted(cache);
  for (let i = 0; i < warm; i++) {
    const spec = roundSpec(i, true);
    runAnalysisOld(spec, ioFor().io);
    runAnalysisNew(spec, ioFor(countedNew.supply).io);
  }
  const putsAtTimedStart = countedNew.puts.length;
  const oldSamples = [];
  const newSamples = [];
  const pairRatios = [];
  for (let i = 0; i < rounds; i++) {
    const specOld = roundSpec(i, false);
    const specNew = roundSpec(i, false);
    const oldFirst = i % 2 === 0;
    const tA = performance.now();
    if (oldFirst) {
      runAnalysisOld(specOld, ioFor().io);
      const tB = performance.now();
      runAnalysisNew(specNew, ioFor(countedNew.supply).io);
      const tC = performance.now();
      oldSamples.push(tB - tA);
      newSamples.push(tC - tB);
    } else {
      runAnalysisNew(specNew, ioFor(countedNew.supply).io);
      const tB = performance.now();
      runAnalysisOld(specOld, ioFor().io);
      const tC = performance.now();
      newSamples.push(tB - tA);
      oldSamples.push(tC - tB);
    }
    pairRatios.push(newSamples[newSamples.length - 1] / oldSamples[oldSamples.length - 1]);
  }
  return {
    label,
    record: {
      old_median_ms: median(oldSamples),
      new_median_ms: median(newSamples),
      old_min_ms: Math.min(...oldSamples),
      new_min_ms: Math.min(...newSamples),
      median_pair_ratio: median(pairRatios),
      mean_pair_ratio: pairRatios.reduce((a, b) => a + b, 0) / pairRatios.length,
      rounds,
    },
    putsDuringTimed: countedNew.puts.slice(putsAtTimedStart),
    oldSamples,
    newSamples,
    pairRatios,
  };
}

// The session cache the primary legs share (one cache, like one session).
const sessionCache = createParsedModuleCache();

// --- keystroke: the reuse record's shape at N = 24 -------------------------

const WARM = 4;
const ROUNDS = 24;
const keystroke = wallLeg("keystroke", {
  warm: WARM,
  rounds: ROUNDS,
  roundSpec: (i, warmUp) =>
    specFor(PRIMARY_N, warmUp ? rootSource(PRIMARY_N, PRIMARY_N) : `${rootSource(PRIMARY_N, PRIMARY_N)}// k${i}\n`),
  cache: sessionCache,
});
const keystrokePuts = keystroke.putsDuringTimed.length;
if (keystrokePuts !== 0) {
  console.error(`HONESTY GATE: the keystroke leg recorded ${keystrokePuts} parses on timed rounds (expected 0)`);
  process.exit(1);
}
console.log("keystroke:", JSON.stringify({
  old_median_ms: Math.round(keystroke.record.old_median_ms * 10) / 10,
  new_median_ms: Math.round(keystroke.record.new_median_ms * 10) / 10,
  median_pair_ratio: Math.round(keystroke.record.median_pair_ratio * 1000) / 1000,
}));

// --- parse_only: the same wall swept over N ---------------------------------

const parseOnly = [];
for (const n of N_VALUES) {
  // Each N rides its own cache so the sweep's legs cannot cross-warm.
  const leg = wallLeg(`parse_only@N=${n}`, {
    warm: 3,
    rounds: 16,
    roundSpec: (i, warmUp) =>
      specFor(n, warmUp ? rootSource(n, n) : `${rootSource(n, n)}// k${i}\n`),
    cache: createParsedModuleCache(),
  });
  if (leg.putsDuringTimed.length !== 0) {
    console.error(`HONESTY GATE: parse_only@N=${n} recorded ${leg.putsDuringTimed.length} parses on timed rounds (expected 0)`);
    process.exit(1);
  }
  parseOnly.push({
    n,
    old_median_ms: leg.record.old_median_ms,
    new_median_ms: leg.record.new_median_ms,
    old_min_ms: leg.record.old_min_ms,
    new_min_ms: leg.record.new_min_ms,
    median_pair_ratio: leg.record.median_pair_ratio,
    mean_pair_ratio: leg.record.mean_pair_ratio,
    rounds: leg.record.rounds,
  });
  console.log(`parse_only@N=${n}: ratio ${Math.round(leg.record.median_pair_ratio * 1000) / 1000}`);
}

// --- dependents: root fixed, one import's text moves per round --------------

const dependents = (() => {
  const cache = createParsedModuleCache();
  const countedNew = counted(cache);
  const warmRounds = 3;
  const rounds = 16;
  const spec = specFor(PRIMARY_N, rootSource(PRIMARY_N, PRIMARY_N));
  // Prime the warmed map over the whole fixture (the unit files were read
  // for the earlier legs; the moved unit's overlay copies this map).
  for (let i = 0; i < warmRounds; i++) {
    runAnalysisOld(spec, ioFor().io);
    runAnalysisNew(spec, ioFor(countedNew.supply).io);
  }
  const oldSamples = [];
  const newSamples = [];
  const pairRatios = [];
  const putsAtTimedStart = countedNew.puts.length;
  // The moved texts accumulate: each round's edit lands on the LAST text
  // the resolver serves for that unit, exactly as an open buffer's edits do
  // — a reverted unit would churn its cache entry like a real edit would.
  const movedTexts = new Map();
  for (let i = 0; i < rounds; i++) {
    // The moved unit rotates: its text changes this round, the root and the
    // rest of the closure stand still — the reanalyzeDependentsOf shape.
    const moved = i % PRIMARY_N;
    const movedText = (movedTexts.get(moved) ?? unitSource(moved)).replace(
      /(moved r\d+:|generated unit \d+:)/,
      `moved r${i}:`,
    );
    movedTexts.set(moved, movedText);
    const roundMap = new Map(warmed);
    for (const [unit, text] of movedTexts) roundMap.set(join(projectDir, `unit${unit}.rho`), text);
    const resolve = resolverFor(() => {}, roundMap);
    const oldFirst = i % 2 === 0;
    const runOne = (runner, supply) => {
      const t0 = performance.now();
      const result = runner(spec, ioFor(supply, resolve).io);
      const t1 = performance.now();
      if (result.status !== "ok") throw new Error("dependents leg failed");
      return t1 - t0;
    };
    if (oldFirst) {
      const tOld = runOne(runAnalysisOld, undefined);
      const tNew = runOne(runAnalysisNew, countedNew.supply);
      oldSamples.push(tOld);
      newSamples.push(tNew);
    } else {
      const tNew = runOne(runAnalysisNew, countedNew.supply);
      const tOld = runOne(runAnalysisOld, undefined);
      newSamples.push(tNew);
      oldSamples.push(tOld);
    }
    pairRatios.push(newSamples[newSamples.length - 1] / oldSamples[oldSamples.length - 1]);
  }
  const putsDuringTimed = countedNew.puts.slice(putsAtTimedStart);
  if (putsDuringTimed.length !== rounds) {
    console.error(`HONESTY GATE: the dependents leg recorded ${putsDuringTimed.length} parses over ${rounds} rounds (expected exactly one per round — the moved unit)`);
    process.exit(1);
  }
  const record = {
    old_median_ms: median(oldSamples),
    new_median_ms: median(newSamples),
    old_min_ms: Math.min(...oldSamples),
    new_min_ms: Math.min(...newSamples),
    median_pair_ratio: median(pairRatios),
    mean_pair_ratio: pairRatios.reduce((a, b) => a + b, 0) / pairRatios.length,
    rounds,
  };
  console.log("dependents:", JSON.stringify({
    old_median_ms: Math.round(record.old_median_ms * 10) / 10,
    new_median_ms: Math.round(record.new_median_ms * 10) / 10,
    median_pair_ratio: Math.round(record.median_pair_ratio * 1000) / 1000,
  }));
  return record;
})();

// ---------------------------------------------------------------------------
// Retention: the cache's own mass after priming over the N=24 closure, and
// the six-document retention the reuse record's shape rides.
// ---------------------------------------------------------------------------

const cacheMass = (() => {
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const cache = createParsedModuleCache();
  // A warm session: analyze the N=24 root twice (prime, then consume).
  runAnalysisNew(specFor(PRIMARY_N, rootSource(PRIMARY_N, PRIMARY_N)), ioFor(cache).io);
  runAnalysisNew(specFor(PRIMARY_N, `${rootSource(PRIMARY_N, PRIMARY_N)}// k\n`), ioFor(cache).io);
  const entries = cache.size;
  global.gc();
  global.gc();
  const after = process.memoryUsage().heapUsed;
  const delta = after - before;
  console.log(`cache mass: ${(delta / 1048576).toFixed(2)} MiB over ${entries} entries`);
  return { bytes: delta, entries };
})();

function measureRetention(runner, orderName, cache) {
  const retained = [];
  global.gc();
  const before = process.memoryUsage().heapUsed;
  for (let d = 0; d < 6; d++) {
    const result = runner(specFor(PRIMARY_N, `${rootSource(PRIMARY_N, PRIMARY_N)}// doc${d}\n`), ioFor(cache).io);
    if (result.status !== "ok") throw new Error("retention leg failed");
    retained.push(result.state);
  }
  global.gc();
  global.gc();
  const after = process.memoryUsage().heapUsed;
  const delta = after - before;
  console.log(`retention ${orderName}: ${(delta / 1048576).toFixed(2)} MiB retained for 6 docs`);
  retained.length = 0;
  global.gc();
  return delta;
}

const retentionOldFirst = (() => {
  const o = measureRetention(runAnalysisOld, "old-first(old)");
  const c = createParsedModuleCache();
  const n = measureRetention(runAnalysisNew, "old-first(new)", c);
  return { o, n };
})();
const retentionNewFirst = (() => {
  const c = createParsedModuleCache();
  const n = measureRetention(runAnalysisNew, "new-first(new)", c);
  const o = measureRetention(runAnalysisOld, "new-first(old)");
  return { o, n };
})();

const retentionOldBytes = Math.round((retentionOldFirst.o + retentionNewFirst.o) / 2);
const retentionNewBytes = Math.round((retentionOldFirst.n + retentionNewFirst.n) / 2);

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
    "After the reuse landing one keystroke pays one load of the import closure; the remaining per-keystroke cost is the lex+parse of every unchanged imported unit. The change gives the compiler's loader a parsedModules supply (ProjectOptions.parsedModules): a bounded host cache of units' parse results, consulted before the parse and refilled by the loader's own fresh parses, every entry validated against the exact served text and the build's cfg vocabulary — the check still runs, only the unchanged units' parse is skipped.",
    "Legs: the pre-supply analysisJob.ts (git show of the pinned ref, transpiled beside the built dist — the lsp-analysis-ab pattern) against the built analysisJob.js whose io carries the bounded createParsedModuleCache() the session would hold, both driven through the same warmed resolver in one process: a root importing std/json (a seven-file directory module) plus shapes (a directory module), util.rho and N generated units.",
    "The keystroke leg rides the reuse record's shape at N = 24 (root text changed per round, whole closure unchanged). The parse_only leg sweeps N = 4, 12, 24, 48 over the same wall — the check work is identical on both sides, so the pair ratio isolates the unchanged imports' parse. The dependents leg rides the reanalyzeDependentsOf shape (root text fixed, one imported unit's text changed per round). The verdict everywhere is the median of interleaved PAIRED ratios (which leg runs first alternates per round), which cancels uniform external load; absolute walls under the observed load are floors.",
    "Honesty gates before the ratios: a fingerprint check pins the legs to equal published diagnostics (spans included), imported groups, module bases and table sizes; the timed rounds assert the supply records nothing on the keystroke legs (the wall delta IS the parse elimination) and exactly one record per round on the dependents leg (the moved unit, parsed once). The cache's own mass is measured gc'd after priming over the N=24 closure; the six-document retention rides the reuse record's shape, both leg orders, averaged.",
  ].join(" "),
  fixture: "tmp project: roots importing std/json + shapes (dir module) + util.rho + N generated units, N in 4/12/24/48",
  keystroke: keystroke.record,
  parse_only: parseOnly,
  dependents,
  cache_mass_bytes: cacheMass.bytes,
  cache_mass_entries: cacheMass.entries,
  retention_old_bytes: retentionOldBytes,
  retention_new_bytes: retentionNewBytes,
  retention_delta_pct: Math.round(((retentionNewBytes - retentionOldBytes) / retentionOldBytes) * 10000) / 100,
  verdict: "",
};

// The retention sentence states whichever direction the six-document shape
// moved: the supply's entries ride the session, so the new side may retain
// more — the bounded cache's own mass, the cap its ceiling — and the verdict
// must name that cost as plainly as a saving.
const retentionDiffMiB = Math.abs(retentionOldBytes - retentionNewBytes) / 1048576;
const retentionPhrase =
  record.retention_delta_pct > 0
    ? `six open documents retain ${retentionDiffMiB.toFixed(2)} MiB more (${record.retention_delta_pct}%) — the bounded supply's own mass riding the session, the capacity cap its ceiling`
    : `six open documents retain ${retentionDiffMiB.toFixed(2)} MiB less (${Math.abs(record.retention_delta_pct)}%)`;

record.verdict =
  `the parse of the unchanged closure leaves the keystroke: the reuse record's N=24 shape runs at ${record.keystroke.median_pair_ratio.toFixed(3)}x the old wall (median paired ratio; mean ${record.keystroke.mean_pair_ratio.toFixed(3)}x), the parse_only sweep holds the shape across N (4/12/24/48 units: ${parseOnly.map((p) => p.median_pair_ratio.toFixed(3)).join(" / ")}x — the eliminated parse grows with the unchanged mass (${parseOnly.map((p) => (p.old_median_ms - p.new_median_ms).toFixed(1)).join(" → ")} ms median walls' delta), the fixed check work diluting the pair ratio as N grows), and the dependents shape (root fixed, one import moved per round) runs at ${record.dependents.median_pair_ratio.toFixed(3)}x with exactly one parse per round on the moved unit; the supply's own mass is ${(cacheMass.bytes / 1048576).toFixed(2)} MiB for ${cacheMass.entries} entries (bounded at the session cap), and ${retentionPhrase}.`;

const out = join(ROOT_DIR, "lab/results/lsp-parsecache-ab.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(JSON.stringify({
  keystroke_median_pair_ratio: record.keystroke.median_pair_ratio,
  parse_only_ratios: parseOnly.map((p) => p.median_pair_ratio),
  dependents_median_pair_ratio: record.dependents.median_pair_ratio,
  retention_old_MiB: Math.round(retentionOldBytes / 104857.6) / 10,
  retention_new_MiB: Math.round(retentionNewBytes / 104857.6) / 10,
  cache_mass_MiB: Math.round(cacheMass.bytes / 104857.6) / 10,
  load_1m: record.machine.load_1m_start,
}, null, 2));
