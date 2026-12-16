// COALESCE-lane scratch A/B: coalesce ON (workspace dist) vs OFF (dist-nocoal
// copy with the pass call removed). Interleaved same-process timing, byte
// counts, result identity, and IR instruction-shape counts.
//
// Usage: node lab/scratch/coalesce/ab.mjs [--passes N]
//
// Rebuilding the OFF side after `pnpm --filter @play-rho/compiler build`:
//   cp -r packages/compiler/dist lab/scratch/coalesce/dist-nocoal
// and replace the single line `coalesceTempLocals(ir);` in
// lab/scratch/coalesce/dist-nocoal/src/index.js with a comment (the call is
// unique; grep confirms one hit). The scratch was deliberately not left in
// the tree (two 7 MB dist copies).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadavg } from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../../", import.meta.url)); // repo root
const SCRATCH = fileURLToPath(new URL("./", import.meta.url));
const on = await import(join(REPO, "packages/compiler/dist/src/index.js"));
const off = await import(join(SCRATCH, "dist-nocoal/src/index.js"));

const PASSES = Number(process.argv.includes("--passes") ? process.argv[process.argv.indexOf("--passes") + 1] : 6);

// ---- probe corpus ----
const sources = [];
const addDir = (dir, prefix = "") => {
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isFile() && f.endsWith(".rho")) sources.push({ name: prefix + f.replace(/\.rho$/, ""), text: readFileSync(p, "utf8") });
  }
};
addDir(join(REPO, "probes/rho"), "rho/");
addDir(join(REPO, "probes/perf-attribution"), "pa/");
// The lab kernels (default sizes): the fir slope baseline and the two walls.
addDir(join(REPO, "lab/kernels"), "lab/");

// SIMD scratch: the fold shape the SIMD enumeration unlocks (operand copies
// feeding splat/extract/replace/binop-v128 in a loop). No import needed — the
// V128 methods are builtin surface, like the simd/ claimcheck probes.
sources.push({
  name: "simd-scratch",
  text: `fn main() -> i64 {
  let mut xs: Array[f32] = Array.new();
  let mut i = 0;
  while i < 200000 {
    xs.push((i % 97) as f32);
    i = i + 1;
  }
  let n = xs.len();
  let mut acc = 0.0f32;
  let mut rep = 0;
  while rep < 40 {
    let mut p = 0;
    while p < n - 4 {
      let s = xs.loadF32x4(p);
      let m = s.f32x4Mul(s);
      let a = m.f32x4Add(s);
      acc = acc + a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3);
      let one = 1.0f32.f32x4Splat();
      xs.storeF32x4Unchecked(p, a.f32x4Add(one));
      p = p + 4;
    }
    rep = rep + 1;
  }
  let mut k = (7).i32x4Splat();
  k = k.i32x4ReplaceLane(1, 9);
  let laneSum = k.i32x4ExtractLane(0) + k.i32x4ExtractLane(1);
  return (acc * 100.0) as i64 + (laneSum as i64);
}
`,
});

// ---- IR shape counting (local copy of the walk; no dist internals needed) ----
function irShape(ir) {
  const counts = {};
  const visit = (list) => {
    for (const instr of list) {
      counts[instr.k] = (counts[instr.k] ?? 0) + 1;
      if (instr.k === "if") { visit(instr.then); visit(instr.else); }
      else if (instr.k === "while") { visit(instr.condInstrs); visit(instr.body); }
      else if (instr.k === "blockScope") visit(instr.body);
    }
  };
  for (const fn of ir.funcs) visit(fn.body);
  return counts;
}

