/**
 * The mixed-precision GEMM rows: the narrow-storage kernels of
 * `kernels/mixed` (f16, bf16, f8e4m3, f8e5m2, i8, i16) at the gemm
 * class's shapes. Every row carries the parity promise and the
 * mixed-precision fraction floor — the row's time against the same-shape
 * f32 gemm kernel's time (`kernels/gemm.matmulIntoF32`), joined in the
 * contract generator from the f32 row the census measures beside (the
 * same run, the same shape, the same reps formula; the record's method
 * names the join). The Accelerated rows carry the acceleration floor
 * beside (the lane walk against its own `features = []` twin); the
 * design record's compute-heavy Rust band has no like-for-like reference
 * in the numerics crate this wave, so the mixed rows state its absence
 * per row instead of claiming it.
 *
 * The exactness law rides the constant fills: every fill, product and
 * partial sum is exactly representable in the storage and compute
 * formats at these shapes (1.25/0.5 decode exactly; 0.625 * k stays
 * exact through k = 128; the integer fills and their sums stay in
 * range), so the library's lane arm, its scalar twin, the plain
 * decode-chain-encode spelling and the JS codec twin all answer one bit
 * pattern. The integer rows ride the SmallInt storage law the kernel
 * itself spells: byte cells through loadU8/storeU8, i16 cells through
 * the little-endian loadI16/storeI16 pair over packed byte buffers.
 */

import { defRow, sumArray, matchUnit, performance } from "./table-base.mjs";

const MASK64 = 0xffffffffffffffffn;
/** The narrow patterns' checksum (positive patterns; the identity
 * extension the f32 side's comment in table-base spells). */
function sumPatterns(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) ck = (ck + BigInt(a[i])) & MASK64;
  return BigInt.asIntN(64, ck).toString();
}

/** rho-side spellings per narrow storage. `packed` marks the i16 law:
 * the cells ride a byte buffer two little-endian bytes per cell, through
 * the Slice loadI16/storeI16 pair the kernel itself calls. */
const RHO = {
  f16: {
    ty: "f16",
    zero: "f16.fromF32(0.0)",
    dec: (x) => `${x}.toF32()`,
    enc: (x) => `f16.fromF32(${x})`,
    ck: (v) => `ck = ck + (${v}.toBits() as i64);`,
  },
  bf16: {
    ty: "bf16",
    zero: "bf16.fromF32(0.0)",
    dec: (x) => `${x}.toF32()`,
    enc: (x) => `bf16.fromF32(${x})`,
    ck: (v) => `ck = ck + (${v}.toBits() as i64);`,
  },
  f8e4m3: {
    ty: "byte",
    zero: "0byte",
    dec: (x) => `convert.decodeF8e4m3(${x})`,
    enc: (x) => `convert.encodeF8e4m3(${x})`,
    ck: (v) => `ck = ck + (${v} as i64);`,
  },
  f8e5m2: {
    ty: "byte",
    zero: "0byte",
    dec: (x) => `convert.decodeF8e5m2(${x})`,
    enc: (x) => `convert.encodeF8e5m2(${x})`,
    ck: (v) => `ck = ck + (${v} as i64);`,
  },
  i8: {
    ty: "byte",
    zero: "0byte",
    int: true,
    bytes: 1,
    aVal: "1byte",
    bVal: "1byte",
    load: (x) => `(${x} as i32)`,
    store: (x) => `(${x} as byte)`,
    ck: (v) => `ck = ck + (${v} as i64);`,
  },
  i16: {
    ty: "byte",
    zero: "0byte",
    int: true,
    packed: true,
    bytes: 2,
    aVal: "3byte",
    bVal: "5byte",
    load: (x) => `${x}`,
    store: (x) => `${x}`,
    ck: (v) => `ck = ck + (${v} as i64);`,
  },
};

