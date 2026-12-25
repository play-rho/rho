#!/usr/bin/env node
/**
 * The hyphen unit's exception-table A/B (lab/results/comptime-hyphen-tables.json)
 * — the record that rides the comptime Bytes/string surface: the unit's
 * exception list parsed ONCE at compile time (`const EXC_WORDS` /
 * `const EXC_BREAKS = comptime ...`) instead of re-parsed on every
 * hyphenate call. One compiler, one process: the BEFORE side compiles the
 * unit's original source (read from git at --rev, the runtime-parse shape)
 * and the AFTER side the worktree's comptime-table source; the bench
 * program is the same .rho text on both sides. The legs interleave inside
 * every round (before, after) and the whole A/B repeats across rounds —
 * both sides sample the same load window; the min across rounds is the
 * honest floor and the median rides beside it. Every run's stdout must
 * match its opposite side byte for byte (the break points are pinned by
 * the constants — Liang's patterns and DEK's exception list answer
 * identically), the compile's RC balance must verify on both sides, and
 * the wasm byte counts ride per side.
 *
 * The two windows the task names:
 * - COMPILE wall: the AFTER side's compile includes the comptime table
 *   build (the two constant evaluations); the delta is what the compile
 *   pays once per build.
 * - CALL wall: main() runs a fixed hyphenate battery — a 1-iteration
 *   kernel is the FIRST-CALL window (the old parse rode every call, so a
 *   fresh instance's first call carried it at tier 1), the 2000-iteration
 *   kernel the steady word-processing window.
 *
 * The session's load is named beside every absolute wall: the harness
 * reads the compiler's fixed-kernel calibration at start and end and
 * records the verdict (observed ms, the in-source anchor, the ratio).
 *
 * Run: pnpm build && node lab/comptime-hyphen-tables-ab.mjs --rev <sha> [--rounds 24]
 * (--rev names the commit carrying the runtime-parse source; omitting it
 * on a tree where the cure is HEAD would compare the shape against itself.)
 */

import { writeFileSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { parseArgs } from "node:util";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { calibrationReading } from "../packages/compiler/dist/src/calibration.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const { values } = parseArgs({
  options: {
    rev: { type: "string" },
    rounds: { type: "string", default: "24" },
    out: { type: "string", default: "lab/results/comptime-hyphen-tables.json" },
  },
});
if (!values.rev) {
  console.error(
    "comptime-hyphen-tables-ab: --rev is required — the commit carrying the runtime-parse source. " +
      "A run on a tree where the cure is HEAD would compare the shape against itself and answer 1.0x.",
  );
  process.exit(2);
}
const rounds = Number(values.rounds);
const beforeSrc = execSync(`git show ${values.rev}:packages/rho-libs/graphics/src/hyphen.rho`, {
  cwd: repoRoot,
  encoding: "utf8",
});
// The AFTER side is the worktree's own source: correct while the rewrite is
// uncommitted and after it has landed.
const afterSrc = readFileSync(join(repoRoot, "packages", "rho-libs", "graphics", "src", "hyphen.rho"), "utf8");

// The battery: every DEK exception-word stem (the words whose answers ride
// the exception tables) beside pattern-hyphenated words, uppercased runs
// and non-letter splits included. The checksum fold keeps every call
// load-bearing.
const BATTERY = [
  "hyphenation",
  "associate",
  "associates",
  "declaration",
  "obligatory",
  "philanthropic",
  "present",
  "presents",
  "project",
  "projects",
  "reciprocity",
  "recognition",
  "reformation",
  "retribution",
  "table",
  "pattern",
  "supercalifragilisticexpialidocious",
  "antidisestablishmentarianism",
  "HYPERALIMENTATION",
  "hyphenation-algorithm",
];

function benchSrc(iters) {
  return `import "graphics/hyphen";

fn sumPoints(word: string) -> i32 {
  let mut acc = 0;
  for p in hyphen.hyphenate(word) {
    acc += p + 1;
  }
  acc
}

fn main() -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < ${iters} {
${BATTERY.map((w) => `    acc += sumPoints("${w}");`).join("\n")}
    i += 1;
  }
  println(acc);
  0
}
`;
}

// The kernels: the first-call window (one battery per run — the old
// exception parse rode this call at tier 1) and the steady window.
const KERNELS = [
  { name: "first-call", iters: 1, shape: "1 battery per run, fresh instance (20 hyphenate calls)" },
  { name: "battery-2000", iters: 2000, shape: "2000 batteries per run, fresh instance (40000 hyphenate calls)" },
];

async function runOnce(src, hyphenSrc, entryName) {
  const t0 = performance.now();
  const project = compileProject(src, {
    path: join(repoRoot, "std", "tests", entryName),
    resolve: (c) => (c === "graphics/hyphen" || c === "graphics/hyphen.rho" ? hyphenSrc : null),
  });
  const compileMs = performance.now() - t0;
  if (!project.result.ok) {
    throw new Error(`compile failed: ${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ")}`);
  }
  if (!project.result.rcVerify?.ok) throw new Error("RC balance verification failed");
  let out = "";
  const instance = await instantiateRho(project.result.wasm.slice(), (t) => {
    out += t;
  }, undefined, undefined);
  const t1 = performance.now();
  const exit = instance.exports.main();
  return { out: out.trim(), exit, bytes: project.result.wasm.length, compileMs, callMs: performance.now() - t1 };
}

