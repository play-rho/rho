/**
 * The gap-filing mapping: the ONE mechanical classifier that turns a
 * promise floor's miss into the gap-catalog classes its own arm deltas
 * name, and the two laws that police the mapping.
 *
 * The law (the numerical floors' design record,
 * `spec/internals/numeric-surface.md`): the mapping from gaps to contract
 * rows lives in the census record, is GENERATED from the measurements —
 * never hand-annotated — and is drift-checked like every generated
 * table, so re-classifying a gap is a change to a record and not a
 * remark. This module is the generator the take files with and the
 * guard re-derives with: one function (`classifyGaps`), one input (the
 * record's own arm deltas beside the row's stored vectorizer remarks),
 * one output (gap-catalog keys, or none).
 *
 * The three enforcement points:
 * - THE TAKE'S EXIT STATUS (`numerics-run.mjs`): a promise row that
 *   misses and has no gap filed against it is itself a finding. The
 *   take writes the record (the finding's evidence) and then exits
 *   non-zero naming the finding — an unclassifiable miss reds the take,
 *   it never passes silently as "unfiled". A class the deltas demand
 *   but the catalog does not carry is the finding's own message: the
 *   catalog grows by a reviewed record change, not by a silent filing.
 *   The same exit law carries the wall law below.
 * - THE DRIFT GUARD (`gate.mjs`'s driftCheck, `tools/numerics.test.mjs`):
 *   the stored filing re-derives from the record's own readings through
 *   `classifyGaps` and must equal it exactly — a hand-edited filing the
 *   arm deltas contradict is stale exactly as a stale verdict is. The
 *   wall law rides the same guard.
 * - THE WALL LAW (`brokenReadings`): a reading whose wall is not a
 *   positive finite number is a BROKEN READING, never a data point — a
 *   negative wall is the clock's seam speaking (the clocked timestamp's
 *   sign seam, masked in `harness.mjs`'s clocked driver), a zero wall
 *   measured no time. Every door refuses it: the derivation attaches
 *   the findings and the take exits non-zero naming the row, engine,
 *   size, arm and reading; a stored record carrying one reds the gate's
 *   judge with the same naming; the verdict path names it and counts it
 *   in the findings.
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
 * The wall law over a record (stored or freshly measured): every wall
 * reading — each arm's minMs at each row, size and engine; the Rust
 * reference arm; the copy references' baselines; the consumer section's
 * walls; the reference record's shape walls; the boundary record's arms
 * — must be a positive finite number. A negative wall is the clock's
 * seam speaking, not time; a zero wall measured nothing; a non-number
 * is a shape breach. Returns one named finding per broken reading,
 * naming the row, engine, size, arm and the reading itself — an empty
 * array means every wall in the record is a measurement. The findings
 * are the same finding class as an unfiled miss: the take writes the
 * record (the evidence) and exits non-zero on them, the gate's judge
 * reds on a stored record carrying them, and the verdict path names
 * them in its output and its findings count.
 */
