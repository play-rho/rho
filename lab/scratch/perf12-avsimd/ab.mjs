// PERF12 A/B harness: the prior simd-kernels method (one process, compile
// once, instantiate once, checksum asserted identical BEFORE any timing)
// tightened per the lane brief — ROUNDS of INTERLEAVED scalar/simd calls
// (each side measured every round, alternating order), median of the
// per-side times, every timed call's checksum re-asserted. Load average
// printed with the results; numbers are PROVISIONAL (shared machine).
//
// Usage: node ab.mjs [file.rho:scalar,simd[:label] ...]
import { compileProject, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SPECS = process.argv.slice(2).length > 0
  ? process.argv.slice(2)
  : [
    "ab-elementwise.rho:runAddScalar,runAddSimd:add",
    "ab-elementwise.rho:runSubScalar,runSubSimd:sub",
    "ab-elementwise.rho:runHadScalar,runHadSimd:hadamard",
    "ab-elementwise.rho:runScaleScalar,runScaleSimd:scale",
    "ab-sgd.rho:runScalar,runSimd:sgdMomentum 512x512",
    "ab-db.rho:runScalar,runSimd:db column-sum 4096x256",
  ];

const WARMUPS = 3;
const ROUNDS = 15;

const pad = (s, n) => (s + " ".repeat(n)).slice(0, n);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

console.log(`perf12 A/B: ${WARMUPS} warm-ups, ${ROUNDS} interleaved rounds, median ms, one process, loadavg ${os.loadavg().map((v) => v.toFixed(2)).join(" ")}`);
console.log(`${pad("op", 26)} ${pad("scalar ms", 11)} ${pad("simd ms", 11)} ${pad("speedup", 8)} checksum`);

// One compiled module per FILE (reused across that file's specs).
const modules = new Map();
for (const spec of SPECS) {
  const [file, pair, label] = spec.split(":");
  const [scalarName, simdName] = pair.split(",");
  let mod = modules.get(file);
  if (!mod) {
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
      console.error(`${file}: compile failed\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
      process.exit(1);
    }
    const instance = await instantiateRho(project.result.wasm.slice(), () => {});
    const live0 = instance.exports.__rho_live_objects();
    mod = { instance, live0 };
    modules.set(file, mod);
  }
  const { instance, live0 } = mod;
  const scalar = instance.exports[scalarName];
  const simd = instance.exports[simdName];

  // The differential bit-exactness proof comes FIRST: checksums asserted
  // equal before any timing, then every timed call re-asserted.
  const s0 = scalar();
  const v0 = simd();
  if (s0 !== v0) {
    console.error(`${label}: checksums differ BEFORE timing (scalar ${s0} vs simd ${v0}) — NOT bit-exact`);
    process.exit(1);
  }
  for (let w = 0; w < WARMUPS; w++) {
    if (scalar() !== s0 || simd() !== v0) {
      console.error(`${label}: warm-up checksum drift`);
      process.exit(1);
    }
  }
  const sTimes = [];
  const vTimes = [];
  let sCheck = s0;
  let vCheck = v0;
  for (let r = 0; r < ROUNDS; r++) {
    let t0 = performance.now();
    sCheck = scalar();
    sTimes.push(performance.now() - t0);
    t0 = performance.now();
    vCheck = simd();
    vTimes.push(performance.now() - t0);
  }
  if (sCheck !== s0 || vCheck !== v0) {
    console.error(`${label}: checksum drift after timing`);
    process.exit(1);
  }
  const sMed = median(sTimes);
  const vMed = median(vTimes);
  const liveAfter = instance.exports.__rho_live_objects();
  console.log(
    `${pad(label, 26)} ${pad(sMed.toFixed(2), 11)} ${pad(vMed.toFixed(2), 11)} ${pad((sMed / vMed).toFixed(2) + "x", 8)} ok (live ${live0} -> ${liveAfter})`,
  );
}
