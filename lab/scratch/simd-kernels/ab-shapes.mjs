// Shape-level A/B for the image copy family: time each named pair
// (scalar/simd exported fn) in one process, same method as ab.mjs.
// Usage: node lab/scratch/simd-kernels/ab-shapes.mjs <file.rho> <pairName> ...
import { compileProject, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];
const pairs = process.argv.slice(3).length > 0
  ? process.argv.slice(3)
  : ["Crop", "FlipV", "RowCopy"];

const WARMUPS = 3;
const RUNS = 5;

const pad = (s, n) => (s + " ".repeat(n)).slice(0, n);

console.log(`shape A/B: 3 warm-ups, best of ${RUNS}, loadavg ${os.loadavg().map((v) => v.toFixed(2)).join(" ")}`);
const entry = join(here, file);
const project = compileProject(readFileSync(entry, "utf8"), {
  path: entry,
  resolve: (p, importingFile) => {
    try {
      return readFileSync(join(dirname(importingFile), p), "utf8");
    } catch {
      return null;
    }
  },
});
if (!project.result.ok) {
  console.error(project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"));
  process.exit(1);
}
const instance = await instantiateRho(project.result.wasm.slice(), () => {});
const time = (name) => {
  const fn = instance.exports[name];
  const checksum = fn();
  for (let w = 0; w < WARMUPS; w++) fn();
  let best = Infinity;
  let check = checksum;
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    check = fn();
    const dt = performance.now() - t0;
    if (dt < best) best = dt;
  }
  return { best, check };
};
console.log(`${pad("shape", 10)} ${pad("scalar ms", 10)} ${pad("simd ms", 10)} ${pad("speedup", 8)}`);
for (const p of pairs) {
  const s = time(`run${p}Scalar`);
  const v = time(`run${p}Simd`);
  if (s.check !== v.check) {
    console.error(`${p}: checksums differ — NOT bit-exact`);
    process.exit(1);
  }
  console.log(`${pad(p.toLowerCase(), 10)} ${pad(s.best.toFixed(2), 10)} ${pad(v.best.toFixed(2), 10)} ${(s.best / v.best).toFixed(2) + "x"}`);
}
