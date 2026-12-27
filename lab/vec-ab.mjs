#!/usr/bin/env node
/**
 * Vectorization prize probe (lab/results/vec-prize.json) — the codegen
 * row's prize probe, prototype-first: what does an auto-vectorizer for element-wise loops
 * stand to win over the scalar spelling today, given the compiler's existing
 * machinery (bounds elision, address strength reduction, loop unrolling) and
 * the engines' own codegen? No compiler change rides this probe: the
 * vectorized side is the hand-spelled lane-typed shape a user writes today —
 * 4-wide window loads, the per-lane arithmetic, the window store, and a
 * scalar tail for the elements the windows cannot cover. The scalar side is
 * the ordinary element-wise loop. Both spellings compile through the same
 * built compiler; the engines are Node's in-process WebAssembly (V8) and
 * wasmtime.
 *
 * The A/B is intra-compiler: scalar spelling versus hand-SIMD spelling of the
 * same kernel, both compiled once up front, run interleaved so both sides
 * sample the same machine-load window. Only within-record ratios are claims
 * (the machine runs many lanes concurrently; every absolute wall is
 * provisional under its load). Validity law per config: stdout equality
 * across the two spellings on both engines — f32 add/mul are per-lane IEEE
 * (each element's op is the same IEEE op in the same order), i32 and byte
 * ops are exact, so the record's checksums are bit-identical and any
 * divergence is a bug; live objects == 0 after every V8 run; per-round
 * stdout/exit/stderr equality against a reference run on wasmtime.
 *
 * Timing: V8 — 3 warm-ups, min-of-25 interleaved rounds plus an 8-round
 * churn re-check (re-min <= 1.5x batch min); wasmtime — min-of-9 interleaved
 * whole-process spawns, the process startup shared equally by both sides and
 * amortized by the kernel's in-main repetition count. Small-array configs
 * repeat the element-wise pass many times inside main so the per-rep loop
 * overhead and the vector epilogue stay what is measured, on both engines.
 *
 * GO bar (the mission's): >= 1.5x on the big element-wise kernels in BOTH
 * engines, no regression on the small ones beyond noise — and the honest
 * split stated: if the scalar spelling already reaches the same speed on V8
 * (or on wasmtime), the prize is engine-shaped and the record must say so.
 *
 * Usage: pnpm build && node lab/vec-ab.mjs [--out-dir lab/results]
 *        (--smoke compiles and checks every config without timing or writing)
 *
 * The later modes ride the same harness: --mode=autovec (the landed pass
 * itself, len-bound vs const-bound, lab/results/vec-autovec.json),
 * --mode=offset (the offset windows' recognizer legs + A/B,
 * lab/results/vec-offset.json), --mode=reduce (the two-lane reduction
 * families' recognizer legs + A/B — sum/dot over Array[f64]/Array[i64],
 * the exact-order chain's f64x2/i64x2 extract, lab/results/vec-reduce.json)
 * and --mode=fixed (the fixed-array windows' recognizer legs + A/B — the
 * frame-slot dispatch loops over `[f32; 16]`-class locals, straight-line
 * windows over the members, lab/results/vec-fixed.json).
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "25" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
    mode: { type: "string", default: "hand" },
  },
});

const MODE = args.values.mode === "autovec" ? "autovec" : args.values.mode === "offset" ? "offset" : args.values.mode === "reduce" ? "reduce" : args.values.mode === "fixed" ? "fixed" : "hand";

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 8;
const WARMUPS = 3;
const WASMTIME_ROUNDS = 9;

const load0 = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);

// --- Kernels -----------------------------------------------------------------
//
// Four element-wise shapes, each spelled twice. Every config's main fills its
// inputs from the shared LCG, runs the element-wise pass `reps` times, then
// takes one checksum pass — the fill and checksum dilute the ratio equally on
// both sides, so the measured ratio understates the loop-only win (stated, not
// corrected: the record's claim is the diluted ratio).
//
// The SIMD spellings are the natural lane-typed shape: a `while i + 4 <= n`
// window loop plus the scalar tail. The bounds checks ride the ordinary
// machinery — the interval analysis proves the window in range for this
// shape, so the emitted window move is one 0xFD instruction, no call.

const fillF32 = (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, (((state >> 8) & 65535) as f32) / 32768.0 - 1.0);
    ${b}.set(i, (((state >> 12) & 65535) as f32) / 65536.0);
    i += 1;
  }`;

const fillI32 = (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, state);
    ${b}.set(i, state >> 6);
    i += 1;
  }`;

const fillBytes = (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.push((state >> 4) & 255);
    ${b}.push((state >> 16) & 255);
    i += 1;
  }`;
// Bytes.new(n) is a capacity hint with length 0 (std's own fill spell is the
// push loop), so the Bytes configs' inputs grow by push and only the OUTPUT
// c — written element-wise below — needs its length grown first.

// Body spellings, given the output, the two inputs and the index variable.
const BODIES = {
  f32add: {
    ty: "f32",
    fill: fillF32,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${a}.get(${i}) + ${b}.get(${i}));`,
    simd: (c, a, b, i) =>
      `${c}.storeF32x4(${i}, ${a}.loadF32x4(${i}) + ${b}.loadF32x4(${i}));`,
    bytes: false,
  },
  f32wide: {
    ty: "f32",
    fill: fillF32,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${c}.get(${i}) + ${a}.get(${i}) * ${b}.get(${i}));`,
    simd: (c, a, b, i) =>
      `${c}.storeF32x4(${i}, ${c}.loadF32x4(${i}) + ${a}.loadF32x4(${i}) * ${b}.loadF32x4(${i}));`,
    bytes: false,
  },
  i32add: {
    ty: "i32",
    fill: fillI32,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${a}.get(${i}) + ${b}.get(${i}));`,
    simd: (c, a, b, i) =>
      `${c}.storeI32x4(${i}, ${a}.loadI32x4(${i}) + ${b}.loadI32x4(${i}));`,
    bytes: false,
  },
  bytesxor: {
    ty: "i32",
    fill: fillBytes,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${a}.get(${i}) ^ ${b}.get(${i}));`,
    simd: (c, a, b, i) =>
      `${c}.storeI32x4(${i}, ${a}.loadI32x4(${i}) ^ ${b}.loadI32x4(${i}));`,
    bytes: true,
  },
  // autovec mode only: the in-place scale the pass fires on with a single
  // locally-built array (X-only, same-window).
  f32scale: {
    ty: "f32",
    fill: (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, (((state >> 8) & 65535) as f32) / 32768.0 - 1.0);
    i += 1;
  }`,
    scalar: (c, a, b, i) => `${a}.set(${i}, ${a}.get(${i}) * 1.5);`,
    bytes: false,
  },
};

// The hand-mode spelling: the SIMD side is the hand-written lane-typed shape.
const handKernelSource = (shape, variant, n, reps) => {
  const spec = BODIES[shape];
  const ty = spec.ty;
  const ctor = spec.bytes ? "Bytes.new(n)" : `Array.new(n, 0${ty === "f32" ? ".0" : ""})`;
  const declTy = spec.bytes ? "Bytes" : `Array[${ty}]`;
  const perElem = ty === "f32" ? "c.get(k).toBits() as i64" : "c.get(k) as i64";
  const sums = `  let mut sum: i64 = 0;
  let mut k = 0;
  while k < n {
    sum += ${perElem};
    k += 1;
  }`;
  // The element-wise pass, one rep: the scalar spelling is one loop; the SIMD
  // spelling is the window loop plus the scalar tail for the elements the
  // windows cannot cover — the shape a typed-SIMD user writes by hand.
  const pass = variant === "scalar"
    ? `    let mut j = 0;
    while j < n {
      ${spec.scalar("c", "a", "b", "j")}
      j += 1;
    }`
    : `    let mut j = 0;
    while j + ${spec.bytes ? 16 : 4} <= n {
      ${spec.simd("c", "a", "b", "j")}
      j += ${spec.bytes ? 16 : 4};
    }
    while j < n {
      ${spec.scalar("c", "a", "b", "j")}
      j += 1;
    }`;
  return `// vec probe: ${shape} ${variant}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: ${declTy} = ${ctor};
  let mut b: ${declTy} = ${ctor};
  let mut c: ${declTy} = ${ctor};
${spec.fill("a", "b", n)}${spec.bytes ? `
  let mut zi = 0;
  while zi < n {
    c.push(0);
    zi += 1;
  }` : ""}
  let mut rep = 0;
  while rep < ${reps} {
${pass}
    rep += 1;
  }
${sums}
  println("\${sum}");
  0
}`;
};

// The autovec spelling: BOTH variants are the plain scalar element-wise loop;
// the vec variant's bound is the receiver's length (the counting shape the
// pass fires on) and the scalar variant's bound is a plain constant (refused,
// stays scalar). Same compiler, same fill, same checksum — the A/B is the
// pass itself.
const autovecKernelSource = (shape, variant, n, reps) => {
  const spec = BODIES[shape];
  const ty = spec.ty;
  const inPlace = shape === "f32scale";
  const ctor = `Array.new(n, 0${ty === "f32" ? ".0" : ""})`;
  const out = inPlace ? "a" : "c";
  const perElem = ty === "f32" ? `${out}.get(k).toBits() as i64` : `${out}.get(k) as i64`;
  const sums = `  let mut sum: i64 = 0;
  let mut k = 0;
  while k < n {
    sum += ${perElem};
    k += 1;
  }`;
  const bound = variant === "scalar" ? "n" : "m";
  return `// vec autovec: ${shape} ${variant}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[${ty}] = ${ctor};
  let mut b: Array[${ty}] = ${ctor};
  let mut c: Array[${ty}] = ${ctor};
${spec.fill("a", "b", n)}
  let m = a.len();
  let mut rep = 0;
  while rep < ${reps} {
    let mut j = 0;
    while j < ${bound} {
      ${spec.scalar(out, "a", "b", "j")}
      j += 1;
    }
    rep += 1;
  }
${sums}
  println("\${sum}");
  0
}`;
};

// The reduce spelling (the two-lane reduction families' recognizer legs +
// A/B): ONE scalar source per config — the exact-order reduction the pass
// widens through the two-lane extract chain (f64x2 / i64x2: the image's two
// lanes chain onto the accumulator in the scalar order, so the reduced VALUE
// is bit-identical under both builds) — compiled twice by this compiler: the
// len-bound spelling (the counting shape the pass fires on) is the "simd"
// arm, the const-bound spelling (refused, stays scalar) is the "scalar" arm.
// Same recognizer differential as the autovec mode; stdout bit-equality is
// the pass's own law (same source, same semantics — a divergence is the
// extract chain breaking the exact-order law).
const reduceKernelSource = (shape, variant, n, reps) => {
  const bound = variant === "scalar" ? "n" : "m";
  const sumOf = (ty, perElem, fillA, fillB, second) => `// vec reduce: ${shape} ${variant}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[${ty}] = Array.new(n, ${ty === "f64" ? "0.0" : "0i64"});
${second ?? ""}${fillA}
${fillB}
  let m = a.len();
  let mut acc${ty === "f64" ? ": f64" : ""} = ${ty === "f64" ? "0.0" : "0i64"};
  let mut rep = 0;
  while rep < ${reps} {
    let mut total${ty === "f64" ? ": f64" : ""} = ${ty === "f64" ? "0.0" : "0i64"};
    let mut j = 0;
    while j < ${bound} {
      ${perElem}
      j += 1;
    }
    acc += total;
    rep += 1;
  }
  println("${ty === "f64" ? "\\${acc.toBits() as i64}" : "\\${acc}"}");
  0
}`;
  const fillF64 = (name, seed) => `  let mut state: i32 = ${seed};
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    ${name}.set(i, (((state >> 8) & 65535) as f64) / 32768.0 - 1.0);
    i += 1;
  }`;
  const fillI64 = (name, seed) => `  let mut state: i32 = ${seed};
  let mut i = 0;
  while i < n {
    state = state * 1664525 + 1013904223;
    ${name}.set(i, (state as i64) * 1000000007i64);
    i += 1;
  }`;
  if (shape === "f64sum") {
    return sumOf("f64", "total += a[j];", fillF64("a", 123456789), "", undefined);
  }
  if (shape === "i64sum") {
    return sumOf("i64", "total += a[j];", fillI64("a", 123456789), "", undefined);
  }
  if (shape === "f64dot") {
    return sumOf("f64", "total += a[j] * y[j];", fillF64("a", 123456789), fillF64("y", 987654321), '  let mut y: Array[f64] = Array.new(n, 0.0);\n');
  }
  // i64dot: the mul wraps per element exactly like the scalar i64 mul, and
  // the negative elements ride the signed lanes — the wrapping law's own leg.
  return sumOf("i64", "total += a[j] * y[j];", fillI64("a", 123456789), fillI64("y", 987654321), '  let mut y: Array[i64] = Array.new(n, 0i64);\n');
};

const kernelSource = MODE === "autovec" ? autovecKernelSource : MODE === "reduce" ? reduceKernelSource : handKernelSource;

// The offset spelling (the perfwin lane's recognizer legs + A/B): ONE scalar
// source per config — the windowed walk the offset admission widens
// (`c[b0 + j] = ...` over a loop-invariant base) — compiled twice by this
// compiler: the default build (the pass fires) is the "simd" arm, the
// `features: []` build (the tier off, the plain scalar loop) is the "scalar"
// arm. That is the kernels differential, so the bit-identity law is the
// pass's own: same source, same semantics, and the two arms must print the
// same bytes or the widening broke. The compile-side recognizer legs assert
// the differential: the default build's IR carries window calls, the off
// build's carries none, and the refusal shapes (a provably misaligned
// constant pair; a base the loop rebinds) compile with no window call.
const OFFSET_OFF = 8;

const fillOff = (a, count, ty) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${count} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, ${
      ty === "f32"
        ? "(((state >> 8) & 65535) as f32) / 32768.0 - 1.0"
        : ty === "i32"
          ? "state"
          : "(((state >> 8) & 65535) as f64) / 32768.0 - 1.0"
    });
    i += 1;
  }`;

const offsetKernelSource = (shape, n, reps) => {
  const suffix = `n + ${OFFSET_OFF}`;
  const zeroOf = (ty) => (ty === "i32" ? "0" : "0.0");
  const wide = (name, ty, ops, perElem) => `// vec offset: ${name}, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[${ty}] = Array.new(${suffix}, ${zeroOf(ty)});
  let mut y: Array[${ty}] = Array.new(${suffix}, ${zeroOf(ty)});
  let mut c: Array[${ty}] = Array.new(${suffix}, ${zeroOf(ty)});
${fillOff("a", suffix, ty)}
${fillOff("y", suffix, ty)}
  let m = a.len() - ${OFFSET_OFF};
  let b0 = ${OFFSET_OFF};
  let mut rep = 0;
  while rep < ${reps} {
    let mut j = 0;
    while j < m {
      ${ops}
      j += 1;
    }
    rep += 1;
  }
  let mut sum: i64 = 0;
  let mut k = 0;
  while k < ${suffix} {
    sum += ${perElem};
    k += 1;
  }
  println("\${sum}");
  0
}`;
  if (shape === "axpyf64") {
    return wide("axpyf64", "f64", "c[b0 + j] = 1.25 * a[b0 + j] + y[b0 + j];", "c.get(k).toBits() as i64");
  }
  if (shape === "axpyf32") {
    return wide("axpyf32", "f32", "c[b0 + j] = 1.5 * a[b0 + j] + y[b0 + j];", "c.get(k).toBits() as i64");
  }
  if (shape === "i32add") {
    return wide("i32add", "i32", "c[b0 + j] = a[b0 + j] + y[b0 + j];", "c.get(k) as i64");
  }
  if (shape === "dotf64") {
    return `// vec offset: dotf64, n=${n}, reps=${reps}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f64] = Array.new(${suffix}, 0.0);
  let mut y: Array[f64] = Array.new(${suffix}, 0.0);
${fillOff("a", suffix, "f64")}
${fillOff("y", suffix, "f64")}
  let m = a.len() - ${OFFSET_OFF};
  let b0 = ${OFFSET_OFF};
  let mut rep = 0;
  let mut acc: f64 = 0.0;
  while rep < ${reps} {
    let mut total: f64 = 0.0;
    let mut j = 0;
    while j < m {
      total += a[b0 + j] * y[b0 + j];
      j += 1;
    }
    acc += total;
    rep += 1;
  }
  println("\${acc.toBits() as i64}");
  0
}`;
  }
  // gemm-inner: the i-k-j walk's inner loop is the shape that widened —
  // c[oBase + j] += v * b[bBase + j] over a parameter bound, two offset
  // receivers, the runtime alignment guard `(oBase - bBase) mod 2 == 0`
  // riding the main condition.
  return `// vec offset: gemmf64, n=${n}, reps=${reps}
fn mmut(mut c: Array[f64], a: Array[f64], b: Array[f64], nn: i32) {
  let mut i = 0;
  while i < nn {
    let oBase = i * nn;
    let mut p = 0;
    while p < nn {
      let v = a[oBase + p];
      let bBase = p * nn;
      let mut j = 0;
      while j < nn {
        c[oBase + j] = c[oBase + j] + v * b[bBase + j];
        j += 1;
      }
      p += 1;
    }
    i += 1;
  }
}
fn main() -> i32 {
  let n = ${n};
  let mut a: Array[f64] = Array.new(n * n, 0.0);
  let mut b: Array[f64] = Array.new(n * n, 0.0);
  let mut c: Array[f64] = Array.new(n * n, 0.0);
${fillOff("a", "n * n", "f64")}
  let mut state: i32 = 987654321;
  let mut i = 0;
  while i < n * n {
    state = state * 1664525 + 1013904223;
    b.set(i, ((state >> 12) & 65535) as f64 / 65536.0);
    i += 1;
  }
  let mut rep = 0;
  while rep < ${reps} {
    mmut(c, a, b, n);
    rep += 1;
  }
  let mut sum: i64 = 0;
  let mut k = 0;
  while k < n * n {
    sum += c.get(k).toBits() as i64;
    k += 1;
  }
  println("\${sum}");
  0
}`;
};

// The refusal shapes: the compile-side recognizer legs (compile checks only,
// no timing — each must carry no window call).
const OFFSET_REFUSALS = [
  {
    name: "misaligned-const-pair",
    reason: "offset alignment",
    src: `fn main() -> i32 {
  let n = 65536;
  let mut a: Array[f64] = Array.new(n + 8, 0.0);
  let mut c: Array[f64] = Array.new(n + 8, 0.0);
  let m = a.len() - 8;
  let b0 = 8;
  let mut j = 0;
  while j < m {
    c[b0 + j] = a[1 + j];
    j += 1;
  }
  0
}
`,
  },
  {
    name: "rebound-base",
    reason: "offset base is not invariant",
    src: `fn main() -> i32 {
  let n = 65536;
  let mut a: Array[f64] = Array.new(n + 8, 0.0);
  let mut c: Array[f64] = Array.new(n + 8, 0.0);
  let m = a.len() - 8;
  let mut b0 = 8;
  let mut j = 0;
  while j < m {
    c[b0 + j] = a[b0 + j] + 1.0;
    b0 = b0 + 1;
    j += 1;
  }
  0
}
`,
  },
];

const BIG_OFFSET = 2_097_152;
const OFFSET_CONFIGS = [
  { name: "axpyf64-2m", shape: "axpyf64", n: BIG_OFFSET, reps: 24 },
  { name: "axpyf32-2m", shape: "axpyf32", n: BIG_OFFSET, reps: 24 },
  { name: "i32add-2m", shape: "i32add", n: BIG_OFFSET, reps: 24 },
  { name: "dotf64-2m", shape: "dotf64", n: BIG_OFFSET, reps: 24 },
  { name: "gemmf64-512", shape: "gemmf64", n: 512, reps: 12 },
];

// The fixed-array spelling (the perfopt lane's rank-8 lever, the coverage
// extension's owed lever): ONE scalar source per config — the frame-slot dispatch loop over
// `[f32; 16]`-class locals — compiled twice by this compiler: the default
// build (the pass full-widens the loop into straight-line windows over the
// frame slots) is the "simd" arm, the `features: []` build (the tier off,
// the plain dispatch loop) is the "scalar" arm. Same source both arms, so
// the bit-identity law is the pass's own. A fixed array's length is in the
// type, so the firing shape needs no length proof — the constraint is the
// representation: N <= 16 over a group binding dispatches member-wise (the
// shape that widens), N > 16 snapshots to a heap buffer and every
// memory-backed field rides `rho_fix_getg`/`rho_fix_setg` (no length word
// at +12, no contiguous-carrier header — the sites refuse, the honest no-go
// this slice records). The compile-side recognizer legs assert the
// differential (v128 assembly work on the fired arm, none under the off
// build; the refusals name their reasons).
const fillFixed = (a, n, ty) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}[i] = ${
      ty === "f32"
        ? "((state >> 8) & 65535) as f32 / 256.0"
        : ty === "f64"
          ? "((state >> 8) & 65535) as f64 / 256.0"
          : "state"
    };
    i += 1;
  }`;

const fixedKernelSource = (shape, reps) => {
  const checksumOf = (ty, v128Note) => `  let mut sum: f64 = 0.0;
  let mut k = 0;
  while k < ${v128Note} {
    sum += ${ty === "i32" ? "c[k] as f64" : "c[k]"};
    k += 1;
  }`;
  if (shape === "dspmap-f32-16") {
    return `// vec fixed: dspmap-f32-16, reps=${reps}
fn main() -> i32 {
  let mut a: [f32; 16] = [0.0; 16];
  let mut b: [f32; 16] = [0.0; 16];
  let mut c: [f32; 16] = [0.0; 16];
${fillFixed("a", 16, "f32")}
${fillFixed("b", 16, "f32")}
  let mut rep = 0;
  while rep < ${reps} {
    let mut i = 0;
    while i < 16 {
      c[i] = a[i] * 2.0 + b[i];
      i += 1;
    }
    rep += 1;
  }
${checksumOf("f32", 16)}
  println("\${sum}");
  0
}`;
  }
  if (shape === "dspreduce-f32-16") {
    return `// vec fixed: dspreduce-f32-16, reps=${reps}
fn main() -> i32 {
  let mut a: [f32; 16] = [0.0; 16];
${fillFixed("a", 16, "f32")}
  let mut acc: f64 = 0.0;
  let mut rep = 0;
  while rep < ${reps} {
    let mut total: f32 = 0.0;
    let mut i = 0;
    while i < 16 {
      total += a[i];
      i += 1;
    }
    acc += total as f64;
    rep += 1;
  }
  println("\${acc}");
  0
}`;
  }
  if (shape === "dspmap-i32-16") {
    return `// vec fixed: dspmap-i32-16, reps=${reps}
fn main() -> i32 {
  let mut a: [i32; 16] = [0; 16];
  let mut b: [i32; 16] = [0; 16];
  let mut c: [i32; 16] = [0; 16];
${fillFixed("a", 16, "i32")}
${fillFixed("b", 16, "i32")}
  let mut rep = 0;
  while rep < ${reps} {
    let mut i = 0;
    while i < 16 {
      c[i] = (a[i] ^ b[i]) + 1;
      i += 1;
    }
    rep += 1;
  }
${checksumOf("i32", 16)}
  println("\${sum}");
  0
}`;
  }
  if (shape === "dspmap-f64-8") {
    return `// vec fixed: dspmap-f64-8, reps=${reps}
fn main() -> i32 {
  let mut a: [f64; 8] = [0.0; 8];
  let mut b: [f64; 8] = [0.0; 8];
  let mut c: [f64; 8] = [0.0; 8];
${fillFixed("a", 8, "f64")}
${fillFixed("b", 8, "f64")}
  let mut rep = 0;
  while rep < ${reps} {
    let mut i = 0;
    while i < 8 {
      c[i] = a[i] * 2.0 + b[i];
      i += 1;
    }
    rep += 1;
  }
${checksumOf("f64", 8)}
  println("\${sum}");
  0
}`;
  }
  if (shape === "chain-f32-16") {
    return `// vec fixed: chain-f32-16, reps=${reps}
fn main() -> i32 {
  let mut a: [f32; 16] = [0.0; 16];
  let mut b: [f32; 16] = [0.0; 16];
  let mut c: [f32; 16] = [0.0; 16];
${fillFixed("a", 16, "f32")}
${fillFixed("b", 16, "f32")}
  let mut rep = 0;
  while rep < ${reps} {
    let mut i = 0;
    while i < 16 {
      c[i] = (a[i] * 2.0 + 1.0) * b[i] - 0.5;
      i += 1;
    }
    rep += 1;
  }
${checksumOf("f32", 16)}
  println("\${sum}");
  0
}`;
  }
  // forin-map: the by-`for` spelling over a [f32; 16] local — the loop
  // variable's copy chain sits between the dispatch and the op.
  return `// vec fixed: forin-map-f32-16, reps=${reps}
fn main() -> i32 {
  let mut a: [f32; 16] = [0.0; 16];
  let mut b: [f32; 16] = [0.0; 16];
  let mut c: [f32; 16] = [0.0; 16];
${fillFixed("a", 16, "f32")}
${fillFixed("b", 16, "f32")}
  let mut rep = 0;
  while rep < ${reps} {
    for i, v in a {
      c[i] = v + b[i];
    }
    rep += 1;
  }
${checksumOf("f32", 16)}
  println("\${sum}");
  0
}`;
};

// The refusal shapes: the compile-side recognizer legs (compile checks only,
// no timing — each must carry no v128 work).
const FIXED_REFUSALS = [
  {
    name: "n16-snapshot",
    reason: "unsupported call",
    src: `fn main() -> i32 {
  let mut a: [f32; 64] = [0.0; 64];
  let mut total: f32 = 0.0;
  for v in a {
    total += v;
  }
  0
}
`,
  },
  {
    name: "heap-field",
    reason: "unsupported call",
    src: `struct Image {
  width: i32,
  data: [f32; 64],
}
fn main() -> i32 {
  let mut img = Image { width: 8, data: [1.5; 64] };
  let mut i = 0;
  while i < 64 {
    img.data[i] = img.data[i] * 2.0;
    i += 1;
  }
  0
}
`,
  },
  {
    name: "short-trip",
    reason: "size budget",
    src: `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 3 {
    d[i] = a[i] * 2.0;
    i += 1;
  }
  0
}
`,
  },
  {
    name: "bound-past-dispatch",
    reason: "trap parity",
    src: `fn main() -> i32 {
  let a: [f32; 16] = [1.5; 16];
  let mut d: [f32; 16] = [0.0; 16];
  let mut i = 0;
  while i < 20 {
    d[i] = a[i];
    i += 1;
  }
  0
}
`,
  },
  {
    name: "compound-write",
    reason: "body shape",
    src: `fn main() -> i32 {
  let mut c: [f32; 16] = [1.5; 16];
  let mut i = 0;
  while i < 16 {
    c[i] += 1.0;
    i += 1;
  }
  0
}
`,
  },
];

const FIXED_CONFIGS = [
  { name: "dspmap-f32-16", shape: "dspmap-f32-16", n: 16, reps: 2_000_000 },
  { name: "dspreduce-f32-16", shape: "dspreduce-f32-16", n: 16, reps: 2_000_000 },
  { name: "dspmap-i32-16", shape: "dspmap-i32-16", n: 16, reps: 2_000_000 },
  { name: "dspmap-f64-8", shape: "dspmap-f64-8", n: 8, reps: 4_000_000 },
  { name: "chain-f32-16", shape: "chain-f32-16", n: 16, reps: 2_000_000 },
  { name: "forin-map-f32-16", shape: "forin-map-f32-16", n: 16, reps: 2_000_000 },
];

const BIG_N = 4_194_304;
const REDUCE_CONFIGS = [
  { name: "f64sum-2m", shape: "f64sum", n: 2_097_152, reps: 24 },
  { name: "f64dot-2m", shape: "f64dot", n: 2_097_152, reps: 24 },
  { name: "i64sum-2m", shape: "i64sum", n: 2_097_152, reps: 24 },
  { name: "i64dot-2m", shape: "i64dot", n: 2_097_152, reps: 24 },
  { name: "f64sum-256", shape: "f64sum", n: 256, reps: 200_000 },
  { name: "f64dot-256", shape: "f64dot", n: 256, reps: 200_000 },
  { name: "i64sum-256", shape: "i64sum", n: 256, reps: 200_000 },
  { name: "i64dot-256", shape: "i64dot", n: 256, reps: 200_000 },
];
const CONFIGS = MODE === "offset"
  ? OFFSET_CONFIGS
  : MODE === "fixed"
  ? FIXED_CONFIGS
  : MODE === "autovec"
  ? [
      { name: "f32add-4m", shape: "f32add", n: BIG_N, reps: 48 },
      { name: "f32wide-4m", shape: "f32wide", n: BIG_N, reps: 24 },
      { name: "i32add-4m", shape: "i32add", n: BIG_N, reps: 48 },
      { name: "f32scale-4m", shape: "f32scale", n: BIG_N, reps: 24 },
      { name: "f32add-256", shape: "f32add", n: 256, reps: 200_000 },
      { name: "f32add-16", shape: "f32add", n: 16, reps: 1_000_000 },
      { name: "f32add-257", shape: "f32add", n: 257, reps: 200_000 },
      { name: "f32wide-256", shape: "f32wide", n: 256, reps: 100_000 },
      { name: "i32add-256", shape: "i32add", n: 256, reps: 200_000 },
      { name: "f32scale-256", shape: "f32scale", n: 256, reps: 200_000 },
    ]
  : MODE === "reduce"
  ? REDUCE_CONFIGS
  : [
      { name: "f32add-4m", shape: "f32add", n: BIG_N, reps: 48 },
      { name: "f32add-1m", shape: "f32add", n: 1_048_576, reps: 48 },
      { name: "f32wide-4m", shape: "f32wide", n: BIG_N, reps: 24 },
      { name: "i32add-4m", shape: "i32add", n: BIG_N, reps: 48 },
      { name: "bytesxor-4m", shape: "bytesxor", n: BIG_N, reps: 24 },
      { name: "f32add-256", shape: "f32add", n: 256, reps: 200_000 },
      { name: "f32add-16", shape: "f32add", n: 16, reps: 1_000_000 },
      { name: "f32add-257", shape: "f32add", n: 257, reps: 200_000 },
      { name: "f32wide-256", shape: "f32wide", n: 256, reps: 100_000 },
      { name: "i32add-256", shape: "i32add", n: 256, reps: 200_000 },
      { name: "bytesxor-256", shape: "bytesxor", n: 256, reps: 200_000 },
    ];

// The zero-rep bases: the same kernel with reps = 0 — fill + checksum only,
// no element-wise pass. Both spellings compile to identical modules for a
// base (the pass loop is absent), so ONE module is timed as a third side in
// the same interleaved window; subtracting its wall from each spelling's
// wall leaves the element-wise pass alone. That subtraction is the record's
// kernel-only ratio — measured de-dilution, not arithmetic assumption (the
// whole-spawn ratios stay in the record as the conservative lower bound).
const BASE_PAIRS = (MODE === "offset"
  ? OFFSET_CONFIGS.map((c) => [c.shape, c.n])
  : MODE === "fixed"
  ? FIXED_CONFIGS.map((c) => [c.shape, c.n])
  : MODE === "autovec"
  ? [["f32add", BIG_N], ["f32add", 256], ["f32add", 16], ["f32add", 257],
    ["f32wide", BIG_N], ["f32wide", 256], ["i32add", BIG_N], ["i32add", 256],
    ["f32scale", BIG_N], ["f32scale", 256]]
  : MODE === "reduce"
  ? REDUCE_CONFIGS.map((c) => [c.shape, c.n])
  : [["f32add", BIG_N], ["f32add", 1_048_576], ["f32add", 256], ["f32add", 16], ["f32add", 257],
    ["f32wide", BIG_N], ["f32wide", 256], ["i32add", BIG_N], ["i32add", 256],
    ["bytesxor", BIG_N], ["bytesxor", 256]]
).map(([shape, n]) => ({ shape, n }));
const baseNameOf = (cfg) => `${cfg.shape}-base-${cfg.n}`;

// --- Compile-side evidence ---------------------------------------------------

function compileAll() {
  const out = new Map();
  const simdNameCount = (ir) => {
    let n = 0;
    const walk = (instrs) => {
      for (const ins of instrs) {
        if (ins.k === "call" && ins.func.startsWith("rho_simd_")) n += 1;
        if (ins.k === "while") {
          walk(ins.condInstrs);
          walk(ins.body);
        }
        if (ins.k === "if") {
          walk(ins.then);
          walk(ins.else);
        }
      }
    };
    for (const f of ir.funcs) walk(f.body);
    return n;
  };
  const vecVariant = MODE === "autovec" || MODE === "reduce" ? "vec" : "simd";
  if (MODE === "fixed") {
    // The fixed-array differential: the SAME source under both builds —
    // the default build's arm must carry the v128 assembly work (splat /
    // replace-lane / extract-lane / v128 lane ops — a frame-slot receiver
    // has no memory window, so no rho_simd_* call exists to count), the
    // off build's none, and each refusal shape must compile to a module
    // with none at all (the recognizer legs).
    const v128Work = (ir) => {
      let n = 0;
      const walk = (instrs) => {
        for (const ins of instrs) {
          if (ins.k === "simdSplat" || ins.k === "simdReplaceLane" || ins.k === "simdExtractLane") n += 1;
          else if (ins.k === "binop" && ins.wasm === "v128") n += 1;
          else if (ins.k === "call" && ins.func.startsWith("rho_simd_")) n += 1;
          else if (ins.k === "while") walk(ins.condInstrs), walk(ins.body);
          else if (ins.k === "if") walk(ins.then), walk(ins.else);
        }
      };
      for (const f of ir.funcs) walk(f.body);
      return n;
    };
    for (const cfg of CONFIGS) {
      const src = fixedKernelSource(cfg.shape, cfg.reps);
      const on = compiler.compile(src);
      if (!on.ok) {
        throw new Error(`[${cfg.name}/on] failed to compile: ${on.diagnostics.map((d) => d.message).join("; ")}`);
      }
      if (!on.rcVerify?.ok) throw new Error(`[${cfg.name}/on] failed the RC balance check`);
      const off = compiler.compile(src, { build: { features: [] } });
      if (!off.ok) {
        throw new Error(`[${cfg.name}/off] failed to compile: ${off.diagnostics.map((d) => d.message).join("; ")}`);
      }
      const onWork = v128Work(on.ir);
      if (onWork === 0) {
        throw new Error(`[${cfg.name}/on] carries no v128 work (the fixed-array shape did not fire)`);
      }
      if (v128Work(off.ir) !== 0) {
        throw new Error(`[${cfg.name}/off] unexpectedly carries v128 work`);
      }
      out.set(`${cfg.name}/simd`, { wasm: on.wasm, bytes: on.wasm.length, src });
      out.set(`${cfg.name}/scalar`, { wasm: off.wasm, bytes: off.wasm.length, src });
    }
    for (const refusal of FIXED_REFUSALS) {
      const r = compiler.compile(refusal.src, { vectorizeReport: true });
      if (!r.ok) {
        throw new Error(`[refusal ${refusal.name}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
      }
      const named = (r.vectorizeReport?.remarks ?? []).filter((m) => m.reason === refusal.reason);
      if (named.length === 0) {
        throw new Error(`[refusal ${refusal.name}] did not refuse with "${refusal.reason}": ${JSON.stringify(r.vectorizeReport?.remarks)}`);
      }
      if (v128Work(r.ir) !== 0) {
        throw new Error(`[refusal ${refusal.name}] unexpectedly carries v128 work`);
      }
    }
    for (const base of BASE_PAIRS) {
      const src = fixedKernelSource(base.shape, 0);
      const r = compiler.compile(src, { build: { features: [] } });
      if (!r.ok) {
        throw new Error(
          `[base ${base.shape}/${base.n}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`,
        );
      }
      out.set(`${base.shape}-base-${base.n}`, { wasm: r.wasm, bytes: r.wasm.length, base: true, src });
    }
    return out;
  }
  if (MODE === "offset") {
    // The offset differential: the SAME source under both builds — the
    // default build's arm must carry window calls, the off build's none,
    // and each refusal shape must compile to a module with no window call
    // at all (the recognizer legs).
    for (const cfg of CONFIGS) {
      const src = offsetKernelSource(cfg.shape, cfg.n, cfg.reps);
      const on = compiler.compile(src);
      if (!on.ok) {
        throw new Error(`[${cfg.name}/on] failed to compile: ${on.diagnostics.map((d) => d.message).join("; ")}`);
      }
      if (!on.rcVerify?.ok) throw new Error(`[${cfg.name}/on] failed the RC balance check`);
      const off = compiler.compile(src, { build: { features: [] } });
      if (!off.ok) {
        throw new Error(`[${cfg.name}/off] failed to compile: ${off.diagnostics.map((d) => d.message).join("; ")}`);
      }
      const onSimd = simdNameCount(on.ir);
      if (onSimd === 0) {
        throw new Error(`[${cfg.name}/on] did not produce any window calls (the offset shape did not fire)`);
      }
      if (simdNameCount(off.ir) !== 0) {
        throw new Error(`[${cfg.name}/off] unexpectedly carries window calls`);
      }
      out.set(`${cfg.name}/simd`, { wasm: on.wasm, bytes: on.wasm.length, src });
      out.set(`${cfg.name}/scalar`, { wasm: off.wasm, bytes: off.wasm.length, src });
    }
    for (const refusal of OFFSET_REFUSALS) {
      const r = compiler.compile(refusal.src, { vectorizeReport: true });
      if (!r.ok) {
        throw new Error(`[refusal ${refusal.name}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
      }
      const named = (r.vectorizeReport?.remarks ?? []).filter((m) => m.reason === refusal.reason);
      if (named.length === 0) {
        throw new Error(`[refusal ${refusal.name}] did not refuse with "${refusal.reason}": ${JSON.stringify(r.vectorizeReport?.remarks)}`);
      }
      if (simdNameCount(r.ir) !== 0) {
        throw new Error(`[refusal ${refusal.name}] unexpectedly carries window calls`);
      }
    }
    for (const base of BASE_PAIRS) {
      const src = offsetKernelSource(base.shape, base.n, 0);
      const r = compiler.compile(src, { build: { features: [] } });
      if (!r.ok) {
        throw new Error(
          `[base ${base.shape}/${base.n}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`,
        );
      }
      out.set(`${base.shape}-base-${base.n}`, { wasm: r.wasm, bytes: r.wasm.length, base: true, src });
    }
    return out;
  }
  for (const cfg of CONFIGS) {
    for (const variant of ["scalar", vecVariant]) {
      const src = kernelSource(cfg.shape, variant, cfg.n, cfg.reps);
      const r = compiler.compile(src);
      if (!r.ok) {
        throw new Error(
          `[${cfg.name}/${variant}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`,
        );
      }
      if (!r.rcVerify?.ok) throw new Error(`[${cfg.name}/${variant}] failed the RC balance check`);
      // The mode's validity law: the vectorized side's IR must carry the
      // pass's window calls (autovec: the len-bound spelling fired; hand:
      // the SIMD spelling is present) and the scalar side's must not.
      const simd = simdNameCount(r.ir);
      if (variant === vecVariant && simd === 0) {
        throw new Error(`[${cfg.name}/${variant}] did not produce any window calls (the ${MODE} shape did not fire)`);
      }
      if (variant === "scalar" && simd !== 0) {
        throw new Error(`[${cfg.name}/${variant}] unexpectedly carries window calls`);
      }
      // The legs key the vectorized side "simd" in both modes.
      out.set(`${cfg.name}/${variant === "scalar" ? "scalar" : "simd"}`, { wasm: r.wasm, bytes: r.wasm.length });
    }
  }
  // The zero-rep bases: one module per (shape, n), the scalar spelling with
  // reps = 0 — the element-wise loop is present but never executes, so the
  // wall is fill + checksum + loop entry, the exact overhead both spellings
  // of the real config carry.
  for (const base of BASE_PAIRS) {
    const src = kernelSource(base.shape, "scalar", base.n, 0);
    const r = compiler.compile(src);
    if (!r.ok) {
      throw new Error(
        `[base ${base.shape}/${base.n}] failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`,
      );
    }
    out.set(`${base.shape}-base-${base.n}`, { wasm: r.wasm, bytes: r.wasm.length, base: true });
  }
  return out;
}

// --- V8 leg ------------------------------------------------------------------

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

async function v8Leg(ALL) {
  const record = {};
  for (const cfg of CONFIGS) {
    const order = ["scalar", "simd", "base"];
    const baseKey = baseNameOf(cfg);
    const sinks = { scalar: [], simd: [], base: [] };
    const runners = {};
    for (const side of order) {
      const wasm = (side === "base" ? ALL.get(baseKey) : ALL.get(`${cfg.name}/${side}`)).wasm;
      let printed = "";
      const instance = await compiler.instantiateRho(wasm.slice(), (text, fd) => {
        if (fd === 1) printed += text;
      });
      const main = instance.exports.main;
      if (typeof main !== "function") throw new Error(`config '${cfg.name}' has no main`);
      const live = () => instance.exports.__rho_live_objects();
      runners[side] = () => {
        printed = "";
        const t0 = performance.now();
        main();
        const ms = performance.now() - t0;
        const alive = live();
        if (alive !== 0) throw new Error(`config '${cfg.name}/${side}' leaked ${alive} object(s)`);
        sinks[side].push(printed);
        return { ms, result: printed };
      };
    }
    for (const r of order) for (let i = 0; i < WARMUPS; i++) {
      try {
        runners[r]();
      } catch (e) {
        throw new Error(`warm-up trap in '${cfg.name}/${r}' (round ${i}): ${e.message}`);
      }
    }
    const times = new Map(order.map((n) => [n, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const name of order) {
        const out = runners[name]();
        times.get(name).push(out.ms);
      }
    }
    for (const side of order) {
      const seen = [...new Set(sinks[side])];
      if (seen.length !== 1) throw new Error(`'${cfg.name}/${side}' answered different outputs across runs`);
    }
    if (sinks.scalar[0] !== sinks.simd[0]) {
      throw new Error(`'${cfg.name}' stdout differs across the spellings (the bit-identity law broke)`);
    }
    const wall = { checksum: sinks.scalar[0].trim() };
    for (const name of order) {
      const runs = times.get(name);
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      const min = Math.min(...batch);
      const reMin = Math.min(...re);
      wall[name] = {
        min_ms: round3(min),
        re_min_ms: round3(reMin),
        churn_ok: reMin <= min * 1.5,
        all: runs.map(round3),
      };
    }
    wall.ratio = round3(wall.simd.min_ms / wall.scalar.min_ms);
    // The kernel-only ratio: both spellings' walls minus the shared zero-rep
    // base (fill + checksum + loop entry), divided element-wise-pass over
    // element-wise-pass. Negative or unbounded results (a base min above a
    // spelling min under load) answer null — the whole-spawn ratio stands.
    const passS = wall.scalar.min_ms - wall.base.min_ms;
    const passV = wall.simd.min_ms - wall.base.min_ms;
    wall.kernel_ratio = passS > 0 && passV > 0 ? round3(passV / passS) : null;
    record[cfg.name] = wall;
  }
  return record;
}

// --- wasmtime leg ------------------------------------------------------------

const WASMTIME_BIN = "/opt/homebrew/bin/wasmtime";

function wasmtimeVersion() {
  const v = spawnSync(WASMTIME_BIN, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  return v.status === 0 ? v.stdout.toString().trim() : undefined;
}

function wasmtimeRun(wasmPath) {
  const proc = spawnSync(WASMTIME_BIN, ["run", wasmPath], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: proc.status, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

let record_startup;
function wasmtimeLeg(ALL) {
  const version = wasmtimeVersion();
  if (version === undefined) return { skipped: "wasmtime not runnable" };
  const dir = mkdtempSync(join(tmpdir(), "vec-ab-"));
  try {
    const paths = new Map();
    for (const [key, mod] of ALL) {
      const p = join(dir, `${key.replace("/", "-")}.wasm`);
      writeFileSync(p, mod.wasm);
      paths.set(key, p);
    }
    // Startup documentation: one trivial module's spawn wall (min of three).
    const emptySrc = "fn main() -> i32 {\n  0\n}";
    const empty = compiler.compile(emptySrc);
    if (empty.ok) {
      const p = join(dir, "empty.wasm");
      writeFileSync(p, empty.wasm);
      const runs = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        wasmtimeRun(p);
        runs.push(performance.now() - t0);
      }
      record_startup = round3(Math.min(...runs));
    }
    const record = { wasmtime: version };
    for (const cfg of CONFIGS) {
      const baseKey = baseNameOf(cfg);
      const reference = {};
      for (const side of ["scalar", "simd", "base"]) {
        const key = side === "base" ? baseKey : `${cfg.name}/${side}`;
        const one = wasmtimeRun(paths.get(key));
        reference[side] = one;
        if (one.status !== 0) throw new Error(`'${cfg.name}/${side}' exited ${one.status}: ${one.stderr}`);
      }
      if (reference.scalar.stdout !== reference.simd.stdout) {
        throw new Error(`'${cfg.name}' stdout differs across the spellings under wasmtime`);
      }
      const times = { scalar: [], simd: [], base: [] };
      for (let round = 0; round < WASMTIME_ROUNDS + 1; round++) {
        for (const side of ["scalar", "simd", "base"]) {
          const key = side === "base" ? baseKey : `${cfg.name}/${side}`;
          const t0 = performance.now();
          const one = wasmtimeRun(paths.get(key));
          const ms = performance.now() - t0;
          if (
            one.status !== reference[side].status ||
            one.stdout !== reference[side].stdout ||
            one.stderr !== reference[side].stderr
          ) {
            throw new Error(`'${cfg.name}/${side}' round ${round} disagreed with its reference run`);
          }
          times[side].push(ms);
        }
      }
      const wall = {};
      for (const side of ["scalar", "simd", "base"]) {
        wall[side] = { min_ms: round3(Math.min(...times[side])), all: times[side].map(round3) };
      }
      wall.ratio = round3(wall.simd.min_ms / wall.scalar.min_ms);
      const passS = wall.scalar.min_ms - wall.base.min_ms;
      const passV = wall.simd.min_ms - wall.base.min_ms;
      wall.kernel_ratio = passS > 0 && passV > 0 ? round3(passV / passS) : null;
      record[cfg.name] = wall;
    }
    return record;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Driver ------------------------------------------------------------------

const ALL = compileAll();
if (args.values.smoke) {
  console.log("smoke: all configs compiled, RC-verified; not timing, not writing");
  process.exit(0);
}

console.log(`machine load at start: ${load0.map((x) => x.toFixed(2)).join(" ")} (10 lanes share this machine; only within-record ratios are claims)`);

let calibration = undefined;
if (MODE === "fixed") {
  const { calibrationReading } = await import(
    pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
  );
  calibration = { before: calibrationReading(), after: undefined };
}

const v8 = await v8Leg(ALL);
const wt = wasmtimeLeg(ALL);
const load1 = osMod.loadavg();

if (calibration !== undefined) {
  const { calibrationReading } = await import(
    pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
  );
  calibration.after = calibrationReading();
  calibration.load1mAfter = Math.round(osMod.loadavg()[0] * 10) / 10;
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: "M4 Pro (macOS, arm64), 10 lanes concurrent — walls provisional, ratios within-record only",
  node: process.version,
  wasmtime: typeof wt === "object" && wt.wasmtime ? wt.wasmtime : undefined,
  wasmtime_startup_ms: record_startup,
  method: MODE === "fixed"
    ? `lab/vec-ab.mjs --mode=fixed — the fixed-array windows' recognizer legs + A/B (the perfopt lane's rank-8 lever, the coverage extension's owed lever): ONE scalar source per config — the frame-slot dispatch loop over a [f32; 16]-class local (hand-indexed maps/reductions/chains, the i32 xor and i64 shift families, the f64x2 width-2 family, the for..in spelling through the loop variable's copy chain) — compiled twice by this compiler, the default build (the pass full-widens the loop into straight-line windows over the frame slots: per window, step member groupGets assembled by splat + replace-lane, the body's lane ops, lane extracts + groupSets; the original loop re-based as the scalar tail) against the features:[] build (the tier off, the plain dispatch loop); the compile-side recognizer legs assert the differential (v128 assembly work on the fired arm, none under the off build — a frame-slot receiver has no memory window and so no rho_simd_* call — and the owed no-go refusals, the N > 16 loop snapshot and the heap struct's inline field, name unsupported call with no v128 work); V8: 3 warm-ups, min-of-${ROUNDS} interleaved rounds + ${GUARD_ROUNDS}-round churn re-check, live-objects==0 per run, stdout bit-equality enforced (same source both arms — a divergence is the pass breaking exactness); wasmtime: min-of-${WASMTIME_ROUNDS} interleaved spawns; a zero-rep base (off-build fill + checksum only) timed as a third interleaved side gives the kernel-only ratio; the fixed-array kernels are SMALL (one 16-element pass per rep), so the loop-entry and checksum overhead rides both arms equally and the whole-spawn ratio is the conservative reading`
    : MODE === "offset"
    ? `lab/vec-ab.mjs --mode=offset — the offset windows' recognizer legs + A/B (the perfwin lane): ONE scalar source per config — the windowed walk over a loop-invariant base (axpy/add/dot offsets at n+8 in 2M-cell arrays; the gemm i-k-j inner walk c[oBase+j] += v * b[bBase+j] over a parameter bound at n=512) — compiled twice by this compiler, the default build (the offset admission fires) against the features:[] build (the tier off, the plain scalar loop); the compile-side recognizer legs assert the differential (window calls on the fired arm, none under the off build, and the misaligned-const-pair and rebound-base refusals carry none and name their reason); V8: 3 warm-ups, min-of-${ROUNDS} interleaved rounds + ${GUARD_ROUNDS}-round churn re-check, live-objects==0 per run, stdout bit-equality enforced (same source both arms — a divergence is the pass breaking exactness); wasmtime: min-of-${WASMTIME_ROUNDS} interleaved spawns; a zero-rep base (off-build fill + checksum only) timed as a third interleaved side gives the kernel-only ratio`
    : MODE === "reduce"
    ? `lab/vec-ab.mjs --mode=reduce — the two-lane reduction families' recognizer legs + A/B (the exact-order chain over the f64x2/i64x2 windows): ONE scalar source per config — the sum/dot fold over Array[f64]/Array[i64] at n=2M and n=256 — compiled twice by this compiler, the len-bound spelling (the counting shape the pass fires on; the reduction rides the two-lane extract chain, the image's lanes chained onto the accumulator in the scalar order) against the const-bound spelling (refused, stays scalar); the compile-side recognizer legs assert the differential (window calls on the fired arm, none under the refused spelling); V8: 3 warm-ups, min-of-${ROUNDS} interleaved rounds + ${GUARD_ROUNDS}-round churn re-check, live-objects==0 per run, stdout bit-equality enforced (same source both arms — a divergence is the extract chain breaking the exact-order law, the reduced VALUE must be bit-identical); wasmtime: min-of-${WASMTIME_ROUNDS} interleaved spawns; a zero-rep base (fill + checksum only) timed as a third interleaved side gives the kernel-only ratio`
    : MODE === "autovec"
    ? `lab/vec-ab.mjs --mode=autovec — the landed pass itself: the same scalar element-wise kernel compiled twice by this compiler, the len-bound spelling (the counting shape the pass fires on) against the const-bound spelling (refused, stays scalar); V8: 3 warm-ups, min-of-${ROUNDS} interleaved rounds + ${GUARD_ROUNDS}-round churn re-check, live-objects==0 per run; wasmtime: min-of-${WASMTIME_ROUNDS} interleaved spawns; a zero-rep base module (fill + checksum only) timed as a third interleaved side gives each config's kernel-only ratio (pass wall over pass wall); stdout bit-equality enforced per config on both engines`
    : `lab/vec-ab.mjs — scalar spelling vs hand-SIMD (typed window) spelling of the same element-wise kernel, same compiler; V8: 3 warm-ups, min-of-${ROUNDS} interleaved rounds + ${GUARD_ROUNDS}-round churn re-check, live-objects==0 per run; wasmtime: min-of-${WASMTIME_ROUNDS} interleaved spawns; a zero-rep base module (fill + checksum only) timed as a third interleaved side gives each config's kernel-only ratio (pass wall over pass wall); stdout bit-equality enforced per config on both engines`,
  load_note: `loadavg start ${load0.map((x) => x.toFixed(2)).join("/")} end ${load1.map((x) => x.toFixed(2)).join("/")}`,
  ...(calibration !== undefined
    ? {
        calibration: {
          before: calibration.before,
          after: calibration.after,
          walls_note:
            calibration.after !== undefined && calibration.after.verdict !== "healthy"
              ? "walls pending-quiet: the after-run calibration reads loaded — only the within-record ratios are claims"
              : "the calibration bracketed the run",
        },
      }
    : {}),
  configs: {},
};

let bigWorstV8 = 0;
let bigWorstWt = 0;
let smallWorstV8 = 0;
let smallWorstWt = 0;
let bigWorstV8K = 0;
let bigWorstWtK = 0;
let smallWorstV8K = 0;
let smallWorstWtK = 0;
let churnClean = true;
for (const cfg of CONFIGS) {
  const row = { n: cfg.n, reps: cfg.reps, v8: v8[cfg.name] };
  if (typeof wt === "object" && wt[cfg.name]) row.wasmtime = wt[cfg.name];
  record.configs[cfg.name] = row;
  const tag = cfg.name.split("-")[1];
  const isBig = tag === "4m" || tag === "1m" || tag === "2m";
  // "Worst" = the highest simd/scalar ratio in the band = the smallest win.
  const krV = row.v8.kernel_ratio;
  const krW = row.wasmtime?.kernel_ratio;
  if (krV === null || krW === null || !row.v8.scalar.churn_ok || !row.v8.simd.churn_ok) churnClean = false;
  if (isBig) {
    bigWorstV8 = Math.max(bigWorstV8, row.v8.ratio);
    if (row.wasmtime) bigWorstWt = Math.max(bigWorstWt, row.wasmtime.ratio);
    if (typeof krV === "number") bigWorstV8K = Math.max(bigWorstV8K, krV);
    if (typeof krW === "number") bigWorstWtK = Math.max(bigWorstWtK, krW);
  } else {
    smallWorstV8 = Math.max(smallWorstV8, row.v8.ratio);
    if (row.wasmtime) smallWorstWt = Math.max(smallWorstWt, row.wasmtime.ratio);
    if (typeof krV === "number") smallWorstV8K = Math.max(smallWorstV8K, krV);
    if (typeof krW === "number") smallWorstWtK = Math.max(smallWorstWtK, krW);
  }
}

if (MODE === "fixed") {
  // The fixed-array summary: every config is a 16-element (or 8) pass per
  // rep — the honest reading is each config's within-record ratio, the
  // whole-spawn wall the conservative bound (the loop-entry, checksum and
  // group-copy overhead rides both arms), and the worst (smallest win)
  // named beside the best.
  const ratios = CONFIGS.map((c) => ({ name: c.name, v8: record.configs[c.name].v8.ratio, wt: record.configs[c.name].wasmtime?.ratio }));
  const worst = ratios.reduce((a, b) => (b.v8 > a.v8 ? b : a));
  const best = ratios.reduce((a, b) => (b.v8 < a.v8 ? b : a));
  record.summary = {
    churn_all_clean: churnClean,
    per_config_ratio_v8: Object.fromEntries(ratios.map((r) => [r.name, r.v8])),
    per_config_ratio_wasmtime: Object.fromEntries(ratios.filter((r) => r.wt !== undefined).map((r) => [r.name, r.wt])),
    worst_v8: { name: worst.name, ratio: round3(worst.v8) },
    best_v8: { name: best.name, ratio: round3(best.v8) },
    reading: "min-of-rounds simd/scalar per config (same source, both arms; a ratio below 1.0 is the widening winning); absolute walls are floors under the sibling lanes' load",
  };
} else {
  record.summary = {
    churn_all_clean: churnClean,
    big_worst_ratio_v8: round3(bigWorstV8),
    big_worst_ratio_wasmtime: round3(bigWorstWt),
    small_worst_ratio_v8: round3(smallWorstV8),
    small_worst_ratio_wasmtime: round3(smallWorstWt),
    big_worst_kernel_ratio_v8: round3(bigWorstV8K),
    big_worst_kernel_ratio_wasmtime: round3(bigWorstWtK),
    small_worst_kernel_ratio_v8: round3(smallWorstV8K),
    small_worst_kernel_ratio_wasmtime: round3(smallWorstWtK),
    go_bar: "big simd/scalar <= 0.667 (>=1.5x) on BOTH engines (kernel-only ratios are the reading; whole-spawn ratios the conservative bound); small within noise of 1.0",
    big_v8_verdict: bigWorstV8K <= 0.667 ? "meets bar" : "below bar",
    big_wasmtime_verdict: bigWorstWtK <= 0.667 ? "meets bar" : "below bar",
  };
}

const outPath = join(args.values.outDir, MODE === "offset" ? "vec-offset.json" : MODE === "autovec" ? "vec-autovec.json" : MODE === "reduce" ? "vec-reduce.json" : MODE === "fixed" ? "vec-fixed.json" : "vec-prize.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 1)}\n`);

console.log("\nconfig             n         V8 whole/kernel     wt whole/kernel      churn");
for (const cfg of CONFIGS) {
  const row = record.configs[cfg.name];
  const fmt = (eng) => {
    const w = row[eng];
    if (!w) return "-";
    const k = w.kernel_ratio === null ? "n/a" : w.kernel_ratio;
    return `${w.ratio}/${k}`;
  };
  const churn = row.v8 ? `${row.v8.scalar.churn_ok ? "ok" : "BAD"}/${row.v8.simd.churn_ok ? "ok" : "BAD"}` : "-";
  console.log(`${cfg.name.padEnd(18)} ${String(cfg.n).padEnd(9)} ${fmt("v8").padEnd(19)} ${fmt("wasmtime").padEnd(20)} ${churn}`);
}
console.log(`\nsummary: ${JSON.stringify(record.summary)}`);
console.log(`record: ${outPath}`);
