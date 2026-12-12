/**
 * 32-tap FIR filter over f32 samples — the JavaScript reference
 * implementation.
 *
 * JavaScript numbers are f64, so every f32 operation goes through
 * Math.fround to get the rounding the wasm f32 instructions (rho, Rust)
 * have for free. The op order must stay identical across the three
 * implementations or the outputs stop being bit-identical.
 *
 * Checksum: the sum over outputs of the raw f32 bit patterns (read as u32
 * through a DataView). Inputs and coefficients are exact f32 values (small
 * integers times powers of two), generated from the shared LCG, so the sum
 * is an exact integer below 2^53.
 */

const TAPS = 32;
const SAMPLE_SCALE = Math.fround(1.0 / 8388608.0); // 2^-23
const COEFF_SCALE = Math.fround(1.0 / 524288.0); // 2^-19

const BIT_VIEW = new DataView(new ArrayBuffer(4));

/** The raw IEEE-754 bit pattern of one f32 value, as an unsigned 32-bit number. */
export function f32Bits(x) {
  BIT_VIEW.setFloat32(0, x);
  return BIT_VIEW.getUint32(0);
}

export function checksum(nSamples) {
  const total = nSamples + TAPS - 1;

  // Samples in [-1, 1): (state >>> 8) * 2^-23 - 1, all steps exact.
  const samples = new Float32Array(total);
  let state = 123456789 | 0;
  for (let i = 0; i < total; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    samples[i] = Math.fround(Math.fround(u * SAMPLE_SCALE) - 1.0);
  }

  // Coefficients in [-1, 1): (n - 2^19) * 2^-19, all steps exact.
  const coeffs = new Float32Array(TAPS);
  let cstate = 987654321 | 0;
  for (let k = 0; k < TAPS; k++) {
    cstate = (Math.imul(cstate, 1664525) + 1013904223) | 0;
    const n = (cstate >> 12) & 1048575;
    coeffs[k] = Math.fround(Math.fround(n - 524288) * COEFF_SCALE);
  }

  let sum = 0;
  for (let idx = TAPS - 1; idx < total; idx++) {
    let acc = 0.0;
    for (let k = 0; k < TAPS; k++) {
      acc = Math.fround(acc + Math.fround(coeffs[k] * samples[idx - k]));
    }
    sum += f32Bits(acc);
  }
  return sum;
}
