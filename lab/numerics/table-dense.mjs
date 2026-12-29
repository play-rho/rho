/**
 * The operation table, part 3 of 3: the ndarray package's high-level
 * dense-array paths — the rows the parity promise names ("a high-level
 * dense-array call — an elementwise operation, a reduction, matmul — is
 * at most the same 1.10x of the JS TypedArray loop that does the whole
 * call's work, so the wrappers above a kernel are judged with it").
 * The calls ride the consolidated generic surface: the structural half
 * (`from`/`zeros`/`filled`) is `ndarray/array`, the arithmetic half is
 * `ndarray/numeric`, both generic over the dtype row.
 *
 * Every dense row times the WHOLE public call: the shape gate, the
 * output allocation where the form allocates, and the kernels call the
 * face spells. The JS arm does the whole call's work (allocation
 * included); the plain twin is the flat loop a consumer spells over
 * plain arrays, allocating its own output where the form allocates. The
 * checksum rides one shared plain-array variable (`zdata`) both arms
 * assign — the library arm hands the answer NdArray's own flat to it
 * (a reference, no copy), the plain twin its fresh array — so one sum
 * serves both arms of a config.
 */

import { performance } from "node:perf_hooks";
import {
  ROWS,
  defRow,
  F64,
  F32,
  I32,
  ckOf,
  ckF32,
  ckF64,
  ckI32,
  matchUnit,
  bitsSumF64,
  bitsSumF32,
  sumI32,
  fr,
} from "./table-base.mjs";

const A_VAL = { [F64]: 1.25, [F32]: 1.25, [I32]: 3, i64: 3 };
const B_VAL = { [F64]: 0.5, [F32]: 0.5, [I32]: 5, i64: 5 };
const ZERO = { [F64]: "0.0", [F32]: "0.0", [I32]: "0", i64: "0" };
/** The rho spellings of the fills (the JS fills use A_VAL/JS fill values
 * below — the i64 arrays fill with BigInt values). */
const RHO_A = { [F64]: "1.25", [F32]: "1.25", [I32]: "3", i64: "3" };
const RHO_B = { [F64]: "0.5", [F32]: "0.5", [I32]: "5", i64: "5" };
const JS_A = { [F64]: 1.25, [F32]: 1.25, [I32]: 3, i64: 3n };
const JS_B = { [F64]: 0.5, [F32]: 0.5, [I32]: 5, i64: 5n };

function jsSumOf(ty) {
  return ty === F64 ? bitsSumF64 : ty === F32 ? bitsSumF32 : sumI32;
}

function ctorOf(ty) {
  return ty === F64 ? Float64Array : ty === F32 ? Float32Array : ty === I32 ? Int32Array : BigInt64Array;
}

/** The rho init the dense rows share: n, the shape, two data arrays, the
 * two NdArrays, and the checksum carrier. `extras` adds the pass's
 * output declarations (an NdArray `out`, a plain `out2`, both where the
 * form needs them). */
function denseInit(ty, extras = []) {
  const lines = [
    "let n = ${n};",
    "let shape: Array[i32] = [n];",
    `let dataA: Array[${ty}] = Array.new(n, ${RHO_A[ty]});`,
    `let dataB: Array[${ty}] = Array.new(n, ${RHO_B[ty]});`,
    `let a = match array.from[${ty}](dataA, shape) { Ok(m) => m, Err(_) => return 1 };`,
    `let b = match array.from[${ty}](dataB, shape) { Ok(m) => m, Err(_) => return 1 };`,
    `let mut zdata: Array[${ty}] = Array.new(1, ${ZERO[ty]});`,
    ...extras,
  ];
  return lines;
}

/** The dense checksum over the shared `zdata` carrier. */
function denseSum(ty) {
  return [
    "let mut cki = 0;",
    `while cki < n {`,
    `  ${ckOf(ty)("zdata[cki]")}`,
    "  cki += 1;",
    "}",
  ];
}

