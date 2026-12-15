// SIMD lane A/B: a 32-tap FIR twin family through the real pipeline, same
// process, same machine. One scalar kernel (the lab's fir.rho shape: one f32
// multiply-add per tap, taps ascending, samples descending) and two SIMD
// kernels that differ only in spelling:
//
//   simd-std       the std/simd wrappers (`simd::f32x4Mul`, `simd::loadF32x4`)
//                  — the surface users write; every window load keeps its
//                  width check unless the range analysis elides it.
//   simd-unchecked the same kernel with the collections' `*Unchecked` window
//                  methods — the documented escape hatch for stride-4 (here
//                  group-of-4) loops the analysis cannot prove safe.
//
// The SIMD shape per output: a v128 accumulator; per group of 4 taps, two
// window loads, one f32x4 mul, one f32x4 add; ONE horizontal extract-sum per
// output. The scalar twin times both spellings (checked `get` / `getUnchecked`)
// so the SIMD win is not confused with the bounds-check cost.
//
// THE CHECKSUM LAW. Every kernel sums the raw f32 bit patterns of its outputs
// (the lab fir checksum: `acc.toBits()` widened to u32 in an i64). The SIMD
// per-output accumulation is REASSOCIATED (four lanes in parallel, then a
// 3-add horizontal tree), so its outputs are NOT bit-identical to the scalar
// kernel's — the documented determinism note of the V128 surface, not a bug.
// The scalar variants must agree bit for bit (and with the lab's own JS
// reference, which this script cross-checks before timing); the SIMD variants
// carry their own checksum, computed below by a JS oracle that replays the
// exact lane-parallel order with Math.fround at every f32 step.
//
// Method: identical to lab/run.mjs — compile once, instantiate once, 3
// warm-up calls, best of 5 wall-clock (performance.now) `main()` calls on the
// same instance, checksum line asserted identical on every run, heap checked
// leak-free afterwards. Inputs come from the shared 32-bit LCG exactly as in
// lab/kernels/fir.rho.
//
// Usage: node lab/scratch/simd/ab.mjs [nSamples]
// PROVISIONAL numbers: six measurement lanes share this machine, so the load
// average at measurement time is printed with the results.
import { compile, compileProject, instantiateRho, simdSupported } from "../../../packages/compiler/dist/src/index.js";
import { readFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { checksum as firJsReference } from "../../kernels/fir.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const TAPS = 32;
const N_SAMPLES = Number(process.argv[2] ?? 1 << 19); // 512 Ki samples
const TOTAL = N_SAMPLES + TAPS - 1;
const WARMUPS = 3;
const RUNS = 5;

// ---------------------------------------------------------------- LCG ---
function lcgInputs() {
  const xs = new Float32Array(TOTAL);
  let state = 123456789 | 0;
  for (let i = 0; i < TOTAL; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    xs[i] = Math.fround(Math.fround(u * Math.fround(1.0 / 8388608.0)) - 1.0);
  }
  const cs = new Float32Array(TAPS);
  let cstate = 987654321 | 0;
  for (let k = 0; k < TAPS; k++) {
    cstate = (Math.imul(cstate, 1664525) + 1013904223) | 0;
    const n = (cstate >> 12) & 1048575;
    cs[k] = Math.fround(Math.fround(n - 524288) * Math.fround(1.0 / 524288.0));
  }
  return { xs, cs };
}

const fr = Math.fround;
const BIT_VIEW = new DataView(new ArrayBuffer(4));
function f32BitsU(x) {
  BIT_VIEW.setFloat32(0, x);
  return BIT_VIEW.getUint32(0);
}

// ------------------------------------------------------------ oracles ---
/** Scalar order: acc = fround(acc + fround(cs[k] * xs[idx - k])), k ascending. */
function scalarChecksum(xs, cs) {
  let sum = 0;
  for (let idx = TAPS - 1; idx < TOTAL; idx++) {
    let acc = 0;
    for (let k = 0; k < TAPS; k++) {
      acc = fr(acc + fr(cs[k] * xs[idx - k]));
    }
    sum += f32BitsU(acc);
  }
  return sum;
}

/**
 * SIMD order per output: lane j accumulates fround(lane + fround(prod)) over
 * groups g ascending (coefficients reversed so group g pairs with the
 * ascending sample window idx-taps+1+4g .. idx-taps+4+4g), then the
 * horizontal tree (l0+l1)+(l2+l3) with one fround per add.
 */
function simdChecksum(xs, cs) {
  const rev = new Float32Array(TAPS);
  for (let k = 0; k < TAPS; k++) rev[k] = cs[TAPS - 1 - k];
  let sum = 0;
  for (let idx = TAPS - 1; idx < TOTAL; idx++) {
    let l0 = 0, l1 = 0, l2 = 0, l3 = 0;
    for (let g = 0; g < TAPS / 4; g++) {
      const base = idx - TAPS + 1 + g * 4;
      l0 = fr(l0 + fr(rev[g * 4 + 0] * xs[base + 0]));
      l1 = fr(l1 + fr(rev[g * 4 + 1] * xs[base + 1]));
      l2 = fr(l2 + fr(rev[g * 4 + 2] * xs[base + 2]));
      l3 = fr(l3 + fr(rev[g * 4 + 3] * xs[base + 3]));
    }
    sum += f32BitsU(fr(fr(l0 + l1) + fr(l2 + l3)));
  }
  return sum;
}

// ------------------------------------------------------------- rho ------
// Shared prologue: the exact LCG inputs of lab/kernels/fir.rho into
// Array[f32] locals (both kernels' checksum function builds them itself).
function rhoPrologue() {
  return `  let taps = 32;
  let total = n_samples + taps - 1;
  let one: f32 = 1.0;
  let sample_scale: f32 = one / 8388608.0;
  let coeff_scale: f32 = one / 524288.0;
  let mut xs: Array[f32] = Array.new();
  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < total {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    xs.push(u as f32 * sample_scale - one);
    i += 1;
  }
  let mut cs: Array[f32] = Array.new();
  let mut cstate: i32 = 987654321;
  let mut k = 0;
  while k < taps {
    cstate = cstate * 1664525 + 1013904223;
    let n = cstate >> 12 & 1048575;
    cs.push((n - 524288) as f32 * coeff_scale);
    k += 1;
  }
`;
}

// The i64 widen-and-sum tail every variant shares.
function rhoSumTail() {
  return `  let bits = acc.toBits();
  let mut b64: i64 = bits as i64;
  if bits < 0 {
    b64 += 4294967296;
  }
  sum = sum + b64;
  idx += 1;
`;
}

function scalarKernel(coeffAccess, sampleAccess) {
  return `fn samples() -> i32 {
  ${N_SAMPLES}
}

fn checksum(n_samples: i32) -> i64 {
${rhoPrologue()}  let mut sum: i64 = 0;
  let mut idx = taps - 1;
  while idx < total {
    let mut acc: f32 = 0.0;
    let mut k2 = 0;
    while k2 < taps {
      acc = acc + cs.${coeffAccess("k2")} * xs.${sampleAccess("idx - k2")};
      k2 += 1;
    }
${rhoSumTail()}  }
  return sum;
}

fn main() -> i32 {
  println("checksum ${"${"}checksum(samples())}");
  return 0;
}
`;
}

function simdKernel(spell, splat, combine) {
  return `fn samples() -> i32 {
  ${N_SAMPLES}
}

fn checksum(n_samples: i32) -> i64 {
${rhoPrologue()}  // The coefficients reversed once: group g's four taps pair with the
  // ascending sample window idx-taps+1+4g .. idx-taps+4+4g.
  let mut rev: Array[f32] = Array.new();
  let mut r = taps - 1;
  while r >= 0 {
    rev.push(cs.get(r));
    r -= 1;
  }
  let zf: f32 = 0.0;
  let zero = ${splat("zf")};
  let mut sum: i64 = 0;
  let mut idx = taps - 1;
  let groups = taps / 4;
  while idx < total {
    let base0 = idx - taps + 1;
    let mut accv = zero;
    let mut g = 0;
    while g < groups {
      let c = ${spell("rev", "g * 4")};
      let s = ${spell("xs", "base0 + g * 4")};
      accv = ${combine("c", "s")};
      g += 1;
    }
    let acc = accv.f32x4ExtractLane(0) + accv.f32x4ExtractLane(1) +
      (accv.f32x4ExtractLane(2) + accv.f32x4ExtractLane(3));
${rhoSumTail()}  }
  return sum;
}

fn main() -> i32 {
  println("checksum ${"${"}checksum(samples())}");
  return 0;
}
`;
}

const SOURCES = [
  {
    label: "scalar/checked gets",
    source: scalarKernel(() => "get(k2)", (idx) => `get(${idx})`),
    want: scalarChecksum,
  },
  {
    label: "scalar/getUnchecked",
    source: scalarKernel(() => "getUnchecked(k2)", (idx) => `getUnchecked(${idx})`),
    want: scalarChecksum,
  },
  {
    label: "simd/std wrappers (checked windows)",
    source: `import "simd.rho";\n\n${simdKernel(
      (arr, idx) => `simd::loadF32x4(${arr}, ${idx})`,
      (x) => `simd::f32x4Splat(${x})`,
      (c, s) => `simd::f32x4Add(accv, simd::f32x4Mul(${c}, ${s}))`,
    )}`,
    want: simdChecksum,
    project: true,
  },
  {
    label: "simd/Unchecked windows",
    source: simdKernel(
      (arr, idx) => `${arr}.loadF32x4Unchecked(${idx})`,
      (x) => `${x}.f32x4Splat()`,
      (c, s) => `accv.f32x4Add(${c}.f32x4Mul(${s}))`,
    ),
    want: simdChecksum,
  },
];

// --------------------------------------------------------------- run ----
if (simdSupported() !== true) {
  console.error("this engine has no v128 support; the SIMD kernels cannot run here");
  process.exit(1);
}

const { xs, cs } = lcgInputs();
const jsScalar = scalarChecksum(xs, cs);
const jsScalarReference = firJsReference(N_SAMPLES);
if (jsScalar !== jsScalarReference) {
  throw new Error(`scalar oracle drift: local ${jsScalar}, lab/kernels/fir.mjs ${jsScalarReference}`);
}
const jsSimd = simdChecksum(xs, cs);

function expected(want) {
  return String(want === scalarChecksum ? jsScalar : jsSimd);
}

async function compileVariant({ label, source, want, project }) {
  if (process.env.RHO_AB_DUMP !== undefined) console.error(`=== ${label} ===\n${source}`);
  const result = project
    ? compileProject(source, {
        resolve: (p) =>
          p === "simd.rho"
            ? readFileSync(new URL("../../../std/simd.rho", import.meta.url), "utf8")
            : null,
      }).result
    : compile(source);
  if (!result.ok) {
    throw new Error(`${label} failed to compile: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  }
  const captured = { text: "" };
  const instance = await instantiateRho(result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  const run = () => {
    captured.text = "";
    instance.exports.main();
    const line = /checksum (\d+)/.exec(captured.text)?.[1];
    if (line === undefined) throw new Error(`${label}: no checksum line in "${captured.text}"`);
    if (line !== expected(want)) throw new Error(`${label}: checksum ${line}, want ${expected(want)}`);
  };
  run();
  const live = instance.exports.__rho_live_objects();
  if (live !== 0) throw new Error(`${label}: ${live} heap objects left alive after main()`);
  return { label, run };
}

function bestOf(fn, warmups, runs) {
  for (let i = 0; i < warmups; i++) fn();
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

console.log(
  `fir A/B: ${N_SAMPLES} samples x 32 taps; scalar checksum ${jsScalar} (== lab/kernels/fir.mjs), simd checksum ${jsSimd} (reassociated, oracle-pinned)`,
);

const variants = [];
for (const spec of SOURCES) variants.push(await compileVariant(spec));

const times = variants.map((v) => ({ label: v.label, ms: bestOf(v.run, WARMUPS, RUNS) }));
const byLabel = new Map(times.map((t) => [t.label, t.ms]));
const scalarChecked = byLabel.get("scalar/checked gets");
const scalarUnchecked = byLabel.get("scalar/getUnchecked");
const simdStd = byLabel.get("simd/std wrappers (checked windows)");
const simdRaw = byLabel.get("simd/Unchecked windows");
if (scalarChecked === undefined || scalarUnchecked === undefined || simdStd === undefined || simdRaw === undefined) {
  throw new Error("a variant produced no timing");
}

for (const t of times) console.log(`${t.label.padEnd(38)} ${t.ms.toFixed(1)} ms`);
console.log(`speedup, simd-std  vs scalar-checked:   ${(scalarChecked / simdStd).toFixed(2)}x`);
console.log(`speedup, simd-std  vs scalar-unchecked: ${(scalarUnchecked / simdStd).toFixed(2)}x`);
console.log(`speedup, simd-raw  vs scalar-checked:   ${(scalarChecked / simdRaw).toFixed(2)}x`);
console.log(`speedup, simd-raw  vs scalar-unchecked: ${(scalarUnchecked / simdRaw).toFixed(2)}x`);
console.log(
  `PROVISIONAL — 3 warm-ups, best of ${RUNS}, same process; load average at measurement: ${os
    .loadavg()
    .map((x) => x.toFixed(2))
    .join(" ")}`,
);
