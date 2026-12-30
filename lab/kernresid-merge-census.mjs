#!/usr/bin/env node
/**
 * Splice this lane's filtered takes into the committed census record —
 * surgically: only the taken rows' sizes blocks, their contract entries,
 * the bytes copy reference, and the mappings those entries generate.
 *
 *   node lab/kernresid-merge-census.mjs
 *
 * Why surgical: the committed record is rho-numerics/1 — its threads
 * rows read "unmeasured" under the /1 verdict rule, and a wholesale
 * re-derivation under the /2 generator would flip them to "no-promise",
 * a schema semantics change outside this lane's scope. So the splice
 * rebuilds only the taken rows' contract entries (through the one
 * classifier, `classifyGaps`, and the catalog's own bar resolution —
 * never hand-filed), regenerates `gapToRows` from the merged table's
 * filings the way `gapToRowsDrift` re-derives it, recomputes
 * `unfiledMisses` and `brokenReadings`, and leaves every other row byte
 * for byte the committed take's own. The gate's drift laws judge the
 * result the same way they judge any stored record.
 *
 * The fresh readings ride the cured tree (the interleave3 local-table
 * walk, the magnitude seam) and the harness's masked clock seam — so the
 * spliced families' stale negative wasmtime walls read positive here,
 * and the committed record's brokenReadings shrink to the rows this
 * lane did not touch.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { classifyGaps, brokenReadings } from "./numerics/gapfile.mjs";
import { FLOORS, floorBarFor, ratioOf } from "./numerics/schema.mjs";

const CENSUS = new URL("../lab/results/numerics-census.json", import.meta.url).pathname;
const TAKES = [
  "lab/results/kernresid-bytes-after-calm/numerics-census.json",
  "lab/results/kernresid-magnitude-after/numerics-census.json",
];

const record = JSON.parse(readFileSync(CENSUS, "utf8"));
const table = record.contract.table;

// The catalog grows beside the filings: the widened-below-bar class is
// the classifier's own (gapfile.mjs files it; the suite pin proves it)
// and the committed record's catalog block predates the reviewed record
// change that added it — the fresh take's catalog entry lands here
// verbatim (lab/results/cmath-ab/retake-2026-12-31/numerics-census.json,
// the class's own law text), so the merged record's filings name classes
// its catalog carries.
record.gapCatalog ??= {};
if (!record.gapCatalog["widened-below-bar"]) {
  record.gapCatalog["widened-below-bar"] = JSON.parse(readFileSync(
    new URL("../lab/results/cmath-ab/retake-2026-12-31/numerics-census.json", import.meta.url).pathname,
    "utf8",
  )).gapCatalog["widened-below-bar"];
  console.log("merge: the gap catalog grew by widened-below-bar (the classifier's own class, the committed block predates it)");
}

/** The one reading rule per floor (numerics-run's own ratios), applied
 * to the spliced rows' fresh sizes at their bulk shape. Returns the
 * judged floor entries keyed `floor:engine:sizeKey`. */