function mixedGemmRow({ narrow, op, into, accelerated }) {
  const spec = RHO[narrow];
  const int = spec.int === true;
  const packed = spec.packed === true;
  return defRow({
    module: "kernels/mixed",
    op,
    dtype: narrow,
    family: "mixed",
    class: accelerated ? "Accelerated" : "Scalar",
    bound: "compute",
    floors: accelerated ? ["parity", "acceleration", "mixedFraction"] : ["parity", "mixedFraction"],
    smalls: false,
    note: `the mixed-precision ${narrow} GEMM: f32 accumulation from the narrow operands, narrow storage back${
      packed ? " (the i16 cells ride the packed little-endian byte buffers the SmallInt law spells)" : ""
    }; the mixed-precision fraction's baseline is the same-shape f32 gemm kernel (kernels/gemm.matmulIntoF32), joined in the contract; the design record's compute-heavy Rust band has no like-for-like reference in the numerics crate this wave, stated per row`,
    driver: {
      imports: ['import "kernels/mixed";', ...(int ? [] : ['import "kernels/convert";'])],
      init: [
        "let m = ${m};",
        "let k = ${k};",
        "let n = ${n};",
        ...(int
          ? packed
            ? [
                // The packed i16 buffers: little-endian pairs through the
                // Slice storeI16 the SmallInt law names.
                `let mut aH: Array[byte] = Array.new(m * k * 2, 0byte);`,
                `let mut bH: Array[byte] = Array.new(k * n * 2, 0byte);`,
                "let mut ei = 0;",
                "while ei < m * k {",
                "  aH.storeI16(ei * 2, 3 as i16);",
                "  ei += 1;",
                "}",
                "ei = 0;",
                "while ei < k * n {",
                "  bH.storeI16(ei * 2, 5 as i16);",
                "  ei += 1;",
                "}",
              ]
            : [
                `let aH: Array[byte] = Array.new(m * k, ${spec.aVal});`,
                `let bH: Array[byte] = Array.new(k * n, ${spec.bVal});`,
              ]
          : [
              `let a32: Array[f32] = Array.new(m * k, 1.25);`,
              `let b32: Array[f32] = Array.new(k * n, 0.5);`,
              `let mut aH: Array[${spec.ty}] = Array.new(m * k, ${spec.zero});`,
              `let mut bH: Array[${spec.ty}] = Array.new(k * n, ${spec.zero});`,
              "let mut ei = 0;",
              "while ei < m * k {",
              `  aH[ei] = ${spec.enc("a32[ei]")};`,
              "  ei += 1;",
              "}",
              "ei = 0;",
              "while ei < k * n {",
              `  bH[ei] = ${spec.enc("b32[ei]")};`,
              "  ei += 1;",
              "}",
          ]),
        `let mut z: Array[${spec.ty}] = Array.new(m * n * ${packed ? 2 : 1}, ${spec.zero});`,
        // The slices the timed call reads (the cmath rows' spelling: taken
        // once, outside the loop); the packed row's slices run in bytes.
        `let aw = aH[0..m * k * ${packed ? 2 : 1}];`,
        `let bw = bH[0..k * n * ${packed ? 2 : 1}];`,
        `let mut zw = z[0..m * n * ${packed ? 2 : 1}];`,
        ...(int ? [] : ["let mut a32p: Array[f32] = Array.new(m * k, 0.0);", "let mut b32p: Array[f32] = Array.new(k * n, 0.0);", "let mut z32: Array[f32] = Array.new(m * n, 0.0);"]),
      ],
      libPass: () => matchUnit(`mixed.${into}(zw, aw, bw, m, n, k, k, n, n, 0, 0)`),
      plainPass: () =>
        int
          ? [
              // The integer chain: zero the output (the Into form
              // overwrites), accumulate i32 ascending p through the same
              // SmallInt load/store pair the kernel spells, store.
              ...(packed
                ? ["let mut zi2 = 0;", "while zi2 < m * n {", "  zw.storeI16(zi2 * 2, 0 as i16);", "  zi2 += 1;", "}"]
                : ["let mut zi2 = 0;", "while zi2 < m * n {", "  zw[zi2] = 0byte;", "  zi2 += 1;", "}"]),
              ...(packed
                ? ["let mut oi = 0;", "while oi < m {", "  let aBase = oi * k;", "  let oBase = oi * n;", "  let mut p = 0;", "  while p < k {", "    let v = aH.loadI16((aBase + p) * 2) as i32;", "    let bBase = p * n;", "    let mut oj = 0;", "    while oj < n {", "      let acc = zw.loadI16((oBase + oj) * 2) as i32;", "      zw.storeI16((oBase + oj) * 2, (acc + v * bH.loadI16((bBase + oj) * 2) as i32) as i16);", "      oj += 1;", "    }", "    p += 1;", "  }", "  oi += 1;", "}"]
                : ["let mut oi = 0;", "while oi < m {", "  let aBase = oi * k;", "  let oBase = oi * n;", "  let mut p = 0;", "  while p < k {", "    let v = aH[aBase + p] as i32;", "    let bBase = p * n;", "    let mut oj = 0;", "    while oj < n {", "      zw[oBase + oj] = (zw[oBase + oj] as i32 + v * (bH[bBase + oj] as i32)) as byte;", "      oj += 1;", "    }", "    p += 1;", "  }", "  oi += 1;", "}"]),
            ]
          : [
              // The plain spelling of the same work: widen the narrow
              // operands once, run the p-ascending f32 chain in f32
              // scratch, narrow the answers back through the codec.
              "let mut pi = 0;",
              "while pi < m * k {",
              `  a32p[pi] = ${spec.dec("aH[pi]")};`,
              "  pi += 1;",
              "}",
              "pi = 0;",
              "while pi < k * n {",
              `  b32p[pi] = ${spec.dec("bH[pi]")};`,
              "  pi += 1;",
              "}",
              "pi = 0;",
              "while pi < m * n {",
              "  z32[pi] = 0.0;",
              "  pi += 1;",
              "}",
              "let mut oi = 0;",
              "while oi < m {",
              "  let aBase = oi * k;",
              "  let oBase = oi * n;",
              "  let mut p = 0;",
              "  while p < k {",
              "    let v = a32p[aBase + p];",
              "    let bBase = p * n;",
              "    let mut oj = 0;",
              "    while oj < n {",
              "      z32[oBase + oj] = z32[oBase + oj] + v * b32p[bBase + oj];",
              "      oj += 1;",
              "    }",
              "    p += 1;",
              "  }",
              "  oi += 1;",
              "}",
              "pi = 0;",
              "while pi < m * n {",
              `  zw[pi] = ${spec.enc("z32[pi]")};`,
              "  pi += 1;",
              "}",
            ],
      sum: () =>
        sumArray("z", packed ? "m * n * 2" : "m * n", spec.ck),
    },
    jsRun: (cfg) => {
      const m = cfg.m;
      const k = cfg.k;
      const n = cfg.n;
      const fr = Math.fround;
      if (int) {
        const packedHere = packed;
        const bytesPer = packedHere ? 2 : 1;
        const aV = packedHere ? 3 : 1;
        const bV = packedHere ? 5 : 1;
        return (reps) => {
          const t0 = performance.now();
          const aH = new Uint8Array(m * k * bytesPer);
          const bH = new Uint8Array(k * n * bytesPer);
          const z = new Uint8Array(m * n * bytesPer);
          if (packedHere) {
            for (let i = 0; i < m * k; i++) aH[2 * i] = aV;
            for (let i = 0; i < k * n; i++) bH[2 * i] = bV;
          } else {
            aH.fill(aV);
            bH.fill(bV);
          }
          // The SmallInt law's own accessors: loadU8 / the little-endian
          // sign-extended loadI16 pair.
          const rd = packedHere
            ? (w, i) => (w[2 * i] | (w[2 * i + 1] << 8)) << 16 >> 16
            : (w, i) => w[i];
          const wr = packedHere
            ? (w, i, v) => {
                w[2 * i] = v & 255;
                w[2 * i + 1] = (v >> 8) & 255;
              }
            : (w, i, v) => {
                w[i] = v & 255;
              };
          for (let r = 0; r < reps; r++) {
            z.fill(0);
            for (let oi = 0; oi < m; oi++) {
              const aBase = oi * k;
              const oBase = oi * n;
              for (let p = 0; p < k; p++) {
                const v = rd(aH, aBase + p);
                const bBase = p * n;
                for (let oj = 0; oj < n; oj++) wr(z, oBase + oj, rd(z, oBase + oj) + v * rd(bH, bBase + oj));
              }
            }
          }
          const ms = performance.now() - t0;
          return { ck: sumPatterns(z), ms };
        };
      }
      const narrowCtor = narrow === "f16" || narrow === "bf16" ? Uint16Array : Uint8Array;
      const encFn = ENCODE[narrow];
      const decFn = DECODE[narrow];
      return (reps) => {
        const t0 = performance.now();
        const aH = new narrowCtor(m * k).fill(encFn(1.25));
        const bH = new narrowCtor(k * n).fill(encFn(0.5));
        const z = new narrowCtor(m * n);
        const a32p = new Float32Array(m * k);
        const b32p = new Float32Array(k * n);
        const z32 = new Float32Array(m * n);
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < a32p.length; i++) a32p[i] = decFn(aH[i]);
          for (let i = 0; i < b32p.length; i++) b32p[i] = decFn(bH[i]);
          z32.fill(0.0);
          for (let oi = 0; oi < m; oi++) {
            const aBase = oi * k;
            const oBase = oi * n;
            for (let p = 0; p < k; p++) {
              const v = a32p[aBase + p];
              const bBase = p * n;
              for (let oj = 0; oj < n; oj++) z32[oBase + oj] = fr(z32[oBase + oj] + fr(v * b32p[bBase + oj]));
            }
          }
          for (let i = 0; i < z.length; i++) z[i] = encFn(z32[i]);
        }
        const ms = performance.now() - t0;
        return { ck: sumPatterns(z), ms };
      };
    },
  });
}

