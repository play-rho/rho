/**
 * The census's threads-path leg: the range-parallel arms' rows
 * (table-threads.mjs) measured as the serial / shared copy-free /
 * copying-pool triple of spec/internals/numeric-surface.md section 20,
 * at the census's bulk shapes.
 *
 * ONE threads module per family carries all three arms (the mode-cell
 * shape lab/threads-arms proved): it is compiled under
 * `features: ["threads", "simd"]` with its own shared region and
 * instantiated in-process against ONE shared `WebAssembly.Memory` with
 * two `node:worker_threads` (the CLI pool's shape in miniature,
 * lab/threads-arms/hostview-worker.mjs the glue). The arms are the
 * landed public drivers and their worker faces:
 *
 *   - serial   — the arm's own serial spelling over the arena spans
 *                (`numeric.axpyShared`; the pooled drivers at one
 *                worker, whose below-threshold branch is the serial
 *                walk: `reduce.sumSharedPooled(.., 1, ..)`,
 *                `gemm.matmulShared*(.., 1, ..)`),
 *   - shared   — the pooled copy-free driver at two workers (at the
 *                census shapes the shapes sit at or above the wired
 *                thresholds, so the driver publishes and the workers
 *                run the arm's worker face — no copy anywhere),
 *   - copying  — std/parallel's copy-in / map / copy-out pool over
 *                heap arrays (the two passes the shared arm removes;
 *                the probe's committed shape).
 *
 * The arms ride the same interleaved calibrated rounds in that one
 * process, ONE rep count for all three (the census ratio form: the
 * ratios come from one process and one round set, never from
 * separately timed runs); a round whose calibration ratio passes the
 * 1.8 burst bar is named poisoned in the entry while its samples still
 * ride the min (a burst only ever inflates a wall — the census law).
 *
 * THE EXACTNESS LAW at this leg's own spelling: serial and pooled print
 * ONE checksum (the blocked fixed order bit for bit — section 19/20's
 * answer law), the copying elementwise and matmul maps are
 * association-free and print the same, and the copying FOLD's
 * per-worker order is that leg's own stated checksum (named in the row
 * as `copyingChecksum: "own"`, never compared against the others). The
 * per-pass refill discipline (the cmath lesson, lab/numerics/README.md)
 * rides the accumulating arms: the axpy output and the copying fold's
 * running total reset every pass, spelled identically on every arm, so
 * every checksum answers one integer at any rep count — and the leg
 * proves it by re-reading the checksums after the timed rounds at the
 * config's own rep count and holding them against the one-pass pilots.
 * The fill's authority is the JavaScript replica of the kernel's exact
 * association (transcribed from lab/threads-arms' proven replicas,
 * fround at every f32 step), held against the module's checksum cell
 * before anything is timed.
 *
 * The wasmtime leg cannot carry the tier at all: a plain wasmtime
 * refuses a shared memory at instantiate (docs/engine-matrix.md's
 * threads row), so the rows' readings are V8-row facts and the entry
 * names that ceiling instead of carrying an engine key.
 *
 * The threshold queries (`axpySharedThreshold`, `sumSharedThreshold`,
 * `matmulSharedThreshold`) stay the constant accessors beside the arms,
 * never timed operations; the entry records the arm's wired threshold
 * and the publication facts (the pooled driver answered its published
 * sequence, the serial spelling answered -1) so the reading names which
 * path rode.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";

import { CALIBRATION_BURST_FACTOR, ratioOf, rowId } from "./schema.mjs";
import { compileDriver, calibrationReading, compiler } from "./harness.mjs";
import { bitsSumF32, bitsSumF64, fr } from "./table-base.mjs";

/** The worker glue: the CLI pool's shape in miniature, proven by
 * lab/threads-arms and the threads proofs. */
const WORKER_URL = fileURLToPath(new URL("../threads-arms/hostview-worker.mjs", import.meta.url));

// The region layout every census workload spells (the lab harness's
// committed shape): the program's cells ride the coordination block's
// data area, the copying staging sits above them, the shared arena rides
// the tail. One layout keeps the host's cell reads uniform.
const DB_MODE = 0;
const DB_X = 8; // axpy x / sum x / gemm out's span base
const DB_Y = 12; // axpy y / sum partials / gemm a's span base
const DB_GEN = 16;
const DB_ARENA = 20;
const DB_VERDICT0 = 24; // two worker verdict cells (24, 28)
const DB_B = 32; // gemm b's span base
const DB_CHECK = 40; // the i64 checksum cell (8-aligned)
const DB_SETUP = 60;
const DB_SEQ = 64;
const DB_PUB = 68; // the last driver answer's sequence (-1 the serial path)
const DB_BRES = 76; // gemm copying staging pointers (76, 80, 84)
const DB_ABLK = 80;
const DB_OBLK = 84;
const STAGE0 = 1024;
const STAGE = 529408;
const GEMM_STAGE = 393216;
const REGION_BYTES = 16777216;
const ARENA_BYTES = 9437184;
const GEMM_ARENA_BYTES = 3932160;
const CAP = 65536;
const RB = 32; // the gemm copying leg's row-block width (the lab harness's)

const WORKERS = 2;

// ------------------------------------------------------------------
// The size key a threads entry carries (the shape's own entries, the
// census's stable order — numerics-run.mjs's rule, spelled here because
// the leg builds the entry).
// ------------------------------------------------------------------
function sizeKeyOf(shape) {
  return Object.entries(shape)
    .filter(([k]) => !["bulk", "leg", "tail", "nonsquare", "remainder"].includes(k))
    .map(([k, v]) => `${k}=${v}`)
    .join(",");
}

/** The threads configs' rep count: one count for all three arms of a
 * config (the ratio form), sized so a timed run lands in the few-ms
 * band the calibrated rounds resolve — the elementwise rule's number at
 * these shapes, one matmul-class constant for the gemm rows (the
 * wasmtime rep scale has no leg to serve here). */
function repsFor(spec) {
  if (spec.workload === "gemm") return 40;
  return Math.max(40, Math.min(20000, Math.round(1638400 / (spec.shape.n ?? 4096))));
}

// ------------------------------------------------------------------
// The workload modules. Each generator bakes the census shape in as
// constants (no size-function rewriting needed — the harness compiles
// one module per config) and spells the three arms over the mode cell,
// with the refill discipline identically on every arm.
// ------------------------------------------------------------------

const FILL = {
  x: 123456789,
  y: 765432109,
};

