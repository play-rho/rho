/**
 * The census's Rust-wasm reference arms: the compute-heavy band's
 * floor-3 yardstick (the GEMM, convolution, mixed-precision GEMM, FFT
 * and dense factorization/solve rows), read from the prebuilt module
 * `lab/rust/prebuilt/lab-kernels.wasm` (the crate source is
 * `lab/rust/src/perfref.rs`; `lab/run.mjs` and plain `cargo build
 * --release --offline --target wasm32-unknown-unknown` refresh the
 * prebuilt copy).
 *
 * The arm shape: the harness bump-allocates every buffer out of the
 * crate's arena (`rk_alloc` offsets + `rk_arena_ptr` base), fills the
 * inputs BIT-EXACTLY the way the census's JS twins fill them (the same
 * 32-bit LCG through typed views into linear memory, so the inputs are
 * the same numbers the rho drivers and the JS twins see), then times
 * the kernel export over the row's rep count. The export answers the
 * checksum accumulator's f64 bits and parks (checksum, last cell) in a
 * fixed result block (`rk_result_ptr`).
 *
 * Exactness law per family (stated in lab/results/perf-rustref-*.json):
 * gemm / fir / conv2d / mixed-gemm / lu / cholesky keep the census's
 * operation order (no reassociation, no implicit FMA), so their
 * checksums are expected bit-identical to the JS twins; the FFT's
 * twiddles come from Rust's libm cos/sin (possibly an ulp from V8's),
 * so that row rides the house 1e-6 relative tolerance like every fft
 * row. Verification rides the same `verifyJs` tolerance law as the JS
 * twins (1e-6 relative).
 *
 * No absolute wall leaves this module: the caller supplies the
 * calibration and only within-record ratios are claims.
 */

import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { COMPUTE_HEAVY, repsFor, seedsFor } from "./registry.mjs";
import { fillFloat, makeSpd, encodeF16, encodeBf16 } from "./jsarms.mjs";

export const CALIBRATION_BURST_FACTOR = 1.8;

const PREBUILT = fileURLToPath(new URL("../rust/prebuilt/lab-kernels.wasm", import.meta.url));

/** Family-id aliases: the census record that named the dense/linear
 * families `ndarray-dense-f64` / `ndarray-densef32-f32` /
 * `ndarray-linalg-f64` predates the registry's consolidated ids; the
 * arms answer under both spellings. */
const FAMILY_ALIASES = {
  "ndarray-numeric-f64": "ndarray-dense-f64",
  "ndarray-numeric-f32": "ndarray-densef32-f32",
  "ndarray-linalggeneric-f64": "ndarray-linalg-f64",
};

// ---------------------------------------------------------- loading --

/** Load and instantiate the prebuilt Rust reference module. Answers
 * null when the module is missing (the caller names the skip). */
export function loadRustArms(wasmPath = PREBUILT) {
  const path = resolve(wasmPath);
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  // The synchronous compile keeps the loader simple; the module is tens
  // of KiB and instantiates with an empty import object.
  const module = new WebAssembly.Module(bytes);
  const instance = new WebAssembly.Instance(module, {});
  const exports = instance.exports;
  const memory = exports.memory;
  const arenaBase = exports.rk_arena_ptr();
  const resultPtr = exports.rk_result_ptr();
  const data = () => new DataView(memory.buffer);

  const alloc = (nBytes) => {
    const off = exports.rk_alloc(nBytes);
    if (off < 0) throw new Error(`the Rust arena exhausted at ${nBytes} bytes (rk_reset between setups)`);
    return off;
  };
  const f64 = (off, len) => new Float64Array(memory.buffer, arenaBase + off, len);
  const f32 = (off, len) => new Float32Array(memory.buffer, arenaBase + off, len);
  const u16 = (off, len) => new Uint16Array(memory.buffer, arenaBase + off, len);
  const i32 = (off, len) => new Int32Array(memory.buffer, arenaBase + off, len);
  const reset = () => exports.rk_reset();

  return {
    instance,
    exports,
    memory,
    sha256,
    path,
    alloc,
    f64,
    f32,
    u16,
    i32,
    reset,
    /** The (checksum, last cell) pair the last kernel export parked. */
    result: () => {
      const dv = data();
      return { ck: dv.getFloat64(resultPtr, true), cell: dv.getFloat64(resultPtr + 8, true) };
    },
  };
}

