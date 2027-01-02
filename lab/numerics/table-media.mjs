/**
 * The operation table, part 2 of 3: the bytes window kernels, the dense
 * matmul cores, the 2-D convolutions and the FFT compute-kernel row —
 * the compute-heavy rows whose like-for-like Rust reference exists (the
 * rustBand floor applies only to these), plus the byte-window rows.
 */

import { performance } from "node:perf_hooks";
import {
  ROWS,
  defRow,
  F64,
  F32,
  I32,
  sumArray,
  sum3Array,
  ckF32,
  ckF64,
  ckI32,
  ckByte,
  matchUnit,
  bitsSumF64,
  bitsSumF32,
  sumI32,
  sumBytes,
  fr,
} from "./table-base.mjs";

const A_VAL = { [F64]: 1.25, [F32]: 1.25, [I32]: 3 };
const B_VAL = { [F64]: 0.5, [F32]: 0.5, [I32]: 5 };
const frOUND = fr;

// ======================================================== bytes rows ====
// The byte-string window kernels over `Bytes`. Fill is Scalar by the
// package's own declaration (the bulk-fill lowering answers the byte-set
// loop with a memset that beats the splat walk); the rest are
// Accelerated memory-bound rows.

function bytesFillIntoRow() {
  return defRow({
    module: "kernels/bytes",
    op: "fillInto",
    dtype: "byte",
    family: "bytes",
    class: "Scalar",
    bound: "memory",
    floors: ["parity"],
    reason:
      "the byte-set loop is the language's bulk-store shape — the compiler's deterministic bulk-fill lowering answers it with a memset that beats the splat walk on both engines",
    driver: {
      imports: ['import "kernels/bytes";'],
      init: [
        "let n = ${n};",
        "let mut dst = Bytes.new(n);",
        "let mut di = 0;",
        "while di < n {",
        "  dst.push(0);",
        "  di += 1;",
        "}",
      ],
      libPass: () => ["bytes.fillInto(dst, 7);"],
      plainPass: () => ["let mut i = 0;", "while i < n {", "  dst[i] = 7;", "  i += 1;", "}"],
      sum: () => sumArray("dst", "n", ckByte),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      return (reps) => {
        const t0 = performance.now();
        const dst = new Uint8Array(n);
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < n; i++) dst[i] = 7;
        }
        const ms = performance.now() - t0;
        return { ck: sumBytes(dst), ms };
      };
    },
  });
}

