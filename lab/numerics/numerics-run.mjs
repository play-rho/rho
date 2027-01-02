#!/usr/bin/env node
/**
 * The unified numerical harness's ONE command: re-take every record.
 *
 *   node lab/numerics/numerics-run.mjs
 *     [--records census,reference,boundary]   (default: all three)
 *     [--out-dir lab/results]                 (default)
 *     [--rounds 3]                            (V8 healthy rounds per config)
 *     [--wasmtime-rounds 2]
 *     [--sweep none|representatives|all]      (default: representatives —
 *                  the small/medium/tail sizes ride the V8 leg for the
 *                  family representatives; `all` widens to every row)
 *     [--skip-wasmtime] [--skip-rust] [--skip-boundary]
 *     [--only substr]                         (re-take a subset by name)
 *     [--rows needle,needle]                  (the merge form: re-take the named
 *                  rows and merge them into the census record already at the
 *                  output path — the census record alone; every other row and
 *                  the consumer section stay the base record's, the header
 *                  re-stamps from this take, the contract regenerates over
 *                  the whole record)
 *     [--force]                               (rebuild the Rust reference)
 *
 * The census record: every row of the operation table (the whole public
 * kernel + ndarray surface in the tree today, plus the FFT compute row),
 * every row at its bulk size on both engines (rho default build, rho at
 * features=[], the in-driver plain twin, the JS TypedArray arm, the Rust
 * reference where one exists), the representatives at the small/medium/
 * tail sweep on the V8 leg. After the measurements the contract table is
 * GENERATED: each row's floors (parity, acceleration or the copy
 * multiple, the Rust band, the small-array ratio) with their readings,
 * verdicts, and — for every missed promise floor — the compiler gaps the
 * arm deltas name, filed from the gap catalog by the one classifier
 * (lab/numerics/gapfile.mjs, the same function the drift guard
 * re-derives with). A promise row that misses and has no gap filed
 * against it is itself a finding: the take writes the record (the
 * finding's evidence) and then FAILS — a non-zero exit naming the
 * finding. An unclassifiable miss reds the take; it never passes
 * silently as "unfiled". The same exit law carries the wall law: a
 * reading whose wall is not a positive finite number is a broken
 * reading, never a data point (the clocked timestamp's sign-seam class
 * — the census's wasmtime legs once rode negative scalar walls), and
 * the take fails naming the row, engine, size, arm and reading.
 *
 * The reference record: the three abstraction-tax shapes on both
 * engines. The boundary record: the host boundary's copy and view
 * directions, in and out. The consumer section rides the census record
 * under the one consumer definition (see consumers.mjs).
 *
 * Everything runs under the memory-bounded runner (the repo's law):
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout <seconds> -- node lab/numerics/numerics-run.mjs
 */

import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";

import { ROWS } from "./table.mjs";
import { CONSUMERS } from "./consumers.mjs";
import {
  makeRecord,
  stampBaselines,
  buildContract,
  rowId,
  ratioOf,
  copyRefKeyFor,
  treeCommit,
  floorBarFor,
} from "./schema.mjs";
import {
  armSources,
  compileDriver,
  plainDriverSource,
  clockedDriverSource,
  takeV8,
  takeWasmtime,
  detectWasmtime,
  ensureDir,
  parseCk,
  REPO,
} from "./harness.mjs";
import { classifyGaps, brokenReadings } from "./gapfile.mjs";
import { takeThreadsRow, threadsWorkloadKey } from "./threads-leg.mjs";
import { buildReference } from "./rustref.mjs";
import { takeReference } from "./reference.mjs";
import { takeBoundaryRecord } from "./boundary.mjs";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { repoDependencyTable } from "../../tools/package-catalog.mjs";

const LAB = fileURLToPath(new URL(".", import.meta.url));

