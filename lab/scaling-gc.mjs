/**
 * The kernel compile's GC event profile, base vs tip in one process —
 * load-independent (GC counts track allocations, not CPU speed). The
 * alternated per-pair order cancels the heap-state bias the wall harness
 * measured. Prints scavenger/major-incremental/mark-compact counts and
 * durations per side.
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
  builds.push({ label: dists[i].split("/").filter(Boolean).slice(-2).join("/"), compiler: null, gc: new Map(), wall: [] });
  const c = await import(pathToFileURL(join(dists[i], "src", "index.js")).href + `#g${i}`);
  builds[i].compiler = c;
}

const obs = new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    // Attribute by the currently-compiling build (the observer fires on the
    // GC that ran inside whichever compile is on the stack).
    if (currentBuild !== null) {
      const kind = `${e.detail.kind}`;
      const m = currentBuild.gc;
      m.set(kind, (m.get(kind) ?? 0) + 1);
      currentBuild.gcMs += e.duration;
    }
  }
});
obs.observe({ entryTypes: ["gc"], buffered: false });

let currentBuild = null;

function compileOne(b) {
  currentBuild = b;
  const t0 = performance.now();
  const r = b.compiler.compile(KERNEL);
  const ms = performance.now() - t0;
  currentBuild = null;
  if (r.ok !== true) throw new Error("compile failed");
  b.wall.push(ms);
}

// Warm both (JIT + module caches), unattributed.
for (const b of builds) compileOne(b);

for (let p = 0; p < pairs; p++) {
  const order = p % 2 === 0 ? [0, 1] : [1, 0];
  for (const i of order) compileOne(builds[i]);
}

const kinds = { "1": "scavenge", "2": "major-incr", "4": "mark-compact", "8": "weak-callbacks" };
for (const b of builds) {
  const rounds = b.wall.length - 1; // the warm-up round is not a sample
  const parts = [...b.gc.entries()].map(([k, n]) => `${kinds[k] ?? k}=${n}`).join(" ");
  const minWall = Math.min(...b.wall.slice(1));
  console.log(
    `${b.label}  rounds=${rounds}  gcMs=${b.gcMs.toFixed(0)}  ${parts}  wallMin=${minWall.toFixed(0)}ms`,
  );
}