function bytesAllocRow({ op, call, plainBody, jsRun, cls, bound, reason, sumLines, note, smalls, extraInit, initOverride, repsLocked, copyAt }) {
  return defRow({
    module: "kernels/bytes",
    op,
    dtype: "byte",
    family: "bytes",
    class: cls,
    bound,
    floors: cls === "Accelerated" ? ["parity", bound === "compute" ? "acceleration" : "memoryBound"] : ["parity"],
    smalls: smalls ?? false,
    repsLocked: repsLocked ?? false,
    // The declared widened copy baseline: a memory-bound row whose one
    // pass moves `copyAt` times the size's bytes each way (the RGB plane
    // pair: n pixels read, 3n bytes written) names the multiple here, and
    // its memoryBound floor joins the family copy op measured at
    // `copyAt * n` — the harness's "the memory copy of the same bytes"
    // with the same bytes actually moved. The declaration rides the
    // stored row, so the gate's re-derivation and the merge templates
    // join the same reference the take measured.
    ...(copyAt !== undefined ? { copyAt } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: ['import "kernels/bytes";'],
      init:
        initOverride ??
        [
          "let n = ${n};",
          "let mut src = Bytes.new(n);",
          "let mut si = 0;",
          "while si < n {",
          "  src.push(0);",
          "  si += 1;",
          "}",
          "si = 0;",
          "while si < n {",
          "  src[si] = (si * 7 + 3) & 255;",
          "  si += 1;",
          "}",
          "let mut dst = Bytes.new(n);",
          "let mut di = 0;",
          "while di < n {",
          "  dst.push(0);",
          "  di += 1;",
          "}",
          "let mut cur = Bytes.new(n);",
          "let mut ci = 0;",
          "while ci < n {",
          "  cur.push(0);",
          "  ci += 1;",
          "}",
          "let mut prev = Bytes.new(n);",
          "let mut pj = 0;",
          "while pj < n {",
          "  prev.push(0);",
          "  pj += 1;",
          "}",
          "pj = 0;",
          "while pj < n {",
          "  prev[pj] = (pj * 13 + 5) & 255;",
          "  pj += 1;",
          "}",
          "let mut r2 = Bytes.new(n);",
          "let mut g2 = Bytes.new(n);",
          "let mut b2 = Bytes.new(n);",
          "let mut gi = 0;",
          "while gi < n {",
          "  r2.push(0);",
          "  g2.push(0);",
          "  b2.push(0);",
          "  gi += 1;",
          "}",
          "let mut i32src: Array[i32] = Array.new(n, 0);",
          "let mut ki = 0;",
          "while ki < n {",
          "  i32src[ki] = if ki % 4 == 0 { 300 } else if ki % 4 == 1 { 7 } else if ki % 4 == 2 { -1 } else { 128 };",
          "  ki += 1;",
          "}",
          "let mut z = Bytes.new(n);",
          "let mut zi = 0;",
          "while zi < n {",
          "  z.push(0);",
          "  zi += 1;",
          "}",
          "let srcWin = src[0..n];",
          ...(extraInit ?? []),
        ],
      libPass: () =>
        call.kind === "result"
          ? matchUnit(call.spelling)
          : call.kind === "plain"
            ? [`z = ${call.spelling};`]
            : [`${call.spelling};`],
      plainPass: () => plainBody,
      sum: () => sumLines ?? sumArray("z", "n", ckByte),
    },
    jsRun,
  });
}

// The bytes arms spell one shared init (every buffer a member may need)
// so the generated drivers stay uniform; each member uses its own.
const BYTES_JS_INIT = (n) => {
  const src = new Uint8Array(n);
  for (let i = 0; i < n; i++) src[i] = (i * 7 + 3) & 255;
  const prev = new Uint8Array(n);
  for (let i = 0; i < n; i++) prev[i] = (i * 13 + 5) & 255;
  const i32src = new Int32Array(n);
  for (let i = 0; i < n; i++) i32src[i] = i % 4 === 0 ? 300 : i % 4 === 1 ? 7 : i % 4 === 2 ? -1 : 128;
  return { src, prev, i32src };
};

bytesFillIntoRow();

bytesAllocRow({
  op: "fill",
  call: { spelling: "bytes.fill(n, 7)", kind: "plain" },
  cls: "Scalar",
  bound: "memory",
  reason:
    "the byte-set loop is the language's bulk-store shape — the compiler's deterministic bulk-fill lowering answers it with a memset that beats the splat walk on both engines",
  plainBody: [
    "let mut out = Bytes.new(n);",
    "let mut qi = 0;",
    "while qi < n {",
    "  out.push(7);",
    "  qi += 1;",
    "}",
    "z = out;",
  ],
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      let z = new Uint8Array(n);
      for (let r = 0; r < reps; r++) {
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) out[i] = 7;
        z = out;
      }
      const ms = performance.now() - t0;
      return { ck: sumBytes(z), ms };
    };
  },
});

bytesAllocRow({
  op: "copyInto",
  call: { spelling: "bytes.copyInto(dst, srcWin)", kind: "result" },
  cls: "Accelerated",
  bound: "memory",
  smalls: true,
  plainBody: ["let mut i = 0;", "while i < n {", "  dst[i] = src[i];", "  i += 1;", "}"],
  sumLines: sumArray("dst", "n", ckByte),
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const { src } = BYTES_JS_INIT(n);
      const dst = new Uint8Array(n);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) dst[i] = src[i];
      }
      const ms = performance.now() - t0;
      return { ck: sumBytes(dst), ms };
    };
  },
});

