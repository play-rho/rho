/**
 * The operation table, part 4 of 4: the kernels/cmath rows — the complex
 * rows' dedicated kernels over `complex128` (dtype f64) and `complex64`
 * (dtype f32), one census row per public operation, classes as the
 * packages' perf-class manifest states them. Every row is a uniform
 * stream of complex cells in, one stream out. The elementwise rows
 * (copy, negate, conjugate, the real scale, the multiply and the
 * multiply-accumulate) are memory-bound elementwise walks — a cell is
 * two scalars wide, so the walk moves two to four times the bytes the
 * f64 rows move per cell against a handful of lane ops — and their
 * floors ride the parity and copy-multiple pair, the family's own copy
 * row the baseline reads beside (floor 2's memory-bound half, the
 * vector families' own classification of the same shapes). The modulus
 * rows are compute-bound and carry the acceleration pair alone, for the
 * reason their notes name; the argument rows carry no promise floor at
 * all — the measured transcription refusal their notes name.
 *
 * THE FILLS are exact-value fills every arm answers identically: the
 * components are small exact binary values whose products and sums are
 * exact, the modulus rides the scaled hypot's walk on the 3-4-5 triple
 * (the scaled squares sum to 1.5625, its root 1.25 exactly
 * representable, the rescale by 4 exact), and the argument rides the
 * (1,1) fill whose atan2 answers the segment-constant tail (an exact
 * constant, the atan(1) pair's hi + lo rerounding to hi). The checksum
 * law bites on any arm spelling the formula differently, never on
 * rounding. The JS arm rounds at every f32 step (fround) the way the
 * C64 row's own operators round, and mirrors the accumulators' order.
 */

import { performance } from "node:perf_hooks";
import { ROWS, defRow, F64, F32, ckF64, ckF32, fr } from "./table-base.mjs";

const C128 = "complex.Complex128";
const C64 = "complex.Complex64";

// The per-width constants the fills and the JS arms share.
const WIDTHS = {
  [F64]: {
    complex: C128,
    suffix: "C128",
    realTy: "f64",
    aRe: "3.0",
    aIm: "4.0",
    bRe: "1.0",
    bIm: "2.0",
    k: "2.0",
    jsARe: 3.0,
    jsAIm: 4.0,
    jsBRe: 1.0,
    jsBIm: 2.0,
    jsK: 2.0,
    round: (x) => x,
  },
  [F32]: {
    complex: C64,
    suffix: "C64",
    realTy: "f32",
    aRe: "3.0f32",
    aIm: "4.0f32",
    bRe: "1.0f32",
    bIm: "2.0f32",
    k: "2.0f32",
    jsARe: 3.0,
    jsAIm: 4.0,
    jsBRe: 1.0,
    jsBIm: 2.0,
    jsK: 2.0,
    round: fr,
  },
};

/** The complex checksum loop over `z` (n complex cells, re then im per
 * element — the JS arms sum their interleaved buffers in the same
 * order), or the real-output loop for the magnitude/phase rows. */
function sumLinesFor(n, width, realOut) {
  const ck = width === F64 ? ckF64 : ckF32;
  if (realOut) {
    return [
      "let mut cki = 0;",
      `while cki < ${n} {`,
      `  ${ck(`z[cki]`)}`,
      "  cki += 1;",
      "}",
    ];
  }
  return [
    "let mut cki = 0;",
    `while cki < ${n} {`,
    `  ${ck(`z[cki].re`)}`,
    `  ${ck(`z[cki].im`)}`,
    "  cki += 1;",
    "}",
  ];
}

// -- the checksum readers (the interleaved complex layout, re then im) --

const JSDV = new DataView(new ArrayBuffer(8));
const TWO_32 = 4294967296n;
const MASK64 = 0xffffffffffffffffn;

function bitsSumF64Local(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) {
    JSDV.setFloat64(0, a[i], true);
    ck = (ck + BigInt(JSDV.getUint32(4, true)) * TWO_32 + BigInt(JSDV.getUint32(0, true))) & MASK64;
  }
  return BigInt.asIntN(64, ck).toString();
}