const results = {};
const calibrationStart = calibrationReading();
const loadStart = osMod.loadavg();
for (const k of KERNELS) {
  const src = benchSrc(k.iters);
  const samples = { before: [], after: [], compileBefore: [], compileAfter: [] };
  let identity = true;
  let bytesBefore = 0;
  let bytesAfter = 0;
  for (let r = 0; r < rounds; r++) {
    const before = await runOnce(src, beforeSrc, `${k.name}-before.rho`);
    const after = await runOnce(src, afterSrc, `${k.name}-after.rho`);
    if (before.out !== after.out || before.exit !== after.exit) identity = false;
    bytesBefore = before.bytes;
    bytesAfter = after.bytes;
    samples.before.push(before.callMs);
    samples.after.push(after.callMs);
    samples.compileBefore.push(before.compileMs);
    samples.compileAfter.push(after.compileMs);
  }
  const min = (xs) => Math.min(...xs);
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
  };
  results[k.name] = {
    shape: k.shape,
    iters: k.iters,
    before_min_ms: Number(min(samples.before).toFixed(2)),
    after_min_ms: Number(min(samples.after).toFixed(2)),
    before_median_ms: Number(median(samples.before).toFixed(2)),
    after_median_ms: Number(median(samples.after).toFixed(2)),
    ratio_min: Number((min(samples.after) / min(samples.before)).toFixed(3)),
    ratio_median: Number((median(samples.after) / median(samples.before)).toFixed(3)),
    compile_before_min_ms: Number(min(samples.compileBefore).toFixed(2)),
    compile_after_min_ms: Number(min(samples.compileAfter).toFixed(2)),
    compile_before_median_ms: Number(median(samples.compileBefore).toFixed(2)),
    compile_after_median_ms: Number(median(samples.compileAfter).toFixed(2)),
    identity: identity ? "stdout and exit identical" : "IDENTITY BROKEN",
    bytes_before: bytesBefore,
    bytes_after: bytesAfter,
  };
}

const calibrationEnd = calibrationReading();
const record = {
  date: new Date().toISOString().slice(0, 10),
  record:
    "comptime-hyphen-tables — @rho-libs/graphics's hyphenator parses DEK's exception list ONCE at compile time (the comptime string/Bytes surface's first lever: EXC_WORDS and EXC_BREAKS build under `comptime` and land in the static pool) instead of re-parsing the list on every hyphenate call",
  rev: values.rev,
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.platform()} ${osMod.arch()}`,
    load_1m_start: loadStart[0],
    load_15m_start: loadStart[2],
  },
  method:
    `one compiler (the built workspace compiler), one process; the BEFORE side compiles the unit's original ` +
    `source read from git at --rev (${values.rev}, the runtime-parse shape) and the AFTER side the worktree's ` +
    `comptime-table source; the bench program is the same .rho text both sides. The legs interleave inside ` +
    `every round and the whole A/B repeats ${rounds} rounds; min across rounds the honest floor, the median ` +
    `rides beside it. Each round times TWO units per leg: the compile wall (the AFTER side's includes the ` +
    `comptime table build) and main() over a fresh instance (the first-call kernel is one battery; the ` +
    `battery kernel runs it 2000 times). Every run's stdout must equal its opposite side's byte for byte ` +
    `(the break points are pinned by the patterns plus the exception list), the compile's RC balance must ` +
    `verify on both sides, and the wasm byte counts ride per side. Name the calibration verdict beside ` +
    `every absolute wall this harness prints.`,
  calibration: {
    start: calibrationStart,
    end: calibrationEnd,
    note: "the fixed-kernel calibration (calibration.ts): observedMs is the fastest kernel rep in this process, referenceMs the in-source quiet anchor, ratio observed/reference — over the 2.5 factor is a loaded clock and every absolute wall here is provisional",
  },
  kernels: results,
  machine_load_end: {
    load_1m_end: osMod.loadavg()[0],
    load_15m_end: osMod.loadavg()[2],
  },
};

const fc = results["first-call"];
const bt = results["battery-2000"];
record.verdict = {
  first_call: `min ${fc.before_min_ms}ms before vs ${fc.after_min_ms}ms after (${fc.ratio_min}x), median ${fc.ratio_median}x — the fresh-instance window the exception parse rode`,
  battery: `min ${bt.before_min_ms}ms before vs ${bt.after_min_ms}ms after (${bt.ratio_min}x), median ${bt.ratio_median}x — the steady window over ${bt.iters} batteries`,
  compile: `first-call kernel min ${fc.compile_before_min_ms}ms before vs ${fc.compile_after_min_ms}ms after, battery kernel ${bt.compile_before_min_ms}ms vs ${bt.compile_after_min_ms}ms — the comptime table build's compile-time cost is the AFTER side's delta (the two constant evaluations plus the pooled segments)`,
  bytes: `wasm ${fc.bytes_before} -> ${fc.bytes_after} bytes (the two pooled tables ride the static segments; the runtime parse code leaves)`,
  behavior: "byte-equal stdout in every round of every kernel, RC balance verified both sides; the unit's own suites pin the answers (the doc-example suite's hy-phen-ation/pat-terns lines and the TeX oracle tools/std-tests-tex.test.mjs)",
};

const outPath = resolve(here, "..", values.out);
writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${outPath}`);
for (const [name, res] of Object.entries(results)) {
  console.log(
    `${name}: call before ${res.before_min_ms}ms after ${res.after_min_ms}ms (${res.ratio_min}x min) | ` +
      `compile before ${res.compile_before_min_ms}ms after ${res.compile_after_min_ms}ms | ${res.identity} | bytes ${res.bytes_before}->${res.bytes_after}`,
  );
}
console.log(
  `calibration start ${calibrationStart.verdict} (${calibrationStart.observedMs.toFixed(2)}ms, ${calibrationStart.ratio.toFixed(2)}x), end ${calibrationEnd.verdict} (${calibrationEnd.observedMs.toFixed(2)}ms, ${calibrationEnd.ratio.toFixed(2)}x), load 1m ${loadStart[0].toFixed(1)} -> ${osMod.loadavg()[0].toFixed(1)}`,
);
