#!/usr/bin/env node
/**
 * The js-promise-integration staged evaluation
 * (lab/results/js-promise-integration.json) — the reserved
 * `js-promise-integration` tier's evaluation record. The tier is the async
 * surface's optional fast path: where an engine carries JS Promise
 * Integration, an awaited host call could suspend the wasm frame and resume
 * it on the host's answer, instead of the callback form's re-entry. The
 * portable callback form waits for nothing; this record measures what the
 * tier would buy and what it costs on the one engine family this machine
 * runs it on, so the defer verdict carries numbers.
 *
 * Stages:
 *   1. The shipped shape — what the proposal IS on an engine at or past its
 *      floor (Node 26 here): the JS API (`WebAssembly.Suspending` /
 *      `WebAssembly.promising`) default-on, module bytes unchanged (a plain
 *      baseline module carries the whole tier; the import-shaped `wasm:`
 *      namespace form of the early drafts does not validate), and an
 *      unwrapped suspend refusing by name.
 *   2. The per-completion latency A/B — one value crossing the boundary per
 *      completion, four spellings, interleaved, min across rounds:
 *        sync       — today's extern machinery (no async at all)
 *        callback   — the portable road: the host import defers on a
 *                     microtask and re-enters through an export (the shape
 *                     the async surface's callback form lowers to)
 *        jspi       — `promising` export + `Suspending` import, the wasm
 *                     frame suspending and resuming per call
 *        jspi-plain — the `Suspending` wrapper over a sync-returning host
 *                     (the tier's machinery present, the suspension absent —
 *                     the no-suspend control)
 *
 * Run: node lab/jspi-probe.mjs [--out lab/results/js-promise-integration.json]
 */

import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: { out: { type: "string", default: "lab/results/js-promise-integration.json" } },
});

// ---------------------------------------------------------------------------
// A minimal wasm builder — the same hand-assembled-bytes discipline the
// features.ts probes use.

function leb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function sec(id, body) {
  return [id, ...leb(body.length), ...body];
}

function module_(sections) {
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
}

function nameOf(s) {
  return [s.length, ...[...s].map((c) => c.charCodeAt(0))];
}

/** modA: import "h"."f" (i32)->i32; export "g" (i32)->i32 = f(x) + 1. The
 * module the sync, jspi and jspi-plain legs share — its bytes are plain
 * baseline on every engine, which IS the shipped proposal's shape. */
function roundTripModule() {
  const type = sec(1, [1, 0x60, 1, 0x7f, 1, 0x7f]);
  const imps = sec(2, [1, ...nameOf("h"), ...nameOf("f"), 0x00, 0]);
  const funcs = sec(3, [1, 0]);
  const exps = sec(7, [1, ...nameOf("g"), 0x00, 1]);
  const body = [0, 0x20, 0, 0x10, 0, 0x41, 0x01, 0x6a, 0x0b];
  const code = sec(10, [1, ...leb(body.length), ...body]);
  return module_([type, imps, funcs, exps, code]);
}

/** modB: the callback form — import "h"."f" (i32)->() that the host answers
 * later; export "g" (i32)->() = f(x); export "onDone" (i32)->() = sink := x;
 * export "sink" () -> i32 = sink. One completion = one arg in, one deferred
 * re-entry carrying the value, one getter read. */
function callbackModule() {
  const type = sec(1, [2, 0x60, 1, 0x7f, 0, 0x60, 0, 1, 0x7f]); // (i32)->(), ()->i32
  const imps = sec(2, [1, ...nameOf("h"), ...nameOf("f"), 0x00, 0]);
  const funcs = sec(3, [3, 0, 0, 1]); // g, onDone over (i32)->(); sink over ()->i32
  const globals = sec(6, [1, 0x7f, 0x01, 0x41, 0x00, 0x0b]); // (mut i32) = 0
  const exps = sec(7, [3, ...nameOf("g"), 0x00, 1, ...nameOf("onDone"), 0x00, 2, ...nameOf("sink"), 0x00, 3]);
  const gBody = [0, 0x20, 0, 0x10, 0, 0x0b];
  const onDoneBody = [0, 0x20, 0, 0x24, 0, 0x0b];
  const sinkBody = [0, 0x23, 0, 0x0b];
  const code = sec(10, [
    3,
    ...leb(gBody.length), ...gBody,
    ...leb(onDoneBody.length), ...onDoneBody,
    ...leb(sinkBody.length), ...sinkBody,
  ]);
  return module_([type, imps, funcs, globals, exps, code]);
}

