/**
 * The operation table, part 4 of 4: the kernels/reduce unit's rows — the
 * generic reductions over `Slice[T.Store]` in the fixed blocked order
 * (blocks of 8192, the per-lane scalar schedule, the pairwise lane
 * closing; spec/internals/numeric-surface.md section 19's law). Every op
 * of the unit is class Scalar with a stated reason (the blocked
 * fixed-order schedule keeps one scalar accumulator per lane slot so the
 * scalar and the SIMD builds share one answer), so these are parity rows:
 * the promise floor is the `features=[]` arm against the JS TypedArray
 * twin of the SAME blocked schedule, fround at every f32 rounding step.
 *
 * The exactness law carries the order here: `sum` and `sumSequential`
 * answer DIFFERENT checksums by construction — the blocked lane schedule
 * reassociates the walk — and each row's arms agree byte-identically
 * because the JS twin spells the source's own schedule slot for slot
 * (the unit source is the order's definition; the twin is its
 * transcription, nothing more).
 */

import { performance } from "node:perf_hooks";
import {
  ROWS,
  defRow,
  F64,
  F32,
  ckF32,
  ckF64,
  ckI32,
  bitsSumF64,
  bitsSumF32,
  fr,
} from "./table-base.mjs";

const A_VAL = { [F64]: 1.25, [F32]: 1.25 };
const B_VAL = { [F64]: 0.5, [F32]: 0.5 };

// The blocked schedule's constants, as the source spells them.
const BLOCK = 8192;
const LANES = { [F32]: 4, [F64]: 2 };

/** The blocked-order walk, spelled in rho for the plain twin (the
 * in-driver twin of the same work). `op` is "sum" | "dot" | "norm2" —
 * the schedules differ only in what each lane slot accumulates (cells,
 * products, squares), exactly as the unit's sources spell them.
 * `target` names the accumulator the block close adds onto (the
 * checksum's `s` for the sum rows; a local `total` the caller divides or
 * roots for mean/norm2). */
function blockedWalk(op, ty, target) {
  const lanes = LANES[ty];
  const cell =
    op === "sum" ? (i) => `a[${i}]`
    : op === "dot" ? (i) => `a[${i}] * b[${i}]`
    : (i) => `a[${i}] * a[${i}]`;
  const lines = [];
  if (target === "s") {
    // The pass assigns, never accumulates across passes (the library
    // call's shape): reset the checksum's scalar at every pass start.
    lines.push(`s = 0.0;`);
  }
  lines.push(
    "let mut bs = 0;",
    `let blk = ${BLOCK};`,
    "while bs < n {",
    "  let mut be = bs + blk;",
    "  if be > n {",
    "    be = n;",
    "  }",
    `  let mut a0: ${ty} = 0.0;`,
    `  let mut a1: ${ty} = 0.0;`,
    `  let mut a2: ${ty} = 0.0;`,
    `  let mut a3: ${ty} = 0.0;`,
    "  let mut i = bs;",
    `  while i + ${lanes} <= be {`,
    `    a0 = a0 + ${cell("i")};`,
    ...(lanes >= 2 ? [`    a1 = a1 + ${cell("i + 1")};`] : []),
    ...(lanes === 4 ? [`    a2 = a2 + ${cell("i + 2")};`, `    a3 = a3 + ${cell("i + 3")};`] : []),
    `    i += ${lanes};`,
    "  }",
    "  let r = be - i;",
    "  let mut k = 0;",
    "  while k < r {",
    `    let w = ${cell("i + k")};`,
    "    if k == 0 {",
    "      a0 = a0 + w;",
    "    } else if k == 1 {",
    "      a1 = a1 + w;",
    "    } else {",
    "      a2 = a2 + w;",
    "    }",
    "    k += 1;",
    "  }",
    lanes === 4 ? `  ${target} = ${target} + (a0 + a1 + (a2 + a3));` : `  ${target} = ${target} + (a0 + a1);`,
    "  bs = be;",
    "}",
  );
  return lines;
}

/** The blocked-order JS twin: the same schedule, fround at every f32
 * rounding step (a plain f64 walk for the f64 rows). */
function blockedJs(op, ty) {
  const lanes = LANES[ty];
  const frnd = ty === F32 ? fr : (v) => v;
  const load =
    op === "sum" ? (x, y, i) => x[i]
    : op === "dot" ? (x, y, i) => x[i] * y[i]
    : (x, y, i) => x[i] * x[i];
  return (a, b) => {
    const n = a.length;
    let total = 0;
    for (let bs = 0; bs < n; bs += BLOCK) {
      const be = Math.min(bs + BLOCK, n);
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      let i = bs;
      for (; i + lanes <= be; i += lanes) {
        a0 = frnd(a0 + frnd(load(a, b, i)));
        if (lanes >= 2) a1 = frnd(a1 + frnd(load(a, b, i + 1)));
        if (lanes === 4) {
          a2 = frnd(a2 + frnd(load(a, b, i + 2)));
          a3 = frnd(a3 + frnd(load(a, b, i + 3)));
        }
      }
      const r = be - i;
      for (let k = 0; k < r; k++) {
        const w = frnd(load(a, b, i + k));
        if (k === 0) a0 = frnd(a0 + w);
        else if (k === 1) a1 = frnd(a1 + w);
        else a2 = frnd(a2 + w);
      }
      const block = lanes === 4 ? frnd(frnd(a0 + a1) + frnd(a2 + a3)) : frnd(a0 + a1);
      total = frnd(total + block);
    }
    return total;
  };
}