export function brokenReadings(record) {
  const findings = [];
  const broken = (v) => typeof v !== "number" || !Number.isFinite(v) || v <= 0;
  const push = (where, engine, arm, v) =>
    findings.push(
      `${where} ${engine} arm ${arm}: the wall reads ${String(v)} — not a positive finite number: a broken reading that measured nothing, never a data point (re-take the named row)`,
    );
  for (const [id, row] of Object.entries(record.rows ?? {})) {
    for (const [sizeKey, entry] of Object.entries(row.sizes ?? {})) {
      const where = `${id}@${sizeKey}`;
      for (const [arm, v] of Object.entries(entry.minMs ?? {})) {
        if (broken(v)) push(where, "v8", arm, v);
      }
      for (const [arm, v] of Object.entries(entry.engines?.wasmtime?.minMs ?? {})) {
        if (broken(v)) push(where, "wasmtime", arm, v);
      }
      if (entry.rustV8MinMs !== undefined && broken(entry.rustV8MinMs)) {
        push(where, "v8", "rust", entry.rustV8MinMs);
      }
    }
  }
  for (const [key, ref] of Object.entries(record.copyReferences ?? {})) {
    if (ref.v8 !== undefined && broken(ref.v8)) push(key, "v8", "kernels", ref.v8);
    if (ref.wt !== undefined && broken(ref.wt)) push(key, "wasmtime", "kernels", ref.wt);
  }
  for (const [name, entry] of Object.entries(record.consumers?.entries ?? {})) {
    for (const [arm, v] of Object.entries(entry.minMs ?? {})) {
      if (broken(v)) push(`consumers/${name}`, "v8", arm, v);
    }
    for (const [arm, v] of Object.entries(entry.wasmtime?.minMs ?? {})) {
      if (broken(v)) push(`consumers/${name}`, "wasmtime", arm, v);
    }
  }
  for (const [name, shape] of Object.entries(record.shapes ?? {})) {
    for (const engine of ["v8", "wasmtime"]) {
      for (const [arm, v] of Object.entries(shape[engine]?.minMs ?? {})) {
        if (broken(v)) push(`shapes/${name}`, engine, arm, v);
      }
    }
  }
  for (const [name, entry] of Object.entries(record.boundary?.sizes ?? {})) {
    for (const [arm, v] of Object.entries(entry.arms ?? {})) {
      if (broken(v)) push(`boundary/${name}`, "v8", arm, v);
    }
  }
  return findings;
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
    // The refusal predicate reads the walk's own widening evidence — the
    // SPEEDUP (the scalar twin's time over the accelerated arm's, the
    // same form and the same 1.2 bar the acceleration floor's predicate
    // reads), never a time-form ratio. A time-form `kernels/scalar`
    // threshold admits every widening above 0.83x as a "refusal" (a
    // 3.47x-widened walk reads 0.29 in time form and fires the class),
    // so the old shape filed genuinely widened walks as refusals — a
    // mechanical error the reviewed classifier change cures: a widened
    // walk is not a refusal. The walk is a refusal when it sits at its
    // scalar twin (the speedup under 1.2x, the vectorizer-refusal
    // applies-clause's own parity signature).
    if (
      ms.kernels !== undefined &&
      ms.scalar !== undefined &&
      ms.kernels > 0 &&
      ms.scalar / ms.kernels < 1.2
    ) {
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
 * The mapping drift law over a stored record: the record's stored
 * `contract.gapToRows` (the gap-to-rows index the generator builds beside
 * the table) must equal the index re-derived from the table's own stored
 * filings — the same `id:floor:engine:sizeKey` entries, under the same
 * gap keys, in the generator's order. The filings themselves are held to
 * the measurements by `gapDrift`; this check holds the stored index to
 * the filings, so a hand-edited mapping (a class widened or narrowed, an
 * entry dropped, a key renamed) is stale exactly as a hand-edited filing
 * is. Returns one named failure per disagreed key — an empty array means
 * the stored mapping is exactly the generated one.
 */
export function gapToRowsDrift(record) {
  const failures = [];
  const table = record.contract?.table;
  if (!table) return failures;
  const derived = {};
  for (const [id, row] of Object.entries(table)) {
    for (const [key, f] of Object.entries(row.floors ?? {})) {
      for (const g of f.gaps ?? []) {
        (derived[g] ??= []).push(`${id}:${key}`);
      }
    }
  }
  const stored = record.contract?.gapToRows ?? {};
  const keys = [...new Set([...Object.keys(stored), ...Object.keys(derived)])].sort();
  for (const g of keys) {
    const a = JSON.stringify(stored[g] ?? []);
    const b = JSON.stringify(derived[g] ?? []);
    if (a !== b) {
      failures.push(
        `the stored gapToRows[${g}] (${a}) disagrees with the mapping the table's own filings generate (${b}) — the mapping is generated from the measurements, never hand-edited; re-derive it from the record's own readings`,
      );
    }
  }
  return failures;
}

/**
 * The cut read off the contract table: the gaps that hold the cut. The
 * gap rule (the design record's, `spec/internals/numeric-surface.md`
 * section 18): a gap holds the cut exactly when one of its rows is a
 * promise row that misses its floor because of the gap — mechanically,
 * the table files the gap against a floor entry whose floor is a promise
 * floor and whose verdict misses. A gap filed only under other rows (the
 * Rust-wasm band, the small-array ratio, the mixed-precision and
 * storage-conversion fractions) does not hold the cut, whatever its
 * other filings read. The derivation reads the table's OWN filings — one
 * named entry per cut-holding gap, carrying the `id:floor:engine:size`
 * promise-miss filings that hold it, in the table's order: the cut is
 * this function's answer read off the stored table, never an argument.
 * The verdicts it reads are the gate's drift-checked ones — the judge
 * recomputes every stored verdict and filing from the readings before
 * any cut question is asked.
 */
export function cutGaps(record) {
  const table = record.contract?.table;
  if (!table) return [];
  const cut = [];
  for (const [id, row] of Object.entries(table)) {
    for (const [key, f] of Object.entries(row.floors ?? {})) {
      if (f.promise !== true || f.verdict !== "miss") continue;
      for (const g of f.gaps ?? []) {
        let entry = cut.find((c) => c.gap === g);
        if (entry === undefined) cut.push((entry = { gap: g, filings: [] }));
        entry.filings.push(`${id}:${key}`);
      }
    }
  }
  return cut;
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