function axpySource(n) {
  return `// The census's threads-path module (lab/numerics/threads-leg.mjs generates
// and drives it): the ELEMENTWISE arm's three comparison arms over one
// module at the census's bulk shape (numeric-surface section 20's
// ${n}-cell shape) — mode 0 the arm's serial spelling (numeric.axpyShared
// over the arena spans), mode 1 the pooled copy-free driver
// (numeric.axpySharedPooled at ${WORKERS} workers: at the census shape the range
// sits at the arm's threshold, so the driver publishes and the workers run
// axpySharedWorker over their slices, no copy anywhere), mode 2 the COPYING
// POOL (std/parallel's copy-in / map / copy-out over heap arrays, the two
// passes the shared arm removes). The per-pass refill: y is refilled from
// its fill before every pass on every span arm and the copying arm refills
// its heap y before every pass — spelled identically on every arm, so the
// checksum answers one integer at any rep count. benchRun leaves the run's
// checksum in the region (db+${DB_CHECK}, an i64); serial, pooled and the
// copying map print ONE checksum.
import "kernels/shared";
import "kernels/vector";
import "ndarray/numeric";
import "ndarray/storage";
import "std/atomic";
import "std/parallel";

fn workers() -> i32 {
  ${WORKERS}
}

const N: i32 = ${n};

const K: f32 = 0.5;

const CAP: i32 = ${CAP};

const DB_MODE: i32 = ${DB_MODE};

const DB_X: i32 = ${DB_X};

const DB_Y: i32 = ${DB_Y};

const DB_GEN: i32 = ${DB_GEN};

const DB_ARENA: i32 = ${DB_ARENA};

const DB_VERDICT0: i32 = ${DB_VERDICT0};

const DB_CHECK: i32 = ${DB_CHECK};

const DB_SETUP: i32 = ${DB_SETUP};

const DB_SEQ: i32 = ${DB_SEQ};

const DB_PUB: i32 = ${DB_PUB};

const STAGE0: i32 = ${STAGE0};

const STAGE: i32 = ${STAGE};

const ARENA_BYTES: i32 = ${ARENA_BYTES};

#[cfg(threads)]
pub fn benchSetup(mode: i32) -> i32 {
  let n = N;
  let db = parallel.dataBase();
  if atomic.loadI32(db + DB_SETUP) == 0 {
    let arena = shared.arenaInit(db + STAGE, ARENA_BYTES);
    atomic.storeI32(db + DB_ARENA, db + STAGE);
    atomic.storeI32(db + DB_SETUP, 1);
  }
  let arena = shared.SharedArena { base: db + STAGE };
  arena.reset();
  let sx = allocSpan(arena, n * 4, "x");
  let sy = allocSpan(arena, n * 4, "y");
  spanFill(storage.spanBase(sx), n, ${FILL.x});
  spanFill(storage.spanBase(sy), n, ${FILL.y});
  atomic.storeI32(db + DB_MODE, mode);
  atomic.storeI32(db + DB_X, storage.spanBase(sx));
  atomic.storeI32(db + DB_Y, storage.spanBase(sy));
  atomic.storeI32(db + DB_GEN, storage.spanGeneration(sx));
  atomic.storeI32(db + DB_VERDICT0, 0);
  atomic.storeI32(db + DB_VERDICT0 + 4, 0);
  atomic.storeI32(db + DB_PUB, -1);
  return 0;
}

fn allocSpan(arena: shared.SharedArena, byteLen: i32, what: string) -> storage.NdSpan {
  let mut out = storage.makeShared(0, 0, 0, 0);
  match arena.alloc(byteLen) {
    Ok(s) => {
      out = storage.makeShared(shared.spanBase(s), shared.spanLen(s), shared.spanGeneration(s), shared.spanArena(s));
    },
    Err(e) => unreachable("the arena holds \${what}: \${vector.errMsg(e)}"),
  }
  return out;
}

fn heapFill(mut xs: Array[f32], count: i32, seed: i32) {
  let one: f32 = 1.0;
  let scale: f32 = one / 8388608.0;
  let half: f32 = one / 2.0;
  let mut state: i32 = seed;
  let mut i = 0;
  while i < count {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    xs[i] = u as f32 * scale - half;
    i += 1;
  }
}

fn spanFill(base: i32, count: i32, seed: i32) {
  let one: f32 = 1.0;
  let scale: f32 = one / 8388608.0;
  let half: f32 = one / 2.0;
  let mut state: i32 = seed;
  let mut i = 0;
  while i < count {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    shared.storeF32(base + i * 4, u as f32 * scale - half);
    i += 1;
  }
}

#[cfg(threads)]
pub fn benchRun(mode: i32, reps: i32) -> i32 {
  let n = N;
  let w = workers();
  let db = parallel.dataBase();
  let arenaBase = atomic.loadI32(db + DB_ARENA);
  let gen = atomic.loadI32(db + DB_GEN);
  let x = storage.makeShared(atomic.loadI32(db + DB_X), n * 4, gen, arenaBase);
  let y = storage.makeShared(atomic.loadI32(db + DB_Y), n * 4, gen, arenaBase);
  let yBase = atomic.loadI32(db + DB_Y);
  if mode == 1 {
    // THE POOLED COPY-FREE ARM: the public driver at the census shape —
    // it publishes (the range sits at the wired threshold), the workers
    // run axpySharedWorker over their slices, the driver parks in
    // waitChunk until the arrivals close the round.
    let mut r = 0;
    while r < reps {
      spanFill(yBase, n, ${FILL.y});
      let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
      match numeric.axpySharedPooled[f32](K, n, x, y, w, seq) {
        Ok(published) => {
          atomic.storeI32(db + DB_PUB, published);
          if published < 1 {
            unreachable("the pooled arm answered \${published} at the census shape — nothing published");
          }
        },
        Err(e) => unreachable("the pooled arm refused: \${storage.errText(e)}"),
      }
      r += 1;
    }
    let v0 = atomic.loadI32(db + DB_VERDICT0);
    let v1 = atomic.loadI32(db + DB_VERDICT0 + 4);
    if v0 != 0 || v1 != 0 {
      print("FAIL worker verdicts \${v0},\${v1}");
      return 1;
    }
  } else if mode == 0 {
    // THE SERIAL ARM: the row's namesake spelling over the same spans.
    let mut r = 0;
    while r < reps {
      spanFill(yBase, n, ${FILL.y});
      match numeric.axpyShared[f32](K, n, x, y) {
        Ok(_) => {},
        Err(e) => unreachable("the serial arm refused: \${storage.errText(e)}"),
      }
      r += 1;
    }
    atomic.storeI32(db + DB_PUB, -1);
  } else {
    // THE COPYING POOL: chunked copy-in / map / copy-out over the heap
    // arrays (the probe's committed shape, the shared surface's why).
    // The heap buffers allocate per call — the copying recipe's own
    // price, named in the record; the heap y refills every pass (the
    // accumulating output's refill discipline).
    let base = db;
    let chunks = parallel.chunkCount(n, CAP);
    let mut hx: Array[f32] = Array.new(n, 0.0);
    let mut hy: Array[f32] = Array.new(n, 0.0);
    heapFill(hx, n, ${FILL.x});
    let mut r = 0;
    while r < reps {
      heapFill(hy, n, ${FILL.y});
      let mut c = 0;
      while c < chunks {
        let count = parallel.chunkLen(n, CAP, c);
        let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
        parallel.copyInF32(base + STAGE0 + CAP * 4, hx, c * CAP, count);
        parallel.copyInF32(base + STAGE0, hy, c * CAP, count);
        parallel.publishChunk(seq, count);
        parallel.waitChunk();
        parallel.copyOutF32(hy, c * CAP, base + STAGE0, count);
        c += 1;
      }
      r += 1;
    }
    let mut acc: i64 = 0;
    let mut i = 0;
    while i < n {
      acc += hy[i].toBits() as i64;
      i += 1;
    }
    atomic.storeI64(db + DB_CHECK, acc);
    return 0;
  }
  // The span arms' checksum over the y span (the last pass's output):
  // the census's ring — the f32 patterns ride their signed i32 reading
  // sign-extended to i64, the ckF32 spelling every other census row
  // answers (the JS replica's bitsSumF32 ring).
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < n {
    acc += shared.loadF32(yBase + i * 4).toBits() as i64;
    i += 1;
  }
  atomic.storeI64(db + DB_CHECK, acc);
  return 0;
}

/// The harness's door into the region cells (the checksum and verdict
/// words the doors leave behind).
#[cfg(threads)]
pub fn dbBase() -> i32 {
  return parallel.dataBase();
}

#[cfg(threads)]
pub fn benchEnd() -> i32 {
  parallel.shutdown();
  return 0;
}

#[cfg(threads)]
pub fn workerMain(workerId: i32) -> i32 {
  let db = parallel.dataBase();
  let mut seen = 0;
  let mut running = true;
  while running {
    let seq = parallel.waitGo(seen);
    if seq < 0 {
      running = false;
    } else {
      let mode = atomic.loadI32(db + DB_MODE);
      let n = N;
      let gen = atomic.loadI32(db + DB_GEN);
      let arenaBase = atomic.loadI32(db + DB_ARENA);
      if mode == 1 {
        let x = storage.makeShared(atomic.loadI32(db + DB_X), n * 4, gen, arenaBase);
        let y = storage.makeShared(atomic.loadI32(db + DB_Y), n * 4, gen, arenaBase);
        let verdict = numeric.axpySharedWorker[f32](K, n, x, y, workers(), workerId);
        if verdict != 0 {
          atomic.storeI32(db + DB_VERDICT0 + workerId * 4, verdict);
        }
      } else {
        // THE COPYING POOL'S WORKER HALF: the slice's map over the
        // region chunk's atomic words, one fromBits/toBits pair per
        // element (the probe's committed worker body).
        let count = parallel.currentCount();
        let data = db + STAGE0;
        let start = parallel.sliceStart(count, workers(), workerId);
        let end = start + parallel.sliceLen(count, workers(), workerId);
        let mut i = start;
        while i < end {
          let t = K * f32.fromBits(atomic.loadI32(data + CAP * 4 + i * 4));
          let y = f32.fromBits(atomic.loadI32(data + i * 4));
          atomic.storeI32(data + i * 4, (y + t).toBits());
          i += 1;
        }
      }
      parallel.arrive(workers());
      seen = seq;
    }
  }
  0
}
`;
}