/** An allocating elementwise row of a dense face. */
function denseAllocRow({ mod, ty, op, call, plainStep, jsStep, smalls, note }) {
  return defRow({
    module: `ndarray/${mod}`,
    op,
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "memory",
    floors: ["parity"],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
      init: denseInit(ty),
      libPass: () => [
        `let z = match ${call} { Ok(m) => m, Err(_) => return 1 };`,
        "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
      ],
      plainPass: () => [
        `let mut out: Array[${ty}] = Array.new(n, ${ZERO[ty]});`,
        "let mut i = 0;",
        "while i < n {",
        `  ${plainStep.replace(/out\[/g, "out[")}`,
        "  i += 1;",
        "}",
        "zdata = out;",
      ],
      sum: () => denseSum(ty),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      const jsSum = jsSumOf(ty);
      const jA = JS_A[ty];
      const jB = JS_B[ty];
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(jA);
        const b = new Ctor(n).fill(jB);
        let z = new Ctor(n);
        for (let r = 0; r < reps; r++) {
          const out = new Ctor(n);
          for (let i = 0; i < n; i++) {
            out[i] = jsStep(i, a, b);
          }
          z = out;
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
  });
}

/** The Into (no-temporary) elementwise row: the pass writes a prebuilt
 * output on both sides. `withC` builds the third operand NdArray (the
 * fused multiply-add's addend). */
function denseIntoRow({ mod, ty, op, call, plainStep, jsStep, smalls, note, withC }) {
  return defRow({
    module: `ndarray/${mod}`,
    op,
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "memory",
    floors: ["parity"],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
      init: denseInit(ty, [
        `let out = match array.zeros[${ty}](shape) { Ok(m) => m, Err(_) => return 1 };`,
        `let mut out2: Array[${ty}] = Array.new(n, ${ZERO[ty]});`,
        ...(withC ? [`let c = match array.filled[${ty}](${ty === I32 ? "5" : "0.5"}, shape) { Ok(m) => m, Err(_) => return 1 };`] : []),
      ]),
      libPass: () => [...matchUnit(call), "zdata = match array.cellsOf(out) { Ok(cs) => cs, Err(_) => return 1 };"],
      plainPass: () => [
        "let mut i = 0;",
        "while i < n {",
        `  ${plainStep}`,
        "  i += 1;",
        "}",
        "zdata = out2;",
      ],
      sum: () => denseSum(ty),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      const jsSum = jsSumOf(ty);
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(JS_A[ty]);
        const b = new Ctor(n).fill(JS_B[ty]);
        const z = new Ctor(n);
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < n; i++) {
            z[i] = jsStep(i, a, b);
          }
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
  });
}

/** The in-place row (scaleInPlace): the array mutates itself every pass
 * (the values decay along the same exact chain on every arm); the plain
 * twin decays its own plain array. */
function denseInPlaceRow({ mod, ty, op, call, k, plainStep, jsStep, smalls, note, repsLocked }) {
  return defRow({
    module: `ndarray/${mod}`,
    op,
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "memory",
    floors: ["parity"],
    smalls: smalls ?? false,
    repsLocked: repsLocked ?? false,
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
      init: denseInit(ty, [`let mut out2: Array[${ty}] = Array.new(n, ${RHO_A[ty]});`]),
      libPass: () => [`${call};`, "zdata = match array.cellsOf(a) { Ok(cs) => cs, Err(_) => return 1 };"],
      plainPass: () => [
        "let mut i = 0;",
        "while i < n {",
        `  ${plainStep}`,
        "  i += 1;",
        "}",
        "zdata = out2;",
      ],
      sum: () => denseSum(ty),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      const jsSum = jsSumOf(ty);
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(JS_A[ty]);
        for (let r = 0; r < reps; r++) {
          for (let i = 0; i < n; i++) {
            a[i] = jsStep(a[i]);
          }
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(a), ms };
      };
    },
  });
}

/** The broadcast zip row: [64 x 64] + [1 x 64] over a flat ${n} = 4096 —
 * the stretch walk against the caller's flat double loop. */
