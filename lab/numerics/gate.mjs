#!/usr/bin/env node
/**
 * The numerical gate: the verdict on the committed records, and the
 * plant — the switch that forces a named row's scalar arm in place of
 * its accelerated one (and the reverse, and a planted scalar
 * regression), proving the gate fails on a planted breach and not
 * otherwise.
 *
 *   node lab/numerics/gate.mjs --records census,reference,boundary
 *   node lab/numerics/gate.mjs --record lab/results/numerics-census.json
 *   node lab/numerics/gate.mjs --plant kernels/vectorf32.axpyInto-f32
 *   node lab/numerics/gate.mjs --plant kernels/vectorf32.axpyInto-f32:reverse
 *   node lab/numerics/gate.mjs --plant ndarray/numeric.add-f32:regression
 *
 * The judgment (the release-gate law, scoped to this wave's records):
 *   1. THE SCHEMA: every record carries a rho-numerics schema (the
 *      versions the gate accepts, `SCHEMAS` — each judged by its own
 *      verdict rule), its baselines block naming every baseline's
 *      version, and its contract block generated from the rows (the
 *      gate recomputes the verdicts from the readings and fails on a
 *      stale table — the same drift law every generated table carries).
 *   2. THE PROMISE FLOORS: every promise row's reading on every engine
 *      it was measured on must hold, or the miss must carry the compiler
 *      gaps the record files against it — a promise miss with no gap
 *      filed is itself a finding and fails the gate. The filing itself
 *      re-derives from the record's own arm deltas through the take's
 *      own classifier (lab/numerics/gapfile.mjs): a hand-edited class
 *      the deltas contradict is stale exactly as a stale verdict is, and
 *      fails the gate — re-classifying a gap is a change to the record's
 *      generated mapping, never a remark.
 *   3. THE WALLS: every wall reading in the record (each arm's minMs at
 *      each row, size and engine; the Rust arm; the copy references; the
 *      consumer section; the reference and boundary records' walls) must
 *      be a positive finite number — a negative wall is the clocked
 *      timestamp's sign seam speaking, a zero wall measured nothing, and
 *      either is a BROKEN READING, never a data point. A stored record
 *      carrying one fails the judge with the row, engine, size, arm and
 *      reading named (lab/numerics/gapfile.mjs's `brokenReadings`); the
 *      verdict path names each one in its output and counts it in the
 *      findings.
 *   4. NO UNMEASURED PROMISE ROW: a row that carries a promise floor and
 *      no measured reading for it on an engine that floor is defined on
 *      fails the gate (parity is a V8-leg floor — its baseline is the JS
 *      TypedArray twin; the rho-vs-rho floors hold on every engine the
 *      record covers).
 *   5. THE PLANT (when named): the row is re-measured live with the
 *      planted arm substitution; the gate's verdict on that row must
 *      turn miss — a gate that stays green under the plant is a gate
 *      that reads labels, not measurements, and it fails itself. Exit 0
 *      means the plant was DETECTED (the gate reds on it as the law
 *      wants); the plant direction names itself in the output.
 *
 * Exit codes: 0 the gate holds (and the plant, when named, was
 * detected); 1 the gate fails (a promise floor missed unfiled, a stale
 * contract, a broken wall reading, an unmeasured promise row, or a
 * plant that went undetected).
 */

import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";

import { ROWS } from "./table.mjs";
import { contractVerdict, copyRefKeyFor, FLOORS, floorBarFor, SCHEMAS } from "./schema.mjs";
import { gapDrift, gapToRowsDrift, brokenReadings, cutGaps } from "./gapfile.mjs";
import { armSources, takeV8 } from "./harness.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(HERE, "../..");
const RESULTS = join(REPO, "lab/results");

