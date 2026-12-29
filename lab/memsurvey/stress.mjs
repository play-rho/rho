// The complexity survey's stress driver (2026-12-23).
//
// The machine is deliberately loaded (9 concurrent jobs), so no wall-clock absolutes
// are recorded here — only RELATIVE measurements: each candidate runs its two
// input sizes back-to-back under the same load, and the verdict reads the
// time RATIO between them (a quadratic site shows ratio >= 5x per 10x input;
// a linear site ~1x-3x) plus the peak heap the run retained (gc() before each
// measurement, heap sampled while the work runs).
//
// Direct-drive candidates import the compiled pass functions from
// packages/compiler/dist and hand them synthetic worst-case shapes; the
// end-to-end candidates compile synthetic rho programs through the real
// pipeline via the public compile().

import { performance } from "node:perf_hooks";
import { planStringPoolSegments } from "../../packages/compiler/dist/src/wasm/emit/strpool.js";
import { planConstPoolSegments } from "../../packages/compiler/dist/src/wasm/emit/constpool.js";
import { verifyLinkDoors } from "../../packages/compiler/dist/src/link.js";
import { registryEntry } from "../../packages/compiler/dist/src/diagnostics.js";
import { compile } from "../../packages/compiler/dist/src/index.js";
import { STR_CAP, STR_DATA } from "../../packages/compiler/dist/src/wasm/emit/layout.js";

const gcAvailable = typeof globalThis.gc === "function";

class Peak {
  constructor() {
    this.peakHeap = 0;
    this.peakRss = 0;
    this.timer = null;
  }
  start() {
    this.sample();
    this.timer = setInterval(() => this.sample(), 5);
    if (this.timer.unref) this.timer.unref();
  }
  sample() {
    const m = process.memoryUsage();
    if (m.heapUsed > this.peakHeap) this.peakHeap = m.heapUsed;
    if (m.rss > this.peakRss) this.peakRss = m.rss;
  }
  stop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.sample();
  }
}

/** One measured run: gc, start the sampler, run, stop, return ms + peaks. */
function measure(label, fn) {
  if (gcAvailable) globalThis.gc();
  const peak = new Peak();
  peak.start();
  const t0 = performance.now();
  const out = fn();
  const ms = performance.now() - t0;
  peak.stop();
  return { label, ms, peakHeap: peak.peakHeap, peakRss: peak.peakRss, out };
}

// ---------------------------------------------------------------- results --

const rows = [];
function record(candidate, n, run) {
  rows.push({
    candidate,
    n,
    ms: Math.round(run.ms * 100) / 100,
    peakHeapMB: Math.round((run.peakHeap / 1048576) * 10) / 10,
    peakRssMB: Math.round((run.peakRss / 1048576) * 10) / 10,
    note: run.note,
  });
}
function ratioRow(candidate, small, large) {
  rows.push({
    candidate,
    ratioPer10x: Math.round((large.ms / small.ms) * 100) / 100,
    verdict:
      large.ms / small.ms >= 5 ? "SUPERLINEAR (quadratic candidate)" : "linear-band",
    loadNote: "machine heavily loaded (9 concurrent jobs); ratio of back-to-back runs, never an absolute",
  });
}

// ------------------------------------------------- A. string-pool flushRun --
// Worst case: N pool entries laid out contiguously, every OTHER one live —
// the tree-shaking gap shape (a module whose kept functions mention
// alternating literals). Each live entry is then a maximal run of one, and
// flushRun rescans the whole span list per run.
function strpoolCase(n, dense) {
  const header = STR_DATA; // 24-byte header, data at +24
  const len = 8;
  const stride = header + ((len + 3) & ~3);
  const bytes = new Uint8Array(n * stride).fill(0x41);
  const entries = new Map();
  for (let i = 0; i < n; i++) {
    const offset = i * stride;
    entries.set(`s${i}`, { offset, len, idxOff: undefined });
  }
  const body = [];
  let dst = 0;
  for (let i = 0; i < n; i++) {
    if (!dense && i % 2 === 1) continue; // the odd entries stay dead
    body.push({ k: "const", dst: dst++, wasm: "i32", value: i * stride });
  }
  const module = { stringPool: { bytes, entries }, constPool: undefined };
  const run = measure(`strpool N=${n}${dense ? " dense" : " gap"}`, () =>
    planStringPoolSegments({
      module,
      poolBase: 1024,
      keptFuncs: [{ name: "main", body }],
      keptExterns: [],
      liveConstObjects: [],
      constObjectMentions: new Map(),
      traceNames: undefined,
      keptNames: new Set(),
    }),
  );
  run.note = `segments=${run.out.segments.length} live=${run.out.liveEntries}`;
  return run;
}
{
  const a1 = strpoolCase(200, false);
  const a2 = strpoolCase(2000, false);
  record("strpool-flushRun-gap", 200, a1);
  record("strpool-flushRun-gap", 2000, a2);
  ratioRow("strpool-flushRun-gap", a1, a2);
  const dense = strpoolCase(2000, true);
  record("strpool-flushRun-dense-control", 2000, dense);
}

