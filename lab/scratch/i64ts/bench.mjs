/**
 * The i64<->TS boundary microbenchmark (lane-i64ts, 2026-12-17).
 *
 * Runs under node (V8) and bun (JSC): `node bench.mjs [distDir]` /
 * `bun bench.mjs [distDir]`. The module under measurement is the built
 * `bignums` library (rho build --lib): the same code shape twice, i32 and
 * i64, so every A/B isolates the integer width at the boundary.
 *
 * Method: interleaved alternating batches (A,B,A,B,...), first W batches
 * discarded as warmup, the REST report their per-op time and the MEDIAN
 * batch wins. Interleaving is the contention defense: this machine ran at
 * load 6-8 with parallel lanes compiling, so absolute numbers are
 * PROVISIONAL; only ratios measured inside the same process, on the same
 * interleaving, are compared across engines.
 *
 * Parts:
 *   A. The bare conversion ops (no wasm): Number(bigint), BigInt(number),
 *      the guarded recipe, and the typed-array bulk paths.
 *   B. The real boundary through the built module: glue calls and raw
 *      exports, i32 vs i64, scalars and arrays.
 */

import { performance } from "node:perf_hooks";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = process.argv[2] ?? join(HERE, "dist");

// --- the batch harness -----------------------------------------------------

const BATCHES = 40;
const WARMUP = 8;

/** One timed batch: returns ns/op. Consumes the result so no op dies. */
function timeBatch(fn, iters) {
  const t0 = performance.now();
  let sink = 0;
  for (let i = 0; i < iters; i++) sink = fn(i);
  const t1 = performance.now();
  if (sink === -1) console.log(""); // never true; defeats DCE of the loop
  return ((t1 - t0) * 1e6) / iters;
}

/**
 * Interleave `pairs` of ops BATCHES times each, warm up first, report the
 * median batch per op and the A/B ratio. `pairs` is [["label", fn, iters]].
 */
function interleave(pairs) {
  // The real run: one pass per batch, all ops in order — every op sees the
  // same contention weather in every round.
  const runs = pairs.map(([label, fn, iters]) => ({ label, fn, iters, samples: [] }));
  for (let b = 0; b < BATCHES + WARMUP; b++) {
    for (const r of runs) r.samples.push(timeBatch(r.fn, r.iters));
  }
  for (const r of runs) {
    r.samples = r.samples.slice(WARMUP).sort((a, b) => a - b);
    r.median = r.samples[Math.floor(r.samples.length / 2)];
    r.min = r.samples[0];
  }
  return runs;
}

function report(rows) {
  for (const r of rows) {
    console.log(
      `  ${r.label.padEnd(46)} ${r.median.toFixed(1).padStart(10)} ns/op   (min ${r.min.toFixed(1)})`,
    );
  }
}

function ratio(rows, a, b) {
  const ra = rows.find((r) => r.label === a);
  const rb = rows.find((r) => r.label === b);
  return `  ratio ${a} / ${b} = ${(ra.median / rb.median).toFixed(2)}x`;
}

// --- Part A: the bare conversions ------------------------------------------

const N = 1234567890;
const B = 1234567890123n;
const ITERS_A = 200_000;

console.log(`\n[part A] bare conversion ops — ${BATCHES} batches x ${ITERS_A} iters, median`);

const aRows = interleave([
  ["number add (baseline)", () => N + 1, ITERS_A],
  ["bigint add (baseline)", () => B + 1n, ITERS_A],
  ["Number(bigint)", () => Number(B), ITERS_A],
  ["BigInt(number)", () => BigInt(N), ITERS_A],
  [
    "guarded recipe n -> bigint",
    (i) => (typeof i === "bigint" ? i : BigInt(i)),
    ITERS_A,
  ],
  [
    "guarded recipe bigint -> number",
    (i) => (typeof i === "number" ? i : Number(i)),
    ITERS_A,
  ],
]);
report(aRows);
console.log(ratio(aRows, "Number(bigint)", "number add (baseline)"));
console.log(ratio(aRows, "BigInt(number)", "number add (baseline)"));

// Bulk: what a 1000-element Array[i64] param costs in each shape, and what a
// BigInt64Array result costs to read back as numbers.
const LEN = 1000;
const numberArr = Array.from({ length: LEN }, (_, i) => i + 1);
const bigintArr = Array.from({ length: LEN }, (_, i) => BigInt(i + 1));
const i32a = new Int32Array(numberArr);
const i64a = new BigInt64Array(bigintArr);

console.log(`\n[part A] bulk element ops — ${LEN} elements per op, ${BATCHES} batches x 2_000 iters, median`);

