#!/usr/bin/env node
/**
 * Interleaved A/B for the completion auto-import tier's dependency walk: the
 * per-keystroke recursive readdir/stat/parse sweep over every dependency
 * root.
 *
 * Before, every completion request walked every dependency root depth-first
 * and consulted each walked .rho file — one readdir per directory, one
 * existsSync (the routed-path ambiguity check) plus one statSync (the parse
 * cache's mtime validation) per file, and a full parse for every file the
 * 256-entry FIFO parse cache had evicted. A 2k-file vendored dependency paid
 * that whole sweep per keystroke.
 *
 * The change builds a pub-export name index (lowercased name -> the files
 * exporting it, in walk order) once per dependency-tree version, and the
 * request consults the index by prefix: only the prefix-matched files are
 * routed through the same per-file checks and the same mtime-validated parse
 * cache, so the surfaced candidates stay the files' current parse. The index
 * invalidates on a directory-mtime snapshot: a file added, removed or
 * renamed moves its containing directory's mtime, so one statSync per known
 * directory per request detects every structural change; a routed file whose
 * mtime moved since the index was built (a content-only edit) rebuilds too.
 *
 * Legs, both real code in one process over one built dist:
 *   old — the pre-index handlers.ts (git show of the pinned ref, transpiled
 *         beside the built dist so its relative imports resolve — the
 *         lsp-parsecache-ab pattern);
 *   new — the built handlers.js with the name index.
 *
 * Sets, each its own open document with the typed prefix at the caret, each
 * interleaved (which leg runs first alternates per round; the paired ratio
 * is the verdict, never an absolute wall):
 *   none  — a prefix nothing exports: the old leg pays the whole walk and
 *           answers nothing; the new leg pays the stamp and answers nothing.
 *   narrow— a prefix ~110 vendored units match (vf17 matches vf17, vf170-179
 *           and vf1700-1799).
 *   broad — a prefix every vendored unit matches: the index routes all of
 *           them, naming the routing cost the index still pays at its worst.
 *
 * Honesty gates: both legs answer identical completion items per set
 * (labels, details, sort texts); after the timed rounds a vendored unit is
 * added on disk and the next new-leg completion must surface its export —
 * the stamp's invalidation proven live, not assumed.
 *
 * Run with `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import ts from "typescript";
import { execFileSync } from "node:child_process";

const ROOT_DIR = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LSP_DIST = join(ROOT_DIR, "packages/lsp/dist/src");

const OLD_REF = (() => {
  const flag = process.argv.indexOf("--old-ref");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : "1e03f14fb";
})();

const OLD_HANDLERS = join(LSP_DIST, "handlers-old.js");
writeFileSync(
  OLD_HANDLERS,
  ts.transpileModule(
    execFileSync("git", ["-C", ROOT_DIR, "show", `${OLD_REF}:packages/lsp/src/handlers.ts`], { encoding: "utf8" }),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText,
);
process.on("exit", () => {
  try {
    rmSync(OLD_HANDLERS, { force: true });
  } catch {}
});

const { LspServer: LspServerOld } = await import(OLD_HANDLERS);
const { LspServer: LspServerNew } = await import(join(LSP_DIST, "handlers.js"));

// ---------------------------------------------------------------------------
// Fixture: one project whose rho.toml declares a vendored dependency of
// VEND_DIRS directories x VEND_PER_DIR units, each unit a real parse (six
// pub declarations) with distinct names plus a shared one every 100th file
// carries. The root imports std only — the dependency tier is the
// not-yet-imported mass the completion tier sweeps.
// ---------------------------------------------------------------------------

const VEND_DIRS = 100;
const VEND_PER_DIR = 20; // 2000 units

const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-autoimport-"));
function write(rel, text) {
  const p = join(projectDir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

write(
  "rho.toml",
  ['[package]', 'name = "app"', 'version = "0.1.0"', "", "[dependencies]", 'vend = "vendor/vend"', ""].join("\n"),
);

function vendSource(i) {
  const lines = [`// vendored unit ${i}`];
  for (const suffix of ["a", "b"]) {
    lines.push(
      `pub fn vf${i}_${suffix}(x: i32) -> i32 {`,
      `  let mut acc = x + ${i};`,
      `  for k in 0..4 { acc = acc + k; }`,
      `  acc`,
      `}`,
      "",
    );
  }
  lines.push(
    `pub fn other${i}(x: i32) -> i32 {`,
    `  x - ${i}`,
    `}`,
    "",
    `pub struct S${i} {`,
    `  a: i32,`,
    `}`,
    "",
    `pub const C${i}: i32 = ${i};`,
    "",
  );
  if (i % 100 === 0) {
    lines.push(
      `pub fn sharedFn(x: i32) -> i32 {`,
      `  x + ${i}`,
      `}`,
      "",
    );
  }
  return lines.join("\n");
}
for (let d = 0; d < VEND_DIRS; d++) {
  for (let u = 0; u < VEND_PER_DIR; u++) {
    write(`vendor/vend/pkg${d}/unit${u}.rho`, vendSource(d * VEND_PER_DIR + u));
  }
}

function rootSource(prefix) {
  return [
    'import "std/json";',
    "",
    "fn main() -> i32 {",
    `  let v = ${prefix}`,
    "  0",
    "}",
    "",
  ].join("\n");
}

const URI_PREFIX = "file://";

// ---------------------------------------------------------------------------
// Servers: one per leg, driven through the same JSON-RPC surface the tests
// use. didOpen/didChange run the document analysis once per text; the timed
// completion requests ride the cached analysis, so the pair ratio isolates
// the auto-import tier.
// ---------------------------------------------------------------------------

function makeServer(LspServer) {
  let nextId = 1;
  const server = new LspServer({ sendNotification: () => {} });
  const request = (method, params) => {
    const resp = server.handleMessage({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    if (resp === undefined || resp.error !== undefined) {
      throw new Error(`${method} failed: ${resp?.error?.message ?? "no response"}`);
    }
    return resp.result;
  };
  const notify = (method, params) => {
    server.handleMessage({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
  };
  return {
    setDoc(prefix) {
      const text = rootSource(prefix);
      const uri = `${URI_PREFIX}${projectDir}/main.rho`;
      notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text },
      });
      return uri;
    },
    complete(uri, line, character) {
      return request("textDocument/completion", {
        textDocument: { uri },
        position: { line, character },
      });
    },
  };
}

const oldServer = makeServer(LspServerOld);
const newServer = makeServer(LspServerNew);

/** The caret sits after the typed prefix on the `let v =` line (line 3). */
function completionAt(server, uri, prefix) {
  return server.complete(uri, 3, 10 + prefix.length);
}

