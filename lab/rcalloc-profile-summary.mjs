#!/usr/bin/env node
/**
 * The lane-rcalloc profile summary (lab/results/rcalloc-profiles.json).
 *
 * Reads the raw --cpu-prof captures of the json kernel's run driver (the
 * perf2 recipe: compile once, instantiate through the house WASI shim, main()
 * called to a ~6 s execution window) from a BASELINE capture directory (the
 * branch-point dist) and a CURE capture directory (this tree), accumulates
 * per-node self time the perf2 way (per-sample timeDeltas), and writes the
 * before/after RC-runtime self-time table the lane's claim rides: the
 * disposal walk's share of the window, the whole RC runtime's share, and the
 * parse's own share beside them.
 *
 * Usage:
 *   node lab/rcalloc-profile-summary.mjs --before <dir> --after <dir> \
 *     [--out lab/results/rcalloc-profiles.json]
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import os from "node:os";
import { performance } from "node:perf_hooks";

const ROOT = pathResolve(pathResolve(fileURLToPath(import.meta.url)), "..");

const args = parseArgs({
  options: {
    before: { type: "string", default: "" },
    after: { type: "string", default: "" },
    out: { type: "string", default: "lab/results/rcalloc-profiles.json" },
  },
});

// The RC runtime's named frames (the perf2 record's 41% finding).
const RC_FRAMES = new Set([
  "rho_drop",
  "rho_alloc",
  "__rho_drop_child",
  "__rho_class_index",
  "__rho_stats_free",
  "__rho_drop_push",
  "__rho_stats_alloc",
  "__rho_class_size",
  "rho_weak_drop",
  "rho_weak_dup",
  "rho_dup",
]);

function summarize(file) {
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
  let rcMicros = 0;
  let wasmMicros = 0;
  for (const [id, micros] of selfMicros) {
    const n = byId.get(id);
    if (!n) continue;
    const name = n.callFrame.functionName || "(anonymous)";
    const url = n.callFrame.url || "(vm)";
    byFn.set(name, (byFn.get(name) ?? 0) + micros);
    if (url.startsWith("wasm://")) {
      wasmMicros += micros;
      if (RC_FRAMES.has(name)) rcMicros += micros;
    }
  }
  const pct = (v) => Number(((100 * v) / totalMicros).toFixed(2));
  const ms = (v) => Number((v / 1000).toFixed(1));
  const top = [...byFn.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k, v]) => ({ site: k, self_ms: ms(v), self_pct: pct(v) }));
  return {
    total_ms: ms(totalMicros),
    wasm_pct: pct(wasmMicros),
    rc_runtime_pct: pct(rcMicros),
    rc_frames: Object.fromEntries([...RC_FRAMES].map((f) => [f, pct(byFn.get(f) ?? 0)]).filter(([, v]) => v > 0)),
    top_self: top,
  };
}

const legs = {};
if (args.values.before && existsSync(join(args.values.before, "json.run.cpuprofile"))) {
  legs.before = summarize(join(args.values.before, "json.run.cpuprofile"));
}
if (args.values.after && existsSync(join(args.values.after, "json.run.cpuprofile"))) {
  legs.after = summarize(join(args.values.after, "json.run.cpuprofile"));
}
if (!legs.before || !legs.after) {
  console.error("both --before and --after need a json.run.cpuprofile capture");
  process.exit(2);
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  record: "rcalloc-profiles — the json kernel's run profile before and after the disposal walk's dense dispatch: the RC runtime's self-time share collapses (rho_drop's chain scan was the walk's cost), the parse's own share rises to fill the window",
  method: {
    captures: "node --cpu-prof under the memory-bounded runner (4096/8192 MiB named in advance, one run at a time), raw captures gitignored beside lab/profiles, self time = per-sample timeDeltas accumulated per node",
    driver: "lab/perf2-run-prof.mjs --name json (compile once, instantiate through the house WASI shim, main() called to a ~6 s execution window; the profile window includes the one-time compile+instantiate)",
    before: "the branch-point dist (master 9315a1b57) — the linear compare chain",
    after: "this tree — the dense br_table dispatch",
    load: "single-lane capture; the shares are within-profile claims",
  },
  machine: { cores: os.cpus().length },
  legs,
};

const outPath = args.values.out.startsWith("/") ? args.values.out : join(ROOT, args.values.out);
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
for (const [name, leg] of Object.entries(legs)) {
  console.log(`${name}: total ${leg.total_ms} ms, wasm ${leg.wasm_pct}%, RC runtime ${leg.rc_runtime_pct}%`);
  for (const s of leg.top_self.slice(0, 5)) console.log(`  ${s.self_pct}% ${s.site}`);
}
console.log(`wrote ${outPath}`);