bytesAllocRow({
  op: "copy",
  call: { spelling: "bytes.copy(srcWin)", kind: "plain" },
  cls: "Accelerated",
  bound: "memory",
  plainBody: [
    "let mut out = Bytes.new(n);",
    "let mut qi = 0;",
    "while qi < n {",
    "  out.push(src[qi]);",
    "  qi += 1;",
    "}",
    "z = out;",
  ],
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const { src } = BYTES_JS_INIT(n);
      let z = new Uint8Array(n);
      for (let r = 0; r < reps; r++) {
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) out[i] = src[i];
        z = out;
      }
      const ms = performance.now() - t0;
      return { ck: sumBytes(z), ms };
    };
  },
});

bytesAllocRow({
  op: "addInto",
  call: { spelling: "bytes.addInto(cur, prev)", kind: "result" },
  cls: "Accelerated",
  bound: "memory",
  smalls: true,
  repsLocked: true,
  note: "the pass evolves cur cumulatively (the defilter's Up filter across the reps), so the checksum is a function of the rep count — the row's legs run the SAME rep count and the cross-engine law compares like with like",
  plainBody: ["let mut i = 0;", "while i < n {", "  cur[i] = cur[i] + prev[i];", "  i += 1;", "}"],
  sumLines: sumArray("cur", "n", ckByte),
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const { prev } = BYTES_JS_INIT(n);
      const cur = new Uint8Array(n);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) cur[i] = (cur[i] + prev[i]) & 255;
      }
      const ms = performance.now() - t0;
      return { ck: sumBytes(cur), ms };
    };
  },
});

// The RGB plane rows: n pixels, the interleaved source is 3n bytes (the
// same LCG-pattern fill), the planes n bytes each. Dedicated inits — the
// shared one sizes its buffers for the flat members. Both directions
// move 3n bytes each way per pass, so both declare `copyAt: 3`: their
// memoryBound floor joins the family copy op measured at 3n bytes — the
// same bytes the pair moves — never the n-byte copy the same-size key
// would name.
const DEIN_INIT = [
  "let n = ${n};",
  "let mut src = Bytes.new(3 * n);",
  "let mut si = 0;",
  "while si < 3 * n {",
  "  src.push(0);",
  "  si += 1;",
  "}",
  "si = 0;",
  "while si < 3 * n {",
  "  src[si] = (si * 7 + 3) & 255;",
  "  si += 1;",
  "}",
  "let mut r2 = Bytes.new(n);",
  "let mut g2 = Bytes.new(n);",
  "let mut b2 = Bytes.new(n);",
  "let mut pi = 0;",
  "while pi < n {",
  "  r2.push(0);",
  "  g2.push(0);",
  "  b2.push(0);",
  "  pi += 1;",
  "}",
  "let mut z = Bytes.new(n);",
  "let mut zi = 0;",
  "while zi < n {",
  "  z.push(0);",
  "  zi += 1;",
  "}",
];
const INTER_INIT = [
  "let n = ${n};",
  "let mut src = Bytes.new(3 * n);",
  "let mut si = 0;",
  "while si < 3 * n {",
  "  src.push(0);",
  "  si += 1;",
  "}",
  "si = 0;",
  "while si < 3 * n {",
  "  src[si] = (si * 7 + 3) & 255;",
  "  si += 1;",
  "}",
  "let mut r2 = Bytes.new(n);",
  "let mut g2 = Bytes.new(n);",
  "let mut b2 = Bytes.new(n);",
  "let mut pi = 0;",
  "while pi < n {",
  "  r2.push(0);",
  "  g2.push(0);",
  "  b2.push(0);",
  "  pi += 1;",
  "}",
  "let mut fi = 0;",
  "while fi < n {",
  "  r2[fi] = src[fi * 3];",
  "  g2[fi] = src[fi * 3 + 1];",
  "  b2[fi] = src[fi * 3 + 2];",
  "  fi += 1;",
  "}",
  "let mut dst = Bytes.new(3 * n);",
  "let mut di = 0;",
  "while di < 3 * n {",
  "  dst.push(0);",
  "  di += 1;",
  "}",
  "let mut z = Bytes.new(3 * n);",
  "let mut zi = 0;",
  "while zi < 3 * n {",
  "  z.push(0);",
  "  zi += 1;",
  "}",
];

