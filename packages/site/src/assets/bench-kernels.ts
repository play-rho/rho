/**
 * The live bench's JavaScript twins (the /bench page's "rho vs JavaScript,
 * in your browser" section): one hand-written JavaScript implementation per
 * rho kernel, written to the SAME algorithmic shape as the lab's rho source
 * — the same loop bodies, the same shared 32-bit LCG, the same memory
 * layout through typed arrays, the same operation order — so the live ratio
 * measures the two languages, not algorithmic cleverness. The scalar twins
 * are the performance lab's own reference implementations
 * (`lab/kernels/<name>.mjs`) carried over unchanged; `firSimd` is the
 * four-lane twin of `lab/kernels/fir-simd.rho`, mirroring its shape (four
 * outputs per step, per-lane op order identical to the scalar twin, the
 * scalar body as the tail).
 *
 * Sizes arrive as arguments in the lab registry's `sizeKeys` order, so one
 * compiled twin serves both the small-size correctness gate and the
 * default-size timed runs. Checksums are exact (integer, or bit-exact f32
 * patterns summed below 2^53 — except fnv's 64-bit digest, which is a
 * BigInt), so the gate compares them as signed-i64 decimal strings and a
 * divergence is a real bug, never rounding noise.
 *
 * This module bundles into the bench worker only (live-worker.ts): nothing
 * here runs on the page thread.
 */

/** A kernel checksum: exact as a number, or fnv's 64-bit digest as a BigInt. */
export type Checksum = number | bigint;

/** One kernel's twins, keyed by the lab registry's kernel names. */
export interface KernelTwins {
  scalar: (sizes: number[]) => Checksum;
  /** Present only where a SIMD rho variant exists (fir). */
  simd?: (sizes: number[]) => Checksum;
}

/** The signed-i64 decimal reading of a checksum — the form every comparison uses. */
export function checksumString(value: Checksum): string {
  return typeof value === "bigint"
    ? BigInt.asIntN(64, value).toString()
    : BigInt(Math.round(value)).toString();
}

// ---------------------------------------------------------------------------
// mandel — Mandelbrot escape counts, f64 (lab/kernels/mandel.rho)
// ---------------------------------------------------------------------------

function mandel(width: number, height: number, maxIter: number): number {
  let sum = 0;
  const dx = 3.0 / width;
  const dy = 2.25 / height;
  for (let py = 0; py < height; py++) {
    const cy = -1.125 + py * dy;
    for (let px = 0; px < width; px++) {
      const cx = -2.0 + px * dx;
      let x = 0.0;
      let y = 0.0;
      let x2 = 0.0;
      let y2 = 0.0;
      let iter = 0;
      while (iter < maxIter && x2 + y2 <= 4.0) {
        y = 2.0 * x * y + cy;
        x = x2 - y2 + cx;
        x2 = x * x;
        y2 = y * y;
        iter += 1;
      }
      sum += iter;
    }
  }
  return sum;
}

// ---------------------------------------------------------------------------
// fir — 32-tap FIR filter, f32 (lab/kernels/fir.rho)
// ---------------------------------------------------------------------------

const FIR_TAPS = 32;
const FIR_SAMPLE_SCALE = Math.fround(1.0 / 8388608.0); // 2^-23
const FIR_COEFF_SCALE = Math.fround(1.0 / 524288.0); // 2^-19

const FIR_BITS_VIEW = new DataView(new ArrayBuffer(4));

/** The raw IEEE-754 bit pattern of one f32 value, as an unsigned 32-bit number. */
function f32Bits(x: number): number {
  FIR_BITS_VIEW.setFloat32(0, x);
  return FIR_BITS_VIEW.getUint32(0);
}

/** The samples and coefficients both fir twins filter: the shared LCG, exact f32 values. */
function firInputs(nSamples: number): { samples: Float32Array; coeffs: Float32Array } {
  const total = nSamples + FIR_TAPS - 1;
  // Samples in [-1, 1): (state >>> 8) * 2^-23 - 1, all steps exact.
  const samples = new Float32Array(total);
  let state = 123456789 | 0;
  for (let i = 0; i < total; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    samples[i] = Math.fround(Math.fround(u * FIR_SAMPLE_SCALE) - 1.0);
  }
  // Coefficients in [-1, 1): (n - 2^19) * 2^-19, all steps exact.
  const coeffs = new Float32Array(FIR_TAPS);
  let cstate = 987654321 | 0;
  for (let k = 0; k < FIR_TAPS; k++) {
    cstate = (Math.imul(cstate, 1664525) + 1013904223) | 0;
    const n = (cstate >> 12) & 1048575;
    coeffs[k] = Math.fround(Math.fround(n - 524288) * FIR_COEFF_SCALE);
  }
  return { samples, coeffs };
}

function fir(nSamples: number): number {
  const { samples, coeffs } = firInputs(nSamples);
  const total = samples.length;
  let sum = 0;
  for (let idx = FIR_TAPS - 1; idx < total; idx++) {
    let acc = 0.0;
    for (let k = 0; k < FIR_TAPS; k++) {
      acc = Math.fround(acc + Math.fround(coeffs[k]! * samples[idx - k]!));
    }
    sum += f32Bits(acc);
  }
  return sum;
}