/** The axpy fill+pass replica: the module's exact association (fround at
 * every f32 step), one pass — the checksum's authority. */
function axpyReplica(n) {
  const one = fr(1.0);
  const scale = fr(one / 8388608.0);
  const half = fr(one / 2.0);
  const mk = (seed) => {
    const xs = new Float32Array(n);
    let state = seed | 0;
    for (let i = 0; i < n; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) | 0;
      const u = (state >> 8) & 16777215;
      xs[i] = fr(fr(fr(u) * scale) - half);
    }
    return xs;
  };
  const x = mk(FILL.x);
  const y = mk(FILL.y);
  for (let i = 0; i < n; i++) y[i] = fr(fr(y[i]) + fr(fr(0.5) * fr(x[i])));
  return BigInt(bitsSumF32(y));
}

function sumSource(n) {
  const blocks = Math.ceil(n / 8192);
  return `// The census's threads-path module (lab/numerics/threads-leg.mjs generates
// and drives it): the REDUCTION arm's three comparison arms over one
// module at the census's bulk shape (numeric-surface section 20's
// ${n}-cell shape) — mode 0 the arm's serial path (the pooled driver at one
// worker: its below-threshold branch is the serial walk, sumSharedWorker
// over one worker's worth of blocks + sumSharedFold), mode 1 the pooled
// copy-free driver at ${WORKERS} workers (the workers compute per-block partials,
// the driver folds in block order — the blocked order's whole law), mode 2
// the COPYING FOLD (x streamed into the region in chunks, each worker
// summing its slice of the chunk into its own partial cell, main folding
// the per-worker partials per chunk in worker order — the association the
// blocked order refuses, which is why this leg's checksum is its own, and
// whose running total resets every pass: the refill discipline). x is
// never mutated, so the serial and pooled answers are rep-independent by
// construction. benchRun leaves the run's answer in the region (db+${DB_CHECK});
// serial and pooled print ONE checksum, the copying fold names its own.
import "kernels/reduce";
import "kernels/shared";
import "kernels/vector";
import "std/atomic";
import "std/parallel";

fn workers() -> i32 {
  ${WORKERS}
}

const N: i32 = ${n};

const REDUCE_BLOCK: i32 = 8192;

const CAP: i32 = ${CAP};

const DB_MODE: i32 = ${DB_MODE};

const DB_X: i32 = ${DB_X};

const DB_P: i32 = ${DB_Y};

const DB_GEN: i32 = ${DB_GEN};

const DB_ARENA: i32 = ${DB_ARENA};

const DB_VERDICT0: i32 = ${DB_VERDICT0};

const DB_CHECK: i32 = ${DB_CHECK};

const DB_SETUP: i32 = ${DB_SETUP};

const DB_SEQ: i32 = ${DB_SEQ};

const DB_PUB: i32 = ${DB_PUB};

const STAGE0: i32 = ${STAGE0};

const STAGE: i32 = ${STAGE};

const ARENA_BYTES: i32 = ${ARENA_BYTES};

fn blocksOf(count: i32) -> i32 {
  return (count + REDUCE_BLOCK - 1) / REDUCE_BLOCK;
}

#[cfg(threads)]
pub fn benchSetup(mode: i32) -> i32 {
  let n = N;
  let db = parallel.dataBase();
  if atomic.loadI32(db + DB_SETUP) == 0 {
    let arena = shared.arenaInit(db + STAGE, ARENA_BYTES);
    atomic.storeI32(db + DB_ARENA, db + STAGE);
    atomic.storeI32(db + DB_SETUP, 1);
  }
  let arena = shared.SharedArena { base: db + STAGE };
  arena.reset();
  let sx = allocSpan(arena, n * 8, "x");
  let sp = allocSpan(arena, blocksOf(n) * 8, "p");
  spanFill(shared.spanBase(sx), n, ${FILL.x});
  atomic.storeI32(db + DB_MODE, mode);
  atomic.storeI32(db + DB_X, shared.spanBase(sx));
  atomic.storeI32(db + DB_P, shared.spanBase(sp));
  atomic.storeI32(db + DB_GEN, shared.spanGeneration(sx));
  atomic.storeI32(db + DB_VERDICT0, 0);
  atomic.storeI32(db + DB_VERDICT0 + 4, 0);
  atomic.storeI32(db + DB_PUB, -1);
  return 0;
}

fn allocSpan(arena: shared.SharedArena, byteLen: i32, what: string) -> shared.NdSpan {
  let mut out = shared.NdSpan { base: 0, byteLen: 0, generation: 0, arena: 0 };
  match arena.alloc(byteLen) {
    Ok(s) => {
      out = s;
    },
    Err(e) => unreachable("the arena holds \${what}: \${vector.errMsg(e)}"),
  }
  return out;
}

fn spanFill(base: i32, count: i32, seed: i32) {
  let one: f64 = 1.0;
  let scale: f64 = one / 8388608.0;
  let half: f64 = one / 2.0;
  let mut state: i32 = seed;
  let mut i = 0;
  while i < count {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    shared.storeF64(base + i * 8, u as f64 * scale - half);
    i += 1;
  }
}

#[cfg(threads)]
pub fn benchRun(mode: i32, reps: i32) -> i32 {
  let n = N;
  let w = workers();
  let db = parallel.dataBase();
  let arenaBase = atomic.loadI32(db + DB_ARENA);
  let gen = atomic.loadI32(db + DB_GEN);
  let x = shared.NdSpan { base: atomic.loadI32(db + DB_X), byteLen: n * 8, generation: gen, arena: arenaBase };
  let partials = shared.NdSpan { base: atomic.loadI32(db + DB_P), byteLen: blocksOf(n) * 8, generation: gen, arena: arenaBase };
  let mut answer: f64 = 0.0;
  if mode == 1 {
    // THE POOLED COPY-FREE ARM: the driver publishes, the workers run
    // sumSharedWorker over their blocks, the driver folds in block
    // order and answers the sequence it published.
    let mut r = 0;
    while r < reps {
      let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
      match reduce.sumSharedPooled[f64](n, x, partials, w, seq) {
        Ok(pair) => {
          atomic.storeI32(db + DB_PUB, pair.0);
          if pair.0 < 1 {
            unreachable("the pooled arm answered \${pair.0} at the census shape — nothing published");
          }
          answer = pair.1;
        },
        Err(e) => unreachable("the pooled arm errored: \${vector.errMsg(e)}"),
      }
      r += 1;
    }
    let v0 = atomic.loadI32(db + DB_VERDICT0);
    let v1 = atomic.loadI32(db + DB_VERDICT0 + 4);
    if v0 != 0 || v1 != 0 {
      print("FAIL worker verdicts \${v0},\${v1}");
      return 1;
    }
  } else if mode == 0 {
    // THE SERIAL PATH: the pooled driver at one worker — its
    // below-threshold branch is the serial walk (one worker's worth of
    // blocks + the fold), nothing published.
    let mut r = 0;
    while r < reps {
      let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
      match reduce.sumSharedPooled[f64](n, x, partials, 1, seq) {
        Ok(pair) => {
          atomic.storeI32(db + DB_PUB, pair.0);
          if pair.0 != -1 {
            unreachable("the serial path published");
          }
          answer = pair.1;
        },
        Err(e) => unreachable("the serial path errored: \${vector.errMsg(e)}"),
      }
      r += 1;
    }
  } else {
    // THE COPYING FOLD: x streamed into the region in chunks; each
    // worker sums its slice of the chunk into its own partial cell;
    // main folds the two partials per chunk (worker order) into the
    // running total — the running total resets every pass.
    let base = db;
    let chunks = parallel.chunkCount(n, CAP);
    let mut r = 0;
    while r < reps {
      answer = 0.0;
      let mut c = 0;
      while c < chunks {
        let count = parallel.chunkLen(n, CAP, c);
        let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
        let mut i = 0;
        while i < count {
          atomic.storeI64(base + STAGE0 + i * 8, shared.loadF64(shared.spanBase(x) + (c * CAP + i) * 8).toBits());
          i += 1;
        }
        parallel.publishChunk(seq, count);
        parallel.waitChunk();
        let w0 = f64.fromBits(atomic.loadI64(base + STAGE0 + CAP * 8));
        let w1 = f64.fromBits(atomic.loadI64(base + STAGE0 + CAP * 8 + 8));
        answer = answer + (w0 + w1);
        c += 1;
      }
      r += 1;
    }
  }
  atomic.storeI64(db + DB_CHECK, answer.toBits());
  return 0;
}

/// The harness's door into the region cells.
#[cfg(threads)]
pub fn dbBase() -> i32 {
  return parallel.dataBase();
}

#[cfg(threads)]
pub fn benchEnd() -> i32 {
  parallel.shutdown();
  return 0;
}

#[cfg(threads)]
pub fn workerMain(workerId: i32) -> i32 {
  let db = parallel.dataBase();
  let mut seen = 0;
  let mut running = true;
  while running {
    let seq = parallel.waitGo(seen);
    if seq < 0 {
      running = false;
    } else {
      let mode = atomic.loadI32(db + DB_MODE);
      let n = N;
      let gen = atomic.loadI32(db + DB_GEN);
      let arenaBase = atomic.loadI32(db + DB_ARENA);
      if mode == 1 {
        let blocks = blocksOf(n);
        let x = shared.NdSpan { base: atomic.loadI32(db + DB_X), byteLen: n * 8, generation: gen, arena: arenaBase };
        let partials = shared.NdSpan { base: atomic.loadI32(db + DB_P), byteLen: blocks * 8, generation: gen, arena: arenaBase };
        let verdict = reduce.sumSharedWorker[f64](n, x, partials, workers(), workerId);
        if verdict != 0 {
          atomic.storeI32(db + DB_VERDICT0 + workerId * 4, verdict);
        }
      } else {
        // THE COPYING FOLD'S WORKER HALF: the slice's sum over the
        // region chunk's atomic words into the worker's own partial
        // cell (the association the blocked order refuses — this leg's
        // answer is the copying path's own).
        let count = parallel.currentCount();
        let data = db + STAGE0;
        let start = parallel.sliceStart(count, workers(), workerId);
        let end = start + parallel.sliceLen(count, workers(), workerId);
        let mut acc: f64 = 0.0;
        let mut i = start;
        while i < end {
          acc = acc + f64.fromBits(atomic.loadI64(data + i * 8));
          i += 1;
        }
        atomic.storeI64(data + CAP * 8 + workerId * 8, acc.toBits());
      }
      parallel.arrive(workers());
      seen = seq;
    }
  }
  0
}
`;
}

