// The incremental-lowering scaling record (item 117): a synthetic project of
// 2,000 files (~10 functions each), compiled three ways through one
// in-process cache —
//
//   cold        the first compile (every function lowered + recorded),
//   incremental the rebuild after ONE function's body edit (only that
//               function and its callers re-lower; everything else replays),
//   full        a from-scratch compile of the edited sources (the oracle the
//               incremental bytes must equal),
//
// — and records the wall numbers beside the machine's load. The regression
// gate over these numbers lives in the compiler's fast suite
// (test/incremental-scaling.test.ts) with the wall-pins law; this script is
// the measurement, not a gate: run it on a quiet machine for record numbers.
//
//   node lab/incremental-scaling.mjs [--files 2000] [--out lab/results/incremental-scaling.json]
//
// The synthetic shape mirrors the pin's chain fixture at scale: every file
// exports one entry function calling a chain of its own private helpers, and
// the root calls every entry. The edit lands in ONE leaf helper; its callers
// (the entry, the root's main) re-lower with it — the recorded set says so.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join } from "node:path";

import { compileProject, FunctionReuseCache } from "../packages/compiler/dist/src/index.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : fallback;
};
const FILE_COUNT = flag("--files", 2000);
const FUNCS_PER_FILE = 10;
const OUT = (() => {
  const i = args.indexOf("--out");
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : "lab/results/incremental-scaling.json";
})();

const dir = mkdtempSync(join(tmpdir(), "rho-incremental-scaling-"));
const lib = join(dir, "lib");
mkdirSync(lib, { recursive: true });

const fileSource = (i) => {
  const parts = [];
  for (let f = 0; f < FUNCS_PER_FILE - 1; f++) {
    parts.push(`fn helper_${i}_${f}(x: i32) -> i32 {
  let mut acc = x + ${f};
  for j in 0..x { if j % 3 == 0 { acc += j; } else { acc -= j / 2; } }
  return acc;
}`);
  }
  // The leaf the edit lands in: the file's last private helper.
  parts.push(`fn helper_${i}_${FUNCS_PER_FILE - 1}(x: i32) -> i32 {
  let mut acc = x * 2;
  for j in 0..x { acc += j % 7; }
  return acc;
}`);
  const calls = Array.from({ length: FUNCS_PER_FILE - 1 }, (_, f) => `  total += helper_${i}_${f}(x);`).join("\n");
  parts.push(`pub fn entry_${i}(x: i32) -> i32 {
  let mut total = helper_${i}_${FUNCS_PER_FILE - 1}(x);
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
};

const rootSource = () => {
  const imports = Array.from({ length: FILE_COUNT }, (_, i) => `import "lib/mod${i}";`).join("\n");
  const calls = Array.from({ length: FILE_COUNT }, (_, i) => `  total += mod${i}.entry_${i}(i);`).join("\n");
  return `${imports}

fn main() -> i32 {
  let mut total = 0;
  for i in 0..${FILE_COUNT} {
${calls}
  }
  return total;
}
`;
};

for (let i = 0; i < FILE_COUNT; i++) writeFileSync(join(lib, `mod${i}.rho`), fileSource(i));
writeFileSync(join(dir, "main.rho"), rootSource());

const resolve = (candidate, importingFile) => {
  const rooted = candidate.startsWith("/")
    ? candidate
    : join(importingFile === "<root>" ? dir : join(importingFile, ".."), candidate);
  try {
    return readFileSync(rooted.endsWith(".rho") ? rooted : `${rooted}.rho`, "utf8");
  } catch {
    return null;
  }
};

const read = (file) => readFileSync(file, "utf8");
const entry = join(dir, "main.rho");

const opts = (reuse) => ({
  path: entry,
  resolve,
  ...(reuse !== undefined ? { reuse } : {}),
});

const timed = (run) => {
  const start = performance.now();
  const result = run();
  return { ms: performance.now() - start, result };
};

// Cold: everything lowered and recorded.
const cache = new FunctionReuseCache();
cache.collectNames();
const cold = timed(() => compileProject(read(entry), opts(cache)));
if (!cold.result.result.ok) {
  console.error(`the cold compile failed: ${JSON.stringify(cold.result.result.diagnostics.slice(0, 3))}`);
  process.exit(1);
}
const coldLowered = cache.last.stats.lowered;

// The edit: one leaf helper's body changes. Its callers (the module's entry,
// and main through it) move with it; the other ~20k functions replay.
const edited = join(lib, "mod0.rho");
const before = readFileSync(edited, "utf8");
writeFileSync(edited, before.replace("let mut acc = x * 2;", "let mut acc = x * 3;"));

const warm = timed(() => compileProject(read(entry), opts(cache)));
if (!warm.result.result.ok) {
  console.error(`the incremental compile failed: ${JSON.stringify(warm.result.result.diagnostics.slice(0, 3))}`);
  process.exit(1);
}

// The oracle: a from-scratch compile of the edited sources.
const full = timed(() => compileProject(read(entry), opts(undefined)));
if (!full.result.result.ok) {
  console.error("the from-scratch compile failed");
  process.exit(1);
}
const identical = Buffer.from(warm.result.result.wasm).equals(Buffer.from(full.result.result.wasm));

const record = {
  recordedAt: new Date().toISOString(),
  machine: {
    platform: `${os.platform()} ${os.arch()}`,
    cores: os.availableParallelism(),
    model: os.cpus()[0]?.model ?? "unknown",
  },
  load: {
    loadavg1m: Number(os.loadavg()[0]?.toFixed(2)),
    loadavg5m: Number(os.loadavg()[1]?.toFixed(2)),
    saturationBarPerCore: 10,
    note: "the wall numbers ride the load-gate law: a loaded machine inflates every reading uniformly; the fast-suite gate over these numbers skips on load, so this record wants a quiet run to mean anything absolute",
  },
  project: {
    files: FILE_COUNT,
    funcsPerFile: FUNCS_PER_FILE,
    functionsLoweredCold: coldLowered,
    node: process.version,
  },
  wallMs: {
    cold: Number(cold.ms.toFixed(1)),
    incremental: Number(warm.ms.toFixed(1)),
    fullRecompile: Number(full.ms.toFixed(1)),
  },
  incremental: {
    lowered: cache.last.stats.lowered,
    reused: cache.last.stats.reused,
    fellBack: cache.last.stats.fellBack,
    loweredNames: cache.last.names.lowered,
    byteIdenticalToFull: identical,
  },
};

import { writeFileSync as writeFile } from "node:fs";
writeFile(OUT, `${JSON.stringify(record, null, 2)}\n`);
rmSync(dir, { recursive: true, force: true });

console.log(`files: ${FILE_COUNT}  functions lowered cold: ${coldLowered}`);
console.log(`cold: ${cold.ms.toFixed(0)}ms  incremental: ${warm.ms.toFixed(0)}ms  full recompile: ${full.ms.toFixed(0)}ms`);
console.log(`incremental re-lowered ${cache.last.stats.lowered} (${cache.last.names.lowered.join(", ")}), replayed ${cache.last.stats.reused}, bytes identical to full: ${identical}`);
console.log(`load 1m: ${os.loadavg()[0]?.toFixed(2)}  -> ${OUT}`);