const ITERS_BULK = 2_000;
const bulkRows = interleave([
  ["Int32Array.set(number[])", () => new Int32Array(LEN).set(numberArr), ITERS_BULK],
  ["BigInt64Array.set(bigint[])", () => new BigInt64Array(LEN).set(bigintArr), ITERS_BULK],
  [
    "elem loop BigInt(number[]) -> i64 view",
    () => {
      const v = new BigInt64Array(LEN);
      for (let j = 0; j < LEN; j++) v[j] = BigInt(numberArr[j]);
      return v;
    },
    ITERS_BULK,
  ],
  [
    "read BigInt64Array -> Number sum",
    () => {
      let s = 0;
      for (let j = 0; j < LEN; j++) s += Number(i64a[j]);
      return s;
    },
    ITERS_BULK,
  ],
  [
    "read Int32Array -> number sum",
    () => {
      let s = 0;
      for (let j = 0; j < LEN; j++) s += i32a[j];
      return s;
    },
    ITERS_BULK,
  ],
  [
    "read BigInt64Array -> bigint sum",
    () => {
      let s = 0n;
      for (let j = 0; j < LEN; j++) s += i64a[j];
      return s;
    },
    ITERS_BULK,
  ],
]);
report(bulkRows);
for (const row of bulkRows) console.log(`    (${row.label}: per element ${((row.median * 1e3) / LEN).toFixed(2)} ns)`);
console.log(
  ratio(bulkRows, "BigInt64Array.set(bigint[])", "Int32Array.set(number[])"),
);
console.log(ratio(bulkRows, "read BigInt64Array -> Number sum", "read Int32Array -> number sum"));

// --- Part B: the real boundary ----------------------------------------------

const mod = await import(pathToFileURL(join(DIST, "bignums.js")).href);
const lib = await mod.default();
const wasmBytes = await readFile(join(DIST, "bignums.wasm"));
const { instance } = await WebAssembly.instantiate(wasmBytes, {});
const raw = instance.exports;

// The glue validates and converts nothing for an i64 scalar: the JS wasm
// integration hands the call BigInt natively. The raw path skips validation.
const ITERS_CALL = 50_000;

console.log(`\n[part B] boundary calls — ${BATCHES} batches x ${ITERS_CALL} iters, median`);

const callRows = interleave([
  ["glue add32(number, number)", () => lib.add32(1, 2), ITERS_CALL],
  ["glue add64(bigint, bigint)", () => lib.add64(1n, 2n), ITERS_CALL],
  ["raw add32(number, number)", () => raw.add32(1, 2), ITERS_CALL],
  ["raw add64(bigint, bigint)", () => raw.add64(1n, 2n), ITERS_CALL],
  ["glue add64(Number->BigInt per call)", () => lib.add64(BigInt(1), BigInt(2)), ITERS_CALL],
  ["raw add64(Number->BigInt per call)", () => raw.add64(BigInt(1), BigInt(2)), ITERS_CALL],
]);
report(callRows);
console.log(ratio(callRows, "glue add64(bigint, bigint)", "glue add32(number, number)"));
console.log(ratio(callRows, "raw add64(bigint, bigint)", "raw add32(number, number)"));
console.log(ratio(callRows, "glue add64(bigint, bigint)", "raw add64(bigint, bigint)"));

// The bulk boundary: an Array[i64] param as BigInt64Array vs Array[i32] as
// Int32Array, and the plain-array shapes the d.ts unions also accept.
const i32Buf = new Int32Array(LEN).map((_, i) => i + 1);
const i64Buf = new BigInt64Array(LEN).map((_, i) => BigInt(i + 1));

console.log(`\n[part B] boundary arrays (${LEN} elements) — ${BATCHES} batches x 1_000 iters, median`);

const IT_CALLS = 1_000;
const arrRows = interleave([
  ["glue sum32(Int32Array)", () => lib.sum32(i32Buf), IT_CALLS],
  ["glue sum64(BigInt64Array)", () => lib.sum64(i64Buf), IT_CALLS],
  ["glue sum32(number[] plain)", () => lib.sum32(numberArr), IT_CALLS],
  ["glue sum64(bigint[] plain)", () => lib.sum64(bigintArr), IT_CALLS],
  ["raw sum32(Int32Array)", () => raw.sum32(copyIn(raw, i32Buf)), IT_CALLS],
]);
report(arrRows);
console.log(ratio(arrRows, "glue sum64(BigInt64Array)", "glue sum32(Int32Array)"));
console.log(ratio(arrRows, "glue sum64(bigint[] plain)", "glue sum32(number[] plain)"));

// raw array calls need the raw alloc protocol; skip that (the glue path is
// the consumer story) — drop the raw row if the protocol is not worth it
// here. The raw scalar rows already carry the crossing cost comparison.

// sanity: the modules answered, the heaps are clean. add64 wraps mod 2^64 —
// the exactness demo: a number API would round 2^63 to 9223372036854776000
// and never show the wrap.
const add64ok = lib.add64(2n ** 62n, 2n ** 62n) === -(2n ** 63n);
const sum64ok = lib.sum64(i64Buf) === 500500n;
const sum32ok = lib.sum32(i32Buf) === 500500;
console.log(`\nsanity: add64(2^62, 2^62) wraps to -2^63: ${add64ok} · sum64 == 500500n: ${sum64ok} · sum32 == 500500: ${sum32ok}`);
console.log(`live objects: ${lib.liveObjects()}`);
console.log(`engine: ${process.execPath ?? "bun"} ${process.version ?? ""} (${typeof Bun !== "undefined" ? `bun ${Bun.version}` : "node"})`);

/** Copy a typed array into module memory through the raw alloc protocol. */
function copyIn(raw, arr) {
  const len = arr.length;
  const obj = raw.rho_abi_alloc(len, 9); // 9 = the array-i32 kind code
  const view = new DataView(raw.memory.buffer);
  const data = view.getUint32(obj + 20, true);
  new Int32Array(raw.memory.buffer, data, len).set(arr);
  return obj;
}
