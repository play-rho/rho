#!/usr/bin/env node
/**
 * The string-hash A/B measurement: the strmap kernel —
 * fill a Map[string, i32] with 60k generated string keys, 60k hit lookups,
 * 60k miss lookups — compiled once by the BASE compiler (master as of
 * BEFORE_COMMIT, the word-at-a-time FNV-1a slot hash with the per-slot
 * probe) and once by the CURRENT compiler (the eight-bytes-a-step xxhash64
 * style hash with the control-byte group scan), then timed side against
 * side.
 *
 * Method (the lab's house recipe, wall-measurement-recipe.md):
 *  - each side compiles once, then 3 untimed warm-up passes and 8
 *    interleaved timed passes (each pass runs both sides once, so they share
 *    the machine's load profile per pass);
 *  - the timed unit is instantiate + main() (bench-run.mjs's shape);
 *  - the recorded wall is the best pass per side;
 *  - the checksum is order-independent by construction (sum of hit values in
 *    key order + the miss count), so both sides must answer alike before
 *    anything is recorded — a divergence is a semantic bug, not a
 *    measurement; the hash change legitimately moves Map iteration order,
 *    which the checksum deliberately does not read;
 *  - live == 0 asserted for both sides (the leak law — the disposal walk
 *    must recycle the new control-byte array too);
 *  - only the ratio is the verdict (the machine may carry parallel lanes);
 *    byte/page/live columns are exact and load-independent.
 *
 * The before compiler is a throwaway build of BEFORE_COMMIT kept outside the
 * repo (a detached worktree's `pnpm --filter @play-rho/compiler build`);
 * pass its dist entry with --before when it lives elsewhere. The committed
 * numbers ride lab/results/strhash.json.
 *
 * Usage: pnpm build && node lab/strhash/run.mjs [--out results.json] [--before <dist>/index.js]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { loadavg, cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DIR, "..", "..");
const KERNEL_FILE = join(DIR, "strmap.rho");
export const BEFORE_COMMIT = "f27ab864";

const outIdx = process.argv.indexOf("--out");
const OUT = outIdx >= 0 ? process.argv[outIdx + 1] : join(ROOT, "lab", "results", "strhash.json");
const beforeIdx = process.argv.indexOf("--before");
const BEFORE_ENTRY = beforeIdx >= 0 ? process.argv[beforeIdx + 1] : "/tmp/rho-strhash-before/packages/compiler/dist/src/index.js";

const WARMUPS = 3;
const PASSES = 8;

const source = readFileSync(KERNEL_FILE, "utf8");

const afterCompiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
let beforeCompiler;
try {
  beforeCompiler = await import(BEFORE_ENTRY);
} catch (err) {
  console.log(`Cannot import the base compiler from ${BEFORE_ENTRY}: ${err.message}`);
  console.log("Build one first, e.g. from a detached worktree of the base commit:");
  console.log(`  git worktree add --detach /tmp/rho-strhash-before ${BEFORE_COMMIT}`);
  console.log("  cd /tmp/rho-strhash-before && pnpm install --offline && pnpm --filter @play-rho/compiler build");
  process.exit(1);
}

const SIDES = [
  { name: "before", compiler: beforeCompiler, commit: BEFORE_COMMIT, hash: "word-at-a-time FNV-1a, per-slot probe" },
  { name: "after", compiler: afterCompiler, commit: "the working tree with the eight-bytes-a-step hash change", hash: "eight-bytes-a-step xxhash64-style, control-byte group scan" },
];

const compiled = new Map();
for (const side of SIDES) {
  const pc = side.compiler.compile(source);
  if (!pc.ok || !pc.wasm) {
    console.log(`COMPILE FAILED (${side.name}):`);
    for (const d of pc.diagnostics) console.log(`  ${d.severity}: ${d.message}`);
    process.exit(1);
  }
  compiled.set(side.name, { wasm: pc.wasm, bytes: pc.wasm.length, compiler: side.compiler });
}

/** One pass over one side: instantiate (the side's own WASI shim) + main. */
async function runOnce(name) {
  const entry = compiled.get(name);
  let text = "";
  const t0 = performance.now();
  const instance = await entry.compiler.instantiateRho(entry.wasm.slice(), (chunk) => {
    text += chunk;
  });
  const initialPages = instance.exports.memory.buffer.byteLength / 65536;
  const ret = instance.exports.main();
  const elapsed = performance.now() - t0;
  const peakPages = instance.exports.memory.buffer.byteLength / 65536;
  const live = instance.exports.__rho_live_objects();
  const match = /^checksum (-?\d+)\n$/.exec(text);
  if (!match) {
    throw new Error(`${name}: stdout was not 'checksum <integer>': ${JSON.stringify(text)}`);
  }
  return { ret, checksum: BigInt(match[1]).toString(), elapsed, initialPages, peakPages, live };
}

