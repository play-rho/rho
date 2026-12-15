// PERF8 attribution: same-process interleaved A/B of the fir loop variants
// (fill / fill+tap / full kernel) to split rho's 48 ms across the three hot
// loops. Interleaved rounds beat sequential runs under machine contention.
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";

const specs = [
  ["fill", "lab/scratch/perf8/attr-fill.rho"],
  ["fill+tap", "lab/scratch/perf8/attr-fill-tap.rho"],
  ["full", "lab/kernels/fir.rho"],
];

const mods = [];
for (const [name, file] of specs) {
  const src = readFileSync(file, "utf8");
  const r = compile(src);
  if (!r.ok) throw new Error(name + ": " + r.diagnostics[0]?.message);
  let out = "";
  const inst = await instantiateRho(r.wasm, (chunk) => { out += chunk; });
  mods.push({ name, main: inst.exports.main, out: () => out });
}

for (const m of mods) m.main(); // warm all once, print checksums
for (const m of mods) console.log(m.name, m.out().trim());

const ROUNDS = 12;
const times = new Map(mods.map((m) => [m.name, []]));
for (let round = 0; round < ROUNDS; round++) {
  for (const m of mods) {
    const t0 = performance.now();
    m.main();
    times.get(m.name).push(performance.now() - t0);
  }
}
console.log("--- best of", ROUNDS, "interleaved rounds (contended machine) ---");
for (const [name, ts] of times) {
  const best = Math.min(...ts);
  const med = ts.slice().sort((a, b) => a - b)[Math.floor(ts.length / 2)];
  console.log(`${name.padEnd(9)} best ${best.toFixed(1)}  med ${med.toFixed(1)}  ms`);
}
const [fill, ft, full] = [...times.values()].map((ts) => Math.min(...ts));
console.log(`fill ${fill.toFixed(1)} | tap ${ (ft - fill).toFixed(1)} | checksum ${(full - ft).toFixed(1)} | total ${full.toFixed(1)}`);
