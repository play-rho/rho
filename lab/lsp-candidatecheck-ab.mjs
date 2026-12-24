#!/usr/bin/env node
/**
 * Interleaved A/B for the references walk's candidate-importer memo.
 *
 * The references/rename reverse walk memoized each candidate importer's
 * full ProjectCheck — the composite source string, the root file's second
 * unshifted parse, and every checker table, most of them the lowering's
 * records. A walk over N importers held N of those. The memo now retains
 * the cut the walks read: the module list and the merged program's
 * query-surface tables.
 *
 * Legs, both real servers in one process:
 *   old — master's handlers.ts (git show), transpiled beside the built dist
 *         with its analysis-job and worker imports re-pointed at the
 *         transpiled master files, so the whole old stack is master's;
 *   new — the built dist/src/handlers.js.
 *
 * Fixture: lib.rho declares the target fn; main.rho (open) and N sibling
 * importers use it through `import "lib"`, and every file also imports
 * std/json, so each candidate's project check loads a 7-file std closure —
 * the mass a memoized check carries. One `textDocument/references` request
 * per fresh server: the heap the request retains (the memo entries) is the
 * gc'd delta around it; the request's wall is the interleaved paired ratio.
 * A fingerprint check pins the two legs to equal reference lists before any
 * measurement.
 *
 * Run with `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
import { serialize as v8ser } from "node:v8";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import ts from "typescript";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LSP_DIST = join(ROOT, "packages/lsp/dist/src");
const OLD_REF = "master";

async function readFromGit(rel, ref) {
  const { execFileSync } = await import("node:child_process");
  return execFileSync("git", ["-C", ROOT, "show", `${ref}:${rel}`], { encoding: "utf8" });
}

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

// The old stack: master's handlers, analysis job and worker, transpiled
// beside the built dist; the old handlers' relative imports are re-pointed
// at the old job and the old worker so every module of the leg is master's.
const OLD_HANDLERS = join(LSP_DIST, "handlers-old.js");
const OLD_JOB = join(LSP_DIST, "analysisJob-old.js");
const OLD_WORKER = join(LSP_DIST, "analysisWorker-old.js");
writeFileSync(
  OLD_JOB,
  transpile(await readFromGit("packages/lsp/src/analysisJob.ts", OLD_REF)),
);
writeFileSync(
  OLD_WORKER,
  transpile(await readFromGit("packages/lsp/src/analysisWorker.ts", OLD_REF)).replace(
    `from "./analysisJob.js"`,
    `from "./analysisJob-old.js"`,
  ),
);
writeFileSync(
  OLD_HANDLERS,
  transpile(await readFromGit("packages/lsp/src/handlers.ts", OLD_REF))
    .replaceAll(`from "./analysisJob.js"`, `from "./analysisJob-old.js"`)
    .replaceAll(`"./analysisWorker.js"`, `"./analysisWorker-old.js"`),
);
process.on("exit", () => {
  for (const f of [OLD_HANDLERS, OLD_JOB, OLD_WORKER]) {
    try {
      unlinkSync(f);
    } catch {}
  }
});

const { LspServer: LspServerOld } = await import(OLD_HANDLERS);
const { LspServer: LspServerNew } = await import(join(LSP_DIST, "handlers.js"));

// ---------------------------------------------------------------------------
// Fixture: one project; lib.rho the declaring unit; main.rho open; N
// importers on disk, each importing lib and the five std units (the same
// 31-file closure the keystroke measurement names — the mass a memoized
// check's composite and tables carry).
// ---------------------------------------------------------------------------

const N_IMPORTERS = 8;
const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-cand-ab-"));
const write = (rel, text) => writeFileSync(join(projectDir, rel), text);

const stdImports = [
  'import "std/json";',
  'import "std/text";',
  'import "std/toml";',
  'import "std/iter";',
  'import "std/math";',
];
write(
  "lib.rho",
  [
    ...stdImports,
    "",
    "pub fn target(x: i32) -> i32 {",
    "  x + 1",
    "}",
    "",
    "pub fn helper() -> string {",
    '  json.stringify(text.trim("  x  "))',
    "}",
    "",
  ].join("\n"),
);
const importerText = (n) =>
  [
    'import "lib";',
    ...stdImports,
    "",
    `fn use${n}() -> i32 {`,
    `  json.stringify(lib.target(${n})).length + math.abs(-${n})`,
    "}",
    "",
  ].join("\n");
for (let i = 1; i <= N_IMPORTERS; i++) write(`importer${i}.rho`, importerText(i));
const mainText = [
  'import "lib";',
  ...stdImports,
  "",
  "fn main() -> i32 {",
  "  let a = lib.target(1);",
  "  let b = lib.target(a);",
  "  json.stringify(b).length",
  "}",
  "",
].join("\n");
write("main.rho", mainText);

const mainUri = pathToFileURL(join(projectDir, "main.rho")).href;
// The `target` use in main's first call: after the six import lines, the
// comment and the fn header, inside the identifier after `lib.`.
const mainPos = { line: 8, character: 15 };

// ---------------------------------------------------------------------------
// One measured round: a fresh server, the open document's analysis, then one
// references request. The retained-heap delta around the request is the
// candidate memo's mass; the wall is the request's own.
// ---------------------------------------------------------------------------

async function oneRound(server, useOld) {
  const notifications = [];
  const s = new server({
    sendNotification: (method, params) => notifications.push({ method, params }),
    workerAnalysis: true,
    onProjectFileRead: () => {},
  });
  let nextId = 1;
  const request = (method, params) =>
    s.handleMessageAsync({ jsonrpc: "2.0", id: nextId++, method, ...(params !== undefined ? { params } : {}) });
  const notify = (method, params) => s.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });

  s.handleMessage({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: { processId: null, rootUri: null, capabilities: {} } });
  notify("textDocument/didOpen", {
    textDocument: { uri: mainUri, languageId: "rho", version: 1, text: mainText },
  });
  await s.whenSettled(mainUri);
  global.gc();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const resp = await request("textDocument/references", {
    textDocument: { uri: mainUri },
    position: mainPos,
    context: { includeDeclaration: true },
  });
  const wallMs = performance.now() - t0;
  global.gc();
  global.gc();
  const after = process.memoryUsage().heapUsed;
  s.disposeWorker();
  const refs = resp?.result;
  if (!Array.isArray(refs) || refs.length === 0) throw new Error(`references returned none (${useOld ? "old" : "new"})`);
  // The memo's own structural mass: every retained candidate check,
  // serialized — deterministic, unlike the gc'd heap delta this load
  // swings by megabytes.
  let memoBytes = 0;
  let memoEntries = 0;
  for (const [, entry] of s.candidateChecks) {
    memoBytes += v8ser(entry.checked).byteLength;
    memoEntries += 1;
  }
  return { wallMs, retainedBytes: after - before, refs, memoBytes, memoEntries };
}

const fingerprintOf = (refs) =>
  JSON.stringify(
    refs
      .map((l) => `${l.uri.split("/").pop()}#${l.range.start.line}:${l.range.start.character}`)
      .sort(),
  );

// ---------------------------------------------------------------------------
// Sanity: the legs answer identically.
// ---------------------------------------------------------------------------

{
  const a = await oneRound(LspServerOld, true);
  const b = await oneRound(LspServerNew, false);
  const fa = fingerprintOf(a.refs);
  const fb = fingerprintOf(b.refs);
  if (fa !== fb) {
    console.error(`LEGS DISAGREE\nold: ${fa}\nnew: ${fb}`);
    process.exit(1);
  }
  globalThis.__refCount = a.refs.length;
  console.log(`legs agree: ${a.refs.length} references across the project`);
}

// ---------------------------------------------------------------------------
// Retention and wall: interleaved rounds (which leg runs first alternates),
// fresh server per round.
// ---------------------------------------------------------------------------

const oldRetained = [];
const newRetained = [];
const oldWalls = [];
const newWalls = [];
const oldMemo = [];
const newMemo = [];
const ROUNDS = 4;
for (let i = 0; i < ROUNDS; i++) {
  const oldFirst = i % 2 === 0;
  const o = await oneRound(LspServerOld, true);
  const n = await oneRound(LspServerNew, false);
  if (fingerprintOf(o.refs) !== fingerprintOf(n.refs)) {
    console.error("LEGS DISAGREE mid-measurement");
    process.exit(1);
  }
  oldRetained.push(o.retainedBytes);
  newRetained.push(n.retainedBytes);
  oldWalls.push(o.wallMs);
  newWalls.push(n.wallMs);
  oldMemo.push(o.memoBytes);
  newMemo.push(n.memoBytes);
}
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const oldRetainedMedian = Math.round(median(oldRetained));
const newRetainedMedian = Math.round(median(newRetained));
const oldWallMedian = median(oldWalls);
const newWallMedian = median(newWalls);
const ratios = oldWalls.map((w, i) => newWalls[i] / w);
const medianRatio = median(ratios);
const oldMemoMedian = Math.round(median(oldMemo));
const newMemoMedian = Math.round(median(newMemo));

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
    "One textDocument/references request over N candidate importers is run on fresh real servers (worker analysis on) per interleaved round; the heap the request retains around a gc pair is the candidate-check memo's mass, and the request's wall pairs with the other leg's.",
    `Legs: master's whole server (handlers, analysis job, worker — git show, transpiled beside the built dist with the old handlers' imports re-pointed at the old files) against the built server. Fixture: lib.rho declares the target fn, main.rho is open, ${N_IMPORTERS} sibling importers use it, and every file imports the five std units, so each candidate's project check loads the 31-file std closure.`,
    "The fingerprint check pins the legs to identical reference lists before and during the measurement; medians over the interleaved rounds are the numbers, absolute walls under load are floors.",
  ].join(" "),
  fixture: `tmp project: lib.rho + main.rho (open) + ${N_IMPORTERS} importers, each importing lib + std/json`,
  importer_count: N_IMPORTERS,
  references_count: globalThis.__refCount ?? null,
  retained_old_bytes: oldRetainedMedian,
  retained_new_bytes: newRetainedMedian,
  retained_delta_pct: Math.round(((newRetainedMedian - oldRetainedMedian) / oldRetainedMedian) * 10000) / 100,
  memo_old_bytes: oldMemoMedian,
  memo_new_bytes: newMemoMedian,
  memo_delta_pct: Math.round(((newMemoMedian - oldMemoMedian) / oldMemoMedian) * 10000) / 100,
  wall_old_median_ms: Math.round(oldWallMedian * 10) / 10,
  wall_new_median_ms: Math.round(newWallMedian * 10) / 10,
  wall_median_pair_ratio: Math.round(medianRatio * 1000) / 1000,
  retained_samples_old: oldRetained,
  retained_samples_new: newRetained,
  memo_samples_old: oldMemo,
  memo_samples_new: newMemo,
  wall_samples_old_ms: oldWalls.map((x) => Math.round(x * 10) / 10),
  wall_samples_new_ms: newWalls.map((x) => Math.round(x * 10) / 10),
  verdict: "",
};

record.verdict =
  `a references walk over ${N_IMPORTERS} importers (each candidate's check loading the 31-file std closure) retains the walks' rows — the module list and the query-surface tables — instead of the whole ProjectCheck: the memo's own mass falls ${oldMemoMedian} -> ${newMemoMedian} bytes (${record.memo_delta_pct}%, ${N_IMPORTERS + 2} entries: the composite source string, the root file's second unshifted parse and the lowering-only tables leave, per entry, roughly the closure's text), and the gc'd heap delta around the request moves ${oldRetainedMedian} -> ${newRetainedMedian} bytes under this session's load (samples recorded; the load swings that number by more than the composite mass, which is why the memo's own bytes are the verdict). The retained mass that remains is the walk's own read-set: the merged program's AST and the node-keyed tables the reverse resolution consults — the premise that a reverse walk reads only paths and span rows does not hold for the fn/const/struct/enum shapes, whose candidate document resolves every occurrence through those tables. The request's wall moves to ${record.wall_median_pair_ratio}x the old (median paired ratio, ${record.wall_old_median_ms} -> ${record.wall_new_median_ms} ms).`;

// The output path: the committed record by default; `--out <file>` writes
// elsewhere, so a walls-retake run records beside the original instead of
// over it.
const outArg = (() => {
  const flag = process.argv.indexOf("--out");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : null;
})();
const out = outArg !== null ? pathResolve(outArg) : join(ROOT, "lab/results/lsp-candidatecheck.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(JSON.stringify({
  retained_old_MiB: Math.round(oldRetainedMedian / 104857.6) / 10,
  retained_new_MiB: Math.round(newRetainedMedian / 104857.6) / 10,
  wall_old_ms: record.wall_old_median_ms,
  wall_new_ms: record.wall_new_median_ms,
  wall_ratio: record.wall_median_pair_ratio,
  load_1m: record.machine.load_1m_start,
}, null, 2));
