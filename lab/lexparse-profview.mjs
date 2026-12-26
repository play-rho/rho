#!/usr/bin/env node
/**
 * Read a .cpuprofile and print self-time per function (top N), plus a
 * per-source-file rollup, optionally filtered by URL substring.
 *
 *   node lab/lexparse-profview.mjs <profile.cpuprofile> [--top 25] [--filter dist/src] [--exclude lab]
 */
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const file = args[0];
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
};
const TOP = Number(flag("--top", 25));
const FILTER = flag("--filter", "");
const EXCLUDE = flag("--exclude", "");

const prof = JSON.parse(readFileSync(file, "utf8"));
const { nodes, samples, timeDeltas } = prof;
const byId = new Map(nodes.map((n) => [n.id, n]));

// Self time: accumulate per sample's node.
const selfMicros = new Map();
let totalMicros = 0;
for (let i = 0; i < samples.length; i++) {
  const id = samples[i];
  const dt = timeDeltas[i] ?? 0;
  if (dt <= 0) continue; // profiler noise rows
  selfMicros.set(id, (selfMicros.get(id) ?? 0) + dt);
  totalMicros += dt;
}

// Aggregate self time by (functionName, url, line).
const byFn = new Map();
const byUrl = new Map();
for (const [id, micros] of selfMicros) {
  const n = byId.get(id);
  if (!n) continue;
  const cf = n.callFrame;
  const url = cf.url || "(vm)";
  const key = `${cf.functionName || "(anonymous)"} @ ${url.replace(/^.*\/(dist|src|lab|packages)\//, "$1/")}:${cf.lineNumber + 1}`;
  byFn.set(key, (byFn.get(key) ?? 0) + micros);
  const urlKey = url.replace(/^.*\/(dist|src|lab|packages)\//, "$1/");
  byUrl.set(urlKey, (byUrl.get(urlKey) ?? 0) + micros);
}

const fnRows = [...byFn.entries()]
  .filter(([k]) => (FILTER === "" || k.includes(FILTER)) && (EXCLUDE === "" || !k.includes(EXCLUDE)))
  .sort((a, b) => b[1] - a[1])
  .slice(0, TOP);

const sumRows = fnRows.reduce((a, [, v]) => a + v, 0);
const sumAll = [...byFn.entries()]
  .filter(([k]) => (FILTER === "" || k.includes(FILTER)) && (EXCLUDE === "" || !k.includes(EXCLUDE)))
  .reduce((a, [, v]) => a + v, 0);

console.log(`total profile: ${(totalMicros / 1000).toFixed(0)} ms; filtered: ${(sumAll / 1000).toFixed(1)} ms`);
console.log("\n=== top self-time functions ===");
for (const [k, v] of fnRows) {
  console.log(`${(v / 1000).toFixed(1).padStart(8)} ms  ${((100 * v) / totalMicros).toFixed(2).padStart(5)} %  ${k}`);
}

console.log("\n=== self-time by source file ===");
const urlRows = [...byUrl.entries()]
  .filter(([k]) => (FILTER === "" || k.includes(FILTER)) && (EXCLUDE === "" || !k.includes(EXCLUDE)))
  .sort((a, b) => b[1] - a[1])
  .slice(0, 20);
for (const [k, v] of urlRows) {
  console.log(`${(v / 1000).toFixed(1).padStart(8)} ms  ${((100 * v) / totalMicros).toFixed(2).padStart(5)} %  ${k}`);
}
