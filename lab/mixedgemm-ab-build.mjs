#!/usr/bin/env node
/**
 * Builds lab/results/mixedgemm-ab.json — the mixed-gemm cure's A/B record —
 * from the pre-cure census (the base record at HEAD~1's census, tree
 * 69b9e0556) and the merged census the --rows take just wrote (the cure's
 * tree). Per dtype, per engine: the library arm's min wall per pass, the
 * same-shape f32 kernel's, the fraction, the declared fraction and the
 * contract's verdict. The ladder's variant faces and the phase probes
 * ride beside (lab/results/mixedgemm-ladder-<date>.json is the variant
 * record), and the float rows' honest wall carries its binding contracts.
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 300 -- node lab/mixedgemm-ab-build.mjs
 */

import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const REPS_V8 = 8;
const REPS_WT = 240;

const DTYPE = [
  ["kernels/mixed.gemmF16-f16", "f16", 0.75],
  ["kernels/mixed.gemmBf16-bf16", "bf16", 0.75],
  ["kernels/mixed.gemmF8e4m3-f8e4m3", "f8e4m3", 0.6],
  ["kernels/mixed.gemmF8e5m2-f8e5m2", "f8e5m2", 0.6],
  ["kernels/mixed.gemmI8-i8", "i8", 0.5],
  ["kernels/mixed.gemmI16-i16", "i16", 0.6],
];
const F32 = "kernels/gemm.matmulIntoF32-f32";
const SHAPE = "m=64,k=64,n=64";

function censusAt(rev) {
  const buf = execSync(`git show ${rev}:lab/results/numerics-census.json`, {
    cwd: ROOT,
    maxBuffer: 1 << 28,
  });
  return JSON.parse(buf.toString());
}

function face(row, f32Row, engine) {
  const s = row.sizes[SHAPE];
  const f = f32Row.sizes[SHAPE];
  const kernelsMs = engine
    ? s.engines[engine].minMs.kernels
    : s.minMs.kernels;
  const f32Ms = engine ? f.engines[engine].minMs.kernels : f.minMs.kernels;
  const reps = engine ? REPS_WT : REPS_V8;
  const perPassUs = (kernelsMs * 1000) / reps;
  const f32PerPassUs = (f32Ms * 1000) / reps;
  const rounds = engine ? s.engines[engine].rounds.length : s.rounds.length;
  const cal = engine ? null : s.calibrationRatios.slice(0, 3).map((r) => r.ratio);
  return {
    kernelsPerPassUs: Number(perPassUs.toFixed(2)),
    f32PerPassUs: Number(f32PerPassUs.toFixed(2)),
    fraction: Number((kernelsMs / f32Ms).toFixed(4)),
    checksum: s.checksum,
    rounds,
    ...(cal ? { calibrationRatiosSample: cal } : {}),
  };
}

const base = censusAt("HEAD~1");
const cured = JSON.parse(
  readFileSync(resolve(ROOT, "lab/results/numerics-census.json"), "utf8"),
);
const ladder = JSON.parse(
  readFileSync(
    resolve(ROOT, "lab/results/mixedgemm-ladder-2027-01-02.json"),
    "utf8",
  ),
);

const rows = {};
for (const [id, dtype, declared] of DTYPE) {
  const beforeRow = base.rows[id];
  const afterRow = cured.rows[id];
  const beforeF32 = base.rows[F32];
  const afterF32 = cured.rows[F32];
  const floors = (cured.contract.table[id] ?? {}).floors ?? {};
  const verdicts = {};
  for (const [fk, f] of Object.entries(floors)) {
    if (fk.startsWith("mixedFraction")) verdicts[fk] = { value: f.value, ratio: f.ratio, verdict: f.verdict };
  }
  rows[dtype] = {
    declared: declared,
    before: {
      tree: base.tree,
      v8: face(beforeRow, beforeF32, null),
      wasmtime: face(beforeRow, beforeF32, "wasmtime"),
    },
    after: {
      tree: cured.tree,
      v8: face(afterRow, afterF32, null),
      wasmtime: face(afterRow, afterF32, "wasmtime"),
    },
    contractMixedFractionFloors: verdicts,
  };
}

