/**
 * The census's JavaScript arms: the hand-written TypedArray loops every
 * rho arm is judged against, plus the shared deterministic input
 * generation and the checksum helpers both sides agree on.
 *
 * Laws the JS arms keep (the same lines the rho drivers keep):
 * - The SAME 32-bit LCG fills every input (`state = state * 1664525 +
 *   1013904223`, wrapping i32; byte samples `(state >>> 16) & 255`),
 *   mirrored by the rho driver's fill helpers line for line.
 * - The JS twin of a row does the whole row's work: an allocating rho
 *   call's twin allocates its fresh output per pass inside the timed
 *   span; an Into call's twin writes into a preallocated output.
 * - f32 rows accumulate with `Math.fround` at every step, so the JS
 *   chain is the same f32 chain the rho f32 row spells; f64 rows
 *   accumulate in double order; integer rows accumulate exactly.
 * - No absolute wall leaves this module: the caller times each twin per
 *   round and ratios are taken within a record only.
 */

import { performance } from "node:perf_hooks";

/** One LCG step, wrapping i32 (the lab's shared generator). */
export function lcgStep(state) {
  return (Math.imul(state, 1664525) + 1013904223) | 0;
}

/** The u16 sample `(state >> 8) & 65535` the float fills divide down from. */
function u16At(state) {
  return (state >> 8) & 65535;
}

/**
 * Fill a Float64Array/Float32Array with the float LCG plan:
 * `v = u16 / div - 1 + shift` (exact in f32, exact in f64 for the
 * power-of-two divisors every plan names).
 * `shift`/`div` come from the row's fill plan (`{shift, div}`); the
 * sqrt/ln rows shift into a domain where every function is finite.
 */
export function fillFloat(arr, n, seed, shift = 0.0, div = 32768.0) {
  let state = seed | 0;
  for (let i = 0; i < n; i++) {
    state = lcgStep(state);
    const v = u16At(state) / div - 1.0 + shift;
    arr[i] = arr instanceof Float32Array ? Math.fround(v) : v;
  }
  return arr;
}

/** Apply one fill plan to a float array: "lcg", {shift, div},
 * {const: v}, or "nearOne" (the product rows' plan). */
export function applyPlan(arr, n, seed, plan) {
  if (plan === "lcg" || plan === undefined) return fillFloat(arr, n, seed);
  if (plan === "lcgByte") return fillByte(arr, n, seed);
  if (plan === "nearOne") return fillFloat(arr, n, seed, 1.0, 33554432.0);
  if (plan.const !== undefined) {
    arr.fill(arr instanceof Float32Array ? Math.fround(plan.const) : plan.const);
    return arr;
  }
  return fillFloat(arr, n, seed, plan.shift ?? 0.0, plan.div ?? 32768.0);
}

/** Fill an Int32Array with `u16 - 32768`. */
export function fillI32(arr, n, seed) {
  let state = seed | 0;
  for (let i = 0; i < n; i++) {
    state = lcgStep(state);
    arr[i] = u16At(state) - 32768;
  }
  return arr;
}

/** Fill a Uint8Array with `(state >>> 16) & 255`. */
export function fillByte(arr, n, seed) {
  let state = seed | 0;
  for (let i = 0; i < n; i++) {
    state = lcgStep(state);
    arr[i] = (state >>> 16) & 255;
  }
  return arr;
}

/** Exact f16 decode through the bit math (normals re-bias, subnormals
 * normalize through the exact value, NaNs answer the canonical quiet
 * NaN) — the compiler's inline lowering's law. */
export function decodeF16(h) {
  const signBit = (h & 0x8000) !== 0;
  const exp = (h >> 10) & 31;
  const man = h & 1023;
  if (exp === 0) {
    if (man === 0) return signBit ? -0.0 : 0.0;
    const v = Math.fround(man * 2 ** -24);
    return signBit ? -v : v;
  }
  if (exp === 31) {
    if (man === 0) return signBit ? -Infinity : Infinity;
    return NaN;
  }
  const v = bitsToF32(((exp - 15 + 127) << 23) | (man << 13));
  return signBit ? -v : v;
}

