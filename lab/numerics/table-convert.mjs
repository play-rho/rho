/**
 * The storage-conversion rows: the narrow (f16, bf16, f8e4m3, f8e5m2)
 * buffer conversions to and from f32, over `kernels/convert`'s Into
 * forms — the production paths a mixed-precision pipeline spells. Every
 * row carries the parity promise (the `features = []` scalar arm against
 * the JS codec twin of the same work) and the storage-conversion floor
 * (the row against the memory copy of the larger byte side, joined from
 * the f32 copy kernel's reading in the contract generator).
 *
 * The exactness law rides the codecs' own: `f16`/`bf16` widen through
 * `toF32()` (exact) and narrow through `fromF32` (round to nearest), the
 * f8 pair through the encode/decode bit laws — one fixed bit pattern
 * under every build, and the JS codecs below transcribe the same laws
 * exactly (they were verified bit-for-bit against the tree's codecs when
 * the perf census took the conversion rows; the fill here is an exact
 * constant in every format, so no rounding story exists at all). The
 * checksum is the f32 bit-sum on the decode rows and the narrow
 * patterns' sum on the encode rows.
 */

import { defRow, F32, ckF32, sumArray, matchUnit, bitsSumF32, performance } from "./table-base.mjs";

// ------------------------------------------------------------------ //
// The JS codecs, exact transcriptions of kernels/convert's laws (the
// compiler's inline f16 law, `lower/halffloat.ts`, and the f8 codecs'
// bit tables).

const f32Scratch = new Float32Array(1);
const i32Scratch = new Int32Array(f32Scratch.buffer);
function float32Bits(x) {
  f32Scratch[0] = Math.fround(x);
  return i32Scratch[0] >>> 0;
}
function bitsToF32(bits) {
  i32Scratch[0] = bits | 0;
  return f32Scratch[0];
}