const args = parseArgs({
  options: {
    records: { type: "string", default: "census" },
    record: { type: "string", default: "" },
    plant: { type: "string", default: "" },
    rounds: { type: "string", default: "2" },
    // The release-gate verdict mode: judge a committed record's promise
    // floors with no measurement and no compiler build (the record on
    // disk is the whole input), print one line per promise miss and one
    // tally line, and exit 0 when the record judged — the gate's verify
    // reads the tally, so a miss reds the release gate and the verdict
    // command itself stays the truth-teller. `--plant <needle>` scales
    // the named row's promise readings 1.5x in memory first (the
    // planted breach the gate's own test reads).
    verdict: { type: "string", default: "" },
  },
});

// --------------------------------------------------------------------- //
// The verdict mode (the release gate's consumption path).
//
// The verdicts recompute from the record's own readings through the same
// bar resolution the generator used (`floorBarFor`), so a stale table
// cannot masquerade here and a bar can only move through the catalog.
// A promise floor with no reading on an engine the record covers is
// printed as unmeasured — the gate never skips a row. The command exits
// 0 whenever the record judged (a miss is the tally's truth; the
// release gate's verify reds on it) and 1 when the record cannot be
// read — an unrun verdict is red at the spawn, never green.
//
// The freshness citation: before the tally the verdict prints one
// `record-stamp` line naming the record's own date and tree stamp (the
// header's `tree` slot) beside the tree this verdict ran under. The
// citation is the verdict's duty; the judgment is the release gate's —
// its verify holds the record's tree against the judged tree's history
// and reds on a record taken outside it (stale), so green can only be
// read from a record this tree's history actually carries.
// --------------------------------------------------------------------- //

/** The tree this verdict runs under, for the stamp line. Null when git
 * is unavailable — the stamp line prints "none" and the gate's verify
 * reds on it (fail closed), never guesses. */
function currentHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function verdictMode() {
  const path = resolve(args.values.verdict);
  let record;
  try {
    record = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    process.stderr.write(`VERDICT-UNREADABLE: the record at ${path} cannot be read (${e.message}) — an unrun gate is red, never green\n`);
    process.exit(1);
  }
  if (!SCHEMAS.includes(record.schema) || record.record !== "census" || !record.rows) {
    process.stderr.write(`VERDICT-UNREADABLE: the record at ${path} is not a rho-numerics census (${SCHEMAS.join(" / ")}) — an unrun gate is red, never green\n`);
    process.exit(1);
  }
  // The freshness citation (the verdict's own duty — see the header):
  // the record's date and tree stamp beside the tree this run judged
  // under. The release gate's verify reads the line and holds the pair.
  process.stdout.write(
    `record-stamp date=${record.date ?? "none"} tree=${record.tree ?? "none"} head=${currentHead() ?? "none"}\n`,
  );
  const plant = args.values.plant;
  const plantedRows = new Set();
  if (plant) {
    for (const [id, row] of Object.entries(record.rows)) {
      if (!id.includes(plant)) continue;
      plantedRows.add(id);
      // The planted scalar regression: the row's `features=[]` arm reads
      // 1.5x slower in memory — the parity ratio breaches with it (and
      // the accelerated arm's speedup rises, which is the plant's own
      // honesty: the scalar breach is the one floor the cut holds on).
      for (const entry of Object.values(row.sizes)) {
        const scale = (ms) => {
          if (Number.isFinite(ms?.scalar)) ms.scalar = ms.scalar * 1.5;
        };
        scale(entry.minMs);
        if (entry.engines?.wasmtime?.minMs) scale(entry.engines.wasmtime.minMs);
      }
    }
    if (plantedRows.size === 0) {
      process.stderr.write(`VERDICT-UNREADABLE: the plant needle ${plant} names no row — the plant that planted nothing is red, never green\n`);
      process.exit(1);
    }
  }

  // The wall law on the judged record (the plant's scaling rides the
  // in-memory walls too): a wall that is not a positive finite number is
  // a broken reading, never a data point — the same finding class as an
  // unfiled miss. One named line each, and the tally's findings count
  // carries them; the command still exits 0 when the record judged (the
  // tally is the truth; the release gate's verify reds on it).
  const broken = brokenReadings(record);

  // The engines the record covers (the rho-vs-rho floors hold on every
  // engine present; parity is a V8-leg floor — its JS twin rides the JS
  // host's rounds).
  const engines = new Set(["v8"]);
  for (const row of Object.values(record.rows)) {
    for (const entry of Object.values(row.sizes)) {
      if (entry.engines?.wasmtime) engines.add("wasmtime");
    }
  }

  const lines = [];
  for (const problem of broken) lines.push(`broken-reading ${problem}`);
  let rows = 0;
  let pass = 0;
  let miss = 0;
  let unmeasured = 0;
  let findings = broken.length;
  for (const [id, row] of Object.entries(record.rows)) {
    // The pending rows: named, never judged — a row that states its arms
    // are not landed yet is neither a pass nor a miss, and the verdict
    // line says so every run.
    if (row.pendingArms) {
      lines.push(`pending ${id}: ${row.pendingArms}`);
      continue;
    }
    // A row with no promise floor is named, never silently passed: the
    // threads-path rows carry the section-20 triple in their sizes
    // block (the design record holds the range-parallel arms to the
    // thresholds and the bit-for-bit equality law, not to a ratio
    // floor), so the tally counts them but the line says what they are.
    if (!(row.floors ?? []).some((f) => FLOORS[f]?.promise)) {
      const measured = Object.keys(row.sizes ?? {}).length > 0;
      lines.push(
        `no-promise ${id}: the row carries no promise floor${measured ? " — its readings ride the row's sizes block" : " (unmeasured)"}`,
      );
      rows += 1;
      pass += 1;
      continue;
    }
    const readings = [];
    const bulkEntries = Object.values(row.sizes).filter((s) => s.bulk);
    for (const engine of engines) {
      for (const floor of row.floors ?? []) {
        if (!FLOORS[floor]?.promise) continue;
        const scope = floor === "parity" ? ["v8"] : [...engines];
        if (!scope.includes(engine)) continue;
        const bar = floorBarFor(floor, row);
        let judged = false;
        for (const entry of bulkEntries) {
          const ms = engine === "v8" ? entry.minMs : entry.engines?.wasmtime?.minMs;
          if (!ms) continue;
          const ratio =
            floor === "parity"
              ? ms.js !== undefined && ms.scalar !== undefined
                ? ms.scalar / ms.js
                : undefined
              : floor === "acceleration"
                ? ms.kernels !== undefined && ms.scalar !== undefined
                  ? ms.scalar / ms.kernels
                  : undefined
                : floor === "memoryBound"
                  ? undefined // resolved below against the copy reference
                  : undefined;
          if (ratio === undefined && floor !== "memoryBound") continue;
          if (floor === "memoryBound") {
            // The declared widened baseline: a stored row carrying
            // `copyAt` joins the copy measured at that multiple of its
            // size — the same bytes it moves; rows recorded before the
            // declaration keep the same-size join their take rode.
            const copyRef = record.copyReferences?.[copyRefKeyFor(row, entry.sizeKey)];
            const copyMs = engine === "v8" ? copyRef?.v8 : copyRef?.wt;
            if (!copyMs || ms.kernels === undefined) continue;
            readings.push({ floor, engine, sizeKey: entry.sizeKey, ratio: ms.kernels / copyMs, bar, higherIsBetter: false, copy: true, planted: plantedRows.has(id) });
          } else {
            readings.push({ floor, engine, sizeKey: entry.sizeKey, ratio, bar, higherIsBetter: FLOORS[floor].higherIsBetter === true, planted: plantedRows.has(id) });
          }
          judged = true;
        }
        if (!judged) {
          lines.push(`promise-unmeasured ${id}: the promise floor ${floor} carries no reading on ${engine} — the gate never skips a row`);
          unmeasured += 1;
        }
      }
    }
    // The stored contract's gap filings ride the readings by
    // floor:engine:sizeKey — a miss without a gap is the finding the
    // census law names.
    const stored = record.contract?.table?.[id]?.floors ?? {};
    const gapOf = (floor, engine, sizeKey) => stored[`${floor}:${engine}:${sizeKey}`]?.gaps ?? [];
    const rowMisses = [];
    for (const r of readings) {
      const holds = r.higherIsBetter ? r.ratio >= r.bar : r.ratio <= r.bar;
      if (holds) continue;
      const gaps = gapOf(r.floor, r.engine, r.sizeKey);
      const tag = r.planted ? " (planted)" : "";
      const gapText = gaps.length ? ` (gaps: ${gaps.join(", ")})` : "";
      lines.push(
        `promise-miss ${id}/${r.floor}:${r.engine}:${r.sizeKey}${tag}: ${r.ratio.toFixed(3)}x against the ${r.bar}x bar — miss${gapText}`,
      );
      rowMisses.push({ ...r, gaps, planted: r.planted });
    }
    rows += 1;
    if (rowMisses.length > 0) {
      miss += 1;
      if (rowMisses.some((m) => m.gaps.length === 0 && !m.planted)) findings += 1;
    } else {
      pass += 1;
    }
  }
  for (const l of lines) process.stdout.write(`${l}\n`);
  process.stdout.write(`PROMISE rows=${rows} pass=${pass} miss=${miss} unmeasured=${unmeasured} findings=${findings}\n`);
  process.exit(0);
}