function denseBroadcastRow({ mod, ty, op, into, call, smalls, note }) {
  const width = 64;
  const jsStep = (i, a, b, W) => (ty === F32 ? fr(a[i] + b[i % W]) : a[i] + b[i % W]);
  const jsSum = ty === F64 ? bitsSumF64 : bitsSumF32;
  const Ctor = ty === F64 ? Float64Array : Float32Array;
  return defRow({
    module: `ndarray/${mod}`,
    op,
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "memory",
    floors: ["parity"],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
      init: [
        "let n = ${n};",
        "let w = 64;",
        "let sa: Array[i32] = [n / w, w];",
        "let sb: Array[i32] = [1, w];",
        `let dataA: Array[${ty}] = Array.new(n, ${RHO_A[ty]});`,
        `let dataB: Array[${ty}] = Array.new(w, ${RHO_B[ty]});`,
        `let a = match array.from[${ty}](dataA, sa) { Ok(m) => m, Err(_) => return 1 };`,
        `let b = match array.from[${ty}](dataB, sb) { Ok(m) => m, Err(_) => return 1 };`,
        ...(into
          ? [
              `let out = match array.zeros[${ty}](sa) { Ok(m) => m, Err(_) => return 1 };`,
              `let mut out2: Array[${ty}] = Array.new(n, ${ZERO[ty]});`,
              `let mut zdata: Array[${ty}] = Array.new(1, ${ZERO[ty]});`,
            ]
          : [`let mut zdata: Array[${ty}] = Array.new(1, ${ZERO[ty]});`]),
      ],
      libPass: () =>
        into
          ? [...matchUnit(call), "zdata = match array.cellsOf(out) { Ok(cs) => cs, Err(_) => return 1 };"]
          : [`let z = match ${call} { Ok(m) => m, Err(_) => return 1 };`, "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };"],
      plainPass: () => [
        into ? "" : `let mut out: Array[${ty}] = Array.new(n, ${ZERO[ty]});`,
        "let mut i = 0;",
        "while i < n {",
        "  let j = i - (i / w) * w;",
        `  ${into ? "out2[i]" : "out[i]"} = dataA[i] + dataB[j];`,
        "  i += 1;",
        "}",
        `zdata = ${into ? "out2" : "out"};`,
      ].filter((l) => l !== ""),
      sum: () => denseSum(ty),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const W = 64;
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(JS_A[ty]);
        const b = new Ctor(W).fill(JS_B[ty]);
        let z = new Ctor(n);
        for (let r = 0; r < reps; r++) {
          const out = into ? z : new Ctor(n);
          for (let i = 0; i < n; i++) {
            out[i] = jsStep(i, a, b, W);
          }
          z = out;
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
  });
}

/** The dense reduction row: the whole public call answers a scalar. */
function denseReductionRow({ mod, ty, op, libAssign, plainBody, jsStep, resultTy = "f", scalarVar = "s", smalls, note }) {
  const scalarDecl =
    scalarVar === "c" ? "let mut c: i32 = 0;" : resultTy === "i64" ? "let mut s: i64 = 0;" : `let mut s: ${ty} = 0.0;`;
  const ckLine = scalarVar === "c" ? ckI32("c") : resultTy === "i64" ? "ck = ck + s;" : ckOf(ty)("s");
  const Ctor = ctorOf(ty);
  return defRow({
    module: `ndarray/${mod}`,
    op,
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "memory",
    floors: ["parity"],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
      init: [...denseInit(ty), scalarDecl],
      libPass: () => [libAssign],
      plainPass: () => plainBody,
      sum: () => [ckLine],
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(JS_A[ty]);
        const b = new Ctor(n).fill(JS_B[ty]);
        let s = resultTy === "i64" ? 0n : 0;
        let c = 0;
        for (let r = 0; r < reps; r++) {
          const out = jsStep(a, b);
          if (scalarVar === "c") c = out;
          else s = out;
        }
        const ms = performance.now() - t0;
        let ck;
        if (resultTy === "i64") ck = BigInt.asIntN(64, s).toString();
        else if (ty === I32 || ty === "i64") ck = BigInt.asIntN(64, BigInt(scalarVar === "c" ? c : s)).toString();
        else if (scalarVar === "c") ck = BigInt.asIntN(64, BigInt(c)).toString();
        else ck = ty === F64 ? bitsSumF64(Float64Array.of(s)) : bitsSumF32(Float32Array.of(s));
        return { ck, ms };
      };
    },
  });
}

