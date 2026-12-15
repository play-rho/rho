// PERF7 A/B wall harness: time the SAME kernel source compiled by two
// compiler builds (old state vs lane state) in ONE process, interleaved,
// per lab/notes/wall-measurement-recipe.md. 3 warm-ups each, then
// alternating best-of-5 (A,B,A,B,...) so machine drift hits both sides.
// Refuses to record timed numbers if the 1-minute load average >= 1.5.
// stdout from the WASI shim arrives asynchronously, so checksums are
// verified after a flush wait, not synchronously per call.
//
// Usage: node abwall.mjs <kernel.rho> <old-dist-dir> [new-dist-dir] [rounds]
//   <old-dist-dir> points at a built packages/compiler (contains dist/src/index.js)
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import os from "node:os";

const kernelFile = process.argv[2];
const oldDir = process.argv[3];
const newDir = process.argv[4] ?? new URL("../../../packages/compiler/", import.meta.url).pathname;
const rounds = Number(process.argv[5] ?? 5);

const oldCompiler = await import(oldDir.replace(/\/?$/, "/") + "dist/src/index.js");
const newCompiler = await import(newDir.replace(/\/?$/, "/") + "dist/src/index.js");

const src = readFileSync(kernelFile, "utf8");

async function makeInstance(compiler) {
  const r = compiler.compile(src);
  if (!r.ok) throw new Error("compile fail: " + r.diagnostics[0]?.message);
  const captured = { text: "" };
  const inst = await compiler.instantiateRho(r.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  return { wasm: r.wasm, inst, captured };
}

const flush = () => new Promise((r) => setTimeout(r, 25));
const checksumOf = (c) => /^checksum (-?\d+)\n$/.exec(c.text)?.[1];

const A = await makeInstance(oldCompiler);
const B = await makeInstance(newCompiler);
const call = (side) => {
  side.captured.text = "";
  const ret = side.inst.exports.main();
  if (ret !== 0) throw new Error("main returned " + ret);
};
call(A);
call(B);
await flush();
const sumA = checksumOf(A.captured);
const sumB = checksumOf(B.captured);
if (!sumA || !sumB) throw new Error("no checksum line: A=" + JSON.stringify(A.captured.text) + " B=" + JSON.stringify(B.captured.text));
if (sumA !== sumB) throw new Error(`checksum mismatch old=${sumA} new=${sumB}`);
console.log(`checksum ${sumA} (both sides agree)`);
console.log(`wasm bytes: old=${A.wasm.length} new=${B.wasm.length}`);

const load = () => os.loadavg()[0];
const guard = (where) => {
  const l = load();
  if (l >= 1.5) throw new Error(`LOAD ${l.toFixed(2)} >= 1.5 at ${where} — quiet window lost, results void`);
  return l;
};
guard("start");

for (let i = 0; i < 3; i++) { call(A); call(B); }

const timesA = [], timesB = [];
let worstLoad = 0;
for (let i = 0; i < rounds; i++) {
  let t0 = performance.now();
  worstLoad = Math.max(worstLoad, guard(`A run ${i}`));
  call(A);
  timesA.push(performance.now() - t0);
  t0 = performance.now();
  worstLoad = Math.max(worstLoad, guard(`B run ${i}`));
  call(B);
  timesB.push(performance.now() - t0);
}
await flush();
if (checksumOf(A.captured) !== sumA || checksumOf(B.captured) !== sumB) {
  throw new Error("final checksum mismatch");
}
const best = (xs) => Math.min(...xs);
const fmt = (xs) => xs.map((x) => x.toFixed(1)).join(" ");
console.log(`old runs: ${fmt(timesA)}  best ${best(timesA).toFixed(2)} ms`);
console.log(`new runs: ${fmt(timesB)}  best ${best(timesB).toFixed(2)} ms`);
console.log(`new/old best ratio: ${(best(timesB) / best(timesA)).toFixed(4)}  (worst load ${worstLoad.toFixed(2)})`);