if (args.values.verdict) {
  verdictMode();
}

const failures = [];
const notes = [];

function fail(msg) {
  failures.push(msg);
}

/** The drift check: recompute the contract from the record's own
 * readings and compare the verdicts with the stored table. Only the
 * census carries a contract — the reference and boundary records are raw
 * readings whose coherence their own sections state. */
function driftCheck(record, name) {
  if (!SCHEMAS.includes(record.schema)) {
    fail(`${name}: the record's schema is ${JSON.stringify(record.schema)}, expected one of ${SCHEMAS.join(", ")}`);
    return;
  }
  if (!record.baselines?.jsEngine?.version) {
    fail(`${name}: the baselines block does not name the JS engine's version`);
  }
  // The wall law: a stored record carrying a reading whose wall is not
  // a positive finite number is carrying a broken measurement (the
  // clocked timestamp's sign-seam class) — it fails the judge here with
  // the row, engine, size, arm and reading named, exactly as the take
  // fails on it. The law rides every record kind (the census's rows and
  // consumers, the reference's shapes, the boundary's arms).
  for (const problem of brokenReadings(record)) {
    fail(`${name}/${problem}`);
  }
  if (record.record !== "census") return;
  if (!record.contract) {
    fail(`${name}: no contract block (the table is generated; its absence is a stale record)`);
    return;
  }
  const recomputed = {};
  for (const [id, row] of Object.entries(record.contract.table)) {
    const floors = {};
    for (const [key, f] of Object.entries(row.floors)) {
      const law = FLOORS[f.floor];
      if (law === undefined) {
        fail(`${name}/${id}: the floor ${f.floor} is not in the catalog`);
        continue;
      }
      // The bar resolves the same way the generator resolved it — from
      // the row's own family/dtype (the small-array multiple, the
      // mixed-precision fraction) — never from the stored value alone.
      const bar = floorBarFor(f.floor, row);
      if (f.value !== bar) {
        fail(`${name}/${id}: the floor ${key} carries bar ${f.value}, the catalog resolves ${bar} — the contract table is stale`);
        continue;
      }
      const holds = f.higherIsBetter ? f.ratio >= bar : f.ratio <= bar;
      floors[key] = { ...f, verdict: holds ? "holds" : "miss" };
    }
    // The verdict recomputes through the same rule the generator used
    // (`contractVerdict` — the record's own schema version names which
    // empty-floors rule rode its take): a /1 record's empty floors block
    // reads "unmeasured", a /2 record's splits it by measuredness (the
    // measured no-promise rows against the unmeasured pending ones) —
    // never a promise verdict nobody earned. The row facts are the
    // record's own: the operation's declared floors and the sizes block
    // the leg recorded.
    const src = record.rows?.[id] ?? {};
    recomputed[id] = contractVerdict(
      { floors: src.floors, measured: Object.keys(src.sizes ?? {}).length > 0 },
      floors,
      record.schema,
    );
    if (recomputed[id] !== row.verdict) {
      fail(`${name}/${id}: the stored verdict ${row.verdict} disagrees with the recomputed ${recomputed[id]} — the contract table is stale`);
    }
  }
  // The unfiled-miss law, re-derived: every promise miss carries a gap.
  for (const [id, row] of Object.entries(record.contract.table)) {
    for (const [key, f] of Object.entries(row.floors)) {
      if (!f.promise || f.verdict !== "miss") continue;
      const gaps = f.gaps ?? [];
      if (gaps.length === 0) {
        fail(`${name}/${id}: the promise floor ${key} misses with no gap filed against it — a promise row that misses with no gap filed is itself a finding`);
      } else {
        for (const g of gaps) {
          if (!record.gapCatalog?.[g]) {
            fail(`${name}/${id}: the gap ${g} filed against ${key} is not in the record's gap catalog`);
          }
        }
      }
    }
  }
  // The filing-drift law: the stored filing re-derives from the record's
  // own arm deltas through the take's own classifier
  // (lab/numerics/gapfile.mjs) and must equal it exactly — a hand-edited
  // class the deltas contradict is stale exactly as a stale verdict is,
  // so re-classifying a gap is a change to the record's generated
  // mapping, never a remark.
  for (const problem of gapDrift(record)) {
    fail(`${name}/${problem}`);
  }
  // The mapping-drift law: the stored gapToRows index equals the mapping
  // the table's own filings generate — a hand-edited mapping is stale
  // exactly as a hand-edited filing is.
  for (const problem of gapToRowsDrift(record)) {
    fail(`${name}/${problem}`);
  }
}

