#!/usr/bin/env node
/**
 * Splice this lane's filtered take into the committed census record —
 * surgically: one row's sizes block, its contract entry, and the ONE
 * widened copy reference that row's memoryBound floor joins.
 *
 *   node lab/resid3into-merge-census.mjs
 *
 * The lane closes the bytes family's filed residual — the interleave3Into
 * reference join's n->3n correction (the kernresid lane's filing: a
 * reference-join reviewed correction, not kernel debt). The row is judged
 * by the memoryBound copy floor (the committed contract's own floors:
 * parity + memoryBound, never the acceleration bar), and its same-bytes
 * baseline is a 3n-byte copy — the pair reads n pixels and writes 3n
 * bytes, so the same-size n-byte key moves a third of the traffic and no
 * spelling could hold the bar against it (the algtail record's structural
 * classification). The correction rides the harness's `copyAt` row
 * declaration (lab/numerics/table-media.mjs, the join in
 * lab/numerics/schema.mjs's copyRefKeyFor, the widened reference measured
 * by lab/numerics/numerics-run.mjs under the census's own protocols).
 *
 * Why surgical, exactly as the kernresid template
 * (lab/kernresid-merge-census.mjs) spelled: the committed record's other
 * rows keep their take's readings joined to the references their take
 * measured — splicing the fresh n=4096 key from this window would break
 * seven sibling rows' stored pairings, and a wholesale re-derivation
 * under a new generator would flip verdicts outside this lane's scope.
 * So the splice moves: the taken row's sizes block, the widened
 * `kernels/bytes@byte@n=12288` reference, the taken row's contract entry
 * (re-judged through the same helpers the take used — `copyRefKeyFor`
 * and the one classifier), the mappings those entries generate
 * (`gapToRows`, `unfiledMisses`, `brokenReadings`), and the lane's
 * `laneTakes` note. Every other row stays byte for byte the committed
 * take's own. The gate's drift laws judge the result the same way they
 * judge any stored record.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { classifyGaps, brokenReadings } from "./numerics/gapfile.mjs";
import { copyRefKeyFor, FLOORS, floorBarFor, ratioOf } from "./numerics/schema.mjs";

const CENSUS = new URL("../lab/results/numerics-census.json", import.meta.url).pathname;
const TAKE = "lab/results/resid3into-after/numerics-census.json";
const ROW_ID = "kernels/bytes.interleave3Into-byte";
const WIDENED_REF = "kernels/bytes@byte@n=12288";

const record = JSON.parse(readFileSync(CENSUS, "utf8"));
const take = JSON.parse(readFileSync(new URL("../" + TAKE, import.meta.url).pathname, "utf8"));
const table = record.contract.table;
const row = take.rows?.[ROW_ID];
if (!row) throw new Error(`merge: the take carries no ${ROW_ID}`);
if (row.copyAt === undefined) throw new Error(`merge: the take's row carries no copyAt declaration — the take predates the corrected harness`);

// The sizes first, then the widened copy reference, THEN the contract
// entry: the memoryBound floor's ratio joins the take's own widened
// baseline, so the fresh reference must be in place before the floors
// are judged.
record.rows[ROW_ID] = row;
const ref = take.copyReferences?.[WIDENED_REF];
if (!ref || ref.v8 === undefined || ref.wt === undefined) {
  throw new Error(`merge: the take carries no both-engine widened reference at ${WIDENED_REF}`);
}
record.copyReferences[WIDENED_REF] = ref;

/** The one reading rule per floor (numerics-run's own ratios), applied
 * to the spliced row's fresh sizes at their bulk shape — the join goes
 * through `copyRefKeyFor`, the same helper the take's derivation used. */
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
          const copyMs = engine === "v8" ? record.copyReferences[copyRefKeyFor(row, sizeKey)]?.v8 : record.copyReferences[copyRefKeyFor(row, sizeKey)]?.wt;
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
        const reading = { row: ROW_ID, floor, engine, sizeKey };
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

const floors = judgedFloors(row);
const judged = Object.values(floors);
if (judged.length === 0) throw new Error(`merge: the spliced row carries no judged floors`);
const verdict = judged.every((f) => !f.promise || f.verdict === "holds") ? "promise-holds" : "promise-miss";
table[ROW_ID] = {
  family: row.family,
  module: row.module,
  op: row.op,
  dtype: row.dtype,
  class: row.class,
  verdict,
  floors,
};

// The mappings regenerate from the merged table the way the drift guard
// re-derives them: the filings' index (gapToRows), the unfiled-miss list
// and the broken-wall findings.
const gapToRows = {};
const unfiledMisses = [];
for (const [id, r] of Object.entries(table)) {
  for (const [key, f] of Object.entries(r.floors ?? {})) {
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

// The lane's entry beside the kernresid precedent: which row rides the
// filtered take, what was corrected (the reference join, not the
// kernel), and the numbers both engines read in the take's own window.
record.laneTakes ??= {};
record.laneTakes["kernels/bytes.interleave3Into-byte copy-reference join"] = {
  date: "2026-12-31",
  lane: "resid3into",
  rows: [ROW_ID],
  note:
    "the bytes family's filed residual closed at the reference join, not the kernel: the interleave3Into row is judged by the memoryBound copy floor (the committed contract's own floors for the row — parity + memoryBound, never the 2.5x acceleration bar), and its same-bytes baseline is a 3n-byte copy (the pair reads n pixels and writes 3n bytes), while the same-size key joined the n-byte copy row's reading — a third of the row's traffic, the mis-scoping the algtail record classified structurally and the kernresid lane filed for review. The correction is the harness's copyAt row declaration (the pair declares copyAt: 3): the take measures the family copy op at 3n bytes into the record's copy references under the census's own protocols (the calibrated interleaved rounds on V8, the clocked spawn on wasmtime, the cross-engine bit law enforced), and the floor's join reads the widened key through schema.mjs's copyRefKeyFor — the take's derivation, the gate's re-derivation and this merge all share the one helper. Rows recorded before the declaration carry no copyAt and keep the same-size join their take rode, so the splice re-judges this row alone. The kernel is untouched (the kernresid lane's local-table walk stands; its byteidentity pins hold). The fresh take (lab/results/resid3into-after/numerics-census.json, the command and load window in lab/results/resid3into-copyref.json) reads the walk at the same-bytes copy's own bandwidth — the row's memoryBound floor HOLDS on both engines and the row's verdict moves promise-miss to promise-holds; the probe's in-probe window copy control (lab/results/kernresid-probes.json, 1.06x V8 / 1.19x wasmtime) named this landing before the join existed",
  filteredRecord: TAKE,
};
// The declaration itself rides the stored row (the gate reads it there);
// the deinterleave twin declares the same 3n baseline in the harness
// table and picks the widened join up at its own next re-take.

writeFileSync(CENSUS, `${JSON.stringify(record, null, 2)}\n`);
console.log(`merge: wrote ${CENSUS}`);
const parts = Object.entries(floors).map(([k, f]) => `${k}=${f.ratio} ${f.verdict}${(f.gaps ?? []).length ? ` (${f.gaps.join(",")})` : ""}`);
console.log(`merge: ${ROW_ID} -> ${verdict}; ${parts.join("; ")}`);
console.log(`merge: widened reference ${WIDENED_REF} = ${JSON.stringify(ref)}`);
console.log(`merge: contract ${Object.keys(table).length} rows, brokenReadings ${record.contract.brokenReadings.length}, unfiled ${record.contract.unfiledMisses.length}`);