export function encodeF16(x) {
  return encodeF16Bits(x);
}

export function decodeBf16(h) {
  return decodeBf16Bits(h);
}

export function encodeBf16(x) {
  return encodeBf16Bits(x);
}

/** The f32 bit pattern of a JS number as an unsigned i32. */
const f32Scratch = new Float32Array(1);
const i32Scratch = new Int32Array(f32Scratch.buffer);
export function float32Bits(x) {
  f32Scratch[0] = Math.fround(x);
  return i32Scratch[0] >>> 0;
}
export function bitsToF32(bits) {
  i32Scratch[0] = bits | 0;
  return f32Scratch[0];
}

// ---- exact transcriptions of kernels/convert's f8 codecs (bit-for-bit) ----

export function decodeF8e4m3(b) {
  const bits = b & 255;
  const sign = (bits >> 7) & 1;
  const exp = (bits >> 3) & 15;
  const man = bits & 7;
  let pat = 0;
  if (exp === 0) {
    if (man !== 0) {
      const k = man >= 4 ? 2 : man >= 2 ? 1 : 0;
      pat = ((118 + k) << 23) | ((man << (23 - k)) & 0x7fffff);
    }
  } else if (exp === 15 && man === 7) {
    pat = 0x7fc00000;
  } else {
    pat = ((exp + 120) << 23) | (man << 20);
  }
  return bitsToF32(pat | (sign << 31));
}

export function encodeF8e4m3(x) {
  const word = float32Bits(x) | 0;
  const sign = (word >> 31) & 1;
  const absBits = word & 0x7fffffff;
  const exp = absBits >> 23;
  const mant = absBits & 0x7fffff;
  let pat = 0;
  if (exp === 255) {
    pat = 0x7f;
  } else if (exp >= 121) {
    const q = mant >> 20;
    const rem = mant & 0xfffff;
    let q3 = q;
    if (rem > 0x80000 || (rem === 0x80000 && (q & 1) === 1)) q3 += 1;
    let e4 = exp - 120;
    if (q3 === 8) {
      q3 = 0;
      e4 += 1;
    }
    if (e4 > 15 || (e4 === 15 && q3 === 7)) {
      pat = 0x7f;
    } else {
      pat = (e4 << 3) | q3;
    }
  } else if (exp >= 117) {
    const m = mant | 0x800000;
    const sh = 141 - exp;
    const q = m >>> sh;
    const rem = m & ((1 << sh) - 1);
    const half = 1 << (sh - 1);
    let qq = q;
    if (rem > half || (rem === half && (q & 1) === 1)) qq += 1;
    pat = qq >= 8 ? 8 : qq;
  }
  return (pat | (sign << 7)) & 255;
}

export function decodeF8e5m2(b) {
  const bits = b & 255;
  const sign = (bits >> 7) & 1;
  const exp = (bits >> 2) & 31;
  const man = bits & 3;
  let pat = 0;
  if (exp === 0) {
    if (man !== 0) {
      const k = man >= 2 ? 1 : 0;
      pat = ((111 + k) << 23) | ((man << (23 - k)) & 0x7fffff);
    }
  } else if (exp === 31) {
    pat = man === 0 ? 0x7f800000 : 0x7fc00000;
  } else {
    pat = ((exp + 112) << 23) | (man << 21);
  }
  return bitsToF32(pat | (sign << 31));
}