/** The reduction row: per pass a scalar answer assigned to `s` (the
 * checksum is the scalar's own pattern, reps-independent), the library
 * call spelling `reduce.<op>[<ty>](...)` over the array's borrowing
 * slice (one root slice before the rep loop — the slice scope law's
 * one-root rule; the slice is a view, reusing it across passes moves
 * nothing), and the plain twin spelling the same walk inline. */
function reduceRow({ ty, op, withB, resultTy = "f", jsPass, plainPass, smalls, note, reason, extraImports }) {
  const isI32 = resultTy === "i32";
  const scalarDecl = isI32 ? "let mut s: i32 = 0;" : `let mut s: ${ty} = 0.0;`;
  const ckLine = isI32 ? ckI32("s") : ty === F64 ? ckF64("s") : ckF32("s");
  const callArgs = withB ? "asl, bsl" : "asl";
  const libAssign = `s = match reduce.${op}[${ty}](${callArgs}) { Ok(v) => v, Err(_) => return 1 };`;
  return defRow({
    module: "kernels/reduce",
    op,
    dtype: ty,
    family: "reduction",
    class: "Scalar",
    bound: null,
    floors: ["parity"],
    // The audit lane's marker: the row is measured-ready (piloted on
    // both engines, checksum law held) and the committed census record
    // predates it — the final matrix take carries it, and the drift
    // guard names the gap until then. Inert once the record carries the
    // row.
    pendingTake:
      "the 2026-12-30 audit lane added the reduction family; the committed census record predates it — the final matrix take carries it",
    smalls: smalls ?? false,
    ...(reason !== undefined ? { reason } : {}),
    ...(note !== undefined ? { note } : {}),
    driver: {
      imports: ['import "kernels/reduce";', ...(extraImports ?? [])],
      init: [
        "let n = ${n};",
        `let a: Array[${ty}] = Array.new(n, ${A_VAL[ty]});`,
        ...(withB ? [`let b: Array[${ty}] = Array.new(n, ${B_VAL[ty]});`] : []),
        "let asl = a[0..n];",
        ...(withB ? ["let bsl = b[0..n];"] : []),
        scalarDecl,
      ],
      libPass: () => [libAssign],
      plainPass: () => plainPass,
      sum: () => [ckLine],
    },
    jsRun: (cfg) => {
      const n = cfg.n;
      const Ctor = ty === F64 ? Float64Array : Float32Array;
      return (reps) => {
        const t0 = performance.now();
        const a = new Ctor(n).fill(A_VAL[ty]);
        const b = withB ? new Ctor(n).fill(B_VAL[ty]) : null;
        let s = isI32 ? 0 : 0;
        for (let r = 0; r < reps; r++) {
          s = jsPass(a, b, n);
        }
        const ms = performance.now() - t0;
        const ck = isI32
          ? BigInt.asIntN(64, BigInt(s)).toString()
          : ty === F64
            ? bitsSumF64(Float64Array.of(s))
            : bitsSumF32(Float32Array.of(s));
        return { ck, ms };
      };
    },
  });
}

// ======================================================== the rows =====

/** The blocked-order sum (f32, f64): section 19's law, the unit's own
 * schedule. `sumSequential` (spelled below) pins the order difference —
 * the two rows' checksums disagree by construction, which is the law
 * made observable. */
function blockedSumRow(ty) {
  return reduceRow({
    ty,
    op: "sum",
    withB: false,
    smalls: true,
    reason:
      "the blocked fixed-order lane schedule keeps one scalar accumulator per lane slot so the scalar and the SIMD builds share one answer; a lane-window accumulator cannot merge its lanes with the scalar tail slots without cross-family lane insertion",
    note: "the blocked order (blocks of 8192, the per-lane schedule, the pairwise closing) is the answer's definition — sumSequential pins the left-to-right spelling beside it",
    jsPass: (a, _b, _n) => blockedJs("sum", ty)(a, null),
    plainPass: blockedWalk("sum", ty, "s"),
  });
}

/** The strict left-to-right sum (the separately named sequential
 * spelling): the contract the blocked order exists beside. */