function judgedFloors(row) {
  const out = {};
  const bulk = Object.values(row.sizes).filter((s) => s.bulk);
  for (const entry of bulk) {
    const sizeKey = entry.sizeKey;
    for (const engine of ["v8", "wasmtime"]) {
      const ms = engine === "v8" ? entry.minMs : entry.engines?.wasmtime?.minMs;
      if (!ms) continue;
      for (const floor of row.floors) {
        let ratio;
        const extra = {};
        if (floor === "parity" && ms.js !== undefined && ms.scalar !== undefined) {
          ratio = ratioOf(ms.scalar, ms.js);
        } else if (floor === "acceleration" && ms.kernels !== undefined && ms.scalar !== undefined) {
          ratio = ratioOf(ms.scalar, ms.kernels);
          extra.higherIsBetter = true;
        } else if (floor === "memoryBound" && ms.kernels !== undefined) {
          const ref = record.copyReferences[`${row.module}@${row.dtype}@${sizeKey}`];
          const copyMs = ref ? (engine === "v8" ? ref.v8 : ref.wt) : undefined;
          if (copyMs === undefined) continue;
          ratio = ratioOf(ms.kernels, copyMs);
          extra.copyBaseline = true;
        } else {
          continue;
        }
        const rowMeta = { family: row.family, module: row.module, op: row.op, dtype: row.dtype, floors: row.floors };
        const bar = floorBarFor(floor, rowMeta);
        const holds = FLOORS[floor].higherIsBetter ? ratio >= bar : ratio <= bar;
        const key = `${floor}:${engine}:${sizeKey}`;
        const reading = { row: rowIdOf(row), floor, engine, sizeKey };
        out[key] = {
          value: bar,
          promise: FLOORS[floor].promise,
          floor,
          engine,
          sizeKey,
          ratio,
          verdict: holds ? "holds" : "miss",
          ...extra,
          // The one classifier files the miss (an empty filing on a miss
          // would be the finding class; the take's own exit law holds).
          gaps: holds ? [] : classifyGaps(record, reading),
        };
      }
    }
  }
  return out;
}

const rowIdOf = (row) => `${row.module}.${row.op}-${row.dtype}`;

const spliced = [];
for (const takePath of TAKES) {
  let take;
  try {
    take = JSON.parse(readFileSync(new URL("../" + takePath, import.meta.url).pathname, "utf8"));
  } catch {
    console.warn(`merge: ${takePath} absent — skipping`);
    continue;
  }
  // The sizes first, then the copy references, THEN the contract
  // entries: the memoryBound floor's ratio joins the take's own copy
  // reference, so the fresh baseline must be in place before the floors
  // are judged.
  const takeModules = new Set();
  for (const [id, row] of Object.entries(take.rows ?? {})) {
    if (!record.rows[id]) throw new Error(`merge: take row ${id} is not in the committed record`);
    record.rows[id] = row;
    takeModules.add(row.module);
  }
  for (const [key, ref] of Object.entries(take.copyReferences ?? {})) {
    if (takeModules.has(key.split("@")[0])) record.copyReferences[key] = ref;
  }
  for (const [id, row] of Object.entries(take.rows ?? {})) {
    // The contract entry: the taken row's fresh judged floors, the row's
    // own declaration beside them, the verdict the /1-and-/2 shared rule
    // computes for judged floors (a row with judged entries reads
    // promise-holds or promise-miss under both schema versions).
    const floors = judgedFloors(row);
    const judged = Object.values(floors);
    const verdict = judged.length === 0
      ? table[id]?.verdict ?? "unmeasured"
      : judged.every((f) => !f.promise || f.verdict === "holds")
        ? "promise-holds"
        : "promise-miss";
    table[id] = {
      family: row.family,
      module: row.module,
      op: row.op,
      dtype: row.dtype,
      class: row.class,
      verdict,
      floors,
    };
    spliced.push(id);
  }
  console.log(`merge: ${takePath} — ${takeModules.size} module(s) spliced`);
}

// The mappings regenerate from the merged table the way the drift guard
// re-derives them: the filings' index (gapToRows), the unfiled-miss list
// and the broken-wall findings.
const gapToRows = {};
const unfiledMisses = [];
for (const [id, row] of Object.entries(table)) {
  for (const [key, f] of Object.entries(row.floors ?? {})) {
    for (const g of f.gaps ?? []) {
      (gapToRows[g] ??= []).push(`${id}:${key}`);
    }
    if (f.promise && f.verdict === "miss" && (f.gaps ?? []).length === 0) {
      unfiledMisses.push({ row: id, floor: f.floor, engine: f.engine, sizeKey: f.sizeKey, ratio: f.ratio });
    }
  }
}
record.contract.gapToRows = gapToRows;
record.contract.unfiledMisses = unfiledMisses;
record.contract.brokenReadings = brokenReadings(record);