/**
 * The four-lane twin of `lab/kernels/fir-simd.rho`: four outputs per step,
 * one accumulator per lane, the per-lane op order the scalar twin's exactly
 * (acc starts at 0.0, then acc += c * x with the tap index ascending), and
 * the lane reads consumed in ascending order — the outputs' order. The
 * window read is a four-element slice of the same Float32Array, which is
 * what `loadF32x4` compiles to on the rho side.
 */
function firSimd(nSamples: number): number {
  const { samples, coeffs } = firInputs(nSamples);
  const total = samples.length;
  const acc = new Float32Array(4);
  let sum = 0;
  let idx = FIR_TAPS - 1;
  while (idx + 4 <= total) {
    acc[0] = 0.0;
    acc[1] = 0.0;
    acc[2] = 0.0;
    acc[3] = 0.0;
    for (let k = 0; k < FIR_TAPS; k++) {
      const c = coeffs[k]!;
      const base = idx - k;
      for (let lane = 0; lane < 4; lane++) {
        acc[lane] = Math.fround(acc[lane]! + Math.fround(c * samples[base + lane]!));
      }
    }
    sum += f32Bits(acc[0]!);
    sum += f32Bits(acc[1]!);
    sum += f32Bits(acc[2]!);
    sum += f32Bits(acc[3]!);
    idx += 4;
  }
  // The scalar tail: whatever the four-lane main loop cannot cover (zero
  // iterations at every lab size — all are multiples of 4).
  while (idx < total) {
    let a = 0.0;
    for (let k = 0; k < FIR_TAPS; k++) {
      a = Math.fround(a + Math.fround(coeffs[k]! * samples[idx - k]!));
    }
    sum += f32Bits(a);
    idx += 1;
  }
  return sum;
}

// ---------------------------------------------------------------------------
// luma — luma reduce over RGBA8, integer weights (lab/kernels/luma.rho)
// ---------------------------------------------------------------------------

function luma(width: number, height: number, frames: number): number {
  const pixels = width * height;
  const buf = new Uint8Array(pixels * 4);
  let sum = 0;
  for (let f = 0; f < frames; f++) {
    let state = (123456789 + Math.imul(f, 40503)) | 0;
    for (let i = 0; i < buf.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) | 0;
      buf[i] = (state >> 16) & 0xff;
    }
    for (let p = 0; p < pixels; p++) {
      const base = p * 4;
      const r = buf[base]!;
      const g = buf[base + 1]!;
      const b = buf[base + 2]!;
      sum += Math.floor((r * 299 + g * 587 + b * 114) / 1000);
    }
  }
  return sum;
}

// ---------------------------------------------------------------------------
// fnv — FNV-1a 64 over a pseudo-random byte buffer (lab/kernels/fnv.rho)
// ---------------------------------------------------------------------------

const FNV_PRIME_LO = 435; // the prime's low term: 1099511628211 = 2^40 + 435
const FNV_TWO_32 = 4294967296;

function fnv(nBytes: number): bigint {
  let hi = 0xcbf29ce4 >>> 0; // FNV offset basis 0xcbf29ce484222325,
  let lo = 0x84222325 >>> 0; // split into 32-bit halves
  // Seed 123456790 was fixed once at baseline time: it keeps the digest
  // below 2^63 at every lab size, so the signed i64 print everywhere is the
  // same digits.
  let state = 123456790 | 0;
  for (let i = 0; i < nBytes; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    const byte = (state >> 16) & 0xff;
    // xor into the low byte of the 64-bit state
    lo = (lo ^ byte) >>> 0;
    // hash * 1099511628211 mod 2^64, decomposed over the sparse prime:
    // x * 2^40 mod 2^64 moves the low 24 bits of lo up to bits 40..63;
    // x * 435 mod 2^64 stays exact in plain numbers (every product < 2^53).
    const c1hi = ((lo & 0xffffff) << 8) >>> 0;
    const mHi = (hi * FNV_PRIME_LO) % FNV_TWO_32;
    const mLoFull = lo * FNV_PRIME_LO;
    const mLo = mLoFull % FNV_TWO_32;
    const mCarry = Math.floor(mLoFull / FNV_TWO_32);
    hi = (c1hi + mHi + mCarry) % FNV_TWO_32;
    lo = mLo;
  }
  return (BigInt(hi) << 32n) | BigInt(lo >>> 0);
}

/**
 * The twins by lab kernel name. The order of a kernel's size arguments is
 * the lab registry's `sizeKeys` (mandel: width,height,max_iter; fir:
 * n_samples; luma: width,height,frames; fnv: n_bytes): the adapters here
 * name that order once, and the worker maps the generated size objects
 * through `sizeKeys` before calling.
 */
export const TWINS: Readonly<Record<string, KernelTwins>> = {
  mandel: {
    scalar: ([width, height, maxIter]) => mandel(width!, height!, maxIter!),
  },
  fir: {
    scalar: ([nSamples]) => fir(nSamples!),
    simd: ([nSamples]) => firSimd(nSamples!),
  },
  luma: {
    scalar: ([width, height, frames]) => luma(width!, height!, frames!),
  },
  fnv: {
    scalar: ([nBytes]) => fnv(nBytes!),
  },
};