// ------------------------------------------------------------- arms --

/**
 * One arm builder per census row: `build(rust, seeds, size)` fills the
 * kernel's inputs bit-exactly the way the row's JS twin fills them and
 * answers `{ run(reps) -> { ck, cell }, note }`. The fill sits OUTSIDE
 * the timed span (the harness times run() alone) except the FFT row,
 * whose fill is inside the kernel's timed unit by the census's own
 * counting basis (the transform overwrites its input, so every pass
 * re-fills — the rho row's body does the same).
 */
const GEMM_SHAPES = {
  "matmul-f64-64": { kernel: "rk_gemm_f64", m: 64, k: 64, n: 64, ty: "f64" },
  "matmul-f64-128": { kernel: "rk_gemm_f64", m: 128, k: 128, n: 128, ty: "f64" },
  "matmul-f64-ns": { kernel: "rk_gemm_f64", m: 96, k: 65, n: 17, ty: "f64" },
  "matmulF32-64": { kernel: "rk_gemm_f32", m: 64, k: 64, n: 64, ty: "f32" },
  "matmulF32-128": { kernel: "rk_gemm_f32", m: 128, k: 128, n: 128, ty: "f32" },
  "matmulF32-rem": { kernel: "rk_gemm_f32", m: 63, k: 65, n: 7, ty: "f32" },
  // The in-driver plain triple-loop twin row rides the same reference.
  "plain-loop-f64-64": { kernel: "rk_gemm_f64", m: 64, k: 64, n: 64, ty: "f64" },
  // The ndarray dense matmul rows: the same bare-kernel reference (the
  // row's rho call is the high-level allocating call; the reference is
  // the plain kernel work, the record says so per row). The rows' cell
  // spec is the pinned literal, hence pinnedCell.
  "matmul-dense-f64-64": { kernel: "rk_gemm_f64", m: 64, k: 64, n: 64, ty: "f64", pinnedCell: true },
  "matmul-dense-f64-128": { kernel: "rk_gemm_f64", m: 128, k: 128, n: 128, ty: "f64", pinnedCell: true },
  "matmul-dense-f32-64": { kernel: "rk_gemm_f32", m: 64, k: 64, n: 64, ty: "f32", pinnedCell: true },
  "matmul-dense-f32-128": { kernel: "rk_gemm_f32", m: 128, k: 128, n: 128, ty: "f32", pinnedCell: true },
};

const CONV_SHAPES = {
  "conv2dValid-64x64x3x3": { same: false, irows: 64, icols: 64, krows: 3, kcols: 3 },
  "conv2dValid-128x128x3x3": { same: false, irows: 128, icols: 128, krows: 3, kcols: 3 },
  "conv2dSame-64x64x5x5": { same: true, irows: 64, icols: 64, krows: 5, kcols: 5 },
};

const FFT_SIZES = {
  "transformC128-64": 64,
  "transformC128-1024": 1024,
  "transformC128-4096": 4096,
  "transformC128-16384": 16384,
};

// The linalg rows key the matrix order by SIZE (cells), not by the op
// id's suffix — the registry's own rows look their m up by cells (both
// lu and cholesky ride the same two sizes 4096/16384 = 64²/128²).
const LIN_BY_CELLS = {
  4096: { m: 64 },
  16384: { m: 128 },
};

/** The arm table, keyed by `${familyId}/${opId}` under the family ids
 * both the committed record and the current registry spell. */
