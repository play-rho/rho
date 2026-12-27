#!/usr/bin/env node
/**
 * Coverage measurement for the rho workspace (measurement tool, NOT a CI gate).
 *
 * Runs the test suites of selected packages under Node's V8 coverage collector
 * (NODE_V8_COVERAGE), then post-processes the raw V8 JSON: byte-offset ranges
 * are converted to lines, and the tsc source maps remap them onto the original
 * TypeScript sources, so the report names the WORST-COVERED files in each
 * package's src/.
 *
 * Usage:
 *   node tools/coverage.mjs [options]
 *
 * Options:
 *   --suite <name>   Which package suite(s) to run. Repeatable. Choose from:
 *                    compiler, cli, lsp, playground, vscode. Default: all of
 *                    them (site needs a browser and stays with its own tests).
 *   --top <n>        How many worst files to print per package (default 12).
 *   --json <path>    Also write the full per-file machine-readable report here.
 *   --keep           Keep the raw V8 coverage JSON dirs under tools/coverage-v8/
 *                    instead of deleting them (for debugging the tool itself).
 *   --help           Print this help.
 *
 * Exit code: 0 when every selected suite's tests pass, 1 when a suite fails
 * (coverage numbers are still printed). No thresholds are enforced — this is
 * a lens, not a police gate; the test runner stays the source of truth.
 *
 * Line accounting: a source line counts as executable when a V8 coverage range
 * intersects a generated line that remaps onto it and neither generated nor
 * original line is blank/comment-only. Percentages are therefore "hit code
 * lines / executable code lines", a close cousin of istanbul's line metric.
 */
import { spawnSync } from "node:child_process";
import { SourceMap } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SUITES = {
  compiler: { cwd: "packages/compiler", pattern: /^.+\.test\.js$/, dir: "dist/test" },
  cli: { cwd: "packages/cli", pattern: /^.+\.test\.mjs$/, dir: "test" },
  lsp: { cwd: "packages/lsp", pattern: /^.+\.test\.js$/, dir: "dist/test" },
  playground: { cwd: "packages/playground", pattern: /^.+\.test\.js$/, dir: "dist/test" },
  vscode: { cwd: "packages/vscode", pattern: /^.+\.test\.mjs$/, dir: "test" },
  // `site` is deliberately not a suite here: its tests need a browser. Run
  // `pnpm --filter @play-rho/site test` for it instead.
};

function parseArgs(argv) {
  const opts = { suites: [], top: 12, json: null, keep: false, from: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue; // the pnpm run separator rides in with forwarded args
    if (a === "--help" || a === "-h") {
      console.log(
        "Usage: pnpm coverage [--suite compiler|cli|lsp|playground|vscode ...] [--top N] [--json PATH] [--keep]\n" +
          "Runs package test suites under NODE_V8_COVERAGE and reports the worst-covered\n" +
          "TypeScript source files (V8 ranges remapped through tsc source maps).\n" +
          "Default suites: compiler cli lsp playground vscode (site needs a browser and\n" +
          "is run with its own package tests). Debug: --from DIR post-processes an\n" +
          "existing NODE_V8_COVERAGE dir instead of running tests.",
      );
      process.exit(0);
    } else if (a === "--suite") opts.suites.push(argv[++i]);
    else if (a === "--top") opts.top = Number(argv[++i]);
    else if (a === "--json") opts.json = argv[++i];
    else if (a === "--keep") opts.keep = true;
    else if (a === "--from") opts.from = argv[++i];
    else {
      console.error(`coverage.mjs: unknown option ${a} (see --help)`);
      process.exit(2);
    }
  }
  for (const s of opts.suites) {
    // hasOwn: a bare lookup would answer an inherited Object.prototype
    // member for suite args like `toString` and sail past this guard.
    if (!Object.hasOwn(SUITES, s)) {
      console.error(`coverage.mjs: unknown suite '${s}' (choose from ${Object.keys(SUITES).join(", ")})`);
      process.exit(2);
    }
  }
  if (opts.suites.length === 0) opts.suites = ["compiler", "cli", "lsp", "playground", "vscode"];
  return opts;
}