const args = parseArgs({
  options: {
    records: { type: "string", default: "census,reference,boundary" },
    "out-dir": { type: "string", default: join(REPO, "lab/results") },
    rounds: { type: "string", default: "3" },
    "wasmtime-rounds": { type: "string", default: "2" },
    sweep: { type: "string", default: "representatives" },
    "skip-wasmtime": { type: "boolean", default: false },
    "skip-rust": { type: "boolean", default: false },
    "skip-boundary": { type: "boolean", default: false },
    // The census's consumer section: skipped by a pilot leg (--only with
    // no consumers in scope) so a wiring pilot pays no consumer wall.
    // Never set by the full take.
    "skip-consumers": { type: "boolean", default: false },
    // The named skip: when a machine's wasmtime cannot ride the take,
    // the reason the record stamps is the real one, never a bare
    // "--skip-wasmtime". The one divergence this harness hit — this
    // machine's wasmtime disagreeing with V8 on the cmath mac rows'
    // bits — was CURED at the rows' own spelling: the accumulating
    // `*Into` multiply-accumulate passes never refilled their
    // accumulator, so the checksum was rep-dependent and the wasmtime
    // leg's scaled rep ladder answered a different integer than the V8
    // leg's; the per-pass refill (table-cmath.mjs's `refill`) makes the
    // checksum rep-independent and both engines ride (a divergence is a
    // bug — its record names the leg that carried it).
    "wasmtime-note": { type: "string", default: "" },
    only: { type: "string", default: "" },
    // The quiet re-take's merge form: re-take ONLY the rows the needles
    // name (the same rowId/module substring match --only reads) and
    // merge them into the census record already at the output path —
    // the named rows' blocks update in place, every other row, the copy
    // references the named rows' joins re-measure, and the consumer
    // section stay the base record's, the header re-stamps from THIS
    // take (the date, the tree slot the freshness law reads, the load
    // average, the machine block, the baselines), and the contract
    // regenerates over the WHOLE merged record through the same
    // derivation the full take runs (the gate's drift and coverage laws
    // re-derive exactly). The exit laws are the full take's: broken
    // readings and unfiled misses fail the take with the merged record
    // on disk as the finding's evidence. The record never loses a
    // measured size to the filter: a merge whose take would drop a
    // stored sweep size fails before writing.
    rows: { type: "string", default: "" },
    force: { type: "boolean", default: false },
    "compiler-version": { type: "string", default: "" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WT_ROUNDS = Number(args.values["wasmtime-rounds"]);
const SWEEP = args.values.sweep;
const ONLY = args.values.only
  ? args.values.only.split(",").map((s) => s.trim()).filter(Boolean)
  : [];
const ROWS_NEEDLES = args.values.rows
  ? args.values.rows.split(",").map((s) => s.trim()).filter(Boolean)
  : [];
const MERGE = ROWS_NEEDLES.length > 0;
if (MERGE && ONLY.length) {
  throw new Error("numerics-run: --rows and --only are exclusive — --rows merges into the census record at the output path, --only takes a standalone subset record");
}
if (MERGE) {
  const extra = args.values.records.split(",").map((s) => s.trim()).filter((w) => w && w !== "census");
  if (extra.length) {
    throw new Error(
      `numerics-run: --rows merges the census record alone — the requested records (${extra.join(", ")}) have no merge form; drop them from --records`,
    );
  }
}
const SKIP_WASMTIME = args.values["skip-wasmtime"];
const SCOPES = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();

const compilerMod = await import(new URL("../../packages/compiler/dist/src/index.js", import.meta.url).href);
const compilerVersion =
  args.values["compiler-version"] ||
  `${compilerMod.name ?? "@play-rho/compiler"} ${compilerMod.version ?? "workspace"}`;

const wasmtimeBin = SKIP_WASMTIME ? null : detectWasmtime();
const reference = args.values["skip-rust"]
  ? { present: false, reason: "--skip-rust" }
  : await buildReference({ force: args.values.force });
if (!reference.present) {
  console.warn(`numerics-run: the Rust reference is absent — ${reference.reason}`);
}

function filtered(rows, needles) {
  const list = needles ?? ONLY;
  if (!list.length) return rows;
  return rows.filter((r) => list.some((s) => rowId(r).includes(s) || r.module.includes(s)));
}

/** The size key a config carries (the shape's own entries, stable order). */
function sizeKeyOf(shape) {
  return Object.entries(shape)
    .filter(([k]) => !["bulk", "leg", "tail", "nonsquare", "remainder"].includes(k))
    .map(([k, v]) => `${k}=${v}`)
    .join(",");
}

// ---------------------------------------------------------- configs ----

function bulkShapes(row) {
  const shapes = [];
  switch (row.family) {
    case "gemm":
    case "mixed":
      shapes.push({ m: 64, k: 64, n: 64 });
      break;
    case "fft":
      shapes.push({ points: 4096 }, { points: 65536 });
      break;
    case "convolution":
      shapes.push(row.op === "convolveF64" ? { n: 4096 } : { h: 64, w: 64, k: 3 });
      break;
    case "dense":
      shapes.push(row.op === "matmul" ? { m: 64, k: 64, n: 64 } : { n: 4096 });
      break;
    default:
      shapes.push({ n: 4096 });
  }
  return shapes.map((s) => ({ ...s, bulk: true, leg: "both" }));
}

/** The V8-only extra shapes the representatives ride: the small/medium
 * sweep, the 2050 tail, and the 2-D families' nonsquare/remainder/bulk
 * cubes. The matmul-class families also ride an 8-cube (the small-array
 * floor's smallest harness size for the matmul class). */
function extraShapes(row, sweep) {
  if (sweep === "none") return [];
  const rep = sweep === "all" || row.smalls;
  if (!rep) return [];
  let shapes;
  switch (row.family) {
    case "gemm":
    case "mixed":
      shapes = [
        { m: 128, k: 128, n: 128, leg: "both" },
        { m: 100, k: 64, n: 96, nonsquare: true },
        { m: 33, k: 17, n: 9, remainder: true },
        { m: 8, k: 8, n: 8 },
      ];
      break;
    case "fft":
      shapes = [{ points: 1024 }, { points: 64 }];
      break;
    case "convolution":
      shapes = [
        { h: 128, w: 128, k: 3, leg: "both" },
        { h: 96, w: 64, k: 3, nonsquare: true },
      ];
      break;
    case "dense":
      shapes = row.op === "matmul" ? [{ m: 128, k: 128, n: 128, leg: "both" }] : [];
      break;
    default:
      shapes = [8, 16, 64, 128, 1000, 2050, 4095].map((n) => ({ n }));
  }
  return shapes.map((s) => ({ ...s, leg: s.leg ?? "v8" }));
}

/** Reps so one run lands around a millisecond on V8 (the fill and the
 * checksum ride every run identically on every arm); the wasmtime leg
 * scales up so the clocked reading clears the clock's jitter. */
function repsFor(row, shape, engine) {
  let mult = 40;
  let reps;
  if (row.family === "gemm" || row.family === "mixed" || (row.family === "dense" && row.op === "matmul")) {
    const m = shape.m ?? 64;
    reps = m >= 128 ? 3 : 8;
    mult = m >= 128 ? 10 : 30;
  } else if (row.family === "fft") {
    const points = shape.points ?? 4096;
    reps = points >= 65536 ? 1 : 8;
    mult = points >= 65536 ? 2 : 30;
  } else if (row.family === "convolution") {
    const h = shape.h ?? 64;
    reps = h >= 128 ? 15 : 50;
    mult = 20;
  } else {
    const n = shape.n ?? 4096;
    reps = Math.max(40, Math.min(20000, Math.round(1638400 / Math.max(n, 1))));
  }
  if (engine === "wasmtime" && !row.repsLocked) {
    reps = Math.max(reps, Math.round(reps * mult));
  }
  return reps;
}

// ------------------------------------------------------------- arms ----

/** The clocked wasmtime spelling of one row's arms (the library arm and
 * its features=[] scalar twin — the floors' arms; the plain-loop twin's
 * wrapper-chain diagnosis rides the V8 leg, and the wasmtime gap
 * predicates fall back to the V8 leg's plain delta when the engine's own
 * plain arm is absent). The config's own keys fill the drivers' size
 * tokens (the rho interpolation tokens stay for the language's runtime
 * interpolation). */
function clockedArms(row, shape, cfgWt, plant) {
  const spell = (passBody) =>
    clockedDriverSource({
      imports: row.driver.imports,
      helper: row.driver.helper,
      init: row.driver.init,
      passBody,
      sumLines: row.driver.sum(shape),
    }).replace(/\$\{(\w+)\}/g, (whole, key) => (cfgWt[key] !== undefined ? String(cfgWt[key]) : whole));
  const libBuild =
    plant === "scalar-for-accelerated" ? { features: [] } : undefined;
  const scalarBuild = plant === "accelerated-for-scalar" ? undefined : { features: [] };
  return {
    kernels: { wasm: compileDriver(spell(row.driver.libPass(shape)), `wt-${rowId(row)}-kernels`, libBuild) },
    scalar: { wasm: compileDriver(spell(row.driver.libPass(shape)), `wt-${rowId(row)}-scalar`, scalarBuild) },
  };
}

// =====================================================================
// The census record
// =====================================================================

async function takeCensus(rows, merge) {
  const record = makeRecord("census", {
    supersedes: [
      "lab/results/numerics-census.json (the 2026-12-29 landing take — its --sweep none named the small/medium sweep's absence; this take carries the full sweep and the rows the committed record predates: the reduction family and the threads-path rows)",
      "lab/results/kernels.json (the kernels three-way V8 record)",
      "lab/results/kernels-engines.json (the kernels three-way both-engines record)",
      "lab/results/kernelsbytes.json, kernelsconv.json, kernelsgemm.json (the per-family records)",
      "lab/results/ndarray.json (the ndarray convenience record)",
      "lab/results/simd-library.json (the audio/dsp pair record)",
      "lab/results/kernelcons.json, lab/results/nnmig.json (the two divergent consumer records)",
    ],
    method:
      "lab/numerics/numerics-run.mjs — the census: every row of the operation table (the whole public kernel + ndarray surface in the tree today, plus the FFT compute row) measured as: the library call under the default build (the accelerated arm), the SAME driver under features:[] (the SIMD-off twin; the arms are bit-identical by construction and the run proves it), the in-driver plain-loop twin of the same work, the hand-written JS TypedArray arm riding the same V8 rounds (fround at every f32 rounding step — the conservative exact spelling: it can only make the JS baseline harder to beat), and for the compute rows the Rust-to-wasm reference (its own module and flags under baselines.rust; both engines). One timed run = one main() call = the fixed fill + reps passes + one checksum line; the checksum is the 64-bit wrapping sum of the raw element bit patterns of the LAST pass's output, byte-identical across every arm, build and engine — and the cumulative rows (whose passes evolve their state across passes: the complex mac rows, the in-place decay, the defilter add) carry repsLocked so both engines' legs run the SAME rep count, the like-with-like clause the cross-engine law reads under. The threads-path rows take their own leg: each family's serial / shared copy-free / copying-pool triple (numeric-surface section 20) in one threads module over the shared arena — instantiated in-process against one shared WebAssembly.Memory with two worker threads, the arms riding the same interleaved calibrated rounds at one rep count, the checksums read from the region cells against the JS replica of the kernel's exact association and re-proven at the config's rep count; the copying fold's per-worker order is that leg's own stated checksum; the wasmtime leg cannot carry a shared memory (the engine matrix's threads row), so these rows' readings are V8-row facts and the entries say so. Sizes: the bulk shapes both engines (elementwise 4096; gemm 64^3; convolution 64^2; the FFT 4096 and 65536), the small/medium/tail sweep (8, 16, 64, 128, 1000, 2050, 4095) and the nonsquare/remainder shapes on the V8 leg for the family representatives (--sweep all widens to every row; the 2-D families' second bulk cube rides both engines); the threads rows ride their section 20 shapes on the V8 leg alone",
    methodNote:
      "the copy multiple's baseline is the copyInto/copy row's own kernels arm at the same size and engine (the same bytes moved; a memory-bound row whose one pass moves a declared multiple of the size's bytes each way — the RGB plane pair's copyAt: 3, n pixels read and 3n bytes written — joins the copy measured at that width, the same take and protocols, so the baseline moves what the row moves); the contract below is GENERATED from the rows' readings — every miss on a promise floor carries the gaps the arm deltas and the vectorizer's own refusal remarks name, filed from the gap catalog by the one classifier (lab/numerics/gapfile.mjs), and a promise miss with no gap filed is the finding the take fails on (its exit status; the gate reds on it too). Taken on tree " +
      treeCommit() +
      " (the structured-SSA final pipeline — the record header's tree slot names the same commit mechanically and the release gate's freshness law reads it; the harness's own header strings are the only edits beside it, none of them pipeline source)" +
      (merge
        ? `; the --rows merge form re-took the rows ${ROWS_NEEDLES.join(", ")} in one window and merged them into this record in place — every other row, the copy references their joins read and the consumer section stay the base record's own, the header (date, tree, load average, machine, baselines) re-stamps from the merge take, and the contract regenerated over the whole record through the same derivation the full take runs`
        : ""),
  });
  stampBaselines(record, {
    compilerVersion,
    wasmtime: wasmtimeBin
      ? {
          version: wasmtimeBin,
          flags:
            "wasmtime run (the clocked protocol: the module reads the WASI preview1 monotonic clock around its rep loop and prints ms= ahead of the checksum; the process spawn never enters the reading)",
        }
      : {
          present: false,
          reason:
            args.values["wasmtime-note"] ||
            "no wasmtime on PATH (or --skip-wasmtime): the wasmtime legs are skipped, the V8 legs carry the record — the sweep's skip law, named",
        },
    rust: reference.present
      ? { toolchain: reference.toolchain, targets: reference.targets, flags: reference.flags, crate: reference.crate }
      : { present: false, reason: reference.reason },
  });
  // The merge form: the header above re-stamped from THIS take; the
  // untouched surfaces ride the base record — every row the needles do
  // not name, the copy references (the named copy rows overwrite their
  // own keys as the loop measures them, every other key stays), and the
  // consumer section (the merge re-measures rows, never consumers).
  const rowsOut = merge ? merge.rows : {};
  const copyRefs = merge ? { ...(merge.copyReferences ?? {}) } : {};
  if (merge && merge.consumers !== undefined) {
    record.consumers = merge.consumers;
  }
  const threadsEntries = new Map();
  let index = 0;

  for (const row of rows) {
    index += 1;
    const id = rowId(row);
    // The pending rows: recorded with their marker and an empty sizes
    // block — a named absence the contract carries as verdict
    // "unmeasured", never a measured nothing.
    if (row.pendingArms) {
      rowsOut[id] = {
        family: row.family,
        module: row.module,
        op: row.op,
        dtype: row.dtype,
        class: row.class,
        bound: row.bound,
        floors: row.floors,
        pendingArms: row.pendingArms,
        ...(row.note !== undefined ? { note: row.note } : {}),
        sizes: {},
      };
      console.log(`[${index}/${rows.length}] ${id}: PENDING — ${row.pendingArms}`);
      continue;
    }
    // The threads-path rows (table-threads.mjs): each family's
    // serial / shared copy-free / copying-pool triple measured by the
    // threads leg (threads-leg.mjs) — one threads module per family,
    // two workers against one shared WebAssembly.Memory, V8 only. The
    // reduction family's two rows ride ONE measured config (the
    // family's arms serve both rows; one process, one round set).
    if (row.threadsArms) {
      const key = threadsWorkloadKey(row);
      let entry = threadsEntries.get(key);
      let rode = false;
      if (!entry) {
        entry = await takeThreadsRow(row, { rounds: ROUNDS, warmups: 2 });
        threadsEntries.set(key, entry);
      } else {
        rode = true;
      }
      rowsOut[id] = {
        family: row.family,
        module: row.module,
        op: row.op,
        dtype: row.dtype,
        class: row.class,
        bound: row.bound,
        floors: row.floors,
        ...(row.note !== undefined ? { note: row.note } : {}),
        sizes: {
          [entry.sizeKey]: rode
            ? {
                ...entry,
                familyRide:
                  "the family's triple measured once (one threads module, one process, one round set) and recorded on both rows of the family",
              }
            : entry,
        },
      };
      console.log(
        `[${index}/${rows.length}] ${id}@${entry.sizeKey}: threads triple ${JSON.stringify(entry.minMs)} ratios ${JSON.stringify(entry.ratios)} ${entry.checksum}${rode ? " (the family's shared config)" : ""}`,
      );
      continue;
    }
    const sizes = {};
    const shapes = [...bulkShapes(row), ...extraShapes(row, SWEEP)];
    for (const shape of shapes) {
      const sizeKey = sizeKeyOf(shape);
      const repsV8 = repsFor(row, shape, "v8");
      const cfg = { name: `${id}@${sizeKey}`, reps: repsV8, ...shape };
      const arms = armSources(row, shape, undefined);
      const v8Arms = {
        kernels: arms.kernelsArm,
        scalar: arms.scalarArm,
        plain: arms.plainArm,
        ...(row.jsRun ? { js: { js: row.jsRun(cfg) } } : {}),
      };
      const v8 = await takeV8(cfg, v8Arms, { rounds: ROUNDS, warmups: 3 });

      const entry = {
        shape,
        sizeKey,
        bulk: !!shape.bulk,
        leg: shape.leg,
        engines: {},
        reps: repsV8,
        checksum: v8.checksum,
        minMs: v8.minMs,
        rounds: v8.rounds,
        healthyRounds: v8.healthyRounds,
        attempts: v8.attempts,
        calibrationRatios: v8.calibrationRatios,
      };

      // The Rust reference arm on V8 (in-process, import-free module):
      // the checksum law first, then min of 3 direct timed calls.
      if (reference.present && row.rust) {
        const rustArgs = row.rust.shape(cfg);
        const { instance } = await WebAssembly.instantiate(reference.unknown, {});
        const fn = instance.exports[row.rust.export];
        if (typeof fn !== "function") {
          throw new Error(`${cfg.name}: the Rust reference does not export ${row.rust.export}`);
        }
        const ck = BigInt.asIntN(64, fn(...rustArgs)).toString();
        if (ck !== parseCk(v8.checksum)) {
          throw new Error(
            `${cfg.name}: the Rust reference's checksum disagrees — ${ck} vs ${v8.checksum} (a divergence is a bug, not a rounding story)`,
          );
        }
        let rustMin = Infinity;
        for (let r = 0; r < 3; r++) {
          const t0 = performance.now();
          fn(...rustArgs);
          rustMin = Math.min(rustMin, performance.now() - t0);
        }
        entry.rustV8MinMs = Number(rustMin.toFixed(3));
        entry.rustExport = row.rust.export;
      }

      // The wasmtime leg: the both-engines shapes, the clocked spelling,
      // the rho arms plus the Rust reference's clocked export.
      if (!SKIP_WASMTIME && wasmtimeBin && shape.leg === "both") {
        const repsWt = repsFor(row, shape, "wasmtime");
        const prepared = clockedArms(row, shape, { ...cfg, reps: repsWt }, undefined);
        if (reference.present && row.rust) {
          const rustArgs = row.rust.shape(cfg);
          prepared.rust = {
            wasm: reference.wasip1,
            argv: ["wasmtime", "run", "--invoke", row.rust.export.replace(/_timed$/, "_clocked"), "<module>", ...rustArgs.map(String)],
          };
        }
        const wt = await takeWasmtime(cfg, prepared, { rounds: WT_ROUNDS });
        if (parseCk(v8.checksum) !== parseCk(wt.checksum)) {
          throw new Error(`${cfg.name}: the cross-engine bit law fails — V8 ${v8.checksum} vs wasmtime ${wt.checksum}`);
        }
        entry.engines.wasmtime = { reps: repsWt, minMs: wt.minMs, rounds: wt.rounds };
        entry.repsWasmtime = repsWt;
      }

      sizes[sizeKey] = entry;
      // The copy multiple's baseline: the copyInto/copy row of the same
      // module family and dtype at the same size. The cmath family's copy
      // ops carry the row-width suffix (copyIntoC128/copyC128/…), so the
      // predicate keys on the copy shape, not the exact names — the last
      // copy row in table order wins the key, the allocating call (the
      // vector families' own law).
      if (row.op === "copyInto" || row.op === "copy" || row.op.startsWith("copyInto") || row.op.startsWith("copy")) {
        copyRefs[`${row.module}@${row.dtype}@${sizeKey}`] = {
          v8: v8.minMs.kernels,
          wt: entry.engines.wasmtime?.minMs?.kernels,
        };
      }
      // The declared widened reference: a memory-bound row whose one pass
      // moves `copyAt` times the size's bytes each way (the RGB plane
      // pair: n pixels read, 3n bytes written) declares the multiple on
      // the row, and its same-bytes baseline is the family copy op
      // measured at that width — same take, same protocols, and the
      // row's own rep counts, so the floor's ratio compares the same
      // reps of work on both sides exactly as the same-size keys do.
      // Without the widening the join reads a copy of a third of the
      // row's bytes and the floor's bar cannot hold for any spelling
      // (the algtail record's structural classification, now corrected
      // at the join).
      if (row.copyAt !== undefined && row.copyAt > 1 && row.floors?.includes("memoryBound") && shape.bulk) {
        const refKey = copyRefKeyFor(row, sizeKey);
        if (copyRefs[refKey] === undefined) {
          // The full table, not the take's filtered subset: a pilot leg
          // re-taking one plane row still finds the family's copy op to
          // measure its baseline from.
          copyRefs[refKey] = await measureWidenedCopyReference(ROWS, row, shape, repsV8, repsFor(row, shape, "wasmtime"), ROUNDS, WT_ROUNDS);
        }
      }
      console.log(`[${index}/${rows.length}] ${id}@${sizeKey}: ${JSON.stringify(v8.minMs)}`);
    }
    // The merge form's shape law: the fresh take must measure every size
    // the stored row carries — a merge that would silently drop a stored
    // sweep size is a narrower take than the record's own, and the
    // operator widens --sweep instead. The record never loses a measured
    // reading to a filter; the take fails here, before anything writes.
    if (merge) {
      const storedKeys = Object.keys(merge.rows?.[id]?.sizes ?? {});
      const freshKeys = new Set(Object.keys(sizes));
      const dropped = storedKeys.filter((k) => !freshKeys.has(k));
      if (dropped.length) {
        throw new Error(
          `${id}: the merge take measures ${Object.keys(sizes).join(", ") || "no sizes"} but the stored row carries ${dropped.join(", ")} — widen --sweep to the stored shape set; the record never loses a measured size to a filter`,
        );
      }
    }
    rowsOut[id] = {
      family: row.family,
      module: row.module,
      op: row.op,
      dtype: row.dtype,
      class: row.class,
      bound: row.bound,
      floors: row.floors,
      // The declaration rides the stored row: the gate's re-derivation
      // and every merge template join the same widened reference the
      // take measured; rows recorded before the declaration stay on the
      // same-size join their take rode.
      ...(row.copyAt !== undefined ? { copyAt: row.copyAt } : {}),
      ...(row.reason !== undefined ? { reason: row.reason } : {}),
      ...(row.note !== undefined ? { note: row.note } : {}),
      sizes,
    };
  }

  record.rows = rowsOut;
  record.copyReferences = copyRefs;
  return record;
}

/**
 * The family copy op's kernels arm at the row's declared widened width —
 * the same bytes the row moves — measured under the census's own
 * protocols at the ROW's rep counts (the same reps the row's arms ride
 * on each engine, the like-with-like clause every memoryBound ratio
 * reads under): the V8 leg rides the calibrated interleaved rounds (the
 * SIMD and SIMD-off twins, their checksums agreeing), the wasmtime leg
 * the clocked spawn protocol, the cross-engine bit law enforced between
 * the legs. The last copy row in table order is the baseline, the same
 * precedence the same-size keys fill by.
 */
async function measureWidenedCopyReference(rows, row, shape, repsV8, repsWt, rounds, wtRounds) {
  const copyRow = [...rows]
    .reverse()
    .find((r) => r.module === row.module && r.dtype === row.dtype && (r.op === "copy" || r.op.startsWith("copy")));
  if (!copyRow) throw new Error(`${rowId(row)}: ${row.module} carries no copy op for the widened reference to measure`);
  const wide = { n: row.copyAt * shape.n, bulk: true, leg: "both" };
  const refKey = `${copyRow.module}@${copyRow.dtype}@${sizeKeyOf(wide)}`;
  const cfg = {
    name: `${rowId(copyRow)}@${sizeKeyOf(wide)} widened-ref`,
    reps: repsV8,
    ...wide,
  };
  const arms = armSources(copyRow, wide, undefined);
  const v8 = await takeV8(cfg, { kernels: arms.kernelsArm, scalar: arms.scalarArm }, { rounds, warmups: 3 });
  const ref = { v8: v8.minMs.kernels };
  if (!SKIP_WASMTIME && wasmtimeBin) {
    const prepared = clockedArms(copyRow, wide, { ...cfg, reps: repsWt }, undefined);
    const wt = await takeWasmtime(cfg, prepared, { rounds: wtRounds });
    if (parseCk(v8.checksum) !== parseCk(wt.checksum)) {
      throw new Error(
        `${cfg.name}: the widened copy reference's cross-engine bit law fails — V8 ${v8.checksum} vs wasmtime ${wt.checksum}`,
      );
    }
    ref.wt = wt.minMs.kernels;
  }
  console.log(
    `[widened-ref] ${refKey}: the same-bytes copy reference (copyAt=${row.copyAt}, the row's own reps ${repsV8}/${repsWt}) ${JSON.stringify(ref)}`,
  );
  return ref;
}

// ------------------------------------------------------- the contract --

/**
 * Derive every row's floor readings from the measured sizes, file the
 * gaps the arm deltas name through the one classifier
 * (lab/numerics/gapfile.mjs — the vectorizer's own refusal remarks ride
 * the record beside), and build the contract table. Generated, never
 * argued: each predicate reads the record's own numbers, and a miss the
 * deltas classify under no catalog class lands in `unfiledMisses` for
 * the take's exit law to fail on.
 */
export function deriveContract(record, vecRemarks) {
  const readings = [];
  /** The f32 gemm kernel's kernels-arm reading at a size and engine — the
   * mixed-precision fraction's baseline, joined from the matmulIntoF32
   * row the census measures beside (the same run, the same shape, the
   * same reps formula). */
  const f32BaseOf = (sizeKey, engine) => {
    const base = record.rows["kernels/gemm.matmulIntoF32-f32"];
    if (!base) return undefined;
    const entry = base.sizes[sizeKey];
    if (!entry) return undefined;
    return engine === "v8" ? entry.minMs?.kernels : entry.engines?.wasmtime?.minMs?.kernels;
  };
  /** The copy kernel's kernels-arm reading at a size and engine, from the
   * record's copy references (the memory-bound baseline's own map). */
  const copyBaseOf = (refKey, engine) => {
    const ref = record.copyReferences[refKey];
    if (!ref) return undefined;
    return engine === "v8" ? ref.v8 : ref.wt;
  };
  for (const [id, row] of Object.entries(record.rows)) {
    const bulkEntries = Object.values(row.sizes).filter((s) => s.bulk);
    for (const engine of ["v8", "wasmtime"]) {
      for (const entry of bulkEntries) {
        const ms = engine === "v8" ? entry.minMs : entry.engines.wasmtime?.minMs;
        if (!ms) continue;
        const sizeKey = entry.sizeKey;
        for (const floor of row.floors) {
          if (floor === "parity" && ms.js !== undefined && ms.scalar !== undefined) {
            readings.push({ row: id, floor, engine, sizeKey, ratio: ratioOf(ms.scalar, ms.js) });
          }
          if (floor === "acceleration" && ms.kernels !== undefined && ms.scalar !== undefined) {
            readings.push({
              row: id,
              floor,
              engine,
              sizeKey,
              // The SPEEDUP: the SIMD-off twin's time over the accelerated
              // arm's — the same guarded-over-baseline form every other
              // floor's ratio keeps, judged by holds >= 2.5. A walk that
              // did not widen reads ~1.0 and misses.
              ratio: ratioOf(ms.scalar, ms.kernels),
              higherIsBetter: true,
            });
          }
          if (floor === "memoryBound" && ms.kernels !== undefined) {
            // The declared widened baseline: a row carrying `copyAt` joins
            // the copy measured at that multiple of its size — the same
            // bytes the row moves — and a row without the declaration
            // joins the same-size reference exactly as before.
            const copyMs = copyBaseOf(copyRefKeyFor(row, sizeKey), engine);
            if (copyMs) {
              readings.push({
                row: id,
                floor,
                engine,
                sizeKey,
                ratio: ratioOf(ms.kernels, copyMs),
                copyBaseline: true,
              });
            }
          }
          if (floor === "storageConversion" && ms.kernels !== undefined) {
            // The copy of the larger byte side: every narrow-to-f32 and
            // f32-to-narrow conversion's larger side is the f32 side, so
            // the baseline is the f32 copy kernel at the same size.
            const copyMs = copyBaseOf(`kernels/vectorf32@f32@${sizeKey}`, engine);
            if (copyMs) {
              readings.push({
                row: id,
                floor,
                engine,
                sizeKey,
                ratio: ratioOf(ms.kernels, copyMs),
                copyBaseline: true,
                joinBase: `kernels/vectorf32.copyInto-f32@${sizeKey}`,
              });
            }
          }
          if (floor === "mixedFraction" && ms.kernels !== undefined) {
            const baseMs = f32BaseOf(sizeKey, engine);
            if (baseMs) {
              readings.push({
                row: id,
                floor,
                engine,
                sizeKey,
                ratio: ratioOf(ms.kernels, baseMs),
                joinBase: `kernels/gemm.matmulIntoF32-f32@${sizeKey}`,
              });
            }
          }
          if (floor === "rustBand" && engine === "v8" && entry.rustV8MinMs !== undefined && ms.kernels !== undefined) {
            readings.push({ row: id, floor, engine, sizeKey, ratio: ratioOf(ms.kernels, entry.rustV8MinMs) });
          }
        }
      }
    }
  }
  return finalizeContract(record, readings, vecRemarks);
}

function finalizeContract(record, readings, vecRemarks) {
  // The remarks land on the record BEFORE the filing: the classifier
  // reads the record's own stored form (`vecRemarks`), so the take's
  // filing and the drift guard's re-derivation read one source.
  record.vecRemarks = Object.fromEntries(vecRemarks.entries());
  // The small-array ratios (reported, not held-on): per row at its
  // smallest SWEEP size, V8 leg — the whole public call against the plain
  // in-driver twin at that size, in the same rounds. A row whose census
  // leg rode no sweep size (the bulk-only rows) carries no reading: the
  // floor is reported, not held-on, so the absence is stated, never
  // guessed by a bulk-size ratio that would measure nothing.
  for (const [id, row] of Object.entries(record.rows)) {
    const sweepEntries = Object.values(row.sizes).filter((s) => !s.bulk);
    if (sweepEntries.length === 0) continue;
    const smallest = sweepEntries.sort((a, b) => sortOrder(a) - sortOrder(b))[0];
    if (smallest.minMs.kernels !== undefined && smallest.minMs.plain !== undefined) {
      readings.push({
        row: id,
        floor: "smallArray",
        engine: "v8",
        sizeKey: smallest.sizeKey,
        ratio: ratioOf(smallest.minMs.kernels, smallest.minMs.plain),
      });
    }
  }

  // The gap filing for every miss: the ONE classifier
  // (lab/numerics/gapfile.mjs) reads the record's own arm deltas — the
  // engine's own plain arm when it is present, the V8 leg's plain delta
  // otherwise (the fallback names itself in the gap's engine) — and
  // files the gap-catalog classes they name. A promise miss the deltas
  // classify under no catalog class lands in `unfiledMisses` and the
  // take FAILS on it (the exit law below): an unclassifiable miss is a
  // finding, never a silent pass.
  for (const r of readings) {
    // The holds face reads the row-resolved bar (`floorBarFor` — the
    // family's small-array multiple, the dtype's mixed fraction, the
    // row-declared conversion bar), exactly what `buildContract`'s
    // verdict and the gate's drift law resolve: a floor judged against
    // the global value here files nothing on a miss whose bar is the
    // row's own, and the drift guard reds the unfiled cell.
    const bar = floorBarFor(r.floor, record.rows[r.row]);
    const holds = r.higherIsBetter ? r.ratio >= bar : r.ratio <= bar;
    if (holds) continue;
    r.gaps = classifyGaps(record, r);
  }

  const byRow = {};
  for (const r of readings) {
    (byRow[r.row] ??= []).push(r);
  }
  const contractRows = {};
  for (const [id, row] of Object.entries(record.rows)) {
    const floorsMeasured = (byRow[id] ?? []).map((r) => ({
      floor: r.floor,
      engine: r.engine,
      sizeKey: r.sizeKey,
      ratio: r.ratio,
      ...(r.higherIsBetter ? { higherIsBetter: true } : {}),
      ...(r.copyBaseline ? { copyBaseline: true } : {}),
      gaps: r.gaps ?? [],
    }));
    contractRows[id] = {
      family: row.family,
      module: row.module,
      op: row.op,
      dtype: row.dtype,
      class: row.class,
      bound: row.bound,
      floors: row.floors,
      // Whether the leg recorded any size for the row: the fact the
      // verdict rule (`contractVerdict`) splits the empty-floors case on
      // — a measured row carrying no promise floor is "no-promise", an
      // unmeasured one is "unmeasured".
      measured: Object.keys(row.sizes ?? {}).length > 0,
      floorsMeasured,
    };
  }
  record.contract = buildContract(contractRows);
  // The wall law, at the derivation's own door: a wall that is not a
  // positive finite number is a broken reading, never a data point —
  // the findings ride the contract beside the unfiled misses, the
  // take's exit law fails on them (main, below), and the gate's judge
  // re-derives them from a stored record's own walls.
  record.contract.brokenReadings = brokenReadings(record);
  return record;
}

function sortOrder(entry) {
  const s = entry.shape;
  return s.n ?? s.m ?? s.points ?? s.h ?? 0;
}

/** The vectorizer's own refusal remarks for every row's plain driver at
 * its bulk shape: the remarks name the reason a walk did not widen, and
 * the gap filing cites them. Diagnostic only — the compiled bytes are
 * identical with and without it. */
function collectVecRemarks(rows) {
  const map = new Map();
  for (const row of rows) {
    if (!row.driver) continue; // the pending rows carry no driver to report on
    for (const shape of bulkShapes(row)) {
      const sizeKey = sizeKeyOf(shape);
      const source = plainDriverSource({
        imports: row.driver.imports,
        helper: row.driver.helper,
        init: row.driver.init,
        passBody: row.driver.plainPass(shape),
        sumLines: row.driver.sum(shape),
      });
      try {
        const filled = source.replace(/\$\{(\w+)\}/g, (w, k) => (shape[k] !== undefined ? String(shape[k]) : w));
        const project = compilerMod.compileProject(filled, {
          path: `/numerics/vec/${rowId(row)}.rho`,
          scopes: SCOPES,
          resolve: RESOLVE,
          vectorizeReport: true,
        });
        if (project.result.ok && project.result.vectorizeReport) {
          const remarks = (project.result.vectorizeReport.remarks ?? [])
            .filter((rm) => !rm.vectorized)
            .map((rm) => ({ fn: rm.fn, reason: rm.reason ?? "unspecified refusal" }));
          if (remarks.length) map.set(`${rowId(row)}@${sizeKey}`, remarks);
        }
      } catch {
        // The remarks are diagnostic; a failed report ride changes nothing.
      }
    }
  }
  return map;
}

// =====================================================================
// The consumer section (rides the census record)
// =====================================================================

async function takeConsumers(record) {
  const consumers = {};
  for (const entry of CONSUMERS) {
    const cfg = { name: entry.name, reps: entry.repsV8, ...entry.shape };
    const cells = `${entry.shape.m * entry.shape.n}`;
    const arms = {};
    for (const side of ["migrated", "hand"]) {
      const spec = entry[side];
      arms[side] = {
        rho: {
          source: plainDriverSource({
            imports: spec.imports,
            helper: spec.helper,
            init: spec.init,
            passBody: spec.pass,
            sumLines: spec.sum(cells),
          }),
          build: undefined,
        },
      };
    }
    arms.js = { js: entry.jsRun(cfg) };
    const v8 = await takeV8(cfg, arms, { rounds: ROUNDS, warmups: 3 });
    const entryOut = {
      unit: entry.unit,
      path: entry.path,
      replaced: entry.replaced,
      shape: entry.shape,
      checksum: v8.checksum,
      minMs: v8.minMs,
      rounds: v8.rounds,
      calibrationRatios: v8.calibrationRatios,
      ratios: {
        "migrated over hand (default build)": ratioOf(v8.minMs.migrated, v8.minMs.hand),
        "migrated over js": ratioOf(v8.minMs.migrated, v8.minMs.js),
        "hand over js": ratioOf(v8.minMs.hand, v8.minMs.js),
      },
    };
    if (!SKIP_WASMTIME && wasmtimeBin) {
      const prepared = {};
      const repsWt = entry.repsWasmtime;
      for (const side of ["migrated", "hand"]) {
        const spec = entry[side];
        const clocked = clockedDriverSource({
          imports: spec.imports,
          helper: spec.helper,
          init: spec.init,
          passBody: spec.pass,
          sumLines: spec.sum(cells),
        }).replace(/\$\{(\w+)\}/g, (whole, key) => {
          const v = { ...cfg, reps: repsWt }[key];
          return v !== undefined ? String(v) : whole;
        });
        prepared[side] = { wasm: compileDriver(clocked, `${entry.name}-wt-${side}`) };
      }
      const wt = await takeWasmtime(cfg, prepared, { rounds: WT_ROUNDS });
      if (parseCk(v8.checksum) !== parseCk(wt.checksum)) {
        throw new Error(`${entry.name}: the cross-engine bit law fails`);
      }
      entryOut.wasmtime = { reps: repsWt, minMs: wt.minMs, rounds: wt.rounds };
    }
    consumers[entry.name] = entryOut;
    console.log(`consumer ${entry.name}: ${JSON.stringify(entryOut.ratios)}`);
  }
  record.consumers = {
    definition:
      "ONE consumer definition: the whole public call a consumer library spells today (its own shape guards, its own result construction, the substrate call it delegates to) against the whole pre-migration hand arm it replaced, spelled verbatim from the pre-migration unit sources (the #[cfg(simd)] walk and its #[cfg(not(simd))] twin), around the same public-call shape; both sides under both builds; the JS TypedArray twin of the whole call's work riding the same V8 rounds. Floors: the whole public call at or under the 1.10 parity bar against the JS loop that does the whole call's work, per engine, and at or under 1.10 against the hand arm it replaced. The older records' divergent consumer shapes (kernelcons' bare-core rows, the nn migration's whole-call rows) are superseded by this section's one definition",
    entries: consumers,
  };
  return record;
}

// =====================================================================
// main
// =====================================================================

// The main block runs only when this module IS the entry script: an
// importer (the contract re-derivation a record's own committed readings
// support) gets the exported derivation functions without launching a
// take.
const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;

if (isMain) {
const wanted = args.values.records.split(",").map((s) => s.trim()).filter(Boolean);
const outDir = ensureDir(args.values["out-dir"]);
const records = {};

// Each record is WRITTEN the moment it is complete: a later stage's
// crash never loses a sweep the run already carried (the take that hit
// the boundary bug lost a full 127-row census to the end-of-main write
// before this moved).
function writeRecord(name, record) {
  const path = join(outDir, name);
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${path}`);
}

if (wanted.includes("census")) {
  // The merge form's base: the census record already at the output path.
  // The file on disk is the thing the merge updates — a scratch take
  // copies the committed record into its --out-dir first, so the tree
  // stays clean until the take's own verdict is in hand.
  let merge = null;
  if (MERGE) {
    const outPath = join(outDir, "numerics-census.json");
    let base = null;
    try {
      base = JSON.parse(readFileSync(outPath, "utf8"));
    } catch (e) {
      throw new Error(
        `numerics-run: --rows merges into the census record at ${outPath}, which cannot be read (${e.message}) — copy the committed record into the output dir first (a scratch merge updates the copy, never the tree)`,
      );
    }
    if (base.record !== "census" || !base.rows || !base.contract) {
      throw new Error(`numerics-run: the merge base at ${outPath} is not a census record with rows and a contract`);
    }
    merge = base;
  }
  const rows = filtered(ROWS, MERGE ? ROWS_NEEDLES : undefined);
  // The vectorizer's remarks: the filtered rows' plain drivers report
  // fresh; the merge keeps the base record's stored remarks for every
  // untouched row and drops the re-taken rows' keys (the fresh
  // collection refills them — an arm that now vectorizes files no
  // remark, and a stale one must not survive the merge).
  let vecRemarks = collectVecRemarks(rows);
  if (merge) {
    const kept = new Map(Object.entries(merge.vecRemarks ?? {}));
    for (const row of rows) {
      const prefix = `${rowId(row)}@`;
      for (const k of [...kept.keys()]) {
        if (k.startsWith(prefix)) kept.delete(k);
      }
    }
    for (const [k, v] of vecRemarks) kept.set(k, v);
    vecRemarks = kept;
  }
  const record = await takeCensus(rows, merge);
  if (!args.values["skip-consumers"] && !merge) {
    await takeConsumers(record);
  }
  deriveContract(record, vecRemarks);
  records["numerics-census.json"] = record;
  writeRecord("numerics-census.json", record);
  // The wall law, in the take's own exit status (the same finding class
  // as an unfiled miss): a reading whose wall is not a positive finite
  // number measured nothing — a negative wall is the clock's seam
  // speaking (the clocked timestamp's sign seam class), a zero wall
  // measured no time. The record stays on disk (the finding's
  // evidence); the exit is the verdict — a broken reading reds the
  // take naming the row, engine, size, arm and reading, it never rides
  // into the contract as a data point.
  const broken = record.contract.brokenReadings ?? brokenReadings(record);
  if (broken.length) {
    for (const problem of broken) console.warn(`BROKEN READING: ${problem}`);
    console.warn(
      "the take FAILS: every wall must be a positive finite number — a negative or zero reading is a broken measurement, " +
        "never a data point; re-take the named rows (the record above is the finding's evidence)",
    );
    process.exit(1);
  }
  // The unfiled-miss law, in the take's own exit status: a promise row
  // that misses and has no gap filed against it is itself a finding.
  // The record stays on disk (the finding's evidence); the exit is the
  // verdict — an unclassifiable miss reds the take, it never passes
  // silently as "unfiled". A class the deltas demand but the gap
  // catalog does not carry is the finding's own message: the catalog
  // grows by a reviewed record change, never by a silent filing.
  if (record.contract.unfiledMisses.length) {
    console.warn(`UNFILED PROMISE MISSES (findings): ${JSON.stringify(record.contract.unfiledMisses)}`);
    console.warn(
      "the take FAILS: every promise miss must carry the gap filing its arm deltas name " +
        "(lab/numerics/gapfile.mjs, the gap catalog's six classes) — a miss no class names is a finding " +
        "for the catalog's owners (a reviewed record change: a new class or a bar refinement), never a silent pass",
    );
    process.exit(1);
  }
}
if (wanted.includes("reference")) {
  const record = makeRecord("reference", {
    supersedes: ["the 2026-12-27 one-off reference run (one machine's reading that motivated the shapes; not a lab/results record)"],
    method:
      "lab/numerics/reference.mjs — the three abstraction-tax shapes, re-taken on both engines under the unified harness: (1) the field-path tax (an element access through a struct field path in the loop against a local binding of the array, read-write and read-only), (2) the monomorphized-trait-call tax (a per-element call through a trait method with array arguments against direct access, the arrays bound to locals), (3) the parameter-bound tax (a loop bounded by a parameter against the same loop bounded by y.len()). Every shape carries its JS TypedArray twin, so the record also places each shape against the parity baseline. The arms ride the same rounds in one process (V8) or the same clocked-spawn protocol (wasmtime); the checksums are byte-identical across the arms per leg. The record is the A/B baseline every later compiler cure is judged by",
  });
  stampBaselines(record, {
    compilerVersion,
    wasmtime: wasmtimeBin
      ? { version: wasmtimeBin, flags: "wasmtime run (the clocked protocol)" }
      : { present: false, reason: "--skip-wasmtime or no wasmtime on PATH" },
    rust: reference.present ? { toolchain: reference.toolchain, flags: reference.flags } : { present: false, reason: reference.reason },
  });
  const ref = await takeReference({ rounds: ROUNDS, skipWasmtime: SKIP_WASMTIME || !wasmtimeBin });
  record.shapes = ref.shapes;
  const taxes = {};
  for (const [name, shape] of Object.entries(ref.shapes)) {
    const ms = shape.v8.minMs;
    if (name === "field-path-readwrite") taxes.fieldPathReadWrite = ratioOf(ms.fieldpath, ms.local);
    if (name === "field-path-readonly") taxes.fieldPathReadOnly = ratioOf(ms.fieldpath, ms.local);
    if (name === "mono-trait-call") taxes.monoTraitCall = ratioOf(ms.trait, ms.direct);
    if (name === "param-bound") taxes.paramBound = ratioOf(ms.param, ms.len);
  }
  record.taxes = taxes;
  records["numerics-reference.json"] = record;
  writeRecord("numerics-reference.json", record);
}
if (wanted.includes("boundary")) {
  const record = makeRecord("boundary", {
    supersedes: [],
    method:
      "lab/numerics/boundary.mjs — the host boundary: a large array in and out of the module by copy and by zero-copy view, over the module's own ABI surface (rho_abi_alloc/rho_abi_free and the 24-byte array object, the length at +12 and the INDIRECT data pointer at +20 — every view is built from the pointer the header carries, fresh per allocation). The ownership law the arms obey: a rich parameter is the callee's from the call on, so every pass into the module hands over a fresh array and no arm re-passes a pointer it already gave the module. The arms: in-copy (the bulk set through the header's data view beside the module call; the alloc door outside timing), in-view (the producer's fill outside timing; the timed crossing is the call alone), view-write (the whole producer pass: the alloc door and the write through the view, plus the call), out-copy (the module answers; the host copies out and releases), out-view (a Float32Array view over the answer's data pointer, reads through it, releases). The exactness law: every arm's scalar reading agrees with the arithmetic expectation (len cells of 1.25, exact in f32 at both sizes); live objects read 0 after the arms. V8 only — the boundary is a host-language shape; a wasmtime host would measure its own ABI, a different record",
  });
  stampBaselines(record, {
    compilerVersion,
    wasmtime: { present: false, reason: "the boundary is a JS-host measurement; no wasmtime leg exists for it" },
    rust: { present: false, reason: "the boundary is a JS-host measurement; no Rust arm exists for it" },
  });
  record.boundary = await takeBoundaryRecord({ skip: args.values["skip-boundary"] });
  records["numerics-boundary.json"] = record;
  writeRecord("numerics-boundary.json", record);
}

const contract = records["numerics-census.json"]?.contract;
if (contract) {
  const misses = Object.entries(contract.table).filter(([, r]) => r.verdict === "promise-miss");
  console.log(`census: ${Object.keys(contract.table).length} rows, ${misses.length} promise misses, ${contract.unfiledMisses.length} unfiled findings (an unfiled count above zero exited the take red at its census leg)`);
}
}