const ARMS = {
  "kernels-gemm": {
    ...Object.fromEntries(Object.keys(GEMM_SHAPES).filter((k) => !k.startsWith("matmul-dense")).map((k) => [k, "gemm"])),
  },
  "ndarray-dense-f64": {
    "matmul-64": "gemm-dense-f64-64",
    "matmul-128": "gemm-dense-f64-128",
  },
  "ndarray-densef32-f32": {
    "matmul-64": "gemm-dense-f32-64",
    "matmul-128": "gemm-dense-f32-128",
  },
  "kernels-conv-f32": {
    "fir-32x4096": "fir",
    ...Object.fromEntries(Object.keys(CONV_SHAPES).map((k) => [k, "conv2d"])),
  },
  "kernels-mixed": {
    "gemmF16-64": "mixed-f16",
    "gemmBf16-64": "mixed-bf16",
  },
  "ndarray-fft": Object.fromEntries(Object.keys(FFT_SIZES).map((k) => [k, "fft"])),
  "ndarray-linalg-f64": {
    "lu-solve-64": "lin-lu-64",
    "lu-solve-128": "lin-lu-128",
    "cholesky-solve-64": "lin-chol-64",
    "cholesky-solve-128": "lin-chol-128",
  },
};

function buildGemmArm(rust, shape, seeds) {
  const cellBytes = shape.ty === "f32" ? 4 : 8;
  const aOff = rust.alloc(shape.m * shape.k * cellBytes);
  const bOff = rust.alloc(shape.k * shape.n * cellBytes);
  const zOff = rust.alloc(shape.m * shape.n * cellBytes);
  if (shape.ty === "f32") {
    fillFloat(rust.f32(aOff, shape.m * shape.k), shape.m * shape.k, seeds.a);
    fillFloat(rust.f32(bOff, shape.k * shape.n), shape.k * shape.n, seeds.b);
  } else {
    fillFloat(rust.f64(aOff, shape.m * shape.k), shape.m * shape.k, seeds.a);
    fillFloat(rust.f64(bOff, shape.k * shape.n), shape.k * shape.n, seeds.b);
  }
  const ex = rust.exports;
  return {
    run: (reps) => {
      ex[shape.kernel](aOff, bOff, zOff, shape.m, shape.k, shape.n, reps);
      const res = rust.result();
      // The dense rows' cell spec is the pinned literal 0.0 (the print
      // cannot reach the match-bound result), so the arm reports the
      // pinned value in the cell slot; the true last cell still rides
      // the checksum law through the kernel's ck.
      if (shape.pinnedCell) res.cell = 0;
      return res;
    },
    note: `bare-kernel GEMM ${shape.m}x${shape.k}x${shape.n} ${shape.ty}, i-k-j walk (the plain p-loop's per-cell order), z caller-provided`,
  };
}

function buildFirArm(rust, seeds, size) {
  const nt = 32;
  const ns = size;
  const tapsOff = rust.alloc(nt * 4);
  const sigOff = rust.alloc(ns * 4);
  const outOff = rust.alloc((nt + ns - 1) * 4);
  fillFloat(rust.f32(tapsOff, nt), nt, seeds.a);
  fillFloat(rust.f32(sigOff, ns), ns, seeds.b);
  const ex = rust.exports;
  return {
    run: (reps) => {
      ex.rk_fir_f32(tapsOff, sigOff, outOff, nt, ns, reps);
      return rust.result();
    },
    note: `full FIR ${nt} taps x ${ns} samples, wide f64 accumulation, one f32 store per cell`,
  };
}

function buildConv2dArm(rust, shape, seeds) {
  const inCells = shape.irows * shape.icols;
  const kCells = shape.krows * shape.kcols;
  const outCells = shape.same ? inCells : (shape.irows - shape.krows + 1) * (shape.icols - shape.kcols + 1);
  const inpOff = rust.alloc(inCells * 4);
  const kerOff = rust.alloc(kCells * 4);
  const outOff = rust.alloc(outCells * 4);
  fillFloat(rust.f32(inpOff, inCells), inCells, seeds.a);
  fillFloat(rust.f32(kerOff, kCells), kCells, seeds.b);
  const ex = rust.exports;
  const call = shape.same ? ex.rk_conv2d_same_f32 : ex.rk_conv2d_valid_f32;
  return {
    run: (reps) => {
      call(inpOff, kerOff, outOff, shape.irows, shape.icols, shape.krows, shape.kcols, reps);
      return rust.result();
    },
    note: `${shape.same ? "same" : "valid"} 2-D conv ${shape.irows}x${shape.icols}x${shape.krows}x${shape.kcols}, wide f64 accumulation`,
  };
}

