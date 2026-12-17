// Engines lane: per-engine WebAssembly feature answers.
// Each probe is a MINIMAL module using exactly the feature under test;
// WebAssembly.validate answers "does this engine's validator accept it".
// The simd probe is the verbatim host.ts simdSupported() bytes; the other
// five were assembled by wat2wasm 1.0.39 from one-instruction modules
// (bulk.wat, multimem.wat, threads.wat, reftypes.wat, tailcall.wat — the
// .wat sources live beside this file's generator in the scratch dir).
//
// Usage: node feature-probe.mjs <dir-with-probe-wasms>

import { readFileSync } from "node:fs";

const simdBytes = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7b, 0x7b, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x61, 0x00, 0x00,
  0x0a, 0x0b, 0x01, 0x09, 0x00,
  0x20, 0x00, 0x20, 0x01, 0xfd, 0xe4, 0x01, 0x0b,
]);

const dir = process.argv[2] ?? ".";
const probes = {
  simd: simdBytes,
  "bulk-memory": readFileSync(`${dir}/bulk.wasm`),
  "multi-memory": readFileSync(`${dir}/multimem.wasm`),
  threads: readFileSync(`${dir}/threads.wasm`),
  "reference-types": readFileSync(`${dir}/reftypes.wasm`),
  "tail-calls": readFileSync(`${dir}/tailcall.wasm`),
};

const label = `${process.execPath.split("/").pop()} ${process.version}` +
  (process.isBun ? ` (bun ${process.versions.bun ?? ""})` : process.versions.jsc ? " (jsc)" : "");
console.log(`engine: ${label}`);
for (const [name, bytes] of Object.entries(probes)) {
  let answer;
  try {
    answer = WebAssembly.validate(bytes);
  } catch (e) {
    answer = `THREW ${e.name}: ${e.message}`;
  }
  console.log(`${name}: ${answer}`);
}
