#!/usr/bin/env node
/**
 * Interleaved A/B for the LSP analysis job's second full load.
 *
 * Per keystroke the analysis job used to run the import closure through the
 * compiler TWICE — the project check, then the query analysis' resolved
 * `check`, which funnels through the same loader (every unit re-parsed,
 * the merged program re-checked). The change hands the project check's own
 * result to the query analysis, so one keystroke pays one load.
 *
 * Legs, both real code in one process:
 *   old — HEAD's `analysisJob.ts` (git show), transpiled beside the built
 *         dist so its relative imports resolve (the transpiled-snapshot-beside-the-dist pattern);
 *   new — the built `analysisJob.js` with the reuse.
 *
 * The driver alternates which leg runs first every round over a std-importing
 * root whose text changes per round (a keystroke), all legs answering through
 * one warmed resolver (the production keystroke serves imports from the
 * mtime-keyed read cache, so no disk I/O belongs in the timed region). The
 * verdict is the median of the PAIRED ratios — uniform load cancels between
 * the legs of a pair; only the ratio is the verdict, never an absolute wall.
 *
 * Retention and peak-heap legs measure what N open documents of one project
 * keep alive (the server retains each document's AnalysisDoc) and what one
 * analysis allocates at its peak — the same allocations the worker thread
 * makes, measured in this process where they are observable. Run with
 * `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, unlinkSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import ts from "typescript";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LSP_DIST = join(ROOT, "packages/lsp/dist/src");

// The old leg's ref: HEAD by default (the committed record was taken when
// HEAD was the pre-reuse tree), overridable so a retake from a later tree
// can pin the era explicitly (--old-ref <commit>).
const OLD_REF = (() => {
  const flag = process.argv.indexOf("--old-ref");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : "HEAD";
})();

// The old leg: the pinned ref's analysis job, transpiled beside the built
// module so `./analysis/index.js` and `@play-rho/compiler` resolve exactly
// as the new leg's do.
const OLD_JOB = join(LSP_DIST, "analysisJob-old.js");
writeFileSync(
  OLD_JOB,
  ts.transpileModule(await readFileFromGit(`packages/lsp/src/analysisJob.ts`, OLD_REF), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText,
);
process.on("exit", () => {
  try {
    unlinkSync(OLD_JOB);
  } catch {}
});

async function readFileFromGit(rel, ref) {
  const { execFileSync } = await import("node:child_process");
  return execFileSync("git", ["-C", ROOT, "show", `${ref}:${rel}`], { encoding: "utf8" });
}

const { runAnalysis: runAnalysisOld } = await import(OLD_JOB);
const { runAnalysis: runAnalysisNew } = await import(join(LSP_DIST, "analysisJob.js"));
const { projectScopesFor } = await import(join(LSP_DIST, "manifest.js"));

// ---------------------------------------------------------------------------
// Fixture: a project whose roots import std/json (a seven-file directory
// module) plus a local directory module and a local file module.
// ---------------------------------------------------------------------------

const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-ab-"));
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
  'mod geom;',
  "",
  "pub fn area(w: i32, h: i32) -> i32 {",
  "  geom.scale(w * h)",
  "}",
  "",
].join("\n"));
write("shapes/geom.rho", [
  "pub fn scale(x: i32) -> i32 {",
  "  x * 100",
  "}",
  "",
].join("\n"));

const roots = [];
for (let i = 0; i < 6; i++) {
  const text = [
    'import "std/json";',
    'import "shapes";',
    'import "util";',
    "",
    `fn main${i}() -> i32 {`,
    `  let packed = util.twice(${10 + i});`,
    "  packed + shapes.area(2, 3)",
    "}",
    "",
  ].join("\n");
  write(`main${i}.rho`, text);
  roots.push({ name: `main${i}.rho`, text });
}

// ---------------------------------------------------------------------------
// The resolver: the production inline law, served from a warmed map (the
// keystroke in production answers from the mtime-keyed read cache, so the
// timed region holds no disk reads). mod.rho probes answer the whole
// directory module — entry first, then the sorted sibling units — exactly
// as the server's overlayAnswer spells it.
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
function resolverFor(onServe) {
  return (path, importingFile) => {
    if (importingFile === "<root>") return null;
    const baseDir = dirname(pathResolve(importingFile));
    const candidate = pathResolve(baseDir, path);
    const text = warm(candidate);
    if (text === null) {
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
      const sibling = warm(join(dir, name));
      if (sibling !== null) {
        files.push({ path: join(dir, name).split(sep).join("/"), source: sibling });
        onServe(join(dir, name), { kind: "disk", mtimeMs: 1 });
      } else {
        onServe(join(dir, name), { kind: "absent" });
      }
    }
    return { entry: display, files };
  };
}

const scopes = projectScopesFor(join(projectDir, "main0.rho"));
const rootPathOf = (name) => join(projectDir, name);

function specFor(root) {
  return {
    rootPath: rootPathOf(root.name),
    rootText: root.text,
    scopes,
    lintAll: false,
  };
}

function ioFor() {
  const served = new Map();
  return {
    io: {
      resolve: resolverFor((p, serve) => served.set(p, serve)),
      onServe: () => {},
      checkpoint: () => {},
    },
    served,
  };
}

// ---------------------------------------------------------------------------
// Sanity: both legs answer the same program. The state's identity differs by
// design (the new leg's doc shares one check); the content must not.
// ---------------------------------------------------------------------------

function contentFingerprint(result) {
  if (result.status !== "ok") return result.status;
  return {
    published: result.published.length,
    groups: result.importedGroups.map((g) => [g.path.split("/").pop(), g.diagnostics.length]),
    diag: result.state.diagnostics.length,
    items: result.state.module.items.length,
    fns: result.state.analysis?.functions?.size ?? -1,
    modules: result.state.project?.modules.length ?? -1,
  };
}

{
  const spec = specFor(roots[0]);
  const oldIo = ioFor();
  const newIo = ioFor();
  const oldResult = runAnalysisOld(spec, oldIo.io);
  const newResult = runAnalysisNew(spec, newIo.io);
  const a = JSON.stringify(contentFingerprint(oldResult));
  const b = JSON.stringify(contentFingerprint(newResult));
  if (a !== b) {
    console.error(`LEGS DISAGREE\nold: ${a}\nnew: ${b}`);
    process.exit(1);
  }
  console.log(`legs agree: ${a}`);
}

// ---------------------------------------------------------------------------
// Wall legs: interleaved pairs over a keystroking root.
// ---------------------------------------------------------------------------

function oneRound(runner, root) {
  const spec = specFor(root);
  const { io } = ioFor();
  const t0 = performance.now();
  const result = runner(spec, io);
  const t1 = performance.now();
  if (result.status !== "ok") throw new Error("leg failed");
  return t1 - t0;
}

const WARM = 4;
const ROUNDS = 24;
{
  for (let i = 0; i < WARM; i++) {
    const root = { name: "main0.rho", text: `${roots[0].text}// warm ${i}\n` };
    oneRound(runAnalysisOld, root);
    oneRound(runAnalysisNew, root);
  }
  const oldSamples = [];
  const newSamples = [];
  const pairRatios = [];
  for (let i = 0; i < ROUNDS; i++) {
    const root = { name: "main0.rho", text: `${roots[0].text}// k${i}\n` };
    const oldFirst = i % 2 === 0;
    const tOld = oneRound(runAnalysisOld, oldFirst ? root : { ...root, text: `${root.text}// x\n` });
    const tNew = oneRound(runAnalysisNew, oldFirst ? { ...root, text: `${root.text}// x\n` } : root);
    // Both timed calls carry the same trailing-comment keystroke (the pair
    // alternates which leg meets which of the two near-identical texts).
    oldSamples.push(tOld);
    newSamples.push(tNew);
    pairRatios.push(tNew / tOld);
  }
  const median = (xs) => {
    const s = [...xs].sort((x, y) => x - y);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  const wall = {
    old_samples_ms: oldSamples.map((x) => Math.round(x * 10) / 10),
    new_samples_ms: newSamples.map((x) => Math.round(x * 10) / 10),
    old_median_ms: median(oldSamples),
    new_median_ms: median(newSamples),
    old_min_ms: Math.min(...oldSamples),
    new_min_ms: Math.min(...newSamples),
    median_pair_ratio: median(pairRatios),
    mean_pair_ratio: pairRatios.reduce((a, b) => a + b, 0) / pairRatios.length,
  };
  globalThis.__wall = wall;
  console.log("wall:", JSON.stringify({
    old_median_ms: wall.old_median_ms,
    new_median_ms: wall.new_median_ms,
    median_pair_ratio: Math.round(wall.median_pair_ratio * 1000) / 1000,
    mean_pair_ratio: Math.round(wall.mean_pair_ratio * 1000) / 1000,
  }));
}

// ---------------------------------------------------------------------------
// Retention: N open documents of the one project, each doc's AnalysisDoc
// retained exactly as the server retains it (liveDocuments + the per-document
// memo). Measured with gc between the legs, in both leg orders.
// ---------------------------------------------------------------------------

function measureRetention(runner, orderName) {
  const retained = [];
  global.gc();
  const before = process.memoryUsage().heapUsed;
  for (const root of roots) {
    const spec = specFor(root);
    const { io } = ioFor();
    const result = runner(spec, io);
    if (result.status !== "ok") throw new Error("retention leg failed");
    retained.push(result.state);
  }
  global.gc();
  global.gc();
  const after = process.memoryUsage().heapUsed;
  const delta = after - before;
  console.log(`retention ${orderName}: ${(delta / 1048576).toFixed(2)} MiB retained for ${roots.length} docs`);
  retained.length = 0;
  global.gc();
  return delta;
}

const retentionOldFirst = (() => {
  const o = measureRetention(runAnalysisOld, "old-first(old)");
  const n = measureRetention(runAnalysisNew, "old-first(new)");
  return { o, n };
})();
const retentionNewFirst = (() => {
  const n = measureRetention(runAnalysisNew, "new-first(new)");
  const o = measureRetention(runAnalysisOld, "new-first(old)");
  return { o, n };
})();

const retentionOldBytes = Math.round((retentionOldFirst.o + retentionNewFirst.o) / 2);
const retentionNewBytes = Math.round((retentionOldFirst.n + retentionNewFirst.n) / 2);

// ---------------------------------------------------------------------------
// Peak heap during ONE keystroke analysis (the worker thread's allocation
// profile), sampled at 2 ms.
// ---------------------------------------------------------------------------

async function measurePeak(runner, label) {
  global.gc();
  let peak = process.memoryUsage().heapUsed;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }, 2);
  const spec = specFor(roots[0]);
  const { io } = ioFor();
  const t0 = performance.now();
  const result = runner(spec, io);
  const t1 = performance.now();
  clearInterval(timer);
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  if (result.status !== "ok") throw new Error("peak leg failed");
  const ms = t1 - t0;
  console.log(`peak ${label}: ${(peak / 1048576).toFixed(2)} MiB over ${ms.toFixed(1)} ms`);
  return peak;
}

const peakOld = await measurePeak(runAnalysisOld, "old");
const peakNew = await measurePeak(runAnalysisNew, "new");
const peakOldAll = [peakOld];
const peakNewAll = [peakNew];
for (let i = 0; i < 6; i++) {
  const oldFirst = i % 2 === 0;
  peakOldAll.push(await measurePeak(runAnalysisOld, oldFirst ? "old" : "old(second)"));
  peakNewAll.push(await measurePeak(runAnalysisNew, oldFirst ? "new(second)" : "new"));
}
const medianOf = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const peakOldMedian = medianOf(peakOldAll);
const peakNewMedian = medianOf(peakNewAll);

rmSync(projectDir, { recursive: true, force: true });

const load1 = os.loadavg();
const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: os.cpus()[0]?.model ?? "unknown",
    os: `${os.type()} ${os.arch()}`,
    cores: os.cpus().length,
    load_1m_start: Math.round(load1[0] * 10) / 10,
    load_1m_end: Math.round(os.loadavg()[0] * 10) / 10,
  },
  method: [
    "The LSP analysis job used to run the import closure through the compiler twice per keystroke: the project check, then the query analysis' resolved check — the same loader, every unit re-parsed, the merged program re-checked. The change hands the project check's own result to the query analysis (createAnalysisDoc's analysis option), so one keystroke pays one load; the two calls' option sets are identical in production (lintAll is always false, so both pass the {targets} lint voice, and the build target now rides the project check's own selection, which the query analysis never spelled).",
    "Legs: HEAD's analysisJob.ts (git show, transpiled beside the built dist so its imports resolve — the transpiled-snapshot-beside-the-dist pattern) against the built analysisJob.js with the reuse, both driven through the same hooks in one process: a warmed resolver answering from a map (production keystrokes serve imports from the mtime-keyed read cache, so no disk I/O belongs in the timed region), a root importing std/json (a seven-file directory module) plus a local directory module and file module, and the root's text changed every round (a keystroke).",
    "The wall verdict is the median of 24 interleaved PAIRED ratios (which leg runs first alternates per round), which cancels uniform external load; absolute walls under the observed load are floors. Retention holds each of 6 roots' AnalysisDoc exactly as the server retains it, gc'd, in both leg orders, averaged. Peak heap during one keystroke's run is sampled at 2 ms, 7 samples per leg interleaved, medians taken — the same allocations the analysis worker thread makes, measured in this process where they are observable. A fingerprint check pins the two legs to equal published diagnostics, imported groups, module shape and table sizes before any timing.",
  ].join(" "),
  fixture: "tmp project: 6 roots importing std/json + shapes (dir module) + util.rho",
  ...globalThis.__wall,
  retention_old_bytes: retentionOldBytes,
  retention_new_bytes: retentionNewBytes,
  retention_delta_pct: Math.round(((retentionNewBytes - retentionOldBytes) / retentionOldBytes) * 10000) / 100,
  peak_old_bytes: Math.round(peakOldMedian),
  peak_new_bytes: Math.round(peakNewMedian),
  peak_delta_pct: Math.round(((peakNewMedian - peakOldMedian) / peakOldMedian) * 10000) / 100,
  verdict: "",
};

record.verdict =
  `one load per keystroke instead of two: the keystroke re-analysis runs at ${record.median_pair_ratio.toFixed(3)}x the old wall (median paired ratio; mean ${record.mean_pair_ratio.toFixed(3)}x), and six open documents retain ` +
  `${((retentionOldBytes - retentionNewBytes) / 1048576).toFixed(2)} MiB less (${record.retention_delta_pct}%) with one shared check graph per document instead of two equal copies; the single-run peak heap is sampled 7x per leg interleaved and moves ${record.peak_delta_pct}% — the retained mass, not the transient, is the lever the change pulls.`;

const out = join(ROOT, "lab/results/lsp-analysis-reuse.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(JSON.stringify({
  median_pair_ratio: record.median_pair_ratio,
  retention_old_MiB: Math.round(retentionOldBytes / 104857.6) / 10,
  retention_new_MiB: Math.round(retentionNewBytes / 104857.6) / 10,
  peak_old_MiB: Math.round(peakOldMedian / 104857.6) / 10,
  peak_new_MiB: Math.round(peakNewMedian / 104857.6) / 10,
  load_1m: record.machine.load_1m_start,
}, null, 2));
