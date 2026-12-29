#!/usr/bin/env node
/**
 * The compile-profile sweep's profile summary (lab/results/perf2-profiles.json): reads the
 * raw .cpuprofile captures from lab/profiles/perf2 (gitignored; captured
 * during the sweep's session on master 988d2a0e4 and, for the two `.after`
 * entries, on the cure commit) and writes the summarized evidence:
 *
 *   - compile side: per representative program (six shapes: SIMD-heavy,
 *     wide-generic kernels, match-heavy multi-module, deep-inline numerics,
 *     the heaviest showcase, and a 5000-arm lowered match), the top self-time
 *     sites with their share of the whole profile, the GC share, and the
 *     per-source-file rollup;
 *   - runtime side: per compute kernel (fft / resize / json / nndot-simd at
 *     their committed shapes), the host-vs-wasm bucket table and the top
 *     self-time sites (the name section's function names).
 *
 * Usage: node lab/perf2-profiles-summary.mjs [--dir lab/profiles/perf2]
 *   [--out lab/results/perf2-profiles.json]
 */

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (flag, dflt) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
};
const DIR = pathResolve(ROOT, arg("--dir", "lab/profiles/perf2"));
const OUT = pathResolve(ROOT, arg("--out", "lab/results/perf2-profiles.json"));

const COMPILE_TOP = Number(arg("--compile-top", "12"));
const RUN_TOP = Number(arg("--run-top", "10"));