/** The JS fill the plane rows spell (the same pattern as the drivers). */
function bytesPlaneInit(n) {
  const src = new Uint8Array(3 * n);
  for (let i = 0; i < 3 * n; i++) src[i] = (i * 7 + 3) & 255;
  return src;
}

function sum3Bytes(a, b, c) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) ck = (ck + BigInt(a[i]) + BigInt(b[i]) + BigInt(c[i])) & 0xffffffffffffffffn;
  return BigInt.asIntN(64, ck).toString();
}

bytesAllocRow({
  op: "deinterleave3Into",
  call: { spelling: "bytes.deinterleave3Into(r2, g2, b2, src, n)", kind: "result" },
  cls: "Accelerated",
  bound: "memory",
  copyAt: 3,
  initOverride: DEIN_INIT,
  note: "the RGB plane pair: nine zero-fill swizzles and six ors per sixteen pixels under the default build; the plain twin reads the stride-3 cells. The row declares copyAt: 3 — the pass reads the 3n-byte interleaved source and writes the three n-byte planes, three times the bytes the same-size copy moves, so its memoryBound floor joins the family copy op measured at three times the size, the same bytes the row moves (the declaration class the macInto rows spell beside)",
  plainBody: [
    "let mut i = 0;",
    "while i < n {",
    "  r2[i] = src[i * 3];",
    "  g2[i] = src[i * 3 + 1];",
    "  b2[i] = src[i * 3 + 2];",
    "  i += 1;",
    "}",
  ],
  sumLines: sum3Array("r2", "g2", "b2", "n", ckByte),
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const src = bytesPlaneInit(n);
      const r2 = new Uint8Array(n);
      const g2 = new Uint8Array(n);
      const b2 = new Uint8Array(n);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) {
          r2[i] = src[i * 3];
          g2[i] = src[i * 3 + 1];
          b2[i] = src[i * 3 + 2];
        }
      }
      const ms = performance.now() - t0;
      return { ck: sum3Bytes(r2, g2, b2), ms };
    };
  },
});

bytesAllocRow({
  op: "interleave3Into",
  call: { spelling: "bytes.interleave3Into(dst, r2, g2, b2, n)", kind: "result" },
  cls: "Accelerated",
  bound: "memory",
  copyAt: 3,
  initOverride: INTER_INIT,
  note: "the plane pair's reverse direction: the planes are filled once outside the rep loop (the deinterleave's own walk, the same fill every arm spells) and the pass rides on them; the default build rides the same nine zero-fill swizzles and six ors per sixteen pixels as the deinterleave direction, its gather tables carried in a struct built once per call. The row declares copyAt: 3 — the pass reads the three n-byte planes and writes the 3n-byte interleaved destination, three times the bytes the same-size copy moves, so its memoryBound floor joins the family copy op measured at three times the size, the same bytes the row moves (the declaration class the macInto rows spell beside)",
  sumLines: sumArray("dst", "3 * n", ckByte),
  plainBody: [
    "let mut i = 0;",
    "while i < n {",
    "  dst[i * 3] = r2[i];",
    "  dst[i * 3 + 1] = g2[i];",
    "  dst[i * 3 + 2] = b2[i];",
    "  i += 1;",
    "}",
  ],
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const src = bytesPlaneInit(n);
      const r2 = new Uint8Array(n);
      const g2 = new Uint8Array(n);
      const b2 = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        r2[i] = src[i * 3];
        g2[i] = src[i * 3 + 1];
        b2[i] = src[i * 3 + 2];
      }
      const dst = new Uint8Array(3 * n);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) {
          dst[i * 3] = r2[i];
          dst[i * 3 + 1] = g2[i];
          dst[i * 3 + 2] = b2[i];
        }
      }
      const ms = performance.now() - t0;
      return { ck: sumBytes(dst), ms };
    };
  },
});