function buildMixedArm(rust, kind, seeds) {
  const enc = kind === "f16" ? encodeF16 : encodeBf16;
  const dim = 64;
  const n = dim * dim;
  // The encode rides OUTSIDE the timed window (the rho row's pre does
  // the f32->half conversion there too); the kernel runs decode, f32
  // multiply-accumulate, encode per rep.
  const haOff = rust.alloc(n * 2);
  const hbOff = rust.alloc(n * 2);
  const outOff = rust.alloc(n * 2);
  const scratchA = new Float32Array(n);
  const scratchB = new Float32Array(n);
  fillFloat(scratchA, n, seeds.a);
  fillFloat(scratchB, n, seeds.b);
  const ha = rust.u16(haOff, n);
  const hb = rust.u16(hbOff, n);
  for (let i = 0; i < n; i++) {
    ha[i] = enc(scratchA[i]);
    hb[i] = enc(scratchB[i]);
  }
  const ex = rust.exports;
  const call = kind === "f16" ? ex.rk_gemm_f16 : ex.rk_gemm_bf16;
  return {
    run: (reps) => {
      call(haOff, hbOff, outOff, dim, dim, dim, reps);
      return rust.result();
    },
    note: `mixed-precision GEMM ${kind} 64^3, f32 MAC per step, RNE store, output caller-provided`,
  };
}

function buildFftArm(rust, size, seeds) {
  const n = size;
  const reOff = rust.alloc(n * 8);
  const imOff = rust.alloc(n * 8);
  const wrOff = rust.alloc((n / 2) * 8);
  const wiOff = rust.alloc((n / 2) * 8);
  const revOff = rust.alloc(n * 4);
  // Plan construction sits outside the timed window on every side.
  rust.exports.rk_fft_twiddles(wrOff, wiOff, revOff, n);
  const ex = rust.exports;
  return {
    run: (reps) => {
      // The fill rides INSIDE the kernel (the census's counting basis
      // for this row: the in-place transform re-fills every pass).
      ex.rk_fft_c128(reOff, imOff, wrOff, wiOff, revOff, n, seeds.a, reps);
      return rust.result();
    },
    note: `radix-2 complex128 transform n=${n}, LCG fill inside the window, Rust-libm twiddles (tolerance law)`,
  };
}

/** Build one row's arm: answers null when the row names no Rust
 * reference (the record says so per row). */
export function buildRustArm(rust, familyId, opId, size, seeds) {
  const famKey = ARMS[familyId] ? familyId : FAMILY_ALIASES[familyId];
  if (!famKey) return null;
  const armKey = ARMS[famKey][opId];
  if (armKey === undefined) return null;
  rust.reset();
  if (armKey === "gemm" || armKey.startsWith("gemm-dense")) {
    const shapeKey = armKey === "gemm" ? opId : armKey.replace("gemm-dense-", "matmul-dense-");
    return buildGemmArm(rust, GEMM_SHAPES[shapeKey], seeds);
  }
  if (armKey === "fir") return buildFirArm(rust, seeds, size);
  if (armKey === "conv2d") return buildConv2dArm(rust, CONV_SHAPES[opId], seeds);
  if (armKey === "mixed-f16") return buildMixedArm(rust, "f16", seeds);
  if (armKey === "mixed-bf16") return buildMixedArm(rust, "bf16", seeds);
  if (armKey === "fft") return buildFftArm(rust, FFT_SIZES[opId], seeds);
  if (armKey.startsWith("lin-")) {
    const shape = { kind: armKey.startsWith("lin-lu") ? "lu" : "chol", m: LIN_BY_CELLS[size].m };
    return shape.kind === "lu" ? buildLuArm(rust, shape, seeds) : buildCholArm(rust, shape, seeds);
  }
  return null;
}