function bitsSumF32Local(a) {
  let ck = 0n;
  for (let i = 0; i < a.length; i++) {
    JSDV.setFloat32(0, a[i], true);
    ck = (ck + BigInt(JSDV.getUint32(0, true) | 0)) & MASK64;
  }
  return BigInt.asIntN(64, ck).toString();
}

/**
 * The JS twin of the modulus walks the scalar algorithm itself, operation
 * for operation: std/math's scaled hypot with its binary-search ilogb and
 * the multiply-loop pow2 (the wasm sqrt is the IEEE root everywhere, so
 * Math.sqrt carries it). The twin answers the scalar arm's bits at every
 * input and rides the parity rounds as the same work, not a faster
 * stand-in.
 */
function rhoPow2(k) {
  let out = 1.0;
  let left = k;
  while (left > 0) {
    out = out * 2.0;
    left -= 1;
  }
  while (left < 0) {
    out = out / 2.0;
    left += 1;
  }
  return out;
}

function rhoIlogbAbs(ax) {
  let lo = -1075;
  let hi = 1024;
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (ax >= rhoPow2(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function rhoHypot(a, b) {
  if (Number.isNaN(a) || Number.isNaN(b)) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      return 1.0 / 0.0;
    }
    return 0.0 / 0.0;
  }
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return 1.0 / 0.0;
  }
  let ax = Math.abs(a);
  let bx = Math.abs(b);
  if (ax < bx) {
    const t = ax;
    ax = bx;
    bx = t;
  }
  if (ax === 0.0) {
    return 0.0;
  }
  const e = rhoIlogbAbs(ax);
  const sca = rhoPow2(e);
  const ax1 = ax / sca;
  const bx1 = bx / sca;
  return Math.sqrt(ax1 * ax1 + bx1 * bx1) * sca;
}

/**
 * One cmath row. `into` names the form family: true = the preallocated
 * `*Into` answer (family "elementwise"), false = the allocating public
 * form ("elementwise-allocating"). `withB` carries the binary ops'
 * second operand; `realOut` marks the magnitude/phase pair's real
 * output array; `refill` marks the accumulating rows (the multiply-
 * accumulate's `*Into` forms): the pass refills the accumulator window
 * with its fill BEFORE the accumulate, so the checksum is independent of
 * the rep count — the law the cross-engine comparison rides (the V8 leg
 * and the wasmtime leg ride different rep counts by design, and an
 * unre-filled accumulate answers a different integer per rep count).
 */
