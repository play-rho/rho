#!/usr/bin/env node
/**
 * Runtime-side --cpu-prof driver (lane-perf2, lab-only).
 *
 * Compiles a compute-heavy rho program ONCE (that compile is untimed setup,
 * deliberately small next to the execution window), instantiates it through
 * the house WASI shim, then calls main() N times so a `node --cpu-prof`
 * run's samples are runtime-dominated. The profile answers one question:
 * is the wall wasm-bound (samples under wasm frames) or host-bound
 * (fd_write copies, string conversions, allocations on the JS side)?
 *
 * Prints the first and last call's stdout (the checksum byte-identity
 * witness) and the per-call walls.
 *
 * Usage:
 *   node lab/perf2-run-prof.mjs --name <entry> [--calls N] [--target-ms 6000]
 *
 * Profile it:
 *   node --cpu-prof --cpu-prof-dir lab/profiles/perf2 \
 *     --cpu-prof-name <entry>.run.cpuprofile lab/perf2-run-prof.mjs --name <entry>
 */

import { readFileSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LAB_DIR = join(ROOT, "lab");
const EXAMPLES_DIR = join(ROOT, "examples");

const diskResolve = diskResolver();
const depScopes = (dir) => [{ dir, dependencies: repoDependencyTable() }];

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const CORPUS = {
  // The committed-shape FFT (65536 points, f64) — the numerics harness's
  // compute kernel, std-only.
  fft: () => ({
    source: read("lab/kernels/fft.rho"),
    opts: { path: join(LAB_DIR, "kernels/fft.rho"), resolve: diskResolve, scopes: depScopes(join(LAB_DIR, "kernels")) },
  }),
  // The committed-shape resize (1024x1024 -> 256x256 RGBA8).
  resize: () => ({
    source: read("lab/kernels/resize.rho"),
    opts: { path: join(LAB_DIR, "kernels/resize.rho"), resolve: diskResolve, scopes: depScopes(join(LAB_DIR, "kernels")) },
  }),
  // The committed-shape json walk (~1 MiB document through std/json).
  json: () => ({
    source: read("lab/kernels/json.rho"),
    opts: { path: join(LAB_DIR, "kernels/json.rho"), resolve: diskResolve, scopes: depScopes(join(LAB_DIR, "kernels")) },
  }),
  // The SIMD dot kernel at its committed shape (i16x8 lanes, Bytes windows).
  "nndot-simd": () => ({
    source: read("lab/kernels/nndot-simd.rho"),
    opts: { path: join(LAB_DIR, "kernels/nndot-simd.rho"), resolve: diskResolve, scopes: depScopes(join(LAB_DIR, "kernels")) },
  }),
};

const arg = (flag, dflt) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
};

const NAME = arg("--name");
if (!NAME || !CORPUS[NAME]) {
  console.error(`usage: perf2-run-prof.mjs --name <${Object.keys(CORPUS).join("|")}> [--calls N] [--target-ms MS]`);
  process.exit(2);
}
const TARGET_MS = Number(arg("--target-ms", "6000"));
const CALLS_ARG = arg("--calls");

const { source, opts } = CORPUS[NAME]();
const tCompile = performance.now();
const project = compileProject(source, opts);
const compiled = project.result;
if (!compiled.ok || !compiled.wasm) {
  const diags = (compiled.diagnostics ?? project.diagnostics ?? []).map((d) => `${d.severity}: ${d.message}`).join("; ");
  console.error(`compile failed: ${diags}`);
  process.exit(1);
}
console.log(`compile ${NAME}: ${(performance.now() - tCompile).toFixed(0)} ms`);

const captured = { text: "" };
const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
  if (fd === 1) captured.text += chunk;
});
const main = instance.exports.main;

// One warm-up call sizes the window: the rep count reaches --target-ms of
// execution so the profile's samples are dominated by the wasm run, not
// the setup.
const tWarm = performance.now();
main();
const callMs = performance.now() - tWarm;
const CALLS = CALLS_ARG !== undefined ? Number(CALLS_ARG) : Math.max(1, Math.min(40000, Math.round(TARGET_MS / Math.max(callMs, 0.01))));
const firstCallText = captured.text;

const walls = [];
for (let i = 0; i < CALLS; i++) {
  const t = performance.now();
  main();
  walls.push(performance.now() - t);
}

const min = Math.min(...walls);
const med = walls.slice().sort((a, b) => a - b)[Math.floor(walls.length / 2)];
console.log(
  `${NAME}: warm call ${callMs.toFixed(1)} ms; ${CALLS} calls, min ${min.toFixed(1)}, median ${med.toFixed(1)} ms`,
);
const lines = captured.text.split("\n").filter((l) => l.length > 0);
const firstLines = firstCallText.split("\n").filter((l) => l.length > 0);
console.log(`first call stdout: ${JSON.stringify(firstLines[firstLines.length - 1] ?? firstCallText.slice(0, 200))}`);
console.log(`last call stdout:  ${JSON.stringify(lines[lines.length - 1] ?? captured.text.slice(-200))}`);
console.log(`stdout lines total: ${lines.length} (first call: ${firstLines.length})`);
