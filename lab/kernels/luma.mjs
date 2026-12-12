/**
 * Luma reduce over an RGBA8 buffer — the JavaScript reference
 * implementation.
 *
 * One buffer is filled once (rho pre-pushes its Array[byte] for the same
 * effect), then each frame is rewritten in place from the shared LCG and
 * reduced. Luma uses BT.601 weights scaled by 1000 with truncating integer
 * division; every intermediate fits in 32 bits and is non-negative, so all
 * three implementations agree exactly.
 *
 * Checksum: the sum of the luma bytes over every frame. Exact integer.
 */

export function checksum(width, height, frames) {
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
      const r = buf[base];
      const g = buf[base + 1];
      const b = buf[base + 2];
      sum += Math.floor((r * 299 + g * 587 + b * 114) / 1000);
    }
  }
  return sum;
}
