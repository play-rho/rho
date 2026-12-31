#!/usr/bin/env node
/**
 * perfscan kernel residuals: the three slowest-reported kernel families
 * (resize, json, mandel — the highest rho/floor ratios in the committed
 * records) re-measured at their DEFAULT size in one process against their
 * JS floors measured in the same window, the house method (3 warm-ups,
 * min-of-9, checksum-checked, 3-run churn re-check), with the committed
 * floors from lab/results/{baseline,compute-baseline}.json printed beside.
 *
 *   python3 tools/memwatch.py run --timeout 900 -- node lab/perfscan-kernels.mjs
 *
 * The interleave3Into residual rides its own probe project
 * (lab/kernresid-interleave-probe) — run it with `rho run` and read the
 * ms= lines; this script does not duplicate it.
 *
 * Measurement, never assertion; walls carry the machine's weather (the
 * churn ratios printed beside name it).
 */

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const LAB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LAB, "..");

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { compile } = compiler;
const {
  KERNELS,
  COMPUTE_KERNELS,
  checksumString,
  parseChecksum,
  readRhoKernel,
  instantiateRhoProgram,
  instantiateRhoProgramWithStd,
  stdCompileOptions,
} = await import(join(LAB, "common.mjs"));

const WARMUPS = 3;
const RUNS = 9;
const CHURN_RUNS = 3;
const STD_KERNELS = new Set(["json"]);

function churnGuarded(fn, warmups, runs) {
  for (let i = 0; i < warmups; i++) fn();
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  const min = Math.min(...times);
  const re = [];
  for (let i = 0; i < CHURN_RUNS; i++) {
    const t = performance.now();
    fn();
    re.push(performance.now() - t);
  }
  const reMin = Math.min(...re);
  return { min, reMin, churnOk: reMin <= min * 1.5, churnRatio: Math.round((reMin / min) * 100) / 100 };
}

async function measureRho(name, source) {
  const untimed = STD_KERNELS.has(name)
    ? await instantiateRhoProgramWithStd(compiler, source)
    : await instantiateRhoProgram(compiler, source);
  untimed.instance.exports.main();
  const golden = parseChecksum(untimed.captured.text);
  const compiled = STD_KERNELS.has(name)
    ? compiler.compileProject(source, stdCompileOptions()).result
    : compile(source);
  if (!compiled.ok || !compiled.wasm) {
    throw new Error(`${name} failed to compile: ${compiled.diagnostics?.map((d) => d.message).join("; ")}`);
  }
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  const run = () => {
    captured.text = "";
    instance.exports.main();
    const line = parseChecksum(captured.text);
    if (line !== golden) throw new Error(`${name}: checksum drifted between runs`);
    return line;
  };
  const guard = churnGuarded(run, WARMUPS, RUNS);
  const live = instance.exports.__rho_live_objects();
  if (live !== 0) throw new Error(`${name}: ${live} heap objects left alive after main()`);
  return { ...guard, checksum: golden };
}

const mandelJs = (await import(join(LAB, "kernels/mandel.mjs"))).checksum;
const resizeJs = (await import(join(LAB, "kernels/resize.mjs"))).checksum;
const jsonJs = (await import(join(LAB, "kernels/json.mjs"))).checksum;
const jsCall = {
  mandel: (p) => checksumString(mandelJs(p.width, p.height, p.max_iter)),
  resize: (p) => checksumString(resizeJs(p.width, p.height)),
  json: (p) => checksumString(jsonJs(p.bytes_target)),
};

async function main() {
  const baseline = JSON.parse(readFileSync(join(LAB, "results/baseline.json"), "utf8"));
  const compute = JSON.parse(readFileSync(join(LAB, "results/compute-baseline.json"), "utf8"));
  const floors = {
    mandel: { rho: baseline.kernels.mandel.rho_ms, js: baseline.kernels.mandel.js_ms, floorNote: "baseline.json " + baseline.date },
    resize: { rho: compute.kernels.resize.rho_ms, js: compute.kernels.resize.js_ms, floorNote: "compute-baseline.json " + compute.date },
    json: { rho: compute.kernels.json.rho_ms, js: compute.kernels.json.js_ms, floorNote: "compute-baseline.json " + compute.date },
  };

  const computeByName = new Map(COMPUTE_KERNELS.map((k) => [k.name, k]));
  const out = {};
  for (const name of ["resize", "json", "mandel"]) {
    const kernel = name === "mandel" ? KERNELS.find((k) => k.name === name) : computeByName.get(name);
    if (!kernel) throw new Error("unknown kernel " + name);
    const source = readRhoKernel(name);
    const rho = await measureRho(name, source);
    const jsGuard = churnGuarded(() => jsCall[name](kernel.defaults), WARMUPS, RUNS);
    out[name] = {
      params: JSON.stringify(kernel.defaults),
      rhoMs: Math.round(rho.min * 100) / 100,
      rhoChurn: rho.churnRatio,
      jsMs: Math.round(jsGuard.min * 100) / 100,
      jsChurn: jsGuard.churnRatio,
      ratio_js_today: Math.round((rho.min / jsGuard.min) * 100) / 100,
      floor_rho_ms: floors[name].rho,
      floor_js_ms: floors[name].js,
      floor_note: floors[name].floorNote,
      rho_vs_floor: Math.round((rho.min / floors[name].rho) * 100) / 100,
      checksum: rho.checksum,
    };
    console.error(name, JSON.stringify(out[name]));
  }
  process.stdout.write(JSON.stringify({ kernels: out }) + "\n");
}

await main();
