/**
 * The operation table, part 1 of 4: the kernels vector families — every
 * public operation of kernels/vector (f64), kernels/vectorf32 (f32) and
 * kernels/intvector (i32), one census row each, classes as the
 * packages' perf-class manifest states them. `table-media.mjs` adds the bytes,
 * gemm, convolution and FFT rows; `table-dense.mjs` the ndarray rows;
 * `table-cmath.mjs` the complex rows' kernels; this module composes the
 * full ROWS export and re-exports the shared base (no import cycles:
 * every part imports `table-base.mjs`).
 *
 * THE ARMS a row takes per config are spelled in `table-base.mjs`'s
 * header; the floors per row are the harness's declarations: the two
 * promise floors (parity; acceleration for compute-bound rows, the copy
 * multiple for memory-bound rows) hold the cut; the Rust band and the
 * small-array ratio are worked to and reported.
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
  ckI64,
  sumArray,
  sum3Array,
  matchUnit,
  passStmt,
  assignStmt,
  bitsSumF64,
  bitsSumF32,
  sumI32,
  sumBytes,
  sumBigInt,
  fr,
  ctorOf,
  jsSumOf,
} from "./table-base.mjs";

export * from "./table-base.mjs";

// The deterministic fills every arm spells identically (exact constants;
// the i32 divisor fills keep every divisor nonzero).
const A_VAL = { [F64]: 1.25, [F32]: 1.25, [I32]: 3 };
const B_VAL = { [F64]: 0.5, [F32]: 0.5, [I32]: 5 };

/** The rho init lines: n, a, optional b, optional z (unindented). */
function initStd(ty, { withB = true, withZ = false, zTy = ty } = {}) {
  const lines = ["let n = ${n};", `let a: Array[${ty}] = Array.new(n, ${A_VAL[ty]});`];
  if (withB) lines.push(`let b: Array[${ty}] = Array.new(n, ${B_VAL[ty]});`);
  if (withZ) lines.push(`let mut z: Array[${zTy}] = Array.new(n, ${zTy === I32 ? "0" : "0.0"});`);
  return lines;
}

/** The plain twin's walk lines (unindented; one statement per line). */
function plainWalk(step) {
  return ["let mut i = 0;", "while i < n {", `  ${step}`, "  i += 1;", "}"];
}

// ======================================================== row factories ==

/** The *Into elementwise member: prebuilt operands, prebuilt output.
 * `kind` spells the answer shape ("result" for the Result[unit] forms,
 * "stmt" for the plain unit forms). */
