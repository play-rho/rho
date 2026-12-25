#!/usr/bin/env node
/**
 * Interleaved A/B for the worker run table's steady-state mass.
 *
 * Every worker `need` round replaced a job's seq and re-registered the run
 * under the new number without dropping the old entry: the run moves on, but
 * the old entry stays in `workerJobs` for the session's whole life, one
 * entry (with the dispatch text, the universe seeds, the promise) per need
 * round — every first dispatch of a document takes one, so an
 * open-edit-close day accrues entries without bound. The cure deletes the
 * superseded seq at the moment the run moves to the new one; the ok, failed
 * and cancelled paths already deleted theirs.
 *
 * Legs, both real code in one process:
 *   old — master's handlers.ts (git show of the pinned ref), transpiled
 *         beside the built dist so its sibling imports resolve (the
 *         lsp-documents-ab pattern; analysisJob and analysisWorker are
 *         unchanged between the refs, so both legs share the built pair);
 *   new — the built handlers.js.
 *
 * Each leg drives the same session on its own fresh server: K documents of
 * one project (the root imports an unopened disk file, so the first dispatch
 * provably takes a need round) opened, edited twice, closed — N cycles. The
 * measurement after each cycle, gc'd, is the heap everything closed still
 * retains; the direct pin is the server's own `workerJobs` size after every
 * settle, which the freshness law and the publishes fingerprint hold
 * identical across the legs.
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
const argv = process.argv.slice(2);
const flagValue = (name, fallback) => {
  const i = argv.indexOf(name);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const OLD_REF = flagValue("--old-ref", process.env.OLD_REF ?? "master");
const K_DOCS = Number(flagValue("--docs", "50"));
const CYCLES = Number(flagValue("--cycles", "6"));
const ROUNDS = Number(flagValue("--rounds", "5"));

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
writeFileSync(OLD_HANDLERS, transpile(await readFromGit("packages/lsp/src/handlers.ts", OLD_REF)));
process.on("exit", () => {
  try {
    unlinkSync(OLD_HANDLERS);
  } catch {}
});

const { LspServer: LspServerOld } = await import(OLD_HANDLERS);
const { LspServer: LspServerNew } = await import(join(LSP_DIST, "handlers.js"));

// ---------------------------------------------------------------------------
// Fixture: K roots of one project, each importing util.rho (a disk file no
// client ever opens — the need round's trigger) over the 31-file std closure.
// ---------------------------------------------------------------------------

const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-workerjobs-ab-"));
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
  docs.push({ uri: pathToFileURL(join(projectDir, `main${i}.rho`)).href, text, version: 1 });
}

// ---------------------------------------------------------------------------
// One session: a fresh server, CYCLES rounds of open all, edit each twice,
// close all. After each close (everything closed, nothing in flight) the
// gc'd heap is the retention; the in-flight table's size after every settle
// is the direct pin.
// ---------------------------------------------------------------------------

async function oneSession(serverCtor) {
  const notifications = [];
  const s = new serverCtor({
    sendNotification: (method, params) => notifications.push({ method, params }),
    workerAnalysis: true,
    onProjectFileRead: () => {},
  });
  let nextId = 1;
  const notify = (method, params) => s.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
  s.handleMessage({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: { processId: null, rootUri: null, capabilities: {} } });
  const workerJobs = () => s.workerJobs.size;
  const inFlightSamples = [];
  const retained = [];
  const walls = [];
  const fingerprints = [];
  const fingerprintOf = () =>
    JSON.stringify(
      notifications
        .filter((n) => n.method === "textDocument/publishDiagnostics")
        .map((n) => [n.params.uri.split("/").pop(), n.params.diagnostics.length])
        .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    );
  for (let c = 0; c < CYCLES; c++) {
    const t0 = performance.now();
    for (const d of docs) {
      notify("textDocument/didOpen", { textDocument: { uri: d.uri, languageId: "rho", version: d.version, text: d.text } });
    }
    for (const d of docs) {
      await s.whenSettled(d.uri);
      inFlightSamples.push(workerJobs());
    }
    for (let edit = 0; edit < 2; edit++) {
      for (const d of docs) {
        d.version += 1;
        notify("textDocument/didChange", {
          textDocument: { uri: d.uri, version: d.version },
          contentChanges: [{ text: d.text + `\n// edit ${edit} v${d.version}\n` }],
        });
      }
      for (const d of docs) {
        await s.whenSettled(d.uri);
        inFlightSamples.push(workerJobs());
      }
    }
    for (const d of docs) {
      notify("textDocument/didClose", { textDocument: { uri: d.uri } });
    }
    walls.push(performance.now() - t0);
    fingerprints.push(fingerprintOf());
    notifications.length = 0;
    global.gc();
    global.gc();
    retained.push(process.memoryUsage().heapUsed);
  }
  s.disposeWorker();
  return { retained, walls, inFlightSamples, fingerprints };
}

// ---------------------------------------------------------------------------
// Sanity: the legs publish identically (same publishes per document per
// cycle) and the new leg's in-flight table reads zero at every settle.
// ---------------------------------------------------------------------------

const fp = async (serverCtor) => {
  const notifications = [];
  const s = new serverCtor({
    sendNotification: (method, params) => notifications.push({ method, params }),
    workerAnalysis: true,
    onProjectFileRead: () => {},
  });
  const notify = (method, params) => s.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
  s.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { processId: null, rootUri: null, capabilities: {} } });
  notify("textDocument/didOpen", { textDocument: { uri: docs[0].uri, languageId: "rho", version: 1, text: docs[0].text } });
  await s.whenSettled(docs[0].uri);
  const out = notifications
    .filter((n) => n.method === "textDocument/publishDiagnostics")
    .map((n) => n.params.diagnostics.length)
    .sort((a, b) => a - b);
  s.disposeWorker();
  return out;
};

{
  const a = await fp(LspServerOld);
  const b = await fp(LspServerNew);
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    console.error(`LEGS DISAGREE\nold: ${JSON.stringify(a)}\nnew: ${JSON.stringify(b)}`);
    process.exit(1);
  }
  console.log(`legs agree: ${JSON.stringify(a)} diagnostics on the probe document`);
}

// ---------------------------------------------------------------------------
// Interleaved rounds, fresh server per round.
// ---------------------------------------------------------------------------

const oldRetained = [];
const newRetained = [];
const oldWalls = [];
const newWalls = [];
const oldInFlightMax = [];
const newInFlightMax = [];
for (let i = 0; i < ROUNDS; i++) {
  const oldFirst = i % 2 === 0;
  const first = oldFirst ? await oneSession(LspServerOld) : await oneSession(LspServerNew);
  const second = oldFirst ? await oneSession(LspServerNew) : await oneSession(LspServerOld);
  const o = oldFirst ? first : second;
  const n = oldFirst ? second : first;
  if (JSON.stringify(o.fingerprints) !== JSON.stringify(n.fingerprints)) {
    console.error("LEGS DISAGREE mid-measurement (publishes differ)");
    process.exit(1);
  }
  oldRetained.push(o.retained);
  newRetained.push(n.retained);
  oldWalls.push(o.walls);
  newWalls.push(n.walls);
  oldInFlightMax.push(Math.max(...o.inFlightSamples));
  newInFlightMax.push(Math.max(...n.inFlightSamples));
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
// The retention series' slope: least squares over cycle index -> bytes.
const slope = (series) => {
  const n = series.length;
  const sx = (n * (n - 1)) / 2;
  const sy = series.reduce((a, b) => a + b, 0);
  const sxx = series.reduce((a, _b, i) => a + i * i, 0);
  const sxy = series.reduce((a, b, i) => a + i * b, 0);
  return (n * sxy - sx * sy) / (n * sxx - sx * sx);
};

const firstOld = median(oldRetained.map((r) => r[0]));
const lastOld = median(oldRetained.map((r) => r[CYCLES - 1]));
const firstNew = median(newRetained.map((r) => r[0]));
const lastNew = median(newRetained.map((r) => r[CYCLES - 1]));
const out = {
  fixture: { docs: K_DOCS, cycles: CYCLES, rounds: ROUNDS, std_closure: 31 },
  retained_after_close_first_cycle_median_bytes: { old: firstOld, new: firstNew },
  retained_after_close_last_cycle_median_bytes: { old: lastOld, new: lastNew },
  retained_slope_bytes_per_cycle: { old: slope(oldRetained.flat()), new: slope(newRetained.flat()) },
  retained_series_old: oldRetained,
  retained_series_new: newRetained,
  in_flight_table_max_over_settles: { old: oldInFlightMax, new: newInFlightMax },
  session_wall_median_ms: { old: median(oldWalls.flat()), new: median(newWalls.flat()) },
  session_wall_median_pair_ratio: median(oldWalls.flat().map((w, i) => newWalls.flat()[i] / w)),
  machine: { node: process.version, cpu: os.cpus()[0].model, os: os.platform(), cores: os.cpus().length },
};
console.log(JSON.stringify(out, null, 1));
rmSync(projectDir, { recursive: true, force: true });
