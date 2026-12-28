/**
 * The perf census's registry: every accelerated/scalar kernel family and
 * ndarray path this wave's census covers, one entry per row, each with
 * its rho spelling (the whole public call), its JS TypedArray twin (the
 * same work, allocation included), its declared performance class, and
 * the sizes it rides.
 *
 * Counting basis, uniform across every family: one timed run = one pass
 * over the reps loop inside one rho driver config block (or one JS body
 * call), the inputs filled ONCE per pass outside the timed window by
 * the same LCG both sides spell, the checksum (ck/cnt/cell) updated
 * inside the loop exactly as the rho body spells it. Per-config input
 * seeds derive deterministically from (family, op, size) through the
 * same hash both sides use, so the rho driver's injected literals and
 * the JS twin's fills always agree.
 *
 * Declared classes follow the owning packages' docs (each pub fn's
 * `# Performance` section): `accelerated: true` rows carry the
 * acceleration promise (floor 2), every row carries the parity promise
 * (floor 1) — the group's rule, `spec/internals/numeric-surface.md`
 * section 18. Compute-heavy rows additionally name the Rust-wasm band
 * (floor 3), whose reference is a LATER wave: they are marked
 * `reference: "pending"` and judged against JS and their plain-loop
 * twins only this wave.
 */

import {
  makeF64Pair,
  makeF32Pair,
  makeI32Pair,
  makeBytePair,
  makeSpd,
  applyPlan,
  twinBinInto,
  twinBinAlloc,
  twinScalarInto,
  twinScalarAlloc,
  twinUnaryInto,
  twinCopyInto,
  twinFillInto,
  twinAxpyInto,
  twinReduce,
  twinExtreme,
  twinCountEq,
  twinGemm,
  twinFir,
  twinConv2d,
  twinConv2dSame,
  makeFftTwiddles,
  fftPass,
  twinSort,
  twinLu,
  twinChol,
  twinBroadcast,
  twinC128Mul,
  twinC128Mac,
  twinC128Magnitude,
  decodeF16,
  encodeF16,
  decodeBf16,
  encodeBf16,
  decodeF8e4m3,
  encodeF8e4m3,
} from "./jsarms.mjs";

/** The elementwise size ladder: small 8/16/64, medium 128/1000, bulk
 * 2050/4096, and the one-past-a-window tail 4095. */
export const EW_SIZES = [8, 16, 64, 128, 1000, 2050, 4096, 4095];

/** Pass counts per size: every timed window lands in the ~0.3-3 ms
 * band on V8 (call-overhead rows read longer at the small sizes), so
 * the in-module ns clock rides well above its noise floor at every
 * size and the same module serves both engines unchanged. */
export function repsFor(n) {
  if (n <= 8) return 40000;
  if (n <= 16) return 24000;
  if (n <= 64) return 8000;
  if (n <= 128) return 4000;
  if (n <= 1000) return 900;
  if (n <= 2050) return 450;
  return 220;
}

/** The compute-heavy classes: floor 3's Rust-wasm band applies to
 * these; the band's reference is pending this wave. */
export const COMPUTE_HEAVY = new Set(["matmul", "convolution", "fft", "linalg", "mixed-gemm"]);

/** The clock preamble every driver shares: the module reads the WASI
 * preview1 monotonic clock around its rep loop (the V8 harness binds
 * the same reading through its imports; plain wasmtime serves it
 * natively), so the measurement is the RUN and a process spawn never
 * enters the reading. */
export const CLOCK_PREAMBLE = [
  `extern "wasi_snapshot_preview1" fn clock_time_get(clock_id: i32, precision: i64, time_ptr: i32) -> i32;`,
  `fn wasiMonotonicNsInto(mut ts: Bytes) -> i64 {`,
  `  let err = clock_time_get(1, 1, raw.bytesPtr(ts));`,
  `  if err != 0 {`,
  `    return 0;`,
  `  }`,
  `  ((raw.load32(raw.bytesPtr(ts) + 4) as i64) & 0xFFFFFFFF) * 1024 * 1024 * 4096 + ((raw.load32(raw.bytesPtr(ts)) as i64) & 0xFFFFFFFF)`,
  `}`,
  ``,
];

// ------------------------------------------------------------ seeding --

/** FNV-1a over a key, as the i32 seed both sides inject. */
export function seedFor(...parts) {
  let h = 2166136261;
  const key = parts.join("|");
  for (let i = 0; i < key.length; i++) {
    h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  }
  return h | 0;
}

export function seedsFor(familyId, opId, size) {
  return {
    a: seedFor(familyId, opId, String(size), "a"),
    b: seedFor(familyId, opId, String(size), "b"),
  };
}

// Fill plans: "lcg", { shift, div }, { const: v }. The rho fill
// helpers (drivers.mjs) take the same two numbers; the shift plans
// keep sqrt/ln/product domains finite and benign.
export const NEAR_ONE = { shift: 1.0, div: 33554432.0 };

// ------------------------------------------------------------ factories --

const fr = Math.fround;

function row(entry) {
  return { sizes: EW_SIZES, accelerated: false, memoryBound: false, allocating: false, ...entry };
}

/** The rho fill helper each concrete-face row names (drivers.mjs
 * resolves the names to the generated text). */
const F = {
  f64: "fillLcgF64",
  f64s: "fillLcgShiftF64",
  f32: "fillLcgF32",
  f32s: "fillLcgShiftF32",
  i32: "fillLcgI32",
  byte: "fillLcgByte",
  constF64: "fillConstF64",
  constF32: "fillConstF32",
  constI32: "fillConstI32",
};

const fillFor = (ty, plan) => {
  if (plan === undefined || plan === "lcg") return F[ty];
  if (plan.const !== undefined) return F[`const${ty.charAt(0).toUpperCase()}${ty.slice(1)}`];
  return F[`${ty}s`];
};

const fillArgs = (plan) => (plan === undefined || plan === "lcg" ? [] : plan.const !== undefined ? [plan.const] : [plan.shift, plan.div]);

/** Two-input elementwise over the concrete Array face: Into (or the
 * allocating whole call when `alloc`). */
function into2(ty, call, mod, jsOp, { alloc = false, planA = "lcg", planB = "lcg", constB = 0.5 } = {}) {
  const fa = fillFor(ty, planA);
  const fb = fillFor(ty, planB);
  const fillBLine = (seeds) =>
    planB.const !== undefined
      ? `    ${fb}(b, n, ${planB.const});`
      : planB === "lcg"
        ? `    ${fb}(b, n, ${seeds.b});`
        : `    ${fb}(b, n, ${seeds.b}, ${planB.shift}, ${planB.div});`;
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut b: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a}${fillSuffix(planA)});`,
        fillBLine(seeds),
      ],
      body: [
        alloc
          ? `      let c = match ${call}(a, b) { Ok(m) => m, Err(_) => return 1 };`
          : `      ${call}(z, a, b).unwrapOr(());`,
        alloc ? `      acc += c[n - 1];` : `      acc += z[0];`,
      ],
      cell: alloc ? `0.0` : `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa, fb],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.b, planA, planB);
      const z = ty === "f32" ? new Float32Array(n) : new Float64Array(n);
      const run = alloc ? twinBinAlloc(jsOp, ty === "f32") : twinBinInto(jsOp, ty === "f32");
      if (alloc) {
        // The allocating driver's print cannot reach the match-bound
        // fresh array, so its cell reads the constant 0.0; the twin
        // aligns and the value law rides the checksum, which sums the
        // same last element per pass on both sides.
        return { state: pair, z, run: (reps) => { const res = run(pair, z, reps); return { ck: res.ck, cnt: res.cnt, cell: 0 }; } };
      }
      return { state: pair, z, run: (reps) => run(pair, z, reps) };
    },
  };
}

function fillSuffix(plan, constVal = 0.0) {
  if (plan === undefined || plan === "lcg") return "";
  if (plan.const !== undefined) return `, ${constVal ?? plan.const}`;
  return `, ${plan.shift}, ${plan.div}`;
}

function scalar1(ty, call, mod, argLiteral, jsArg, jsOp) {
  const fa = F[ty];
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
      ],
      body: [`      ${call}(z, a, ${argLiteral}).unwrapOr(());`, `      acc += z[0];`],
      cell: `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a);
      const z = ty === "f32" ? new Float32Array(n) : new Float64Array(n);
      const run = twinScalarInto(jsOp, ty === "f32", jsArg);
      return { state: { a: pair.a }, z, run: (reps) => run({ a: pair.a }, z, reps) };
    },
  };
}

function unary1(ty, call, mod, jsOp, plan = "lcg") {
  const fa = fillFor(ty, plan);
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a}${fillSuffix(plan)});`,
      ],
      body: [`      ${call}(z, a).unwrapOr(());`, `      acc += z[0];`],
      cell: `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a, plan);
      const z = ty === "f32" ? new Float32Array(n) : new Float64Array(n);
      const run = twinUnaryInto(jsOp, ty === "f32");
      return { state: { a: pair.a }, z, run: (reps) => run({ a: pair.a }, z, reps) };
    },
  };
}

function axpyRow(ty, call, mod, alphaLiteral, alphaJs) {
  const fa = F[ty];
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut b: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
        `    ${fa}(b, n, ${seeds.b});`,
      ],
      body: [`      ${call}(z, ${alphaLiteral}, a, b).unwrapOr(());`, `      acc += z[0];`],
      cell: `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.b);
      const z = ty === "f32" ? new Float32Array(n) : new Float64Array(n);
      const run = twinAxpyInto(alphaJs, ty === "f32");
      return { state: pair, z, run: (reps) => run(pair, z, reps) };
    },
  };
}

function copyRow(ty, call, mod) {
  const fa = F[ty];
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
      ],
      body: [`      ${call}(z, a).unwrapOr(());`, `      acc += z[0];`],
      cell: `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a);
      const z = ty === "f32" ? new Float32Array(n) : new Float64Array(n);
      const run = twinCopyInto(ty === "f32");
      return { state: { a: pair.a }, z, run: (reps) => run({ a: pair.a }, z, reps) };
    },
  };
}

function fillRow(ty, call, mod, vLiteral, vJs) {
  const fa = F[ty];
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
      ],
      body: [`      ${call}(z, ${vLiteral});`, `      acc += z[0];`],
      cell: `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a);
      const z = ty === "f32" ? new Float32Array(n) : new Float64Array(n);
      const run = twinFillInto(vJs, ty === "f32");
      return { state: { a: pair.a }, z, run: (reps) => run({ a: pair.a }, z, reps) };
    },
  };
}

function concreteReduce(ty, call, mod, jsReduce, { accI64 = false } = {}) {
  const fa = F[ty];
  const accTy = accI64 ? "i64" : ty;
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
      ],
      body: [accI64 ? `      acc += ${call}(a) as i64;` : `      acc += ${call}(a);`],
      cell: `0.0`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy,
      accZero: accI64 ? "0" : "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a);
      const run = twinReduce(jsReduce);
      return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
    },
  };
}

function dotRow(ty, call, mod) {
  const fa = F[ty];
  const f32 = ty === "f32";
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut b: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
        `    ${fa}(b, n, ${seeds.b});`,
      ],
      body: [`      acc += ${call}(a, b).unwrapOr(0.0);`],
      cell: `0.0`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = f32 ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.b);
      const run = twinReduce((a, b, n) => {
        let s = 0;
        for (let i = 0; i < n; i++) s = f32 ? fr(s + fr(a[i] * b[i])) : s + a[i] * b[i];
        return s;
      });
      return { state: pair, z: null, run: (reps) => run(pair, null, reps) };
    },
  };
}

function extremeRow(ty, call, mod, kind) {
  const fa = F[ty];
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
      ],
      body: [`      acc += ${call}(a).unwrapOr(0.0);`],
      cell: `0.0`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a);
      const run = twinExtreme(kind, null, ty === "f32");
      return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
    },
  };
}