/** The coverage check: every promise row the operation table declares
 * carries a measured reading for each promise floor on every engine that
 * floor is defined on. The scope law: parity is a V8-leg floor (its
 * baseline is the JS TypedArray twin, which rides the JS host's rounds —
 * the wasmtime leg carries no JS arm); the rho-vs-rho floors
 * (acceleration, memoryBound) hold on every engine the record covers. */
function coverageCheck(record, name) {
  const engines = new Set();
  for (const row of Object.values(record.rows)) {
    for (const entry of Object.values(row.sizes)) {
      engines.add("v8");
      if (entry.engines?.wasmtime) engines.add("wasmtime");
    }
  }
  for (const [id, measured] of Object.entries(record.contract.table)) {
    const tableRow = ROWS.find((r) => `${r.module}.${r.op}-${r.dtype}` === id);
    if (!tableRow) {
      fail(`${name}/${id}: the contract names a row the operation table does not declare`);
      continue;
    }
    // The coverage law's own verdict form (rho-numerics/2): "unmeasured"
    // is lawful only on a row whose arms have not landed — a measured
    // no-promise row reads "no-promise", so a bare unmeasured verdict on
    // a /2 record is a row the take skipped, and the gate names it. The
    // committed /1 record predates the classification (its no-promise
    // rows read "unmeasured" under the /1 rule), so the check is
    // version-scoped to the takes the law governs.
    if (record.schema !== "rho-numerics/1" && measured.verdict === "unmeasured" && !record.rows?.[id]?.pendingArms) {
      fail(`${name}/${id}: the row reads unmeasured with no pendingArms marker — the coverage law: a row whose arms are landed is measured, never skipped`);
    }
    const promiseFloors = (tableRow.floors ?? []).filter((f) => FLOORS[f]?.promise);
    const measuredFloors = new Set(Object.values(measured.floors).filter((f) => f.promise).map((f) => `${f.floor}:${f.engine}`));
    for (const pf of promiseFloors) {
      const scope = pf === "parity" ? ["v8"] : [...engines];
      for (const engine of scope) {
        if (!measuredFloors.has(`${pf}:${engine}`)) {
          fail(`${name}/${id}: the promise floor ${pf} is unmeasured on ${engine} — no row is unmeasured`);
        }
      }
    }
  }
}