export function encodeF8e5m2(x) {
  const word = float32Bits(x) | 0;
  const sign = (word >> 31) & 1;
  const absBits = word & 0x7fffffff;
  const exp = absBits >> 23;
  const mant = absBits & 0x7fffff;
  let pat = 0;
  if (exp === 255) {
    pat = 0x7c;
  } else if (exp >= 114) {
    const q = mant >> 21;
    const rem = mant & 0x1fffff;
    let q2 = q;
    if (rem > 0x100000 || (rem === 0x100000 && (q & 1) === 1)) q2 += 1;
    let e5 = exp - 112;
    if (q2 === 4) {
      q2 = 0;
      e5 += 1;
    }
    if (e5 > 30) {
      pat = 0x7c;
    } else {
      pat = (e5 << 2) | q2;
    }
  } else if (exp >= 110) {
    const m = mant | 0x800000;
    const sh = 134 - exp;
    const q = m >>> sh;
    const rem = m & ((1 << sh) - 1);
    const half = 1 << (sh - 1);
    let qq = q;
    if (rem > half || (rem === half && (q & 1) === 1)) qq += 1;
    pat = qq >= 4 ? 4 : qq;
  }
  return (pat | (sign << 7)) & 255;
}

// ---- the f16/bf16 pairs, exactly the inline lowering's law ----

/** Exact f16 decode through the bit math — the same law `decodeF16`
 * spells; kept as the alias target the census rows call. */
export function decodeF16Bits(h) {
  return decodeF16(h);
}

/** Exact bf16 decode: a 16-bit left shift of the pattern (every bf16
 * value is an f32 value); the NaNs answer the canonical quiet NaN. */
export function decodeBf16Bits(h) {
  const sign = (h & 0x8000) << 16;
  const exp = (h >> 7) & 255;
  const man = h & 127;
  if (exp === 255 && man !== 0) return bitsToF32(sign | 0x7fc00000);
  return bitsToF32(sign | (exp << 23) | (man << 16));
}

/** f16 encode, RNE (the compiler's inline law, `lower/halffloat.ts`):
 * the normal band rounds at the fixed cut 13, the subnormal band rounds
 * the 24-bit significand at the variable cut s = 126 - exp (the RNE
 * trick generalized to the variable shift). The subnormal cut was
 * previously spelled 125 - exp here — an off-by-one against the
 * compiler's law that doubled every f16 subnormal on re-encode, hidden
 * inside the value law's 1e-6 relative tolerance; corrected to the
 * compiler's cut (the committed census record's convert-row js checksums
 * predate the fix by a hair inside that same tolerance). */
export function encodeF16Bits(x) {
  const f = Math.fround(x);
  const bits = float32Bits(f) | 0;
  const sign = (bits >>> 16) & 0x8000;
  if (Number.isNaN(f)) return sign | 0x7e00;
  const abs = bits & 0x7fffffff;
  if (abs === 0) return sign;
  const exp = abs >> 23;
  const man = abs & 0x7fffff;
  let out = 0;
  if (exp >= 143) {
    out = 0x7c00;
  } else if (exp >= 113) {
    let e16 = exp - 112;
    let m16 = man >> 13;
    const rem = man & 0x1fff;
    if (rem > 0x1000 || (rem === 0x1000 && (m16 & 1) === 1)) m16 += 1;
    if (m16 === 1024) {
      m16 = 0;
      e16 += 1;
    }
    out = e16 > 30 ? 0x7c00 : (e16 << 10) | m16;
  } else if (exp >= 102) {
    const m = man | 0x800000;
    const sh = 126 - exp;
    const q = m >>> sh;
    const rem = m & ((1 << sh) - 1);
    const half = 1 << (sh - 1);
    let qq = q;
    if (rem > half || (rem === half && (q & 1) === 1)) qq += 1;
    out = qq;
  }
  return (sign | out) & 0xffff;
}

/** bf16 encode, RNE over the dropped 16 bits. */
export function encodeBf16Bits(x) {
  const f = Math.fround(x);
  const bits = float32Bits(f) | 0;
  const sign = (bits >>> 16) & 0x8000;
  if (Number.isNaN(f)) return (sign | 0x7fc0) & 0xffff;
  const abs = bits & 0x7fffffff;
  if (abs === 0) return sign & 0xffff;
  let hi = abs >>> 16;
  const lo = abs & 0xffff;
  if (lo > 0x8000 || (lo === 0x8000 && (hi & 1) === 1)) hi += 1;
  return (sign | (hi & 0x7fff)) & 0xffff;
}

