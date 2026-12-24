#!/usr/bin/env node
/**
 * The std/iter lazy-view measurement: the map + filter + sum
 * pipeline over 100k LCG-filled Array[i32], spelled three ways —
 * eager combinators, the lazy view, the hand-rolled loop — each a
 * self-contained program under lab/iterlazy/*.rho, compiled by the built
 * compiler and run in Node.
 *
 * Method (the lab's house recipe, wall-measurement-recipe.md):
 *  - every program compiles once, then 3 untimed warm-up passes and 8
 *    interleaved timed passes (each pass runs all three programs once, so
 *    the variants share the machine's load profile per pass);
 *  - the timed unit is instantiate + main(), the bench-run.mjs shape;
 *  - the recorded wall is the best pass per variant;
 *  - initial/peak pages and module bytes are exact and load-independent
 *    (wasm linear memory only grows, so the after-main buffer length IS
 *    the peak), and every program must answer the same checksum with
 *    live == 0 — the leak law;
 *  - checksums must agree across the three spellings before anything is
 *    recorded (a divergence is a semantic bug, not a measurement).
 *
 * The committed numbers ride lab/results/iter-lazy-trio.json; the
 * narrative lives in lab/notes/std-iter-lazy.md.
 *
 * Usage: pnpm build && node lab/iterlazy/run.mjs [--out results.json]
 */

import { compileProject, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DIR, "..", "..");
const PROGRAMS = [
  { name: "eager", file: join(DIR, "eager.rho"), caveat: "one intermediate array per stage" },
  { name: "lazy", file: join(DIR, "lazy.rho"), caveat: "one fused loop, zero per-element heap traffic" },
  { name: "loop", file: join(DIR, "loop.rho"), caveat: "the hand-rolled baseline" },
];
const WARMUPS = 3;
const PASSES = 8;

function loadAvg() {
  return loadavg()[0].toFixed(2);
}

const compiled = new Map();
for (const p of PROGRAMS) {
  const pc = compileProject(readFileSync(p.file, "utf8"), {
    path: p.file,
    // The shared disk resolver plus the builtin `std` dependency scope: the
    // route every host registers (the CLI's own) — `std/iter` resolves into
    // the toolchain's std directory, the routed unit's own relative imports
    // ride its directory.
    resolve: diskResolver(),
    scopes: [{ dir: DIR, dependencies: [{ name: "std", root: join(ROOT, "packages", "std", "src") }] }],
  });
  if (!pc.result.ok) {
    console.log(`COMPILE FAILED for ${p.name}:`);
    for (const d of pc.result.diagnostics) console.log(`  ${d.severity}: ${d.message}`);
    process.exit(1);
  }
  if (!pc.result.rcVerify?.ok) {
    console.log(`RC VERIFY FAILED for ${p.name}`);
    process.exit(1);
  }
  compiled.set(p.name, { wasm: pc.result.wasm, bytes: pc.result.wasm.length });
}

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

/** One pass over one program: instantiate + main; returns the reading. */
async function runOnce(name) {
  const { wasm } = compiled.get(name);
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(wasm.slice(), IMPORTS);
  const initialPages = instance.exports.memory.buffer.byteLength / 65536;
  const ret = instance.exports.main();
  const elapsed = performance.now() - t0;
  const peakPages = instance.exports.memory.buffer.byteLength / 65536;
  const live = instance.exports.__rho_live_objects();
  return { ret, elapsed, initialPages, peakPages, live };
}

// Warm-ups (untimed), then the interleaved passes. Per-variant best wall.
const best = new Map(PROGRAMS.map((p) => [p.name, Infinity]));
const readings = new Map();
for (const p of PROGRAMS) {
  for (let i = 0; i < WARMUPS; i++) {
    readings.set(p.name, await runOnce(p.name));
  }
}
for (let pass = 0; pass < PASSES; pass++) {
  for (const p of PROGRAMS) {
    const r = await runOnce(p.name);
    if (r.elapsed < best.get(p.name)) best.set(p.name, r.elapsed);
    readings.set(p.name, r);
  }
}

// The checksum agreement gate: the three spellings must answer alike.
const answers = PROGRAMS.map((p) => readings.get(p.name).ret);
if (new Set(answers.map(String)).size !== 1) {
  console.log(`CHECKSUM MISMATCH — a semantic bug, not a measurement: ${answers.join(" vs ")}`);
  process.exit(1);
}
for (const p of PROGRAMS) {
  const r = readings.get(p.name);
  if (r.live !== 0) {
    console.log(`LEAK: ${p.name} left ${r.live} live objects`);
    process.exit(1);
  }
}

const checksum = answers[0];
const rows = [];
const record = {};
for (const p of PROGRAMS) {
  const r = readings.get(p.name);
  rows.push([
    p.name,
    best.get(p.name).toFixed(2),
    String(compiled.get(p.name).bytes),
    `${r.initialPages} -> ${r.peakPages}`,
    String(r.live),
    String(r.ret),
  ]);
  record[p.name] = {
    bestMs: Number(best.get(p.name).toFixed(3)),
    moduleBytes: compiled.get(p.name).bytes,
    initialPages: r.initialPages,
    peakPages: r.peakPages,
    live: r.live,
    checksum: r.ret,
    caveat: p.caveat,
  };
}

const loopMs = best.get("loop");
record.ratios = {
  eagerOverLoop: Number((best.get("eager") / loopMs).toFixed(3)),
  lazyOverLoop: Number((best.get("lazy") / loopMs).toFixed(3)),
  lazyOverEager: Number((best.get("lazy") / best.get("eager")).toFixed(3)),
};

console.log("std/iter lazy view — map + filter + sum over 100k i32 (checksum " + checksum + ")");
console.log(`Node ${process.version}; load average ${loadAvg()} at run time (the house quiet-window threshold is 1.5 — see the note's caveat).`);
console.log("");
const headers = ["Spelling", "Best (ms)", "Wasm (B)", "Pages", "Live", "Checksum"];
const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const align = ["left", "right", "right", "right", "right", "right"];
console.log(
  [
    "| " + headers.map((h, i) => (align[i] === "right" ? h.padStart(widths[i]) : h.padEnd(widths[i]))).join(" | ") + " |",
    "|" + widths.map((w, i) => (align[i] === "right" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") + "|",
    ...rows.map((r) => "| " + r.map((c, i) => (align[i] === "right" ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join(" | ") + " |"),
  ].join("\n"),
);

const outIdx = process.argv.indexOf("--out");
const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : join(ROOT, "lab", "results", "iter-lazy-trio.json");
const payload = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    loadAverageAtRun: loadAvg(),
    loadCaveat:
      "interleaved passes (each pass runs all three spellings once) with best-of per variant; byte/page/live columns are exact and load-independent",
  },
  method: `3 untimed warm-ups, then ${PASSES} interleaved timed passes; the timed unit is instantiate + main() (bench-run.mjs's shape); wall = best pass; checksums asserted equal across the spellings before recording; live == 0 asserted`,
  pipeline: "LCG fill of 100k i32 (state = state*1664525 + 1013904223 mod 1000), then sum of the doubled evens",
  programs: record,
};
writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
console.log(`\nWrote ${outPath}`);