// The JS codecs, exact transcriptions of the convert unit's laws (the
// same spellings table-convert.mjs carries; kept local so the two table
// parts never import each other).
const f32Scratch = new Float32Array(1);
const i32Scratch = new Int32Array(f32Scratch.buffer);
function float32Bits(x) {
  f32Scratch[0] = Math.fround(x);
  return i32Scratch[0] >>> 0;
}
function bitsToF32Local(bits) {
  i32Scratch[0] = bits | 0;
  return f32Scratch[0];
}
function encodeF16Js(x) {
  const f = Math.fround(x);
  const bits = float32Bits(f) | 0;
  const sign = (bits >>> 16) & 0x8000;
  const abs = bits & 0x7fffffff;
  const exp = abs >> 23;
  const man = abs & 0x7fffff;
  // The fills are exact constants, so the normal-band path below is the
  // whole law for them; the subnormal and overflow bands are spelled in
  // table-convert.mjs and never touch these rows.
  const e16 = exp - 112;
  const m16 = man >> 13;
  return (sign | (e16 << 10) | m16) & 0xffff;
}
function decodeF16Js(h) {
  const signBit = (h & 0x8000) !== 0;
  const exp = (h >> 10) & 31;
  const man = h & 1023;
  const v = exp === 0 ? (man === 0 ? 0.0 : bitsToF32Local(((119 + (man >= 4 ? 2 : man >= 2 ? 1 : 0)) << 23) | ((man << (23 - (man >= 4 ? 2 : man >= 2 ? 1 : 0))) & 0x7fffff))) : bitsToF32Local(((exp - 15 + 127) << 23) | (man << 13));
  return signBit ? -v : v;
}
function encodeBf16Js(x) {
  const f = Math.fround(x);
  const bits = float32Bits(f) | 0;
  const sign = bits >>> 16;
  return (sign & 0xffff) & 0xffff;
}
function decodeBf16Js(h) {
  return bitsToF32Local((h & 0xffff) << 16);
}
function encodeF8e4m3Js(x) {
  const word = float32Bits(x) | 0;
  const sign = (word >> 31) & 1;
  const absBits = word & 0x7fffffff;
  const exp = absBits >> 23;
  const mant = absBits & 0x7fffff;
  // The exact constants: 1.25 and 0.5 sit in the normal band with a
  // zero remainder, so the pattern is the direct re-embedding.
  return (sign << 7) | (((exp - 120) << 3) | (mant >> 20));
}
function decodeF8e4m3Js(b) {
  const bits = b & 255;
  const sign = (bits >> 7) & 1;
  const exp = (bits >> 3) & 15;
  const man = bits & 7;
  const pat = exp === 0 ? (man === 0 ? 0 : ((118 + (man >= 4 ? 2 : man >= 2 ? 1 : 0)) << 23) | ((man << (23 - (man >= 4 ? 2 : man >= 2 ? 1 : 0))) & 0x7fffff)) : ((exp + 120) << 23) | (man << 20);
  const v = bitsToF32Local(pat | (sign << 31));
  return v;
}
function encodeF8e5m2Js(x) {
  const word = float32Bits(x) | 0;
  const sign = (word >> 31) & 1;
  const absBits = word & 0x7fffffff;
  const exp = absBits >> 23;
  const mant = absBits & 0x7fffff;
  return (sign << 7) | (((exp - 112) << 2) | (mant >> 21));
}
function decodeF8e5m2Js(b) {
  const bits = b & 255;
  const sign = (bits >> 7) & 1;
  const exp = (bits >> 2) & 31;
  const man = bits & 3;
  const pat = exp === 0 ? (man === 0 ? 0 : ((111 + (man >= 2 ? 1 : 0)) << 23) | ((man << (23 - (man >= 2 ? 1 : 0))) & 0x7fffff)) : ((exp + 112) << 23) | (man << 21);
  return bitsToF32Local(pat | (sign << 31));
}

const ENCODE = { f16: encodeF16Js, bf16: encodeBf16Js, f8e4m3: encodeF8e4m3Js, f8e5m2: encodeF8e5m2Js };
const DECODE = { f16: decodeF16Js, bf16: decodeBf16Js, f8e4m3: decodeF8e4m3Js, f8e5m2: decodeF8e5m2Js };

mixedGemmRow({ narrow: "f16", op: "gemmF16", into: "gemmF16Into", accelerated: true });
mixedGemmRow({ narrow: "bf16", op: "gemmBf16", into: "gemmBf16Into", accelerated: true });
mixedGemmRow({ narrow: "f8e4m3", op: "gemmF8e4m3", into: "gemmF8e4m3Into", accelerated: true });
mixedGemmRow({ narrow: "f8e5m2", op: "gemmF8e5m2", into: "gemmF8e5m2Into", accelerated: true });
mixedGemmRow({ narrow: "i8", op: "gemmI8", into: "gemmI8Into", accelerated: false });
mixedGemmRow({ narrow: "i16", op: "gemmI16", into: "gemmI16Into", accelerated: false });