function summarize(file, top) {
  const prof = JSON.parse(readFileSync(file, "utf8"));
  const { nodes, samples, timeDeltas } = prof;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const selfMicros = new Map();
  let totalMicros = 0;
  for (let i = 0; i < samples.length; i++) {
    const dt = timeDeltas[i] ?? 0;
    if (dt <= 0) continue;
    selfMicros.set(samples[i], (selfMicros.get(samples[i]) ?? 0) + dt);
    totalMicros += dt;
  }
  const byFn = new Map();
  const byUrl = new Map();
  const buckets = { wasm: 0, vmGc: 0, nodeInternal: 0, compiler: 0, hostShim: 0, labDriver: 0 };
  for (const [id, micros] of selfMicros) {
    const n = byId.get(id);
    if (!n) continue;
    const cf = n.callFrame;
    const url = cf.url || "(vm)";
    const short = url.replace(/^.*\/(dist|src|lab|packages)\//, "$1/");
    const key = `${cf.functionName || "(anonymous)"} @ ${short}:${cf.lineNumber + 1}`;
    byFn.set(key, (byFn.get(key) ?? 0) + micros);
    byUrl.set(short, (byUrl.get(short) ?? 0) + micros);
    if (url.startsWith("wasm://")) buckets.wasm += micros;
    else if (url === "(vm)") buckets.vmGc += micros;
    else if (url.startsWith("node:")) buckets.nodeInternal += micros;
    else if (short === "src/host.js") buckets.hostShim += micros;
    else if (short.startsWith("src/")) buckets.compiler += micros;
    else if (short.startsWith("lab/")) buckets.labDriver += micros;
    else buckets.vmGc += micros;
  }
  const pct = (v) => Number(((100 * v) / totalMicros).toFixed(2));
  const ms = (v) => Number((v / 1000).toFixed(1));
  const topFns = [...byFn.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([k, v]) => ({ site: k, self_ms: ms(v), self_pct: pct(v) }));
  const files = [...byUrl.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => ({ file: k, self_ms: ms(v), self_pct: pct(v) }));
  const bucketRow = {};
  for (const [k, v] of Object.entries(buckets)) bucketRow[k] = pct(v);
  return { total_ms: ms(totalMicros), top_self: topFns, files, buckets: bucketRow };
}

const COMPILE_ENTRIES = [
  "match-5000.cpuprofile",
  "kernels-conv.cpuprofile",
  "kernels-into.cpuprofile",
  "mathpaper.cpuprofile",
  "nn-train.cpuprofile",
  "imgkit.cpuprofile",
  "mathpaper.after.cpuprofile",
  "kernels-into.after.cpuprofile",
];
const RUN_ENTRIES = ["fft.run.cpuprofile", "resize.run.cpuprofile", "json.run.cpuprofile", "nndot-simd.run.cpuprofile"];

const compile = {};
for (const name of COMPILE_ENTRIES) {
  const p = join(DIR, name);
  compile[name.replace(".cpuprofile", "")] = summarize(p, COMPILE_TOP);
}
const run = {};
for (const name of RUN_ENTRIES) {
  const p = join(DIR, name);
  run[name.replace(".cpuprofile", "")] = summarize(p, RUN_TOP);
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  record:
    "perf2-profiles — the compile-side and runtime-side --cpu-prof sweep on master 988d2a0e4: six compile shapes profile the shipped pipeline's self-time tree (the RcVerifier's branch-fold resumeChild the top non-boundary site at 5.41/5.23%, the boundary facts.ts sites paramWritesFixed/throughWriteScan at 5.03/4.15% on imgkit, the form.js PEnv machinery and the VM's GC 6-11% beside them), and four committed-shape compute kernels profile wasm-bound (83.1-94.6% of self time in wasm frames, the host shim's fd_write <=0.22%, no JS-side copy/convert/allocation wall anywhere)",
  method: {
    captures: "node --cpu-prof under the memory-bounded runner (4096/8192 MiB named in advance, one run at a time), raw captures in lab/profiles/perf2 (gitignored), self time = per-sample timeDeltas accumulated per node",
    compile_driver: "lab/perf2-compile-prof.mjs (the shipped compile()/compileProject() entry point, one program per process)",
    run_driver: "lab/perf2-run-prof.mjs (compile once, instantiate through the house WASI shim, main() called to a ~6 s execution window; the profile window includes the one-time compile+instantiate)",
    compile_corpus: {
      "match-5000": "5000-arm lowered match in a counting loop (the stack-safety generator's shape)",
      "kernels-conv": "tests/kernels/conv.test.rho — @rho-libs/kernels' conv stack + std/test (SIMD-heavy)",
      "kernels-into": "tests/kernels/into.test.rho — the wide generic into/matmul/broadcast surface",
      mathpaper: "showcase/mathpaper — match-heavy multi-module project",
      "nn-train": "examples/nn-train.rho — nn/nn deep-inline numerics",
      imgkit: "showcase/imgkit — the compspeed corpus's heaviest project wall",
    },
    run_kernels: {
      fft: "65536-point f64 radix-2 FFT, 611 calls x ~3.1 ms",
      resize: "1024x1024 -> 256x256 RGBA8 box+bilinear, 279 calls x ~13 ms",
      json: "~1 MiB generated document through std/json + walk, 87 calls x ~45 ms",
      "nndot-simd": "i16x8-lane dot over 65536-element Bytes windows, 4663 calls x ~0.2 ms",
    },
    load: "the machine rode concurrent lanes (1-min load average 5-9 across the session; every absolute is provisional, the shares are within-profile)",
  },
  machine: { cores: os.cpus().length },
  compile,
  run,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(record, null, 2));
console.log(`wrote ${OUT}`);
for (const [name, c] of Object.entries(compile)) {
  console.log(`compile ${name}: total ${c.total_ms} ms; gc ${c.buckets.vmGc}%`);
  for (const s of c.top_self.slice(0, 5)) console.log(`  ${s.self_pct}% ${s.site}`);
}
for (const [name, r] of Object.entries(run)) {
  console.log(`run ${name}: wasm ${r.buckets.wasm}% | hostShim ${r.buckets.hostShim}% | compiler(one-time) ${r.buckets.compiler}%`);
  for (const s of r.top_self.slice(0, 3)) console.log(`  ${s.self_pct}% ${s.site}`);
}
