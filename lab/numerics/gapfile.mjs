/**
 * The gap-filing mapping: the ONE mechanical classifier that turns a
 * promise floor's miss into the gap-catalog classes its own arm deltas
 * name, and the two laws that police the mapping.
 *
 * The law (the item-169/173 design): the mapping from gaps to contract
 * rows lives in the census record, is GENERATED from the measurements —
 * never hand-annotated — and is drift-checked like every generated
 * table, so re-classifying a gap is a change to a record and not a
 * remark. This module is the generator the take files with and the
 * guard re-derives with: one function (`classifyGaps`), one input (the
 * record's own arm deltas beside the row's stored vectorizer remarks),
 * one output (gap-catalog keys, or none).
 *
 * The two enforcement points:
 * - THE TAKE'S EXIT STATUS (`numerics-run.mjs`): a promise row that
 *   misses and has no gap filed against it is itself a finding. The
 *   take writes the record (the finding's evidence) and then exits
 *   non-zero naming the finding — an unclassifiable miss reds the take,
 *   it never passes silently as "unfiled". A class the deltas demand
 *   but the catalog does not carry is the finding's own message: the
 *   catalog grows by a reviewed record change, not by a silent filing.
 * - THE DRIFT GUARD (`gate.mjs`'s driftCheck, `tools/numerics.test.mjs`):
 *   the stored filing re-derives from the record's own readings through
 *   `classifyGaps` and must equal it exactly — a hand-edited filing the
 *   arm deltas contradict is stale exactly as a stale verdict is.
 *
 * Pure: imports the schema only (no compiler, no harness), so the
 * gate's verdict path and the suite pins run without a compiler build.
 */

import { FLOORS, floorBarFor } from "./schema.mjs";

/** A row's arm block (its `minMs`) at a size and engine. The wasmtime
 * leg carries the floors' arms only (kernels + scalar); the plain-loop
 * predicates fall back to the V8 leg's plain delta — the fallback names
 * itself in the gap's engine, and the record's method text names it. */
function readMs(record, rowId, sizeKey, engine) {
  const entry = record.rows?.[rowId]?.sizes?.[sizeKey];
  if (!entry) return undefined;
  return engine === "v8" ? entry.minMs : entry.engines?.wasmtime?.minMs;
}

/** The row's stored vectorizer refusal remarks at a size — the remarks
 * the take collected from the vectorizer's own report and the record
 * stores beside the readings (`vecRemarks`). */
function remarksOf(record, rowId, sizeKey) {
  return record.vecRemarks?.[`${rowId}@${sizeKey}`] ?? [];
}

/**
 * The filing the arm deltas name for one reading: the gap-catalog keys,
 * in the predicates' own order, or an empty array when no predicate
 * fires. Every predicate reads the record's own numbers — the ratio's
 * arms (kernels / scalar / plain / js) and the stored refusal remarks —
 * never a hand annotation. An empty answer on a promise miss is the
 * finding class: the take reds on it (the exit law), the gate reds on
 * it (the drift law).
 */