/** Run one package's test files with NODE_V8_COVERAGE; return {code, files}. */
function runSuite(name, covDir) {
  const spec = SUITES[name];
  const cwd = path.join(ROOT, spec.cwd);
  const absDir = path.join(cwd, spec.dir);
  const files = fs
    .readdirSync(absDir)
    .filter((f) => spec.pattern.test(f))
    .map((f) => path.join(spec.dir, f));
  if (files.length === 0) return { code: 2, files: [] };
  fs.mkdirSync(covDir, { recursive: true });
  const res = spawnSync("node", ["--test", ...files], {
    cwd,
    env: { ...process.env, NODE_V8_COVERAGE: covDir },
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: res.status ?? 1, files };
}

/** Line-start byte offsets of a buffer. */
function lineStarts(buf) {
  const starts = [0];
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) starts.push(i + 1);
  return starts;
}
/** 0-based line index of a byte offset. */
function lineOf(starts, off) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= off) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Reduce nested V8 block-coverage ranges to disjoint effective segments.
 * V8 reports a forest of [start,end) ranges, each with a hit count; any two
 * ranges are disjoint or nested. The effective count of a byte is the count
 * of the DEEPEST range containing it, so a zero-count block nested inside a
 * called function is genuinely uncovered — a plain union of count>0 ranges
 * would wrongly report it as covered. Implemented as a sweep over start/end
 * events: the effective count changes exactly when the innermost open range
 * changes. Returns a sorted list of disjoint segments with their counts.
 */
function effectiveSegments(ranges) {
  const events = [];
  for (const r of ranges) {
    if (r.endOffset <= r.startOffset) continue;
    const rr = { start: r.startOffset, end: r.endOffset, count: r.count };
    events.push({ off: rr.start, type: "start", rr, end: rr.end });
    events.push({ off: rr.end, type: "end", rr, end: rr.end });
  }
  // At one offset: close ends first; among starts, longer ranges first so
  // nested children sit on top of their parents afterwards.
  events.sort((a, b) => a.off - b.off || (a.type === b.type ? b.end - a.end : a.type === "end" ? -1 : 1));
  const segments = [];
  const stack = [];
  let curCount = null; // null = no executable range open here
  let segStart = -1;
  const close = (off) => {
    if (curCount !== null && segStart < off) segments.push({ start: segStart, end: off, count: curCount });
    segStart = off;
  };
  for (const ev of events) {
    if (ev.type === "end") {
      // Pop exactly this range (children with the same end pop above it first,
      // because their end events sort before this one).
      const idx = stack.lastIndexOf(ev.rr);
      if (idx >= 0) stack.length = idx;
    } else {
      stack.push(ev.rr);
    }
    const newCount = stack.length > 0 ? stack[stack.length - 1].count : null;
    if (newCount !== curCount) {
      close(ev.off);
      curCount = newCount;
    }
  }
  return segments;
}

/** True for lines with no executable text (blank/comment heuristic). */
function isNonCode(text) {
  const t = text.trim();
  return t === "" || t.startsWith("/*") || t.startsWith("*") || t.startsWith("//");
}

const scriptCache = new Map();
const origLinesCache = new Map(); // abs path -> string[] (line table, cached)
function origLines(abs) {
  let lines = origLinesCache.get(abs);
  if (!lines) {
    try {
      lines = fs.readFileSync(abs, "utf8").split("\n");
    } catch {
      lines = [];
    }
    origLinesCache.set(abs, lines);
  }
  return lines;
}
/** Load a generated JS file + its source map, cached per URL. */
function loadScript(url) {
  if (scriptCache.has(url)) return scriptCache.get(url);
  let info = null;
  try {
    const file = fileURLToPath(url);
    if (fs.existsSync(file)) {
      const buf = fs.readFileSync(file);
      let sm = null;
      const mapFile = `${file}.map`;
      if (fs.existsSync(mapFile)) {
        try {
          sm = new SourceMap(JSON.parse(fs.readFileSync(mapFile, "utf8")));
        } catch {
          sm = null;
        }
      }
      info = { buf, starts: lineStarts(buf), sm, sourceBase: path.dirname(file) };
    }
  } catch {
    info = null;
  }
  scriptCache.set(url, info);
  return info;
}

/** The split recorder target: original file -> {exec, covered} line sets. */
function slotFor(split, file) {
  let slot = split.get(file);
  if (!slot) split.set(file, (slot = { exec: new Set(), covered: new Set() }));
  return slot;
}

/** Remap effective coverage segments onto original TS lines. */
function remapSegments(info, url, segments) {
  const out = new Map(); // abs original file -> Set(1-based line)
  const lines = info.buf.toString("utf8").split("\n");
  for (const seg of segments) {
    const first = lineOf(info.starts, seg.start);
    const last = lineOf(info.starts, Math.max(seg.start, seg.end - 1));
    for (let ln = first; ln <= last; ln++) {
      const lineText = lines[ln] ?? "";
      if (isNonCode(lineText)) continue;
      if (!info.sm) {
        // No source map (plain .mjs tests): report the generated file itself.
        slotAdd(out, fileURLToPath(url), ln + 1);
        continue;
      }
      const col = lineText.search(/\S/);
      const entry = info.sm.findEntry(ln, col < 0 ? 0 : col);
      if (!entry || !entry.originalSource) continue;
      const abs = path.resolve(info.sourceBase, entry.originalSource);
      if (!abs.includes(`${path.sep}packages${path.sep}`) || !abs.endsWith(".ts")) continue;
      const origText = origLines(abs)[entry.originalLine] ?? "";
      if (isNonCode(origText)) continue;
      slotAdd(out, abs, entry.originalLine + 1);
    }
  }
  return out;
}
function slotAdd(map, file, line) {
  let set = map.get(file);
  if (!set) map.set(file, (set = new Set()));
  set.add(line);
}