function buildLuArm(rust, shape, seeds) {
  const m = shape.m;
  const spd = makeSpd(m, seeds.a);
  const aOff = rust.alloc(m * m * 8);
  const bOff = rust.alloc(m * 8);
  rust.f64(aOff, m * m).set(spd.a);
  fillFloat(rust.f64(bOff, m), m, seeds.b);
  const aWork = rust.alloc(m * m * 8);
  const bWork = rust.alloc(m * 8);
  const xWork = rust.alloc(m * 8);
  const ex = rust.exports;
  return {
    run: (reps) => {
      ex.rk_lu_solve_f64(aOff, bOff, aWork, bWork, xWork, m, reps);
      return rust.result();
    },
    note: `LU (partial pivot) + solve ${m}x${m}, per-rep restore inside the window`,
  };
}

function buildCholArm(rust, shape, seeds) {
  const m = shape.m;
  const spd = makeSpd(m, seeds.a);
  const aOff = rust.alloc(m * m * 8);
  const bOff = rust.alloc(m * 8);
  rust.f64(aOff, m * m).set(spd.a);
  fillFloat(rust.f64(bOff, m), m, seeds.b);
  const lWork = rust.alloc(m * m * 8);
  const yWork = rust.alloc(m * 8);
  const xWork = rust.alloc(m * 8);
  const ex = rust.exports;
  return {
    run: (reps) => {
      ex.rk_chol_solve_f64(aOff, bOff, lWork, yWork, xWork, m, reps);
      return rust.result();
    },
    note: `Cholesky L·Lᵀ + solve ${m}x${m}, per-rep build inside the window`,
  };
}

/** Every compute-heavy census row that names a Rust reference: answers
 * [{ familyId, op, size, cfgId, reps, seeds }] over the registry. */