/** The blocked fixed order's replica (the module's exact association at
 * one pass): blocks of 8192, two lanes, block close l0 + l1, blocks
 * folded in index order. */
function sumReplica(n) {
  const scale = 1.0 / 8388608.0;
  const half = 1.0 / 2.0;
  const x = new Float64Array(n);
  let state = FILL.x | 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    const u = (state >> 8) & 16777215;
    x[i] = u * scale - half;
  }
  let total = 0.0;
  for (let bs = 0; bs < n; bs += 8192) {
    const be = Math.min(bs + 8192, n);
    let a0 = 0.0;
    let a1 = 0.0;
    let i = bs;
    while (i + 2 <= be) {
      a0 += x[i];
      a1 += x[i + 1];
      i += 2;
    }
    if (i < be) a0 += x[i];
    total += a0 + a1;
  }
  return BigInt(bitsSumF64(Float64Array.of(total)));
}

/** The gemm module per width: mode 0 the pooled driver at one worker
 * (its below-threshold branch is the serial rows walk), mode 1 the
 * pooled copy-free driver at two workers (the workers take their row
 * slices over the spans), mode 2 the COPYING POOL (b resident in the
 * region, a streamed in row-blocks, the workers computing each block's
 * out cells over the region's atomic words, the block copied back into
 * the heap product). Every out cell takes the k-ascending chain
 * whatever the surface, so all three arms print ONE checksum; the out
 * span and the heap product are overwritten whole every pass, so the
 * checksum is rep-independent by construction. */