/** modNS: the early draft's import-shaped form — an import from the reserved
 * `wasm:js-promise-integration` namespace. Expected to REFUSE validation on
 * today's engines: the shipped proposal needs no module bytes at all. */
function namespaceModule() {
  const type = sec(1, [1, 0x60, 1, 0x7f, 1, 0x7f]);
  const imps = sec(2, [1, ...nameOf("wasm:js-promise-integration"), ...nameOf("x"), 0x00, 0]);
  const funcs = sec(3, [1, 0]);
  const exps = sec(7, [0]);
  const code = sec(10, [1, 2, 0, 0x0b]);
  return module_([type, imps, funcs, exps, code]);
}

// ---------------------------------------------------------------------------

const CALLS = 20000;
const ROUNDS = 5;

const record = {
  record: "js-promise-integration: the staged evaluation of the reserved JSPI tier — the shipped shape on an at-floor engine, the per-completion latency A/B (sync extern vs callback re-entry vs suspending round-trip), the boundary census and the verdict",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.platform()} ${osMod.arch()}`,
    load_1m: osMod.loadavg()[0],
  },
  proposal_note:
    "JS Promise Integration shipped: Chrome 137, Firefox 153, Safari 27, Node 26, Deno 2.3.2; wasmtime none (it routes async through the component model) — the engine matrix's floor row. This engine (Node " +
    process.version +
    ") is at or past every floor named.",
};

// --- Stage 1: the shipped shape --------------------------------------------
const mod = roundTripModule();
const ns = namespaceModule();
const modB = callbackModule();
if (!WebAssembly.validate(modB)) throw new Error("callback module does not validate");

record.shipped_shape = {
  suspending_api: typeof WebAssembly.Suspending,
  promising_api: typeof WebAssembly.promising,
  plain_module_validates: WebAssembly.validate(mod),
  namespace_import_validates: WebAssembly.validate(ns),
  note: "the shipped proposal is a JS-API tier: the wasm bytes of a participating module are plain baseline (the namespace import of the early drafts refuses validation), so a recorded tier name has no probe to offer a host — the engine answers at the first wrapped call, and the codegen surface is the generated glue, not the emitter",
};

// --- Stage 2: the latency A/B ----------------------------------------------
const syncHost = (x) => x + 1;
const asyncHost = async (x) => x + 1;

const instA = (await WebAssembly.instantiate(mod, { h: { f: syncHost } })).instance;
const instAsync = (await WebAssembly.instantiate(mod, { h: { f: new WebAssembly.Suspending(asyncHost) } })).instance;
const instPlain = (await WebAssembly.instantiate(mod, { h: { f: new WebAssembly.Suspending(syncHost) } })).instance;
const instB = (await WebAssembly.instantiate(modB, {
  h: {
    // the portable road: answer later, re-enter through the onDone export —
    // the deferred answer completes the same value the other spellings do
    f: (x) => queueMicrotask(() => instB.exports.onDone(x + 2)),
  },
})).instance;
const gJspi = WebAssembly.promising(instAsync.exports.g);
const gJspiPlain = WebAssembly.promising(instPlain.exports.g);

// The four spellings, one value completion each. `awaited` marks the
// spellings whose driver loop awaits per call — their ns/completion includes
// the microtask drain the shape needs, which is the honest cost.
const spellings = {
  sync: { awaited: false, run: (i) => instA.exports.g(i) },
  callback: {
    awaited: true,
    run: async (i) => {
      instB.exports.g(i);
      await new Promise((r) => queueMicrotask(r));
      return instB.exports.sink();
    },
  },
  jspi: { awaited: true, run: (i) => gJspi(i) },
  "jspi-plain": { awaited: true, run: (i) => gJspiPlain(i) },
};

// Correctness pass first: every spelling must complete the same value.
{
  const answers = {};
  answers.sync = spellings.sync.run(41);
  answers.callback = await spellings.callback.run(41);
  answers.jspi = await spellings.jspi.run(41);
  answers["jspi-plain"] = await spellings["jspi-plain"].run(41);
  record.answers = answers;
  const vals = Object.values(answers);
  if (!vals.every((v) => v === vals[0])) throw new Error(`spellings disagree: ${JSON.stringify(answers)}`);
}

// An unwrapped suspend must refuse by name (the tier's error shape).
try {
  const bare = (await WebAssembly.instantiate(mod, { h: { f: new WebAssembly.Suspending(asyncHost) } })).instance;
  bare.exports.g(1);
  record.unwrapped_suspend = "completed (unexpected — the engine must refuse)";
} catch (e) {
  record.unwrapped_suspend = `refused: ${String(e.message).slice(0, 90)}`;
}

// The interleaved rounds: one round runs every spelling's loop over CALLS
// completions, wall-clocking each loop whole (an awaited loop's wall includes
// its microtask drains — that IS the per-completion cost of the shape).
const walls = Object.fromEntries(Object.keys(spellings).map((k) => [k, []]));
for (let r = 0; r < ROUNDS; r++) {
  for (const [name, sp] of Object.entries(spellings)) {
    const t = performance.now();
    if (sp.awaited) {
      for (let i = 0; i < CALLS; i++) await sp.run(i);
    } else {
      for (let i = 0; i < CALLS; i++) sp.run(i);
    }
    walls[name].push(Number((performance.now() - t).toFixed(1)));
  }
}
const mins = Object.fromEntries(Object.entries(walls).map(([k, ws]) => [k, Math.min(...ws)]));
record.latency = {
  calls_each_loop: CALLS,
  rounds: ROUNDS,
  min_ms: mins,
  all_walls_ms: walls,
  ns_per_completion: Object.fromEntries(Object.entries(mins).map(([k, ms]) => [k, Number(((ms * 1e6) / CALLS).toFixed(0))])),
  ratios_over_sync: Object.fromEntries(Object.entries(mins).map(([k, ms]) => [k, Number((ms / mins.sync).toFixed(2))])),
  note: "the awaited loops' walls include their microtask drains; jspi-plain is the control that separates the wrapper's cost from the suspension's",
};

// --- The census and the verdict ---------------------------------------------
record.boundary_census = {
  what_the_tier_touches: "no emitter bytes: a participating module's memory, types and code stay baseline (this record's shipped_shape). The surface is the generated glue and the ABI's async shape — an async extern's import wrapped in WebAssembly.Suspending on the host side, an async fn's export wrapped in WebAssembly.promising — plus the rho_abi feature name a host reads to refuse an engine without the JS API by name, before the first wrapped call",
  floors: "Chrome 137, Firefox 153, Safari 27, Node 26, Deno 2.3.2 — met where it matters for a web glue; wasmtime never carries it (the component model is its answer), so a declared tier is web-and-embedder-only by nature",
  portable_road: "the async surface's callback form needs none of this: the host resolves, the glue calls back in through the closure-out machinery, every engine in the matrix serves it. The tier is a fast path on top, not the road",
};

const nsPer = record.latency.ns_per_completion;
const jspiVsCallback = Math.round((nsPer.jspi / Math.max(nsPer.callback, 1)) * 100) / 100;
const jspiVsSync = Math.round(nsPer.jspi / Math.max(nsPer.sync, 1));
record.verdict = {
  verdict: `DEFER until the async surface's JS-Promise slice lands: the floors are met on the web engines and the machinery works on an at-floor engine today (this record's round-trip answers), but there is no async extern or async fn in the tree for the tier to accelerate — the tier is that surface's optional fast path, and landing it first would be machinery without its user. The measured costs inform the later choice, they do not force it: the suspending round-trip costs ~${jspiVsCallback}x the callback form's per-completion latency here and ~${jspiVsSync}x the sync extern's — the tier buys the straight-line await shape, not raw speed, so the portable callback form stays the default and the tier lands behind [build].features where a declared build's glue wraps the async boundary`,
  reopens_when: "the async surface's JS-Promise slice has landed (its callback form in the tree and exercised), and a scenario's measured profile wants the suspending shape's single-frame semantics (deep await chains where per-call re-entry dominates) — then: the glue's Suspending/promising wrappers behind the declared tier, the rho_abi name recorded (no probe exists; the engine answers at the first wrapped call), the callback form unchanged for every undeclared build",
};

const outPath = resolve(here, "..", values.out);
writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
console.log(`wrote ${outPath}`);
console.log("ns/completion:", JSON.stringify(record.latency.ns_per_completion), "ratios over sync:", JSON.stringify(record.latency.ratios_over_sync));
console.log("answers:", JSON.stringify(record.answers), "| unwrapped:", record.unwrapped_suspend);