// ------------------------------------------------- B. const-pool flushRun --
// Same gap shape over the aggregate-constant pool: N objects at contiguous
// offsets, every other one kept (a constAddr mention from a kept body), the
// others pruned — each kept object a run of one.
function constpoolCase(n, dense) {
  const stride = 32;
  const objects = [];
  for (let i = 0; i < n; i++) {
    const bytes = new Array(24).fill(0x07);
    objects.push({
      name: `c${i}`,
      offset: i * stride,
      deps: [],
      bytes,
    });
  }
  const body = [];
  for (let i = 0; i < n; i++) {
    if (!dense && i % 2 === 1) continue;
    body.push({ k: "constAddr", name: `c${i}`, dst: 0 });
  }
  const module = {
    constPool: { base: 4096, objects },
    stringPool: { bytes: new Uint8Array(0), entries: new Map() },
  };
  const run = measure(`constpool N=${n}${dense ? " dense" : " gap"}`, () =>
    planConstPoolSegments(module, [{ name: "main", body }]),
  );
  run.note = `segments=${run.out.segments.length} live=${run.out.liveObjects.length}`;
  return run;
}
{
  const b1 = constpoolCase(200, false);
  const b2 = constpoolCase(2000, false);
  record("constpool-flushRun-gap", 200, b1);
  record("constpool-flushRun-gap", 2000, b2);
  ratioRow("constpool-flushRun-gap", b1, b2);
  const dense = constpoolCase(2000, true);
  record("constpool-flushRun-dense-control", 2000, dense);
}

// ------------------------------------------------------- C. door verification --
// The consumer's link check: one doors.find scan per expected door —
// O(doors x expected) when the consumer imports the whole surface.
function doorsCase(d) {
  const doors = [];
  const expected = new Map();
  for (let i = 0; i < d; i++) {
    const name = `$item${i}`;
    const hash = `${(i % 16).toString(16).repeat(16)}`;
    doors.push({ name, funcIndex: i, signatureHash: hash });
    expected.set(name, hash);
  }
  const abi = { link: { doors, importFuncCount: 0, funcs: [], keptSegments: [], registry: [] } };
  return measure(`verifyLinkDoors D=${d}`, () => {
    verifyLinkDoors(abi, expected);
    return d;
  });
}
{
  const c1 = doorsCase(200);
  const c2 = doorsCase(2000);
  record("verifyLinkDoors-scan", 200, c1);
  record("verifyLinkDoors-scan", 2000, c2);
  ratioRow("verifyLinkDoors-scan", c1, c2);
}

// --------------------------------------------- D. diagnostics registry lookup --
function registryCase(l) {
  const codes = [];
  for (const row of allRows()) codes.push(row.code);
  return measure(`registryEntry L=${l}`, () => {
    let hits = 0;
    for (let i = 0; i < l; i++) {
      if (registryEntry(codes[i % codes.length]) !== undefined) hits++;
    }
    return hits;
  });
}
import { DIAGNOSTIC_CODES } from "../../packages/compiler/dist/src/diagnostics.js";
function allRows() {
  return DIAGNOSTIC_CODES;
}
{
  const d1 = registryCase(200);
  const d2 = registryCase(2000);
  record("registryEntry-linear", 200, d1);
  record("registryEntry-linear", 2000, d2);
  ratioRow("registryEntry-linear", d1, d2);
}

// ------------------------------------------------------- E. end-to-end compile --
// The pipeline-wide shape: F functions each mentioning one unique literal,
// main calling every other one (the gap shape end to end — the pool builder
// interns ALL literals at lowering, the emitter's tree shaking keeps every
// other). The dense control calls every function.
function program(n, sparse) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    parts.push(`fn d${i}() -> i32 { let s = "literal-${String(i).padStart(5, "0")}-aaaaaaaa"; return 0; }`);
  }
  const calls = [];
  for (let i = 0; i < n; i++) {
    if (sparse && i % 2 === 1) continue;
    calls.push(`t = t + d${i}();`);
  }
  parts.push(`fn main() -> i32 { let mut t = 0; ${calls.join("\n  ")} return t; }`);
  return parts.join("\n");
}
function compileCase(n, sparse) {
  const src = program(n, sparse);
  const run = measure(`compile F=${n}${sparse ? " gap" : " dense"}`, () => compile(src));
  const diags = run.out.diagnostics.filter((x) => x.severity === "error").length;
  run.note = `wasmBytes=${run.out.wasm ? run.out.wasm.length : 0} errors=${diags} funcs=${n}`;
  return run;
}
{
  const e1 = compileCase(200, true);
  const e2 = compileCase(2000, true);
  record("pipeline-compile-gap", 200, e1);
  record("pipeline-compile-gap", 2000, e2);
  ratioRow("pipeline-compile-gap", e1, e2);
  const dense = compileCase(2000, false);
  record("pipeline-compile-dense-control", 2000, dense);
}

// ------------------------------------------------------------------- report --

console.log(JSON.stringify({ gc: gcAvailable, rows }, null, 2));