function gemmSource(w, m, kk, n) {
  const ty = w.ty;
  const byteW = w.bytes;
  const ld = `shared.load${w.suffix}`;
  const st = `shared.store${w.suffix}`;
  const fb = `${ty}.fromBits`;
  const awStore = byteW === 8 ? "atomic.storeI64" : "atomic.storeI32";
  const awLoad = byteW === 8 ? "atomic.loadI64" : "atomic.loadI32";
  // The checksum ring is the census's: f64 patterns ride their raw i64
  // reading; f32 patterns ride their signed i32 reading sign-extended
  // to i64 — the `ckF32` spelling every other census row answers (the
  // JS replica's bitsSum ring), NOT the lab harness's zero-extend
  // correction.
  const signFix = byteW === 4 ? `      acc += bits as i64;` : `      acc += bits;`;
  return `// The census's threads-path module (lab/numerics/threads-leg.mjs generates
// and drives it): the MATMUL arm's three comparison arms over one module
// at the census's bulk shape (numeric-surface section 20's 2304 output
// cells — row ${m} at the square shapes, k = ${kk}) in ${ty} — mode 0 the pooled
// driver at one worker (its below-threshold branch is the serial rows
// walk), mode 1 the pooled copy-free driver at ${WORKERS} workers (the workers run
// matmulSharedRows${w.suffix} over their row slices, no copy anywhere), mode 2 the
// COPYING POOL (b resident in the region, a streamed in row-blocks, the
// pool computing each block's out cells over the region's atomic words,
// the block copied back into the heap product — the two passes the shared
// arm removes). Every out cell takes the k-ascending chain whatever the
// surface, so the three arms print ONE checksum (db+${DB_CHECK}); the product
// is overwritten whole every pass, so the checksum is rep-independent by
// construction.
import "kernels/gemm";
import "kernels/shared";
import "kernels/vector";
import "std/atomic";
import "std/parallel";

fn workers() -> i32 {
  ${WORKERS}
}

const M: i32 = ${m};

const KD: i32 = ${kk};

const NC: i32 = ${n};

const RB: i32 = ${RB};

const DB_MODE: i32 = ${DB_MODE};

const DB_OUT: i32 = ${DB_X};

const DB_A: i32 = ${DB_Y};

const DB_B: i32 = ${DB_B};

const DB_GEN: i32 = ${DB_GEN};

const DB_ARENA: i32 = ${DB_ARENA};

const DB_VERDICT0: i32 = ${DB_VERDICT0};

const DB_CHECK: i32 = ${DB_CHECK};

const DB_SETUP: i32 = ${DB_SETUP};

const DB_SEQ: i32 = ${DB_SEQ};

const DB_PUB: i32 = ${DB_PUB};

const DB_BRES: i32 = ${DB_BRES};

const DB_ABLK: i32 = ${DB_ABLK};

const DB_OBLK: i32 = ${DB_OBLK};

const STAGE0: i32 = ${STAGE0};

const STAGE: i32 = ${GEMM_STAGE};

const ARENA_BYTES: i32 = ${GEMM_ARENA_BYTES};

#[cfg(threads)]
pub fn benchSetup(mode: i32) -> i32 {
  let db = parallel.dataBase();
  if atomic.loadI32(db + DB_SETUP) == 0 {
    let arena = shared.arenaInit(db + STAGE, ARENA_BYTES);
    atomic.storeI32(db + DB_ARENA, db + STAGE);
    atomic.storeI32(db + DB_SETUP, 1);
  }
  let arena = shared.SharedArena { base: db + STAGE };
  arena.reset();
  let spA = allocSpan(arena, M * KD * ${byteW}, "a");
  let spB = allocSpan(arena, KD * NC * ${byteW}, "b");
  let spOut = allocSpan(arena, M * NC * ${byteW}, "out");
  spanFill(shared.spanBase(spA), M * KD, ${FILL.x});
  spanFill(shared.spanBase(spB), KD * NC, ${FILL.y});
  atomic.storeI32(db + DB_MODE, mode);
  atomic.storeI32(db + DB_OUT, shared.spanBase(spOut));
  atomic.storeI32(db + DB_A, shared.spanBase(spA));
  atomic.storeI32(db + DB_B, shared.spanBase(spB));
  atomic.storeI32(db + DB_GEN, shared.spanGeneration(spOut));
  atomic.storeI32(db + DB_VERDICT0, 0);
  atomic.storeI32(db + DB_VERDICT0 + 4, 0);
  atomic.storeI32(db + DB_PUB, -1);
  // The copying leg's staging (b resident, then the a block, then the
  // out block) rides the data area from STAGE0.
  atomic.storeI32(db + DB_BRES, db + STAGE0);
  atomic.storeI32(db + DB_ABLK, db + STAGE0 + KD * NC * ${byteW} + 1024);
  atomic.storeI32(db + DB_OBLK, db + STAGE0 + KD * NC * ${byteW} + RB * KD * ${byteW} + 2048);
  return 0;
}

fn allocSpan(arena: shared.SharedArena, byteLen: i32, what: string) -> shared.NdSpan {
  let mut out = shared.NdSpan { base: 0, byteLen: 0, generation: 0, arena: 0 };
  match arena.alloc(byteLen) {
    Ok(s) => {
      out = s;
    },
    Err(e) => unreachable("the arena holds \${what}: \${vector.errMsg(e)}"),
  }
  return out;
}

fn spanFill(base: i32, count: i32, seed: i32) {
  let one: ${ty} = 1.0;
  let scale: ${ty} = one / 8388608.0;
  let half: ${ty} = one / 2.0;
  let mut state: i32 = seed;
  let mut i = 0;
  while i < count {
    state = state * 1664525 + 1013904223;
    let u = state >> 8 & 16777215;
    ${st}(base + i * ${byteW}, u as ${ty} * scale - half);
    i += 1;
  }
}

#[cfg(threads)]
pub fn benchRun(mode: i32, reps: i32) -> i32 {
  let db = parallel.dataBase();
  let arenaBase = atomic.loadI32(db + DB_ARENA);
  let gen = atomic.loadI32(db + DB_GEN);
  let out = shared.NdSpan { base: atomic.loadI32(db + DB_OUT), byteLen: M * NC * ${byteW}, generation: gen, arena: arenaBase };
  let a = shared.NdSpan { base: atomic.loadI32(db + DB_A), byteLen: M * KD * ${byteW}, generation: gen, arena: arenaBase };
  let b = shared.NdSpan { base: atomic.loadI32(db + DB_B), byteLen: KD * NC * ${byteW}, generation: gen, arena: arenaBase };
  if mode == 1 {
    // THE POOLED COPY-FREE ARM: the driver publishes one chunk for the
    // whole product (the census shape sits at the wired threshold), the
    // workers take their row slices, the driver parks until the round
    // closes.
    let mut r = 0;
    while r < reps {
      let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
      match gemm.matmulShared${w.suffix}(out, a, b, M, KD, NC, workers(), seq) {
        Ok(published) => {
          atomic.storeI32(db + DB_PUB, published);
          if published < 1 {
            unreachable("the pooled arm answered \${published} at the census shape — nothing published");
          }
        },
        Err(e) => unreachable("the pooled arm refused: \${vector.errMsg(e)}"),
      }
      r += 1;
    }
    let v0 = atomic.loadI32(db + DB_VERDICT0);
    let v1 = atomic.loadI32(db + DB_VERDICT0 + 4);
    if v0 != 0 || v1 != 0 {
      print("FAIL worker verdicts \${v0},\${v1}");
      return 1;
    }
  } else if mode == 0 {
    // THE SERIAL ARM: the pooled driver at one worker — its
    // below-threshold branch is the serial rows walk, nothing published.
    let mut r = 0;
    while r < reps {
      let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
      match gemm.matmulShared${w.suffix}(out, a, b, M, KD, NC, 1, seq) {
        Ok(published) => {
          atomic.storeI32(db + DB_PUB, published);
          if published != -1 {
            unreachable("the serial arm published");
          }
        },
        Err(e) => unreachable("the serial arm refused: \${vector.errMsg(e)}"),
      }
      r += 1;
    }
  } else {
    // THE COPYING POOL: b resident in the region, a streamed in
    // row-blocks, the pool computing each block's out cells over the
    // region's words, the block copied back into the heap product.
    let bRes = atomic.loadI32(db + DB_BRES);
    let aBlk = atomic.loadI32(db + DB_ABLK);
    let oBlk = atomic.loadI32(db + DB_OBLK);
    let mut i = 0;
    while i < KD * NC {
      ${awStore}(bRes + i * ${byteW}, ${ld}(shared.spanBase(b) + i * ${byteW}).toBits());
      i += 1;
    }
    let mut ha: Array[${ty}] = Array.new(M * KD, 0.0);
    let mut hout: Array[${ty}] = Array.new(M * NC, 0.0);
    i = 0;
    while i < M * KD {
      ha[i] = ${ld}(shared.spanBase(a) + i * ${byteW});
      i += 1;
    }
    let rowBlocks = (M + RB - 1) / RB;
    let mut r = 0;
    while r < reps {
      let mut blk = 0;
      while blk < rowBlocks {
        let r0 = blk * RB;
        let rows = parallel.chunkLen(M, RB, blk);
        let seq = atomic.addI32(db + DB_SEQ, 1) + 1;
        i = 0;
        while i < rows * KD {
          ${awStore}(aBlk + i * ${byteW}, ha[r0 * KD + i].toBits());
          i += 1;
        }
        parallel.publishChunk(seq, rows * NC);
        parallel.waitChunk();
        i = 0;
        while i < rows * NC {
          hout[r0 * NC + i] = ${fb}(${awLoad}(oBlk + i * ${byteW}));
          i += 1;
        }
        blk += 1;
      }
      r += 1;
    }
    let mut acc: i64 = 0;
    i = 0;
    while i < M * NC {
      let bits = hout[i].toBits();
${signFix}
      i += 1;
    }
    atomic.storeI64(db + DB_CHECK, acc);
    return 0;
  }
  // The span arms' checksum over the product span: the last pass's
  // output, the raw bit patterns in the i64 wrap.
  let mut acc: i64 = 0;
  let outBase = shared.spanBase(out);
  let mut i = 0;
  while i < M * NC {
    let bits = ${ld}(outBase + i * ${byteW}).toBits();
${signFix}
    i += 1;
  }
  atomic.storeI64(db + DB_CHECK, acc);
  return 0;
}

/// The harness's door into the region cells.
#[cfg(threads)]
pub fn dbBase() -> i32 {
  return parallel.dataBase();
}

#[cfg(threads)]
pub fn benchEnd() -> i32 {
  parallel.shutdown();
  return 0;
}

#[cfg(threads)]
pub fn workerMain(workerId: i32) -> i32 {
  let db = parallel.dataBase();
  let mut seen = 0;
  let mut running = true;
  while running {
    let seq = parallel.waitGo(seen);
    if seq < 0 {
      running = false;
    } else {
      let mode = atomic.loadI32(db + DB_MODE);
      let gen = atomic.loadI32(db + DB_GEN);
      let arenaBase = atomic.loadI32(db + DB_ARENA);
      if mode == 1 {
        let out = shared.NdSpan { base: atomic.loadI32(db + DB_OUT), byteLen: M * NC * ${byteW}, generation: gen, arena: arenaBase };
        let a = shared.NdSpan { base: atomic.loadI32(db + DB_A), byteLen: M * KD * ${byteW}, generation: gen, arena: arenaBase };
        let b = shared.NdSpan { base: atomic.loadI32(db + DB_B), byteLen: KD * NC * ${byteW}, generation: gen, arena: arenaBase };
        let r0 = parallel.sliceStart(M, workers(), workerId);
        let rows = parallel.sliceLen(M, workers(), workerId);
        let verdict = gemm.matmulSharedRows${w.suffix}(out, a, b, M, KD, NC, r0, rows);
        if verdict != 0 {
          atomic.storeI32(db + DB_VERDICT0 + workerId * 4, verdict);
        }
      } else {
        // THE COPYING POOL'S WORKER HALF: the slice of the out block's
        // cells over the region's atomic words, the k-ascending chain
        // in fromBits/toBits pairs.
        let count = parallel.currentCount();
        let bRes = atomic.loadI32(db + DB_BRES);
        let aBlk = atomic.loadI32(db + DB_ABLK);
        let oBlk = atomic.loadI32(db + DB_OBLK);
        let start = parallel.sliceStart(count, workers(), workerId);
        let end = start + parallel.sliceLen(count, workers(), workerId);
        let mut idx = start;
        while idx < count && idx < end {
          let row = idx / NC;
          let col = idx - row * NC;
          let mut acc: ${ty} = 0.0;
          let mut p = 0;
          while p < KD {
            let av = ${fb}(${awLoad}(aBlk + (row * KD + p) * ${byteW}));
            let bv = ${fb}(${awLoad}(bRes + (p * NC + col) * ${byteW}));
            acc = acc + av * bv;
            p += 1;
          }
          ${awStore}(oBlk + idx * ${byteW}, acc.toBits());
          idx += 1;
        }
      }
      parallel.arrive(workers());
      seen = seq;
    }
  }
  0
}
`;
}

