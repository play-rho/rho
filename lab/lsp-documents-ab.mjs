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
 * module, declared through a real `rho.toml` manifest plus the
 * `node_modules/@play-rho/std` install link — the route the LSP's manifest
 * walk resolves `std/...` imports through. (The committed fixture this file
 * replaces wrote no manifest, so the std closure never resolved: six
 * publishes carrying five cannot-resolve diagnostics each, 41.7 MiB
 * retained on BOTH legs, delta 0% — and because the fingerprint law only
 * pinned the legs against each other, the broken fixture passed its own
 * check silently. The positive gates below close that hole.)
 *
 * Gates, before any measurement: (1) the resolved-closure shape — zero
 * cannot-resolve diagnostics in every publish, and the settled store holds
 * the closure (per-doc project tables with the std units, non-empty
 * functions/typeOf tables, a per-doc exclusive mass over a floor);
 * (2) the legs' prune state — when exactly one leg carries the
 * query-surface prune (`pruneStateForQueries`), the measurement must show
 * it (retention and wire both under 0.9x the old leg), skipped with a named
 * line when the calibration kernel says the clock is misbiased, and
 * reported as "same prune state on both legs" when neither or both carry
 * it, so a 0% delta can never pass silently again.
 *
 * Fields per leg: the interleaved rounds' gc'd heaps (min-of-N is the
 * headline statistic, all samples recorded), the open-to-settled wall,
 * the byte-equal query corpus (hover, completion, signature help,
 * highlight, definition, references, document symbols, call hierarchy over
 * a fixed cursor set — demanded byte-equal against the other leg), the
 * drop-ladder composition (memo / tokens+comments / analysis / module+
 * project / documents map — the exclusive per-document mass), one state's
 * `v8.serialize` byte length (the wire clone), and the one-at-a-time
 * marginal ladder (the per-document marginal slope). The calibration
 * kernel's reading and the load averages ride the record: a number from a
 * loaded machine names its load (the wall-measurement recipe's law).
 *
 * Run with `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, mkdirSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import { serialize as v8Serialize } from "node:v8";
import ts from "typescript";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LSP_DIST = join(ROOT, "packages/lsp/dist/src");
// The old leg's ref: `master` by default (the record's original A/B pitted
// the pre-prune master against the built prune), `--old-ref <ref>` for a
// retake once master itself carries the lever — the memreuse-retention
// pattern, so a retake can pit any pinned ref against the built tree.
const OLD_REF = (() => {
  const flag = process.argv.indexOf("--old-ref");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : "master";
})();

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
const OLD_JOB_TEXT = transpile(await readFromGit("packages/lsp/src/analysisJob.ts", OLD_REF));
writeFileSync(OLD_JOB, OLD_JOB_TEXT);
const OLD_WORKER_TEXT = transpile(await readFromGit("packages/lsp/src/analysisWorker.ts", OLD_REF)).replace(
  `from "./analysisJob.js"`,
  `from "./analysisJob-old.js"`,
);
writeFileSync(OLD_WORKER, OLD_WORKER_TEXT);
const OLD_HANDLERS_TEXT = transpile(await readFromGit("packages/lsp/src/handlers.ts", OLD_REF))
  .replaceAll(`from "./analysisJob.js"`, `from "./analysisJob-old.js"`)
  .replaceAll(`"./analysisWorker.js"`, `"./analysisWorker-old.js"`);
writeFileSync(OLD_HANDLERS, OLD_HANDLERS_TEXT);
process.on("exit", () => {
  for (const f of [OLD_HANDLERS, OLD_JOB, OLD_WORKER]) {
    try {
      unlinkSync(f);
    } catch {}
  }
});

const NEW_JOB_TEXT = readFileSync(join(LSP_DIST, "analysisJob.js"), "utf8");
// The legs' prune state: the query-surface prune is the one feature this
// A/B exists to toggle, so the harness names which side carries it.
const oldHasPrune = OLD_JOB_TEXT.includes("pruneStateForQueries");
const newHasPrune = NEW_JOB_TEXT.includes("pruneStateForQueries");
const pruneToggled = oldHasPrune !== newHasPrune;

const { LspServer: LspServerOld } = await import(OLD_HANDLERS);
const { LspServer: LspServerNew } = await import(join(LSP_DIST, "handlers.js"));

if (typeof global.gc !== "function") {
  console.error("this harness measures gc'd heaps — run it with `node --expose-gc`");
  process.exit(1);
}
const settle = async () => {
  global.gc();
  global.gc();
  await new Promise((resolve) => setTimeout(resolve, 25));
  global.gc();
};
const heapBytes = () => process.memoryUsage().heapUsed;

// The calibration kernel (the compiler's one clock anchor) rides the record:
// a retention number measured on a misbiased clock is still exact (bytes do
// not stretch), but the walls and the gate assertions are not — the recipe's
// naming law wants the reading on the record either way.
const { calibrationReading } = await import(
  pathToFileURL(join(ROOT, "packages/compiler/dist/src/calibration.js")).href
);
const calibration = calibrationReading();
const loadStart = os.loadavg()[0];

// ---------------------------------------------------------------------------
// Fixture: K roots of one project, each importing the five std units plus
// util.rho (the 31-file closure the other measurements name), routed through
// a real manifest dependency — the route a workspace consumer spells.
// ---------------------------------------------------------------------------

const K_DOCS = 6;
const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-docs-ab-"));
const write = (rel, text) => writeFileSync(join(projectDir, rel), text);

// The manifest route (the fix): `std/...` resolves only through a declared
// dependency — the LSP's manifest walk reads the rho.toml table and routes
// the `std` scope at the installed package's source root.
write(
  "rho.toml",
  [
    "[package]",
    'name = "lsp-docs-ab-fixture"',
    'version = "0.1.0"',
    "",
    "[dependencies]",
    'std = { package = "@play-rho/std", version = "^0.1.0" }',
    "",
  ].join("\n"),
);
mkdirSync(join(projectDir, "node_modules", "@play-rho"), { recursive: true });
symlinkSync(join(ROOT, "packages/std"), join(projectDir, "node_modules", "@play-rho", "std"), "dir");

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
const docText = (i) =>
  [
    ...stdImports,
    'import "util";',
    "",
    `fn main${i}() -> i32 {`,
    `  let n = math.abs(-${i + 3});`,
    '  let s = text.trim("  x  ");',
    "  let j = json.parse(string.intoBytes(s)).unwrapOr(json.obj([]));",
    "  util.twice(n) + s.len() + j.memberCount()",
    "}",
    "",
  ].join("\n");
const docs = [];
for (let i = 0; i < K_DOCS; i++) {
  const text = docText(i);
  write(`main${i}.rho`, text);
  docs.push({ uri: pathToFileURL(join(projectDir, `main${i}.rho`)).href, text, path: `main${i}.rho` });
}

// The cursor set the query corpus asks over: every interesting resolution
// this fixture carries — qualified std calls, the builtin calls, the impl
// methods on std types, the local module call, the local binding. Offsets
// are the identifier heads; the in-call probes sit one past the open paren.
const corpusProbes = [
  { label: "math.abs", find: "math.abs", sigOffset: 9 },
  { label: "text.trim", find: "text.trim", sigOffset: 10 },
  { label: "json.parse", find: "json.parse", sigOffset: 10 },
  { label: "string.intoBytes", find: "string.intoBytes", sigOffset: 7 },
  { label: "json.obj", find: "json.obj", sigOffset: 9 },
  { label: "unwrapOr", find: ".unwrapOr(", sigOffset: 10 },
  { label: "s.len", find: "s.len()", sigOffset: 2 },
  { label: "j.memberCount", find: "j.memberCount()", sigOffset: 2 },
  { label: "util.twice", find: "util.twice", sigOffset: 11 },
  { label: "local n", find: "util.twice(n)", sigOffset: -1 },
  { label: "main fn", find: "fn main", sigOffset: -1 },
];
function probePositions(text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  const positionAt = (offset) => {
    const clamped = Math.max(0, Math.min(offset, text.length));
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= clamped) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: clamped - lineStarts[lo] };
  };
  const probes = [];
  for (const probe of corpusProbes) {
    const at = text.indexOf(probe.find);
    if (at !== -1) {
      probes.push({ label: probe.label, position: positionAt(at) });
      if (probe.sigOffset >= 0) {
        probes.push({ label: `${probe.label} (in call)`, position: positionAt(at + probe.sigOffset) });
      }
    }
  }
  return probes;
}

// ---------------------------------------------------------------------------
// One measured round: a fresh server, all K documents opened and settled,
// then the gc'd heap they retain. The publishes are the fingerprint.
// ---------------------------------------------------------------------------

async function openAndSettle(serverCtor) {
  const notifications = [];
  const s = new serverCtor({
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
  return { s, notifications, wallMs, nextId: () => nextId++ };
}

async function oneRound(serverCtor) {
  const { s, notifications, wallMs } = await openAndSettle(serverCtor);
  await settle();
  const retained = heapBytes();
  const fingerprint = notifications
    .filter((n) => n.method === "textDocument/publishDiagnostics")
    .map((n) => [n.params.uri.split("/").pop(), n.params.diagnostics.length])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  s.disposeWorker();
  return { retained, wallMs, fingerprint };
}

// ---------------------------------------------------------------------------
// Gate 0 — the resolved-closure shape: publishes free of cannot-resolve
// diagnostics and the settled store holding the closure. The old fixture
// failed this silently (five cannot-resolve diagnostics per document, both
// legs equal at delta 0%); it now fails loudly here.
// ---------------------------------------------------------------------------

function gateResolvedClosure(notifications, server, legName) {
  // The fixture type-checks clean; ANY published diagnostic is a broken
  // route (cannot-resolve imports were the old fixture's silent shape) or a
  // broken body, and both must stop the run before a record is written.
  const stray = notifications
    .filter((n) => n.method === "textDocument/publishDiagnostics")
    .flatMap((n) => n.params.diagnostics);
  if (stray.length > 0) {
    console.error(
      `GATE FAILED (${legName}): ${stray.length} published diagnostics on a fixture that must publish none — first: ${JSON.stringify(stray[0])}`,
    );
    process.exit(1);
  }
  for (const d of docs) {
    const state = server.getDocument(d.uri);
    if (state === undefined) {
      console.error(`GATE FAILED (${legName}): no stored state for ${d.path}`);
      process.exit(1);
    }
    const moduleCount = state.project?.modules?.length ?? 0;
    if (moduleCount < 30 || (state.project?.functions?.size ?? 0) === 0 || (state.analysis?.typeOf?.size ?? 0) === 0) {
      console.error(
        `GATE FAILED (${legName}): ${d.path} holds an unresolved shape — modules ${moduleCount}, functions ${state.project?.functions?.size ?? 0}, typeOf ${state.analysis?.typeOf?.size ?? 0}`,
      );
      process.exit(1);
    }
  }
}

// ---------------------------------------------------------------------------
// The query corpus: one byte-equal fingerprint of every served answer the
// design's gate names, over the fixed cursor set.
// ---------------------------------------------------------------------------

async function queryCorpus(serverCtor) {
  const { s, notifications, nextId } = await openAndSettle(serverCtor);
  const request = async (method, params) => {
    const response = await s.handleMessageAsync({
      jsonrpc: "2.0",
      id: nextId(),
      method,
      ...(params !== undefined ? { params } : {}),
    });
    return response?.result ?? null;
  };
  const corpus = {};
  const probes = docs.map((d) => ({ doc: d, probes: probePositions(d.text) }));
  for (const { doc, probes: positions } of probes) {
    const td = { textDocument: { uri: doc.uri } };
    corpus[`symbols:${doc.path}`] = await request("textDocument/documentSymbol", td);
    for (const { label, position } of positions) {
      const key = `${doc.path}@${label}`;
      corpus[`hover:${key}`] = await request("textDocument/hover", { ...td, position });
      corpus[`completion:${key}`] = await request("textDocument/completion", { ...td, position });
      corpus[`sigHelp:${key}`] = await request("textDocument/signatureHelp", { ...td, position });
      corpus[`highlight:${key}`] = await request("textDocument/documentHighlight", { ...td, position });
      corpus[`definition:${key}`] = await request("textDocument/definition", { ...td, position });
      corpus[`references:${key}`] = await request("textDocument/references", {
        ...td,
        position,
        context: { includeDeclaration: true },
      });
      const items = await request("textDocument/prepareCallHierarchy", { ...td, position });
      corpus[`callItem:${key}`] = items;
      if (Array.isArray(items) && items.length > 0) {
        corpus[`incoming:${key}`] = await request("callHierarchy/incomingCalls", { item: items[0] });
        corpus[`outgoing:${key}`] = await request("callHierarchy/outgoingCalls", { item: items[0] });
      }
    }
  }
  const fingerprint = notifications
    .filter((n) => n.method === "textDocument/publishDiagnostics")
    .map((n) => [n.params.uri.split("/").pop(), JSON.stringify(n.params.diagnostics)])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  s.disposeWorker();
  return { corpus: JSON.stringify(corpus), fingerprint: JSON.stringify(fingerprint) };
}

// ---------------------------------------------------------------------------
// Composition: one state's wire clone, then the drop ladder — the exclusive
// per-document mass the record's headline divides wrong today.
// ---------------------------------------------------------------------------

async function compositionRound(serverCtor) {
  const { s, notifications } = await openAndSettle(serverCtor);
  await settle();
  const allDocs = [...s.documents.values()];
  let wireBytes = null;
  let wireError = null;
  try {
    wireBytes = v8Serialize(s.getDocument(docs[0].uri)).byteLength;
  } catch (err) {
    wireError = String(err);
  }
  const h0 = heapBytes();
  s.analysisMemo.clear();
  await settle();
  const h1 = heapBytes();
  for (const d of allDocs) {
    d.tokens = [];
    d.comments = [];
  }
  await settle();
  const h2 = heapBytes();
  for (const d of allDocs) d.analysis = undefined;
  await settle();
  const h3 = heapBytes();
  for (const d of allDocs) {
    d.module = {};
    d.project = undefined;
  }
  await settle();
  const h4 = heapBytes();
  s.documents.clear();
  await settle();
  const h5 = heapBytes();
  const ladder = {
    memo_bytes: Math.max(0, h0 - h1),
    tokens_comments_bytes: Math.max(0, h1 - h2),
    analysis_bytes: Math.max(0, h2 - h3),
    module_project_bytes: Math.max(0, h3 - h4),
    documents_map_bytes: Math.max(0, h4 - h5),
  };
  const exclusive = h0 - h5;
  const fingerprint = notifications
    .filter((n) => n.method === "textDocument/publishDiagnostics")
    .map((n) => [n.params.uri.split("/").pop(), n.params.diagnostics.length])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  s.disposeWorker();
  return {
    wire_state_bytes: wireBytes,
    ...(wireError !== null ? { wire_state_error: wireError } : {}),
    ladder,
    exclusive_total_bytes: exclusive,
    exclusive_per_doc_bytes: Math.round(exclusive / K_DOCS),
    fingerprint,
  };
}

// ---------------------------------------------------------------------------
// The marginal ladder: documents opened one at a time on one clean server,
// gc after each settle — the per-document marginal slope the corrected
// accounting divides by.
// ---------------------------------------------------------------------------

async function marginalRound(serverCtor) {
  const s = new serverCtor({
    sendNotification: () => {},
    workerAnalysis: true,
    onProjectFileRead: () => {},
  });
  s.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { processId: null, rootUri: null, capabilities: {} } });
  await settle();
  const base = heapBytes();
  const heaps = [];
  for (const d of docs) {
    s.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri: d.uri, languageId: "rho", version: 1, text: d.text } },
    });
    await s.whenSettled(d.uri);
    await settle();
    heaps.push(heapBytes());
  }
  s.disposeWorker();
  const firstDoc = heaps[0] - base;
  const slope = (heaps[heaps.length - 1] - heaps[0]) / (heaps.length - 1);
  return { base, heaps, first_doc_bytes: firstDoc, per_doc_marginal_bytes: Math.round(slope) };
}

// ---------------------------------------------------------------------------
// Gates and the measurement.
// ---------------------------------------------------------------------------

const MiB = (bytes) => Math.round((bytes / 1048576) * 100) / 100;

{
  // Gate 0 on both legs, before anything is measured or recorded; the gate
  // rounds' publishes are the first fingerprint pair.
  const gateRound = async (ctor, legName) => {
    const { s, notifications } = await openAndSettle(ctor);
    const fingerprint = notifications
      .filter((n) => n.method === "textDocument/publishDiagnostics")
      .map((n) => [n.params.uri.split("/").pop(), n.params.diagnostics.length])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    gateResolvedClosure(notifications, s, legName);
    s.disposeWorker();
    return fingerprint;
  };
  const fpOld = await gateRound(LspServerOld, "old");
  const fpNew = await gateRound(LspServerNew, "new");
  if (JSON.stringify(fpOld) !== JSON.stringify(fpNew)) {
    console.error(`LEGS DISAGREE\nold: ${JSON.stringify(fpOld)}\nnew: ${JSON.stringify(fpNew)}`);
    process.exit(1);
  }
  console.log(
    `legs agree: ${fpOld.length} publishes, ${JSON.stringify(fpOld.map((f) => f[1]))} diagnostics; closure resolved on both legs (gate 0)`,
  );
}

// The query corpus: byte-equal or the run dies naming the method and probe.
const corpusOld = await queryCorpus(LspServerOld);
const corpusNew = await queryCorpus(LspServerNew);
const corpusEqual = corpusOld.corpus === corpusNew.corpus;
if (!corpusEqual) {
  const a = JSON.parse(corpusOld.corpus);
  const b = JSON.parse(corpusNew.corpus);
  const differing = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  console.error(
    `QUERY CORPUS DISAGREES (${differing.length} of ${Object.keys(a).length} answers differ); first: ${differing[0]}\nold: ${JSON.stringify(a[differing[0]])?.slice(0, 400)}\nnew: ${JSON.stringify(b[differing[0]])?.slice(0, 400)}`,
  );
  process.exit(1);
}
const publishesEqual = corpusOld.fingerprint === corpusNew.fingerprint;
if (!publishesEqual) {
  console.error(`PUBLISHED DIAGNOSTICS DISAGREE\nold: ${corpusOld.fingerprint.slice(0, 400)}\nnew: ${corpusNew.fingerprint.slice(0, 400)}`);
  process.exit(1);
}
console.log(`query corpus byte-equal (${Object.keys(JSON.parse(corpusOld.corpus)).length} answers over ${K_DOCS} documents)`);

// The composition and marginal ladders, one round per leg.
const compositionOld = await compositionRound(LspServerOld);
const compositionNew = await compositionRound(LspServerNew);
const marginalOld = await marginalRound(LspServerOld);
const marginalNew = await marginalRound(LspServerNew);
for (const [name, comp] of [["old", compositionOld], ["new", compositionNew]]) {
  if (comp.exclusive_per_doc_bytes <= 512 * 1024) {
    console.error(
      `GATE FAILED (${name} leg): the settled per-document exclusive mass is ${comp.exclusive_per_doc_bytes} bytes — no graphs retained, the fixture cannot measure retention`,
    );
    process.exit(1);
  }
}

// Retention and wall: interleaved rounds, fresh server per round, min-of-N
// the headline statistic (allocation churn only ever inflates a settled
// heap, so the min is the load-robust estimator).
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
const min = (xs) => Math.min(...xs);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const oldRetainedMin = min(oldRetained);
const newRetainedMin = min(newRetained);
const oldWallMedian = median(oldWalls);
const newWallMedian = median(newWalls);
const ratios = oldWalls.map((w, i) => newWalls[i] / w);
const medianRatio = median(ratios);

rmSync(projectDir, { recursive: true, force: true });

// Gate 1 — differing legs must measure differently. When exactly one leg
// carries the prune, a delta inside the noise band is a red, not a record.
// A misbiased clock skips the gate (a loaded machine inflates both legs'
// walls and can mask real deltas); the calibration reading is on the record.
let gate1 = "not applicable: both legs carry the same prune state";
if (pruneToggled) {
  const retentionRatio = newRetainedMin / oldRetainedMin;
  const wireRatio =
    compositionOld.wire_state_bytes !== null &&
    compositionNew.wire_state_bytes !== null
      ? compositionNew.wire_state_bytes / compositionOld.wire_state_bytes
      : null;
  if (calibration.verdict === "loaded") {
    gate1 = `SKIPPED: machine uniformly slow (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs ${calibration.referenceMs.toFixed(1)}ms anchor, ${calibration.ratio.toFixed(2)}x) — the prune-delta gate does not assert on a misbiased clock; read the recorded numbers instead`;
  } else if (retentionRatio > 0.9) {
    console.error(
      `GATE FAILED: the legs toggle the prune but retention moved to ${(retentionRatio * 100).toFixed(1)}% (needs <= 90%) — a pruned graph that retains like the full graph is not a prune`,
    );
    process.exit(1);
  } else if (wireRatio !== null && wireRatio > 0.9) {
    console.error(
      `GATE FAILED: the legs toggle the prune but the wire clone moved to ${(wireRatio * 100).toFixed(1)}% (needs <= 90%)`,
    );
    process.exit(1);
  } else {
    gate1 = `held: the prune toggles between the legs; retained ${(retentionRatio * 100).toFixed(1)}%, wire ${wireRatio === null ? "n/a" : `${(wireRatio * 100).toFixed(1)}%`} of the old leg`;
  }
}

const load1 = os.loadavg();
const loadEnd = load1[0];
const loadNote =
  loadEnd < 1.5
    ? `quiet window held (1-minute load ${loadEnd.toFixed(1)} < the recipe's 1.5 bar)`
    : `LOADED MACHINE: 1-minute load ${loadStart.toFixed(1)} -> ${loadEnd.toFixed(1)} against the recipe's 1.5 quiet bar — the numbers carry the load with them; the interleaved min-of-N and the paired legs absorb what load absorbs, and anything quoted as a wall must name this`;

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: os.cpus()[0]?.model ?? "unknown",
    os: `${os.type()} ${os.arch()}`,
    cores: os.cpus().length,
    load_1m_start: Math.round(loadStart * 10) / 10,
    load_1m_end: Math.round(loadEnd * 10) / 10,
    load_note: loadNote,
    calibration: {
      verdict: calibration.verdict,
      observed_ms: Math.round(calibration.observedMs * 100) / 100,
      reference_ms: calibration.referenceMs,
      ratio: Math.round(calibration.ratio * 1000) / 1000,
    },
  },
  method: [
    "K open documents of one project are opened on fresh real servers (worker analysis on) per interleaved round; the gc'd heap they retain is the documents' analysis states, and the open-to-settled wall pairs with the other leg's. The headline retention statistic is the MIN of the interleaved rounds (all samples recorded; medians beside them) — allocation churn only inflates a settled heap, so the min is the load-robust estimator.",
    `Legs: master's whole server (handlers, analysis job, worker — git show, transpiled beside the built dist with the old handlers' imports re-pointed at the old files) against the built server. Old leg carries the query-surface prune: ${oldHasPrune}; new leg: ${newHasPrune}.`,
    "Gates before any measurement: (1) the resolved-closure shape — zero cannot-resolve import diagnostics per publish and the settled store holding the closure (>= 30 project modules, non-empty functions and typeOf tables per document, per-document exclusive mass over a 512 KiB floor); (2) when exactly one leg carries the query-surface prune (pruneStateForQueries), retention and the wire clone must both measure <= 0.9x the other leg, the gate skipping with a named line under a loaded calibration; (3) the query corpus — hover, completion, signature help, highlight, definition, references, document symbols, call hierarchy prepare/incoming/outgoing over a fixed cursor set on every document — byte-equal against the other leg, and published diagnostics equal per document before and during the measurement.",
    `Accounting basis (corrected): the retained-bytes field is the whole measured process's heapUsed (TypeScript transpiler baseline, the server's own module heap, the once-per-session mass); the per-document mass is the EXCLUSIVE figure from the drop ladder and the MARGINAL figure from the one-at-a-time ladder, both recorded per leg. A per-doc number divided out of the whole-process retained field is not a per-document mass and this record no longer quotes one.`,
    `Fixture: ${K_DOCS} roots importing std/json + std/text + std/toml + std/iter + std/math + util.rho over the 31-file std closure, declared through a real rho.toml manifest plus the node_modules/@play-rho/std install link — the route the manifest walk resolves std imports through. (The fixture this file replaces wrote no manifest: the closure never resolved, five cannot-resolve diagnostics rode every publish, and both legs read equal at delta 0% — a zero the fingerprint law could not see because it only ever pinned the legs against each other.)`,
  ].join(" "),
  fixture: `tmp project: ${K_DOCS} roots + util.rho over the 31-file std closure, manifest-routed (rho.toml + node_modules/@play-rho/std link)`,
  document_count: K_DOCS,
  prune_legs: { old_has_prune: oldHasPrune, new_has_prune: newHasPrune, toggled: pruneToggled, gate: gate1 },
  corpus: {
    queries: Object.keys(JSON.parse(corpusOld.corpus)).length,
    byte_equal: true,
    publishes_equal: true,
  },
  retained_old_bytes: oldRetainedMin,
  retained_new_bytes: newRetainedMin,
  retained_delta_pct: Math.round(((newRetainedMin - oldRetainedMin) / oldRetainedMin) * 10000) / 100,
  retained_old_median_bytes: Math.round(median(oldRetained)),
  retained_new_median_bytes: Math.round(median(newRetained)),
  retained_samples_old: oldRetained,
  retained_samples_new: newRetained,
  open_settle_old_median_ms: Math.round(oldWallMedian * 10) / 10,
  open_settle_new_median_ms: Math.round(newWallMedian * 10) / 10,
  open_settle_median_pair_ratio: Math.round(medianRatio * 1000) / 1000,
  composition_old: compositionOld,
  composition_new: compositionNew,
  marginal_old: marginalOld,
  marginal_new: marginalNew,
  verdict: "",
};

record.verdict =
  `${K_DOCS} open documents of one project: whole-process retained ${MiB(oldRetainedMin)} -> ${MiB(newRetainedMin)} MiB at the rounds' min (${record.retained_delta_pct}%); the honest per-document basis is the ladders', not the whole-heap division — exclusive per doc ${MiB(compositionOld.exclusive_per_doc_bytes)} -> ${MiB(compositionNew.exclusive_per_doc_bytes)} MiB, marginal per doc ${MiB(marginalOld.per_doc_marginal_bytes)} -> ${MiB(marginalNew.per_doc_marginal_bytes)} MiB, one state's wire clone ${compositionOld.wire_state_bytes === null ? "unmeasured" : `${MiB(compositionOld.wire_state_bytes)} MB`} -> ${compositionNew.wire_state_bytes === null ? "unmeasured" : `${MiB(compositionNew.wire_state_bytes)} MB`}. ` +
  `The query corpus (${record.corpus.queries} answers) and the published diagnostics are byte-equal across the legs. ${gate1}. ` +
  `Machine: ${record.machine.load_note}; calibration ${calibration.verdict} at ${calibration.ratio.toFixed(2)}x.`;

// The output path: the committed record by default; `--out <file>` writes
// elsewhere, so a retake records beside the original instead of over it.
const outArg = (() => {
  const flag = process.argv.indexOf("--out");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : null;
})();
const out = outArg !== null ? pathResolve(outArg) : join(ROOT, "lab/results/lsp-documents.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(
  JSON.stringify(
    {
      retained_old_MiB: MiB(oldRetainedMin),
      retained_new_MiB: MiB(newRetainedMin),
      exclusive_per_doc_old_MiB: MiB(compositionOld.exclusive_per_doc_bytes),
      exclusive_per_doc_new_MiB: MiB(compositionNew.exclusive_per_doc_bytes),
      marginal_per_doc_old_MiB: MiB(marginalOld.per_doc_marginal_bytes),
      marginal_per_doc_new_MiB: MiB(marginalNew.per_doc_marginal_bytes),
      wire_old_MB: compositionOld.wire_state_bytes === null ? null : Math.round(compositionOld.wire_state_bytes / 10485.76) / 100,
      wire_new_MB: compositionNew.wire_state_bytes === null ? null : Math.round(compositionNew.wire_state_bytes / 10485.76) / 100,
      open_settle_old_ms: record.open_settle_old_median_ms,
      open_settle_new_ms: record.open_settle_new_median_ms,
      ratio: record.open_settle_median_pair_ratio,
      load_1m: record.machine.load_1m_end,
      calibration: `${calibration.verdict} ${calibration.ratio.toFixed(2)}x`,
    },
    null,
    2,
  ),
);
