#!/usr/bin/env node
// Summarize a V8 .heapprofile (node --heap-prof): top call frames by sampled
// allocation bytes, self size attributed to the leaf frame, a tree rollup one
// level up, and per-peak-object breakdown by constructor when present.
// Usage: node lab/perfmem-heapprofile-sum.mjs <file.heapprofile> [topN]
//        (the exported summarizeProfile is the perfmem RSS harness
//        profile leg's summarizer — same shape, in-process; the harness script since retired)

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function short(url) {
  if (!url) return "?";
  return url.replace(/^.*\/(packages|lab|tools)\//, "$1/");
}

/**
 * Summarize one parsed .heapprofile: total sampled allocation bytes and the
 * top leaf frames by sampled bytes (self size attributed to the leaf frame).
 * Returns { totalSampledBytes, sampleCount, leafFrames: [{frame, bytes}] }
 * with leafFrames sorted heaviest first, `bytes` absolute.
 */
export function summarizeProfile(prof, topN = 25) {
  // Node shape: { head: node, samples: [{size, sizeBytes, nodeId, allocation}] }?
  // V8 CPU-style heap profile: head is a ProfilerNode tree with children,
  // callFrame {functionName, url, lineNumber}, and `selfSize` (hit count) —
  // the sampled ALLOCATION lives in prof.samples[].size (bytes) keyed by nodeId.
  const nodes = new Map();
  function walk(n) {
    nodes.set(n.nodeId ?? n.id, n);
    for (const c of n.children ?? []) walk(c);
  }
  walk(prof.head);

  const self = new Map();
  const samples = prof.samples ?? [];
  let total = 0;
  for (const s of samples) {
    const size = s.size ?? s.sizeBytes ?? 0;
    total += size;
    const node = nodes.get(s.nodeId);
    if (!node) continue;
    const cf = node.callFrame ?? {};
    const key = `${cf.functionName || "(anonymous)"} @ ${short(cf.url)}:${cf.lineNumber ?? -1}`;
    self.set(key, (self.get(key) ?? 0) + size);
  }
  const leafFrames = [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([frame, bytes]) => ({ frame, bytes }));
  return { totalSampledBytes: total, sampleCount: samples.length, leafFrames };
}

function main() {
  const file = process.argv[2];
  const topN = Number(process.argv[3] ?? 25);
  if (!file) {
    console.error("usage: node lab/perfmem-heapprofile-sum.mjs <file.heapprofile> [topN]");
    process.exit(1);
  }
  const prof = JSON.parse(readFileSync(file, "utf8"));
  const { totalSampledBytes: total, sampleCount, leafFrames: rows } = summarizeProfile(prof, topN);
  console.log(`total sampled allocation: ${(total / 1048576).toFixed(1)} MiB over ${sampleCount} samples`);
  console.log(`\ntop ${rows.length} leaf frames by sampled bytes:`);
  for (const { frame, bytes } of rows) {
    console.log(`  ${(bytes / 1048576).toFixed(2).padStart(9)} MiB  ${(bytes / total * 100).toFixed(1).padStart(5)}%  ${frame}`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