export { decodeF16Bits as decodeF16Exact, decodeBf16Bits as decodeBf16Exact, encodeF16Bits as encodeF16Exact, encodeBf16Bits as encodeBf16Exact };

// ---------------------------------------------------------------- arms ----

const fr = Math.fround;

/**
 * The twin builders. Each answers `(n, reps) -> { ck, cnt, cell }` —
 * the same three values the rho driver line carries. The caller times
 * the call; the fill happens inside (the rho driver fills once per
 * main() pass outside its timed window — the twin's fill sits outside
 * the timed reps loop, and the caller times the twin body separately
 * when it needs the wall; see timing.mjs: the JS arm's timed unit is
 * the body closure the registry hands over, never the fill).
 */

/** One input pair + preallocated output, filled once; the body re-runs. */
export function makeF64Pair(n, seedA, seedB, planA = "lcg", planB = "lcg") {
  const a = new Float64Array(n);
  const b = new Float64Array(n);
  applyPlan(a, n, seedA, planA);
  applyPlan(b, n, seedB, planB);
  return { a, b };
}

export function makeF32Pair(n, seedA, seedB, planA = "lcg", planB = "lcg") {
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  applyPlan(a, n, seedA, planA);
  applyPlan(b, n, seedB, planB);
  return { a, b };
}

export function makeI32Pair(n, seedA, seedB) {
  const a = new Int32Array(n);
  const b = new Int32Array(n);
  fillI32(a, n, seedA);
  fillI32(b, n, seedB);
  return { a, b };
}

export function makeBytePair(n, seedA, seedB) {
  const a = new Uint8Array(n);
  const b = new Uint8Array(n);
  fillByte(a, n, seedA);
  fillByte(b, n, seedB);
  return { a, b };
}

/** The elementwise Into twins: two-input binary, scalar-operand, copy,
 * fill, and the unary/transcendental shapes. The `op` is the per-cell
 * function; `f32` rounds every step. */
export function twinBinInto(op, f32) {
  return ({ a, b }, z, reps) => {
    const n = a.length;
    let acc = f32 ? 0 : 0;
    let cnt = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = fr(op(a[i], b[i]));
        acc = fr(acc + z[0]);
        cell = z[n - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = op(a[i], b[i]);
        acc += z[0];
        cell = z[n - 1];
      }
    }
    return { ck: acc, cnt, cell };
  };
}

export function twinScalarInto(op, f32, s) {
  return ({ a }, z, reps) => {
    const n = a.length;
    let acc = 0;
    let cnt = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = fr(op(a[i], s));
        acc = fr(acc + z[0]);
        cell = z[n - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = op(a[i], s);
        acc += z[0];
        cell = z[n - 1];
      }
    }
    return { ck: acc, cnt, cell };
  };
}

export function twinUnaryInto(op, f32) {
  return ({ a }, z, reps) => {
    const n = a.length;
    let acc = 0;
    let cnt = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = fr(op(a[i]));
        acc = fr(acc + z[0]);
        cell = z[n - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = op(a[i]);
        acc += z[0];
        cell = z[n - 1];
      }
    }
    return { ck: acc, cnt, cell };
  };
}

export function twinCopyInto(f32) {
  return ({ a }, z, reps) => {
    const n = a.length;
    let acc = 0;
    for (let r = 0; r < reps; r++) {
      z.set(a);
      if (f32) acc = fr(acc + z[0]);
      else acc += z[0];
    }
    return { ck: acc, cnt: 0, cell: z[n - 1] };
  };
}

export function twinFillInto(v, f32) {
  return ({ a }, z, reps) => {
    const n = a.length;
    let acc = 0;
    for (let r = 0; r < reps; r++) {
      if (f32) {
        const fv = fr(v);
        for (let i = 0; i < n; i++) z[i] = fv;
      } else {
        for (let i = 0; i < n; i++) z[i] = v;
      }
      if (f32) acc = fr(acc + z[0]);
      else acc += z[0];
    }
    return { ck: acc, cnt: 0, cell: z[n - 1] };
  };
}