// The lane's entry beside the mixedgemm precedent: which rows ride the
// filtered takes, what was cured, and the flips the take's window read
// on untouched kernels — named, never silently ridden.
const LANE_KEY = "kernels/bytes+kernels/cmath.magnitude";
record.laneTakes ??= {};
record.laneTakes[LANE_KEY] = {
  date: "2026-12-31",
  lane: "lane-kernresid",
  rows: [
    "kernels/bytes.fillInto-byte",
    "kernels/bytes.fill-byte",
    "kernels/bytes.copyInto-byte",
    "kernels/bytes.copy-byte",
    "kernels/bytes.addInto-byte",
    "kernels/bytes.deinterleave3Into-byte",
    "kernels/bytes.interleave3Into-byte",
    "kernels/bytes.packInto-byte",
    "kernels/cmath.magnitudeIntoC128-f64",
    "kernels/cmath.magnitudeC128-f64",
    "kernels/cmath.magnitudeIntoC64-f32",
    "kernels/cmath.magnitudeC64-f32",
  ],
  note:
    "the interleave3 memory residual and the magnitude trio cured at the kernels' own spellings — the bytes walk's nine gather index tables carried as loop-invariant locals (the deinterleave direction's own carrier) in place of the per-call struct whose nine fields rode the loop re-read every group (the inline-local shape miscompiled on the 12-30 tree, lab/interweave-isolate, and answers exactly on this one — the probe's identity ladder re-gated it on both engines before the landing), and the C64 modulus walk's promote/transcribe/demote seam spelled through the shuffle vocabulary calling hypotF64x2 per pair (the A/B, lab/results/kernresid-ab-interleave.json and kernresid-ab-magnitude.json, reads the same-window cure: interleave3Into kernels 0.2814->0.1790 V8 and 5.586->4.480 wasmtime with the scalar twins unchanged, magnitudeC64 3.7503->2.5189 and 3.539->2.824, magnitudeIntoC64 2.7639->1.893 and 2.917->2.385); the probes (lab/results/kernresid-probes.json) prove the local walk rides the same-bytes copy's own bandwidth (1.06x V8, 1.19x wasmtime) and equals the deinterleave direction in isolation. The whole bytes family and the four magnitude rows re-taken on the cured tree through the harness's filtered takes (lab/results/kernresid-bytes-after-calm/ and kernresid-magnitude-after/, one load window each, the window's own load fields and per-round calibrations riding the records; the wasmtime leg rode wasmtime 52.0.1 and the masked clock seam these takes predate the committed one's 40.0.0 readings, so the spliced families' stale negative walls read positive here — packInto's wasmtime scalar arm and the magnitude rows' wasmtime scalar arms among them). The take's window reads two untouched rows at the razor: deinterleave3Into's V8 cell flips to 1.5569 (its walk within 2.5 percent of the predecessor take's, the allocating copy reference 6 percent faster — the window's own jitter) and magnitudeC128's V8 cell to 2.3356 (its SIMD arm within 0.6 percent of the predecessor's; the call-heavy scalar numerator read 6.61-9.76 ms across the take's own rounds) — both kernels untouched by this lane, both readings kept as measured, the filings the classifier's own",
  filteredRecord: "lab/results/kernresid-bytes-after-calm/numerics-census.json",
  abRecord: "lab/results/kernresid-ab-interleave.json",
};

writeFileSync(CENSUS, `${JSON.stringify(record, null, 2)}\n`);
console.log(`merge: wrote ${CENSUS}`);
const verdicts = {};
for (const [, r] of Object.entries(table)) verdicts[r.verdict] = (verdicts[r.verdict] ?? 0) + 1;
console.log(`merge: contract ${Object.keys(table).length} rows`, JSON.stringify(verdicts));
console.log(`merge: brokenReadings ${record.contract.brokenReadings.length}, unfiled ${record.contract.unfiledMisses.length}`);
for (const id of spliced) {
  const r = table[id];
  const parts = Object.entries(r.floors).map(([k, f]) => `${k}=${f.ratio} ${f.verdict}${(f.gaps ?? []).length ? ` (${f.gaps.join(",")})` : ""}`);
  console.log(`merge:   ${id} -> ${r.verdict}; ${parts.join("; ")}`);
}
