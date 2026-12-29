#!/usr/bin/env node
/**
 * The perf3 compile-profile sweep's summary: reads the raw .cpuprofile
 * captures from lab/profiles/perf3 (gitignored) and prints the per-entry
 * top self-time sites with their share of the whole profile, the
 * per-source-file rollup and the aggregate top across the corpus.
 *
 * Usage: node lab/perf3-profiles-summary.mjs [--dir lab/profiles/perf3]
 *   [--top 14] [--aggregate-top 30]
 */

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (flag, dflt) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
};
const DIR = pathResolve(ROOT, arg("--dir", "lab/profiles/perf3"));
const OUT = arg("--out");
const TOP = Number(arg("--top", "14"));
const AGG_TOP = Number(arg("--aggregate-top", "30"));

function summarize(file, top) {
  const prof = JSON.parse(readFileSync(file, "utf8"));
  const { nodes, samples, timeDeltas } = prof;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const selfMicros = new Map();
  let totalMicros = 0;
  for (let i = 0; i < samples.length; i++) {
    const dt = timeDeltas[i] ?? 0;
    if (dt <= 0) continue;
    selfMicros.set(samples[i], (selfMicros.get(samples[i]) ?? 0) + dt);
    totalMicros += dt;
  }
  const byFn = new Map();
  const byUrl = new Map();
  for (const [id, micros] of selfMicros) {
    const n = byId.get(id);
    if (!n) continue;
    const cf = n.callFrame;
    const url = cf.url || "(vm)";
    const short = url.replace(/^.*\/(dist|src|lab|packages)\//, "$1/");
    const key = `${cf.functionName || "(anonymous)"} @ ${short}:${cf.lineNumber + 1}`;
    byFn.set(key, (byFn.get(key) ?? 0) + micros);
    byUrl.set(short, (byUrl.get(short) ?? 0) + micros);
  }
  const pct = (v) => Number(((100 * v) / totalMicros).toFixed(2));
  const ms = (v) => Number((v / 1000).toFixed(1));
  const topFns = [...byFn.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([k, v]) => ({ site: k, self_ms: ms(v), self_pct: pct(v) }));
  const files = [...byUrl.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k, v]) => ({ file: k, self_ms: ms(v), self_pct: pct(v) }));
  return { total_ms: ms(totalMicros), top_self: topFns, files, byFn, byUrl, totalMicros };
}

const aggFn = new Map();
const aggUrl = new Map();
let aggTotal = 0;
const runFn = new Map();
let runTotal = 0;
const entries = readdirSync(DIR).filter((f) => f.endsWith(".cpuprofile"));
const perEntry = {};
const runEntries = {};
for (const name of entries.sort()) {
  const isRun = name.includes(".run.");
  const s = summarize(join(DIR, name), TOP);
  if (isRun) {
    // The runtime side: bucket the wall wasm vs host (the mission's
    // wasm-bound question), keep the top sites beside the buckets.
    runEntries[name.replace(".cpuprofile", "")] = {
      total_ms: s.total_ms,
      buckets: bucketsOf(join(DIR, name)),
      top_self: s.top_self.slice(0, 8),
    };
    for (const [k, v] of s.byFn) runFn.set(k, (runFn.get(k) ?? 0) + v);
    runTotal += s.totalMicros;
    continue;
  }
  perEntry[name.replace(".cpuprofile", "")] = { total_ms: s.total_ms, top_self: s.top_self, files: s.files };
  for (const [k, v] of s.byFn) aggFn.set(k, (aggFn.get(k) ?? 0) + v);
  for (const [k, v] of s.byUrl) aggUrl.set(k, (aggUrl.get(k) ?? 0) + v);
  aggTotal += s.totalMicros;
}