export function classifyGaps(record, reading) {
  const gaps = [];
  const { row: rowId, floor, engine, sizeKey } = reading;
  const ms = readMs(record, rowId, sizeKey, engine);
  if (!ms) return gaps;
  const plainOf = ms.plain !== undefined ? ms : readMs(record, rowId, sizeKey, "v8");
  const remarks = reading.remarks ?? remarksOf(record, rowId, sizeKey);
  if (floor === "parity") {
    if (plainOf.plain !== undefined && ms.js !== undefined && plainOf.plain / ms.js > FLOORS.parity.value) {
      // The plain walk itself misses: the walk's shape is what the
      // compiler cannot carry — the vectorizer's remarks name the
      // refusal when the walk did not widen.
      gaps.push(...(remarks.length ? ["vectorizer-refusal"] : ["param-bound-checks"]));
    }
    if (plainOf.plain !== undefined && ms.scalar / plainOf.plain > FLOORS.parity.value) {
      gaps.push("wrapper-chain");
    }
    if (rowId.startsWith("ndarray/") && plainOf.plain !== undefined && ms.scalar / plainOf.plain > FLOORS.parity.value) {
      // The dense faces' internals index through the NdArray's field
      // path; the reference record measures what that access costs.
      gaps.push("field-path-access");
    }
  }
  if (floor === "acceleration" && ms.kernels !== undefined && ms.scalar !== undefined && ms.scalar / ms.kernels < 1.2) {
    // The accelerated arm sits near its scalar twin (the speedup under
    // 1.2x): the walk did not widen — the vectorizer's remarks name the
    // refusal. A speedup at or over the 1.2 bar is a widened walk; if it
    // still misses the promise bar and no wrapper delta rides it, the
    // widened walk files the widened-below-bar class below.
    gaps.push("vectorizer-refusal");
  }
  if (floor === "acceleration" && plainOf.plain !== undefined && ms.kernels / plainOf.plain > FLOORS.parity.value) {
    // The library arm reads above the plain-loop twin of the same
    // work: the call's own overhead (or its accelerated path's shape)
    // is part of the measured cost — the wrapper-chain delta.
    gaps.push("wrapper-chain");
  }
  if (floor === "memoryBound") {
    if (ms.kernels !== undefined && ms.scalar !== undefined && ms.kernels / ms.scalar < 1.2) {
      gaps.push("vectorizer-refusal");
    }
    if (plainOf.plain !== undefined && ms.kernels / plainOf.plain > FLOORS.memoryBound.value) {
      gaps.push("wrapper-chain");
    }
  }
  if (floor === "rustBand" && plainOf.plain !== undefined && ms.kernels / plainOf.plain > FLOORS.rustBand.value) {
    gaps.push("wrapper-chain");
  }
  if (gaps.length === 0 && plainOf.plain !== undefined && ms.kernels !== undefined && ms.kernels / plainOf.plain > FLOORS.parity.value) {
    gaps.push("wrapper-chain");
  }
  if (
    gaps.length === 0 &&
    floor === "acceleration" &&
    plainOf.plain !== undefined &&
    ms.kernels !== undefined &&
    ms.kernels <= plainOf.plain * FLOORS.parity.value
  ) {
    // The walk widened (the accelerated arm reads at or below its
    // plain-loop twin — not a refusal) with no wrapper delta, the
    // speedup sits between 1.2x and the bar, and nothing else names it:
    // the honest-speedup class. The class's own law demands the
    // same-size V8 parity reading hold (the twin is honest); read it
    // from the V8 leg when this reading rides wasmtime.
    const v8Ms = readMs(record, rowId, sizeKey, "v8");
    if (v8Ms?.js !== undefined && v8Ms?.scalar !== undefined && v8Ms.scalar / v8Ms.js <= FLOORS.parity.value) {
      gaps.push("widened-below-bar");
    }
  }
  return gaps;
}

/** The floor entry's key inside the contract table (`floor:engine:sizeKey`). */
export function floorKeyOf(entry) {
  return `${entry.floor}:${entry.engine}:${entry.sizeKey}`;
}

/** A stored filing and its re-derivation as comparable strings. */
const filingOf = (gaps) => JSON.stringify(gaps ?? []);

/**
 * The drift law over a stored record: every contract floor entry's gap
 * filing must equal the filing the generator would produce for it —
 * nothing on a holds row (the generator files a miss only), and on a
 * miss the filing its own arm deltas name through `classifyGaps`.
 * Returns one named failure per disagreed entry — an empty array means
 * the stored mapping is exactly the generated one. A hand-edited class
 * the deltas contradict fails here; so does a filing added to a holds
 * row, and a filing stripped from a miss.
 */
export function gapDrift(record) {
  const failures = [];
  const table = record.contract?.table;
  if (!table) return failures;
  for (const [id, row] of Object.entries(table)) {
    for (const f of Object.values(row.floors ?? {})) {
      // The holds shortcut is part of the generated shape: the take
      // files a MISS only (`if (holds) continue` in the filing loop), so
      // a holds row's lawful filing is empty however its deltas read.
      const bar = floorBarFor(f.floor, row);
      const holds = f.higherIsBetter ? f.ratio >= bar : f.ratio <= bar;
      const recomputed = holds ? [] : classifyGaps(record, { row: id, floor: f.floor, engine: f.engine, sizeKey: f.sizeKey });
      const stored = f.gaps ?? [];
      if (filingOf(stored) !== filingOf(recomputed)) {
        failures.push(
          `${id}: the gap filing ${filingOf(stored)} against ${floorKeyOf(f)} disagrees with the filing the arm deltas name (${filingOf(recomputed)}) — the mapping is stale or hand-edited; re-derive it from the record's own readings`,
        );
      }
    }
  }
  return failures;
}

/**
 * The exit law over a stored record: every promise floor whose verdict
 * misses (recomputed from the stored ratio against the catalog's bar —
 * never the stored verdict alone) and whose stored filing is empty. A
 * promise row that misses with no gap filed against it is itself a
 * finding; the take exits non-zero on this list and the pins hold the
 * committed record to it.
 */
export function unfiledFindings(record) {
  const findings = [];
  const table = record.contract?.table;
  if (!table) return findings;
  for (const [id, row] of Object.entries(table)) {
    for (const f of Object.values(row.floors ?? {})) {
      if (!f.promise) continue;
      const bar = floorBarFor(f.floor, row);
      const holds = f.higherIsBetter ? f.ratio >= bar : f.ratio <= bar;
      if (holds) continue;
      if ((f.gaps ?? []).length === 0) {
        findings.push(`${id} ${floorKeyOf(f)}: ratio ${f.ratio} against the ${bar} bar — a promise row that misses with no gap filed against it`);
      }
    }
  }
  return findings;
}