function decodeF16(h) {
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

function encodeF16(x) {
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

function decodeBf16(h) {
  const sign = (h & 0x8000) << 16;
  const exp = (h >> 7) & 255;
  const man = h & 127;
  if (exp === 255 && man !== 0) return bitsToF32(sign | 0x7fc00000);
  return bitsToF32(sign | (exp << 23) | (man << 16));
}

function encodeBf16(x) {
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

function decodeF8e4m3(b) {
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

function encodeF8e4m3(x) {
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

function decodeF8e5m2(b) {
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

function encodeF8e5m2(x) {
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

// ------------------------------------------------------------------ //
// The rows.

const MASK64 = 0xffffffffffffffffn;
/** The narrow patterns' checksum (positive patterns; the identity
 * extension the f32 side's comment in table-base spells). */
function sumPatterns(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) ck = (ck + BigInt(a[i])) & MASK64;
  return BigInt.asIntN(64, ck).toString();
}

/** The plain twin's walk lines (unindented; one statement per line). */
function plainWalk(step) {
  return ["let mut i = 0;", "while i < n {", `  ${step}`, "  i += 1;", "}"];
}

/** The narrow type's rho spellings: the storage type name, its zero
 * literal, the scalar codec steps, and the JS-side codec + machinery. */
const NARROW = {
  f16: {
    rhoTy: "f16",
    zero: "f16.fromF32(0.0)",
    plainEncode: `zw[i] = f16.fromF32(srcw[i]);`,
    plainDecode: `zw[i] = srcw[i].toF32();`,
    jsEncode: encodeF16,
    jsDecode: decodeF16,
    jsNarrowCtor: Uint16Array,
  },
  bf16: {
    rhoTy: "bf16",
    zero: "bf16.fromF32(0.0)",
    plainEncode: `zw[i] = bf16.fromF32(srcw[i]);`,
    plainDecode: `zw[i] = srcw[i].toF32();`,
    jsEncode: encodeBf16,
    jsDecode: decodeBf16,
    jsNarrowCtor: Uint16Array,
  },
  f8e4m3: {
    rhoTy: "byte",
    zero: "0byte",
    plainEncode: `zw[i] = convert.encodeF8e4m3(srcw[i]);`,
    plainDecode: `zw[i] = convert.decodeF8e4m3(srcw[i]);`,
    jsEncode: encodeF8e4m3,
    jsDecode: decodeF8e4m3,
    jsNarrowCtor: Uint8Array,
  },
  f8e5m2: {
    rhoTy: "byte",
    zero: "0byte",
    plainEncode: `zw[i] = convert.encodeF8e5m2(srcw[i]);`,
    plainDecode: `zw[i] = convert.decodeF8e5m2(srcw[i]);`,
    jsEncode: encodeF8e5m2,
    jsDecode: decodeF8e5m2,
    jsNarrowCtor: Uint8Array,
  },
};

const FILL = "1.25";

/** The decode row (narrow -> f32): the init encodes the narrow source
 * through the library's own encode (outside timing), the timed pass
 * widens it into the f32 output, the plain twin spells the scalar
 * widening per cell, and the JS arm decodes the same patterns. */
function decodeRow({ narrow, op, encInto }) {
  const spec = NARROW[narrow];
  return defRow({
    module: "kernels/convert",
    op,
    dtype: F32,
    family: "conversion",
    class: "Accelerated",
    bound: "memory",
    floors: ["parity", "storageConversion"],
    smalls: true,
    note: `the ${narrow} widening: out[i] = src[i].toF32() exact; the storage-conversion floor's baseline is the f32 copy kernel (the larger byte side), joined in the contract`,
    driver: {
      imports: ['import "kernels/convert";'],
      init: [
        "let n = ${n};",
        `let src32: Array[f32] = Array.new(n, ${FILL});`,
        `let mut src: Array[${spec.rhoTy}] = Array.new(n, ${spec.zero});`,
        "let mut z: Array[f32] = Array.new(n, 0.0);",
        // The views first; the init encode rides re-slices of them (the
        // storage model: one binding yields one root view, later uses
        // re-slice the view, never the array).
        "let srcw = src[0..n];",
        "let src32w = src32[0..n];",
        "let mut zw = z[0..n];",
        `match convert.${encInto}(srcw[0..n], src32w[0..n]) { Ok(_) => {}, Err(_) => return 1 };`,
      ],
      libPass: () => matchUnit(`convert.${op}Into(zw, srcw)`),
      plainPass: () => plainWalk(spec.plainDecode),
      sum: () => sumArray("z", "n", ckF32),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const narrowSrc = new spec.jsNarrowCtor(n);
      narrowSrc.fill(spec.jsEncode(Number(FILL)));
      const dec = spec.jsDecode;
      return (reps) => {
        const t0 = performance.now();
        const z = new Float32Array(n);
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < n; i++) z[i] = dec(narrowSrc[i]);
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(z), ms };
      };
    },
  });
}

/** The encode row (f32 -> narrow): the timed pass narrows the f32 source
 * into the narrow output; the checksum is the narrow patterns' sum. */
function encodeRow({ narrow, op, encInto }) {
  const spec = NARROW[narrow];
  const ckNarrow = (v) =>
    spec.rhoTy === "byte" ? `ck = ck + (${v} as i64);` : `ck = ck + (${v}.toBits() as i64);`;
  return defRow({
    module: "kernels/convert",
    op,
    dtype: narrow,
    family: "conversion",
    class: "Accelerated",
    bound: "memory",
    floors: ["parity", "storageConversion"],
    smalls: true,
    note: `the ${narrow} narrowing: z[i] = fromF32(src[i]) round to nearest (the f8 pair through the codec's bit law); the storage-conversion floor's baseline is the f32 copy kernel (the larger byte side), joined in the contract`,
    driver: {
      imports: ['import "kernels/convert";'],
      init: [
        "let n = ${n};",
        `let src: Array[f32] = Array.new(n, ${FILL});`,
        `let mut z: Array[${spec.rhoTy}] = Array.new(n, ${spec.zero});`,
        "let srcw = src[0..n];",
        "let mut zw = z[0..n];",
      ],
      libPass: () => matchUnit(`convert.${encInto}(zw, srcw)`),
      plainPass: () => plainWalk(spec.plainEncode),
      sum: () => sumArray("z", "n", ckNarrow),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const src = new Float32Array(n).fill(Number(FILL));
      const enc = spec.jsEncode;
      return (reps) => {
        const t0 = performance.now();
        const z = new spec.jsNarrowCtor(n);
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < n; i++) z[i] = enc(src[i]);
        }
        const ms = performance.now() - t0;
        return { ck: sumPatterns(z), ms };
      };
    },
  });
}

decodeRow({ narrow: "f16", op: "f16ToF32", encInto: "f32ToF16Into" });
encodeRow({ narrow: "f16", op: "f32ToF16", encInto: "f32ToF16Into" });
decodeRow({ narrow: "bf16", op: "bf16ToF32", encInto: "f32ToBf16Into" });
encodeRow({ narrow: "bf16", op: "f32ToBf16", encInto: "f32ToBf16Into" });
decodeRow({ narrow: "f8e4m3", op: "f8e4m3ToF32", encInto: "f32ToF8e4m3Into" });
encodeRow({ narrow: "f8e4m3", op: "f32ToF8e4m3", encInto: "f32ToF8e4m3Into" });
decodeRow({ narrow: "f8e5m2", op: "f8e5m2ToF32", encInto: "f32ToF8e5m2Into" });
encodeRow({ narrow: "f8e5m2", op: "f32ToF8e5m2", encInto: "f32ToF8e5m2Into" });