/** The gemm replica per width: each out cell the k-ascending chain, one
 * mul and one add per term, one pass (fround at every f32 step). */
function gemmReplica(w, t, kk) {
  const n = t;
  const fround = w.bytes === 4 ? fr : (v) => v;
  const scale = fround(1.0 / 8388608.0);
  const half = fround(1.0 / 2.0);
  const fill = (count, seed) => {
    const xs = new w.ctor(count);
    let state = seed | 0;
    for (let i = 0; i < count; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) | 0;
      const u = (state >> 8) & 16777215;
      xs[i] = fround(fround(fround(u) * scale) - half);
    }
    return xs;
  };
  const a = fill(t * kk, FILL.x);
  const b = fill(kk * n, FILL.y);
  const out = new w.ctor(t * n);
  for (let i = 0; i < t; i++) {
    const aBase = i * kk;
    const oBase = i * n;
    for (let j = 0; j < n; j++) {
      let acc = fround(0.0);
      for (let p = 0; p < kk; p++) acc = fround(acc + fround(fround(a[aBase + p]) * fround(b[p * n + j])));
      out[oBase + j] = acc;
    }
  }
  return BigInt(w.bitsSum(out));
}

const WIDTHS = {
  f64: { ty: "f64", suffix: "F64", bytes: 8, ctor: Float64Array, bitsSum: bitsSumF64 },
  f32: { ty: "f32", suffix: "F32", bytes: 4, ctor: Float32Array, bitsSum: bitsSumF32 },
};