function intoRow({ module, ty, op, call, kind = "result", plainStep, jsStep, bound, smalls, note, withB = true, reason, extraInit }) {
  return defRow({
    module,
    op,
    dtype: ty,
    family: "elementwise",
    class: reason !== undefined ? "Scalar" : "Accelerated",
    bound: reason !== undefined ? "memory" : bound,
    floors: reason !== undefined ? ["parity"] : ["parity", bound === "compute" ? "acceleration" : "memoryBound"],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    ...(reason !== undefined ? { reason } : {}),
    driver: {
      imports: [`import "${module}";`],
      init: [...initStd(ty, { withB, withZ: true }), ...(extraInit ?? [])],
      libPass: () => passStmt(call, kind),
      plainPass: () => plainWalk(plainStep),
      sum: () => sumArray("z", "n", ckOf(ty)),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      const jsSum = jsSumOf(ty);
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(A_VAL[ty]);
        const b = withB ? new Ctor(n).fill(B_VAL[ty]) : null;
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

/** The allocating member (the public form that answers a new array): the
 * library call allocates every pass; the plain twin and the JS arm
 * allocate theirs in the same pass, so the work matches. `kind` spells
 * the answer shape ("result" for the Result forms, "plain" otherwise). */
function allocatingRow({ module, ty, op, call, kind = "result", plainStep, jsStep, bound, smalls, note, withB = true, rust, reason, scalarCk, extraInit }) {
  const isScalar = reason !== undefined;
  return defRow({
    module,
    op,
    dtype: ty,
    family: "elementwise-allocating",
    class: isScalar ? "Scalar" : "Accelerated",
    bound: isScalar ? "memory" : bound,
    floors: isScalar ? ["parity"] : ["parity", bound === "compute" ? "acceleration" : "memoryBound"],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(rust !== undefined ? { rust } : {}),
    driver: {
      imports: [`import "${module}";`],
      init: [...initStd(ty, { withB, withZ: true }), ...(extraInit ?? [])],
      libPass: () => assignStmt(call, kind),
      plainPass: () => [
        `let mut out: Array[${ty}] = Array.new(n, ${ty === I32 ? "0" : "0.0"});`,
        ...plainWalk(plainStep.replace(/z\[/g, "out[")),
        "z = out;",
      ],
      sum: () => sumArray("z", "n", scalarCk ?? ckOf(ty)),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      const jsSum = jsSumOf(ty);
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(A_VAL[ty]);
        const b = withB ? new Ctor(n).fill(B_VAL[ty]) : null;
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

/** The reduction member: per pass a scalar answer. The scalar variable is
 * `s` (the float and i64 answers and the i32 min/max) or `c` (the i32
 * count); the checksum is the scalar's own pattern (reps-independent —
 * the pass assigns, never accumulates). `resultTy` names the JS answer's
 * type: "f", "i64", or "i32". */
function reductionRow({ module, ty, op, libAssign, plainBody, jsStep, resultTy = "f", scalarVar = "s", smalls, note, reason, accelerated }) {
  const scalarDecl =
    scalarVar === "c"
      ? "let mut c: i32 = 0;"
      : resultTy === "i64"
        ? "let mut s: i64 = 0;"
        : ty === I32
          ? "let mut s: i32 = 0;"
          : `let mut s: ${ty} = 0.0;`;
  const ckLine =
    scalarVar === "c" ? ckI32("c") : resultTy === "i64" ? ckI64("s") : ty === I32 ? ckI32("s") : ckOf(ty)("s");
  return defRow({
    module,
    op,
    dtype: ty,
    family: "reduction",
    class: accelerated ? "Accelerated" : "Scalar",
    bound: accelerated ? "memory" : null,
    floors: ["parity", ...(accelerated ? ["memoryBound"] : [])],
    smalls: smalls ?? false,
    ...(note !== undefined ? { note } : {}),
    ...(reason !== undefined ? { reason } : {}),
    driver: {
      imports: [`import "${module}";`],
      init: [...initStd(ty, { withZ: false }), scalarDecl],
      libPass: () => [libAssign],
      plainPass: () => plainBody,
      sum: () => [ckLine],
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(A_VAL[ty]);
        const b = new Ctor(n).fill(B_VAL[ty]);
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
        else if (ty === I32) ck = BigInt.asIntN(64, BigInt(scalarVar === "c" ? c : s)).toString();
        else if (scalarVar === "c") ck = BigInt.asIntN(64, BigInt(c)).toString();
        else ck = ty === F64 ? bitsSumF64(Float64Array.of(s)) : bitsSumF32(Float32Array.of(s));
        return { ck, ms };
      };
    },
  });
}

/** The closure member (map/zipMap and their Into twins): an arbitrary
 * per-element call sits in the loop; no lane face exists for one. */
function closureRow({ module, ty, op, call, plainStep, jsStep, helper, smalls }) {
  const isResult = op === "zipMap" || op === "zipMapInto";
  return defRow({
    module,
    op,
    dtype: ty,
    family: "closure-map",
    class: "Scalar",
    bound: null,
    floors: ["parity"],
    smalls: smalls ?? false,
    reason: "an arbitrary closure call sits in the loop body; no lane face exists for one",
    driver: {
      imports: [`import "${module}";`],
      helper,
      init: initStd(ty, { withZ: true }),
      libPass: () =>
        op === "map"
          ? [`z = ${call};`]
          : op === "zipMap"
            ? [`z = match ${call} { Ok(m) => m, Err(_) => return 1 };`]
            : matchUnit(call),
      plainPass: () => [
        `let mut out: Array[${ty}] = Array.new(n, 0.0);`,
        ...plainWalk(plainStep.replace(/z\[/g, "out[")),
        "z = out;",
      ],
      sum: () => sumArray("z", "n", ckOf(ty)),
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ctorOf(ty);
      const jsSum = jsSumOf(ty);
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(A_VAL[ty]);
        const b = new Ctor(n).fill(B_VAL[ty]);
        let z = new Ctor(n);
        for (let r = 0; r < reps; r++) {
          const out = new Ctor(n);
          for (let i = 0; i < n; i++) {
            out[i] = jsStep(a[i], b[i]);
          }
          z = out;
        }
        const ms = performance.now() - t0;
        return { ck: jsSum(z), ms };
      };
    },
  });
}

// ================================================== the dtype members ====
// The member spelling table: one entry per operation stem. `intoArgs` and
// `allocArgs` name the library call arguments; `intoKind`/`allocKind` the
// answer shape ("stmt" plain unit / "result" Result / "plain" plain
// array); `plain` the plain-walk step; `jsF64`/`jsF32`/`jsI32` the JS
// per-cell step. The f32 spellings fround at every f32 rounding step
// (rho's wasm semantics: every arithmetic op rounds to f32); f64 runs at
// double precision; i32 is exact integer arithmetic. Division operands
// swap on purpose (divInto(z, b, a): a is the divisor fill).

// [stem, intoArgs, intoKind, allocOp, allocArgs, allocKind, plain, withB]
const FLOAT_MEMBERS = [
  ["fillInto", "z, 1.5", "stmt", "fill", "n, 1.5", "plain", "z[i] = 1.5;", false],
  ["copyInto", "z, a", "result", "copy", "a", "plain", "z[i] = a[i];", false],
  ["scaleInto", "z, a, 2.0", "result", "scale", "a, 2.0", "plain", "z[i] = a[i] * 2.0;", false],
  ["axpyInto", "z, 1.25, a, b", "result", "axpy", "1.25, a, b", "result", "z[i] = 1.25 * a[i] + b[i];", true],
  ["addInto", "z, a, b", "result", "add", "a, b", "result", "z[i] = a[i] + b[i];", true],
  ["subInto", "z, a, b", "result", "sub", "a, b", "result", "z[i] = a[i] - b[i];", true],
  ["mulInto", "z, a, b", "result", "mul", "a, b", "result", "z[i] = a[i] * b[i];", true],
  ["divInto", "z, b, a", "result", "div", "b, a", "result", "z[i] = b[i] / a[i];", true],
  ["addScalarInto", "z, a, 1.0", "result", "addScalar", "a, 1.0", "plain", "z[i] = a[i] + 1.0;", false],
  ["subScalarInto", "z, a, 0.5", "result", "subScalar", "a, 0.5", "plain", "z[i] = a[i] - 0.5;", false],
  ["mulScalarInto", "z, a, 2.0", "result", "mulScalar", "a, 2.0", "plain", "z[i] = a[i] * 2.0;", false],
  ["divScalarInto", "z, a, 2.0", "result", "divScalar", "a, 2.0", "plain", "z[i] = a[i] / 2.0;", false],
];

const DIV_NOTE =
  "division is divider-bound: the lane form feeds the same per-lane divider passes as the scalar chain, so the reading may sit near parity on an engine whose divider is per-instruction — the declared floor is the copy multiple and both engines' readings stand beside it";

const JS_STEPS = {
  f64: {
    fillInto: () => 1.5,
    copyInto: (i, a) => a[i],
    scaleInto: (i, a) => a[i] * 2,
    axpyInto: (i, a, b) => 1.25 * a[i] + b[i],
    addInto: (i, a, b) => a[i] + b[i],
    subInto: (i, a, b) => a[i] - b[i],
    mulInto: (i, a, b) => a[i] * b[i],
    divInto: (i, a, b) => b[i] / a[i],
    addScalarInto: (i, a) => a[i] + 1,
    subScalarInto: (i, a) => a[i] - 0.5,
    mulScalarInto: (i, a) => a[i] * 2,
    divScalarInto: (i, a) => a[i] / 2,
  },
  // f32: fround at every f32 rounding step — each binary op's result
  // rounds to f32 before the next op reads it (wasm's f32 semantics).
  f32: {
    fillInto: () => 1.5,
    copyInto: (i, a) => a[i],
    scaleInto: (i, a) => fr(a[i] * 2),
    axpyInto: (i, a, b) => fr(fr(1.25 * a[i]) + b[i]),
    addInto: (i, a, b) => fr(a[i] + b[i]),
    subInto: (i, a, b) => fr(a[i] - b[i]),
    mulInto: (i, a, b) => fr(a[i] * b[i]),
    divInto: (i, a, b) => fr(b[i] / a[i]),
    addScalarInto: (i, a) => fr(a[i] + 1),
    subScalarInto: (i, a) => fr(a[i] - 0.5),
    mulScalarInto: (i, a) => fr(a[i] * 2),
    divScalarInto: (i, a) => fr(a[i] / 2),
  },
};

function floatVectorFamily({ module, prefix, ty, smallOps }) {
  const steps = JS_STEPS[ty === F64 ? "f64" : "f32"];
  for (const [stem, intoArgs, intoKind, allocOp, allocArgs, allocKind, plain, withB] of FLOAT_MEMBERS) {
    const smalls = smallOps?.includes(stem) ?? false;
    const note = stem.startsWith("div") ? DIV_NOTE : undefined;
    intoRow({
      module,
      ty,
      op: stem,
      call: `${prefix}.${stem}(${intoArgs})`,
      kind: intoKind,
      plainStep: plain,
      jsStep: steps[stem],
      bound: "memory",
      smalls,
      note,
      withB,
    });
    allocatingRow({
      module,
      ty,
      op: allocOp,
      call: `${prefix}.${allocOp}(${allocArgs})`,
      kind: allocKind,
      plainStep: plain,
      jsStep: steps[stem],
      bound: "memory",
      withB,
    });
  }
}

// The intvector members: the accelerated pairs, then the scalar-class
// members (no lane divide, no exact wide face) with the package's own
// reasons. [stem, intoArgs, intoKind, allocOp, allocArgs, allocKind, plain, withB]
const INT_MEMBERS = [
  ["fillInto", "z, 7", "stmt", "fill", "n, 7", "plain", "z[i] = 7;", false],
  ["copyInto", "z, a", "result", "copy", "a", "plain", "z[i] = a[i];", false],
  ["addInto", "z, a, b", "result", "add", "a, b", "result", "z[i] = a[i] + b[i];", true],
  ["subInto", "z, a, b", "result", "sub", "a, b", "result", "z[i] = a[i] - b[i];", true],
  ["mulInto", "z, a, b", "result", "mul", "a, b", "result", "z[i] = a[i] * b[i];", true],
  ["addScalarInto", "z, a, 1", "result", "addScalar", "a, 1", "plain", "z[i] = a[i] + 1;", false],
  ["subScalarInto", "z, a, 1", "result", "subScalar", "a, 1", "plain", "z[i] = a[i] - 1;", false],
  ["mulScalarInto", "z, a, 2", "result", "mulScalar", "a, 2", "plain", "z[i] = a[i] * 2;", false],
];

const JS_I32 = {
  fillInto: () => 7,
  copyInto: (i, a) => a[i],
  addInto: (i, a, b) => a[i] + b[i],
  subInto: (i, a, b) => a[i] - b[i],
  mulInto: (i, a, b) => a[i] * b[i],
  addScalarInto: (i, a) => a[i] + 1,
  subScalarInto: (i, a) => a[i] - 1,
  mulScalarInto: (i, a) => a[i] * 2,
  divInto: (i, a, b) => Math.trunc(a[i] / b[i]),
  divScalarInto: (i, a) => Math.trunc(a[i] / 2),
};

function intVectorFamily({ module, prefix, smallOps }) {
  const ty = I32;
  for (const [stem, intoArgs, intoKind, allocOp, allocArgs, allocKind, plain, withB] of INT_MEMBERS) {
    intoRow({
      module,
      ty,
      op: stem,
      call: `${prefix}.${stem}(${intoArgs})`,
      kind: intoKind,
      plainStep: plain,
      jsStep: JS_I32[stem],
      bound: "memory",
      smalls: smallOps?.includes(stem) ?? false,
      withB,
    });
    allocatingRow({
      module,
      ty,
      op: allocOp,
      call: `${prefix}.${allocOp}(${allocArgs})`,
      kind: allocKind,
      plainStep: plain,
      jsStep: JS_I32[stem],
      bound: "memory",
      withB,
    });
  }
  // The scalar-class intvector members (no lane divide, no exact wide
  // face) — the package's own reason rides each row.
  const noDivide = "the tier's lane vocabulary spells no integer divide";
  const noWide = "the exact wide face needs i32-to-i64 lane widening, which the tier's vocabulary does not spell";
  // The divide rows carry a pattern divisor (1, 2, 4, 7 — the same
  // pattern the kernels-engines drivers spelled) so no quotient cell is
  // the degenerate zero the constant 3/5 fill would give.
  const divPattern = [
    "let mut d: Array[i32] = Array.new(n, 1);",
    "let mut dvi = 0;",
    "while dvi < n {",
    "  d[dvi] = if dvi % 4 == 0 { 1 } else if dvi % 4 == 1 { 2 } else if dvi % 4 == 2 { 4 } else { 7 };",
    "  dvi += 1;",
    "}",
  ];
  // The JS arm spells the same pattern (the arm builder's second fill
  // array rides unused; the divisor pattern is a constant of the row).
  const DIV_PATTERN = [1, 2, 4, 7];
  intoRow({
    module,
    ty,
    op: "divInto",
    call: "intvector.divInto(z, a, d)",
    plainStep: "z[i] = a[i] / d[i];",
    jsStep: (i, a) => Math.trunc(a[i] / DIV_PATTERN[i % 4]),
    bound: "memory",
    reason: noDivide,
    extraInit: divPattern,
  });
  allocatingRow({
    module,
    ty,
    op: "div",
    call: "intvector.div(a, d)",
    plainStep: "z[i] = a[i] / d[i];",
    jsStep: (i, a) => Math.trunc(a[i] / DIV_PATTERN[i % 4]),
    bound: "memory",
    reason: noDivide,
    extraInit: divPattern,
  });
  intoRow({
    module,
    ty,
    op: "divScalarInto",
    call: "intvector.divScalarInto(z, a, 2)",
    plainStep: "z[i] = a[i] / 2;",
    jsStep: JS_I32.divScalarInto,
    bound: "memory",
    reason: noDivide,
  });
  allocatingRow({
    module,
    ty,
    op: "divScalar",
    call: "intvector.divScalar(a, 2)",
    plainStep: "z[i] = a[i] / 2;",
    jsStep: JS_I32.divScalarInto,
    bound: "memory",
    reason: noDivide,
  });
  reductionRow({
    module,
    ty,
    op: "sum",
    libAssign: "s = intvector.sum(a);",
    plainBody: ["s = 0;", "let mut i = 0;", "while i < n {", "  s = s + (a[i] as i64);", "  i += 1;", "}"],
    jsStep: (a) => {
      let acc = 0n;
      for (let i = 0; i < a.length; i++) acc += BigInt(a[i]);
      return acc;
    },
    resultTy: "i64",
    reason: noWide,
  });
  reductionRow({
    module,
    ty,
    op: "dot",
    libAssign: "s = intvector.dot(a, b).unwrapOr(0);",
    plainBody: ["s = 0;", "let mut i = 0;", "while i < n {", "  s = s + ((a[i] * b[i]) as i64);", "  i += 1;", "}"],
    jsStep: (a, b) => {
      let acc = 0n;
      for (let i = 0; i < a.length; i++) acc += BigInt(a[i] * b[i]);
      return acc;
    },
    resultTy: "i64",
    reason: noWide,
  });
}

// ---- generate the three vector dtype families ----
// copyInto rides the sweep on both float rows: it is the memory-copy
// baseline the memory-bound and storage-conversion floors join against,
// and its small-size readings are what those joins at the sweep sizes
// read.
floatVectorFamily({ module: "kernels/vector", prefix: "vector", ty: F64, smallOps: ["addInto", "axpyInto", "copyInto"] });
floatVectorFamily({ module: "kernels/vectorf32", prefix: "vectorf32", ty: F32, smallOps: ["addInto", "axpyInto", "copyInto"] });
intVectorFamily({ module: "kernels/intvector", prefix: "intvector", smallOps: ["addInto"] });

// ---- the float reductions + closures (min/max/countEq Accelerated;
// ---- sum/dot Scalar with the strict-chain reason; the closure members
// ---- Scalar with the arbitrary-call reason) ----
function floatReductions({ module, prefix, ty, smallOps }) {
  const want = ty === I32 ? "3" : "1.25";
  reductionRow({
    module,
    ty,
    op: "min",
    accelerated: true,
    smalls: smallOps?.includes("min") ?? false,
    libAssign: `s = ${prefix}.min(a).unwrapOr(0.0);`,
    plainBody: ["s = a[0];", "let mut i = 1;", "while i < n {", "  if a[i] < s { s = a[i]; }", "  i += 1;", "}"],
    jsStep: (a) => {
      let m = a[0];
      for (let i = 1; i < a.length; i++) {
        if (a[i] < m) m = a[i];
      }
      return m;
    },
    note: "the compare-shaped arm: the features=[] twin rides the two-lane scalar schedule (the window fold's answer is the scalar fold's by the selection law — the builtin's NaN propagation covers every full fold and its signed-zero rule is symmetric, so the fold order is free), so the twin reads at the JS twin's level instead of the single-chain fold's latency-bound 1.25x; the declared floor is the copy multiple and both engines' readings stand beside it",
  });
  reductionRow({
    module,
    ty,
    op: "max",
    accelerated: true,
    smalls: smallOps?.includes("max") ?? false,
    libAssign: `s = ${prefix}.max(a).unwrapOr(0.0);`,
    plainBody: ["s = a[0];", "let mut i = 1;", "while i < n {", "  if a[i] > s { s = a[i]; }", "  i += 1;", "}"],
    jsStep: (a) => {
      let m = a[0];
      for (let i = 1; i < a.length; i++) {
        if (a[i] > m) m = a[i];
      }
      return m;
    },
    note: "the compare-shaped arm (the min note applies)",
  });
  reductionRow({
    module,
    ty,
    op: "countEq",
    accelerated: true,
    smalls: false,
    scalarVar: "c",
    resultTy: "i32",
    libAssign: `c = ${prefix}.countEq(a, ${ty === I32 ? "3" : "1.25"});`,
    plainBody: [
      "c = 0;",
      "let mut i = 0;",
      "while i < n {",
      `  if a[i] == ${ty === I32 ? "3" : "1.25"} { c += 1; }`,
      "  i += 1;",
      "}",
    ],
    jsStep: (a) => {
      let cnt = 0;
      const w = ty === I32 ? 3 : 1.25;
      for (let i = 0; i < a.length; i++) {
        if (a[i] === w) cnt += 1;
      }
      return cnt;
    },
    resultTy: "i32",
    note: "the compare-shaped arm (the min note applies); the count answers n on the constant fill",
  });
  const chain = "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it";
  reductionRow({
    module,
    ty,
    op: "sum",
    smalls: false,
    libAssign: `s = ${prefix}.sum(a);`,
    plainBody: ["s = 0.0;", "let mut i = 0;", "while i < n {", "  s += a[i];", "  i += 1;", "}"],
    jsStep: (a) => {
      let acc = 0;
      for (let i = 0; i < a.length; i++) acc = ty === F32 ? fr(acc + a[i]) : acc + a[i];
      return acc;
    },
    reason: chain,
  });
  reductionRow({
    module,
    ty,
    op: "dot",
    smalls: false,
    libAssign: `s = ${prefix}.dot(a, b).unwrapOr(0.0);`,
    plainBody: ["s = 0.0;", "let mut i = 0;", "while i < n {", "  s += a[i] * b[i];", "  i += 1;", "}"],
    jsStep: (a, b) => {
      let acc = 0;
      for (let i = 0; i < a.length; i++) acc = ty === F32 ? fr(acc + fr(a[i] * b[i])) : acc + a[i] * b[i];
      return acc;
    },
    reason: chain,
  });
}

floatReductions({ module: "kernels/vector", prefix: "vector", ty: F64, smallOps: [] });
floatReductions({ module: "kernels/vectorf32", prefix: "vectorf32", ty: F32, smallOps: ["min"] });

// The i32 reductions ride intVectorFamily's own rows (sum/dot) — min/max/
// countEq here:
function intReductions({ module, prefix }) {
  const ty = I32;
  reductionRow({
    module,
    ty,
    op: "min",
    accelerated: true,
    libAssign: `s = ${prefix}.min(a).unwrapOr(0);`,
    plainBody: ["s = a[0];", "let mut i = 1;", "while i < n {", "  if a[i] < s { s = a[i]; }", "  i += 1;", "}"],
    jsStep: (a) => {
      let m = a[0];
      for (let i = 1; i < a.length; i++) {
        if (a[i] < m) m = a[i];
      }
      return m;
    },
    resultTy: "i32",
    note: "the compare-shaped arm (the min note applies)",
  });
  reductionRow({
    module,
    ty,
    op: "max",
    accelerated: true,
    libAssign: `s = ${prefix}.max(a).unwrapOr(0);`,
    plainBody: ["s = a[0];", "let mut i = 1;", "while i < n {", "  if a[i] > s { s = a[i]; }", "  i += 1;", "}"],
    jsStep: (a) => {
      let m = a[0];
      for (let i = 1; i < a.length; i++) {
        if (a[i] > m) m = a[i];
      }
      return m;
    },
    resultTy: "i32",
    note: "the compare-shaped arm (the min note applies)",
  });
  reductionRow({
    module,
    ty,
    op: "countEq",
    accelerated: true,
    scalarVar: "c",
    resultTy: "i32",
    libAssign: `c = ${prefix}.countEq(a, 3);`,
    plainBody: ["c = 0;", "let mut i = 0;", "while i < n {", "  if a[i] == 3 { c += 1; }", "  i += 1;", "}"],
    jsStep: (a) => {
      let cnt = 0;
      for (let i = 0; i < a.length; i++) {
        if (a[i] === 3) cnt += 1;
      }
      return cnt;
    },
    resultTy: "i32",
    note: "the compare-shaped arm (the min note applies); the count answers n on the constant fill",
  });
}

intReductions({ module: "kernels/intvector", prefix: "intvector" });

// ---- the closure members (map/zipMap and their Into twins), float
// ---- dtypes only (the intvector unit spells none) ----
function floatClosures({ module, prefix, ty, smalls }) {
  const neg = ty === F32 ? "fn negv(v: f32) -> f32 { 0.0 - v }" : "fn negv(v: f64) -> f64 { 0.0 - v }";
  const addv = ty === F32 ? "fn addv(u: f32, v: f32) -> f32 { u + v }" : "fn addv(u: f64, v: f64) -> f64 { u + v }";
  closureRow({
    module,
    ty,
    op: "map",
    call: `${prefix}.map(a, negv)`,
    plainStep: "z[i] = negv(a[i]);",
    jsStep: (u) => -u,
    helper: neg,
    smalls,
  });
  closureRow({
    module,
    ty,
    op: "zipMap",
    call: `${prefix}.zipMap(a, b, addv)`,
    plainStep: "z[i] = addv(a[i], b[i]);",
    jsStep: (u, v) => (ty === F32 ? fr(u + v) : u + v),
    helper: addv,
    smalls,
  });
  closureRow({
    module,
    ty,
    op: "mapInto",
    call: `${prefix}.mapInto(z, a, negv)`,
    plainStep: "z[i] = negv(a[i]);",
    jsStep: (u) => -u,
    helper: neg,
    smalls,
  });
  closureRow({
    module,
    ty,
    op: "zipMapInto",
    call: `${prefix}.zipMapInto(z, a, b, addv)`,
    plainStep: "z[i] = addv(a[i], b[i]);",
    jsStep: (u, v) => (ty === F32 ? fr(u + v) : u + v),
    helper: addv,
    smalls,
  });
}

floatClosures({ module: "kernels/vector", prefix: "vector", ty: F64, smalls: false });
floatClosures({ module: "kernels/vectorf32", prefix: "vectorf32", ty: F32, smalls: false });

// The media (bytes/gemm/conv/fft), dense (ndarray), cmath (the complex
// rows' kernels), convert (the storage conversions), mixed (the
// mixed-precision gemm band), sort, reduce (the blocked-order reduction
// family) and threads (the pending threads-path rows) register into the
// shared ROWS registry by their import's side effects; this import
// composes the full table and the module re-exports the base.
import "./table-media.mjs";
import "./table-dense.mjs";
import "./table-cmath.mjs";
import "./table-convert.mjs";
import "./table-mixed.mjs";
import "./table-sort.mjs";
import "./table-reduce.mjs";
import "./table-threads.mjs";
