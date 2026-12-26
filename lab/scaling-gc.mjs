/**
 * The kernel compile's GC event profile, base vs tip in one process —
 * load-independent (GC counts track allocations, not CPU speed). The
 * alternated per-pair order cancels the heap-state bias the wall harness
 * measured. Prints scavenger/major-incremental/mark-compact counts and
 * durations per side.
 *
 * Attribution: the PerformanceObserver callback fires on the task queue,
 * after the synchronous compile returned — never attribute by "who is
 * compiling right now" at delivery time. Every GC entry carries its
 * startTime, and every timed compile records its [start, end] interval;
 * the entry belongs to the build whose interval contains it (compiles are
 * sequential, so intervals never overlap across builds). Entries landing
 * in the gaps between compiles (JIT housekeeping, warm-up) stay
 * unattributed.
 *
 * Usage: node lab/scaling-gc.mjs --dist <distA> --dist <distB> [--pairs N]
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { PerformanceObserver, performance } from "node:perf_hooks";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

function manyInstances(nFns) {
  const parts = [];
  for (let i = 0; i < nFns; i++) parts.push(`struct S${i} { v: i32 }`);
  parts.push(`fn id[T](x: T) -> T { return x; }`);
  for (let i = 0; i < nFns; i++) parts.push(`fn use${i}(s: S${i}) -> i32 { return wrap(s).v; }`);
  parts.push(`fn wrap[T](x: T) -> T { return id(x); }`);
  const calls = Array.from({ length: nFns }, (_, i) => `  total += use${i}(S${i} { v: ${i} });`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
${calls}
  total
}`);
  return parts.join("\n\n");
}

const KERNEL = manyInstances(8000);
const args = process.argv.slice(2);
const dists = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--dist") dists.push(args[++i]);
}
let pairs = 3;
const pi = args.indexOf("--pairs");
if (pi >= 0) pairs = Number(args[pi + 1]);
if (dists.length !== 2) throw new Error("need exactly two --dist args");

const builds = [];
for (let i = 0; i < 2; i++) {
  if (!existsSync(join(dists[i], "src", "index.js"))) throw new Error(`${dists[i]} not built`);
  // The label must separate the two sides: take the dist path far enough
  // back to carry the ref name (…/<ref>/packages/compiler/dist).
  const label = dists[i].split("/").filter(Boolean).slice(-4).join("/");
  builds.push({ label, compiler: null, intervals: [], wall: [] });
  const c = await import(pathToFileURL(join(dists[i], "src", "index.js")).href + `#g${i}`);
  builds[i].compiler = c;
}

// Every GC event the process sees, with its start time; attributed later
// against the per-build compile intervals.
const gcEvents = [];
const obs = new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    gcEvents.push({ start: e.startTime, duration: e.duration, kind: `${e.detail.kind}` });
  }
});
obs.observe({ entryTypes: ["gc"], buffered: false });

function compileOne(b) {
  const t0 = performance.now();
  const r = b.compiler.compile(KERNEL);
  const ms = performance.now() - t0;
  b.intervals.push([t0, ms]);
  if (r.ok !== true) throw new Error("compile failed");
  b.wall.push(ms);
}

// Warm both (JIT + module caches), unattributed.
for (const b of builds) compileOne(b);

for (let p = 0; p < pairs; p++) {
  const order = p % 2 === 0 ? [0, 1] : [1, 0];
  for (const i of order) compileOne(builds[i]);
}

// The observer's callbacks queue behind the synchronous compiles and fire on
// a loop turn; give the process that turn before reading gcEvents.
await new Promise((resolve) => setImmediate(resolve));
await new Promise((resolve) => setTimeout(resolve, 50));

const kinds = { "1": "scavenge", "2": "major-incr", "4": "mark-compact", "8": "weak-callbacks" };
for (const b of builds) {
  const perKind = new Map();
  let gcMs = 0;
  for (const e of gcEvents) {
    const [t0, dur] = b.intervals.find(([s, d]) => e.start >= s && e.start < s + d) ?? [];
    if (t0 === undefined) continue;
    perKind.set(e.kind, (perKind.get(e.kind) ?? 0) + 1);
    gcMs += e.duration;
  }
  const rounds = b.wall.length - 1; // the warm-up round is not a sample
  const parts = Object.keys(kinds)
    .map((k) => `${kinds[k]}=${perKind.get(k) ?? 0}`)
    .join(" ");
  const minWall = Math.min(...b.wall.slice(1));
  console.log(
    `${b.label}  rounds=${rounds}  gcMs=${gcMs.toFixed(0)}  ${parts}  wallMin=${minWall.toFixed(0)}ms`,
  );
}
