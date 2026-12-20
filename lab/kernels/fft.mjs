/**
 * Iterative radix-2 Cooley-Tukey FFT over f64 re/im arrays — the JavaScript
 * reference implementation.
 *
 * Same algorithm and statement order as `fft.rho`, butterfly by butterfly.
 * The twiddle table is built without trig (wasm has no transcendentals and
 * a software sin/cos is not bit-identical across hosts): sqrt half-angle
 * bisection from the exact quarter turn plus the angle-doubling identities.
 * `Math.sqrt` is correctly rounded like wasm's `f64.sqrt`, and every other
 * operation is a single IEEE-754 add/mul/sub, so the two implementations
 * produce bit-identical transforms.
 *
 * Each run self-checks the machinery at n = 8 against a direct O(n^2) DFT
 * of the same input (max abs diff < 1e-9, enforced with a thrown error —
 * the rho side traps through assert). The check sits inside the timed unit
 * on both sides.
 *
 * Checksum: the raw f64 bit patterns of all outputs summed with 64-bit
 * wrap. JavaScript has no i64 wrap, so the sum is kept as two exact 32-bit
 * halves (read through a DataView; every intermediate is below 2^53, so no
 * rounding ever happens) and reassembled as a BigInt — the same modular
 * value rho's i64 accumulation produces.
 */

const DV = new DataView(new ArrayBuffer(8));
const TWO_32 = 4294967296;

/** The n/2-entry twiddle table w[k] = e^(-2*pi*i*k/n), n a power of two >= 4. */
export function fillTwiddles(n, wRe, wIm) {
  let t = 0;
  let m = n;
  while (m > 1) {
    m = m >> 1;
    t += 1;
  }
  let c = 0.0;
  let s = 1.0;
  for (let h = 0; h < t - 2; h++) {
    // Both halves read the current cos; the pair updates together.
    const c2 = Math.sqrt((1.0 + c) * 0.5);
    const s2 = Math.sqrt((1.0 - c) * 0.5);
    c = c2;
    s = s2;
  }
  const wr = c;
  const wi = 0.0 - s;
  wRe.push(1.0);
  wIm.push(0.0);
  for (let k = 1; k < n / 2; k++) {
    if ((k & 1) === 0) {
      // w[k] = w[k/2]^2 (angle doubling: cos^2 - sin^2, 2*cos*sin).
      const a = wRe[k / 2];
      const b = wIm[k / 2];
      wRe.push(a * a - b * b);
      wIm.push(2.0 * a * b);
    } else {
      // w[k] = w[k-1] * omega, one complex multiply.
      const pr = wRe[k - 1];
      const pi = wIm[k - 1];
      wRe.push(pr * wr - pi * wi);
      wIm.push(pr * wi + pi * wr);
    }
  }
}

/** The forward transform in place (DIT): bit reversal, then butterflies. */
export function fft(re, im, wRe, wIm) {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while ((j & bit) !== 0) {
      j = j ^ bit;
      bit = bit >> 1;
    }
    j = j ^ bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let i2 = 0; i2 < n; i2 += len) {
      for (let j2 = 0; j2 < half; j2++) {
        const k = j2 * step;
        const wr = wRe[k];
        const wi = wIm[k];
        const ip = i2 + j2 + half;
        const xr = re[ip];
        const xi = im[ip];
        const tr = xr * wr - xi * wi;
        const ti = xr * wi + xi * wr;
        const ar = re[i2 + j2];
        const ai = im[i2 + j2];
        re[ip] = ar - tr;
        im[ip] = ai - ti;
        re[i2 + j2] = ar + tr;
        im[i2 + j2] = ai + ti;
      }
    }
  }
}

/** The machinery check: fft(8) against the direct O(n^2) DFT of the same input. */
export function selfCheck() {
  const n = 8;
  const halfN = n / 2;
  const SAMPLE_SCALE = 1.0 / 8388608.0;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  let state = 42 | 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    re[i] = ((state >> 8) & 16777215) * SAMPLE_SCALE - 1.0;
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    im[i] = ((state >> 8) & 16777215) * SAMPLE_SCALE - 1.0;
  }
  const wRe = [];
  const wIm = [];
  fillTwiddles(n, wRe, wIm);
  const dRe = new Float64Array(n);
  const dIm = new Float64Array(n);
  const ONE = 1.0;
  const NEG_ONE = 0.0 - 1.0;
  for (let k = 0; k < n; k++) {
    let sr = 0.0;
    let si = 0.0;
    for (let j = 0; j < n; j++) {
      // The table holds n/2 entries; e^(-2*pi*i*(m + n/2)/n) = -w[m] folds
      // the upper half onto a sign flip.
      const idx = (j * k) & 7;
      const sgn = idx < halfN ? ONE : NEG_ONE;
      const wr = wRe[idx - (idx & halfN)] * sgn;
      const wi = wIm[idx - (idx & halfN)] * sgn;
      const xr = re[j];
      const xi = im[j];
      sr = sr + (xr * wr - xi * wi);
      si = si + (xr * wi + xi * wr);
    }
    dRe[k] = sr;
    dIm[k] = si;
  }
  fft(re, im, wRe, wIm);
  // Sum of squared deviations: a single NaN latches (a max would not),
  // and any real disagreement swamps the ulp-level noise.
  let diffSum = 0.0;
  for (let k2 = 0; k2 < n; k2++) {
    const dr = dRe[k2] - re[k2];
    const di = dIm[k2] - im[k2];
    diffSum = diffSum + dr * dr;
    diffSum = diffSum + di * di;
  }
  if (!(diffSum < 1e-18)) {
    throw new Error(`fft kernel: the n=8 transform disagrees with the direct DFT (diffSum ${diffSum})`);
  }
}

/**
 * LCG input, the n = 8 self-check, the transform of n points, and the
 * wrapped-64-bit sum of the output bit patterns as a BigInt.
 */
export function checksum(nPoints) {
  const SAMPLE_SCALE = 1.0 / 8388608.0;
  const re = new Float64Array(nPoints);
  const im = new Float64Array(nPoints);
  let state = 20260117 | 0;
  for (let i = 0; i < nPoints; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    re[i] = ((state >> 8) & 16777215) * SAMPLE_SCALE - 1.0;
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    im[i] = ((state >> 8) & 16777215) * SAMPLE_SCALE - 1.0;
  }
  selfCheck();
  const wRe = [];
  const wIm = [];
  fillTwiddles(nPoints, wRe, wIm);
  fft(re, im, wRe, wIm);
  // The wrapped-64-bit sum, exact in two 32-bit halves.
  let lo = 0;
  let hi = 0;
  for (let k = 0; k < nPoints; k++) {
    DV.setFloat64(0, re[k], true);
    lo += DV.getUint32(0, true);
    hi += DV.getUint32(4, true);
    if (lo >= TWO_32) {
      lo -= TWO_32;
      hi += 1;
    }
    if (hi >= TWO_32) {
      hi -= TWO_32;
    }
    DV.setFloat64(0, im[k], true);
    lo += DV.getUint32(0, true);
    hi += DV.getUint32(4, true);
    if (lo >= TWO_32) {
      lo -= TWO_32;
      hi += 1;
    }
    if (hi >= TWO_32) {
      hi -= TWO_32;
    }
  }
  return BigInt(hi) * BigInt(TWO_32) + BigInt(lo);
}
