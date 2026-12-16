// SIMD-KERNELS lane A/B: each rewritten std op as a scalar twin (the
// pre-SIMD form) vs the simd twin (the current std form), both through the
// real pipeline, same process.
//
// Method: identical to lab/run.mjs — compile once per file, instantiate
// once, 3 warm-up calls, then best of 5 wall-clock (performance.now) calls
// of the exported runScalar()/runSimd() on the same instance. Every run's
// checksum line is asserted identical between the twins (the differential
// bit-exactness proof at the benchmark sizes). Inputs regenerate inside
// each run — the same generation work sits in both twins' timed path.
//
// PROVISIONAL numbers: six measurement lanes share this machine, so the
// load average at measurement time is printed with the results.
//
// Usage: node lab/scratch/simd-kernels/ab.mjs [file ...]   (default: all)
import { compileProject, instantiateRho } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FILES = process.argv.slice(2).length > 0
  ? process.argv.slice(2)
  : ["ab-matmul.rho", "ab-blocked.rho", "ab-dense.rho", "ab-conv.rho", "ab-imagecopy.rho"];

const WARMUPS = 3;
const RUNS = 5;

// Files that also carry an escape-hatch (Unchecked spelling) twin of the
// simd form: timed against the same scalar twin.
const EXTRA = {
  "ab-matmul.rho": ["SimdUnchecked"],
  "ab-conv.rho": ["Unchecked"],
};

const pad = (s, n) => (s + " ".repeat(n)).slice(0, n);

console.log(`A/B: 3 warm-ups, best of ${RUNS} wall-clock runs, one process, loadavg ${os.loadavg().map((v) => v.toFixed(2)).join(" ")}`);
console.log(`${pad("op", 16)} ${pad("scalar ms", 10)} ${pad("simd ms", 10)} ${pad("speedup", 8)} checksum`);
for (const file of FILES) {
  const entry = join(here, file);
  const source = readFileSync(entry, "utf8");
  const project = compileProject(source, {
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
  const live = instance.exports.__rho_live_objects();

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
  const s = time("runScalar");
  const v = time("runSimd");
  if (s.check !== v.check) {
    console.error(`${file}: checksums differ (scalar ${s.check} vs simd ${v.check}) — NOT bit-exact at the benchmark size`);
    process.exit(1);
  }
  const speedup = s.best / v.best;
  const liveAfter = instance.exports.__rho_live_objects();
  const name = file.replace("ab-", "").replace(".rho", "");
  console.log(
    `${pad(name, 16)} ${pad(s.best.toFixed(2), 10)} ${pad(v.best.toFixed(2), 10)} ${pad(speedup.toFixed(2) + "x", 8)} ok (live ${live} -> ${liveAfter})`,
  );
  for (const extra of EXTRA[file] ?? []) {
    const e = time(`run${extra}`);
    if (e.check !== s.check) {
      console.error(`${file}: ${extra} checksum differs — NOT bit-exact`);
      process.exit(1);
    }
    console.log(
      `${pad(name + " unchecked", 16)} ${pad(s.best.toFixed(2), 10)} ${pad(e.best.toFixed(2), 10)} ${pad((s.best / e.best).toFixed(2) + "x", 8)} ok`,
    );
  }
}
