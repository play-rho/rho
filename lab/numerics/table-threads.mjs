/**
 * The operation table, threads-path part: the range-parallel arms' rows,
 * section 20 of the design record (spec/internals/numeric-surface.md) —
 * the elementwise arm, the reduction arm and the matmul arms over the
 * shared arena. The ARMS are landed (the pooled drivers and their worker
 * faces in @rho-libs/kernels and @rho-libs/ndarray), and the census leg
 * (`threads-leg.mjs`) measures each family's serial / shared copy-free /
 * copying-pool triple at section 20's shapes: one threads module per
 * family (the mode-cell shape), instantiated in-process against one
 * shared `WebAssembly.Memory` with two worker threads, the arms riding
 * the same interleaved calibrated rounds at one rep count.
 *
 * A row carries NO promise floor: the design record holds the
 * range-parallel arms to the wired thresholds and the bit-for-bit
 * equality law (section 20), not to floor 2's SIMD-off speedup — no
 * SIMD-off twin exists for a threads-build arm. The contract verdict
 * stays the honest "unmeasured" (an empty floors block is never a
 * promise verdict) and the triple's readings ride the row's sizes
 * block. The wasmtime leg cannot carry the tier at all (a plain
 * wasmtime refuses a shared memory at instantiate — the engine matrix's
 * threads row), so the rows' readings are V8-row facts.
 *
 * The rows carry `pendingTake`: measured-ready rows the committed census
 * record predates — the final matrix take carries them, and the surface
 * guard names the gap until then instead of reading staleness (the same
 * marker class the reduction family rides).
 *
 * The copying leg's fold order is its own stated checksum: the copying
 * elementwise and matmul maps are association-free and print the shared
 * arms' ONE checksum, but the reduction's copying leg folds per-worker
 * partials in worker order — the association the blocked order refuses —
 * so that leg's checksum is named as its own (`copyingChecksum: "own"`),
 * never compared against the others. The per-pass refill discipline (the
 * cmath lesson) rides the accumulating arms, so every checksum answers
 * one integer at any rep count.
 */

import { defRow, F32, F64 } from "./table-base.mjs";

const PENDING_TAKE =
  "the census leg's wiring (lab/numerics/threads-leg.mjs) landed with the threads lane; the committed record predates the rows' measured form — the final matrix take carries them";

function threadsRow({ module, op, dtype, workload, shape, thresholdCells, thresholdQuery, copyingChecksum, note }) {
  return defRow({
    module,
    op,
    dtype,
    family: "threads",
    class: "Accelerated",
    bound: null,
    floors: [],
    pendingTake: PENDING_TAKE,
    threadsArms: {
      workload,
      dtype,
      shape,
      workers: 2,
      thresholdCells,
      thresholdQuery,
      ...(copyingChecksum !== undefined ? { copyingChecksum } : {}),
    },
    ...(note !== undefined ? { note } : {}),
  });
}

// The elementwise arm (section 20: 131072 cells): the shared axpy over
// the arena span, the ndarray numeric face's own spelling — serial
// (numeric.axpyShared), pooled copy-free (numeric.axpySharedPooled at
// two workers; the census shape sits at the arm's wired threshold, so
// the driver publishes), and the copying pool (std/parallel's
// copy-in / map / copy-out over heap arrays).
threadsRow({
  module: "ndarray/numeric",
  op: "axpyShared",
  dtype: F32,
  workload: "axpy",
  shape: { n: 131072 },
  thresholdCells: 131072,
  thresholdQuery: "ndarray/numeric.axpySharedThreshold",
  note: "the elementwise arm's serial / copy-free / copying triple (axpySharedThreshold is the threshold query, never a timed operation; the accumulating output refills every pass, so the checksum is rep-independent)",
});

// The reduction arm (section 20: 98304 cells): the shared blocked-order
// sum — the family's triple is measured ONCE (one process, one round
// set) and recorded on both rows. sumSharedWorker names the serial-path
// leg (the driver's below-threshold spelling: the worker face over one
// worker's worth of blocks + the fold); sumSharedPooled names the pooled
// copy-free leg (the workers compute per-block partials, the driver
// folds in block order — the blocked order's whole law). The copying
// leg's per-worker fold order is its own stated checksum.
threadsRow({
  module: "kernels/reduce",
  op: "sumSharedWorker",
  dtype: F64,
  workload: "sum",
  shape: { n: 98304 },
  thresholdCells: 98304,
  thresholdQuery: "kernels/reduce.sumSharedThreshold",
  copyingChecksum: "own",
  note: "the reduction arm's serial-path leg over the arena span (sumSharedThreshold the threshold query, sumSharedFold the combine step the arms ride); the family's triple measured once and recorded on both rows",
});
threadsRow({
  module: "kernels/reduce",
  op: "sumSharedPooled",
  dtype: F64,
  workload: "sum",
  shape: { n: 98304 },
  thresholdCells: 98304,
  thresholdQuery: "kernels/reduce.sumSharedThreshold",
  copyingChecksum: "own",
  note: "the reduction arm's pooled copy-free leg — the workers compute per-block partials, the driver folds in block order (the blocked order's whole law); the family's triple measured once and recorded on both rows",
});

// The matmul arms (section 20: 2304 output cells — row 48 at the square
// shapes, k = 64): the shared GEMM per width, each width its own
// measured config.
threadsRow({
  module: "kernels/gemm",
  op: "matmulSharedF64",
  dtype: F64,
  workload: "gemm",
  shape: { m: 48, k: 64, n: 48 },
  thresholdCells: 2304,
  thresholdQuery: "kernels/gemm.matmulSharedThreshold",
  note: "the matmul arm's f64 shared GEMM (matmulSharedRowsF64 is the row-split variant beside it; matmulSharedThreshold the threshold query)",
});
threadsRow({
  module: "kernels/gemm",
  op: "matmulSharedF32",
  dtype: F32,
  workload: "gemm",
  shape: { m: 48, k: 64, n: 48 },
  thresholdCells: 2304,
  thresholdQuery: "kernels/gemm.matmulSharedThreshold",
  note: "the matmul arm's f32 shared GEMM (matmulSharedRowsF32 is the row-split variant beside it)",
});

export {};