/** Read one V8 coverage JSON into the split record. */
function aggregateV8File(jsonPath, split) {
  const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  for (const script of data.result ?? []) {
    if (!script.url.startsWith("file:")) continue;
    const info = loadScript(script.url);
    if (!info) continue;
    const all = [];
    for (const fn of script.functions ?? []) {
      for (const r of fn.ranges ?? []) all.push(r);
    }
    if (all.length === 0) continue;
    const segments = effectiveSegments(all);
    for (const [file, lines] of remapSegments(info, script.url, segments)) {
      const slot = slotFor(split, file);
      for (const l of lines) slot.exec.add(l);
    }
    // Covered = lines that intersect a positive-count segment.
    const coveredSegments = segments.filter((s) => s.count > 0);
    for (const [file, lines] of remapSegments(info, script.url, coveredSegments)) {
      const slot = slotFor(split, file);
      for (const l of lines) slot.covered.add(l);
    }
  }
}

function collectSuite(covDir) {
  const split = new Map();
  if (!fs.existsSync(covDir)) return split;
  for (const f of fs.readdirSync(covDir)) {
    if (f.startsWith("coverage-") && f.endsWith(".json")) aggregateV8File(path.join(covDir, f), split);
  }
  return split;
}

function pct(covered, total) {
  return total === 0 ? 100 : (100 * covered) / total;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const covRoot = path.join(ROOT, "tools", "coverage-v8");
  fs.rmSync(covRoot, { recursive: true, force: true });

  const report = { generatedAt: new Date().toISOString(), suites: {} };
  let failedSuites = 0;

  const suiteDirs = [];
  if (opts.from) {
    // Debug path: post-process an existing coverage dir without running tests.
    suiteDirs.push([path.basename(opts.from), opts.from]);
  } else {
    for (const suite of opts.suites) suiteDirs.push([suite, path.join(covRoot, suite)]);
  }
  for (const [suite, covDir] of suiteDirs) {
    process.stdout.write(`[coverage] running suite ${suite} ...\n`);
    let run = { code: 0 };
    if (!opts.from) run = runSuite(suite, covDir);
    if (run.code !== 0) {
      failedSuites++;
      process.stdout.write(`[coverage] WARNING: suite ${suite} tests FAILED (exit ${run.code})\n`);
    }
    const split = collectSuite(covDir);
    const list = [...split.entries()].map(([file, s]) => {
      const uncovered = [...s.exec].filter((l) => !s.covered.has(l)).sort((a, b) => a - b);
      return {
        file: path.relative(ROOT, file),
        execLines: s.exec.size,
        covLines: s.covered.size,
        linePct: Math.round(pct(s.covered.size, s.exec.size) * 10) / 10,
        uncoveredLines: uncovered,
      };
    });
    list.sort((a, b) => a.linePct - b.linePct || a.file.localeCompare(b.file));
    const totals = list.reduce(
      (t, f) => ({ exec: t.exec + f.execLines, cov: t.cov + f.covLines }),
      { exec: 0, cov: 0 },
    );
    report.suites[suite] = {
      testsPassed: run.code === 0,
      files: list,
      total: {
        execLines: totals.exec,
        covLines: totals.cov,
        linePct: Math.round(pct(totals.cov, totals.exec) * 10) / 10,
      },
    };
  }

  for (const [suite, data] of Object.entries(report.suites)) {
    process.stdout.write(
      `\n=== ${suite} (all src files: ${data.total.linePct}% lines, ${data.total.covLines}/${data.total.execLines}) ===\n`,
    );
    for (const f of data.files.slice(0, opts.top)) {
      process.stdout.write(
        `  ${String(f.linePct).padStart(6)}%  ${String(f.covLines).padStart(5)}/${String(f.execLines).padEnd(5)}  ${f.file}\n`,
      );
    }
  }

  if (opts.json) {
    fs.mkdirSync(path.dirname(path.resolve(opts.json)), { recursive: true });
    fs.writeFileSync(opts.json, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`\n[coverage] machine-readable report written to ${opts.json}\n`);
  }
  if (!opts.keep) fs.rmSync(covRoot, { recursive: true, force: true });
  process.exit(failedSuites === 0 ? 0 : 1);
}

// The helpers are exported so the tool's own laws are unit-testable
// (tools/coverage-remap.test.mjs); running as a program stays the only path
// that executes main().
export { SUITES, parseArgs, runSuite, effectiveSegments, remapSegments, pct };
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