const WORKLOADS = {
  axpy: {
    moduleSource: (spec) => axpySource(spec.shape.n),
    replica: (spec) => axpyReplica(spec.shape.n),
  },
  sum: {
    moduleSource: (spec) => sumSource(spec.shape.n),
    replica: (spec) => sumReplica(spec.shape.n),
    copyingChecksum: "own", // the copying fold's per-worker order is the association the blocked order refuses
  },
  gemm: {
    moduleSource: (spec) => gemmSource(WIDTHS[spec.dtype], spec.shape.m, spec.shape.k, spec.shape.n),
    replica: (spec) => gemmReplica(WIDTHS[spec.dtype], spec.shape.m, spec.shape.k),
  },
};

// ------------------------------------------------------------------
// The pool: compile, boot two workers against one shared memory, drive
// the doors, read the region cells.
// ------------------------------------------------------------------

function compileThreadsModule(source, name) {
  const dir = mkdtempSync(join(tmpdir(), "numerics-threads-"));
  const path = join(dir, "prog.rho");
  writeFileSync(path, source);
  // The build: the threads tier beside the SIMD lanes; the region rides
  // the shared memory's floor and maxPages names the whole memory's
  // ceiling (the lab harness's committed shape — 512 pages leaves the
  // heap its own 16MiB beside the 16MiB region).
  const wasm = compileDriver(source, name, {
    features: ["threads", "simd"],
    sharedRegionBytes: REGION_BYTES,
    maxPages: 512,
  });
  return { wasm, dir };
}

async function bootPool(wasmBytes) {
  const limits = compiler.readSharedMemoryImport(wasmBytes);
  if (limits === undefined) throw new Error("the threads module names no shared memory import");
  const memory = new WebAssembly.Memory({ initial: limits.initial, maximum: limits.maximum, shared: true });
  const instance = await (async () => {
    const mod = await WebAssembly.compile(wasmBytes);
    return new WebAssembly.Instance(mod, {
      rho: { memory },
      wasi_snapshot_preview1: {
        proc_exit: (code) => {
          throw new Error(`procExit ${code}`);
        },
        // The pilots' print discipline: the checksums ride the region
        // cells, so stdout is swallowed here like the CLI pool's.
        fd_write: () => 0,
        fd_read: () => 8,
      },
    });
  })();
  const pool = [];
  for (const id of [0, 1]) {
    const w = new Worker(WORKER_URL, { workerData: { wasm: new Uint8Array(wasmBytes).slice(), memory, entry: "workerMain", id } });
    const booted = new Promise((res) => {
      w.on("message", (m) => (m && m.booted ? res(m) : undefined));
      w.on("exit", () => res(null));
      w.on("error", () => res(null));
      setTimeout(() => res(null), 10000);
    });
    pool.push({ w, booted });
  }
  const boots = await Promise.all(pool.map((p) => p.booted));
  if (boots.some((b) => b === null)) throw new Error("a worker exited before booting (the pool recipe's boot law)");
  return { memory, instance, pool, db: Number(instance.exports.dbBase()) };
}

async function dropPool(p) {
  for (const m of p.pool) await m.w.terminate();
}

function viewOf(p) {
  return new DataView(p.memory.buffer);
}

function readCk(p) {
  return viewOf(p).getBigInt64(p.db + DB_CHECK, true);
}

function readVerdicts(p) {
  const dv = viewOf(p);
  return [dv.getInt32(p.db + DB_VERDICT0, true), dv.getInt32(p.db + DB_VERDICT0 + 4, true)];
}

function readPub(p) {
  return viewOf(p).getInt32(p.db + DB_PUB, true);
}

function setup(p, mode) {
  const rc = Number(p.instance.exports.benchSetup(mode));
  if (rc !== 0) throw new Error(`benchSetup(mode ${mode}) returned ${rc}`);
}

function runLeg(p, mode, reps, what) {
  const rc = Number(p.instance.exports.benchRun(mode, reps));
  if (rc !== 0) {
    const [v0, v1] = readVerdicts(p);
    throw new Error(`benchRun(mode ${mode}, ${what}) returned ${rc} (worker verdicts ${v0},${v1})`);
  }
}

// ------------------------------------------------------------------
// The row's take.
// ------------------------------------------------------------------

/** The dedupe key: the reduction family's two rows ride ONE measured
 * config (the family's arms serve both), everything else is its own. */
export function threadsWorkloadKey(row) {
  const spec = row.threadsArms;
  return `${spec.workload}:${spec.dtype}:${sizeKeyOf(spec.shape)}`;
}

/**
 * The threads-path row's take: compile the workload module, boot the
 * two-worker pool, hold the exactness law (the pilots against the JS
 * replica and the arm-equality law, the publication facts at the
 * census shape), take the calibrated interleaved min-of-rounds over the
 * three arms in the one process, then prove the refill discipline at
 * the config's own rep count. Returns the census entry.
 */