// Warm-ups (untimed), then the interleaved passes. Per-side best wall.
const best = new Map(SIDES.map((s) => [s.name, Infinity]));
const readings = new Map();
for (const s of SIDES) {
  for (let i = 0; i < WARMUPS; i++) {
    readings.set(s.name, await runOnce(s.name));
  }
}
for (let pass = 0; pass < PASSES; pass++) {
  for (const s of SIDES) {
    const r = await runOnce(s.name);
    if (r.elapsed < best.get(s.name)) best.set(s.name, r.elapsed);
    readings.set(s.name, r);
  }
}

// The checksum agreement gate: the two sides must answer alike (the
// checksum is order-independent, so the hash change must not move it).
const answers = SIDES.map((s) => readings.get(s.name).checksum);
if (new Set(answers).size !== 1) {
  console.log(`CHECKSUM MISMATCH — a semantic bug, not a measurement: ${answers.join(" vs ")}`);
  process.exit(1);
}
const checksum = answers[0];
for (const s of SIDES) {
  const r = readings.get(s.name);
  if (r.ret !== 0) {
    console.log(`${s.name}: main returned ${r.ret}, expected 0`);
    process.exit(1);
  }
  if (r.live !== 0) {
    console.log(`LEAK: ${s.name} left ${r.live} live objects`);
    process.exit(1);
  }
}

const beforeMs = best.get("before");
const afterMs = best.get("after");
const rows = [];
const record = {};
for (const s of SIDES) {
  const r = readings.get(s.name);
  const wall = best.get(s.name);
  rows.push([
    `${s.name} (${s.commit})`,
    wall.toFixed(2),
    String(compiled.get(s.name).bytes),
    `${r.initialPages} -> ${r.peakPages}`,
    String(r.live),
    checksum,
  ]);
  record[s.name] = {
    commit: s.commit,
    hash: s.hash,
    bestMs: Number(wall.toFixed(3)),
    moduleBytes: compiled.get(s.name).bytes,
    initialPages: r.initialPages,
    peakPages: r.peakPages,
    live: r.live,
    checksum,
  };
}
record.ratio = {
  afterOverBefore: Number((afterMs / beforeMs).toFixed(3)),
  note: "only the ratio is the verdict; the machine may carry parallel lanes",
};

console.log(`strmap A/B — 60k fill + 60k hits + 60k misses over Map[string, i32] (checksum ${checksum})`);
console.log(`Node ${process.version}; load average ${loadavg()[0].toFixed(2)} at run time (the house quiet-window threshold is 1.5).`);
console.log("");
const headers = ["Side", "Best (ms)", "Wasm (B)", "Pages", "Live", "Checksum"];
const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const align = ["left", "right", "right", "right", "right", "right"];
console.log(
  [
    "| " + headers.map((h, i) => (align[i] === "right" ? h.padStart(widths[i]) : h.padEnd(widths[i]))).join(" | ") + " |",
    "|" + widths.map((w, i) => (align[i] === "right" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") + "|",
    ...rows.map((r) => "| " + r.map((c, i) => (align[i] === "right" ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join(" | ") + " |"),
  ].join("\n"),
);

const payload = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpu: cpus()[0].model,
    load_1m: loadavg()[0].toFixed(2),
    loadCaveat:
      "interleaved passes (each pass runs both sides once) with best-of per side; byte/page/live columns are exact and load-independent; the machine may carry parallel lanes",
  },
  method: `the base compiler is master ${BEFORE_COMMIT} built outside the repo (--before); each side compiles the kernel once, then 3 untimed warm-ups and ${PASSES} interleaved timed passes; the timed unit is instantiate + main() (bench-run.mjs's shape); wall = best pass; checksums asserted equal across the sides before recording (the checksum is order-independent, so the hash change must not move it); live == 0 asserted`,
  kernel: "lab/strhash/strmap.rho: fill Map[string, i32] (starter capacity) with 60000 generated string keys, then 60000 hit lookups summed in key order and 60000 miss lookups counted",
  programs: record,
};
writeFileSync(OUT, JSON.stringify(payload, null, 2) + "\n");
console.log(`\nWrote ${OUT}`);