function cmathRow({ op, width, into, withB = false, realOut = false, zeroInit = false, refill = false, repsLocked = false, copyAt, argFill, libCall, plainBody, jsStep, note, floors, bound, cls }) {
  // The classification the measurements state: the elementwise walks are
  // memory-bound elementwise (two to four scalars of traffic per cell
  // against a handful of lane ops), so their floors ride the copy
  // multiple against the family's own copy row; the modulus rows are
  // compute-bound and ride the acceleration pair; the argument rows
  // carry no promise floor at all — the measured transcription refusal
  // their notes name (rho-numerics/2's no-promise verdict, measured,
  // the readings riding the sizes block).
  const rowBound = bound ?? (realOut ? "compute" : "memory");
  const rowFloors = floors ?? (realOut ? ["acceleration"] : ["parity", "memoryBound"]);
  const w = WIDTHS[width];
  const s = w.suffix;
  const zDecl = realOut
    ? `let mut z: Array[${w.realTy}] = Array.new(n, 0.0);`
    : `let mut z: Array[${w.complex}] = Array.new(n, ${w.complex} { re: ${zeroInit ? "0.0" : "1.0"}, im: ${zeroInit ? "0.0" : "1.0"} });`;
  // The per-pass refill of the accumulator window (the same window the
  // call writes through): every arm — the library call, the scalar twin,
  // the plain walk and the JS twin — spells it identically, so the
  // refill's own cost rides every side alike and the checksum answers
  // one integer at any rep count.
  const refillLines = refill
    ? [
        "let mut ri = 0;",
        "while ri < n {",
        `  zw[ri] = ${w.complex} { re: 1.0, im: 1.0 };`,
        "  ri += 1;",
        "}",
      ]
    : [];
  const aDecl = (ww) =>
    `let a: Array[${ww.complex}] = Array.new(n, ${ww.complex} { re: ${(argFill ?? ww).aRe}, im: ${(argFill ?? ww).aIm} });`;
  const bDecl = (ww) =>
    `let b: Array[${ww.complex}] = Array.new(n, ${ww.complex} { re: ${ww.bRe}, im: ${ww.bIm} });`;
  const allocInit = `${w.complex} { re: ${zeroInit ? "0.0" : "1.0"}, im: ${zeroInit ? "0.0" : "1.0"} }`;
  return defRow({
    module: "kernels/cmath",
    op,
    dtype: width,
    family: into ? "elementwise" : "elementwise-allocating",
    class: cls ?? "Accelerated",
    bound: rowBound,
    floors: rowFloors,
    smalls: false,
    // The transcendental rows' lock: the call-heavy hypot/atan2 chains
    // cost milliseconds per pass at 400 reps on V8, so the wasmtime
    // leg's 40x rep scale buys nothing the clock's jitter needs and
    // puts minutes on every spawn (measured: the 2026-12-29 take's
    // magnitude rows rode five-minute spawns under sibling-lane load).
    // A locked row rides the same rep count on both engines; the
    // record's per-entry reps fields state what rode.
    ...(repsLocked ? { repsLocked: true } : {}),
    // The declared widened copy baseline (the RGB plane pair's class): a
    // memory-bound row whose one pass moves a declared multiple of the
    // size's bytes names the multiple here and its memoryBound floor
    // joins the family copy op measured at that width — the same bytes
    // the row moves — instead of the same-size copy.
    ...(copyAt !== undefined ? { copyAt } : {}),
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: ['import "kernels/cmath";', 'import "std/complex";', 'import "std/math";'],
      init: [
        "let n = ${n};",
        aDecl(w),
        ...(withB ? [bDecl(w)] : []),
        zDecl,
        // The root slices the rep loop's call reads: taken once, outside
        // the loop (the slice law's own spelling).
        `let aw = a[0..n];`,
        ...(withB ? [`let bw = b[0..n];`] : []),
        ...(into ? [`let mut zw = z[0..n];`] : []),
      ],
      libPass: () => (into ? [
        ...refillLines,
        `match cmath.${libCall} {`,
        "  Ok(_) => {},",
        "  Err(_) => return 1,",
        "};",
      ] : [
        `z = match cmath.${libCall} {`,
        "  Ok(v) => v,",
        "  Err(_) => return 1,",
        "};",
      ]),
      plainPass: () => (into ? [...refillLines, ...plainBody(w, "zw[i]")] : [
        `let mut out: Array[${realOut ? w.realTy : w.complex}] = Array.new(n, ${realOut ? "0.0" : allocInit});`,
        ...plainBody(w, "out[i]"),
        "z = out;",
      ]),
      sum: () => sumLinesFor("n", width, realOut),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Cell = width === F64 ? Float64Array : Float32Array;
      const jsSum = width === F64 ? bitsSumF64Local : bitsSumF32Local;
      return (reps) => {
        const t0 = performance.now();
        const a = new Cell(2 * n);
        for (let i = 0; i < n; i++) {
          a[2 * i] = (argFill ?? w).jsARe;
          a[2 * i + 1] = (argFill ?? w).jsAIm;
        }
        const b = withB ? new Cell(2 * n) : null;
        if (withB) {
          for (let i = 0; i < n; i++) {
            b[2 * i] = w.jsBRe;
            b[2 * i + 1] = w.jsBIm;
          }
        }
        const z = new Cell(realOut ? n : 2 * n);
        if (!realOut) z.fill(1.0);
        for (let r = 0; r < reps; r++) {
          if (into) {
            if (refill) {
              for (let i = 0; i < n; i++) {
                z[2 * i] = 1.0;
                z[2 * i + 1] = 1.0;
              }
            }
            jsStep(n, a, b, z, w);
          } else {
            const out = new Cell(realOut ? n : 2 * n);
            if (!realOut) out.fill(zeroInit ? 0.0 : 1.0);
            jsStep(n, a, b, out, w);
            z.set(out);
          }
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
  });
}

for (const width of [F64, F32]) {
  const w = WIDTHS[width];
  const s = w.suffix;

  // -- the copy: the family's same-bytes memory baseline (the copy
  //    multiples read beside it; the harvested reference is the whole
  //    ALLOCATING call — allocation included, the vector families' own
  //    law, so copy rides after copyInto and its reading wins the key) --
  cmathRow({
    op: `copyInto${s}`,
    width,
    into: true,
    libCall: `copyInto${s}(zw, aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        z[2 * i] = w2.round(a[2 * i]);
        z[2 * i + 1] = w2.round(a[2 * i + 1]);
      }
    },
    note: `the complex${width === F64 ? "128" : "64"} copy: the cells' interleaved words moved verbatim through the row's window moves — the same-bytes memory baseline the family's elementwise copy multiples read beside`,
  });

  cmathRow({
    op: `copy${s}`,
    width,
    into: false,
    libCall: `copy${s}(aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        out[2 * i] = w2.round(a[2 * i]);
        out[2 * i + 1] = w2.round(a[2 * i + 1]);
      }
    },
    note: `the allocating complex${width === F64 ? "128" : "64"} copy — the whole allocating call is the harvested memory reference for the ${width} cmath rows, allocation included (the vector families' own law)`,
  });

  const set2 = (at, reExpr, imExpr) => `${at} = ${w.complex} { re: ${reExpr}, im: ${imExpr} };`;
  const mulRe = (A, B) => `${A}.re * ${B}.re - ${A}.im * ${B}.im`;
  const mulIm = (A, B) => `${A}.re * ${B}.im + ${A}.im * ${B}.re`;
  const jsMul = (w2, a, b, i) => {
    const ar = a[2 * i], ai = a[2 * i + 1], br = b[2 * i], bi = b[2 * i + 1];
    const p0 = w2.round(w2.round(ar * br) - w2.round(ai * bi));
    const p1 = w2.round(w2.round(ar * bi) + w2.round(ai * br));
    return [p0, p1];
  };

  // -- negation: the IEEE sign flip on both components --
  cmathRow({
    op: `negInto${s}`,
    width,
    into: true,
    libCall: `negInto${s}(zw, aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = -a[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        z[2 * i] = w2.round(-a[2 * i]);
        z[2 * i + 1] = w2.round(-a[2 * i + 1]);
      }
    },
    note: `the complex${width === F64 ? "128" : "64"} negation: the IEEE sign flip on both components through the row's lane shape — a memory-bound elementwise walk (two scalars per cell), so the floor is the copy multiple and the family's own copy row reads beside`,
  });

  cmathRow({
    op: `neg${s}`,
    width,
    into: false,
    libCall: `neg${s}(aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = -a[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        out[2 * i] = w2.round(-a[2 * i]);
        out[2 * i + 1] = w2.round(-a[2 * i + 1]);
      }
    },
    note: `the allocating complex${width === F64 ? "128" : "64"} negation`,
  });

  // -- conjugate: the imaginary sign flip --
  cmathRow({
    op: `conjugateInto${s}`,
    width,
    into: true,
    libCall: `conjugateInto${s}(zw, aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i].conjugate();`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        z[2 * i] = w2.round(a[2 * i]);
        z[2 * i + 1] = w2.round(-a[2 * i + 1]);
      }
    },
    note: `the complex${width === F64 ? "128" : "64"} conjugation: the imaginary lanes' sign flip through the bitcast bridge`,
  });

  cmathRow({
    op: `conjugate${s}`,
    width,
    into: false,
    libCall: `conjugate${s}(aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i].conjugate();`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        out[2 * i] = w2.round(a[2 * i]);
        out[2 * i + 1] = w2.round(-a[2 * i + 1]);
      }
    },
    note: `the allocating complex${width === F64 ? "128" : "64"} conjugation`,
  });

  // -- the real scale: every component times the scalar --
  cmathRow({
    op: `realScaleInto${s}`,
    width,
    into: true,
    libCall: `realScaleInto${s}(zw, aw, ${w.k})`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i] * ${w2.k};`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        z[2 * i] = w2.round(a[2 * i] * w2.jsK);
        z[2 * i + 1] = w2.round(a[2 * i + 1] * w2.jsK);
      }
    },
    note: `the complex${width === F64 ? "128" : "64"} real scale (an exact doubling at the fill)`,
  });

  cmathRow({
    op: `realScale${s}`,
    width,
    into: false,
    libCall: `realScale${s}(aw, ${w.k})`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i] * ${w2.k};`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        out[2 * i] = w2.round(a[2 * i] * w2.jsK);
        out[2 * i + 1] = w2.round(a[2 * i + 1] * w2.jsK);
      }
    },
    note: `the allocating complex${width === F64 ? "128" : "64"} real scale`,
  });

  // -- the four-product multiply --
  cmathRow({
    op: `mulInto${s}`,
    width,
    into: true,
    withB: true,
    libCall: `mulInto${s}(zw, aw, bw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i] * b[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        const [p0, p1] = jsMul(w2, a, b, i);
        z[2 * i] = p0;
        z[2 * i + 1] = p1;
      }
    },
    note: `the complex${width === F64 ? "128" : "64"} four-product multiply (the pairings the lane arms multiply full width)`,
  });

  cmathRow({
    op: `mul${s}`,
    width,
    into: false,
    withB: true,
    libCall: `mul${s}(aw, bw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i] * b[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        const [p0, p1] = jsMul(w2, a, b, i);
        out[2 * i] = p0;
        out[2 * i + 1] = p1;
      }
    },
    note: `the allocating complex${width === F64 ? "128" : "64"} multiply`,
  });

  // -- the multiply-accumulate: acc += a*b (the accumulator z starts at
  // (1, 1) and the pass REFILLS it every pass, so the checksum answers
  // one integer at any rep count — the accumulating *Into forms are the
  // rows where a pass-to-pass accumulation would otherwise make the
  // wasmtime leg's scaled rep ladder answer a different integer than the
  // V8 leg's; the fill keeps every accumulated cell an exact small
  // integer, so the refill's own ladder rounds nowhere to differ) --
  cmathRow({
    op: `macInto${s}`,
    width,
    into: true,
    withB: true,
    refill: true,
    copyAt: 2,
    libCall: `macInto${s}(zw, aw, bw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = ${at} + a[i] * b[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        const [p0, p1] = jsMul(w2, a, b, i);
        z[2 * i] = w2.round(z[2 * i] + p0);
        z[2 * i + 1] = w2.round(z[2 * i + 1] + p1);
      }
    },
    note: `the complex${width === F64 ? "128" : "64"} multiply-accumulate (the accumulator refilled every pass). The row declares copyAt: 2 — the read-modify-write op reads three windows (a, b, the accumulator) and writes one, twice the bytes the same-size copy moves, so its memoryBound floor joins the family copy op measured at twice the size, the same bytes the row moves (the RGB plane pair's declaration class: a same-size join reads a copy of half the row's bytes and the bar cannot hold for any spelling of the walk — the kernel's records carry the measured spelling sweep); the per-pass accumulator refill is the rep-count law's scaffolding, spelled identically by every arm, and rides the measured arm beside the op`,
  });

  cmathRow({
    op: `mac${s}`,
    width,
    into: false,
    withB: true,
    zeroInit: true,
    libCall: `mac${s}(aw, bw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = a[i] * b[i];`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        const [p0, p1] = jsMul(w2, a, b, i);
        out[2 * i] = p0;
        out[2 * i + 1] = p1;
      }
    },
    note: `the allocating complex${width === F64 ? "128" : "64"} multiply-accumulate (the fresh accumulator starts at zero every pass, the answer the products)`,
  });

  // -- magnitude and phase: the real-output pair; the phase rows fill
  // (1, 1), the argument's exact segment constant --
  const argFill = width === F64 ? { aRe: "1.0", aIm: "1.0", jsARe: 1.0, jsAIm: 1.0 } : { aRe: "1.0f32", aIm: "1.0f32", jsARe: 1.0, jsAIm: 1.0 };

  cmathRow({
    op: `magnitudeInto${s}`,
    width,
    into: true,
    realOut: true,
    repsLocked: true,
    libCall: `magnitudeInto${s}(zw, aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = math.hypot(a[i].re, a[i].im)${width === F64 ? ";" : " as f32;"}`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        z[i] = w2.round(rhoHypot(a[2 * i], a[2 * i + 1]));
      }
    },
    floors: ["acceleration"],
    note: `the complex${width === F64 ? "128" : "64"} modulus: the scaled hypot (the 3-4-5 triple's exact walk at the fill), the promote-demote seam on the narrow row; the floors carry the acceleration pair alone — the scalar spelling is std/math's portable hypot, a call-heavy transcendental whose JS twin (the same algorithm, the JIT's own tier) outpaces the wasm scalar walk by an engine constant, not a library claim`,
  });

  cmathRow({
    op: `magnitude${s}`,
    width,
    into: false,
    realOut: true,
    repsLocked: true,
    libCall: `magnitude${s}(aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = math.hypot(a[i].re, a[i].im)${width === F64 ? ";" : " as f32;"}`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        out[i] = w2.round(rhoHypot(a[2 * i], a[2 * i + 1]));
      }
    },
    floors: ["acceleration"],
    note: `the allocating complex${width === F64 ? "128" : "64"} modulus (the same hypot walk; the acceleration floor alone, for the reason the Into row's note names)`,
  });

  cmathRow({
    op: `phaseInto${s}`,
    width,
    into: true,
    realOut: true,
    repsLocked: true,
    argFill,
    libCall: `phaseInto${s}(zw, aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = math.atan2(a[i].im, a[i].re)${width === F64 ? ";" : " as f32;"}`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, z, w2) => {
      for (let i = 0; i < n2; i++) {
        z[i] = w2.round(Math.atan2(a[2 * i + 1], a[2 * i]));
      }
    },
    floors: [],
    cls: "Scalar",
    note: `the complex${width === F64 ? "128" : "64"} argument: atan2(im, re) (the (1,1) fill rides the segment-constant tail, an exact answer every arm spells identically). The row carries NO promise floor — the measured refusal, not a spelling debt: the bit law pins the lane spelling to std/math's atan2 algorithm per lane, and the branch-free transcription of that chain (every quadrant band computed, selects everywhere) measured about 2.7x slower per cell than the branchy scalar walk whose branches predict, on both engines (the lane's records carry the readings; the shipped kernel routes the scalar walk under every build since), so no acceleration promise can be stated; the parity band cannot ride either — the scalar walk's JS twin answers on the host Math.atan2's own native tier, an engine constant, not a library claim (the modulus row's note names the same class)`,
  });

  cmathRow({
    op: `phase${s}`,
    width,
    into: false,
    realOut: true,
    repsLocked: true,
    argFill,
    libCall: `phase${s}(aw)`,
    plainBody: (w2, at) => [
      "let mut i = 0;",
      "while i < n {",
      `  ${at} = math.atan2(a[i].im, a[i].re)${width === F64 ? ";" : " as f32;"}`,
      "  i += 1;",
      "}",
    ],
    jsStep: (n2, a, b, out, w2) => {
      for (let i = 0; i < n2; i++) {
        out[i] = w2.round(Math.atan2(a[2 * i + 1], a[2 * i]));
      }
    },
    floors: [],
    cls: "Scalar",
    note: `the allocating complex${width === F64 ? "128" : "64"} argument (no promise floor, for the reason the Into row's note names — the measured transcription refusal)`,
  });
}
