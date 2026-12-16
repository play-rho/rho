// PERF12 A/B: base compiler (dist snapshot) vs presize compiler, SAME process,
// interleaved runs, median of per-side times, checksum re-asserted every call.
// Memory growth (pages) per side. Absolute walls are PROVISIONAL (contended
// box); the paired deltas are the deliverable.
import { performance } from "node:perf_hooks";
import os from "node:os";
import { readFileSync } from "node:fs";

const base = await import("../../../lab/scratch/perf12-fill/base-dist/src/index.js");
const next = await import("../../../packages/compiler/dist/src/index.js");

const kernels = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ["fir", "fnv"];
const files = {
  fir: "lab/kernels/fir.rho",
  fnv: "lab/kernels/fnv.rho",
  luma: "lab/kernels/luma.rho",
  mandel: "lab/kernels/mandel.rho",
};
const WARMUPS = 3;
const ROUNDS = 15;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

console.log(`perf12 A/B: ${WARMUPS} warmups, ${ROUNDS} interleaved rounds, one process, loadavg ${os.loadavg().map((v) => v.toFixed(2)).join(" ")}`);
console.log("kernel   | base ms | new ms | wall delta | base pages | new pages | pages delta | checksum equal");

for (const k of kernels) {
  const src = readFileSync(files[k], "utf8");
  const rb = base.compile(src);
  const rn = next.compile(src);
  if (!rb.ok || !rn.ok) { console.log(`${k}: compile fail`); continue; }
  let outB = "", outN = "";
  const instB = await base.instantiateRho(rb.wasm.slice(), (c) => { outB += c; });
  const instN = await next.instantiateRho(rn.wasm.slice(), (c) => { outN += c; });
  const mainB0 = instB.exports.main, mainN0 = instN.exports.main;
  mainB0(); mainN0();
  if (outB !== outN) { console.log(`${k}: OUTPUT MISMATCH "${outB}" vs "${outN}"`); continue; }
  const checksum = outB.trim();
  const live0 = instB.exports.__rho_live_objects() + instN.exports.__rho_live_objects();
  if (live0 !== 0) { console.log(`${k}: leak after first run: ${live0}`); continue; }
  outB = ""; outN = "";
  const memB = instB.exports.memory, memN = instN.exports.memory;
  const liveB = () => instB.exports.__rho_live_objects();
  const liveN = () => instN.exports.__rho_live_objects();
  const mainB = mainB0, mainN = mainN0;
  const run = (main, mem, live, which) => {
    if (which === "b") outB = ""; else outN = "";
    const before = mem.buffer.byteLength;
    const t0 = performance.now();
    main();
    const ms = performance.now() - t0;
    const growth = (mem.buffer.byteLength - before) / 65536;
    if (live() !== 0) throw new Error(`${k}: leak ${live()}`);
    const out = which === "b" ? outB : outN;
    if (out.trim() !== checksum) throw new Error(`${k}: checksum drifted: "${out.trim()}" vs "${checksum}"`);
    return { ms, growth };
  };
  // warmups (interleaved)
  for (let i = 0; i < WARMUPS; i++) { run(mainB, memB, liveB, "b"); run(mainN, memN, liveN, "n"); }
  const tB = [], tN = [];
  let lastB, lastN;
  for (let i = 0; i < ROUNDS; i++) {
    if (i % 2 === 0) { lastB = run(mainB, memB, liveB, "b"); lastN = run(mainN, memN, liveN, "n"); }
    else { lastN = run(mainN, memN, liveN, "n"); lastB = run(mainB, memB, liveB, "b"); }
    tB.push(lastB.ms); tN.push(lastN.ms);
  }
  const mB = median(tB), mN = median(tN);
  console.log(
    `${k.padEnd(8)} | ${mB.toFixed(2).padStart(7)} | ${mN.toFixed(2).padStart(6)} | ${((mN / mB - 1) * 100).toFixed(1).padStart(6)}% | ${String(Math.round(lastB.growth)).padStart(10)} | ${String(Math.round(lastN.growth)).padStart(9)} | ${(((lastN.growth - lastB.growth) / lastB.growth) * 100).toFixed(1).padStart(8)}% | ${checksum.slice(0, 18)}`,
  );
}