/** The host-vs-wasm bucket split of one runtime profile. */
function bucketsOf(file) {
  const prof = JSON.parse(readFileSync(file, "utf8"));
  const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  const self = new Map();
  let total = 0;
  for (let i = 0; i < prof.samples.length; i++) {
    const dt = prof.timeDeltas[i] ?? 0;
    if (dt <= 0) continue;
    self.set(prof.samples[i], (self.get(prof.samples[i]) ?? 0) + dt);
    total += dt;
  }
  const buckets = { wasm: 0, vmGc: 0, nodeInternal: 0, compiler: 0, labDriver: 0 };
  for (const [id, us] of self) {
    const cf = byId.get(id)?.callFrame;
    if (!cf) continue;
    const url = cf.url || "(vm)";
    const short = url.replace(/^.*\/(dist|src|lab|packages)\//, "$1/");
    if (url.startsWith("wasm://")) buckets.wasm += us;
    else if (url === "(vm)") buckets.vmGc += us;
    else if (url.startsWith("node:")) buckets.nodeInternal += us;
    else if (short.startsWith("dist/") || short.includes("packages/compiler")) buckets.compiler += us;
    else buckets.labDriver += us;
  }
  const out = {};
  for (const [k, v] of Object.entries(buckets)) if (v > 0) out[k] = Number(((100 * v) / total).toFixed(2));
  return out;
}

const ms = (v) => Number((v / 1000).toFixed(1));
const aggPct = (v) => Number(((100 * v) / aggTotal).toFixed(2));
const artifact = {
  record:
    "perf3 round's compile-profile sweep: the raw --cpu-prof captures behind the top-self-time tables the cure records cite — captured on the pre-cure tree (1f663e198), 8 compiles per corpus entry, --cpu-prof overhead inflates allocation-heavy walks (the arc-dial and await-hoist caveats the records name), so the shares rank the hotspots but the A/B records carry the honest walls; the runtime entries answer the wasm-bound question separately (the buckets, and the residual is the profile's own compile+driver setup)",
  compileEntries: Object.keys(perEntry).length,
  aggregateCompileSampledMs: ms(aggTotal),
  aggregateTop: [...aggFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => ({ site: k, self_ms: ms(v), self_pct: aggPct(v) })),
  aggregateFiles: [...aggUrl.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, v]) => ({ file: k, self_ms: ms(v), self_pct: aggPct(v) })),
  perEntry: Object.fromEntries(Object.entries(perEntry).map(([k, v]) => [k, { total_ms: v.total_ms, top_self: v.top_self, files: v.files }])),
  runEntries,
  runtimeBoundNote:
    "fft 89.4% wasm / resize 95.0% wasm / nndot-simd 84.6% wasm at their committed shapes — the residual is the profiled window's compile and driver setup (the warm calls are 100% wasm); no host-side wall, the RC runtime and the imports stay invisible (the perf2 finding still holds)",
};

if (OUT !== undefined) {
  mkdirSync(dirname(pathResolve(OUT)), { recursive: true });
  writeFileSync(OUT, JSON.stringify(artifact, null, 2));
  console.error(`wrote ${OUT}`);
}
console.log(`entries: ${entries.length}, aggregate sampled time ${ms(aggTotal)} ms\n`);
console.log("=== AGGREGATE top self-time functions (all corpus compiles pooled) ===");
for (const [k, v] of [...aggFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, AGG_TOP)) {
  console.log(`${aggPct(v).toFixed(2).padStart(6)}% ${ms(v).toFixed(1).padStart(8)} ms  ${k}`);
}
console.log("\n=== AGGREGATE top files ===");
for (const [k, v] of [...aggUrl.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16)) {
  console.log(`${aggPct(v).toFixed(2).padStart(6)}% ${ms(v).toFixed(1).padStart(8)} ms  ${k}`);
}
for (const [name, s] of Object.entries(perEntry)) {
  console.log(`\n=== ${name} (total ${s.total_ms} ms) ===`);
  for (const t of s.top_self.slice(0, 8)) console.log(`  ${String(t.self_pct).padStart(6)}% ${String(t.self_ms).padStart(8)} ms  ${t.site}`);
}