export async function takeThreadsRow(row, { rounds = 3, warmups = 2, settleMs = 150 } = {}) {
  const spec = row.threadsArms;
  const workload = WORKLOADS[spec.workload];
  if (!workload) throw new Error(`${rowId(row)}: the threads workload ${spec.workload} is not wired`);
  const sizeKey = sizeKeyOf(spec.shape);
  const name = `${rowId(row)}@${sizeKey}`;
  const reps = repsFor(spec);
  const copyingOwn = spec.copyingChecksum === "own" || workload.copyingChecksum === "own";

  const { wasm, dir } = compileThreadsModule(workload.moduleSource(spec), name);
  let p;
  try {
    p = await bootPool(wasm);

    // The pilots: one untimed pass per arm, the checksums read from the
    // region cells. The exactness law first, timing second.
    const pilotCk = {};
    const pilotPub = {};
    for (const mode of [0, 1, 2]) {
      setup(p, mode);
      runLeg(p, mode, 1, "pilot");
      pilotCk[mode] = readCk(p);
      pilotPub[mode] = readPub(p);
    }
    if (pilotCk[0] !== pilotCk[1]) {
      throw new Error(
        `${name}: the serial and pooled arms disagree — ${pilotCk[0]} vs ${pilotCk[1]} (a divergence is a bug, not a rounding story)`,
      );
    }
    if (!copyingOwn && pilotCk[2] !== pilotCk[0]) {
      throw new Error(
        `${name}: the copying arm disagrees with the shared arms — ${pilotCk[2]} vs ${pilotCk[0]} (a divergence is a bug, not a rounding story)`,
      );
    }
    const replicaCk = workload.replica(spec);
    if (pilotCk[0] !== replicaCk) {
      throw new Error(
        `${name}: the JS replica disagrees with the module's checksum — ${replicaCk} vs ${pilotCk[0]} (the fill's authority)`,
      );
    }
    // The publication facts at the census shape: the pooled driver
    // answered its published sequence; the serial spelling answered -1.
    if (pilotPub[1] < 1) {
      throw new Error(`${name}: the pooled arm published nothing at the census shape (pub=${pilotPub[1]}) — the shape sits below the arm's threshold`);
    }
    if (pilotPub[0] !== -1) {
      throw new Error(`${name}: the serial spelling published (pub=${pilotPub[0]}) — the serial path must answer -1`);
    }

    // Warm-ups, then the calibrated interleaved min-of-rounds: the three
    // arms ride the same rounds in the one process, the order rotated
    // per round, one calibration reading after each round; a poisoned
    // round is named while its samples still ride the min (a burst only
    // ever inflates a wall — the census law).
    for (const mode of [0, 1, 2]) {
      setup(p, mode);
      runLeg(p, mode, warmups, "warmup");
    }
    await new Promise((r) => setTimeout(r, settleMs));

    const armModes = [
      ["serial", 0],
      ["shared", 1],
      ["copying", 2],
    ];
    const mins = { serial: Infinity, shared: Infinity, copying: Infinity };
    const roundRows = [];
    const calibrationRatios = [];
    let healthy = 0;
    let attempts = 0;
    while (healthy < rounds && attempts < rounds * 4) {
      attempts += 1;
      const cal = calibrationReading();
      const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
      calibrationRatios.push({
        ratio: Number(cal.ratio.toFixed(3)),
        verdict: poisoned ? "poisoned" : "healthy",
        counted: !poisoned,
      });
      const rot = attempts % armModes.length;
      const rotated = [...armModes.slice(rot), ...armModes.slice(0, rot)];
      const ms = {};
      for (const [key, mode] of rotated) {
        setup(p, mode);
        const t0 = performance.now();
        runLeg(p, mode, reps, `round ${attempts}`);
        ms[key] = (performance.now() - t0) / reps;
      }
      healthy += poisoned ? 0 : 1;
      for (const [key] of armModes) mins[key] = Math.min(mins[key], ms[key]);
      roundRows.push({
        ms: Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Number(v.toFixed(4))])),
        cal: Number(cal.ratio.toFixed(3)),
        counted: !poisoned,
      });
    }
    if (healthy < rounds) {
      console.warn(
        `${name}: only ${healthy} of ${rounds} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
      );
    }

    // The refill discipline's proof at the config's own rep count: the
    // timed rounds rode `reps` passes; one more untimed pass per arm at
    // the same count must answer the pilots' integers (the accumulating
    // arms refill per pass — the cmath lesson's discipline).
    const repsCk = {};
    for (const [key, mode] of armModes) {
      setup(p, mode);
      runLeg(p, mode, reps, "refill-proof");
      repsCk[key] = readCk(p);
    }
    if (repsCk.serial !== pilotCk[0] || repsCk.shared !== pilotCk[1] || (!copyingOwn && repsCk.copying !== pilotCk[2])) {
      throw new Error(
        `${name}: the checksum moved with the rep count — serial ${repsCk.serial} vs ${pilotCk[0]}, shared ${repsCk.shared} vs ${pilotCk[1]}, copying ${repsCk.copying} vs ${pilotCk[2]} (the refill discipline's law)`,
      );
    }
    if (copyingOwn && repsCk.copying !== pilotCk[2]) {
      throw new Error(`${name}: the copying fold's own checksum moved with the rep count — ${repsCk.copying} vs ${pilotCk[2]}`);
    }

    const minMs = Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))]));
    const entry = {
      shape: { ...spec.shape },
      sizeKey,
      bulk: true,
      leg: "v8",
      workload: spec.workload,
      workers: WORKERS,
      thresholdCells: spec.thresholdCells,
      thresholdQuery: spec.thresholdQuery,
      engines: {},
      engineNote:
        "V8 only — a plain wasmtime refuses a shared memory at instantiate (docs/engine-matrix.md's threads row); the threads tier's readings are V8-row facts",
      reps,
      checksum: `ck=${pilotCk[0]}`,
      ...(copyingOwn ? { copyingChecksum: `ck=${pilotCk[2]}`, copyingChecksumNote: "the copying fold's per-worker order is the association the blocked order refuses — this leg's checksum is its own" } : {}),
      equality: {
        serialPooled: true,
        copying: copyingOwn ? "own-fold-order" : "same",
        replica: true,
        refillAtReps: true,
      },
      publication: { serial: pilotPub[0], shared: pilotPub[1] },
      minMs,
      ratios: {
        sharedVsSerial: ratioOf(minMs.shared, minMs.serial),
        copyingVsSerial: ratioOf(minMs.copying, minMs.serial),
        sharedVsCopying: ratioOf(minMs.shared, minMs.copying),
      },
      rounds: roundRows,
      healthyRounds: healthy,
      attempts,
      calibrationRatios,
      method:
        "the serial / shared copy-free / copying-pool triple of numeric-surface section 20, one threads module per family (the mode-cell shape), instantiated in-process against one shared WebAssembly.Memory with two worker threads (the CLI pool's shape in miniature); the arms ride the same interleaved calibrated rounds in that one process at one rep count; the checksums read from the region cells against the JS replica of the kernel's exact association, and re-proven at the config's rep count after the timed rounds",
    };
    return entry;
  } finally {
    if (p) await dropPool(p);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The workload module's source for a row spec (the leg's own spelling,
 * exported for the harness's introspection and debugging). */
export function threadsModuleSource(spec) {
  return WORKLOADS[spec.workload].moduleSource(spec);
}

/** The workload replica's checksum for a row spec (the fill's
 * authority, the same integer the leg holds the module against). */
export function threadsReplicaChecksum(spec) {
  return WORKLOADS[spec.workload].replica(spec);
}