function countRow(ty, call, mod, argLiteral, jsArg) {
  const fa = F[ty];
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a});`,
      ],
      body: [`      cnt += ${call}(a, ${argLiteral});`],
      cell: `0.0`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a);
      const run = twinCountEq(jsArg, ty === "f32");
      return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
    },
  };
}

/** The transcendentals live on the generic ops face (slice-typed),
 * not on the concrete vector faces — the unary rows over Array inputs
 * slice once and call the [T]-generic kernel through the views. */
function genericUnary(ty, fnName, mod, jsOp, plan = "lcg") {
  const fa = fillFor(ty, plan);
  const f32 = ty === "f32";
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let mut a: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut z: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fa}(a, n, ${seeds.a}${fillSuffix(plan)});`,
        `    let asl = a[0..n];`,
        `    let zsl = z[0..n];`,
      ],
      body: [`      ops.${fnName}[${ty}](zsl, asl).unwrapOr(());`, `      acc += z[0];`],
      cell: `z[n - 1]`,
      imports: [`import "${mod}";`],
      helpers: [fa],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const mk = f32 ? makeF32Pair : makeF64Pair;
      const pair = mk(n, seeds.a, seeds.a, plan);
      const z = f32 ? new Float32Array(n) : new Float64Array(n);
      const run = twinUnaryInto(jsOp, f32);
      return { state: { a: pair.a }, z, run: (reps) => run({ a: pair.a }, z, reps) };
    },
  };
}

/** The slice-face generic row: `spec(n, seeds)` answers { pre, body,
 * cell, accTy, accZero } lines over slice views the row builds itself. */
function genericRow(ty, spec, jsBuild, { sizes = undefined, accelerated = false, memoryBound = false, opClass = "elementwise", allocating = false, imports = [], customLines = [], extraHelpers = [] } = {}) {
  return row({
    id: "(set by caller)",
    ty,
    opClass,
    accelerated,
    memoryBound,
    allocating,
    ...(sizes ? { sizes } : {}),
    rho: (n, seeds) => {
      const s = spec(n, seeds);
      return { ...s, imports: [...imports, ...(s.imports ?? [])], customLines: [...customLines, ...(s.customLines ?? [])], helpers: [...extraHelpers, ...(s.helpers ?? [])] };
    },
    js: jsBuild,
  });
}

// ---------------------------------------------------------------- families --

/** All families, in census order. One driver compiles per (family,
 * build); every row × size inside it is one config block. */
