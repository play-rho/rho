/**
 * Separable box-then-bilinear downscale of a synthetic RGBA buffer — the
 * JavaScript reference implementation (1024x1024 -> 256x256).
 *
 * Same algorithm and statement order as `resize.rho`: a separable box pass
 * (factor 2, (a + b + 1) >> 1 per byte pair, horizontal then vertical), then
 * a bilinear pass shaped like std/image's `resizeBilinear` — the sample
 * mapping src = (dst + 0.5) * srcSize / dstSize - 0.5, clamped at the edges,
 * precomputed column tables, the four weights, and the byte rounding half up
 * (Math.trunc(v + 0.5), clampByte's law; the values are always in
 * [0, 255.5], so the truncation never leaves byte range). All bilinear
 * arithmetic is plain f64 in a fixed statement order, so the two
 * implementations agree bit for bit.
 *
 * Each run self-checks the machinery on a fixed hand-checkable 4x4 taken to
 * 1x1 (the expectation spelled out channel by channel, box rounding by hand
 * then the exact quarter-weight average) — the check sits inside the timed
 * unit on both sides, enforced with a thrown error (the rho side traps
 * through assert).
 *
 * Checksum: the sum of the final RGBA bytes — every intermediate is a small
 * integer, exact in a JavaScript number.
 */

export function boxDown2(src, sw, sh) {
  const hw = sw / 2;
  const mid = new Uint8Array(hw * sh * 4);
  let mi = 0;
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x2 = 0; x2 < hw; x2++) {
      const base = (row + x2 * 2) * 4;
      for (let c = 0; c < 4; c++) {
        mid[mi] = (src[base + c] + src[base + 4 + c] + 1) >> 1;
        mi += 1;
      }
    }
  }
  const hh = sh / 2;
  const out = new Uint8Array(hw * hh * 4);
  let oi = 0;
  for (let y2 = 0; y2 < hh; y2++) {
    const rowA = y2 * 2 * hw;
    const rowB = (y2 * 2 + 1) * hw;
    for (let x = 0; x < hw; x++) {
      const baseA = (rowA + x) * 4;
      const baseB = (rowB + x) * 4;
      for (let c = 0; c < 4; c++) {
        out[oi] = (mid[baseA + c] + mid[baseB + c] + 1) >> 1;
        oi += 1;
      }
    }
  }
  return out;
}

export function bilinearResize(src, sw, sh, w2, h2) {
  const out = new Uint8Array(w2 * h2 * 4);
  let oi = 0;
  const xs0 = new Int32Array(w2);
  const xs1 = new Int32Array(w2);
  const fx = new Float64Array(w2);
  const lastX = sw - 1;
  for (let x = 0; x < w2; x++) {
    const s = (x + 0.5) * sw / w2 - 0.5;
    const sc = s < 0.0 ? 0.0 : (s > lastX ? lastX : s);
    const x0 = Math.trunc(sc);
    xs0[x] = x0;
    xs1[x] = x0 + 1 > sw - 1 ? sw - 1 : x0 + 1;
    fx[x] = sc - x0;
  }
  const lastY = sh - 1;
  for (let y = 0; y < h2; y++) {
    const s = (y + 0.5) * sh / h2 - 0.5;
    const sc = s < 0.0 ? 0.0 : (s > lastY ? lastY : s);
    const y0 = Math.trunc(sc);
    const y1 = y0 + 1 > sh - 1 ? sh - 1 : y0 + 1;
    const fy = sc - y0;
    const row0 = y0 * sw * 4;
    const row1 = y1 * sw * 4;
    for (let x2 = 0; x2 < w2; x2++) {
      const col0 = xs0[x2] * 4;
      const col1 = xs1[x2] * 4;
      const gx = fx[x2];
      const w00 = (1.0 - gx) * (1.0 - fy);
      const w01 = gx * (1.0 - fy);
      const w10 = (1.0 - gx) * fy;
      const w11 = gx * fy;
      const p00 = row0 + col0;
      const p01 = row0 + col1;
      const p10 = row1 + col0;
      const p11 = row1 + col1;
      for (let c = 0; c < 4; c++) {
        const v = w00 * src[p00 + c] +
          w01 * src[p01 + c] +
          w10 * src[p10 + c] +
          w11 * src[p11 + c];
        out[oi] = Math.trunc(v + 0.5);
        oi += 1;
      }
    }
  }
  return out;
}

export function selfCheck() {
  const src = new Uint8Array(4 * 4 * 4);
  let si = 0;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      for (let c = 0; c < 4; c++) {
        src[si] = (y * 4 + x) * 8 + c * 40 + 11;
        si += 1;
      }
    }
  }
  const half = boxDown2(src, 4, 4);
  const out = bilinearResize(half, 2, 2, 1, 1);
  for (let c = 0; c < 4; c++) {
    const a0 = ((c * 40 + 11) + (8 + c * 40 + 11) + 1) >> 1;
    const a1 = ((16 + c * 40 + 11) + (24 + c * 40 + 11) + 1) >> 1;
    const a2 = ((32 + c * 40 + 11) + (40 + c * 40 + 11) + 1) >> 1;
    const a3 = ((48 + c * 40 + 11) + (56 + c * 40 + 11) + 1) >> 1;
    const b0 = ((64 + c * 40 + 11) + (72 + c * 40 + 11) + 1) >> 1;
    const b1 = ((80 + c * 40 + 11) + (88 + c * 40 + 11) + 1) >> 1;
    const b2 = ((96 + c * 40 + 11) + (104 + c * 40 + 11) + 1) >> 1;
    const b3 = ((112 + c * 40 + 11) + (120 + c * 40 + 11) + 1) >> 1;
    const expBox00 = (a0 + a2 + 1) >> 1;
    const expBox01 = (a1 + a3 + 1) >> 1;
    const expBox10 = (b0 + b2 + 1) >> 1;
    const expBox11 = (b1 + b3 + 1) >> 1;
    const sum4 = expBox00 + expBox01 + expBox10 + expBox11;
    const expected = Math.trunc(sum4 * 0.25 + 0.5);
    if (out[c] !== expected) {
      throw new Error(`resize kernel: the 4x4 -> 1x1 self-check disagrees with the hand computation (channel ${c}: got ${out[c]}, want ${expected})`);
    }
  }
}

/**
 * LCG source, the 4x4 self-check, box, bilinear, and the sum of the final
 * RGBA bytes.
 */
export function checksum(width, height) {
  const len = width * height * 4;
  const src = new Uint8Array(len);
  let state = 987654321 | 0;
  for (let i = 0; i < len; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    src[i] = (state >> 16) & 255;
  }
  selfCheck();
  const half = boxDown2(src, width, height);
  const out = bilinearResize(half, width / 2, height / 2, width / 4, height / 4);
  let sum = 0;
  for (let i2 = 0; i2 < out.length; i2++) {
    sum += out[i2];
  }
  return sum;
}
