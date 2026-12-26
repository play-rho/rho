/**
 * The .cpuprofile reader for lab/scaling-phase.mjs: sums self-time per
 * subsystem. Subsystem = the frame's source file, folded into groups:
 *   checker*  — lexer/parser/checker (checking + monomorphization)
 *   lower*    — the lowering
 *   ir/passes — the pass pipeline bodies (bounds, rc, rcborrow, inline, ...)
 *   emit      — wasm/emit* + abi
 *   gc        — the GC's own frames
 *   other     — everything else
 *
 * Usage: node lab/scaling-phase-report.mjs <profile.cpuprofile>
 */

import { readFileSync } from "node:fs";

const path = process.argv[2];
if (path === undefined) throw new Error("usage: scaling-phase-report.mjs <profile.cpuprofile>");
const profile = JSON.parse(readFileSync(path, "utf8"));

const { nodes, samples, timeDeltas } = profile;
const byId = new Map(nodes.map((n) => [n.id, n]));

const PASS_FILES = new Set([
  "bounds", "rc", "rcborrow", "inline", "devirt", "devirt-inter", "escape", "coalesce",
  "hoist", "strength", "unroll", "unswitch", "vec", "lcgunroll", "tailrec", "constprop",
  "bulkcopy", "bulkfill", "presize", "canonical", "componentthunks", "unwind", "analyses",
  "pipeline", "pipeline-dev", "irwalk", "ir",
]);

function groupOf(node) {
  const cf = node.callFrame;
  const url = (cf.url ?? "").split("?")[0];
  const name = cf.functionName ?? "";
  if (/(garbage|gc|Scavenger|MarkCompact|AllocateIn|collectGarbage)/i.test(name)) return "gc";
  const base = url.split("/").pop() ?? "";
  const stem = base.replace(/\.js$|\.ts$/, "");
  if (url.includes("/checker/") || stem === "checker") return "checker";
  if (url.includes("/lower/") || stem === "lower") return "lower";
  if (url.includes("/wasm/") || stem.startsWith("emit")) return "emit";
  if (PASS_FILES.has(stem)) return "ir-passes";
  if (stem === "index" || stem === "project" || stem === "incremental" || stem === "host") return "driver";
  if (stem === "lexer" || stem === "parser" || stem === "ast") return "front";
  return url === "" ? "v8-internal" : "other";
}

// Self time per node id from the sample stream.
const selfMicros = new Map();
let total = 0;
for (let i = 0; i < samples.length; i++) {
  const id = samples[i];
  const dt = timeDeltas[i] ?? 0;
  selfMicros.set(id, (selfMicros.get(id) ?? 0) + dt);
  total += dt;
}

const groups = new Map();
for (const [id, us] of selfMicros) {
  const node = byId.get(id);
  if (node === undefined) continue;
  const g = groupOf(node);
  groups.set(g, (groups.get(g) ?? 0) + us);
}

const sorted = [...groups.entries()].sort((a, b) => b[1] - a[1]);
console.log(`total sampled ${(total / 1000).toFixed(0)}ms`);
for (const [g, us] of sorted) {
  const ms = us / 1000;
  console.log(`${g.padEnd(12)} ${ms.toFixed(0).padStart(6)}ms  ${((100 * us) / total).toFixed(1)}%`);
}

// The top 15 self-time frames overall, for the fine-grained look.
const frames = [...selfMicros.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 15)
  .map(([id, us]) => {
    const cf = byId.get(id)?.callFrame ?? {};
    return `${(us / 1000).toFixed(0).padStart(6)}ms  ${(cf.functionName ?? "?").slice(0, 60)}  ${(cf.url ?? "").split("/").slice(-2).join("/")}:${cf.lineNumber ?? "?"}`;
  });
console.log("\ntop self-time frames:");
for (const f of frames) console.log(`  ${f}`);
