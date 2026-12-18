#!/usr/bin/env node
/**
 * Performance-attribution probe: measures the fir/luma kernel split into its
 * inner-loop pieces so the rho/Rust gap can be attributed to specific costs.
 *
 * Rho side: compiles lab/kernels/{fir,luma}.rho plus the scratch probes in
 * lab/probes-archive/perf-attribution/*.rho (tap-count slope, dependency-chain floors,
 * fill/reduce splits, and source-level mutation experiments). Every probe
 * that must preserve semantics states its expected golden checksum here and
 * the run fails loudly on drift.
 *
 * Rust side: builds lab/probes-archive/perf-attribution/rust-probe (a std-only crate with
 * the same loop shapes; the LCG chain in its fill probe advances 4 steps per
 * iteration, mirroring what LLVM does to lab/rust). Set RHO_RUST_PROBE_WASM to
 * a prebuilt module path to skip the build; without cargo the Rust section is
 * skipped.
 *
 * All timings are 3 warm-ups, best of 5 wall-clock, same as lab/run.mjs. Run
 * on a quiet machine (load < 4). Results print to stdout; lab/results/
 * perf-attribution.json records the interpretation from the 2026-12-14 run.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const PROBE_DIR = fileURLToPath(new URL("./perf-attribution/", import.meta.url));
const require = createRequire(import.meta.url);
const { compile, instantiateRho } = require(`${REPO}packages/compiler/dist/src/index.js`);

const N_SAMPLES = 2097152;
const TAPS = 32;
const FIR_WIDTH = 1920;
const FIR_HEIGHT = 1080;
const LUMA_FRAMES = 20;
const LUMA_LEN = FIR_WIDTH * FIR_HEIGHT * 4;

// Golden checksums (default sizes) from lab/results/baseline.json.
const GOLDENS = {
  fir: "4483884111405158",
  luma: "5266964821",
};

function bestOf(fn, warmups = 3, runs = 5) {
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

const round = (x, digits = 3) => Math.round(x * 10 ** digits) / 10 ** digits;

let captured = "";
async function runRho(label, path, expect) {
  const result = compile(readFileSync(path, "utf8"));
  if (!result.ok) {
    console.error(`${label}: compile failed`, result.diagnostics);
    process.exit(1);
  }
  captured = "";
  const instance = await instantiateRho(result.wasm, (chunk) => {
    captured += chunk;
  });
  const ms = bestOf(() => instance.exports.main());
  const match = /checksum (-?\d+)/.exec(captured);
  const checksum = match ? match[1] : null;
  if (expect !== undefined && checksum !== expect) {
    throw new Error(`${label}: checksum ${checksum} != expected ${expect}`);
  }
  console.log(`${label}: ${ms.toFixed(2)} ms  checksum=${checksum}  bytes=${result.wasm.length}`);
  return { ms: round(ms), checksum, bytes: result.wasm.length };
}

async function main() {
  if (os.loadavg()[0] >= 4) {
    throw new Error("machine load >= 4; re-run on a quiet machine");
  }

  console.log("== rho kernel + probes ==");
  const r = {};
  r.rho_fir = await runRho("rho fir (lab kernel)", `${REPO}lab/kernels/fir.rho`, GOLDENS.fir);
  r.rho_fir_t8 = await runRho("rho fir taps=8 (slope probe)", `${PROBE_DIR}fir-t8.rho`);
  r.rho_fir_chain = await runRho("rho fir pure serial fadd chain", `${PROBE_DIR}fir-chain.rho`);
  r.rho_fir_chain_load = await runRho("rho fir load-fed chain", `${PROBE_DIR}fir-chain-load.rho`);
  r.rho_fir_unroll2 = await runRho(
    "rho fir tap loop unrolled 2x (experiment)",
    `${PROBE_DIR}fir-unroll2.rho`,
    GOLDENS.fir,
  );
  r.rho_fir_reorder = await runRho("rho fir taps reordered (experiment)", `${PROBE_DIR}fir-reorder.rho`);
  r.rho_luma = await runRho("rho luma (lab kernel)", `${REPO}lab/kernels/luma.rho`, GOLDENS.luma);
  r.rho_luma_fill_only = await runRho("rho luma fill loop only", `${PROBE_DIR}luma-fill-only.rho`);
  r.rho_luma_reduce_only = await runRho("rho luma reduce loop only", `${PROBE_DIR}luma-reduce-only.rho`);
  r.rho_luma_lcg4 = await runRho(
    "rho luma LCG advanced 4 steps/iter (experiment)",
    `${PROBE_DIR}luma-lcg4.rho`,
    GOLDENS.luma,
  );

  // --- Rust side (optional; needs cargo --offline once) ---
  let rustExports = null;
  const wasmOverride = process.env.RHO_RUST_PROBE_WASM;
  const probeWasm = `${PROBE_DIR}rust-probe/target/wasm32-unknown-unknown/release/chain_probe.wasm`;
  const labWasm = `${REPO}lab/rust/target/wasm32-unknown-unknown/release/lab_kernels.wasm`;
  if (wasmOverride ?? existsSync(probeWasm)) {
    if (!existsSync(labWasm)) {
      console.error("lab rust module missing; run `node lab/run.mjs` once to build it");
      process.exit(1);
    }
    if (!wasmOverride && !existsSync(probeWasm)) {
      const build = spawnSync(
        "cargo",
        ["build", "--release", "--offline", "--target", "wasm32-unknown-unknown"],
        { cwd: `${PROBE_DIR}rust-probe`, encoding: "utf8" },
      );
      if (build.error || build.status !== 0) {
        console.error(`cargo build failed: ${build.stderr?.trim()}`);
        process.exit(1);
      }
    }
    const probeBytes = readFileSync(wasmOverride ?? probeWasm);
    rustExports = (await WebAssembly.instantiate(probeBytes, {})).instance.exports;
    const labExports = (await WebAssembly.instantiate(readFileSync(labWasm), {})).instance.exports;
    // Golden check on the lab module itself.
    const firCk = labExports.fir_checksum(N_SAMPLES).toString();
    if (firCk !== GOLDENS.fir) throw new Error(`rust fir checksum ${firCk} != ${GOLDENS.fir}`);

    console.log("\n== rust kernel + probes ==");
    r.rust_fir = { ms: round(bestOf(() => labExports.fir_checksum(N_SAMPLES))) };
    console.log(`rust fir (lab kernel): ${r.rust_fir.ms} ms`);
    r.rust_fir_t8 = { ms: round(bestOf(() => rustExports.fir_taps(N_SAMPLES, 8))) };
    r.rust_fir_t32 = { ms: round(bestOf(() => rustExports.fir_taps(N_SAMPLES, TAPS))) };
    r.rust_fir_t64 = { ms: round(bestOf(() => rustExports.fir_taps(N_SAMPLES, 64))) };
    console.log(`rust fir taps 8/32/64: ${r.rust_fir_t8.ms} / ${r.rust_fir_t32.ms} / ${r.rust_fir_t64.ms} ms`);
    r.rust_chain_floor = { ms: round(bestOf(() => rustExports.chain_floor(N_SAMPLES, TAPS, 0.0078125))) };
    r.rust_chain_load = { ms: round(bestOf(() => rustExports.chain_load(N_SAMPLES, TAPS))) };
    console.log(`rust chain floor (reg-fed) ${r.rust_chain_floor.ms} ms; load-fed ${r.rust_chain_load.ms} ms`);
    r.rust_luma = { ms: round(bestOf(() => labExports.luma_checksum(FIR_WIDTH, FIR_HEIGHT, LUMA_FRAMES))) };
    r.rust_luma_fill = { ms: round(bestOf(() => rustExports.luma_fill_only(LUMA_LEN, LUMA_FRAMES))) };
    r.rust_luma_reduce = { ms: round(bestOf(() => rustExports.luma_reduce_only(FIR_WIDTH, FIR_HEIGHT, LUMA_FRAMES))) };
    console.log(`rust luma whole ${r.rust_luma.ms} ms; fill ${r.rust_luma_fill.ms} ms; reduce ${r.rust_luma_reduce.ms} ms`);
  } else {
    console.log("\n== rust probes skipped (no cargo-built probe module) ==");
  }

  // --- Derived per-unit costs (ns per tap / per add / per byte / per pixel) ---
  const firTaps = N_SAMPLES * TAPS;
  const derived = {
    fir_rho_per_tap_ns: round(((r.rho_fir.ms - r.rho_fir_t8.ms) / (N_SAMPLES * (TAPS - 8))) * 1e6, 4),
    fir_rho_fill_ms: round(r.rho_fir_t8.ms - (8 * (r.rho_fir.ms - r.rho_fir_t8.ms)) / (TAPS - 8), 2),
    chain_rho_reg_fed_ns_per_add: round((r.rho_fir_chain.ms / firTaps) * 1e6, 4),
    chain_rho_load_fed_ns_per_add: round((r.rho_fir_chain_load.ms / firTaps) * 1e6, 4),
  };
  if (rustExports) {
    derived.fir_rust_per_tap_ns = round(((r.rust_fir_t32.ms - r.rust_fir_t8.ms) / (N_SAMPLES * 24)) * 1e6, 4);
    derived.chain_rust_reg_fed_ns_per_add = round((r.rust_chain_floor.ms / firTaps) * 1e6, 4);
    derived.chain_rust_load_fed_ns_per_add = round((r.rust_chain_load.ms / firTaps) * 1e6, 4);
    derived.luma_rust_fill_ns_per_byte = round((r.rust_luma_fill.ms / (LUMA_LEN * LUMA_FRAMES)) * 1e6, 4);
    derived.luma_rust_reduce_ns_per_pixel = round((r.rust_luma_reduce.ms / ((FIR_WIDTH * FIR_HEIGHT * LUMA_FRAMES))) * 1e6, 4);
  }
  console.log("\n== derived per-unit costs ==");
  for (const [k, v] of Object.entries(derived)) console.log(`${k}: ${v}`);
}

await main();