/** The dense matmul row: [m x k] x [k x n], the whole public call (the
 * shape gate, the fresh output NdArray, the kernels core call). */
function denseMatmulRow({ mod, ty, op, call, rust, smalls }) {
  const ck = ty === F64 ? ckF64 : ckF32;
  const jsSum = ty === F64 ? bitsSumF64 : bitsSumF32;
  const Ctor = ty === F64 ? Float64Array : Float32Array;
  const rnd = ty === F32 ? fr : (x) => x;
  return defRow({
    module: `ndarray/${mod}`,
    op,
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "compute",
    floors: ["parity", "rustBand"],
    smalls: smalls ?? false,
    note: "the whole public matmul call over the row-major flats the faces store (the call enters the kernels core with the arrays' own flats, no copy)",
    driver: {
      imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
      init: [
        "let m = ${m};",
        "let k = ${k};",
        "let n = ${n};",
        "let sa: Array[i32] = [m, k];",
        "let sb: Array[i32] = [k, n];",
        `let dataA: Array[${ty}] = Array.new(m * k, 1.25);`,
        `let dataB: Array[${ty}] = Array.new(k * n, 0.5);`,
        `let a = match array.from[${ty}](dataA, sa) { Ok(m2) => m2, Err(_) => return 1 };`,
        `let b = match array.from[${ty}](dataB, sb) { Ok(m2) => m2, Err(_) => return 1 };`,
        `let mut zdata: Array[${ty}] = Array.new(1, ${ZERO[ty]});`,
      ],
      libPass: () => [
        `let z = match ${call} { Ok(m2) => m2, Err(_) => return 1 };`,
        "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
      ],
      plainPass: () => [
        `let mut out: Array[${ty}] = Array.new(m * n, ${ZERO[ty]});`,
        "let mut oi = 0;",
        "while oi < m {",
        "  let aBase = oi * k;",
        "  let oBase = oi * n;",
        "  let mut p = 0;",
        "  while p < k {",
        "    let v = dataA[aBase + p];",
        "    let bBase = p * n;",
        "    let mut oj = 0;",
        "    while oj < n {",
        "      out[oBase + oj] = out[oBase + oj] + v * dataB[bBase + oj];",
        "      oj += 1;",
        "    }",
        "    p += 1;",
        "  }",
        "  oi += 1;",
        "}",
        "zdata = out;",
      ],
      sum: () => [
        "let mut cki = 0;",
        "let cells = m * n;",
        "while cki < cells {",
        `  ${ck("zdata[cki]")}`,
        "  cki += 1;",
        "}",
      ],
    },
    jsRun: (cfg) => {
      const m = cfg.m;
      const k = cfg.k;
      const n = cfg.n;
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

/** The construction row (from): the copy the face makes of the caller's
 * data plus the shape checks — the JS arm pays the same copy. */
function denseFromRow({ mod, ty, smalls }) {
  const ck = ty === F64 ? ckF64 : ty === F32 ? ckF32 : ckI32;
  const jsSum = jsSumOf(ty);
  const Ctor = ctorOf(ty);
  return defRow({
    module: `ndarray/${mod}`,
    op: "from",
    dtype: ty,
    family: "dense",
    class: "High-level",
    bound: "memory",
    floors: ["parity"],
    smalls: smalls ?? false,
    note: "the construction copy: the documented copy the face makes of the caller's data (shape checks included)",
    driver: {
      imports: [`import "ndarray/array";`],
      init: [
        "let n = ${n};",
        "let shape: Array[i32] = [n];",
        `let dataA: Array[${ty}] = Array.new(n, ${RHO_A[ty]});`,
        `let mut zdata: Array[${ty}] = Array.new(1, ${ZERO[ty]});`,
      ],
      libPass: () => [
        `let z = match array.from[${ty}](dataA, shape) { Ok(m) => m, Err(_) => return 1 };`,
        "zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };",
      ],
      plainPass: () => [
        `let mut out: Array[${ty}] = Array.new(n, ${ZERO[ty]});`,
        "let mut i = 0;",
        "while i < n {",
        "  out[i] = dataA[i];",
        "  i += 1;",
        "}",
        "zdata = out;",
      ],
      sum: () => denseSum(ty),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(JS_A[ty]);
        let z = new Ctor(n);
        for (let r = 0; r < reps; r++) {
          const out = new Ctor(n);
          out.set(a);
          z = out;
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
  });
}

// ---- the f32 rows over the generic surface (the deepest bench
// ---- history; the broadcast and matmul faces) ----
denseFromRow({ mod: "array", ty: F32, smalls: true });
denseAllocRow({
  mod: "numeric",
  ty: F32,
  op: "add",
  call: "numeric.add(a, b)",
  plainStep: "out[i] = dataA[i] + dataB[i];",
  jsStep: (i, a, b) => fr(a[i] + b[i]),
  smalls: true,
  note: "the whole public call: the shape gate, the fresh NdArray and its data allocation, the kernels core call",
});
denseAllocRow({
  mod: "numeric",
  ty: F32,
  op: "mul",
  call: "numeric.mul(a, b)",
  plainStep: "out[i] = dataA[i] * dataB[i];",
  jsStep: (i, a, b) => fr(a[i] * b[i]),
});
denseIntoRow({
  mod: "numeric",
  ty: F32,
  op: "addInto",
  call: "numeric.addInto(out, a, b)",
  plainStep: "out2[i] = dataA[i] + dataB[i];",
  jsStep: (i, a, b) => fr(a[i] + b[i]),
});
denseInPlaceRow({
  mod: "numeric",
  ty: F32,
  op: "mulScalarInto",
  call: "numeric.mulScalarInto(a, a, 0.75)",
  k: 0.75,
  repsLocked: true,
  plainStep: "out2[i] = out2[i] * 0.75;",
  jsStep: (v) => fr(v * 0.75),
  note: "the steady-state in-place scale through the aliased Into spelling (the output handle is the operand): the values decay along the same exact f32 chain on every arm; the pass evolves the array cumulatively, so the checksum is a function of the rep count — the row's legs run the SAME rep count and the cross-engine law compares like with like",
});
denseIntoRow({
  mod: "numeric",
  ty: F32,
  op: "mulAddInto",
  call: "numeric.mulAddInto(out, a, b, c)",
  plainStep: "out2[i] = dataA[i] * dataB[i] + 0.5;",
  jsStep: (i, a, b) => fr(fr(a[i] * b[i]) + 0.5),
  withC: true,
  note: "the fused no-temporary multiply-add; the third operand rides the constant fill (the init builds the NdArray c beside a and b)",
});
denseReductionRow({
  mod: "numeric",
  ty: F32,
  op: "sum",
  libAssign: "s = numeric.sum(a).unwrapOr(0.0);",
  plainBody: ["s = 0.0;", "let mut i = 0;", "while i < n {", "  s += dataA[i];", "  i += 1;", "}"],
  jsStep: (a) => {
    let acc = 0;
    for (let i = 0; i < a.length; i++) acc = fr(acc + a[i]);
    return acc;
  },
  note: "the whole public reduction call over the NdArray's own flat (the kernels' strict left-to-right f32 fold)",
});
denseReductionRow({
  mod: "numeric",
  ty: F32,
  op: "dot",
  libAssign: "s = numeric.dot(a, b).unwrapOr(0.0);",
  plainBody: ["s = 0.0;", "let mut i = 0;", "while i < n {", "  s += dataA[i] * dataB[i];", "  i += 1;", "}"],
  jsStep: (a, b) => {
    let acc = 0;
    for (let i = 0; i < a.length; i++) acc = fr(acc + fr(a[i] * b[i]));
    return acc;
  },
});
denseReductionRow({
  mod: "numeric",
  ty: F32,
  op: "min",
  libAssign: "s = numeric.min(a).unwrapOr(0.0);",
  plainBody: ["s = dataA[0];", "let mut i = 1;", "while i < n {", "  if dataA[i] < s { s = dataA[i]; }", "  i += 1;", "}"],
  jsStep: (a) => {
    let m = a[0];
    for (let i = 1; i < a.length; i++) {
      if (a[i] < m) m = a[i];
    }
    return m;
  },
});
denseMatmulRow({
  mod: "numeric",
  ty: F32,
  op: "matmul",
  call: "numeric.matmul(a, b)",
  rust: { export: "matmul_f32_timed", shape: (cfg) => [cfg.reps, cfg.m, cfg.k, cfg.n] },
  smalls: true,
});
denseBroadcastRow({
  mod: "numeric",
  ty: F32,
  op: "addBroadcast",
  into: false,
  call: "numeric.add(a, b)",
  note: "the broadcast zip: [64 x 64] + [1 x 64] — the elementwise add's shape gate joins the operands, so the call is the same public add the flat row times, at the joined shape; the library's stretch walk against the caller's flat double loop",
});
denseBroadcastRow({
  mod: "numeric",
  ty: F32,
  op: "addBroadcastInto",
  into: true,
  call: "numeric.addInto(out, a, b)",
});

// ---- add and sum per dtype over the numeric face (the rows pin the
// ---- wrapper cost per dtype; the kernels cores are the same) ----
denseAllocRow({
  mod: "numeric",
  ty: F64,
  op: "add",
  call: "numeric.add(a, b)",
  plainStep: "out[i] = dataA[i] + dataB[i];",
  jsStep: (i, a, b) => a[i] + b[i],
});
denseReductionRow({
  mod: "numeric",
  ty: F64,
  op: "sum",
  libAssign: "s = numeric.sum(a).unwrapOr(0.0);",
  plainBody: ["s = 0.0;", "let mut i = 0;", "while i < n {", "  s += dataA[i];", "  i += 1;", "}"],
  jsStep: (a) => {
    let acc = 0;
    for (let i = 0; i < a.length; i++) acc += a[i];
    return acc;
  },
});
denseAllocRow({
  mod: "numeric",
  ty: I32,
  op: "add",
  call: "numeric.add(a, b)",
  plainStep: "out[i] = dataA[i] + dataB[i];",
  jsStep: (i, a, b) => a[i] + b[i],
});
denseReductionRow({
  mod: "numeric",
  ty: I32,
  op: "sum",
  libAssign: "s = (numeric.sum(a).unwrapOr(0)) as i64;",
  plainBody: ["s = 0;", "let mut i = 0;", "while i < n {", "  s = s + (dataA[i] as i64);", "  i += 1;", "}"],
  jsStep: (a) => {
    let acc = 0n;
    for (let i = 0; i < a.length; i++) acc += BigInt(a[i]);
    return acc;
  },
  resultTy: "i64",
});
denseAllocRow({
  mod: "numeric",
  ty: "i64",
  op: "add",
  call: "numeric.add(a, b)",
  plainStep: "out[i] = dataA[i] + dataB[i];",
  jsStep: (i, a, b) => a[i] + b[i],
  note: "the i64 row: the JS arm adds in doubles (the fill values are small integers, exact) and the checksum reads the same bits",
});
denseReductionRow({
  mod: "numeric",
  ty: "i64",
  op: "sum",
  libAssign: "s = numeric.sum(a).unwrapOr(0);",
  plainBody: ["s = 0;", "let mut i = 0;", "while i < n {", "  s = s + dataA[i];", "  i += 1;", "}"],
  jsStep: (a) => {
    let acc = 0n;
    for (let i = 0; i < a.length; i++) acc += a[i];
    return acc;
  },
  resultTy: "i64",
});