function sumSequentialRow(ty) {
  return reduceRow({
    ty,
    op: "sumSequential",
    withB: false,
    smalls: false,
    reason: "the left-to-right walk is the contract; one accumulator over the cells",
    note: "this row's checksum disagrees with sum's (the blocked lane schedule reassociates) — both rows' arms agree byte-identically inside themselves",
    jsPass: (a, _b, n) => {
      const frnd = ty === F32 ? fr : (v) => v;
      let acc = 0;
      for (let i = 0; i < n; i++) acc = frnd(acc + a[i]);
      return acc;
    },
    plainPass: [
      "let mut acc: f32 = 0.0;",
      "let mut i = 0;",
      "while i < n {",
      "  acc = acc + a[i];",
      "  i += 1;",
      "}",
      "s = acc;",
    ],
  });
}

/** The blocked-order dot over two equal-length windows (f32, f64). */
function blockedDotRow(ty) {
  return reduceRow({
    ty,
    op: "dot",
    withB: true,
    smalls: true,
    reason: "the blocked fixed-order lane schedule's scalar accumulators serve every build",
    note: "the lane schedule sums the widened products; the block results combine in index order",
    jsPass: (a, b) => blockedJs("dot", ty)(a, b),
    plainPass: blockedWalk("dot", ty, "s"),
  });
}

/** The mean: the blocked sum's schedule and one division in the row's
 * compute type (the count cast through the row's own law, as the source
 * spells it). */
function meanRow(ty) {
  return reduceRow({
    ty,
    op: "mean",
    withB: false,
    smalls: false,
    reason: "the mean rides the blocked sum's scalar schedule and one division",
    jsPass: (a, _b, n) => {
      const frnd = ty === F32 ? fr : (v) => v;
      return frnd(blockedJs("sum", ty)(a, null) / n);
    },
    plainPass: [
      "let mut total: f32 = 0.0;",
      ...blockedWalk("sum", ty, "total"),
      "s = total / (n as f64 as f32);",
    ],
  });
}

/** min/max: the NaN-propagating selection (the builtin rule the row's
 * helper dispatches); the fills are positive so the selection is exact. */
function selectionRow({ ty, op }) {
  const isMin = op === "min";
  return reduceRow({
    ty,
    op,
    withB: false,
    smalls: false,
    reason: "the selection dispatches the row's NaN and signed-zero rule through the scalar value helper",
    jsPass: (a) => {
      let best = a[0];
      for (let i = 1; i < a.length; i++) best = isMin ? Math.min(best, a[i]) : Math.max(best, a[i]);
      return best;
    },
    plainPass: [
      "s = a[0];",
      "let mut i = 1;",
      "while i < n {",
      "  if a[i] < s {",
      "    s = a[i];",
      "  }",
      "  i += 1;",
      "}",
    ],
  });
}

/** argmin/argmax: the flat index of the extreme cell — the lowest index
 * on a tie, the first NaN's index on a NaN row (section 19's laws). The
 * i32 answer rides the i32 checksum. */
function argScanRow({ ty, op }) {
  const greater = op === "argmax";
  return reduceRow({
    ty,
    op,
    withB: false,
    resultTy: "i32",
    smalls: false,
    reason: "the scan is one row-ordered compare per cell; the lowest-index tie rule is the strict comparison",
    jsPass: (a) => {
      let best = a[0];
      let idx = 0;
      for (let i = 1; i < a.length; i++) {
        if (greater ? a[i] > best : a[i] < best) {
          best = a[i];
          idx = i;
        }
      }
      return idx;
    },
    plainPass: [
      "let mut best: f32 = a[0];",
      "let mut idx = 0;",
      "let mut i = 1;",
      "while i < n {",
      greater ? "  if a[i] > best {" : "  if a[i] < best {",
      "    best = a[i];",
      "    idx = i;",
      "  }",
      "  i += 1;",
      "}",
      "s = idx;",
    ],
  });
}

/** norm2: the blocked dot schedule over the squares, the root in f64
 * (the source's math.sqrt over the widened total, cast back by the row's
 * own law). */
function norm2Row(ty) {
  return reduceRow({
    ty,
    op: "norm2",
    withB: false,
    extraImports: ['import "std/math";'],
    smalls: false,
    reason: "the blocked dot schedule's scalar lane accumulators serve every build",
    jsPass: (a, _b, _n) => {
      const frnd = ty === F32 ? fr : (v) => v;
      return frnd(Math.sqrt(blockedJs("norm2", ty)(a, null)));
    },
    plainPass: [
      "let mut total: f32 = 0.0;",
      ...blockedWalk("norm2", ty, "total"),
      "s = math.sqrt(total as f64) as f32;",
    ],
  });
}

// The rows land in one dtype batch: the blocked order is dtype-generic
// and the JS twin re-spells it per width, so both widths ride the same
// factories.
for (const ty of [F32, F64]) {
  blockedSumRow(ty);
  blockedDotRow(ty);
}
sumSequentialRow(F32);
meanRow(F32);
selectionRow({ ty: F32, op: "min" });
selectionRow({ ty: F32, op: "max" });
argScanRow({ ty: F32, op: "argmin" });
argScanRow({ ty: F32, op: "argmax" });
norm2Row(F32);

export { reduceRow };
