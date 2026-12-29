/**
 * The operation table, threads-path part: the range-parallel arms' rows,
 * section 20 of the design record (spec/internals/numeric-surface.md) —
 * the elementwise arm, the reduction arm and the matmul arms over the
 * shared arena. The ARMS land with the threads lane; until then these
 * rows carry their shape (`pendingArms`) and no floors, and the census
 * run states their absence as a named skip instead of measuring nothing:
 *
 *   - a pending row carries NO driver and NO promise floor, so it is
 *     never a promise row and never judged,
 *   - `numerics-run.mjs` records the row with its pending marker and an
 *     empty sizes block, the contract carries it as verdict
 *     "unmeasured", and the gate's verdict mode names it,
 *   - the measuring harness is `lab/threads-arms/` today (its record is
 *     `lab/results/threads-arms.json`): the shared-memory legs need the
 *     threads build and two workers against one WebAssembly.Memory, an
 *     instantiation shape the census harness's in-process V8 arm and the
 *     clocked wasmtime arm do not carry.
 *
 * When the arms land, each row takes the serial / shared copy-free /
 * copying-pool triple the thresholds record pins (the copy-free arm over
 * the copying pool is the comparison section 20 holds; the copying
 * leg's fold order is its own stated checksum).
 */

import { defRow } from "./table-base.mjs";

const PENDING_NOTE =
  "the threads arms land with the threads lane; lab/threads-arms/ is the measuring harness (lab/results/threads-arms.json its record) — the row joins the measured set (serial / shared copy-free / copying pool per section 20) when the arms land";

function pendingThreadsRow({ module, op, dtype, note }) {
  return defRow({
    module,
    op,
    dtype,
    family: "threads",
    class: "Accelerated",
    bound: null,
    floors: [],
    pendingArms: PENDING_NOTE,
    ...(note !== undefined ? { note } : {}),
  });
}

// The elementwise arm (section 20: 131072 cells): the shared axpy over
// the arena span, the ndarray numeric face's own spelling.
pendingThreadsRow({
  module: "ndarray/numeric",
  op: "axpyShared",
  dtype: "f32",
  note: "the elementwise arm's shared-memory axpy (numeric.axpyShared*; axpySharedThreshold is the threshold query, never a timed operation)",
});

// The reduction arm (section 20: 98304 cells): the shared blocked-order
// sum — the worker/fold split and the pooled copy-free driver.
pendingThreadsRow({
  module: "kernels/reduce",
  op: "sumSharedWorker",
  dtype: "f64",
  note: "the reduction arm's serial-path leg over the arena span (reduce.sumSharedWorker; sumSharedThreshold the threshold query, sumSharedFold the combine step the arms ride)",
});
pendingThreadsRow({
  module: "kernels/reduce",
  op: "sumSharedPooled",
  dtype: "f64",
  note: "the reduction arm's pooled copy-free leg — the workers compute per-block partials, the driver folds in block order (the blocked order's whole law)",
});

// The matmul arms (section 20: 2304 output cells — row 48 at the square
// shapes): the shared GEMM per width and the row-split variants.
pendingThreadsRow({
  module: "kernels/gemm",
  op: "matmulSharedF64",
  dtype: "f64",
  note: "the matmul arm's f64 shared GEMM (matmulSharedRowsF64 is the row-split variant beside it; matmulSharedThreshold the threshold query)",
});
pendingThreadsRow({
  module: "kernels/gemm",
  op: "matmulSharedF32",
  dtype: "f32",
  note: "the matmul arm's f32 shared GEMM (matmulSharedRowsF32 is the row-split variant beside it)",
});

export {};
