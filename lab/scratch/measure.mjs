// Scratch: quick measure of one or two kernels (rho + rust + js), same
// method as lab/run.mjs (3 warmups, best of 5). Usage:
//   node lab/scratch/measure.mjs luma [fir]
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

let out = "";

const kernels = process.argv.slice(2);
const WARMUPS = 3;
const RUNS = 5;

function bestOf(fn, warmups, runs) {
  for (let i = 0; i < warmups; i++) fn();
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    const ms = performance.now() - t0;
    if (ms < best) best = ms;
  }
  return best;
}

const srcs = {
  luma: { file: "lab/kernels/luma.rho", args: [1920, 1080, 20] },
  fir: { file: "lab/kernels/fir.rho", args: [2097152] },
  mandel: { file: "lab/kernels/mandel.rho", args: [1600, 1000, 255] },
  fnv: { file: "lab/kernels/fnv.rho", args: [1048576] },
};

for (const k of kernels) {
  const spec = srcs[k];
  const src = readFileSync(spec.file, "utf8");
  const r = compile(src);
  if (!r.ok) { console.error(r.diagnostics); process.exit(1); }
  const instance = await instantiateRho(r.wasm, (chunk) => { out += chunk; });
  const main = instance.exports.main;
  const ms = bestOf(() => main(), WARMUPS, RUNS);
  console.log(`${k}: rho ${ms.toFixed(2)} ms  (${r.wasm.length} bytes)`);
}