async function judge() {
  const wanted = args.values.records.split(",").map((s) => s.trim()).filter(Boolean);
  const names = {
    census: "numerics-census.json",
    reference: "numerics-reference.json",
    boundary: "numerics-boundary.json",
  };
  for (const w of wanted) {
    const path = args.values.record && w === "census" ? args.values.record : join(RESULTS, names[w] ?? w);
    if (!existsSync(path)) {
      fail(`the ${w} record does not exist at ${path} — an unrun gate reads red, never green`);
      continue;
    }
    const record = JSON.parse(readFileSync(path, "utf8"));
    driftCheck(record, w);
    if (w === "census") {
      coverageCheck(record, w);
      const misses = Object.entries(record.contract?.table ?? {}).filter(([, r]) => r.verdict === "promise-miss");
      notes.push(`census: ${Object.keys(record.contract?.table ?? {}).length} rows, ${misses.length} promise misses (each filed, or the gate fails)`);
      // The cut read off the table (the gap rule's mechanical form): the
      // gaps filed against a promise miss — the cut's answer is this
      // derivation's output, never an argument beside the record.
      const cut = cutGaps(record);
      notes.push(
        cut.length > 0
          ? `census: the cut holds on ${cut.map((c) => `${c.gap} (${c.filings.length} promise-miss filings)`).join(", ")}`
          : "census: no gap holds the cut (no gap is filed against a promise miss)",
      );
    }
    if (w === "reference") {
      const taxes = record.taxes ?? {};
      const need = ["fieldPathReadWrite", "fieldPathReadOnly", "monoTraitCall", "paramBound"];
      for (const t of need) {
        if (typeof taxes[t] !== "number") {
          fail(`the reference record does not carry the ${t} tax reading`);
        }
      }
      notes.push(`reference: the measured taxes ${JSON.stringify(taxes)}`);
    }
    if (w === "boundary") {
      if (!record.boundary?.sizes || Object.keys(record.boundary.sizes).length === 0) {
        fail("the boundary record carries no sizes (copy and view, in and out, must be measured)");
      } else {
        notes.push(`boundary: ${Object.keys(record.boundary.sizes).join(", ")} measured`);
      }
    }
  }
}

/** The plant: re-measure one row live with the planted arm substitution
 * and require the row's promise verdict to turn miss. */