export function rustArmRows(families) {
  const rows = [];
  for (const family of families) {
    if (family.probeFamily) continue;
    for (const op of family.rows) {
      if (!COMPUTE_HEAVY.has(op.opClass)) continue;
      for (const size of op.sizes) {
        const reps = typeof op.reps === "function" ? op.reps(size) : repsFor(size);
        rows.push({
          familyId: family.id,
          op: op.id,
          size,
          cfgId: `${family.id}.${op.id}@n${size}`,
          reps,
          seeds: seedsFor(family.id, op.id, size),
        });
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------- verify --

/** The house relative law (timing.verifyJs's spelling): the print's
 * own rounding and the fft twiddles' ulps ride 1e-6 relative. */
function agree(a, b) {
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
}

/** Verify one row's Rust arm against its JS twin: one run each at the
 * row's real rep count, the ck/cell pair judged under the 1e-6 law.
 * Answers { ok, ck: {rust, js}, cell: {rust, js}, note, failures }. */
export function verifyRow(rust, op, row) {
  const setup = op.js(row.size, row.seeds);
  const js = setup.run(row.reps);
  const arm = buildRustArm(rust, row.familyId, row.op, row.size, row.seeds);
  if (!arm) return { ok: false, skipped: true, note: "no Rust arm mapped", failures: [] };
  const rk = arm.run(row.reps);
  const failures = [];
  if (!Number.isFinite(rk.ck) || !agree(rk.ck, js.ck)) {
    failures.push({ field: "ck", rust: rk.ck, js: js.ck });
  }
  // cnt is 0 on every compute-heavy row; the cell pair rides the same
  // law when the twin answers a real one (the linalg/mixed rows pin
  // the cell literal 0 on both sides).
  const jsCell = js.cell ?? 0;
  const rkCell = rk.cell ?? 0;
  if (!agree(rkCell, jsCell)) {
    failures.push({ field: "cell", rust: rkCell, js: jsCell });
  }
  return { ok: failures.length === 0, ck: { rust: rk.ck, js: js.ck }, cell: { rust: rkCell, js: jsCell }, note: arm.note, failures };
}

// ---------------------------------------------------------- timing --

/** Measure one row's Rust arm under the census's V8 law: warm-up
 * passes, then min-of-rounds interleaved with a calibration reading
 * between rounds, a round past the burst bar poisoned (named, never
 * counted, retried up to two extra passes). The timed unit is the
 * export call alone (the fill sits outside it, except the FFT row
 * where the census's own basis keeps it inside). Answers the row's
 * { minMs, rounds, attempts } or null when no arm maps. */
export function measureRow({ rust, op, row, rounds, warmups, calibrate, log = () => {} }) {
  const arm = buildRustArm(rust, row.familyId, row.op, row.size, row.seeds);
  if (!arm) return null;
  const roundsRecord = [];
  const mins = { ms: Infinity };
  let healthy = 0;
  let attempts = 0;
  const maxAttempts = rounds + 2;
  while (healthy < rounds && attempts < maxAttempts) {
    const cal = calibrate();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    attempts += 1;
    const round = { i: attempts, cal: Number(cal.ratio.toFixed(3)), poisoned };
    if (attempts <= warmups) {
      arm.run(row.reps);
      round.warmup = true;
      roundsRecord.push(round);
      continue;
    }
    const t0 = performance.now();
    arm.run(row.reps);
    const ms = performance.now() - t0;
    round.ms = ms;
    roundsRecord.push(round);
    if (!poisoned && ms < mins.ms) mins.ms = ms;
    log(`    ${row.cfgId}: rust round ${attempts}: cal ${cal.ratio.toFixed(2)}${poisoned ? " POISONED" : ""} ${ms.toFixed(3)}ms`);
  }
  return { ...mins, rounds: roundsRecord, healthyRounds: healthy, attempts, note: arm.note };
}

// ------------------------------------------------------------- CLI --

/** The standalone verification: every compute-heavy census row's Rust
 * arm against its JS twin. Prints one line per row and a tally; exits
 * 0 when every mapped row agrees (unmapped rows report as absent —
 * they keep their `reference pending` contract state). */
export function verifyAll({ wasmPath, families, log = (m) => process.stdout.write(`${m}\n`) }) {
  const rust = loadRustArms(wasmPath);
  if (!rust) {
    log("SKIP: the prebuilt Rust module is missing (build lab/rust first)");
    return 3;
  }
  const rows = rustArmRows(families);
  log(`rust reference verify: ${rows.length} compute-heavy readings against ${rust.path}`);
  log(`  module sha256 ${rust.sha256}`);
  let ok = 0;
  let bad = 0;
  let absent = 0;
  for (const row of rows) {
    const op = families.find((f) => f.id === row.familyId).rows.find((r) => r.id === row.op);
    const v = verifyRow(rust, op, row);
    if (v.skipped) {
      absent += 1;
      log(`  ABSENT ${row.cfgId} (no Rust arm mapped — the row stays reference pending)`);
      continue;
    }
    if (v.ok) {
      ok += 1;
      log(`  OK     ${row.cfgId} ck rust=${v.ck.rust} js=${v.ck.js}`);
    } else {
      bad += 1;
      for (const f of v.failures) {
        log(`  FAIL   ${row.cfgId} ${f.field} rust=${f.rust} js=${f.js}`);
      }
    }
  }
  log(`RUST-REF verify rows=${rows.length} ok=${ok} fail=${bad} absent=${absent}`);
  return bad === 0 ? 0 : 1;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const needle = process.argv[2];
  const { buildFamilies } = await import("./registry.mjs");
  let families = buildFamilies().filter((f) => !f.probeFamily);
  if (needle) families = families.filter((f) => f.id.includes(needle));
  process.exit(verifyAll({ families }));
}