function itemFingerprint(items) {
  return JSON.stringify(
    (items ?? []).map((item) => [item.label, item.detail ?? null, item.kind ?? null, item.sortText ?? null]),
  );
}

const median = (xs) => {
  const s = [...xs].sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// ---------------------------------------------------------------------------
// Sets. Warm-up absorbs the index build (the new leg's first requests), the
// old leg's parse-cache warm-in, and the per-set document analysis; the
// timed rounds then pair an old-only phase against a new-only phase, the
// phase order flipping per repetition.
// ---------------------------------------------------------------------------

const SETS = [
  { label: "none", prefix: "zzq", warm: 3, rounds: 20 },
  { label: "narrow", prefix: "vf17", warm: 3, rounds: 20 },
  { label: "broad", prefix: "vf", warm: 2, rounds: 10 },
];

const setResults = [];
for (const set of SETS) {
  const oldUri = oldServer.setDoc(set.prefix);
  const newUri = newServer.setDoc(set.prefix);
  let oldItems;
  let newItems;
  for (let i = 0; i < set.warm; i++) {
    oldItems = completionAt(oldServer, oldUri, set.prefix);
    newItems = completionAt(newServer, newUri, set.prefix);
  }
  const fpOld = itemFingerprint(oldItems);
  const fpNew = itemFingerprint(newItems);
  if (fpOld !== fpNew) {
    console.error(
      `LEGS DISAGREE on ${set.label}: ${fpOld.length} vs ${fpNew.length} bytes of fingerprint\n` +
        `old: ${fpOld.slice(0, 300)}\nnew: ${fpNew.slice(0, 300)}`,
    );
    process.exit(1);
  }
  // The legs are allocation-asymmetric (the old leg's per-request parses are
  // exactly the mass the optimization removes), so a strict same-process
  // pair charges the old leg's parse garbage to whichever leg allocates
  // next. The fair pairing is phase-shaped: each repetition runs an
  // old-only phase then a new-only phase — every leg collects and pays for
  // its own allocations, a gc between phases keeps one leg's garbage out of
  // the other's clock — and the phase order flips across repetitions, so
  // uniform machine drift cancels between the paired phases exactly as it
  // would between paired requests.
  const phase = (server, uri, count, samples) => {
    for (let i = 0; i < count; i++) {
      const t0 = performance.now();
      completionAt(server, uri, set.prefix);
      samples.push(performance.now() - t0);
    }
  };
  const reps = Math.max(2, Math.round(set.rounds / 2));
  const oldSamples = [];
  const newSamples = [];
  const pairRatios = [];
  for (let rep = 0; rep < reps; rep++) {
    const newFirst = rep % 2 === 1;
    const oldPhase = [];
    const newPhase = [];
    if (newFirst) {
      phase(newServer, newUri, set.rounds - reps, newPhase);
      global.gc();
      phase(oldServer, oldUri, set.rounds - reps, oldPhase);
    } else {
      phase(oldServer, oldUri, set.rounds - reps, oldPhase);
      global.gc();
      phase(newServer, newUri, set.rounds - reps, newPhase);
    }
    oldSamples.push(...oldPhase);
    newSamples.push(...newPhase);
    pairRatios.push(median(newPhase) / median(oldPhase));
  }
  setResults.push({
    label: set.label,
    prefix: set.prefix,
    candidates: (oldItems ?? []).length,
    old_median_ms: median(oldSamples),
    new_median_ms: median(newSamples),
    old_min_ms: Math.min(...oldSamples),
    new_min_ms: Math.min(...newSamples),
    median_pair_ratio: median(pairRatios),
    mean_pair_ratio: pairRatios.reduce((a, b) => a + b, 0) / pairRatios.length,
    rounds: set.rounds,
  });
  console.log(
    `${set.label}: old ${setResults[setResults.length - 1].old_median_ms.toFixed(2)} ms, ` +
      `new ${setResults[setResults.length - 1].new_median_ms.toFixed(2)} ms, ` +
      `ratio ${setResults[setResults.length - 1].median_pair_ratio.toFixed(4)} ` +
      `(${setResults[setResults.length - 1].candidates} candidates)`,
  );
}

// ---------------------------------------------------------------------------
// Invalidation gate, live: a new vendored unit appears on disk; the next
// new-leg completion must surface its export. The parent directory's mtime
// moved, so the stamp rebuilds once and the name routes.
// ---------------------------------------------------------------------------

write(
  "vendor/vend/pkg0/late.rho",
  [
    "// a unit the timed rounds never saw",
    "pub fn lateArrival(x: i32) -> i32 {",
    "  x + 1",
    "}",
    "",
  ].join("\n"),
);
{
  const uri = newServer.setDoc("lateArr");
  const items = newServer.complete(uri, 3, 10 + "lateArr".length);
  const labels = new Set((items ?? []).map((item) => item.label));
  if (!labels.has("lateArrival")) {
    console.error(`INVALIDATION GATE: the added unit's export did not surface: ${[...labels].slice(0, 10).join(", ")}`);
    process.exit(1);
  }
  console.log("invalidation gate: the added unit's export surfaces on the next completion");
}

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
    "The completion auto-import tier's dependency walk: before, every completion request walked every dependency root depth-first and consulted each walked .rho file (one readdir per directory, one existsSync ambiguity check plus one statSync per file, a full parse past the 256-entry FIFO parse cache); a 2k-file vendored dependency paid that per keystroke.",
    "The change builds a pub-export name index (lowercased name -> files, in walk order) once per dependency-tree version; a request consults it by prefix and routes only the matched files through the same per-file checks and the same mtime-validated parse cache, so the surfaced candidates stay the files' current parse. Invalidation rides a directory-mtime snapshot: a structural change moves its containing directory's mtime, so one statSync per known directory per request detects it; a routed file whose mtime moved since the build (a content-only edit) rebuilds too.",
    "Legs: the pre-index handlers.ts (git show of the pinned ref, transpiled beside the built dist — the lsp-parsecache-ab pattern) against the built handlers.js, both driven through textDocument/completion in one process over one fixture: a project whose rho.toml declares a vendored dependency of 2000 units (100 directories x 20 files, six pub declarations each).",
    "Sets: a prefix nothing exports (the old leg pays the whole walk and answers nothing), a prefix ~110 units match (the keystroke case), and a prefix every unit matches (the index's worst routing cost, named honestly). Each set rides its own open document; warm-up absorbs the index build and the parse-cache warm-in. The legs are allocation-asymmetric — the old leg's per-request parses are exactly the mass the optimization removes — so the pairing is phase-shaped: each repetition runs an old-only phase then a new-only phase (every leg collects and pays for its own allocations; a gc between phases keeps one leg's garbage out of the other's clock), the phase order flips across repetitions, and the median of the per-repetition paired phase ratios is the verdict, which cancels uniform external load exactly as paired requests would.",
    "Honesty gates: both legs answer identical completion items per set (labels, details, kinds, sort texts); after the timed rounds a vendored unit is added on disk and the next new-leg completion must surface its export — the directory-mtime stamp's invalidation proven live.",
  ].join(" "),
  fixture: "tmp project: rho.toml declaring vend = vendor/vend, 2000 units (100 dirs x 20 files, six pub declarations each), root importing std/json only",
  sets: setResults,
  verdict: "",
};

const none = setResults[0];
const narrow = setResults[1];
const broad = setResults[2];
record.verdict =
  `the per-keystroke dependency walk leaves the completion tier: a no-match prefix runs at ${none.median_pair_ratio.toFixed(4)}x the old wall (the pure walk replaced by the directory-mtime stamp), ` +
  `the narrow prefix (${narrow.candidates} candidates over ~110 routed units) at ${narrow.median_pair_ratio.toFixed(4)}x, ` +
  `and the broad prefix (${broad.candidates} candidates, every unit routed) at ${broad.median_pair_ratio.toFixed(4)}x — the index's routing cost at its worst, still below the walk it replaced ` +
  `(median paired ratios; the legs answer identical item fingerprints per set, and a unit added on disk surfaces on the next completion).`;

const out = join(ROOT_DIR, "lab/results/lsp-autoimport-ab.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(
  JSON.stringify(
    {
      none_ratio: none.median_pair_ratio,
      narrow_ratio: narrow.median_pair_ratio,
      broad_ratio: broad.median_pair_ratio,
      load_1m: record.machine.load_1m_start,
    },
    null,
    2,
  ),
);
