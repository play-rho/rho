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
 *   node lab/numerics/gate.mjs --plant ndarray/densef32.add-f32:regression
 *
 * The judgment (the release-gate law, scoped to this wave's records):
 *   1. THE SCHEMA: every record carries the rho-numerics/1 schema, its
 *      baselines block naming every baseline's version, and its
 *      contract block generated from the rows (the gate recomputes the
 *      verdicts from the readings and fails on a stale table — the same
 *      drift law every generated table carries).
 *   2. THE PROMISE FLOORS: every promise row's reading on every engine
 *      it was measured on must hold, or the miss must carry the compiler
 *      gaps the record files against it — a promise miss with no gap
 *      filed is itself a finding and fails the gate.
 *   3. NO UNMEASURED PROMISE ROW: a row that carries a promise floor and
 *      no measured reading for it on an engine that floor is defined on
 *      fails the gate (parity is a V8-leg floor — its baseline is the JS
 *      TypedArray twin; the rho-vs-rho floors hold on every engine the
 *      record covers).
 *   4. THE PLANT (when named): the row is re-measured live with the
 *      planted arm substitution; the gate's verdict on that row must
 *      turn miss — a gate that stays green under the plant is a gate
 *      that reads labels, not measurements, and it fails itself. Exit 0
 *      means the plant was DETECTED (the gate reds on it as the law
 *      wants); the plant direction names itself in the output.
 *
 * Exit codes: 0 the gate holds (and the plant, when named, was
 * detected); 1 the gate fails (a promise floor missed unfiled, a stale
 * contract, an unmeasured promise row, or a plant that went undetected).
 */

import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { ROWS } from "./table.mjs";
import { buildContract, FLOORS, SCHEMA } from "./schema.mjs";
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
  },
});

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
  if (record.schema !== SCHEMA) {
    fail(`${name}: the record's schema is ${JSON.stringify(record.schema)}, expected ${SCHEMA}`);
    return;
  }
  if (!record.baselines?.jsEngine?.version) {
    fail(`${name}: the baselines block does not name the JS engine's version`);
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
      const holds = f.higherIsBetter ? f.ratio >= law.value : f.ratio <= law.value;
      floors[key] = { ...f, verdict: holds ? "holds" : "miss" };
    }
    recomputed[id] = Object.values(floors).every((f) => !f.promise || f.verdict === "holds")
      ? "promise-holds"
      : "promise-miss";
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
        : direction === "small"
          ? "small-size-parity"
          : null;
  if (!directionName) {
    fail(`the plant direction ${direction} is not one of scalar|reverse|regression`);
    return;
  }
  const row = ROWS.find((r) => `${r.module}.${r.op}-${r.dtype}` === rowId);
  if (!row) {
    fail(`the plant names ${rowId} but the operation table does not declare it`);
    return;
  }
  if (directionName !== "small-size-parity" && !(row.floors ?? []).some((f) => f === "acceleration" || f === "memoryBound")) {
    fail(`the plant direction ${directionName} targets a row (${rowId}) that carries no acceleration floor — the scalar/reverse plants plant an accelerated arm; the small plant plants a parity row`);
    return;
  }
  if (directionName === "small-size-parity" && !(row.floors ?? []).includes("parity")) {
    fail(`the small plant targets a row (${rowId}) that carries no parity floor`);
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
      // over the accelerated arm's, holds at >= 2.5.
      const ratio = ms.scalar / ms.kernels;
      verdicts.push({ floor, ratio, holds: ratio >= FLOORS.acceleration.value });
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