export function buildFamilies() {
  const families = [];

  // ---- 1. kernels/vector (f64, the concrete Array face) ----
  families.push({
    id: "kernels-vector-f64",
    package: "@rho-libs/kernels",
    module: "kernels/vector",
    title: "the f64 one-dimensional set, the concrete Array face",
    dtype: "f64",
    rows: [
      row({ id: "add", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...into2("f64", "vector.addInto", "kernels/vector", (x, y) => x + y) }),
      row({ id: "mul", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...into2("f64", "vector.mulInto", "kernels/vector", (x, y) => x * y) }),
      row({ id: "div", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...into2("f64", "vector.divInto", "kernels/vector", (x, y) => x / y, { planB: { const: 1.5 }, constB: 1.5 }) }),
      row({ id: "scale", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...scalar1("f64", "vector.scaleInto", "kernels/vector", "2.0", 2.0, (x, s) => x * s) }),
      row({ id: "addScalar", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...scalar1("f64", "vector.addScalarInto", "kernels/vector", "1.0", 1.0, (x, s) => x + s) }),
      row({ id: "axpy", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...axpyRow("f64", "vector.axpyInto", "kernels/vector", "1.25", 1.25) }),
      row({ id: "copy", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...copyRow("f64", "vector.copyInto", "kernels/vector") }),
      row({ id: "fill", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...fillRow("f64", "vector.fillInto", "kernels/vector", "1.5", 1.5) }),
      row({ id: "sqrt", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, reps: (n) => (n <= 16 ? 200 : n <= 64 ? 50 : n <= 1000 ? 20 : n <= 2050 ? 10 : 5), ...genericUnary("f64", "sqrtInto", "kernels/ops", (x) => Math.sqrt(x), { shift: 1.0, div: 32768.0 }) }),
      row({ id: "exp", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: false, ...genericUnary("f64", "expInto", "kernels/ops", Math.exp) }),
      row({ id: "min", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false, ...extremeRow("f64", "vector.min", "kernels/vector", "min") }),
      row({ id: "sum", ty: "f64", opClass: "reduction", accelerated: false, memoryBound: false, ...concreteReduce("f64", "vector.sum", "kernels/vector", (a, b, n) => { let s = 0; for (let i = 0; i < n; i++) s += a[i]; return s; }) }),
      row({ id: "dot", ty: "f64", opClass: "reduction", accelerated: false, memoryBound: false, ...dotRow("f64", "vector.dot", "kernels/vector") }),
      row({
        id: "map-neg",
        ty: "f64",
        opClass: "elementwise",
        accelerated: false,
        memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    let mut z: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
          ],
          body: [`      vector.mapInto(z, a, negv).unwrapOr(());`, `      acc += z[0];`],
          cell: `z[n - 1]`,
          imports: [`import "kernels/vector";`],
          helpers: ["fillLcgF64"],
          customLines: [`fn negv(v: f64) -> f64 {`, `  0.0 - v`, `}`, ``],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const z = new Float64Array(n);
          const run = twinUnaryInto((x) => -x, false);
          return { state: { a: pair.a }, z, run: (reps) => run({ a: pair.a }, z, reps) };
        },
      }),
    ],
  });

  // ---- 2. kernels/vectorf32 (f32) ----
  families.push({
    id: "kernels-vectorf32",
    package: "@rho-libs/kernels",
    module: "kernels/vectorf32",
    title: "the f32 one-dimensional set, f32 accumulation order",
    dtype: "f32",
    rows: [
      row({ id: "add", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...into2("f32", "vectorf32.addInto", "kernels/vectorf32", (x, y) => fr(x + y)) }),
      row({ id: "mul", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...into2("f32", "vectorf32.mulInto", "kernels/vectorf32", (x, y) => fr(x * y)) }),
      row({ id: "div", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...into2("f32", "vectorf32.divInto", "kernels/vectorf32", (x, y) => fr(x / y), { planB: { const: 1.5 }, constB: 1.5 }) }),
      row({ id: "scale", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...scalar1("f32", "vectorf32.scaleInto", "kernels/vectorf32", "2.0", 2.0, (x, s) => fr(x * s)) }),
      row({ id: "axpy", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...axpyRow("f32", "vectorf32.axpyInto", "kernels/vectorf32", "1.25", 1.25) }),
      row({ id: "copy", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...copyRow("f32", "vectorf32.copyInto", "kernels/vectorf32") }),
      row({ id: "sqrt", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, reps: (n) => (n <= 16 ? 200 : n <= 64 ? 50 : n <= 1000 ? 20 : n <= 2050 ? 10 : 5), ...genericUnary("f32", "sqrtInto", "kernels/ops", (x) => fr(Math.sqrt(x)), { shift: 1.0, div: 32768.0 }) }),
      row({ id: "exp", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: false, ...genericUnary("f32", "expInto", "kernels/ops", (x) => fr(Math.exp(x))) }),
      row({ id: "sum", ty: "f32", opClass: "reduction", accelerated: false, memoryBound: false, ...concreteReduce("f32", "vectorf32.sum", "kernels/vectorf32", (a, b, n) => { let s = 0; for (let i = 0; i < n; i++) s = fr(s + a[i]); return s; }) }),
      row({ id: "dot", ty: "f32", opClass: "reduction", accelerated: false, memoryBound: false, ...dotRow("f32", "vectorf32.dot", "kernels/vectorf32") }),
    ],
  });

  // ---- 3. kernels/intvector (i32) ----
  families.push({
    id: "kernels-intvector",
    package: "@rho-libs/kernels",
    module: "kernels/intvector",
    title: "the exact i32 set; division checked, dot in i64",
    dtype: "i32",
    rows: [
      row({
        id: "add",
        ty: "i32",
        opClass: "elementwise",
        accelerated: true,
        memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut b: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
            `    fillLcgI32(b, n, ${seeds.b});`,
          ],
          body: [`      intvector.addInto(z, a, b).unwrapOr(());`, `      acc += z[0] as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.b);
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (pair.a[i] + pair.b[i]) | 0;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "mul",
        ty: "i32",
        opClass: "elementwise",
        accelerated: true,
        memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut b: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
            `    fillLcgI32(b, n, ${seeds.b});`,
          ],
          body: [`      intvector.mulInto(z, a, b).unwrapOr(());`, `      acc += z[0] as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.b);
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = Math.imul(pair.a[i], pair.b[i]);
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "copy",
        ty: "i32",
        opClass: "elementwise",
        accelerated: true,
        memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      intvector.copyInto(z, a).unwrapOr(());`, `      acc += z[0] as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              z.set(pair.a);
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "addScalar",
        ty: "i32",
        opClass: "elementwise",
        accelerated: true,
        memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      intvector.addScalarInto(z, a, 1).unwrapOr(());`, `      acc += z[0] as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (pair.a[i] + 1) | 0;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "divScalar",
        ty: "i32",
        opClass: "elementwise",
        accelerated: false,
        memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      intvector.divScalarInto(z, a, 2).unwrapOr(());`, `      acc += z[0] as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (pair.a[i] / 2) | 0;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "min",
        ty: "i32",
        opClass: "reduction",
        accelerated: true,
        memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      acc += intvector.min(a).unwrapOr(0) as i64;`],
          cell: `0.0`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              let cur = pair.a[0];
              for (let i = 1; i < n; i++) if (pair.a[i] < cur) cur = pair.a[i];
              acc += cur;
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: pair, z: null, run };
        },
      }),
      row({
        id: "countEq",
        ty: "i32",
        opClass: "reduction",
        accelerated: true,
        memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      cnt += intvector.countEq(a, 1);`],
          cell: `0.0`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let cnt = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) if (pair.a[i] === 1) cnt += 1;
            }
            return { ck: 0, cnt, cell: 0 };
          };
          return { state: pair, z: null, run };
        },
      }),
      row({
        id: "sum",
        ty: "i32",
        opClass: "reduction",
        accelerated: false,
        memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      acc += intvector.sum(a);`],
          cell: `0.0`,
          imports: [`import "kernels/intvector";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              let s = 0;
              for (let i = 0; i < n; i++) s = (s + pair.a[i]) | 0;
              acc = acc + (s | 0);
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: pair, z: null, run };
        },
      }),
    ],
  });

  // ---- 4. kernels/reduce (f64, the generic slice face) ----
  families.push({
    id: "kernels-reduce-f64",
    package: "@rho-libs/kernels",
    module: "kernels/reduce",
    title: "the blocked fixed-order reductions and their sequential spellings, f64",
    dtype: "f64",
    rows: [
      row({
        id: "sum", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      acc += reduce.sum[f64](asl).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = twinReduce((src, _b, len) => { let s = 0; for (let i = 0; i < len; i++) s += src[i]; return s; });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      row({
        id: "sumSequential", ty: "f64", opClass: "reduction", accelerated: false, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      acc += reduce.sumSequential[f64](asl).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = twinReduce((src, _b, len) => { let s = 0; for (let i = 0; i < len; i++) s += src[i]; return s; });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      row({
        id: "product", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgShiftF64(a, n, ${seeds.a}, 1.0, 33554432.0);`,
            `    let asl = a[0..n];`,
          ],
          body: [`      acc += reduce.product[f64](asl).unwrapOr(1.0);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgShiftF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a, "nearOne");
          const run = twinReduce((src, _b, len) => { let s = 1; for (let i = 0; i < len; i++) s *= src[i]; return s; });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      row({
        id: "mean", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      acc += reduce.mean[f64](asl).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = twinReduce((src, _b, len) => { let s = 0; for (let i = 0; i < len; i++) s += src[i]; return s / len; });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      row({
        id: "norm2", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      acc += reduce.norm2[f64](asl).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = twinReduce((src, _b, len) => { let s = 0; for (let i = 0; i < len; i++) s += src[i] * src[i]; return Math.sqrt(s); });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      row({
        id: "argmin", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      cnt += reduce.argmin[f64](asl).unwrapOr(-1);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let cnt = 0;
            for (let r = 0; r < reps; r++) {
              let best = 0;
              let bv = pair.a[0];
              for (let i = 1; i < n; i++) if (pair.a[i] < bv) { bv = pair.a[i]; best = i; }
              cnt += best;
            }
            return { ck: 0, cnt, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
      row({
        id: "count", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      cnt += reduce.count[f64](asl).unwrapOr(-1);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let cnt = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) if (pair.a[i] !== 0) cnt += 1;
            }
            return { ck: 0, cnt, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
      row({
        id: "dot", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    let mut b: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    fillLcgF64(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
          ],
          body: [`      acc += reduce.dot[f64](asl, bsl).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "kernels/reduce";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const run = twinReduce((a2, b2, len) => { let s = 0; for (let i = 0; i < len; i++) s += a2[i] * b2[i]; return s; });
          return { state: pair, z: null, run: (reps) => run(pair, null, reps) };
        },
      }),
    ],
  });

  // ---- 5. kernels/mask (f64) ----
  families.push({
    id: "kernels-mask-f64",
    package: "@rho-libs/kernels",
    module: "kernels/mask",
    title: "comparisons into byte masks, select, and the mask counts, f64",
    dtype: "f64",
    rows: [
      row({
        id: "eq", ty: "f64", opClass: "mask", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    let mut b: Array[f64] = Array.new(n, 0.0);`,
            `    let mut m: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    fillLcgF64(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let msl = m[0..n];`,
          ],
          body: [`      mask.eqInto[f64](msl, asl, bsl).unwrapOr(());`, `      cnt += msl[0] as i32;`],
          cell: `0.0`,
          imports: [`import "kernels/mask";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const m = new Uint8Array(n);
          const run = (reps) => {
            let cnt = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) m[i] = pair.a[i] === pair.b[i] ? 1 : 0;
              cnt += m[0];
            }
            return { ck: 0, cnt, cell: 0 };
          };
          return { state: pair, z: m, run };
        },
      }),
      row({
        id: "lt", ty: "f64", opClass: "mask", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    let mut b: Array[f64] = Array.new(n, 0.0);`,
            `    let mut m: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    fillLcgF64(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let msl = m[0..n];`,
          ],
          body: [`      mask.ltInto[f64](msl, asl, bsl).unwrapOr(());`, `      cnt += msl[0] as i32;`],
          cell: `0.0`,
          imports: [`import "kernels/mask";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const m = new Uint8Array(n);
          const run = (reps) => {
            let cnt = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) m[i] = pair.a[i] < pair.b[i] ? 1 : 0;
              cnt += m[0];
            }
            return { ck: 0, cnt, cell: 0 };
          };
          return { state: pair, z: m, run };
        },
      }),
      row({
        id: "select", ty: "f64", opClass: "mask", accelerated: false, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    let mut b: Array[f64] = Array.new(n, 0.0);`,
            `    let mut z: Array[f64] = Array.new(n, 0.0);`,
            `    let mut m: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    fillLcgF64(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let msl = m[0..n];`,
            `    let zsl = z[0..n];`,
            `    mask.ltInto[f64](msl, asl, bsl).unwrapOr(());`,
          ],
          body: [`      mask.selectInto[f64](zsl, msl, asl, bsl).unwrapOr(());`, `      acc += z[0];`],
          cell: `z[n - 1]`,
          imports: [`import "kernels/mask";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const m = new Uint8Array(n);
          for (let i = 0; i < n; i++) m[i] = pair.a[i] < pair.b[i] ? 1 : 0;
          const z = new Float64Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = m[i] !== 0 ? pair.a[i] : pair.b[i];
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "countMask", ty: "f64", opClass: "mask", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f64] = Array.new(n, 0.0);`,
            `    let mut b: Array[f64] = Array.new(n, 0.0);`,
            `    let mut m: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgF64(a, n, ${seeds.a});`,
            `    fillLcgF64(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let msl = m[0..n];`,
            `    mask.ltInto[f64](msl, asl, bsl).unwrapOr(());`,
          ],
          body: [`      cnt += mask.countMask(msl);`],
          cell: `0.0`,
          imports: [`import "kernels/mask";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const m = new Uint8Array(n);
          for (let i = 0; i < n; i++) m[i] = pair.a[i] < pair.b[i] ? 1 : 0;
          const run = (reps) => {
            let cnt = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) if (m[i] !== 0) cnt += 1;
            }
            return { ck: 0, cnt, cell: 0 };
          };
          return { state: pair, z: null, run };
        },
      }),
    ],
  });

  // ---- 6. kernels/broadcast (f64, row/column broadcast) ----
  {
    const shapes = [
      { rows: 8, cols: 8, reps: 20000 },
      { rows: 64, cols: 64, reps: 2000 },
      { rows: 128, cols: 128, reps: 500 },
      { rows: 1000, cols: 3, reps: 700 },
    ];
    const broadcastRow = (id, call, jsOp) =>
      row({
        id, ty: "f64", opClass: "broadcast", accelerated: true, memoryBound: true,
        sizes: shapes.map((s) => s.rows * s.cols),
        reps: (cells) => shapes.find((s) => s.rows * s.cols === cells).reps,
        rho: (cells, seeds) => {
          const s = shapes.find((sh) => sh.rows * sh.cols === cells);
          return {
            pre: [
              `    let rows = ${s.rows};`,
              `    let cols = ${s.cols};`,
              `    let mut a: Array[f64] = Array.new(rows, 0.0);`,
              `    let mut b: Array[f64] = Array.new(cols, 0.0);`,
              `    let mut z: Array[f64] = Array.new(rows * cols, 0.0);`,
              `    fillLcgF64(a, rows, ${seeds.a});`,
              `    fillLcgF64(b, cols, ${seeds.b});`,
              `    let asl = a[0..rows];`,
              `    let bsl = b[0..cols];`,
              `    let zsl = z[0..rows * cols];`,
              `    let aSt: Array[i32] = [1, 0];`,
              `    let bSt: Array[i32] = [0, 1];`,
              `    let shp: Array[i32] = [rows, cols];`,
            ],
            body: [`      broadcast.${call}[f64](zsl, asl, aSt, bsl, bSt, shp).unwrapOr(());`, `      acc += z[0];`],
            cell: `z[rows * cols - 1]`,
            imports: [`import "kernels/broadcast";`],
            helpers: ["fillLcgF64"],
            accTy: "f64",
            accZero: "0.0",
          };
        },
        js: (cells, seeds) => {
          const s = shapes.find((sh) => sh.rows * sh.cols === cells);
          const a = new Float64Array(s.rows);
          const b = new Float64Array(s.cols);
          applyPlan(a, s.rows, seeds.a, "lcg");
          applyPlan(b, s.cols, seeds.b, "lcg");
          const z = new Float64Array(s.rows * s.cols);
          const run = twinBroadcast(jsOp, false);
          return { state: { a, b, rows: s.rows, cols: s.cols }, z, run: (reps) => run({ a, b, rows: s.rows, cols: s.cols }, z, reps) };
        },
      });
    families.push({
      id: "kernels-broadcast-f64",
      package: "@rho-libs/kernels",
      module: "kernels/broadcast",
      title: "the strided row/column broadcast walk, f64",
      dtype: "f64",
      rows: [broadcastRow("add", "addInto", (x, y) => x + y), broadcastRow("mul", "mulInto", (x, y) => x * y)],
    });
  }

  // ---- 7. kernels/bytes (the Bytes window kernels) ----
  families.push({
    id: "kernels-bytes",
    package: "@rho-libs/kernels",
    module: "kernels/bytes",
    title: "byte-string window kernels over Bytes: fill/copy, the mod-256 add, the pack",
    dtype: "byte",
    rows: [
      row({
        id: "fill", ty: "byte", opClass: "bytes", accelerated: true, memoryBound: true, allocating: true,
        rho: (n, _seeds) => ({
          pre: [`    let a: Bytes = io.buffer(n);`],
          body: [`      let z = bytes.fill(n, 65);`, `      acc += raw.bytesGet(z, 0) as i32 as i64;`],
          cell: `0.0`,
          imports: [`import "kernels/bytes";`],
          helpers: [],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, _seeds) => {
          const z = new Uint8Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              const out = new Uint8Array(n);
              out.fill(65);
              acc += out[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: z }, z, run };
        },
      }),
      row({
        id: "copy", ty: "byte", opClass: "bytes", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Bytes = io.buffer(n);`,
            `    let mut z: Bytes = io.buffer(n);`,
            `    fillBytesLcg(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      bytes.copyInto(z, asl).unwrapOr(());`, `      acc += raw.bytesGet(z, 0) as i32 as i64;`],
          cell: `raw.bytesGet(z, n - 1) as f64`,
          imports: [`import "kernels/bytes";`],
          helpers: [],
          customLines: FILL_BYTES_LCG,
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const a = new Uint8Array(n);
          applyPlan(a, n, seeds.a, "lcgByte");
          const z = new Uint8Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              z.set(a);
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: { a }, z, run };
        },
      }),
      row({
        id: "add", ty: "byte", opClass: "bytes", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Bytes = io.buffer(n);`,
            `    let mut z: Bytes = io.buffer(n);`,
            `    fillBytesLcg(a, n, ${seeds.a});`,
            `    fillBytesLcg(z, n, ${seeds.b});`,
          ],
          body: [`      bytes.addInto(z, a).unwrapOr(());`, `      acc += raw.bytesGet(z, 0) as i32 as i64;`],
          cell: `raw.bytesGet(z, n - 1) as f64`,
          imports: [`import "kernels/bytes";`],
          helpers: [],
          customLines: FILL_BYTES_LCG,
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const a = new Uint8Array(n);
          const z = new Uint8Array(n);
          applyPlan(a, n, seeds.a, "lcgByte");
          applyPlan(z, n, seeds.b, "lcgByte");
          const zInit = Uint8Array.from(z);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (z[i] + a[i]) & 255;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: { a }, z, run, reset: () => z.set(zInit) };
        },
      }),
      row({
        id: "pack", ty: "byte", opClass: "bytes", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Bytes = io.buffer(n);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
          ],
          body: [`      bytes.packInto(z, a).unwrapOr(());`, `      acc += raw.bytesGet(z, 0) as i32 as i64;`],
          cell: `raw.bytesGet(z, n - 1) as f64`,
          imports: [`import "kernels/bytes";`],
          helpers: ["fillLcgI32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          const z = new Uint8Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) {
                const v = pair.a[i];
                z[i] = v < 0 ? 0 : v > 255 ? 255 : v;
              }
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: { a: pair.a }, z, run };
        },
      }),
    ],
  });

  // ---- 8. kernels/smallint (byte row) ----
  families.push({
    id: "kernels-smallint-byte",
    package: "@rho-libs/kernels",
    module: "kernels/smallint",
    title: "the byte row's wrapping/saturating arithmetic, widening and Q15 multiply",
    dtype: "byte",
    rows: [
      row({
        id: "addWrap", ty: "byte", opClass: "smallint", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[byte] = Array.new(n, 0byte);`,
            `    let mut b: Array[byte] = Array.new(n, 0byte);`,
            `    let mut z: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgByte(a, n, ${seeds.a});`,
            `    fillLcgByte(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let zsl = z[0..n];`,
          ],
          body: [`      smallint.addWrapInto[byte](zsl, asl, bsl).unwrapOr(());`, `      acc += z[0] as i32 as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/smallint";`],
          helpers: ["fillLcgByte"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeBytePair(n, seeds.a, seeds.b);
          const z = new Uint8Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (pair.a[i] + pair.b[i]) & 255;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "satAdd", ty: "byte", opClass: "smallint", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[byte] = Array.new(n, 0byte);`,
            `    let mut b: Array[byte] = Array.new(n, 0byte);`,
            `    let mut z: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgByte(a, n, ${seeds.a});`,
            `    fillLcgByte(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let zsl = z[0..n];`,
          ],
          body: [`      smallint.satAddInto[byte](zsl, asl, bsl).unwrapOr(());`, `      acc += z[0] as i32 as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/smallint";`],
          helpers: ["fillLcgByte"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeBytePair(n, seeds.a, seeds.b);
          const z = new Uint8Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) {
                const v = pair.a[i] + pair.b[i];
                z[i] = v > 255 ? 255 : v;
              }
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "widen", ty: "byte", opClass: "smallint", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[byte] = Array.new(n, 0byte);`,
            `    let mut w: Array[i32] = Array.new(n, 0);`,
            `    fillLcgByte(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
            `    let wsl = w[0..n];`,
          ],
          body: [`      smallint.widenInto[byte](wsl, asl).unwrapOr(());`, `      acc += w[0] as i64;`],
          cell: `w[n - 1] as f64`,
          imports: [`import "kernels/smallint";`],
          helpers: ["fillLcgByte"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeBytePair(n, seeds.a, seeds.a);
          const w = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) w[i] = pair.a[i];
              acc += w[0];
            }
            return { ck: acc, cnt: 0, cell: w[n - 1] };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
      row({
        id: "q15Mul", ty: "byte", opClass: "smallint", accelerated: true, memoryBound: true,
        // The kernel multiplies i16 pairs, so an odd byte count is an
        // invalid shape by contract (Err) — the tail size is the even
        // 4094, not the odd 4095 the default list carries.
        sizes: [8, 16, 64, 128, 1000, 2050, 4096, 4094],
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[byte] = Array.new(n, 0byte);`,
            `    let mut b: Array[byte] = Array.new(n, 0byte);`,
            `    let mut z: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgByte(a, n, ${seeds.a});`,
            `    fillLcgByte(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let zsl = z[0..n];`,
          ],
          body: [`      smallint.q15MulInto(zsl, asl, bsl).unwrapOr(());`, `      acc += z[0] as i32 as i64;`],
          cell: `z[n - 1] as f64`,
          imports: [`import "kernels/smallint";`],
          helpers: ["fillLcgByte"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeBytePair(n, seeds.a, seeds.b);
          const z = new Uint8Array(n);
          const run = (reps) => {
            let acc = 0;
            const half = n >> 1;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < half; i++) {
                const x = (pair.a[2 * i] | (pair.a[2 * i + 1] << 8)) << 16 >> 16;
                const y = (pair.b[2 * i] | (pair.b[2 * i + 1] << 8)) << 16 >> 16;
                let p = (x * y + 16384) >> 15;
                if (p < -32768) p = -32768;
                else if (p > 32767) p = 32767;
                z[2 * i] = p & 255;
                z[2 * i + 1] = (p >> 8) & 255;
              }
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
    ],
  });

  // ---- 9. kernels/convert (storage conversions) ----
  {
    const CONV_SIZES = [8, 64, 1000, 4096, 4095];
    const convRow = (id, decName, encName, jsDec, jsEnc, storeTy, storeZero, opClass = "conversion") =>
      row({
        id, ty: storeTy, opClass, accelerated: true, memoryBound: true,
        sizes: CONV_SIZES,
        rho: (n, seeds) => ({
          pre: [
            `    let mut src: Array[f32] = Array.new(n, 0.0);`,
            `    let mut out: Array[f32] = Array.new(n, 0.0);`,
            `    let mut st: Array[${storeTy}] = Array.new(n, ${storeZero});`,
            `    fillLcgF32(src, n, ${seeds.a});`,
            `    let srcsl = src[0..n];`,
            `    let stsl = st[0..n];`,
            `    let outsl = out[0..n];`,
            `    convert.${encName}(stsl, srcsl).unwrapOr(());`,
          ],
          body: [`      convert.${decName}(outsl, stsl).unwrapOr(());`, `      acc += out[0];`],
          cell: `out[n - 1]`,
          imports: [`import "kernels/convert";`],
          helpers: ["fillLcgF32"],
          accTy: "f32",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const src = new Float32Array(n);
          applyPlan(src, n, seeds.a, "lcg");
          const st = storeTy === "byte" ? new Uint8Array(n) : new Uint16Array(n);
          for (let i = 0; i < n; i++) st[i] = jsEnc(src[i]);
          const out = new Float32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) out[i] = fr(jsDec(st[i]));
              acc = fr(acc + out[0]);
            }
            return { ck: acc, cnt: 0, cell: out[n - 1] };
          };
          return { state: { a: src }, z: out, run };
        },
      });
    const encRow = (id, encName, jsEnc, storeTy, storeZero) =>
      row({
        id, ty: storeTy, opClass: "conversion", accelerated: true, memoryBound: true,
        sizes: CONV_SIZES,
        rho: (n, seeds) => ({
          pre: [
            `    let mut src: Array[f32] = Array.new(n, 0.0);`,
            `    let mut st: Array[${storeTy}] = Array.new(n, ${storeZero});`,
            `    fillLcgF32(src, n, ${seeds.a});`,
            `    let srcsl = src[0..n];`,
            `    let stsl = st[0..n];`,
          ],
          body: [`      convert.${encName}(stsl, srcsl).unwrapOr(());`, `      acc += st[0].toBits() as f64;`],
          cell: `0.0`,
          imports: [`import "kernels/convert";`],
          helpers: ["fillLcgF32"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const src = new Float32Array(n);
          applyPlan(src, n, seeds.a, "lcg");
          const st = storeTy === "byte" ? new Uint8Array(n) : new Uint16Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) st[i] = jsEnc(src[i]);
              acc += st[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: src }, z: st, run };
        },
      });
    families.push({
      id: "kernels-convert",
      package: "@rho-libs/kernels",
      module: "kernels/convert",
      title: "the f16/bf16/f8 buffer conversions to and from f32 (decode rows ride the timed loop on the pre-encoded side; the encode rows time the encode itself)",
      dtype: "f16/bf16/f8",
      rows: [
        convRow("f16ToF32", "f16ToF32Into", "f32ToF16Into", decodeF16, encodeF16, "f16", "f16.fromF32(0.0)"),
        encRow("f32ToF16", "f32ToF16Into", encodeF16, "f16", "f16.fromF32(0.0)"),
        convRow("bf16ToF32", "bf16ToF32Into", "f32ToBf16Into", decodeBf16, encodeBf16, "bf16", "bf16.fromF32(0.0)"),
        encRow("f32ToBf16", "f32ToBf16Into", encodeBf16, "bf16", "bf16.fromF32(0.0)"),
        convRow("f8e4m3ToF32", "f8e4m3ToF32Into", "f32ToF8e4m3Into", decodeF8e4m3, encodeF8e4m3, "byte", "0byte"),
      ],
    });
  }

  // ---- 10. kernels/cmath (complex128) ----
  {
    const C_SIZES = [8, 64, 1000, 4096];
    // kind "into": cmath.mulIntoC128/osl-mac shape; kind "mag": the
    // allocating magnitude row answering a fresh f64 array.
    const cRow = (id, kind, call, jsOp) =>
      row({
        id, ty: "complex128", opClass: "complex", accelerated: true, memoryBound: false, allocating: kind === "mag",
        sizes: C_SIZES,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });`,
            `    let mut b: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });`,
            `    let mut o: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });`,
            `    fillC128Lcg(a, n, ${seeds.a});`,
            `    fillC128Lcg(b, n, ${seeds.b});`,
            `    let asl = a[0..n];`,
            `    let bsl = b[0..n];`,
            `    let osl = o[0..n];`,
          ],
          body: kind === "into"
            ? [`      cmath.${call}(osl, asl, bsl).unwrapOr(());`, `      acc += o[0].re;`]
            : [`      let mr = match cmath.${call}(asl) { Ok(v) => v, Err(_) => return 1 };`, `      acc += mr[0];`],
          cell: kind === "into" ? `o[n - 1].re` : `0.0`,
          imports: [`import "kernels/cmath";`],
          helpers: [],
          customLines: FILL_C128_LCG,
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const a = new Float64Array(2 * n);
          const b = new Float64Array(2 * n);
          fillC128Js(a, n, seeds.a);
          fillC128Js(b, n, seeds.b);
          if (kind === "into") {
            const o = new Float64Array(2 * n);
            const run = (reps) => {
              let acc = 0;
              for (let r = 0; r < reps; r++) {
                for (let i = 0; i < n; i++) {
                  const ar = a[2 * i];
                  const ai = a[2 * i + 1];
                  const br = b[2 * i];
                  const bi = b[2 * i + 1];
                  if (jsOp === "mul") {
                    o[2 * i] = ar * br - ai * bi;
                    o[2 * i + 1] = ar * bi + ai * br;
                  } else {
                    // mac: acc[i] = a[i] * b[i] + acc[i], accumulated
                    // across passes exactly as the rho slice reads it.
                    o[2 * i] += ar * br - ai * bi;
                    o[2 * i + 1] += ar * bi + ai * br;
                  }
                }
                acc += o[0];
              }
              return { ck: acc, cnt: 0, cell: o[2 * n - 2] };
            };
            const reset = jsOp === "mac" ? () => o.fill(0.0) : undefined;
            return { state: { a, b }, z: o, run, reset };
          }
          const run = (reps) => {
            let acc = 0;
            const o = new Float64Array(n);
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) {
                const re = a[2 * i];
                const im = a[2 * i + 1];
                o[i] = Math.sqrt(re * re + im * im);
              }
              acc += o[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a, b }, z: null, run };
        },
      });
    families.push({
      id: "kernels-cmath-c128",
      package: "@rho-libs/kernels",
      module: "kernels/cmath",
      title: "the complex128 rows' dedicated kernels: the four-product multiply, multiply-accumulate, magnitude",
      dtype: "complex128",
      rows: [cRow("mulC128", "into", "mulIntoC128", "mul"), cRow("macC128", "into", "macIntoC128", "mac"), cRow("magnitudeC128", "mag", "magnitudeC128", null)],
    });
  }

  // ---- 11. kernels/conv + kernels/convolve (f32 convolutions and FIR) ----
  families.push({
    id: "kernels-conv-f32",
    package: "@rho-libs/kernels",
    module: "kernels/convolve, kernels/conv",
    title: "the 2-D valid/same convolutions and the FIR full convolution, f32",
    dtype: "f32",
    rows: [
      {
        id: "fir-32x4096",
        ty: "f32",
        opClass: "convolution",
        accelerated: true,
        memoryBound: false,
        sizes: [4096],
        reps: () => 20,
        rho: (n, seeds) => ({
          pre: [
            `    let taps: i32 = 32;`,
            `    let mut t: Array[f32] = Array.new(taps, 0.0);`,
            `    let mut s: Array[f32] = Array.new(n, 0.0);`,
            `    let mut o: Array[f32] = Array.new(taps + n - 1, 0.0);`,
            `    fillLcgF32(t, taps, ${seeds.a});`,
            `    fillLcgF32(s, n, ${seeds.b});`,
            `    let tsl = t[0..taps];`,
            `    let ssl = s[0..n];`,
            `    let osl = o[0..taps + n - 1];`,
          ],
          body: [`      convolve.firInto[f32](osl, tsl, ssl).unwrapOr(());`, `      acc += o[0];`],
          cell: `o[taps + n - 2]`,
          imports: [`import "kernels/convolve";`],
          helpers: ["fillLcgF32"],
          accTy: "f32",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const t = new Float32Array(32);
          const s = new Float32Array(n);
          applyPlan(t, 32, seeds.a, "lcg");
          applyPlan(s, n, seeds.b, "lcg");
          const run = twinFir(32, true);
          return { state: { a: t, b: s }, z: null, run: (reps) => run({ a: t, b: s }, null, reps) };
        },
      },
      conv2dRow("conv2dValid-64x64x3x3", 64, 64, 3, 3, 60, false),
      conv2dRow("conv2dValid-128x128x3x3", 128, 128, 3, 3, 15, false),
      conv2dRow("conv2dSame-64x64x5x5", 64, 64, 5, 5, 40, true),
    ],
  });

  // ---- 12. kernels/gemm (dense matmul, both float rows) ----
  {
    const gemmRow = (id, ty, m, k, n2, reps, allocCall) =>
      row({
        id, ty, opClass: "matmul", accelerated: true, memoryBound: false,
        sizes: [m * k], // the config's own shape; one size per row
        reps: () => reps,
        rho: (cells, seeds) => ({
          pre: [
            `    let m = ${m};`,
            `    let kk = ${k};`,
            `    let nn = ${n2};`,
            `    let mut a: Array[${ty}] = Array.new(m * kk, 0.0);`,
            `    let mut b: Array[${ty}] = Array.new(kk * nn, 0.0);`,
            `    let mut z: Array[${ty}] = Array.new(m * nn, 0.0);`,
            `    ${ty === "f32" ? "fillLcgF32" : "fillLcgF64"}(a, m * kk, ${seeds.a});`,
            `    ${ty === "f32" ? "fillLcgF32" : "fillLcgF64"}(b, kk * nn, ${seeds.b});`,
          ],
          body: [
            `      ${allocCall}(z, a, b, m, kk, nn).unwrapOr(());`,
            `      acc += z[0];`,
          ],
          cell: `z[m * nn - 1]`,
          imports: [`import "kernels/gemm";`],
          helpers: [ty === "f32" ? "fillLcgF32" : "fillLcgF64"],
          accTy: ty,
          accZero: "0.0",
        }),
        js: (cells, seeds) => {
          const mk = ty === "f32" ? makeF32Pair : makeF64Pair;
          const pair = mk(m * k, seeds.a, seeds.b);
          const z = ty === "f32" ? new Float32Array(m * n2) : new Float64Array(m * n2);
          const run = twinGemm(m, k, n2, ty === "f32");
          return { state: pair, z, run: (reps) => run(pair, z, reps) };
        },
      });
    families.push({
      id: "kernels-gemm",
      package: "@rho-libs/kernels",
      module: "kernels/gemm",
      title: "row-major dense matmul, the blocked register-tiled vector walk beside the scalar twin, both float rows, plus the in-driver plain triple-loop twin",
      dtype: "f64/f32",
      rows: [
        gemmRow("matmul-f64-64", "f64", 64, 64, 64, 30, "gemm.matmulInto"),
        gemmRow("matmul-f64-128", "f64", 128, 128, 128, 4, "gemm.matmulInto"),
        gemmRow("matmul-f64-ns", "f64", 96, 65, 17, 60, "gemm.matmulInto"),
        gemmRow("matmulF32-64", "f32", 64, 64, 64, 30, "gemm.matmulIntoF32"),
        gemmRow("matmulF32-128", "f32", 128, 128, 128, 4, "gemm.matmulIntoF32"),
        gemmRow("matmulF32-rem", "f32", 63, 65, 7, 120, "gemm.matmulIntoF32"),
        {
          id: "plain-loop-f64-64",
          ty: "f64",
          opClass: "matmul",
          accelerated: false,
          memoryBound: false,
          plainBaseline: true,
          sizes: [4096],
          reps: () => 30,
          rho: (cells, seeds) => ({
            pre: [
              `    let m = 64;`,
              `    let kk = 64;`,
              `    let nn = 64;`,
              `    let mut a: Array[f64] = Array.new(m * kk, 0.0);`,
              `    let mut b: Array[f64] = Array.new(kk * nn, 0.0);`,
              `    let mut z: Array[f64] = Array.new(m * nn, 0.0);`,
              `    fillLcgF64(a, m * kk, ${seeds.a});`,
              `    fillLcgF64(b, kk * nn, ${seeds.b});`,
            ],
            body: [
              `      let mut i = 0;`,
              `      while i < m {`,
              `        let mut j = 0;`,
              `        while j < nn {`,
              `          let mut s = 0.0;`,
              `          let mut p = 0;`,
              `          while p < kk {`,
              `            s += a[i * kk + p] * b[p * nn + j];`,
              `            p += 1;`,
              `          }`,
              `          z[i * nn + j] = s;`,
              `          j += 1;`,
              `        }`,
              `        i += 1;`,
              `      }`,
              `      acc += z[0];`,
            ],
            cell: `z[m * nn - 1]`,
            imports: [],
            helpers: ["fillLcgF64"],
            accTy: "f64",
            accZero: "0.0",
          }),
          js: (cells, seeds) => {
            const pair = makeF64Pair(64 * 64, seeds.a, seeds.b);
            const z = new Float64Array(64 * 64);
            const run = twinGemm(64, 64, 64, false);
            return { state: pair, z, run: (reps) => run(pair, z, reps) };
          },
        },
      ],
    });
  }

  // ---- 13. kernels/mixed (the mixed-precision GEMMs) ----
  {
    const mixedRow = (id, call, storeKind) =>
      row({
        id, ty: storeKind, opClass: "mixed-gemm", accelerated: true, memoryBound: false,
        sizes: [64 * 64],
        reps: () => 30,
        rho: (cells, seeds) => ({
          pre: [
            `    let m = 64;`,
            `    let kk = 64;`,
            `    let nn = 64;`,
            `    let mut fa: Array[f32] = Array.new(m * kk, 0.0);`,
            `    let mut fb: Array[f32] = Array.new(kk * nn, 0.0);`,
            `    fillLcgF32(fa, m * kk, ${seeds.a});`,
            `    fillLcgF32(fb, kk * nn, ${seeds.b});`,
            `    let mut ha: Array[${storeKind}] = Array.new(m * kk, ${storeKind}.fromF32(0.0));`,
            `    let mut hb: Array[${storeKind}] = Array.new(kk * nn, ${storeKind}.fromF32(0.0));`,
            `    let fasl = fa[0..m * kk];`,
            `    let fbsl = fb[0..kk * nn];`,
            `    let hasl = ha[0..m * kk];`,
            `    let hbsl = hb[0..kk * nn];`,
            storeKind === "f16" ? `    convert.f32ToF16Into(hasl, fasl).unwrapOr(());` : `    convert.f32ToBf16Into(hasl, fasl).unwrapOr(());`,
            storeKind === "f16" ? `    convert.f32ToF16Into(hbsl, fbsl).unwrapOr(());` : `    convert.f32ToBf16Into(hbsl, fbsl).unwrapOr(());`,
          ],
          body: [
            `      let o = match mixed.${call}(hasl, hbsl, m, nn, kk, kk, kk, 0, 0) { Ok(v) => v, Err(_) => return 1 };`,
            `      acc += o[0].toF32();`,
          ],
          cell: `0.0`,
          imports: [`import "kernels/mixed";`, `import "kernels/convert";`],
          helpers: ["fillLcgF32"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (cells, seeds) => {
          const enc = storeKind === "f16" ? encodeF16 : encodeBf16;
          const dec = storeKind === "f16" ? decodeF16 : decodeBf16;
          const pair = makeF32Pair(64 * 64, seeds.a, seeds.b);
          const ha = new Uint16Array(64 * 64);
          const hb = new Uint16Array(64 * 64);
          for (let i = 0; i < 64 * 64; i++) {
            ha[i] = enc(pair.a[i]);
            hb[i] = enc(pair.b[i]);
          }
          const k = 64;
          const m2 = 64;
          const n2 = 64;
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              const out = new Uint16Array(m2 * n2);
              for (let i = 0; i < m2; i++) {
                for (let j = 0; j < n2; j++) {
                  let s = 0;
                  for (let p = 0; p < k; p++) s = fr(s + fr(dec(ha[i * k + p]) * dec(hb[p * n2 + j])));
                  out[i * n2 + j] = enc(s);
                }
              }
              acc += dec(out[0]);
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: pair, z: null, run };
        },
      });
    families.push({
      id: "kernels-mixed",
      package: "@rho-libs/kernels",
      module: "kernels/mixed",
      title: "the mixed-precision GEMM over the f16 and bf16 storage rows (the f32 fraction row lives in kernels-gemm's matmulF32-64)",
      dtype: "f16/bf16",
      rows: [mixedRow("gemmF16-64", "gemmF16", "f16"), mixedRow("gemmBf16-64", "gemmBf16", "bf16")],
    });
  }

  // ---- 14. kernels/quant (per-tensor int8) ----
  families.push({
    id: "kernels-quant",
    package: "@rho-libs/kernels",
    module: "kernels/quant",
    title: "per-tensor int8 quantize/dequantize over the f32 row",
    dtype: "f32/i8",
    rows: [
      row({
        id: "quantI8", ty: "f32", opClass: "quant", accelerated: true, memoryBound: false, allocating: true,
        sizes: [1000, 4096],
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[f32] = Array.new(n, 0.0);`,
            `    fillLcgF32(a, n, ${seeds.a});`,
            `    let asl = a[0..n];`,
          ],
          body: [`      let q = match quant.quantI8[f32](asl, 0.01) { Ok(v) => v, Err(_) => return 1 };`, `      acc += q[0] as i32 as i64;`],
          cell: `0.0`,
          imports: [`import "kernels/quant";`],
          helpers: ["fillLcgF32"],
          accTy: "i64",
          accZero: "0",
        }),
        js: (n, seeds) => {
          const pair = makeF32Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              const q = new Uint8Array(n);
              for (let i = 0; i < n; i++) {
                const code = qCodeJs(rneF32Js(-pair.a[i] / 0.01), -127, 127);
                q[i] = (code & 255);
              }
              acc += q[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
      row({
        id: "dequantI8", ty: "f32", opClass: "quant", accelerated: true, memoryBound: false, allocating: true,
        sizes: [1000, 4096],
        rho: (n, seeds) => ({
          pre: [
            `    let mut b: Array[byte] = Array.new(n, 0byte);`,
            `    fillLcgByte(b, n, ${seeds.a});`,
            `    let bsl = b[0..n];`,
          ],
          body: [`      let o = match quant.dequantI8(bsl, 0.01) { Ok(v) => v, Err(_) => return 1 };`, `      acc += o[0];`],
          cell: `0.0`,
          imports: [`import "kernels/quant";`],
          helpers: ["fillLcgByte"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeBytePair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              const o = new Float32Array(n);
              for (let i = 0; i < n; i++) {
                const code = (pair.a[i] << 24) >> 24;
                o[i] = fr(-code * 0.01);
              }
              acc += o[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
    ],
  });

  // ---- 15. ndarray/numeric (f64, the high-level dense-array paths; the structural calls ride ndarray/array) ----
  families.push({
    ...denseFamily("f64", "ndarray/numeric", "numeric", "the f64 dense-array paths over the generic numeric face (construction rides ndarray/array): the elementwise family that answers a new array, the Into family, the reductions, transpose, matmul and the row/column broadcast"),
    rows: [
      row({ id: "add", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, allocating: true, ...denseAlloc2("f64", "ndarray/numeric", "add", (x, y) => x + y) }),
      row({ id: "mul", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, allocating: true, ...denseAlloc2("f64", "ndarray/numeric", "mul", (x, y) => x * y) }),
      row({
        id: "addScalar", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, allocating: true,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(da, n, ${seeds.a});`,
            `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      let c = match numeric.addScalar(na, 1.0) { Ok(m) => m, Err(_) => return 1 };`, `      acc += array.getOr1(c, 0, 0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          // The rho body sums the fresh array's first cell and the
          // print cannot reach it (match-bound in the body), so the
          // twin sums the same cell and answers the constant cell.
          const run = (reps) => {
            const a = pair.a;
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              const out = new Float64Array(a.length);
              for (let i = 0; i < a.length; i++) out[i] = a[i] + 1.0;
              acc += out[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
      row({ id: "addInto", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true, ...denseInto2("f64", "ndarray/numeric", "addInto", (x, y) => x + y) }),
      row({
        id: "mulAddInto", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f64] = Array.new(n, 0.0);`,
            `    let mut db: Array[f64] = Array.new(n, 0.0);`,
            `    let mut dc: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(da, n, ${seeds.a});`,
            `    fillLcgF64(db, n, ${seeds.b});`,
            `    fillLcgF64(dc, n, ${seeds.a + 31});`,
            `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
            `    let nb = match array.from[f64](db, shp) { Ok(x) => x, Err(_) => return 1 };`,
            `    let nc = match array.from[f64](dc, shp) { Ok(x) => x, Err(_) => return 1 };`,
            `    let z = match array.zeros[f64](shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      numeric.mulAddInto(z, na, nb, nc).unwrapOr(());`, `      acc += array.getOr1(z, 0, 0.0);`],
          cell: `array.getOr1(z, n - 1, 0.0)`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const c = new Float64Array(n);
          applyPlan(c, n, seeds.a + 31, "lcg");
          const z = new Float64Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = pair.a[i] * pair.b[i] + c[i];
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: z[n - 1] };
          };
          return { state: pair, z, run };
        },
      }),
      row({
        id: "mulScalarInto", ty: "f64", opClass: "elementwise", accelerated: true, memoryBound: true,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(da, n, ${seeds.a});`,
            `    let mut ma = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      numeric.mulScalarInto(ma, ma, 1.0);`, `      acc += array.getOr1(ma, 0, 0.0);`],
          cell: `array.getOr1(ma, n - 1, 0.0)`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) pair.a[i] *= 1.0;
              acc += pair.a[0];
            }
            return { ck: acc, cnt: 0, cell: pair.a[n - 1] };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      }),
      row({
        id: "sum", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(da, n, ${seeds.a});`,
            `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      acc += numeric.sum(na).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = twinReduce((src, _b, len) => { let s = 0; for (let i = 0; i < len; i++) s += src[i]; return s; });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      row({
        id: "dot", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f64] = Array.new(n, 0.0);`,
            `    let mut db: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(da, n, ${seeds.a});`,
            `    fillLcgF64(db, n, ${seeds.b});`,
            `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
            `    let nb = match array.from[f64](db, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      acc += numeric.dot(na, nb).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.b);
          const run = twinReduce((a2, b2, len) => { let s = 0; for (let i = 0; i < len; i++) s += a2[i] * b2[i]; return s; });
          return { state: pair, z: null, run: (reps) => run(pair, null, reps) };
        },
      }),
      row({
        id: "min", ty: "f64", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f64] = Array.new(n, 0.0);`,
            `    fillLcgF64(da, n, ${seeds.a});`,
            `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      acc += numeric.min(na).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF64Pair(n, seeds.a, seeds.a);
          const run = twinExtreme("min", null, false);
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      {
        id: "transpose-64",
        ty: "f64",
        opClass: "structural",
        accelerated: false,
        memoryBound: false,
        sizes: [64 * 64],
        reps: () => 500,
        rho: (cells, seeds) => ({
          pre: [
            `    let m = 64;`,
            `    let shp: Array[i32] = [m, m];`,
            `    let mut da: Array[f64] = Array.new(m * m, 0.0);`,
            `    fillLcgF64(da, m * m, ${seeds.a});`,
            `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      let t = array.transpose(na);`, `      acc += array.getOr1(t, m * m - 1, 0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (cells, seeds) => {
          const m = 64;
          const pair = makeF64Pair(m * m, seeds.a, seeds.a);
          const run = (reps) => {
            let acc = 0;
            const out = new Float64Array(m * m);
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < m; i++) {
                for (let j = 0; j < m; j++) out[j * m + i] = pair.a[i * m + j];
              }
              acc += out[m * m - 1];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        },
      },
      {
        id: "matmul-64",
        ty: "f64",
        opClass: "matmul",
        accelerated: true,
        memoryBound: false,
        allocating: true,
        sizes: [64 * 64],
        reps: () => 30,
        rho: (cells, seeds) => denseMatmulRho("f64", "ndarray/numeric", 64, 64, 64, 30, seeds),
        js: (cells, seeds) => denseMatmulJs("f64", 64, 64, 64, seeds),
      },
      {
        id: "matmul-128",
        ty: "f64",
        opClass: "matmul",
        accelerated: true,
        memoryBound: false,
        allocating: true,
        sizes: [128 * 128],
        reps: () => 4,
        rho: (cells, seeds) => denseMatmulRho("f64", "ndarray/numeric", 128, 128, 128, 4, seeds),
        js: (cells, seeds) => denseMatmulJs("f64", 128, 128, 128, seeds),
      },
      {
        id: "addBroadcast-1000x3",
        ty: "f64",
        opClass: "broadcast",
        accelerated: true,
        memoryBound: true,
        allocating: true,
        sizes: [1000 * 3],
        reps: () => 500,
        rho: (cells, seeds) => ({
          pre: [
            `    let rows = 1000;`,
            `    let cols = 3;`,
            `    let shpA: Array[i32] = [rows, 1];`,
            `    let shpB: Array[i32] = [1, cols];`,
            `    let mut da: Array[f64] = Array.new(rows, 0.0);`,
            `    let mut db: Array[f64] = Array.new(cols, 0.0);`,
            `    fillLcgF64(da, rows, ${seeds.a});`,
            `    fillLcgF64(db, cols, ${seeds.b});`,
            `    let na = match array.from[f64](da, shpA) { Ok(x) => x, Err(_) => return 1 };`,
            `    let nb = match array.from[f64](db, shpB) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      let c = match numeric.add(na, nb) { Ok(x) => x, Err(_) => return 1 };`, `      acc += array.getOr1(c, 0, 0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF64"],
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (cells, seeds) => {
          const a = new Float64Array(1000);
          const b = new Float64Array(3);
          applyPlan(a, 1000, seeds.a, "lcg");
          applyPlan(b, 3, seeds.b, "lcg");
          const z = new Float64Array(1000 * 3);
          const run = twinBroadcast((x, y) => x + y, false);
          // The print cannot reach the match-bound fresh array, so the
          // rho cell reads 0.0; the twin aligns and the value law rides
          // the checksum (both sides sum the product's first cell).
          return { state: { a, b, rows: 1000, cols: 3 }, z, run: (reps) => { const res = run({ a, b, rows: 1000, cols: 3 }, z, reps); return { ck: res.ck, cnt: res.cnt, cell: 0 }; } };
        },
      },
    ],
  });

  // ---- 16. ndarray/numeric (f32) ----
  families.push({
    ...denseFamily("f32", "ndarray/numeric", "numeric", "the f32 dense-array paths over the generic numeric face (construction rides ndarray/array): the elementwise pair, the Into spelling, the sum, and the matmul"),
    rows: [
      row({ id: "add", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, allocating: true, ...denseAlloc2("f32", "ndarray/numeric", "add", (x, y) => fr(x + y)) }),
      row({ id: "addInto", ty: "f32", opClass: "elementwise", accelerated: true, memoryBound: true, ...denseInto2("f32", "ndarray/numeric", "addInto", (x, y) => fr(x + y)) }),
      row({
        id: "sum", ty: "f32", opClass: "reduction", accelerated: true, memoryBound: false,
        rho: (n, seeds) => ({
          pre: [
            `    let shp: Array[i32] = [n];`,
            `    let mut da: Array[f32] = Array.new(n, 0.0);`,
            `    fillLcgF32(da, n, ${seeds.a});`,
            `    let na = match array.from[f32](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
          ],
          body: [`      acc += numeric.sum(na).unwrapOr(0.0);`],
          cell: `0.0`,
          imports: [`import "ndarray/numeric";`, `import "ndarray/array";`],
          helpers: ["fillLcgF32"],
          accTy: "f32",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeF32Pair(n, seeds.a, seeds.a);
          const run = twinReduce((src, _b, len) => { let s = 0; for (let i = 0; i < len; i++) s = fr(s + src[i]); return s; });
          return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
        },
      }),
      {
        id: "matmul-64",
        ty: "f32",
        opClass: "matmul",
        accelerated: true,
        memoryBound: false,
        allocating: true,
        sizes: [64 * 64],
        reps: () => 30,
        rho: (cells, seeds) => denseMatmulRho("f32", "ndarray/numeric", 64, 64, 64, 30, seeds),
        js: (cells, seeds) => denseMatmulJs("f32", 64, 64, 64, seeds),
      },
      {
        id: "matmul-128",
        ty: "f32",
        opClass: "matmul",
        accelerated: true,
        memoryBound: false,
        allocating: true,
        sizes: [128 * 128],
        reps: () => 4,
        rho: (cells, seeds) => denseMatmulRho("f32", "ndarray/numeric", 128, 128, 128, 4, seeds),
        js: (cells, seeds) => denseMatmulJs("f32", 128, 128, 128, seeds),
      },
    ],
  });

  // ---- 17. ndarray/fft (the plan-based complex128 transform) ----
  {
    const FFT_SIZES = [
      { n: 64, reps: 2000 },
      { n: 1024, reps: 200 },
      { n: 4096, reps: 60 },
      { n: 16384, reps: 15 },
    ];
    families.push({
      id: "ndarray-fft",
      package: "@rho-libs/ndarray",
      module: "ndarray/fft",
      title: "the plan-based radix-2 complex128 transform in place (the JS twin is the iterative Cooley-Tukey reference; the row rides the tolerance, not bit identity)",
      dtype: "complex128",
      rows: FFT_SIZES.map(({ n, reps }) => ({
        id: `transformC128-${n}`,
        ty: "complex128",
        opClass: "fft",
        accelerated: true,
        memoryBound: false,
        sizes: [n],
        reps: () => reps,
        rho: (cells, seeds) => ({
          pre: [
            `    let plan = match fft.planC128(n, false) { Ok(p) => p, Err(_) => return 1 };`,
            `    let mut data: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });`,
          ],
          body: [`      fillC128Lcg(data, n, ${seeds.a});`, `      fft.transformC128(plan, data).unwrapOr(());`, `      acc += data[0].re;`],
          cell: `data[n - 1].re`,
          imports: [`import "ndarray/fft";`],
          helpers: [],
          customLines: FILL_C128_LCG,
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (cells, seeds) => {
          const re = new Float64Array(cells);
          const im = new Float64Array(cells);
          const tw = makeFftTwiddles(cells);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              fillC128Split(re, im, cells, seeds.a);
              fftPass(re, im, tw);
              acc += re[0];
            }
            return { ck: acc, cnt: 0, cell: re[cells - 1] };
          };
          return { state: { re, im }, z: null, run };
        },
      })),
    });
  }

  // ---- 18. ndarray/linalggeneric (the f64 factorizations) ----
  {
    const LIN_SIZES = [
      { m: 64, cells: 64 * 64, reps: 30 },
      { m: 128, cells: 128 * 128, reps: 6 },
    ];
    const linRow = (id, kind) =>
      row({
        id, ty: "f64", opClass: "linalg", accelerated: true, memoryBound: false,
        sizes: LIN_SIZES.map((s) => s.cells),
        reps: (cells) => LIN_SIZES.find((s) => s.cells === cells).reps,
        rho: (cells, seeds) => {
          const s = LIN_SIZES.find((sh) => sh.cells === cells);
          const callLines = kind === "lu"
            ? [
              `      match linalggeneric.lu(ma) { Ok(f) => match linalggeneric.luSolve(f, bb) { Ok(x) => { acc += array.getOr1(x, m - 1, 0.0); }, Err(_) => return 1 }, Err(_) => return 1 };`,
            ]
            : [
              `      match linalggeneric.cholesky(ma, linalggeneric.Uplo.Lower) { Ok(f) => match linalggeneric.choSolve(f, bb) { Ok(x) => { acc += array.getOr1(x, m - 1, 0.0); }, Err(_) => return 1 }, Err(_) => return 1 };`,
            ];
          return {
            pre: [
              `    let m = ${s.m};`,
              `    let shp: Array[i32] = [m, m];`,
              `    let shp2: Array[i32] = [m, 1];`,
              `    let ma = match array.from[f64](spdData(m, ${seeds.a}), shp) { Ok(x) => x, Err(_) => return 1 };`,
              `    let mut bv: Array[f64] = Array.new(m, 0.0);`,
              `    fillLcgF64(bv, m, ${seeds.b});`,
              `    let bb = match array.from[f64](bv, shp2) { Ok(x) => x, Err(_) => return 1 };`,
            ],
            body: callLines,
            cell: `0.0`,
            imports: [`import "ndarray/array";`, `import "ndarray/numeric";`, `import "ndarray/linalggeneric";`],
            helpers: ["fillLcgF64"],
            customLines: SPD_DATA_LINES,
            accTy: "f64",
            accZero: "0.0",
          };
        },
        js: (cells, seeds) => {
          const s = LIN_SIZES.find((sh) => sh.cells === cells);
          const sp = makeSpd(s.m, seeds.a);
          applyPlan(sp.b, s.m, seeds.b, "lcg");
          const run = kind === "lu" ? twinLu(s.m) : twinChol(s.m);
          // The print cannot reach the match-bound solution, so the rho
          // cell reads 0.0; the twin aligns and the value law rides the
          // checksum (both sides sum the solution's last cell) under
          // the family's tolerance.
          return { state: { a: sp.a, b: sp.b }, z: null, run: (reps) => { const res = run({ a: sp.a, b: sp.b }, null, reps); return { ck: res.ck, cnt: res.cnt, cell: 0 }; } };
        },
      });
    families.push({
      id: "ndarray-linalggeneric-f64",
      package: "@rho-libs/ndarray",
      module: "ndarray/linalggeneric",
      title: "the dense f64 factorizations and their solves: LU with partial pivoting and the Cholesky L·Lᵀ (the JS twins are the reference algorithms; the rows ride the tolerance)",
      dtype: "f64",
      rows: [linRow("lu-solve-64", "lu"), linRow("lu-solve-128", "lu"), linRow("cholesky-solve-64", "chol"), linRow("cholesky-solve-128", "chol")],
    });
  }

  // ---- 19. ndarray/numeric (the generic sort) ----
  families.push({
    id: "ndarray-sort-f64",
    package: "@rho-libs/ndarray",
    module: "ndarray/numeric",
    title: "the generic ndarray sort over the f64 row (values are order-independent, so the JS typed sort is the exact twin)",
    dtype: "f64",
    rows: [64, 1000, 4096].map((n) => ({
      id: `sort-${n}`,
      ty: "f64",
      opClass: "sort",
      accelerated: false,
      memoryBound: false,
      allocating: true,
      sizes: [n],
      reps: () => repsFor(n),
      rho: (cells, seeds) => ({
        pre: [
          `    let shp: Array[i32] = [n];`,
          `    let mut da: Array[f64] = Array.new(n, 0.0);`,
          `    fillLcgF64(da, n, ${seeds.a});`,
          `    let na = match array.from[f64](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
        ],
        body: [
          `      match numeric.sort(na) {`,
          `        Ok(s) => {`,
          `          match array.cellsOf(s) {`,
          `            Ok(cs) => { acc += cs[0]; cellv = cs[n - 1]; },`,
          `            Err(_) => return 1,`,
          `          }`,
          `        },`,
          `        Err(_) => return 1,`,
          `      }`,
        ],
        cell: `cellv`,
        imports: [`import "ndarray/array";`, `import "ndarray/numeric";`],
        helpers: ["fillLcgF64"],
        customLines: [`fn mainCellv() -> f64 {`, `  0.0`, `}`, ``].slice(0, 0),
        prelude: [`  let mut cellv: f64 = 0.0;`],
        accTy: "f64",
        accZero: "0.0",
      }),
      js: (cells, seeds) => {
        const pair = makeF64Pair(cells, seeds.a, seeds.a);
        const run = twinSort(false);
        return { state: { a: pair.a }, z: null, run: (reps) => run({ a: pair.a }, null, reps) };
      },
    })),
  });

  // ---- the attribution probes (NOT contract rows) ----
  //
  // The compiler-side taxes the census law names (the numeric surface
  // record's section 18 gap rule: field paths, per-call trait dispatch,
  // parameter-bound loops' bounds checks, the integer division walk),
  // spelled as in-driver loops
  // and measured in the same rounds as the census: each probe's
  // per-cell cost against the local-binding loop's is the evidence a
  // slow parity row is tagged with. Probe rows carry no promise and
  // never enter the contract table; the contract generator reads them
  // only to file gaps.
  const PROBE_SIZES = [8, 64, 1000, 4096];
  const probeMac = (id, callExpr, extraPre = [], imports = [], kind = "mac") =>
    row({
      id, ty: "f64", opClass: "probe", probe: true, accelerated: false, memoryBound: false,
      sizes: PROBE_SIZES,
      rho: (n, seeds) => ({
        pre: [
          `    let mut a: Array[f64] = Array.new(n, 0.0);`,
          `    let mut b: Array[f64] = Array.new(n, 0.0);`,
          `    let mut z: Array[f64] = Array.new(n, 0.0);`,
          `    fillLcgF64(a, n, ${seeds.a});`,
          `    fillLcgF64(b, n, ${seeds.b});`,
          ...extraPre,
        ],
        body: [`      acc += ${callExpr};`],
        cell: `0.0`,
        imports,
        helpers: ["fillLcgF64"],
        customLines: MAC_LEN_FN,
        accTy: "f64",
        accZero: "0.0",
      }),
      js: (n, seeds) => {
        const pair = makeF64Pair(n, seeds.a, seeds.b);
        const z = new Float64Array(n);
        if (kind === "sum") {
          // The read probes sum the row and answer the sum into the
          // checksum (the rho print reads the constant cell), so the
          // twin walks the same loop in the same order.
          const run = (reps) => {
            const a = pair.a;
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              let s = 0;
              for (let i = 0; i < a.length; i++) s += a[i];
              acc += s;
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: { a: pair.a }, z: null, run };
        }
        const run = twinBinInto((x, y) => x * 1.5 + y, false);
        // The probe fns answer z[0] into the checksum and the rho print
        // reads the constant cell; the twin aligns its cell to 0 while
        // the checksum law (both sides sum z[0] per pass) stays.
        return { state: pair, z, run: (reps) => { const res = run(pair, z, reps); return { ck: res.ck, cnt: res.cnt, cell: 0 }; } };
      },
    });
  const MAC_LEN_FN = [
    `fn macLen(a: Array[f64], b: Array[f64], mut z: Array[f64]) -> f64 {`,
    `  let n = a.len();`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    z[i] = a[i] * 1.5 + b[i];`,
    `    i += 1;`,
    `  }`,
    `  z[0]`,
    `}`,
    ``,
    `fn macParam(a: Array[f64], b: Array[f64], mut z: Array[f64], n: i32) -> f64 {`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    z[i] = a[i] * 1.5 + b[i];`,
    `    i += 1;`,
    `  }`,
    `  z[0]`,
    `}`,
    ``,
    `struct FieldTrio {`,
    `  d: Array[f64],`,
    `  e: Array[f64],`,
    `  z: Array[f64],`,
    `}`,
    ``,
    `fn fieldMac(mut st: FieldTrio) -> f64 {`,
    `  let n = st.d.len();`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    st.z[i] = st.d[i] * 1.5 + st.e[i];`,
    `    i += 1;`,
    `  }`,
    `  st.z[0]`,
    `}`,
    ``,
    `fn fieldRead(st: FieldTrio) -> f64 {`,
    `  let n = st.d.len();`,
    `  let mut s = 0.0;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    s += st.d[i];`,
    `    i += 1;`,
    `  }`,
    `  s`,
    `}`,
    ``,
    `fn localRead(a: Array[f64]) -> f64 {`,
    `  let n = a.len();`,
    `  let mut s = 0.0;`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    s += a[i];`,
    `    i += 1;`,
    `  }`,
    `  s`,
    `}`,
    ``,
    `fn traitMac(a: Array[f64], b: Array[f64], mut z: Array[f64]) -> f64 {`,
    `  let n = a.len();`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    let v = tLoad[f64](a, i) * 1.5 + tLoad[f64](b, i);`,
    `    tStore[f64](z, i, v);`,
    `    i += 1;`,
    `  }`,
    `  z[0]`,
    `}`,
    ``,
    `fn divI32(a: Array[i32], d: Array[i32], mut z: Array[i32]) -> f64 {`,
    `  let n = a.len();`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    z[i] = a[i] / d[i];`,
    `    i += 1;`,
    `  }`,
    `  z[0] as f64`,
    `}`,
    ``,
    `fn addI32(a: Array[i32], b: Array[i32], mut z: Array[i32]) -> f64 {`,
    `  let n = a.len();`,
    `  let mut i = 0;`,
    `  while i < n {`,
    `    z[i] = a[i] + b[i];`,
    `    i += 1;`,
    `  }`,
    `  z[0] as f64`,
    `}`,
    ``,
    `fn tLoad[T: protocol.Cell](buf: Array[T.Store], i: i32) -> T {`,
    `  return T.load(buf, i);`,
    `}`,
    ``,
    `fn tStore[T: protocol.Cell](mut buf: Array[T.Store], i: i32, v: T) {`,
    `  T.store(buf, i, v);`,
    `}`,
    ``,
  ];
  families.push({
    id: "probes",
    package: "(harness)",
    module: "(in-driver loops)",
    title: "the compiler-side tax probes: the local-binding loop against the field-path, parameter-bound and per-call trait spellings, plus the i32 division walk",
    dtype: "f64/i32",
    probeFamily: true,
    rows: [
      probeMac("local-mac-len", `macLen(a, b, z)`),
      probeMac("local-mac-param", `macParam(a, b, z, n)`),
      probeMac("field-mac", `fieldMac(st)`, [`    let st = FieldTrio { d: a, e: b, z: z };`]),
      probeMac("field-read", `fieldRead(st)`, [`    let st = FieldTrio { d: a, e: b, z: z };`], [], "sum"),
      probeMac("local-read", `localRead(a)`, [], [], "sum"),
      probeMac("trait-mac", `traitMac(a, b, z)`, [], [`import "kernels/protocol";`]),
      {
        id: "div-i32",
        ty: "i32",
        opClass: "probe",
        probe: true,
        accelerated: false,
        memoryBound: false,
        sizes: PROBE_SIZES,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut d: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
            `    fillConstI32(d, n, 3);`,
          ],
          body: [`      acc += divI32(a, d, z);`],
          cell: `0.0`,
          imports: [],
          helpers: ["fillLcgI32", "fillConstI32"],
          customLines: MAC_LEN_FN,
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.a);
          for (let i = 0; i < n; i++) pair.b[i] = 3;
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (pair.a[i] / 3) | 0;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: pair, z, run };
        },
      },
      {
        id: "add-i32",
        ty: "i32",
        opClass: "probe",
        probe: true,
        accelerated: false,
        memoryBound: false,
        sizes: PROBE_SIZES,
        rho: (n, seeds) => ({
          pre: [
            `    let mut a: Array[i32] = Array.new(n, 0);`,
            `    let mut b: Array[i32] = Array.new(n, 0);`,
            `    let mut z: Array[i32] = Array.new(n, 0);`,
            `    fillLcgI32(a, n, ${seeds.a});`,
            `    fillLcgI32(b, n, ${seeds.b});`,
          ],
          body: [`      acc += addI32(a, b, z);`],
          cell: `0.0`,
          imports: [],
          helpers: ["fillLcgI32"],
          customLines: MAC_LEN_FN,
          accTy: "f64",
          accZero: "0.0",
        }),
        js: (n, seeds) => {
          const pair = makeI32Pair(n, seeds.a, seeds.b);
          const z = new Int32Array(n);
          const run = (reps) => {
            let acc = 0;
            for (let r = 0; r < reps; r++) {
              for (let i = 0; i < n; i++) z[i] = (pair.a[i] + pair.b[i]) | 0;
              acc += z[0];
            }
            return { ck: acc, cnt: 0, cell: 0 };
          };
          return { state: pair, z, run };
        },
      },
    ],
  });

  return families;
}

// --------------------------------------------------- shared rho helpers --

/** The byte LCG fill over a Bytes buffer (the bytes family's inputs). */
const FILL_BYTES_LCG = [
  `fn fillBytesLcg(mut b: Bytes, n: i32, seed: i32) {`,
  `  let mut state = seed;`,
  `  let mut i = 0;`,
  `  while i < n {`,
  `    state = state * 1664525 + 1013904223;`,
  `    raw.bytesSet(b, i, state >> 16 & 255);`,
  `    i += 1;`,
  `  }`,
  `}`,
  ``,
];

/** The complex128 LCG fill (two interleaved streams, re then im). */
const FILL_C128_LCG = [
  `fn fillC128Lcg(mut c: Array[complex.Complex128], n: i32, seed: i32) {`,
  `  let mut state = seed;`,
  `  let mut i = 0;`,
  `  while i < n {`,
  `    state = state * 1664525 + 1013904223;`,
  `    let re = ((state >> 8 & 65535) as f64) / 32768.0 - 1.0;`,
  `    state = state * 1664525 + 1013904223;`,
  `    let im = ((state >> 8 & 65535) as f64) / 32768.0 - 1.0;`,
  `    c[i] = complex.Complex128 { re: re, im: im };`,
  `    i += 1;`,
  `  }`,
  `}`,
  ``,
];

/** The fixed SPD matrix builder the linalg rows share (mirrored by
 * jsarms.makeSpd line for line). */
const SPD_DATA_LINES = [
  `fn spdData(m: i32, seed: i32) -> Array[f64] {`,
  `  let mut raw: Array[f64] = Array.new(m * m, 0.0);`,
  `  fillLcgF64(raw, m * m, seed);`,
  `  let mut out: Array[f64] = Array.new(m * m, 0.0);`,
  `  let mut i = 0;`,
  `  while i < m {`,
  `    let mut j = 0;`,
  `    while j < m {`,
  `      out[i * m + j] = (raw[i * m + j] + raw[j * m + i]) / 2.0;`,
  `      j += 1;`,
  `    }`,
  `    out[i * m + i] = out[i * m + i] + m as f64;`,
  `    i += 1;`,
  `  }`,
  `  out`,
  `}`,
  ``,
];

/** JS side of fillC128Lcg over one flat interleaved array. */
export function fillC128Js(flat, n, seed) {
  let state = seed | 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    flat[2 * i] = ((state >> 8) & 65535) / 32768.0 - 1.0;
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    flat[2 * i + 1] = ((state >> 8) & 65535) / 32768.0 - 1.0;
  }
  return flat;
}

/** JS side of fillC128Lcg over split re/im arrays (the FFT rows). */
export function fillC128Split(re, im, n, seed) {
  let state = seed | 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    re[i] = ((state >> 8) & 65535) / 32768.0 - 1.0;
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    im[i] = ((state >> 8) & 65535) / 32768.0 - 1.0;
  }
}

// --------------------------------------------------- ndarray row makers --

function denseFamily(ty, mod, ns, title) {
  return { id: `ndarray-numeric-${ty}`, package: "@rho-libs/ndarray", module: mod, title, dtype: ty };
}

function denseAlloc2(ty, mod, op, jsOp) {
  const fill = ty === "f32" ? "fillLcgF32" : "fillLcgF64";
  const f32 = ty === "f32";
  const ns = mod.split("/").pop();
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let shp: Array[i32] = [n];`,
        `    let mut da: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut db: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fill}(da, n, ${seeds.a});`,
        `    ${fill}(db, n, ${seeds.b});`,
        `    let na = match array.from[${ty}](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
        `    let nb = match array.from[${ty}](db, shp) { Ok(x) => x, Err(_) => return 1 };`,
        `    let zero: ${ty} = 0.0;`,
      ],
      body: [`      let c = match ${ns}.${op}(na, nb) { Ok(m) => m, Err(_) => return 1 };`, `      acc += array.getOr1(c, n - 1, zero);`],
      cell: `0.0`,
      imports: [`import "${mod}";`, `import "ndarray/array";`],
      helpers: [fill],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const pair = f32 ? makeF32Pair(n, seeds.a, seeds.b) : makeF64Pair(n, seeds.a, seeds.b);
      const run = twinBinAlloc(jsOp, f32);
      // The allocating driver's print cannot reach the match-bound
      // fresh array, so its cell reads the constant 0.0; the twin
      // aligns and the value law rides the checksum, which sums the
      // same last element per pass on both sides.
      return { state: pair, z: null, run: (reps) => { const res = run(pair, null, reps); return { ck: res.ck, cnt: res.cnt, cell: 0 }; } };
    },
  };
}

function denseInto2(ty, mod, op, jsOp) {
  const fill = ty === "f32" ? "fillLcgF32" : "fillLcgF64";
  const f32 = ty === "f32";
  const ns = mod.split("/").pop();
  return {
    rho: (n, seeds) => ({
      pre: [
        `    let shp: Array[i32] = [n];`,
        `    let mut da: Array[${ty}] = Array.new(n, 0.0);`,
        `    let mut db: Array[${ty}] = Array.new(n, 0.0);`,
        `    ${fill}(da, n, ${seeds.a});`,
        `    ${fill}(db, n, ${seeds.b});`,
        `    let na = match array.from[${ty}](da, shp) { Ok(x) => x, Err(_) => return 1 };`,
        `    let nb = match array.from[${ty}](db, shp) { Ok(x) => x, Err(_) => return 1 };`,
        `    let z = match array.zeros[${ty}](shp) { Ok(x) => x, Err(_) => return 1 };`,
        `    let zero: ${ty} = 0.0;`,
      ],
      body: [`      ${ns}.${op}(z, na, nb).unwrapOr(());`, `      acc += array.getOr1(z, 0, zero);`],
      cell: `array.getOr1(z, n - 1, zero)`,
      imports: [`import "${mod}";`, `import "ndarray/array";`],
      helpers: [fill],
      accTy: ty,
      accZero: "0.0",
    }),
    js: (n, seeds) => {
      const pair = f32 ? makeF32Pair(n, seeds.a, seeds.b) : makeF64Pair(n, seeds.a, seeds.b);
      const z = f32 ? new Float32Array(n) : new Float64Array(n);
      const run = twinBinInto(jsOp, f32);
      return { state: pair, z, run: (reps) => run(pair, z, reps) };
    },
  };
}

function denseMatmulRho(ty, mod, m, k, n2, reps, seeds) {
  const fill = ty === "f32" ? "fillLcgF32" : "fillLcgF64";
  const ns = mod.split("/").pop();
  return {
    pre: [
      `    let m = ${m};`,
      `    let kk = ${k};`,
      `    let nn = ${n2};`,
      `    let shpA: Array[i32] = [m, kk];`,
      `    let shpB: Array[i32] = [kk, nn];`,
      `    let mut da: Array[${ty}] = Array.new(m * kk, 0.0);`,
      `    let mut db: Array[${ty}] = Array.new(kk * nn, 0.0);`,
      `    ${fill}(da, m * kk, ${seeds.a});`,
      `    ${fill}(db, kk * nn, ${seeds.b});`,
      `    let na = match array.from[${ty}](da, shpA) { Ok(x) => x, Err(_) => return 1 };`,
      `    let nb = match array.from[${ty}](db, shpB) { Ok(x) => x, Err(_) => return 1 };`,
      `    let zero: ${ty} = 0.0;`,
    ],
    body: [`      let c = match ${ns}.matmul(na, nb) { Ok(x) => x, Err(_) => return 1 };`, `      acc += array.getOr1(c, 0, zero);`],
    cell: `0.0`,
    imports: [`import "${mod}";`, `import "ndarray/array";`],
    helpers: [fill],
    accTy: ty,
    accZero: "0.0",
  };
}

function denseMatmulJs(ty, m, k, n2, seeds) {
  const f32 = ty === "f32";
  const mk = f32 ? makeF32Pair : makeF64Pair;
  const pair = mk(m * k, seeds.a, seeds.b);
  // The rho body sums the fresh product's first cell and the print
  // cannot reach it (match-bound in the body), so the twin is the
  // plain reference triple loop over the same cell and answers the
  // constant cell (the kernels' gemm family keeps twinGemm's own
  // last-element convention, which its rho bodies match).
  const run = (reps) => {
    const a = pair.a;
    const b = pair.b;
    let acc = f32 ? 0.0 : 0.0;
    for (let r = 0; r < reps; r++) {
      const out = f32 ? new Float32Array(m * n2) : new Float64Array(m * n2);
      for (let i = 0; i < m; i++) {
        for (let t = 0; t < k; t++) {
          const av = a[i * k + t];
          for (let j = 0; j < n2; j++) {
            const p = f32 ? fr(out[i * n2 + j] + fr(av * b[t * n2 + j])) : out[i * n2 + j] + av * b[t * n2 + j];
            out[i * n2 + j] = p;
          }
        }
      }
      if (f32) acc = fr(acc + fr(out[0]));
      else acc += out[0];
    }
    return { ck: acc, cnt: 0, cell: 0 };
  };
  return { state: pair, z: null, run };
}

/** The f32 2-D convolution row maker over kernels/convolve (valid with
 * no padding; same through conv2dSameInto's internal pads). */
function conv2dRow(id, inR, inC, kR, kC, reps, same) {
  const outR = same ? inR : inR - kR + 1;
  const outC = same ? inC : inC - kC + 1;
  const call = same ? "conv2dSameInto" : "conv2dValidInto";
  return {
    id, ty: "f32", opClass: "convolution", accelerated: true, memoryBound: false,
    sizes: [inR * inC],
    reps: () => reps,
    rho: (cells, seeds) => ({
      pre: [
        `    let iR = ${inR};`,
        `    let iC = ${inC};`,
        `    let kR = ${kR};`,
        `    let kC = ${kC};`,
        `    let mut inp: Array[f32] = Array.new(iR * iC, 0.0);`,
        `    let mut ker: Array[f32] = Array.new(kR * kC, 0.0);`,
        `    let mut o: Array[f32] = Array.new(${outR} * ${outC}, 0.0);`,
        `    fillLcgF32(inp, iR * iC, ${seeds.a});`,
        `    fillLcgF32(ker, kR * kC, ${seeds.b});`,
        `    let isl = inp[0..iR * iC];`,
        `    let ksl = ker[0..kR * kC];`,
        `    let osl = o[0..${outR} * ${outC}];`,
      ],
      body: [`      convolve.${call}[f32](osl, isl, ksl, iR, iC, kR, kC).unwrapOr(());`, `      acc += o[0];`],
      cell: `o[${outR} * ${outC} - 1]`,
      imports: [`import "kernels/convolve";`],
      helpers: ["fillLcgF32"],
      accTy: "f32",
      accZero: "0.0",
    }),
    js: (cells, seeds) => {
      const inp = new Float32Array(inR * inC);
      const ker = new Float32Array(kR * kC);
      applyPlan(inp, inR * inC, seeds.a, "lcg");
      applyPlan(ker, kR * kC, seeds.b, "lcg");
      const run = same ? twinConv2dSame(inR, inC, kR, kC) : twinConv2d(inR, inC, kR, kC);
      return { state: { a: inp, b: ker }, z: null, run: (reps) => run({ a: inp, b: ker }, null, reps) };
    },
  };
}

// ------------------------------------------------------------ quant JS --

/** Round-to-nearest-even over an f32 value (the qCode law). */
export function rneF32Js(x) {
  const f = Math.fround(x);
  const fl = Math.floor(f);
  const diff = f - fl;
  if (diff > 0.5) return fl + 1;
  if (diff < 0.5) return fl;
  return fl % 2 === 0 ? fl : fl + 1;
}

/** The clamped integer code of a scaled value (the qCode law). */
export function qCodeJs(r, lo, hi) {
  if (r !== r) return lo;
  if (r < lo) return lo;
  if (r > hi) return hi;
  return r;
}

export { denseFamily as _denseFamily };