const record = {
  schema: "rho-numerics-ab/1",
  record: "mixedgemm-ab",
  date: cured.date,
  machine: cured.machine,
  loadAverageAtTake: cured.loadAverageAtStart,
  supersedes: [
    "lab/results/mixedgemm-ab.json (the 2026-12-30 decode-once A/B — its after face is this band's before; the file this record writes replaces it and its per-take full records mixedgemm-before.json / mixedgemm-after.json stay beside)",
  ],
  method:
    "the A/B reads the same-shape f32 gemm kernel (kernels/gemm.matmulIntoF32) measured BESIDE every row in the same take: BEFORE = the census at tree 69b9e0556 (the readings this lane's commit 417f317bd answers to), AFTER = the --rows merge take over the named rows (mixed.gemm needles + the f32 baseline) on the cure's tree; the V8 leg interleaves all arms in one process with the per-round calibration kernel poisoning bursty rounds, the wasmtime leg rotates clocked spawns; one timed run = one main() call = the fixed fill + reps passes + one checksum line, byte-identical across every arm, build and engine (the exactness law); the fraction is the row's wall over the f32 kernel's own in the same take",
  cure:
    "the signed small-integer rows' contiguous dot walk (mixed.rho gemmSmallDot over the SmallInt generics): the B pack builds by the byte-shuffle record network beside the scalar pair remainder, A rides a sixteen-byte-padded copy so every k quad engages the dots, and the dot steps widen to eight column pairs (one widening A load and two duplication shuffles per two quads feed sixteen dots); the record layout and the dot lane consumption are the shipped walk's own, so the outputs are the scalar tile's integers exactly (tests/kernels/mixed.test.rho pins the naive reference bit for bit); the float rows are UNCHANGED code — their walls are the contract's own (this record's walls field)",
  walls: {
    floatRows:
      "f16, bf16, f8e4m3, f8e5m2: the declared 0.5-0.75x fractions are unreachable under the accumulate-then-store contract on this instruction set. The binding contracts: (1) the accumulation is the p-ascending f32 chain over the DECODED values with one rounding per product and per add (numeric-surface section 16's accumulate-then-store; the all-pattern pins hold the walk to the naive decode-chain reference bit for bit), so a relaxed-simd fma — the only native widening the ISA offers — would change the pinned bits and is not legal; (2) every decode and encode is a kernels/convert call (the mixed unit's own law) — the f16/f8 lane ladders price ~18 and ~10 vector ops a quad and the walk owes one per input cell plus one per output cell; (3) the slice element windows admit no wide store for the narrow float storages, so the store narrows through four scalar stores a quad. The phase probes put the floor at decode ~9 us + multiply-and-store ~16-25 us against an f32 kernel at ~17-19 us per pass at the bulk shape — a fraction floor near 1.2-1.5x; the ladder's broadcast-A variants (bcast, bcastJ2, bcastK2) measured 2-4 percent and were not seated",
    integerRows:
      "i8, i16: the declared 0.5x/0.6x fractions are still above the seated readings (0.85/0.87 and 0.98/0.96 at the merge take). The remaining room: the dot's multiply-add rate is instruction-bound (the ladder's 4-quad-chunk i8 variant read 0.72 of the f32 kernel on V8 — the seated two-quad chunk trades a little of that back for a width-uniform walk), and the pack plus padded-A phases price ~2 us of the pass; a shape whose k and n grow amortizes both further",
  },
  ladder: {
    record: "lab/results/mixedgemm-ladder-2027-01-02.json",
    what:
      "per dtype, per engine: the shipped walk, the cure variants and the f32 baseline in one calibrated interleaved grid (the seat arms drive the real library calls; the probe shapes isolate the multiply, the decode and the pack phases)",
  },
  rows: rows,
};

const dest = resolve(ROOT, "lab/results/mixedgemm-ab.json");
writeFileSync(dest, `${JSON.stringify(record, null, 1)}\n`);
console.log(`record written to ${dest}`);
for (const [dtype, r] of Object.entries(rows)) {
  console.log(
    `${dtype}: fraction v8 ${r.before.v8.fraction} -> ${r.after.v8.fraction}, wasmtime ${r.before.wasmtime.fraction} -> ${r.after.wasmtime.fraction} (declared ${r.declared})`,
  );
}