/** The allocating binary twin: a fresh output per pass, both sides. */
export function twinBinAlloc(op, f32) {
  return (pair, _z, reps) => {
    const a = pair.a;
    const b = pair.b;
    const n = a.length;
    let acc = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = fr(op(a[i], b[i]));
        acc = fr(acc + out[n - 1]);
        cell = out[n - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) out[i] = op(a[i], b[i]);
        acc += out[n - 1];
        cell = out[n - 1];
      }
    }
    return { ck: acc, cnt: 0, cell };
  };
}

export function twinScalarAlloc(op, f32, s) {
  return (pair, _z, reps) => {
    const a = pair.a;
    const n = a.length;
    let acc = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = fr(op(a[i], s));
        acc = fr(acc + out[n - 1]);
        cell = out[n - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) out[i] = op(a[i], s);
        acc += out[n - 1];
        cell = out[n - 1];
      }
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The axpy twin (alpha * x + y, the fused two-input shape). */
export function twinAxpyInto(alpha, f32) {
  return ({ a, b }, z, reps) => {
    const n = a.length;
    let acc = 0;
    let cell = 0;
    if (f32) {
      const al = fr(alpha);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = fr(al * a[i] + b[i]);
        acc = fr(acc + z[0]);
        cell = z[n - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) z[i] = alpha * a[i] + b[i];
        acc += z[0];
        cell = z[n - 1];
      }
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** Reductions in the plain left-to-right order (the blocked rho rows'
 * answers differ only in the last-ulp accumulation the tolerance
 * covers). `reduceCell(a, b, n)` sees both inputs (dot uses b). */
export function twinReduce(reduceCell, { cntMode = false } = {}) {
  return (pair, _z, reps) => {
    const src = pair.a;
    const second = pair.b;
    const n = src.length;
    let acc = 0;
    let cnt = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const v = reduceCell(src, second, n);
      if (cntMode) cnt += v;
      else acc = src instanceof Float32Array ? fr(acc + v) : acc + v;
    }
    return { ck: acc, cnt, cell };
  };
}

/** min/max/countEq twins (the answer rows ride `cnt` or `acc` per the
 * rho side's spelling — `into` names which). */
export function twinExtreme(kind, cmp, f32) {
  return (pair, _z, reps) => {
    const src = pair.a;
    const n = src.length;
    let acc = 0;
    let cnt = 0;
    for (let r = 0; r < reps; r++) {
      let cur = src[0];
      for (let i = 1; i < n; i++) {
        const v = src[i];
        if (kind === "min" ? v < cur : v > cur) cur = v;
      }
      if (f32) acc = fr(acc + cur);
      else acc += cur;
    }
    return { ck: acc, cnt, cell: 0 };
  };
}

export function twinCountEq(v, f32) {
  return (pair, _z, reps) => {
    const src = pair.a;
    const n = src.length;
    let cnt = 0;
    for (let r = 0; r < reps; r++) {
      for (let i = 0; i < n; i++) {
        const x = f32 ? fr(src[i]) : src[i];
        if (x === v) cnt += 1;
      }
    }
    return { ck: 0, cnt, cell: 0 };
  };
}

/** The GEMM twin: k-ascending accumulation per output cell (the order
 * the rho cores spell), f32 rounds every step. */
export function twinGemm(m, k, n2, f32) {
  return (pair, _z, reps) => {
    const a = pair.a;
    const b = pair.b;
    let acc = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        const out = new Float32Array(m * n2);
        for (let i = 0; i < m; i++) {
          for (let j = 0; j < n2; j++) {
            let s = 0;
            for (let p = 0; p < k; p++) s = fr(s + fr(a[i * k + p] * b[p * n2 + j]));
            out[i * n2 + j] = fr(s);
          }
        }
        acc = fr(acc + out[0]);
        cell = out[m * n2 - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        const out = new Float64Array(m * n2);
        for (let i = 0; i < m; i++) {
          for (let j = 0; j < n2; j++) {
            let s = 0;
            for (let p = 0; p < k; p++) s += a[i * k + p] * b[p * n2 + j];
            out[i * n2 + j] = s;
          }
        }
        acc += out[0];
        cell = out[m * n2 - 1];
      }
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The FIR full-convolution twin (wide f64 accumulation, truncated to
 * the storage width at the store, exactly the rho row's law). */
export function twinFir(nt, f32) {
  return (pair, _z, reps) => {
    const taps = pair.a;
    const signal = pair.b;
    const ns = signal.length;
    const outLen = nt + ns - 1;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        let s = 0;
        for (let t = 0; t < nt; t++) {
          const si = i - t;
          if (si >= 0 && si < ns) s += taps[t] * signal[si];
        }
        out[i] = fr(s);
      }
      acc = fr(acc + out[0]);
      cell = out[outLen - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The valid 2-D convolution twin (f32 storage, wide accumulation). */
export function twinConv2d(inRows, inCols, kRows, kCols) {
  return (pair, _z, reps) => {
    const input = pair.a;
    const kernel = pair.b;
    const outRows = inRows - kRows + 1;
    const outCols = inCols - kCols + 1;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = new Float32Array(outRows * outCols);
      for (let i = 0; i < outRows; i++) {
        for (let j = 0; j < outCols; j++) {
          let s = 0;
          for (let ki = 0; ki < kRows; ki++) {
            for (let kj = 0; kj < kCols; kj++) {
              s += input[(i + ki) * inCols + (j + kj)] * kernel[ki * kCols + kj];
            }
          }
          out[i * outCols + j] = fr(s);
        }
      }
      acc = fr(acc + out[0]);
      cell = out[out.length - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The iterative radix-2 Cooley-Tukey complex FFT twin (in place over
 * re/im f64 arrays). Algorithm-equivalent to the rho core; the row's
 * checksum rides the tolerance, not bit identity. */
export function makeFftTwiddles(n) {
  const wr = new Float64Array(n / 2);
  const wi = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    const ang = (-2 * Math.PI * i) / n;
    wr[i] = Math.cos(ang);
    wi[i] = Math.sin(ang);
  }
  // Bit-reversal permutation.
  const rev = new Int32Array(n);
  let bits = 0;
  for (let t = n; t > 1; t >>= 1) bits += 1;
  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = r;
  }
  return { wr, wi, rev };
}

export function fftPass(re, im, tw) {
  const n = re.length;
  const { wr, wi, rev } = tw;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const wkr = wr[k];
        const wki = wi[k];
        const evenR = re[i + j];
        const evenI = im[i + j];
        const oddR0 = re[i + j + half];
        const oddI0 = im[i + j + half];
        const oddR = oddR0 * wkr - oddI0 * wki;
        const oddI = oddR0 * wki + oddI0 * wkr;
        re[i + j] = evenR + oddR;
        im[i + j] = evenI + oddI;
        re[i + j + half] = evenR - oddR;
        im[i + j + half] = evenI - oddI;
      }
    }
  }
}

/** The sort twin: values are order-independent, so the typed sort's
 * answer is the rho sort's answer exactly. */
export function twinSort(f32) {
  return (pair, _z, reps) => {
    const src = pair.a;
    const n = src.length;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = f32 ? Float32Array.from(src) : Float64Array.from(src);
      out.sort();
      if (f32) acc = fr(acc + out[0]);
      else acc += out[0];
      cell = out[n - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The LU (partial pivot) twin — algorithm-equivalent to the rho
 * factorization; the row rides the tolerance. */
export function twinLu(m) {
  return (pair, _z, reps) => {
    const a0 = pair.a; // m*m row-major
    const b0 = pair.b; // m
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const a = Float64Array.from(a0);
      const b = Float64Array.from(b0);
      const piv = new Int32Array(m);
      for (let i = 0; i < m; i++) piv[i] = i;
      for (let col = 0; col < m; col++) {
        // Pivot: the largest |value| at or below the diagonal.
        let best = col;
        let bestV = Math.abs(a[col * m + col]);
        for (let row = col + 1; row < m; row++) {
          const v = Math.abs(a[row * m + col]);
          if (v > bestV) {
            bestV = v;
            best = row;
          }
        }
        if (best !== col) {
          for (let j = 0; j < m; j++) {
            const t = a[col * m + j];
            a[col * m + j] = a[best * m + j];
            a[best * m + j] = t;
          }
          const t = b[col];
          b[col] = b[best];
          b[best] = t;
        }
        const d = a[col * m + col];
        for (let row = col + 1; row < m; row++) {
          const f = a[row * m + col] / d;
          a[row * m + col] = f;
          for (let j = col + 1; j < m; j++) a[row * m + j] -= f * a[col * m + j];
          b[row] -= f * b[col];
        }
      }
      // Back substitution.
      const x = new Float64Array(m);
      for (let row = m - 1; row >= 0; row--) {
        let s = b[row];
        for (let j = row + 1; j < m; j++) s -= a[row * m + j] * x[j];
        x[row] = s / a[row * m + row];
      }
      acc += x[m - 1];
      cell = x[0];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The Cholesky (lower) twin over a fixed SPD matrix. */
export function twinChol(m) {
  return (pair, _z, reps) => {
    const a0 = pair.a;
    const b0 = pair.b;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const l = new Float64Array(m * m);
      for (let i = 0; i < m; i++) {
        for (let j = 0; j <= i; j++) {
          let s = a0[i * m + j];
          for (let p = 0; p < j; p++) s -= l[i * m + p] * l[j * m + p];
          if (i === j) {
            l[i * m + j] = Math.sqrt(s);
          } else {
            l[i * m + j] = s / l[j * m + j];
          }
        }
      }
      // Forward substitution with L, then back with L^T.
      const y = new Float64Array(m);
      for (let i = 0; i < m; i++) {
        let s = b0[i];
        for (let p = 0; p < i; p++) s -= l[i * m + p] * y[p];
        y[i] = s / l[i * m + i];
      }
      const x = new Float64Array(m);
      for (let i = m - 1; i >= 0; i--) {
        let s = y[i];
        for (let p = i + 1; p < m; p++) s -= l[p * m + i] * x[p];
        x[i] = s / l[i * m + i];
      }
      acc += x[m - 1];
      cell = x[0];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** A fixed SPD matrix (diagonally dominant symmetrized LCG): the
 * linalg rows' input, built identically in rho and JS. */
export function makeSpd(m, seed) {
  const raw = new Float64Array(m * m);
  fillFloat(raw, m * m, seed);
  const a = new Float64Array(m * m);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      a[i * m + j] = (raw[i * m + j] + raw[j * m + i]) / 2.0;
    }
    a[i * m + i] += m; // diagonal dominance
  }
  const b = new Float64Array(m);
  fillFloat(b, m, seed + 17);
  return { a, b };
}

/** The broadcast twin: out[i*cols + j] = a[i*ca] op b[j] over the row/
 * column broadcast the rho row spells (a is [rows,1], b is [1,cols]). */
export function twinBroadcast(op, f32) {
  return ({ a, b, rows, cols }, z, reps) => {
    let acc = 0;
    let cell = 0;
    if (f32) {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < rows; i++) {
          const av = a[i];
          for (let j = 0; j < cols; j++) z[i * cols + j] = fr(op(av, b[j]));
        }
        acc = fr(acc + z[0]);
        cell = z[rows * cols - 1];
      }
    } else {
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < rows; i++) {
          const av = a[i];
          for (let j = 0; j < cols; j++) z[i * cols + j] = op(av, b[j]);
        }
        acc += z[0];
        cell = z[rows * cols - 1];
      }
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The complex128 mul twin over flat [re, im] pairs. */
export function twinC128Mul() {
  return ({ a }, _z, reps) => {
    const n = a.length / 2;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = new Float64Array(a.length);
      for (let i = 0; i < n; i++) {
        const ar = a[2 * i];
        const ai = a[2 * i + 1];
        const br = a[2 * ((i + 1) % n)];
        const bi = a[2 * ((i + 1) % n) + 1];
        out[2 * i] = ar * br - ai * bi;
        out[2 * i + 1] = ar * bi + ai * br;
      }
      acc += out[0];
      cell = out[2 * n - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

export function twinC128Magnitude() {
  return ({ a }, _z, reps) => {
    const n = a.length / 2;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const re = a[2 * i];
        const im = a[2 * i + 1];
        out[i] = Math.sqrt(re * re + im * im);
      }
      acc += out[0];
      cell = out[n - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

export function twinC128RealScale(s) {
  return ({ a }, _z, reps) => {
    const n = a.length / 2;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = new Float64Array(a.length);
      for (let i = 0; i < a.length; i++) out[i] = a[i] * s;
      acc += out[0];
      cell = out[2 * n - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

export function twinC128Mac() {
  return ({ a }, _z, reps) => {
    const n = a.length / 2;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      // acc[i] = a[i] + a[(i+1)%n] * a[(i+2)%n], per component.
      const out = new Float64Array(a.length);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const k = (i + 2) % n;
        const ar = a[2 * i];
        const ai = a[2 * i + 1];
        const br = a[2 * j];
        const bi = a[2 * j + 1];
        const cr = a[2 * k];
        const ci = a[2 * k + 1];
        out[2 * i] = ar + (br * cr - bi * ci);
        out[2 * i + 1] = ai + (br * ci + bi * cr);
      }
      acc += out[0];
      cell = out[2 * n - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The same-mode 2-D convolution twin (zero padding, pads skipped the
 * way the rho kernel spells them: a tap's source outside the image
 * contributes nothing). */
export function twinConv2dSame(inRows, inCols, kRows, kCols) {
  const padR = (kRows - 1) >> 1;
  const padC = (kCols - 1) >> 1;
  return (pair, _z, reps) => {
    const input = pair.a;
    const kernel = pair.b;
    let acc = 0;
    let cell = 0;
    for (let r = 0; r < reps; r++) {
      const out = new Float32Array(inRows * inCols);
      for (let i = 0; i < inRows; i++) {
        for (let j = 0; j < inCols; j++) {
          let s = 0;
          for (let ki = 0; ki < kRows; ki++) {
            for (let kj = 0; kj < kCols; kj++) {
              const si = i + ki - padR;
              const sj = j + kj - padC;
              if (si >= 0 && si < inRows && sj >= 0 && sj < inCols) {
                s += input[si * inCols + sj] * kernel[ki * kCols + kj];
              }
            }
          }
          out[i * inCols + j] = fr(s);
        }
      }
      acc = fr(acc + out[0]);
      cell = out[out.length - 1];
    }
    return { ck: acc, cnt: 0, cell };
  };
}

/** The host boundary twins: bulk copy in/out through a byte view, and
 * the zero-copy full passes through a typed view. */
export function timeBulkSetInto(target, source) {
  const t0 = performance.now();
  target.set(source);
  return performance.now() - t0;
}

export function timeBulkSetOutOf(target, source) {
  const t0 = performance.now();
  source.set(target);
  return performance.now() - t0;
}

export function timeViewSum(view) {
  let s = 0;
  const t0 = performance.now();
  for (let i = 0; i < view.length; i++) s += view[i];
  return { ms: performance.now() - t0, sum: s };
}

export function timeViewFill(view, v) {
  const t0 = performance.now();
  for (let i = 0; i < view.length; i++) view[i] = v;
  return performance.now() - t0;
}
