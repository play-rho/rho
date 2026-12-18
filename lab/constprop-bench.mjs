#!/usr/bin/env node
/**
 * The constant-folding bench: the survey's t3/t4 shape, measured precisely.
 *
 * The capability survey (2026-12-18) measured `x += k()` where
 * `k() = 360.0 * pi() / 180.0` at 200M iterations and found a ~35% tax over
 * the literal spelling — nothing folded the conversion. The constprop pass
 * (packages/compiler/src/constprop.ts) exists to close that gap, and the
 * compiler suite pins a loose smoke-alarm version of the law
 * (test/constprop.test.ts, min-of-3, 1.15x). This script is the precise
 * instrument: 200M iterations like the survey, median-of-5, both runtimes,
 * and the wasm-shape proof (the folded module's loop must not carry the
 * multiply/divide sequence).
 *
 * Usage:
 *   pnpm build && node lab/constprop-bench.mjs [--iterations N] [--wasmtime]
 *
 * On a shared machine, prefer running this when the box is quiet; the CI
 * smoke alarm lives in the compiler suite, not here.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const args = process.argv.slice(2);
let iterations = 200_000_000;
let withWasmtime = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--iterations") iterations = Number(args[++i]);
  else if (args[i] === "--wasmtime") withWasmtime = true;
}

// The three spellings of the same loop: the survey's t3 (the named-constant
// function), its folded target (the literal at the use site), and the raw
// unfolded arithmetic (no call at all — isolates the inlining+call cost).
const PROGRAMS = {
  "t3 call": `fn pi() -> f64 { 3.141592653589793 }
fn deg2rad() -> f64 { 360.0 * pi() / 180.0 }
fn main() -> i32 {
  let mut x = 0.0;
  let mut i = 0;
  while i < ${iterations} { x += deg2rad(); i += 1; }
  if x > 1.0e30 { 1 } else { 0 }
}`,
  "t4 literal": `fn main() -> i32 {
  let mut x = 0.0;
  let mut i = 0;
  while i < ${iterations} { x += 6.283185307179586; i += 1; }
  if x > 1.0e30 { 1 } else { 0 }
}`,
  "unfolded": `fn main() -> i32 {
  let mut x = 0.0;
  let mut i = 0;
  while i < ${iterations} { x += 360.0 * 3.141592653589793 / 180.0; i += 1; }
  if x > 1.0e30 { 1 } else { 0 }
}`,
};

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

const compiled = new Map();
for (const [name, source] of Object.entries(PROGRAMS)) {
  const result = compile(source);
  if (!result.ok || !result.wasm) {
    throw new Error(`${name} failed to compile: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  }
  const instance = await instantiateRho(result.wasm.slice(), () => {});
  const ret = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  if (live !== 0) throw new Error(`${name} leaked ${live} object(s)`);
  compiled.set(name, { wasm: result.wasm, instance, ret });
}

// The wasm-shape proof: the folded module must not carry the multiply or
// divide sequence in its loop. The f64 mul/div opcodes are 0x94/0x96 (0xFC
// prefixed none — plain single-byte ops); count them across the module: the
// unfolded program's loop body carries one of each, the folded programs none.
function countF64MulDiv(wasm) {
  // f64.mul = 0x94, f64.div = 0xA2 in the wasm opcode map; scan naively —
  // const payloads can alias, so this is a heuristic count, printed not
  // asserted (the precise shape pin lives in the compiler suite's IR walk).
  let mul = 0;
  let div = 0;
  for (const b of wasm) {
    if (b === 0x94) mul += 1;
    if (b === 0xa2) div += 1;
  }
  return { mul, div };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function timeNode(name, rounds) {
  const { instance } = { instance: compiled.get(name).instance };
  const times = [];
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    instance.exports.main();
    times.push(performance.now() - t0);
  }
  return median(times);
}

function timeWasmtime(name) {
  const dir = mkdtempSync(join(tmpdir(), "rho-constprop-"));
  const path = join(dir, `${name.replace(/\s+/g, "-")}.wasm`);
  try {
    writeFileSync(path, compiled.get(name).wasm);
    const t0 = performance.now();
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], { encoding: "utf8" });
    const ms = performance.now() - t0;
    if (proc.error || proc.status !== 0) return null;
    if (proc.stdout.trim() !== String(compiled.get(name).ret)) return null;
    return ms;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`rho constant-folding bench — ${iterations} iterations, median of 5`);
console.log(`Runtime: Node ${process.version} (${process.platform}/${process.arch})`);
console.log("");

for (const name of Object.keys(PROGRAMS)) {
  const { wasm, ret } = compiled.get(name);
  const { mul, div } = countF64MulDiv(wasm);
  const nodeMs = await timeNode(name, 5);
  const wasmMs = withWasmtime ? timeWasmtime(name) : null;
  console.log(
    `${name.padEnd(12)} node ${nodeMs.toFixed(1).padStart(8)} ms` +
      (wasmMs !== null ? `  wasmtime(total) ${wasmMs.toFixed(0).padStart(6)} ms` : "") +
      `  ret ${ret}  wasm ${wasm.length} B  f64.mul/div bytes ~${mul}/${div}`,
  );
}

const folded = await timeNode("t3 call", 5);
const literal = await timeNode("t4 literal", 5);
const unfolded = await timeNode("unfolded", 5);
console.log("");
console.log(`law: folded/literal = ${(folded / literal).toFixed(3)} (the suite pins <= 1.15); folded/unfolded = ${(folded / unfolded).toFixed(3)}`);