bytesAllocRow({
  op: "packInto",
  call: { spelling: "bytes.packInto(dst, i32src)", kind: "result" },
  cls: "Accelerated",
  bound: "memory",
  note: "the saturating pack: the i32 pattern carries an over-range and an under-range member so the clamp is exercised",
  sumLines: sumArray("dst", "n", ckByte),
  plainBody: [
    "let mut i = 0;",
    "while i < n {",
    "  let v = i32src[i];",
    "  dst[i] = if v < 0 { 0 } else if v > 255 { 255 } else { v };",
    "  i += 1;",
    "}",
  ],
  jsRun: (cfg) => {
    const n = cfg.n;
    return (reps) => {
      const t0 = performance.now();
      const { i32src } = BYTES_JS_INIT(n);
      const dst = new Uint8Array(n);
      for (let r = 0; r < reps; r++) {
        for (let i = 0; i < n; i++) {
          const v = i32src[i];
          dst[i] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
      const ms = performance.now() - t0;
      return { ck: sumBytes(dst), ms };
    };
  },
});

// ======================================================== gemm rows =====
// The dense matmul cores, f64 and f32, allocating and Into forms. Every
// output cell accumulates over k ascending, one IEEE multiply and one
// IEEE add per term — bit-identical under every arm that spells the same
// chain (the SIMD walk vectorizes the output columns, keeping each
// cell's k-ascending chain). The Rust reference and the JS arm spell the
// same chain.

function matmulRow({ module, prefix, ty, op, call, kind, rust, smalls }) {
  const ck = ty === F64 ? ckF64 : ckF32;
  const kindSpelling = kind === "value" ? [`z = match ${call} { Ok(m2) => m2, Err(_) => return 1 };`] : matchUnit(call);
  return defRow({
    module,
    op,
    dtype: ty,
    family: "gemm",
    class: "Accelerated",
    bound: "compute",
    floors: ["parity", "acceleration", "rustBand"],
    smalls: smalls ?? false,
    driver: {
      imports: [`import "${module}";`],
      init: [
        "let m = ${m};",
        "let k = ${k};",
        "let n = ${n};",
        `let a: Array[${ty}] = Array.new(m * k, 1.25);`,
        `let b: Array[${ty}] = Array.new(k * n, 0.5);`,
        `let mut z: Array[${ty}] = Array.new(m * n, 0.0);`,
      ],
      libPass: () => kindSpelling,
      plainPass: () => [
        "let mut zi2 = 0;",
        "while zi2 < m * n {",
        "  z[zi2] = 0.0;",
        "  zi2 += 1;",
        "}",
        "let mut oi = 0;",
        "while oi < m {",
        "  let aBase = oi * k;",
        "  let oBase = oi * n;",
        "  let mut p = 0;",
        "  while p < k {",
        "    let v = a[aBase + p];",
        "    let bBase = p * n;",
        "    let mut oj = 0;",
        "    while oj < n {",
        "      z[oBase + oj] = z[oBase + oj] + v * b[bBase + oj];",
        "      oj += 1;",
        "    }",
        "    p += 1;",
        "  }",
        "  oi += 1;",
        "}",
      ],
      sum: () => sumArray("z", "m * n", ck),
    },
    jsRun: (cfg) => {
      const m = cfg.m;
      const k = cfg.k;
      const n = cfg.n;
      const Ctor = ty === F64 ? Float64Array : Float32Array;
      const jsSum = ty === F64 ? bitsSumF64 : bitsSumF32;
      const rnd = ty === F32 ? frOUND : (x) => x;
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(m * k).fill(1.25);
        const b = new Ctor(k * n).fill(0.5);
        const z = new Ctor(m * n);
        for (let r = 0; r < reps; r++) {
          z.fill(0.0);
          for (let i = 0; i < m; i++) {
            const aBase = i * k;
            const oBase = i * n;
            for (let p = 0; p < k; p++) {
              const v = a[aBase + p];
              const bBase = p * n;
              for (let j = 0; j < n; j++) {
                z[oBase + j] = rnd(z[oBase + j] + rnd(v * b[bBase + j]));
              }
            }
          }
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
    rust,
  });
}

matmulRow({
  module: "kernels/gemm",
  prefix: "gemm",
  ty: F64,
  op: "matmulInto",
  call: "gemm.matmulInto(z, a, b, m, k, n)",
  kind: "unit",
  rust: { export: "matmul_f64_timed", shape: (cfg) => [cfg.reps, cfg.m, cfg.k, cfg.n] },
});
matmulRow({
  module: "kernels/gemm",
  prefix: "gemm",
  ty: F64,
  op: "matmul",
  call: "gemm.matmul(a, b, m, k, n)",
  kind: "value",
});
matmulRow({
  module: "kernels/gemm",
  prefix: "gemm",
  ty: F32,
  op: "matmulIntoF32",
  call: "gemm.matmulIntoF32(z, a, b, m, k, n)",
  kind: "unit",
  // The f32 gemm is the mixed-precision fraction's baseline: it rides the
  // gemm-class extras (the 128 cube both engines, the 8 cube) so the
  // mixed rows' fraction joins exist at every shape both sides measure.
  smalls: true,
  rust: { export: "matmul_f32_timed", shape: (cfg) => [cfg.reps, cfg.m, cfg.k, cfg.n] },
});
matmulRow({
  module: "kernels/gemm",
  prefix: "gemm",
  ty: F32,
  op: "matmulF32",
  call: "gemm.matmulF32(a, b, m, k, n)",
  kind: "value",
});

// ================================================= convolution rows =====
// The 2-D valid and same convolutions over f32 and the 1-D full
// convolution over f64. Each output cell accumulates the ky-then-kx
// ascending multiply-add chain — bit-identical under every arm that
// spells it.

const CONV_NOTE =
  "the valid convolution: each output cell accumulates the ky-then-kx ascending multiply-add chain over the k x k kernel, so every arm that spells the chain is bit-identical";

function convRow({ op, call, kind, same, rust, smalls }) {
  const kindSpelling =
    kind === "value" ? [`z = match ${call} { Ok(m2) => m2, Err(_) => return 1 };`] : matchUnit(call);
  return defRow({
    module: "kernels/conv",
    op,
    dtype: F32,
    family: "convolution",
    class: "Accelerated",
    bound: "compute",
    floors: ["parity", "acceleration", ...(rust !== undefined ? ["rustBand"] : [])],
    smalls: smalls ?? false,
    ...(same ? { note: "the same-padding form: the rim taps are skipped, not added as zeros — the zero-sign law" } : { note: CONV_NOTE }),
    driver: {
      imports: ['import "kernels/conv";'],
      init: same
        ? [
            "let inRows = ${h};",
            "let inCols = ${w};",
            "let k = ${k};",
            "let outRows = inRows;",
            "let outCols = inCols;",
            "let cells = outRows * outCols;",
            "let input: Array[f32] = Array.new(inRows * inCols, 1.25);",
            "let kernel: Array[f32] = Array.new(k * k, 0.5);",
            "let mut z: Array[f32] = Array.new(cells, 0.0);",
          ]
        : [
            "let inRows = ${h};",
            "let inCols = ${w};",
            "let k = ${k};",
            "let outRows = inRows - k + 1;",
            "let outCols = inCols - k + 1;",
            "let cells = outRows * outCols;",
            "let input: Array[f32] = Array.new(inRows * inCols, 1.25);",
            "let kernel: Array[f32] = Array.new(k * k, 0.5);",
            "let mut z: Array[f32] = Array.new(cells, 0.0);",
          ],
      libPass: () => kindSpelling,
      plainPass: () =>
        same
          ? [
              "let pad = k / 2;",
              "let mut oy = 0;",
              "while oy < outRows {",
              "  let mut ox = 0;",
              "  while ox < outCols {",
              "    let mut acc: f32 = 0.0;",
              "    let mut ky = 0;",
              "    while ky < k {",
              "      let sy = oy + ky - pad;",
              "      if sy >= 0 && sy < inRows {",
              "        let iBase = sy * inCols;",
              "        let kBase = ky * k;",
              "        let mut kx = 0;",
              "        while kx < k {",
              "          let sx = ox + kx - pad;",
              "          if sx >= 0 && sx < inCols {",
              "            acc += kernel[kBase + kx] * input[iBase + sx];",
              "          }",
              "          kx += 1;",
              "        }",
              "      }",
              "      ky += 1;",
              "    }",
              "    z[oy * outCols + ox] = acc;",
              "    ox += 1;",
              "  }",
              "  oy += 1;",
              "}",
            ]
          : [
              "let mut oy = 0;",
              "while oy < outRows {",
              "  let mut ox = 0;",
              "  while ox < outCols {",
              "    let mut acc: f32 = 0.0;",
              "    let mut ky = 0;",
              "    while ky < k {",
              "      let iBase = (oy + ky) * inCols + ox;",
              "      let kBase = ky * k;",
              "      let mut kx = 0;",
              "      while kx < k {",
              "        acc += kernel[kBase + kx] * input[iBase + kx];",
              "        kx += 1;",
              "      }",
              "      ky += 1;",
              "    }",
              "    z[oy * outCols + ox] = acc;",
              "    ox += 1;",
              "  }",
              "  oy += 1;",
              "}",
            ],
      sum: () => sumArray("z", "cells", ckF32),
    },
    jsRun: (cfg) => {
      const h = cfg.h;
      const w = cfg.w;
      const k = cfg.k;
      const inRows = h;
      const inCols = w;
      const outRows = same ? h : h - k + 1;
      const outCols = same ? w : w - k + 1;
      const pad = same ? Math.floor(k / 2) : 0;
      return (reps) => {
        const t0 = performance.now();
        const input = new Float32Array(inRows * inCols).fill(1.25);
        const kernel = new Float32Array(k * k).fill(0.5);
        const z = new Float32Array(outRows * outCols);
        for (let r = 0; r < reps; r++) {
          for (let oy = 0; oy < outRows; oy++) {
            for (let ox = 0; ox < outCols; ox++) {
              let acc = 0.0;
              for (let ky = 0; ky < k; ky++) {
                const sy = same ? oy + ky - pad : oy + ky;
                if (same && (sy < 0 || sy >= inRows)) continue;
                const iBase = sy * inCols + (same ? 0 : ox);
                const kBase = ky * k;
                for (let kx = 0; kx < k; kx++) {
                  if (same) {
                    const sx = ox + kx - pad;
                    if (sx >= 0 && sx < inCols) {
                      acc = fr(acc + fr(kernel[kBase + kx] * input[sy * inCols + sx]));
                    }
                  } else {
                    acc = fr(acc + fr(kernel[kBase + kx] * input[iBase + kx]));
                  }
                }
              }
              z[oy * outCols + ox] = acc;
            }
          }
        }
        const ms = performance.now() - t0;
        return { ck: bitsSumF32(z), ms };
      };
    },
    rust,
  });
}

convRow({
  op: "conv2dValidIntoF32",
  call: "conv.conv2dValidIntoF32(z, input, inRows, inCols, kernel, k)",
  kind: "unit",
  same: false,
  rust: { export: "conv2d_valid_f32_timed", shape: (cfg) => [cfg.reps, cfg.h, cfg.w, cfg.k] },
});
convRow({
  op: "conv2dValidF32",
  call: "conv.conv2dValidF32(input, inRows, inCols, kernel, k)",
  kind: "value",
  same: false,
});
convRow({
  op: "conv2dSameIntoF32",
  call: "conv.conv2dSameIntoF32(z, input, inRows, inCols, kernel, k)",
  kind: "unit",
  same: true,
});
convRow({
  op: "conv2dSameF32",
  call: "conv.conv2dSameF32(input, inRows, inCols, kernel, k)",
  kind: "value",
  same: true,
});

// The 1-D full convolution over f64: out[i+j] += a[i] * b[j] — the
// package's own order. a = n cells, b = 32 taps.
defRow({
  module: "kernels/conv",
  op: "convolveF64",
  dtype: F64,
  family: "convolution",
  class: "Accelerated",
  bound: "compute",
  floors: ["parity", "acceleration"],
  note: "the 1-D full convolution over f64: every output cell sums the i+j ascending pair chain",
  driver: {
    imports: ['import "kernels/conv";'],
    init: [
      "let n = ${n};",
      "let taps = 32;",
      "let outLen = n + taps - 1;",
      "let a: Array[f64] = Array.new(n, 1.25);",
      "let b: Array[f64] = Array.new(taps, 0.5);",
      "let mut z: Array[f64] = Array.new(outLen, 0.0);",
    ],
    libPass: () => [`z = conv.convolveF64(a, b);`],
    plainPass: () => [
      "let mut out: Array[f64] = Array.new(outLen, 0.0);",
      "let mut i = 0;",
      "while i < n {",
      "  let av = a[i];",
      "  let mut j = 0;",
      "  while j < taps {",
      "    out[i + j] = out[i + j] + av * b[j];",
      "    j += 1;",
      "  }",
      "  i += 1;",
      "}",
      "z = out;",
    ],
    sum: () => sumArray("z", "outLen", ckF64),
  },
  jsRun: (cfg) => {
    const n = cfg.n;
    const taps = 32;
    const outLen = n + taps - 1;
    return (reps) => {
      const t0 = performance.now();
      const a = new Float64Array(n).fill(1.25);
      const b = new Float64Array(taps).fill(0.5);
      let z = new Float64Array(outLen);
      for (let r = 0; r < reps; r++) {
        const out = new Float64Array(outLen);
        for (let i = 0; i < n; i++) {
          const av = a[i];
          for (let j = 0; j < taps; j++) {
            out[i + j] = out[i + j] + av * b[j];
          }
        }
        z = out;
      }
      const ms = performance.now() - t0;
      return { ck: bitsSumF64(z), ms };
    };
  },
});

// ============================================================ FFT row ====
// The compute-kernel FFT the tree carries under lab/kernels (iterative
// radix-2 Cooley-Tukey over f64 re/im, the twiddle table built without
// trig from exact constants and correctly-rounded operations only — see
// that file's header). The rho driver embeds the kernel's own functions
// (read from lab/kernels/fft.rho, everything but its main), the JS arm
// imports the kernel's own JS twin (bit-identical by construction, the
// checksums must agree), and the Rust reference ports the same
// algorithm. The row's n=8 self-check rides every pass on every arm.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FFT_RHO = readFileSync(fileURLToPath(new URL("../kernels/fft.rho", import.meta.url)), "utf8");
// The kernel's functions, everything but its main: the source up to the
// file's own main.
const FFT_HELPER = FFT_RHO.slice(0, FFT_RHO.indexOf("fn main()")).trimEnd();
const fftjs = await import(new URL("../kernels/fft.mjs", import.meta.url).href);

defRow({
  module: "lab/kernels",
  op: "fft",
  dtype: F64,
  family: "fft",
  class: "Accelerated",
  bound: "compute",
  floors: ["parity", "acceleration", "rustBand"],
  note: "the radix-2 Cooley-Tukey FFT over f64 re/im, the twiddle table built without trig; the rho side is lab/kernels/fft.rho's own functions (the tree's compute-kernel row), the JS arm the kernel's own JS twin, the Rust reference the same algorithm; the n=8 self-check rides every pass on every arm",
  driver: {
    imports: [],
    helper: FFT_HELPER,
    init: ["let mut last: i64 = 0;"],
    libPass: (cfg) => [`last = fft_checksum(\${points});`],
    plainPass: (cfg) => [`last = fft_checksum(\${points});`],
    sum: () => ["ck = ck + last;"],
  },
  // The FFT row's rho arms have no library call: the kernels arm and the
  // plain arm are the SAME spelling (the kernel is the workload), so the
  // acceleration floor's twin is the scalar build of the same program.
  jsRun: (cfg) => {
    const points = cfg.points;
    return (reps) => {
      const t0 = performance.now();
      let last = 0n;
      for (let r = 0; r < reps; r++) {
        last = fftjs.checksum(points);
      }
      const ms = performance.now() - t0;
      return { ck: BigInt.asIntN(64, last).toString(), ms };
    };
  },
  rust: { export: "fft_timed", shape: (cfg) => [cfg.points, cfg.reps] },
});

