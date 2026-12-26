/**
 * One kernel compile under the V8 sampling profiler, self-time attributed
 * to the compiler's subsystems — the diagnosis leg behind
 * lab/scaling-kernel.mjs's A/B verdict. Run it on a build whose kernel
 * time the A/B named, group the .cpuprofile's samples by the frame's
 * source file (checker / lower / pipeline pass files / emit / GC / other),
 * and print the shares.
 *
 * Usage:
 *   node --cpu-prof --cpu-prof-dir=<dir> lab/scaling-phase.mjs --dist <distDir>
 *
 * The profile is only comparable across runs in the same machine window
 * (the shares, not the wall ms, are the signal).
 */

import { existsSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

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

const args = process.argv.slice(2);
const distIdx = args.indexOf("--dist");
const distDir =
  distIdx >= 0 ? args[distIdx + 1] : join(ROOT, "packages", "compiler", "dist");
if (!existsSync(join(distDir, "src", "index.js"))) {
  throw new Error(`${distDir} does not carry a built compiler`);
}

const compiler = await import(pathToFileURL(join(distDir, "src", "index.js")).href);

// Warm the JIT (tier-up) so the profiled compile is the warm shape the pin
// times, then profile ONE kernel compile.
compiler.compile(manyInstances(100));
const t0 = performance.now();
const r = compiler.compile(manyInstances(8000));
const wallMs = performance.now() - t0;
if (r.ok !== true) throw new Error("compile failed");
console.error(`kernel compile wall ${wallMs.toFixed(0)}ms`);