// ---- compile both, verify identity ----
const rows = [];
for (const s of sources) {
  const cOn = on.compile(s.text);
  const cOff = off.compile(s.text);
  if (!cOn.ok || !cOff.ok) {
    rows.push({ name: s.name, error: !cOn.ok ? "ON failed: " + cOn.diagnostics[0]?.message : "OFF failed: " + cOff.diagnostics[0]?.message });
    continue;
  }
  const iOn = await on.instantiateRho(cOn.wasm.slice());
  const iOff = await off.instantiateRho(cOff.wasm.slice());
  const vOn = iOn.exports.main();
  const vOff = iOff.exports.main();
  const liveOn = iOn.exports.__rho_live_objects();
  const liveOff = iOff.exports.__rho_live_objects();
  const shapeOn = irShape(cOn.ir);
  const shapeOff = irShape(cOff.ir);
  rows.push({
    name: s.name,
    bytesOn: cOn.wasm.length,
    bytesOff: cOff.wasm.length,
    identical: cOn.wasm.length === cOff.wasm.length && Buffer.compare(Buffer.from(cOn.wasm), Buffer.from(cOff.wasm)) === 0,
    sameResult: String(vOn) === String(vOff),
    vOn: String(vOn),
    liveOk: liveOn === 0 && liveOff === 0,
    llOn: shapeOn.loadLocal ?? 0,
    llOff: shapeOff.loadLocal ?? 0,
    simdOn: (shapeOn.simdSplat ?? 0) + (shapeOn.simdExtractLane ?? 0) + (shapeOn.simdReplaceLane ?? 0),
    simdOff: (shapeOff.simdSplat ?? 0) + (shapeOff.simdExtractLane ?? 0) + (shapeOff.simdReplaceLane ?? 0),
    iOn,
    iOff,
  });
}

console.log("| probe | bytes ON | bytes OFF | wasm identical | result identical | loadLocal ON/OFF | simd kinds ON/OFF |");
console.log("|---|---|---|---|---|---|---|");
let bad = 0;
for (const r of rows) {
  if (r.error) { console.log(`| ${r.name} | ERROR: ${r.error} | | | | | |`); bad++; continue; }
  if (!r.identical) bad++;
  if (!r.sameResult || !r.liveOk) bad++;
  console.log(`| ${r.name} | ${r.bytesOn} | ${r.bytesOff} | ${r.identical ? "yes" : "NO"} | ${r.sameResult && r.liveOk ? "yes" : "NO " + r.vOn} | ${r.llOn}/${r.llOff} | ${r.simdOn}/${r.simdOff} |`);
}

// ---- interleaved timing on the kernels where a difference may exist ----
console.log(`\nTiming (interleaved, ${PASSES} passes, min ms), load: ` + loadavg().map((x) => x.toFixed(2)).join(" / "));
const timed = rows.filter((r) => !r.error && (r.name === "simd-scratch" || r.name.startsWith("pa/") || r.name.startsWith("mb-") || r.name.startsWith("rho/") || r.name.startsWith("lab/")));
const time = new Map();
for (const r of timed) time.set(r.name, { on: Infinity, off: Infinity });
for (let pass = 0; pass < PASSES; pass++) {
  for (const r of timed) {
    for (const [tag, inst] of [["on", r.iOn], ["off", r.iOff]]) {
      const main = inst.exports.main;
      main(); // warm
      const t0 = performance.now();
      main();
      const ms = performance.now() - t0;
      if (ms < time.get(r.name)[tag]) time.get(r.name)[tag] = ms;
    }
  }
}
console.log("| probe | ms OFF (no coalesce) | ms ON | delta |");
console.log("|---|---|---|---|");
for (const r of timed) {
  const t = time.get(r.name);
  console.log(`| ${r.name} | ${t.off.toFixed(2)} | ${t.on.toFixed(2)} | ${((t.on / t.off - 1) * 100).toFixed(1)}% |`);
}

// The attribution's taps=8 vs taps=32 slope, ON and OFF (lab fir kernel,
// N_SAMPLES 2097152, same formula as probes/perf-attribution.mjs).
const N_SAMPLES = 2097152;
const TAPS = 32;
const fir = rows.find((r) => r.name === "lab/fir");
const firT8 = rows.find((r) => r.name === "pa/fir-t8");
if (fir && firT8 && !fir.error && !firT8.error) {
  const tFir = time.get("lab/fir");
  const tT8 = time.get("pa/fir-t8");
  for (const [tag, label] of [["off", "OFF"], ["on", "ON"]]) {
    const slope = ((tFir[tag] - tT8[tag]) / (N_SAMPLES * (TAPS - 8))) * 1e6;
    console.log(`fir tap slope ${label}: ${slope.toFixed(4)} ns/tap`);
  }
}
process.exit(bad === 0 ? 0 : 1);