async function plantCheck() {
  const [rowId, directionIn] = args.values.plant.split(":");
  const direction = directionIn ?? "scalar";
  const directionName =
    direction === "scalar"
      ? "scalar-for-accelerated"
      : direction === "reverse" || direction === "accelerated"
        ? "accelerated-for-scalar"
        : direction === "regression"
          ? "scalar-regression"
          : direction === "small"
            ? "small-size-parity"
            : null;
  if (!directionName) {
    fail(`the plant direction ${direction} is not one of scalar|reverse|accelerated|regression|small`);
    return;
  }
  const row = ROWS.find((r) => `${r.module}.${r.op}-${r.dtype}` === rowId);
  if (!row) {
    fail(`the plant names ${rowId} but the operation table does not declare it`);
    return;
  }
  if (
    directionName !== "small-size-parity" &&
    directionName !== "scalar-regression" &&
    !(row.floors ?? []).some((f) => f === "acceleration" || f === "memoryBound")
  ) {
    fail(`the plant direction ${directionName} targets a row (${rowId}) that carries no acceleration floor — the scalar/reverse plants plant an accelerated arm; the small and regression plants plant a parity row`);
    return;
  }
  if (
    (directionName === "small-size-parity" || directionName === "scalar-regression") &&
    !(row.floors ?? []).includes("parity")
  ) {
    fail(`the ${directionName === "small-size-parity" ? "small" : "regression"} plant targets a row (${rowId}) that carries no parity floor`);
    return;
  }
  // The small plant measures at the smallest size (the labels claim the
  // large-input floor; the measurement is 8 cells, where the whole
  // public call's own overhead dominates — the parity verdict must red).
  const small = directionName === "small-size-parity";
  const shape = row.family === "gemm" || (row.family === "dense" && row.op === "matmul")
    ? small
      ? { m: 8, k: 8, n: 8 }
      : { m: 64, k: 64, n: 64 }
    : row.family === "fft"
      ? { points: 4096 }
      : row.family === "convolution"
        ? row.op === "convolveF64"
          ? small
            ? { n: 8 }
            : { n: 4096 }
          : small
            ? { h: 8, w: 8, k: 3 }
            : { h: 64, w: 64, k: 3 }
        : small
          ? { n: 8 }
          : { n: 4096 };
  const reps =
    row.family === "gemm" || (row.family === "dense" && row.op === "matmul")
      ? small
        ? 20000
        : 8
      : row.family === "fft"
        ? 8
        : row.family === "convolution"
          ? 50
          : small
            ? 20000
            : Math.max(40, Math.min(20000, Math.round(1638400 / 4096)));
  const cfg = { name: `plant:${rowId}:${directionName}`, reps, ...shape };
  const arms = armSources(row, shape, directionName);
  const v8Arms = {
    kernels: arms.kernelsArm,
    scalar: arms.scalarArm,
    plain: arms.plainArm,
    ...(row.jsRun ? { js: { js: row.jsRun(cfg) } } : {}),
  };
  const v8 = await takeV8(cfg, v8Arms, { rounds: Number(args.values.rounds), warmups: 2 });
  const ms = v8.minMs;
  // The planted row's verdict: judge the promise floors the row carries
  // against the planted arms' readings.
  const verdicts = [];
  for (const floor of row.floors) {
    if (floor === "parity" && ms.js !== undefined && ms.scalar !== undefined) {
      verdicts.push({ floor, ratio: ms.scalar / ms.js, holds: ms.scalar / ms.js <= FLOORS.parity.value });
    }
    if (floor === "acceleration" && ms.kernels !== undefined && ms.scalar !== undefined) {
      // The speedup form the floor's record ratio keeps: the twin's time
      // over the accelerated arm's, holds at >= the row's own family bar
      // (`floorBarFor` — the same resolution the record's contract and
      // the gate's drift law read).
      const bar = floorBarFor("acceleration", row);
      const ratio = ms.scalar / ms.kernels;
      verdicts.push({ floor, ratio, holds: ratio >= bar });
    }
    if (floor === "memoryBound" && ms.kernels !== undefined) {
      // The planted reading against the plain twin (the copy baseline is
      // the committed record's; the plant judges the collapse itself).
      if (ms.plain !== undefined) {
        verdicts.push({ floor: "acceleration-collapse", ratio: ms.kernels / ms.scalar, holds: ms.kernels / ms.scalar >= 1.5 });
      }
    }
  }
  const detected =
    directionName === "small-size-parity"
      ? verdicts.some((v) => v.floor === "parity" && !v.holds)
      : directionName === "scalar-regression"
        ? verdicts.some((v) => !v.holds)
        : verdicts.some((v) => (v.floor === "acceleration" || v.floor === "acceleration-collapse") && !v.holds);
  notes.push(
    `plant ${rowId}:${directionName} — arms ${JSON.stringify(ms)}; verdicts ${JSON.stringify(
      verdicts.map((v) => ({ floor: v.floor, ratio: Number(v.ratio.toFixed(3)), holds: v.holds })),
    )}; the gate ${detected ? "REDS on the plant (the law wants this)" : "STAYED GREEN — the gate is broken"}`,
  );
  if (!detected) {
    fail(`the plant ${rowId}:${directionName} went undetected — the gate read the labels, not the measurement`);
  }
}

await judge();
if (args.values.plant) {
  await plantCheck();
}
for (const n of notes) console.log(n);
if (failures.length) {
  console.error(`GATE RED (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("GATE GREEN: the committed records hold their promise floors (each miss filed), the contracts are fresh, and the plant, when named, was detected");
