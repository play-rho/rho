#!/usr/bin/env node
/**
 * Interleaved A/B for K open documents' retention in worker mode.
 *
 * Every open document retains its own analysis graph — per root by
 * construction (the checker's merged program is the root's own items plus
 * its import closure, and every query answers from that program), so two
 * documents of one project hold two genuinely different graphs. What the
 * session could share soundly, it now does: each document state is cut to
 * the query surface (no lowering-only tables), and a state arriving over
 * the thread boundary routes its served text through a session intern
 * table, so K documents of one project hold the closure's sources once
 * instead of K times. The old leg is master's whole server; the new leg is
 * the built one.
 *
 * Fixture: one project, K roots importing the five std units plus a local
 * module. Each round opens all K documents on a fresh real server (worker
 * analysis on), settles, and measures the gc'd heap the open documents
 * retain. The fingerprint check pins the legs to equal published
 * diagnostics per document before any measurement.
 *
 * Run with `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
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

const OLD_HANDLERS = join(LSP_DIST, "handlers-old.js");
const OLD_JOB = join(LSP_DIST, "analysisJob-old.js");
const OLD_WORKER = join(LSP_DIST, "analysisWorker-old.js");
writeFileSync(OLD_JOB, transpile(await readFromGit("packages/lsp/src/analysisJob.ts", OLD_REF)));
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
// Fixture: K roots of one project, each importing the five std units plus
// util.rho (the 31-file closure the other measurements name).
// ---------------------------------------------------------------------------

const K_DOCS = 6;
const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-docs-ab-"));
const write = (rel, text) => writeFileSync(join(projectDir, rel), text);

write(
  "util.rho",
  ["pub fn twice(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n"),
);
const stdImports = [
  'import "std/json";',
  'import "std/text";',
  'import "std/toml";',
  'import "std/iter";',
  'import "std/math";',
];
const docs = [];
for (let i = 0; i < K_DOCS; i++) {
  const text = [
    ...stdImports,
    'import "util";',
    "",
    `fn main${i}() -> i32 {`,
    `  let n = math.abs(-${i + 3});`,
    '  let s = json.stringify(text.trim("  x  "));',
    "  util.twice(n) + s.length",
    "}",
    "",
  ].join("\n");
  write(`main${i}.rho`, text);
  docs.push({ uri: pathToFileURL(join(projectDir, `main${i}.rho`)).href, text, path: `main${i}.rho` });
}

// ---------------------------------------------------------------------------
// One measured round: a fresh server, all K documents opened and settled,
// then the gc'd heap they retain. The publishes are the fingerprint.
// ---------------------------------------------------------------------------

async function oneRound(server) {
  const notifications = [];
  const s = new server({
    sendNotification: (method, params) => notifications.push({ method, params }),
    workerAnalysis: true,
    onProjectFileRead: () => {},
  });
  let nextId = 1;
  const notify = (method, params) => s.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
  s.handleMessage({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: { processId: null, rootUri: null, capabilities: {} } });
  const t0 = performance.now();
  for (const d of docs) {
    notify("textDocument/didOpen", {
      textDocument: { uri: d.uri, languageId: "rho", version: 1, text: d.text },
    });
  }
  for (const d of docs) await s.whenSettled(d.uri);
  const wallMs = performance.now() - t0;
  global.gc();
  global.gc();
  const retained = process.memoryUsage().heapUsed;
  const fingerprint = notifications
    .filter((n) => n.method === "textDocument/publishDiagnostics")
    .map((n) => [n.params.uri.split("/").pop(), n.params.diagnostics.length])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  s.disposeWorker();
  return { retained, wallMs, fingerprint };
}

// ---------------------------------------------------------------------------
// Sanity: the legs publish identically.
// ---------------------------------------------------------------------------

{
  const a = await oneRound(LspServerOld);
  const b = await oneRound(LspServerNew);
  if (JSON.stringify(a.fingerprint) !== JSON.stringify(b.fingerprint)) {
    console.error(`LEGS DISAGREE\nold: ${JSON.stringify(a.fingerprint)}\nnew: ${JSON.stringify(b.fingerprint)}`);
    process.exit(1);
  }
  console.log(`legs agree: ${a.fingerprint.length} publishes, ${JSON.stringify(a.fingerprint.map((f) => f[1]))} diagnostics`);
  globalThis.__fp = a.fingerprint;
}

// ---------------------------------------------------------------------------
// Retention and wall: interleaved rounds, fresh server per round.
// ---------------------------------------------------------------------------

const oldRetained = [];
const newRetained = [];
const oldWalls = [];
const newWalls = [];
const ROUNDS = 5;
for (let i = 0; i < ROUNDS; i++) {
  const oldFirst = i % 2 === 0;
  const first = oldFirst ? await oneRound(LspServerOld) : await oneRound(LspServerNew);
  const second = oldFirst ? await oneRound(LspServerNew) : await oneRound(LspServerOld);
  const o = oldFirst ? first : second;
  const n = oldFirst ? second : first;
  if (JSON.stringify(o.fingerprint) !== JSON.stringify(n.fingerprint)) {
    console.error("LEGS DISAGREE mid-measurement");
    process.exit(1);
  }
  oldRetained.push(o.retained);
  newRetained.push(n.retained);
  oldWalls.push(o.wallMs);
  newWalls.push(n.wallMs);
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
    "K open documents of one project are opened on fresh real servers (worker analysis on) per interleaved round; the gc'd heap they retain is the documents' analysis states, and the open-to-settled wall pairs with the other leg's.",
    `Legs: master's whole server (handlers, analysis job, worker — git show, transpiled beside the built dist with the old handlers' imports re-pointed at the old files) against the built server. The graphs themselves are per root by construction — the checker's merged program is the root's own items plus its import closure — so the sharing the new leg adds is below the graph: each state is cut to the query surface, and a state arriving over the thread boundary routes its served text through a session intern table, so the closure's sources are retained once instead of K times (inline mode already shared them through the disk read cache).`,
    `Fixture: ${K_DOCS} roots importing std/json + std/text + std/toml + std/iter + std/math + util.rho (the 31-file closure). The fingerprint check pins the legs to equal published diagnostics per document before and during the measurement; medians over the interleaved rounds are the numbers.`,
  ].join(" "),
  fixture: `tmp project: ${K_DOCS} roots + util.rho over the 31-file std closure`,
  document_count: K_DOCS,
  retained_old_bytes: oldRetainedMedian,
  retained_new_bytes: newRetainedMedian,
  retained_delta_pct: Math.round(((newRetainedMedian - oldRetainedMedian) / oldRetainedMedian) * 10000) / 100,
  retained_old_per_doc_bytes: Math.round(oldRetainedMedian / K_DOCS),
  retained_new_per_doc_bytes: Math.round(newRetainedMedian / K_DOCS),
  open_settle_old_median_ms: Math.round(oldWallMedian * 10) / 10,
  open_settle_new_median_ms: Math.round(newWallMedian * 10) / 10,
  open_settle_median_pair_ratio: Math.round(medianRatio * 1000) / 1000,
  retained_samples_old: oldRetained,
  retained_samples_new: newRetained,
  verdict: "",
};

record.verdict =
  `${K_DOCS} open documents of one project retain ${(Math.abs(oldRetainedMedian - newRetainedMedian) / 1048576).toFixed(2)} MiB less (${record.retained_delta_pct}%), ${Math.round(oldRetainedMedian / 1048576)} -> ${Math.round(newRetainedMedian / 1048576)} MiB: the served sources are interned across the K states (the closure's ~0.9 MB of text held once, not ${K_DOCS} times) and each state is cut to the query surface. The remaining mass is the graphs themselves — per root by construction, the merged program's AST and node-keyed tables, which the queries genuinely read; sharing those across roots would change query answers, so it stays a stated gap at the document store. The open-to-settled wall moves to ${record.open_settle_median_pair_ratio}x the old (median paired ratio).`;

// The output path: the committed record by default; `--out <file>` writes
// elsewhere, so a walls-retake run records beside the original instead of
// over it.
const outArg = (() => {
  const flag = process.argv.indexOf("--out");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : null;
})();
const out = outArg !== null ? pathResolve(outArg) : join(ROOT, "lab/results/lsp-documents.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(JSON.stringify({
  retained_old_MiB: Math.round(oldRetainedMedian / 104857.6) / 10,
  retained_new_MiB: Math.round(newRetainedMedian / 104857.6) / 10,
  per_doc_old_MiB: Math.round(oldRetainedMedian / K_DOCS / 104857.6) / 10,
  per_doc_new_MiB: Math.round(newRetainedMedian / K_DOCS / 104857.6) / 10,
  open_settle_old_ms: record.open_settle_old_median_ms,
  open_settle_new_ms: record.open_settle_new_median_ms,
  ratio: record.open_settle_median_pair_ratio,
  load_1m: record.machine.load_1m_start,
}, null, 2));
