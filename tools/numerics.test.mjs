import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as osMod from "node:os";
import { classifyGaps, gapDrift, gapToRowsDrift, unfiledFindings, brokenReadings, cutGaps } from "../lab/numerics/gapfile.mjs";
import { floorBarFor } from "../lab/numerics/schema.mjs";
import {
  CALIBRATION_REFERENCE_MS,
  DEV_CLASS_BAND_HIGH_MS,
  DEV_CLASS_BAND_LOW_MS,
  devClassBandSkipMessage,
  readsOutsideDevClassBand,
} from "../packages/compiler/dist/src/calibration.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The unified numerical harness's pins: the operation table's coverage
 * against the packages' own perf-class manifest and exported surface,
 * the committed records' schema and contract coherence, the gap-filing
 * mapping's law (generated from the arm deltas, drift-checked, enforced
 * in the take's exit status), and the plant — the gate must red on
 * every planted arm substitution, live.
 *
 * The full records are taken by `lab/numerics/numerics-run.mjs` under
 * the memory-bounded runner (minutes; the coordinator's gates run it);
 * these pins keep the harness honest between takes: the surface can't
 * drift from the census rows, a committed record can't go stale against
 * its own readings, a stored gap filing can't contradict the deltas it
 * was generated from, and the plant can't stop breaching. The shipped-
 * surface review's standing law is held here too: the design record's
 * reviewed sections (the coverage law and floors, the reduction order,
 * the threads arms' thresholds) keep their `Testable form.` markers —
 * the per-section testable forms every surface review walks.
 *
 * The live plant pins judge ratios between arms measured interleaved in
 * one process with the repo's calibration guard (a round past the burst
 * bar is poisoned and never counted; the min rides every round's
 * samples), and skip with the named reason when the 1-minute load
 * average sits at or over the saturation bar — a bound that breaches on
 * a loaded machine is a false red by construction. Beside the ratio
 * guards, a breach whose calibration windows all read "healthy" but
 * whose absolute kernel walls leave the dev-class band skips too: the
 * hosted runners compress these benefit ratios on a machine class the
 * floors were never measured on (one hosted x86_64 node-26 leg read the
 * planted parity at 0.90x against the 1.10x bar with all six windows
 * healthy at 0.99-1.23x), and a ratio read off a different machine class
 * is not an answer — RHO_WALLPINS=1 forces past; on the hosted class the
 * pin may then red, which is honest (the operator asked). The plant's
 * contrast (the unplanted row's acceleration floor) rides the same sweep
 * beside its own breach: the same dev-class measurement, compressed by
 * the same class.
 */

const FLOORS = {
  parity: { value: 1.1, promise: true },
  acceleration: { value: 2.5, promise: true, higherIsBetter: true },
  memoryBound: { value: 1.5, promise: true },
  rustBand: { value: 1.5, promise: false },
  smallArray: { value: 3.0, promise: false },
  mixedFraction: { value: 0.75, promise: false },
  storageConversion: { value: 2.0, promise: false },
};

const FORCE = process.env.RHO_WALLPINS === "1";

/** The kernels package's perf-class manifest, read out of the tools
 * leg's test (module -> accelerated list / scalar map). */
function kernelsManifest() {
  const src = readFileSync(join(root, "tools/kernels-tests.test.mjs"), "utf8");
  const start = src.indexOf("const PERF_CLASSES = ");
  const end = src.indexOf("\n};", start);
  const literal = src.slice(start + "const PERF_CLASSES = ".length, end + 2);
  // eslint-disable-next-line no-new-func
  return new Function(`"use strict"; return (${literal});`)();
}

function skipIfSaturated(t) {
  const load = osMod.loadavg()[0];
  const bar = osMod.cpus().length * 10;
  if (load >= bar) {
    t.skip(`the 1-minute load average ${load.toFixed(2)} sits at or over the saturation bar ${bar} — the live plant pins skip (a saturated machine biases every wall the same way and kills runners)`);
    return true;
  }
  return false;
}

/** The hosted-class band sweep over a take's own calibration readings:
 * the skip reason naming the offending absolute kernel wall, or
 * undefined when every reading sits in the dev-class band (or the leg
 * forced past). The entries carry the per-round ratio (the harness's
 * recorded shape); the absolute wall rides the shared anchor. The ratio
 * guards keep their semantics ahead of this — a window the burst bar
 * already poisons is answered by the poison skip, so every reading
 * swept here passed it. */
function hostedBandSkipReason(calibrationRatios, forced) {
  if (forced) return undefined;
  for (const entry of calibrationRatios) {
    const wallMs = entry.ratio * CALIBRATION_REFERENCE_MS;
    if (readsOutsideDevClassBand(wallMs)) return devClassBandSkipMessage(wallMs);
  }
  return undefined;
}

describe("numerics: the operation table covers the numeric surface", () => {
  it("every kernels operation the manifest declares is a census row, with the declared class", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const manifest = kernelsManifest();
    for (const [mod, { accelerated, scalar }] of Object.entries(manifest)) {
      const dtypes = mod === "intvector" ? ["i32"] : mod === "bytes" ? ["byte"] : ["f64", "f32"];
      for (const op of accelerated) {
        const matches = ROWS.filter((r) => r.module === `kernels/${mod}` && dtypes.includes(r.dtype) && r.op === op);
        assert.ok(
          matches.length > 0,
          `the manifest declares kernels/${mod}.${op} accelerated but the census table spells no row for it`,
        );
        for (const row of matches) {
          assert.equal(
            row.class,
            "Accelerated",
            `${row.id}: the manifest declares it accelerated but the row carries class ${row.class}`,
          );
        }
      }
      for (const [op] of Object.entries(scalar ?? {})) {
        const matches = ROWS.filter(
          (r) => r.module === `kernels/${mod}` && dtypes.includes(r.dtype) && (r.op === op || r.op === op.replace(/Into$/, "")),
        );
        assert.ok(
          matches.length > 0,
          `the manifest declares kernels/${mod}.${op} scalar but the census table spells no row for it`,
        );
        for (const row of matches) {
          assert.equal(
            row.class,
            "Scalar",
            `${row.id}: the manifest declares it scalar but the row carries class ${row.class}`,
          );
        }
      }
    }
  });

  it("the kernels surface's every module the package ships is in the table", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    for (const mod of ["kernels/vector", "kernels/vectorf32", "kernels/intvector", "kernels/bytes", "kernels/gemm", "kernels/conv"]) {
      assert.ok(ROWS.some((r) => r.module === mod), `the census table spells no rows for ${mod}`);
    }
    assert.ok(ROWS.some((r) => r.family === "fft"), "the census table spells no FFT compute row");
  });

  it("every ndarray public path the parity promise names is a census row per face", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    for (const ty of ["f64", "f32", "i32", "i64"]) {
      for (const op of ["add", "sum"]) {
        assert.ok(
          ROWS.some((r) => r.module === "ndarray/numeric" && r.dtype === ty && r.op === op),
          `the ndarray numeric face carries no ${ty} census row for ${op}`,
        );
      }
    }
    assert.ok(
      ROWS.some((r) => r.module === "ndarray/array" && r.op === "from" && r.dtype === "f32"),
      "the ndarray array face carries no from census row",
    );
    const f32Rows = ROWS.filter((r) => r.module === "ndarray/numeric" && r.dtype === "f32").map((r) => r.op);
    for (const op of ["add", "sum", "dot", "matmul", "addInto", "addBroadcast", "addBroadcastInto", "mulScalarInto", "mulAddInto", "min", "mul"]) {
      assert.ok(f32Rows.includes(op), `the ndarray numeric f32 face carries no census row for ${op}`);
    }
  });

  it("the floor vocabulary is the schema's, and every row's floors are declared there", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const { FLOORS: schemaFloors, floorBarFor } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    for (const [name, law] of Object.entries(schemaFloors)) {
      assert.equal(law.value, FLOORS[name].value, `the schema floor ${name} drifted from the pin`);
      assert.equal(!!law.promise, FLOORS[name].promise, `the schema floor ${name}'s promise class drifted`);
    }
    // The per-family and per-dtype bars resolve through floorBarFor: the
    // small-array multiples are the design record's numbers, the
    // mixed-precision fractions per dtype, and every row's resolved bars
    // land inside the design record's band.
    for (const row of ROWS) {
      for (const f of row.floors ?? []) {
        assert.ok(schemaFloors[f], `${row.id}: the floor ${f} is not in the schema's catalog`);
        const bar = floorBarFor(f, row);
        assert.ok(Number.isFinite(bar) && bar > 0, `${row.id}: the floor ${f} resolved no bar`);
        if (f === "smallArray") {
          assert.ok(bar === 2.0 || bar === 3.0, `${row.id}: the small-array multiple ${bar} is not a design-record number`);
        }
        if (f === "mixedFraction") {
          assert.ok(bar <= 0.75, `${row.id}: the mixed fraction ${bar} loosened past the design record's f16 number`);
        }
      }
      if (row.class === "Accelerated" && !row.pendingArms) {
        if (row.family === "threads") {
          // The range-parallel arms (numeric-surface section 20): the
          // design record holds them to the wired thresholds and the
          // bit-for-bit equality law over the serial / copy-free /
          // copying triple, not to floor 2's SIMD-off speedup — no
          // SIMD-off twin exists for a threads-build arm. The row names
          // its workload, its census shape and its arm's measured
          // threshold.
          assert.ok(row.threadsArms, `${row.id}: the range-parallel arm names no threadsArms workload (section 20's triple)`);
          assert.ok(
            Number.isFinite(row.threadsArms.thresholdCells) && row.threadsArms.thresholdCells > 0,
            `${row.id}: the range-parallel arm names no measured threshold`,
          );
        } else {
          assert.ok(
            (row.floors ?? []).includes("acceleration") ||
              (row.floors ?? []).includes("memoryBound") ||
              (row.floors ?? []).includes("storageConversion"),
            `${row.id}: an Accelerated row carries neither the acceleration floor, the copy multiple, nor the conversion's own copy band`,
          );
        }
      }
    }
  });

  it("the conversion rows carry the storage-conversion floor and the mixed rows the fraction", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const conversions = ROWS.filter((r) => r.family === "conversion");
    assert.ok(conversions.length >= 8, `the conversion family carries ${conversions.length} rows — the storage-conversion floor's band is under-measured`);
    for (const row of conversions) {
      assert.ok(row.floors.includes("storageConversion"), `${row.id}: no storage-conversion floor`);
      assert.ok(row.floors.includes("parity"), `${row.id}: no parity floor`);
    }
    const mixed = ROWS.filter((r) => r.family === "mixed");
    assert.ok(mixed.length >= 6, `the mixed family carries ${mixed.length} rows — the fraction floor's band is under-measured`);
    for (const row of mixed) {
      assert.ok(row.floors.includes("mixedFraction"), `${row.id}: no mixed-precision fraction floor`);
    }
    const sort = ROWS.filter((r) => r.family === "sort");
    assert.ok(sort.length >= 1, "the sort family carries no row");
  });
});

describe("numerics: the design record declares every floor number the harness resolves", () => {
  // The floors are the design record's numbers first: the harness's
  // catalog (lab/numerics/schema.mjs) resolves every bar from section 18,
  // and a kernel without its declared number does not ship. This pin
  // holds the two together in both directions — a declared name or number
  // the catalog does not resolve, and a catalog number the record does
  // not declare, are the same drift class as a stale contract table and
  // red here. The record may tighten a number; loosening one needs the
  // reviewed change that says why, and this pin is where a silent one
  // stops.
  const SECTION = (() => {
    const text = readFileSync(join(root, "spec/internals/numeric-surface.md"), "utf8");
    const start = text.indexOf("## 18 Performance classes and floors");
    const end = text.indexOf("## 19 The reduction order");
    assert.ok(start >= 0 && end > start, "the design record carries section 18 before section 19");
    return text.slice(start, end);
  })();

  /** The floors table's Number cell for one row, as floats in order:
   * "at most **1.10x**" reads [1.1]; "at least **2.5x** ... **2.2x** ...
   * within **1.5x**" reads [2.5, 2.2, 1.5]. */
  function floorRowNumbers(n) {
    const line = SECTION.split("\n").find((l) => l.startsWith(`| ${n} |`));
    assert.ok(line, `the floors table carries row ${n}`);
    return [...line.matchAll(/\*\*(?:<=? ?)?([0-9.]+)x\*\*/g)].map((m) => Number(m[1]));
  }

  it("the floors table declares the catalog's floor numbers, and the promise marks ride rows 1 and 2", async () => {
    const { FLOORS } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    const [parity] = floorRowNumbers(1);
    assert.equal(FLOORS.parity.value, parity, "floor 1: the parity bar is the declared 1.10x");
    const [accel, f64accel, memBound] = floorRowNumbers(2);
    assert.equal(FLOORS.acceleration.value, accel, "floor 2: the f32-class acceleration bar is the declared 2.5x");
    assert.equal(f64accel, 2.2, "floor 2: the f64 family's width-derived bar is the declared 2.2x");
    assert.equal(FLOORS.memoryBound.value, memBound, "floor 2: the memory-bound copy multiple is the declared 1.5x");
    const [rust] = floorRowNumbers(3);
    assert.equal(FLOORS.rustBand.value, rust, "floor 3: the Rust-wasm band is the declared 1.5x");
    const [convert, lane] = floorRowNumbers(6);
    assert.equal(FLOORS.storageConversion.value, convert, "floor 6: the conversion band is the declared 2.0x");
    assert.equal(lane, 1.5, "floor 6: the lane arms are held to the declared 1.5x");
    assert.ok(FLOORS.parity.promise && FLOORS.acceleration.promise && FLOORS.memoryBound.promise, "floors 1 and 2 are the promise floors");
    assert.ok(!FLOORS.rustBand.promise && !FLOORS.storageConversion.promise, "floors 3 and 6 are reported, not held-on");
  });

  it("the small-array multiples list declares every census family, in both directions", async () => {
    const { SMALL_ARRAY_MULTIPLES, FLOORS } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    const from = SECTION.indexOf("The small-array time multiples");
    const to = SECTION.indexOf("The memory-bound baseline");
    assert.ok(from >= 0 && to > from, "the design record declares the small-array multiples and the copy baseline");
    const declared = {};
    for (const m of SECTION.slice(from, to).matchAll(/`([a-z-]+)`\s+\*\*([0-9.]+)x\*\*/g)) {
      declared[m[1]] = Number(m[2]);
    }
    assert.ok(
      Object.keys(declared).length >= 19,
      `the declared list carries ${Object.keys(declared).length} families — the census family vocabulary in full`,
    );
    for (const [family, bar] of Object.entries(declared)) {
      assert.equal(
        SMALL_ARRAY_MULTIPLES[family],
        bar,
        `the declared multiple ${family} ${bar}x is not what the harness resolves — the catalog drifted from the design record`,
      );
    }
    for (const [family, bar] of Object.entries(SMALL_ARRAY_MULTIPLES)) {
      assert.ok(
        declared[family] !== undefined,
        `the catalog resolves ${family} at ${bar}x but the design record declares no number for it — a census family without its declared number, and a kernel without its number does not ship`,
      );
    }
    assert.equal(
      SMALL_ARRAY_MULTIPLES.elementwise,
      FLOORS.smallArray.value,
      "the unnamed-family fallback is the elementwise multiple, the catalog's own default",
    );
  });

  it("the acceleration bars are declared per compute-width family, in both directions", async () => {
    const { ACCELERATION_BARS, FLOORS } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    const from = SECTION.indexOf("The acceleration bar is likewise");
    const to = SECTION.indexOf("The parity baseline's spelling");
    assert.ok(from >= 0 && to > from, "the design record declares the acceleration bars and the parity baseline's spelling");
    const declared = {};
    for (const m of SECTION.slice(from, to).matchAll(/`([a-z0-9]+)` \*\*([0-9.]+)x\*\*/g)) {
      declared[m[1]] = Number(m[2]);
    }
    assert.ok(
      Object.keys(declared).length >= 1,
      `the declared list carries the width families (${Object.keys(declared).join(", ")})`,
    );
    for (const [dtype, bar] of Object.entries(declared)) {
      assert.equal(
        ACCELERATION_BARS[dtype],
        bar,
        `the declared acceleration bar ${dtype} ${bar}x is not what the harness resolves — the catalog drifted from the design record`,
      );
    }
    for (const [dtype, bar] of Object.entries(ACCELERATION_BARS)) {
      assert.ok(
        declared[dtype] !== undefined,
        `the catalog resolves the ${dtype} acceleration bar at ${bar}x but the design record declares no number for it — a widening without its declared number, and a kernel without its number does not ship`,
      );
    }
    assert.equal(
      ACCELERATION_BARS.f64,
      2.2,
      "the f64 bar is the width law's number: the two-lane base plus the measured amortization band",
    );
    assert.ok(
      ACCELERATION_BARS.f64 < FLOORS.acceleration.value,
      "the f64 bar sits under the f32-class bar — the two-lane width is the smaller face",
    );
  });

  it("the mixed-precision fractions are declared per dtype and the catalog matches", async () => {
    const { MIXED_FRACTIONS } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    const line = SECTION.split("\n").find((l) => l.startsWith("| 5 |"));
    assert.ok(line, "the floors table carries the mixed-precision row");
    const bands = {};
    for (const m of line.matchAll(/([a-z0-9/]+) \*\*<= ([0-9.]+)x\*\*/g)) bands[m[1]] = Number(m[2]);
    assert.equal(bands["int8"], MIXED_FRACTIONS.i8, "the int8 band is the declared 0.50x");
    assert.equal(bands["int16"], MIXED_FRACTIONS.i16, "the int16 band is the declared 0.60x");
    assert.equal(bands["f16/bf16"], MIXED_FRACTIONS.f16, "the f16 band is the declared 0.75x");
    assert.equal(bands["f16/bf16"], MIXED_FRACTIONS.bf16, "the bf16 band is the declared 0.75x");
    assert.equal(bands["f8"], MIXED_FRACTIONS.f8e4m3, "the f8e4m3 band is the declared 0.60x");
    assert.equal(bands["f8"], MIXED_FRACTIONS.f8e5m2, "the f8e5m2 band is the declared 0.60x");
  });

  it("the memory-bound same-bytes widening is declared (a row names the multiple its pass moves)", () => {
    assert.match(SECTION, /`copyAt: 3`/, "the design record declares the copyAt widening with the RGB plane pair's number");
    assert.match(SECTION, /the memory copy of the same bytes/, "the memory-bound baseline names the same bytes");
  });
});

describe("numerics: the stated-absence catalog names every operation the census carries no row for", () => {
  // The extraction: every `pub fn` head of a unit (the generic
  // instantiations included — a name may carry a type-parameter list
  // before its parens), errMsg filtered — the same extraction the
  // kernels package's own manifest law runs.
  function exportedFns(source) {
    return [...new Set([...source.matchAll(/^pub fn ([a-zA-Z][a-zA-Z0-9]*)[[(]/gm)].map((m) => m[1]))].filter(
      (f) => f !== "errMsg",
    );
  }

  it("every exported kernels op is a census row or named in the catalog", async () => {
    const { readdirSync } = await import("node:fs");
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const { KERNELS_ABSENCES } = await import(new URL("../lab/numerics/absences.mjs", import.meta.url).href);
    const srcDir = join(root, "packages/rho-libs/kernels/src");
    const rowOps = new Set(ROWS.map((r) => `${r.module}.${r.op}`));
    for (const file of readdirSync(srcDir).sort()) {
      if (!file.endsWith(".rho")) continue;
      const unit = file.slice(0, -4);
      const entry = KERNELS_ABSENCES[`kernels/${unit}`];
      for (const fn of exportedFns(readFileSync(join(srcDir, file), "utf8"))) {
        assert.ok(
          rowOps.has(`kernels/${unit}.${fn}`) || (entry !== undefined && entry.ops.includes(fn)),
          `kernels/${unit}.${fn} is neither a census row nor named in the stated-absence catalog (lab/numerics/absences.mjs) — an unmeasured, unnamed operation`,
        );
      }
    }
  });

  it("every catalog entry names ops that still exist (no stale entries)", async () => {
    const { KERNELS_ABSENCES } = await import(new URL("../lab/numerics/absences.mjs", import.meta.url).href);
    for (const [unit, { ops }] of Object.entries(KERNELS_ABSENCES)) {
      const path = join(root, "packages/rho-libs/kernels/src", `${unit.slice("kernels/".length)}.rho`);
      const fns = exportedFns(readFileSync(path, "utf8"));
      for (const op of ops) {
        assert.ok(
          fns.includes(op),
          `${unit}.${op}: the catalog names an op the unit no longer exports — shrink the entry`,
        );
      }
    }
  });

  it("every ndarray unit is named in the catalog (unit-level)", async () => {
    const { readdirSync } = await import("node:fs");
    const { UNIT_ABSENCES } = await import(new URL("../lab/numerics/absences.mjs", import.meta.url).href);
    const srcDir = join(root, "packages/rho-libs/ndarray/src");
    for (const file of readdirSync(srcDir).sort()) {
      if (!file.endsWith(".rho")) continue;
      const unit = `ndarray/${file.slice(0, -4)}`;
      assert.ok(
        UNIT_ABSENCES[unit] !== undefined,
        `${unit}: the ndarray unit is named neither by a measured census module nor in the stated-absence catalog`,
      );
    }
  });
});

describe("numerics: the committed records are fresh and coherent", () => {
  const censusPath = join(root, "lab/results/numerics-census.json");
  const referencePath = join(root, "lab/results/numerics-reference.json");
  const boundaryPath = join(root, "lab/results/numerics-boundary.json");

  it("the records exist and carry the schema, the baselines' versions and a contract generated from the rows", () => {
    for (const [path, kind] of [
      [censusPath, "census"],
      [referencePath, "reference"],
      [boundaryPath, "boundary"],
    ]) {
      assert.ok(existsSync(path), `the ${kind} record is missing at ${path} — take it with lab/numerics/numerics-run.mjs`);
      const record = JSON.parse(readFileSync(path, "utf8"));
      // The accepted schema versions (the gate judges both; the committed
      // records carry /1 until the final matrix take lands /2).
      assert.ok(
        record.schema === "rho-numerics/1" || record.schema === "rho-numerics/2",
        `${kind}: the schema name ${JSON.stringify(record.schema)} is not a version the gate judges`,
      );
      assert.equal(record.record, kind, `${kind}: the record kind`);
      assert.ok(record.baselines?.jsEngine?.version, `${kind}: the JS engine's version is named`);
      assert.ok(record.baselines?.compiler, `${kind}: the compiler build is named`);
      if (kind === "census") {
        assert.ok(
          record.baselines?.wasmtime?.version || record.baselines?.wasmtime?.present === false,
          "census: the wasmtime baseline is named or its absence stated",
        );
        assert.ok(record.baselines?.rust, "census: the Rust baseline is named (present or absent, never faked)");
        assert.ok(record.contract, "census: the contract block is generated");
      }
    }
  });

  it("the census's contract verdicts recompute from its own readings (the drift check)", () => {
    const record = JSON.parse(readFileSync(censusPath, "utf8"));
    const schemaFloors = record.floors;
    for (const [id, row] of Object.entries(record.contract.table)) {
      const verdicts = [];
      for (const [key, f] of Object.entries(row.floors)) {
        const law = schemaFloors[f.floor];
        // The bar resolves the same way the generator and the gate resolve
        // it — from the row's own family/dtype (`floorBarFor`: the
        // small-array multiple, the mixed fraction, the row-declared
        // conversion bar, the acceleration bar per compute-width family) —
        // never from the floor's global value alone. A per-family bar the
        // recompute ignored would read a fresh holds row as a stale miss.
        const bar = floorBarFor(f.floor, row);
        const holds = f.higherIsBetter ? f.ratio >= bar : f.ratio <= bar;
        verdicts.push({ promise: law.promise, holds });
      }
      // The same rule the generator and the gate use (`contractVerdict`),
      // keyed on the record's own schema version: under rho-numerics/1 an
      // empty floors block reads "unmeasured" (the committed threads
      // rows); under rho-numerics/2 it splits by measuredness — a
      // measured row whose operation declares no promise floor reads
      // "no-promise", everything else "unmeasured". The promise flags
      // read from the record's own floors block, never the live catalog.
      let verdict;
      if (verdicts.length === 0) {
        if (record.schema === "rho-numerics/1") {
          verdict = "unmeasured";
        } else {
          const src = record.rows?.[id] ?? {};
          const declaresPromise = (src.floors ?? []).some((f) => schemaFloors[f]?.promise);
          verdict =
            Object.keys(src.sizes ?? {}).length > 0 && !declaresPromise ? "no-promise" : "unmeasured";
        }
      } else {
        verdict = verdicts.every((v) => !v.promise || v.holds) ? "promise-holds" : "promise-miss";
      }
      assert.equal(
        row.verdict,
        verdict,
        `${id}: the stored verdict ${row.verdict} disagrees with the recomputed ${verdict} — the contract is stale; re-take the record`,
      );
    }
    // The unfiled-miss law.
    for (const [id, row] of Object.entries(record.contract.table)) {
      for (const [key, f] of Object.entries(row.floors)) {
        if (f.promise && f.verdict === "miss") {
          assert.ok(
            (f.gaps ?? []).length > 0,
            `${id}:${key}: a promise floor misses with no gap filed — the finding class`,
          );
          for (const g of f.gaps ?? []) {
            assert.ok(record.gapCatalog?.[g], `${id}:${key}: the gap ${g} is not in the catalog`);
          }
        }
      }
    }
    // The filing-drift law: the stored mapping re-derives from the
    // record's own arm deltas through the take's own classifier — a
    // hand-edited class the deltas contradict is the drift this guard
    // reds on, exactly as a stale verdict is.
    assert.deepEqual(
      gapDrift(record),
      [],
      "the stored gap filings re-derive from the record's own arm deltas — a hand-edited or stale mapping reds here",
    );
    // The mapping-index drift law: the stored gapToRows index equals the
    // mapping the table's own filings generate — a hand-edited index is
    // the same drift class, named by the same guard.
    assert.deepEqual(
      gapToRowsDrift(record),
      [],
      "the stored gapToRows index re-derives from the table's own filings — a hand-edited or stale index reds here",
    );
    // The exit law over the committed take: every promise miss filed.
    assert.deepEqual(
      unfiledFindings(record),
      [],
      "the committed record carries an unfiled promise miss — the finding class the take exits red on",
    );
  });

  it("every census row's surface key matches the operation table (the drift guard)", async () => {
    const record = JSON.parse(readFileSync(censusPath, "utf8"));
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const tableIds = new Set(ROWS.map((r) => `${r.module}.${r.op}-${r.dtype}`));
    const censusIds = new Set(Object.keys(record.rows));
    for (const id of tableIds) {
      if (censusIds.has(id)) continue;
      // The one named allowance keeps the guard honest between takes: a
      // pendingArms row (the arms have not landed). Every other row's
      // absence is the staleness the guard exists to red — the
      // retired-surface pin below names the reintroduction cleanup.
      const tableRow = ROWS.find((r) => `${r.module}.${r.op}-${r.dtype}` === id);
      assert.ok(
        tableRow?.pendingArms,
        `the table declares ${id} but the census record carries no row for it — the record is stale against the surface`,
      );
    }
    for (const id of censusIds) {
      assert.ok(tableIds.has(id), `the census record carries ${id} but the table does not declare it`);
    }
  });

  it("a pendingTake marker on a row the committed census carries reds (the marker is retired surface, like the retired optPipeline gate)", async () => {
    const record = JSON.parse(readFileSync(censusPath, "utf8"));
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    // The pendingTake machinery is retired: the threads rows' spelling,
    // the harness copy-through and the renderer's read are gone, and no
    // row declares the field — this pin is the reintroduction guard, a
    // marker on a row the census carries being the forced follow-up,
    // stated in the failure itself.
    for (const row of ROWS) {
      if (!row.pendingTake) continue;
      assert.ok(
        !record.rows[row.id],
        `${row.id}: the pendingTake marker is retired surface — the take landed this row; remove the field, the drift guard's disjunct, and the README paragraph in the same commit`,
      );
    }
  });

  it("the reference record carries the three tax shapes with their tax readings", () => {
    const record = JSON.parse(readFileSync(referencePath, "utf8"));
    for (const shape of ["field-path-readwrite", "field-path-readonly", "mono-trait-call", "param-bound"]) {
      assert.ok(record.shapes?.[shape], `the reference record carries no ${shape} shape`);
      assert.ok(record.shapes[shape].v8?.minMs, `${shape}: no V8 reading`);
    }
    // All three taxes are CURED. The field-path tax cures in the lowering
    // (lower/fieldbind.ts binds the path once per loop); the trait-call tax
    // cures in the inliner (inline.ts admits the monomorphized trait leaf
    // at its borrowed-receiver sites and substitutes the callee's
    // parameters with the caller's own slots — no frame, no RC traffic);
    // the parameter-bound tax cures in the vectorizer's per-receiver
    // min-bound conjunct. Each shape times at parity with its direct
    // spelling on V8, pinned at the parity bar; the A/B deltas live in the
    // dedicated records (lab/results/taxes-baseline.json, taxes-cure1.json,
    // taxes-cure2.json, taken by lab/taxes-ab.mjs). On wasmtime the
    // trait-call shape carries one named exception: the cured spelling
    // inlines to scalar-with-checks while the direct spelling vectorizes,
    // so Cranelift reads the trait arm above parity — the gap is the
    // vectorizer's scalar-fallback class, stated in the reference record,
    // and the bar there holds the inline itself (a refused inline reads
    // thirty times and more above it; the inline's own re-taken readings
    // band 1.34-1.51 across sessions and machines). The param-bound shape
    // carries the second named exception, and for a different reason:
    // the 2027-01-01 take is the first against the bounds prelude's cured
    // control (the committed /1 record's len arm still rode the uncured
    // face and read 0.594 — a bar written under it never judged the cure),
    // and the cured face's honest wasmtime ratio sits in the min-of-2
    // clocked protocol's resolution band — the cure's own record
    // (taxes-cure3) holds this engine/build face at 1.2 for exactly that
    // headroom and read 1.07-1.09 across its sessions; the reference take
    // reads 1.107 beside it. The bar here is that protocol headroom, not
    // the parity promise — the promise's V8 face (taxes.paramBound) holds
    // at parity and the pin above it.
    const parityBar = 1.1;
    for (const tax of ["fieldPathReadWrite", "fieldPathReadOnly", "monoTraitCall", "paramBound"]) {
      assert.equal(typeof record.taxes?.[tax], "number", `the tax reading ${tax} is missing`);
      assert.ok(
        record.taxes[tax] <= parityBar,
        `${tax}: the tax multiple reads ${record.taxes[tax]} — the cure regressed above parity`,
      );
    }
    const wtBars = { "field-path-readwrite": parityBar, "field-path-readonly": parityBar, "mono-trait-call": 1.8, "param-bound": 1.2 };
    for (const [shape, bar] of Object.entries(wtBars)) {
      const wt = record.shapes[shape]?.wasmtime?.minMs;
      const pairs = { "field-path-readwrite": ["fieldpath", "local"], "field-path-readonly": ["fieldpath", "local"], "mono-trait-call": ["trait", "direct"], "param-bound": ["param", "len"] };
      const [taxArm, directArm] = pairs[shape];
      if (wt?.[taxArm] !== undefined && wt?.[directArm] !== undefined) {
        const wtRatio = wt[taxArm] / wt[directArm];
        assert.ok(
          wtRatio <= bar,
          `${shape}: the wasmtime ratio reads ${wtRatio.toFixed(3)} — above the ${bar} bar (the inline refused, or the scalar-fallback gap widened)`,
        );
      }
    }
  });

  it("the param-bound cure's own record holds: the checked state shows the tax, the cured state lands at parity", () => {
    // lab/results/taxes-cure3.json (lab/taxescure3-ab.mjs): the bounds
    // pass's one-time loop prelude judged through its own lever
    // (boundsPreludeOpt), on the scalar grid (features:[] both sides,
    // the census's SIMD-off convention) where the prelude's delta
    // isolates from the vectorizer's standing min-bound conjunct, and
    // the simd grid where that conjunct carries the walk in both
    // states. The readings are committed numbers taken under the
    // harness's calibration law (the per-round calibration kernel's
    // ratios ride the record; poisoned rounds never count), so this pin
    // needs no load gate of its own. The bars: the checked state must
    // still SHOW the tax (a lever that stopped refusing would read
    // parity here — the pin reds on the lever's death), the cured state
    // must land at parity with the length-bounded control, and the
    // wasmtime bars carry the min-of-2 clocked protocol's headroom.
    const record = JSON.parse(readFileSync(join(root, "lab/results/taxes-cure3.json"), "utf8"));
    assert.equal(record.schema, "rho-taxes-ab/1", "the cure record carries the taxes schema");
    const shape = record.shapes?.["param-bound"];
    assert.ok(shape, "the cure record carries no param-bound shape");
    assert.ok(shape.v8?.builds?.scalar && shape.v8?.builds?.simd, "the record carries both build grids");
    const readTax = (engine, build, state) => {
      const entry = shape[engine]?.builds?.[build]?.[state];
      assert.ok(entry?.ratios?.tax !== undefined, `the ${engine}/${build}/${state} tax reading is missing`);
      return entry.ratios.tax;
    };
    // The scalar grid: the bounds prelude's own judgment.
    const scChecked = readTax("v8", "scalar", "checked");
    const scCured = readTax("v8", "scalar", "cured");
    assert.ok(
      scChecked >= 1.5,
      `the scalar checked state reads tax ${scChecked} — the pre-cure shape no longer shows the tax (the lever refuses nothing; re-take the record)`,
    );
    assert.ok(
      scCured <= 1.1,
      `the scalar cured state reads tax ${scCured} — the prelude cure regressed above parity with the length-bounded control`,
    );
    // The simd grid: the standing conjunct in both states (the shipped
    // reading the reference pin holds beside this one).
    for (const state of ["checked", "cured"]) {
      const t = readTax("v8", "simd", state);
      assert.ok(t <= 1.1, `the simd ${state} state reads tax ${t} — the shipped walk regressed above parity`);
    }
    // The wasmtime legs, when the record carries them (the harness's
    // --skip-wasmtime convention): the same judgment with the clocked
    // protocol's headroom (min-of-2 short spawns on a shared machine).
    if (shape.wasmtime?.builds?.scalar) {
      const wtChecked = readTax("wasmtime", "scalar", "checked");
      const wtCured = readTax("wasmtime", "scalar", "cured");
      assert.ok(wtChecked >= 1.4, `the wasmtime scalar checked state reads tax ${wtChecked} — the pre-cure shape lost its tax`);
      assert.ok(wtCured <= 1.2, `the wasmtime scalar cured state reads tax ${wtCured} — the cure regressed above parity`);
      for (const state of ["checked", "cured"]) {
        const t = readTax("wasmtime", "simd", state);
        assert.ok(t <= 1.2, `the wasmtime simd ${state} state reads tax ${t} — the shipped walk regressed above parity`);
      }
    }
  });

  it("the boundary record carries the copy and view directions, in and out, at a large size", () => {
    const record = JSON.parse(readFileSync(boundaryPath, "utf8"));
    const sizes = record.boundary?.sizes ?? {};
    assert.ok(Object.keys(sizes).length >= 1, "the boundary record carries no sizes");
    for (const [name, entry] of Object.entries(sizes)) {
      for (const arm of ["in-copy", "in-view", "view-write", "out-copy", "out-view"]) {
        assert.equal(typeof entry.arms?.[arm], "number", `${name}: the ${arm} arm is unmeasured`);
      }
      assert.ok(entry.size >= 4096, `${name}: the boundary size ${entry.size} is not a large array`);
    }
  });
});

describe("numerics: the shipped-surface review's standing law", () => {
  // The shipped surface is reviewed against the design record
  // (`spec/internals/numeric-surface.md`). The review's verdict rode the
  // retired release ledger and left with it; the standing law this file
  // holds is the review's own substrate: the design record's reviewed
  // sections — the coverage law and floors, the reduction order, the
  // threads arms' thresholds — must keep their `Testable form.` markers,
  // the per-section testable forms every surface review walks. The
  // judge-clean record law the verdict's green fill rode lives with the
  // numerical gate itself (`lab/numerics/gate.mjs`, pinned in
  // tools/release-gates.test.mjs): every committed census record judges
  // clean on every gate run — zero broken readings, zero unfiled misses,
  // fresh-stamped or red.
  const DESIGN = join(root, "spec", "internals", "numeric-surface.md");

  it("the reviewed sections of the design record exist with their Testable-form markers", () => {
    const text = readFileSync(DESIGN, "utf8");
    for (const section of [
      "## 18 Performance classes and floors",
      "## 19 The reduction order",
      "## 20 The threads arms' thresholds",
    ]) {
      assert.ok(text.includes(section), `the design record carries no "${section}" — the review's section list drifted`);
    }
    // Every reviewed section states what its claims reduce to; a design
    // record whose Testable forms vanish cannot be reviewed against.
    const markers = [...text.matchAll(/Testable form\./g)].length;
    assert.ok(
      markers >= 20,
      `the design record carries ${markers} "Testable form." markers — the per-section testable forms the review walks are missing`,
    );
  });
});

describe("numerics: the gap-filing mapping is lawful (generated, drift-checked, exit-enforced)", () => {
  // The mapping law (the numerical design record): the gap-to-row mapping
  // lives in the census record, is GENERATED from the measurements by
  // the one classifier (lab/numerics/gapfile.mjs), and is drift-checked
  // like every generated table, so re-classifying a gap is a change to
  // a record and not a remark. A promise row that misses and has no gap
  // filed against it is itself a finding, enforced in the take's exit
  // status. These pins plant the three breaches the law exists for:
  // an unfiled miss, a hand-edited class, and the unclassifiable delta.
  const GATE = join(root, "lab", "numerics", "gate.mjs");
  const CENSUS = join(root, "lab", "results", "numerics-census.json");
  // The fixture: a synthetic census whose promise readings genuinely miss
  // and whose filing the classifier generates — the magnitude rows' four
  // acceleration readings ride 1.74–1.78x against the f64 family's 2.2
  // bar (the widened walk under the bar, the honest-speedup class), the
  // same shape the derivation pin builds below. The committed record's
  // own promise floors all hold since the 2027-01-02 cures (the convolve
  // ladder, the mac rows' copyAt: 2 same-bytes join, the FFT's stage
  // split), so the plants ride a fixture whose misses are by
  // construction — the real record's zero-miss state can never starve
  // the law's pins.
  const MISSED_ROW = "kernels/cmath.magnitudeIntoC128-f64";
  const MISSED_KEY = "acceleration:v8:n=4096";
  // The synthetic record with its derived contract — the classifier's
  // own output, so the plants start from a lawful filing.
  const mkFixtureRecord = async () => {
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const mkRow = (module, op, ms, wtMs) => ({
      family: "complex",
      module,
      op,
      dtype: "f64",
      class: "Accelerated",
      floors: ["acceleration"],
      sizes: {
        "n=4096": {
          sizeKey: "n=4096",
          bulk: true,
          leg: "both",
          minMs: ms,
          engines: { wasmtime: { minMs: wtMs } },
        },
      },
    });
    const record = {
      schema: "rho-numerics/1",
      record: "census",
      rows: {
        "kernels/cmath.magnitudeIntoC128-f64": mkRow("kernels/cmath", "magnitudeIntoC128", { kernels: 3.1945, scalar: 5.6842, plain: 10.8615, js: 763.189 }, { kernels: 4.107, scalar: 7.167 }),
        "kernels/cmath.magnitudeC128-f64": mkRow("kernels/cmath", "magnitudeC128", { kernels: 3.957, scalar: 6.8835, plain: 6.9089, js: 762.5622 }, { kernels: 4.552, scalar: 7.987 }),
      },
      copyReferences: {},
    };
    const regen = deriveContract(record, new Map());
    record.contract = regen.contract;
    assert.deepEqual(unfiledFindings(record), [], "the synthetic record files every miss the classifier generates");
    return record;
  };

  it("an unfiled promise miss reds the verdict path and the take's exit law (pin: the finding is named, never passed)", { timeout: 120_000 }, async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const record = JSON.parse(readFileSync(CENSUS, "utf8"));
    // The committed take's law holds: every promise miss filed — the
    // committed record judges clean (its promise floors hold whole).
    assert.deepEqual(unfiledFindings(record), [], "the committed record files every promise miss");
    // The plant, on the synthetic record: strip the filing from a missed
    // promise floor. The deltas still name widened-below-bar (the walk
    // widened and parity holds — the honest speedup under the family
    // bar — so the refusal predicate does not fire); without the filing
    // the row IS the finding.
    const fixtureRecord = await mkFixtureRecord();
    const entry = fixtureRecord.contract.table[MISSED_ROW].floors[MISSED_KEY];
    assert.equal(entry.verdict, "miss", "the fixture row misses in the synthetic record");
    assert.ok((entry.gaps ?? []).length > 0, "the fixture row files a gap in the synthetic record");
    delete entry.gaps;
    const findings = unfiledFindings(fixtureRecord);
    assert.equal(findings.length, 1, "the planted unfiled miss is the one finding");
    assert.match(findings[0], new RegExp(`${MISSED_ROW} ${MISSED_KEY.replace(/[:]/g, "\\:")}`), "the finding names the row and the floor entry");
    const dir = mkdtempSync(join(tmpdir(), "gapmap-pin-"));
    try {
      const fixture = join(dir, "unfiled-census.json");
      writeFileSync(fixture, JSON.stringify(fixtureRecord));
      // The verdict path (the release gate's consumption): the unfiled
      // miss reads as a gapless miss line and the tally's findings
      // count names it — a verdict that stayed green here would be
      // reading filings, not deltas.
      const run = spawnSync(process.execPath, [GATE, "--verdict", fixture], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(run.status, 0, `the verdict run exits 0 (the tally is the truth):\n${run.stderr}`);
      const line = run.stdout.split("\n").find((l) => l.includes(`promise-miss ${MISSED_ROW}/${MISSED_KEY}`));
      assert.ok(line, "the planted row's miss line prints");
      assert.ok(!line.includes("(gaps:"), "the unfiled miss carries no gap text — the line states the finding");
      const tally = /findings=(\d+)/.exec(run.stdout);
      assert.ok(tally && Number(tally[1]) >= 1, `the tally's findings count names the unfiled miss:\n${run.stdout.slice(-500)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a hand-edited gap class the arm deltas contradict reds the drift guard (pin: re-classifying is a record change, never a remark)", { timeout: 120_000 }, async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const record = JSON.parse(readFileSync(CENSUS, "utf8"));
    // The committed mapping re-derives: the guard is green on the truth.
    assert.deepEqual(gapDrift(record), [], "the committed mapping re-derives from its own deltas");
    // The plant, on the synthetic record: swap the recorded classes for
    // one the deltas do not name. The readings' face (the accelerated
    // arm's 1.78x speedup over its SIMD-off twin — a genuinely widened
    // walk reading the honest f64 width below the 2.2 bar) files
    // widened-below-bar; host-boundary-copy's law is the boundary
    // record's crossing, which this row never rides.
    const fixtureRecord = await mkFixtureRecord();
    const entry = fixtureRecord.contract.table[MISSED_ROW].floors[MISSED_KEY];
    assert.deepEqual(entry.gaps, ["widened-below-bar"], "the synthetic filing is the widened-below-bar class");
    entry.gaps = ["host-boundary-copy"];
    const drift = gapDrift(fixtureRecord);
    assert.equal(drift.length, 1, "the planted class is the one drift failure");
    assert.match(drift[0], new RegExp(MISSED_ROW.replace(/[/.]/g, "\\$&")), "the drift names the row");
    assert.match(drift[0], /disagrees with the filing the arm deltas name/, "the drift names the law");
    assert.match(drift[0], /widened-below-bar/, "the drift names the filing the deltas demand");
    const dir = mkdtempSync(join(tmpdir(), "gapmap-pin-"));
    try {
      const fixture = join(dir, "handfiled-census.json");
      writeFileSync(fixture, JSON.stringify(fixtureRecord));
      // The gate's judge mode reds on the planted mapping.
      const run = spawnSync(process.execPath, [GATE, "--record", fixture], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(run.status, 1, `the gate reds on the hand-edited filing:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /disagrees with the filing the arm deltas name/, "the gate's failure names the filing-drift law");
      assert.match(run.stderr, new RegExp(MISSED_ROW.replace(/[/.]/g, "\\$&")), "the gate's failure names the row");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a hand-edited gapToRows index reds the drift guard (pin: the mapping index is generated from the filings, never edited)", { timeout: 120_000 }, async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const record = JSON.parse(readFileSync(CENSUS, "utf8"));
    // The committed index re-derives from the table's own filings — the
    // committed record's promise floors hold whole, so its index is the
    // empty mapping, and the empty mapping re-derives from zero filings.
    assert.deepEqual(gapToRowsDrift(record), [], "the committed index re-derives from the filings");
    // The plant, on the synthetic record (whose four magnitude readings
    // genuinely file widened-below-bar): hand-widen the class with an
    // entry the filings do not carry (the matmulInto row holds its
    // acceleration floor on V8 — the index carries no such filing), and
    // hand-add a class the filings do not generate — both edits leave
    // the filings (and the deltas behind them) untouched, so ONLY the
    // index check can catch them.
    const fixtureRecord = await mkFixtureRecord();
    const planted = fixtureRecord.contract.gapToRows["widened-below-bar"].slice();
    assert.ok(!planted.includes("kernels/gemm.matmulInto-f64:acceleration:v8:m=64,k=64,n=64"), "the plant entry is genuinely absent from the fixture index");
    planted.push("kernels/gemm.matmulInto-f64:acceleration:v8:m=64,k=64,n=64");
    fixtureRecord.contract.gapToRows["widened-below-bar"] = planted;
    fixtureRecord.contract.gapToRows["mono-trait-call"] = ["kernels/cmath.magnitudeC128-f64:acceleration:wasmtime:n=4096"];
    const drift = gapToRowsDrift(fixtureRecord);
    assert.equal(drift.length, 2, "the two hand edits are the two drift failures");
    assert.match(drift[0] + drift[1], /widened-below-bar/, "the drift names the widened class");
    assert.match(drift[0] + drift[1], /mono-trait-call/, "the drift names the hand-added class");
    assert.match(drift[0] + drift[1], /generated from the measurements, never hand-edited/, "the drift names the law");
    const dir = mkdtempSync(join(tmpdir(), "gapmap-pin-"));
    try {
      const fixture = join(dir, "handindexed-census.json");
      writeFileSync(fixture, JSON.stringify(fixtureRecord));
      // The gate's judge mode reds on the planted index.
      const run = spawnSync(process.execPath, [GATE, "--record", fixture], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(run.status, 1, `the gate reds on the hand-edited index:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stderr, /disagrees with the mapping the table's own filings generate/, "the gate's failure names the mapping-drift law");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the cut reads off the table mechanically: zero promise misses hold nothing, a synthetic promise miss holds its class (pin: which gap holds the cut is read off the table, never argued)", { timeout: 120_000 }, async () => {
    const record = JSON.parse(readFileSync(CENSUS, "utf8"));
    // The gap rule's mechanical answer on the current tree: the 2027-01-02
    // cures took every census promise floor to holds — the convolve
    // ladder (widened-below-bar out), the mac rows' copyAt: 2 same-bytes
    // join (wrapper-chain out), the FFT's stage split (both classes' last
    // filings out) — so the committed table holds NO gap against the cut:
    // the cut is met, and the empty answer is the mechanism's own reading.
    const cut = cutGaps(record);
    assert.deepEqual(cut, [], "the committed table holds no gap against the cut — every promise floor holds");
    // The mechanism stays pinned on the synthetic record: its four
    // magnitude readings genuinely miss and file widened-below-bar, so
    // the cut reads exactly that class, each filing a promise floor that
    // misses with the class named, the promise subset of the index.
    const fixtureRecord = await mkFixtureRecord();
    const fixtureCut = cutGaps(fixtureRecord);
    assert.deepEqual(
      fixtureCut.map((c) => c.gap).sort(),
      ["widened-below-bar"],
      "the synthetic cut set is the filed class",
    );
    for (const { gap, filings } of [fixtureCut.find((c) => c.gap === "widened-below-bar")]) {
      for (const entry of filings) {
        const [id, floor, engine, sizeKey] = entry.split(":");
        const f = fixtureRecord.contract.table[id]?.floors?.[`${floor}:${engine}:${sizeKey}`];
        assert.ok(f, `${gap}: the filing ${entry} names a stored floor entry`);
        assert.equal(f.promise, true, `${gap}: ${entry} is a promise floor`);
        assert.equal(f.verdict, "miss", `${gap}: ${entry} misses its floor`);
        assert.ok((f.gaps ?? []).includes(gap), `${gap}: the row's own filing names the class`);
      }
      assert.ok(
        filings.length <= (fixtureRecord.contract.gapToRows[gap] ?? []).length,
        `${gap}: the cut filings are the promise subset of the mapping's entries`,
      );
      const indexed = new Set(fixtureRecord.contract.gapToRows[gap] ?? []);
      for (const entry of filings) {
        assert.ok(indexed.has(entry), `${gap}: the mapping index carries the cut filing ${entry}`);
      }
    }
  });

  it("a gap filed only under a reported floor does not hold the cut (pin: the promise rows decide)", () => {
    // A synthetic table: the same class filed against one Rust-band miss
    // (reported, not held-on) and one acceleration miss (a promise row).
    // The derivation answers with the promise filing alone; strip it and
    // the gap stops holding the cut. This is the discrimination the gap
    // rule names — the Rust band's misses are stated with their number,
    // never the cut.
    const miss = (promise) => ({ promise, verdict: "miss", gaps: ["wrapper-chain"] });
    const record = {
      schema: "rho-numerics/1",
      record: "census",
      contract: {
        table: {
          "kernels/gemm.matmulIntoF32-f32": { floors: { "rustBand:v8:m=64,k=64,n=64": miss(false) } },
          "kernels/cmath.magnitudeIntoC128-f64": { floors: { "acceleration:v8:n=4096": miss(true) } },
        },
        gapToRows: {
          "wrapper-chain": [
            "kernels/gemm.matmulIntoF32-f32:rustBand:v8:m=64,k=64,n=64",
            "kernels/cmath.magnitudeIntoC128-f64:acceleration:v8:n=4096",
          ],
        },
      },
    };
    assert.deepEqual(
      cutGaps(record),
      [{ gap: "wrapper-chain", filings: ["kernels/cmath.magnitudeIntoC128-f64:acceleration:v8:n=4096"] }],
      "only the promise-miss filing holds the cut",
    );
    record.contract.table["kernels/cmath.magnitudeIntoC128-f64"].floors["acceleration:v8:n=4096"].gaps = [];
    assert.deepEqual(cutGaps(record), [], "a class filed only under reported floors does not hold the cut");
  });

  it("the four cmath magnitude rows' fresh deltas classify lawfully: the widened walk under the bar files the widened-below-bar class (pin: the filing is the deltas' own answer)", async () => {
    // The fresh matrix take's arm deltas for the two complex-modulus
    // rows (lab/results/numerics-census.json, the 2026-12-30 take, both
    // engines at n=4096): the accelerated arm widened — the speedup
    // sits at 1.74-1.78x, under the f64 family's width-derived bar the
    // design record declares (2.2x: the two-lane SIMD width plus the
    // measured amortization band — these rows' walks ride the hypot
    // dependency chain, below the band's lower edge). The vectorizer
    // refusal class does NOT apply: its own applies-clause is the
    // simd-at-scalar-parity signature (speedup under 1.2), and 1.78x is
    // not parity — the walk DID widen (the cfg(simd) library lane's
    // hand-written v128 hypot spelling; the auto-vectorizer's refusal
    // remarks name the outer loop, not the measured walk). The
    // wrapper-chain class does NOT apply either: the library arm reads
    // BELOW its plain-loop twin (kernels/plain 0.29 and 0.57), the
    // opposite of call overhead. The class that names this delta is the
    // catalog's widened-below-bar — the honest speedup under the family
    // bar, the reviewed record change the finding class called for — and
    // the mapping files it on all four readings, so
    // the take exits green with the misses stated and gap-filed.
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const magnitudeInto = { kernels: 3.1945, scalar: 5.6842, plain: 10.8615, js: 763.189 };
    const magnitudeAlloc = { kernels: 3.957, scalar: 6.8835, plain: 6.9089, js: 762.5622 };
    const mkRow = (module, op, ms, wtMs) => ({
      family: "complex",
      module,
      op,
      dtype: "f64",
      class: "Accelerated",
      floors: ["acceleration"],
      sizes: {
        "n=4096": {
          sizeKey: "n=4096",
          bulk: true,
          leg: "both",
          minMs: ms,
          engines: { wasmtime: { minMs: wtMs } },
        },
      },
    });
    const fixture = {
      schema: "rho-numerics/1",
      record: "census",
      rows: {
        "kernels/cmath.magnitudeIntoC128-f64": mkRow("kernels/cmath", "magnitudeIntoC128", magnitudeInto, { kernels: 4.107, scalar: 7.167 }),
        "kernels/cmath.magnitudeC128-f64": mkRow("kernels/cmath", "magnitudeC128", magnitudeAlloc, { kernels: 4.552, scalar: 7.987 }),
      },
      copyReferences: {},
    };
    const regen = deriveContract(fixture, new Map());
    const table = regen.contract.table;
    // The four readings miss exactly as the fresh take recorded them.
    const expected = [
      { row: "kernels/cmath.magnitudeIntoC128-f64", floor: "acceleration", engine: "v8", sizeKey: "n=4096", ratio: 1.7794 },
      { row: "kernels/cmath.magnitudeIntoC128-f64", floor: "acceleration", engine: "wasmtime", sizeKey: "n=4096", ratio: 1.7451 },
      { row: "kernels/cmath.magnitudeC128-f64", floor: "acceleration", engine: "v8", sizeKey: "n=4096", ratio: 1.7396 },
      { row: "kernels/cmath.magnitudeC128-f64", floor: "acceleration", engine: "wasmtime", sizeKey: "n=4096", ratio: 1.7546 },
    ];
    assert.deepEqual(regen.contract.unfiledMisses, [], "the four widened-under-the-bar readings file the class — no finding remains");
    for (const [id, key] of [
      ["kernels/cmath.magnitudeIntoC128-f64", "acceleration:v8:n=4096"],
      ["kernels/cmath.magnitudeIntoC128-f64", "acceleration:wasmtime:n=4096"],
      ["kernels/cmath.magnitudeC128-f64", "acceleration:v8:n=4096"],
      ["kernels/cmath.magnitudeC128-f64", "acceleration:wasmtime:n=4096"],
    ]) {
      const f = table[id].floors[key];
      assert.equal(f.verdict, "miss", `${id}/${key}: the reading misses the f64 family's 2.2 bar`);
      assert.equal(f.promise, true, `${id}/${key}: the acceleration floor is a promise`);
      assert.deepEqual(f.gaps, ["widened-below-bar"], `${id}/${key}: the widened walk files the honest-speedup class`);
      assert.equal(table[id].verdict, "promise-miss", `${id}: the row's verdict is the miss`);
    }
    // The classification facts, pinned beside the fixture so the pin
    // states WHY no class fires: the walk widened (speedup at or over
    // the 1.2 parity bar — refusal's applies-clause names parity) and
    // the library arm sits under its plain twin (no wrapper delta; the
    // wasmtime legs ride the V8 leg's plain arm, the fallback the
    // classifier spells).
    for (const [ms, wtMs] of [[magnitudeInto, { kernels: 4.107 }], [magnitudeAlloc, { kernels: 4.552 }]]) {
      assert.ok(ms.scalar / ms.kernels >= 1.2, `the walk widened: speedup ${(ms.scalar / ms.kernels).toFixed(2)}x is not scalar parity`);
      assert.ok(ms.kernels / ms.plain <= 1.1, `no wrapper delta: kernels/plain ${(ms.kernels / ms.plain).toFixed(2)} sits under the plain twin`);
      assert.ok(wtMs.kernels / ms.plain <= 1.1, `no wrapper delta on the wasmtime leg either (the plain fallback)`);
    }
    // The take's exit law over this record: every miss gap-filed, exit
    // green.
    assert.deepEqual(unfiledFindings(regen), [], "the exit law reads no finding");
    // The contrast that keeps the pin honest: the SAME rows whose
    // deltas sit at scalar parity on every leg (the C64 modulus rows'
    // signature in the same take) DO classify — vectorizer-refusal
    // fires, the filings land, and no finding remains. The magnitude
    // rows' non-classification is the deltas' honest answer, not a dead
    // classifier.
    const parityFixture = JSON.parse(JSON.stringify(fixture));
    for (const row of Object.values(parityFixture.rows)) {
      const entry = row.sizes["n=4096"];
      const kernels = entry.minMs.kernels;
      entry.minMs.scalar = Number((kernels * 1.05).toFixed(4));
      entry.minMs.js = Number((entry.minMs.scalar * 2).toFixed(4));
      entry.engines.wasmtime.minMs.scalar = Number((kernels * 1.05).toFixed(4));
    }
    const parityRegen = deriveContract(parityFixture, new Map());
    assert.deepEqual(
      parityRegen.contract.table["kernels/cmath.magnitudeIntoC128-f64"].floors["acceleration:v8:n=4096"].gaps,
      ["vectorizer-refusal"],
      "the parity-speedup delta files the refusal class",
    );
    assert.deepEqual(parityRegen.contract.unfiledMisses, [], "the parity deltas leave no finding");
    assert.deepEqual(unfiledFindings(parityRegen), [], "the parity record's take exits green");
    // The classifier reads the record's stored remarks: a parity miss
    // whose plain walk itself misses files the refusal class when the
    // vectorizer's own remarks name it, and param-bound-checks when they
    // do not (the predicate the reference record's taxes ground).
    const remarksFixture = JSON.parse(JSON.stringify(parityFixture));
    remarksFixture.rows["kernels/cmath.magnitudeIntoC128-f64"].sizes["n=4096"].minMs.js = 2.0;
    remarksFixture.vecRemarks = { "kernels/cmath.magnitudeIntoC128-f64@n=4096": [{ fn: "main", reason: "body shape" }] };
    const filed = classifyGaps(remarksFixture, { row: "kernels/cmath.magnitudeIntoC128-f64", floor: "parity", engine: "v8", sizeKey: "n=4096" });
    assert.deepEqual(filed, ["vectorizer-refusal"], "the remarks name the refusal");
    delete remarksFixture.vecRemarks;
    const boundFiled = classifyGaps(remarksFixture, { row: "kernels/cmath.magnitudeIntoC128-f64", floor: "parity", engine: "v8", sizeKey: "n=4096" });
    assert.deepEqual(boundFiled, ["param-bound-checks"], "the remarkless delta files the bounds class");
  });
});

describe("numerics: the declared widened copy baseline (copyAt)", () => {
  // The memoryBound floor's law names the memory copy of the SAME BYTES,
  // and for the RGB plane pair the same bytes are 3n — the pair reads n
  // pixels and writes 3n bytes, so the same-size key's n-byte copy moves
  // a third of the traffic and no spelling can hold the bar against it
  // (the algtail record's structural classification). The correction
  // rides the row: a memory-bound row declares `copyAt` (the multiple of
  // the size's bytes its one pass moves each way), the take measures the
  // family copy op at that width into the record's copy references, and
  // the floor's join — the take's derivation, the gate's re-derivation,
  // the merge templates — reads the widened key. Rows recorded before
  // the declaration carry no `copyAt` and keep the same-size join their
  // take rode, so splicing a corrected row never re-judges a stored
  // sibling.
  it("a row declaring copyAt joins the widened reference; a row without it joins the same-size key", async () => {
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const { copyRefKeyFor } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    // The key helper's law: the declaration widens an `n=` key by the
    // multiple, everything else joins the same-size key verbatim.
    const plane = { module: "kernels/bytes", dtype: "byte", copyAt: 3 };
    assert.equal(copyRefKeyFor(plane, "n=4096"), "kernels/bytes@byte@n=12288", "the declared row widens the key by the multiple");
    assert.equal(copyRefKeyFor({ module: "kernels/bytes", dtype: "byte" }, "n=4096"), "kernels/bytes@byte@n=4096", "no declaration, no widening");
    assert.equal(copyRefKeyFor({ ...plane, copyAt: 1 }, "n=4096"), "kernels/bytes@byte@n=4096", "a unit multiple widens nothing");
    assert.equal(copyRefKeyFor(plane, "m=64,k=64,n=64"), "kernels/bytes@byte@m=64,k=64,n=64", "a composite key stays verbatim");
    // The contract derivation against the same readings and the two
    // references: the declared row reads the 3n copy and holds, the
    // undeclared row reads the n-byte copy and misses — the same walk,
    // the bar answered by the baseline's width.
    const mkRow = (copyAt) => ({
      family: "bytes",
      module: "kernels/bytes",
      op: "interleave3Into",
      dtype: "byte",
      class: "Accelerated",
      bound: "memory",
      floors: ["parity", "memoryBound"],
      ...(copyAt !== undefined ? { copyAt } : {}),
      sizes: {
        "n=4096": {
          sizeKey: "n=4096",
          bulk: true,
          leg: "both",
          minMs: { kernels: 0.1776, scalar: 0.7169, plain: 2.8976, js: 1.2252 },
          engines: {},
        },
      },
    });
    const refs = {
      "kernels/bytes@byte@n=4096": { v8: 0.1045 },
      "kernels/bytes@byte@n=12288": { v8: 0.281 },
    };
    const wide = deriveContract(
      { schema: "rho-numerics/1", record: "census", rows: { "kernels/bytes.interleave3Into-byte": mkRow(3) }, copyReferences: refs },
      new Map(),
    );
    const narrow = deriveContract(
      { schema: "rho-numerics/1", record: "census", rows: { "kernels/bytes.interleave3Into-byte": mkRow() }, copyReferences: refs },
      new Map(),
    );
    const wideFloor = wide.contract.table["kernels/bytes.interleave3Into-byte"].floors["memoryBound:v8:n=4096"];
    const narrowFloor = narrow.contract.table["kernels/bytes.interleave3Into-byte"].floors["memoryBound:v8:n=4096"];
    assert.equal(wideFloor.ratio, 0.632, "the declared row joins the 3n reference (0.1776/0.2810)");
    assert.equal(wideFloor.verdict, "holds", "against the same-bytes copy the walk holds the 1.5 bar");
    assert.equal(wide.contract.table["kernels/bytes.interleave3Into-byte"].verdict, "promise-holds", "the declared row's verdict holds");
    assert.equal(narrowFloor.ratio, 1.6995, "the undeclared row joins the same-size reference exactly as the stored rows rode");
    assert.equal(narrowFloor.verdict, "miss", "against the third-of-the-bytes copy the same walk misses");
    assert.equal(narrow.contract.table["kernels/bytes.interleave3Into-byte"].verdict, "promise-miss", "the undeclared row's verdict misses");
  });
});

describe("numerics: the widened join refuses a missing reference (the declared row's negative faces)", () => {
  // The join's law at its sharpest: a row declaring `copyAt` joins the
  // copy measured at the DECLARED width — the same bytes the row moves —
  // and the join reads that one key. The negative faces:
  // - a widened reference the take did not measure (the copyReferences
  //   entry missing) produces NO memoryBound reading — never a silent
  //   same-size fallback, the mis-scoping the algtail record classified —
  //   and the judge refuses the record at the coverage law (the promise
  //   floor unmeasured) while the verdict path names the unmeasured
  //   promise (the release gate reds on the tally's unmeasured count);
  // - a same-size reference's presence does not satisfy the declared
  //   row: the join takes the declared multiple's width or nothing.
  const WIDEN_ROW = "kernels/cmath.macIntoC64-f32";

  /** A healthy one-row census fixture whose row declares copyAt: 2 —
   * the macInto shape (parity holding), the widened key deliberately
   * absent from the copy references unless the caller names one. */
  async function widenedFixture(copyReferences) {
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const record = {
      schema: "rho-numerics/2",
      record: "census",
      baselines: { jsEngine: { version: "widened-join-pin" } },
      rows: {
        [WIDEN_ROW]: {
          family: "elementwise",
          module: "kernels/cmath",
          op: "macIntoC64",
          dtype: "f32",
          class: "Accelerated",
          bound: "memory",
          floors: ["parity", "memoryBound"],
          copyAt: 2,
          sizes: {
            "n=4096": {
              sizeKey: "n=4096",
              bulk: true,
              leg: "both",
              minMs: { kernels: 0.5, scalar: 2.0, plain: 1.0, js: 4.0 },
              engines: {},
            },
          },
        },
      },
      copyReferences,
    };
    const regen = deriveContract(record, new Map());
    record.contract = regen.contract;
    return record;
  }

  const noMemoryBoundReading = (record, why) => {
    const joined = Object.keys(record.contract.table[WIDEN_ROW].floors).filter((k) => k.startsWith("memoryBound"));
    assert.deepEqual(
      joined,
      [],
      `${why}: the memoryBound floor must carry no reading (found ${JSON.stringify(joined)}) — the declared row joins the widened key or nothing, never a same-size fallback`,
    );
    // The row-level verdict stays green on the floors it did judge
    // (parity holds) — the derivation itself raises no finding. That
    // silence is exactly why the refusal lives at the coverage law: the
    // judge never skips a declared promise floor, and the third test
    // pins its red.
    assert.equal(
      record.contract.table[WIDEN_ROW].verdict,
      "promise-holds",
      `${why}: the row verdict rides the floors it judged — the missing reference's refusal is the coverage law's, not the verdict rule's`,
    );
  };

  it("a row declaring copyAt whose widened reference the take did not measure produces no memoryBound reading — the judge refuses, never a silent join", async () => {
    const record = await widenedFixture({});
    noMemoryBoundReading(record, "the copyReferences map carries no widened key");
    // The absence rides neither finding class — the refusal lives at the
    // coverage law, pinned on the judge below.
    assert.deepEqual(unfiledFindings(record), [], "the missing reference is no unfiled miss — the reading was never joined");
    assert.deepEqual(brokenReadings(record), [], "the missing reference is no broken reading — every measured wall is healthy");
  });

  it("a same-size reference's presence does not satisfy the declared row — the join takes the declared width, never the same-size key", async () => {
    // The narrow key is present and healthy; the widened key is not. The
    // join reads the declared multiple's width alone: the narrow copy's
    // wall (a third to a half of the row's bytes, the mis-scoping the
    // algtail record classified structurally) must not ride in as the
    // row's baseline.
    const record = await widenedFixture({ "kernels/cmath@f32@n=4096": { v8: 0.25 } });
    noMemoryBoundReading(record, "only the same-size key is measured");
  });

  it("the judge reds on a stored record carrying the missing widened reference; the verdict path names the unmeasured promise", { timeout: 120_000 }, async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const GATE = join(root, "lab", "numerics", "gate.mjs");
    const dir = mkdtempSync(join(tmpdir(), "widen-join-pin-"));
    try {
      for (const [name, refs] of [
        ["missing-census.json", {}],
        ["narrow-only-census.json", { "kernels/cmath@f32@n=4096": { v8: 0.25 } }],
      ]) {
        const record = await widenedFixture(refs);
        const path = join(dir, name);
        writeFileSync(path, JSON.stringify(record));
        // The judge: the coverage law's refusal, naming the row, the
        // floor and the engine.
        const judge = spawnSync(process.execPath, [GATE, "--record", path], { cwd: root, encoding: "utf8", timeout: 90_000 });
        assert.equal(judge.status, 1, `the judge must red on the missing widened reference (${name}):\n${judge.stdout}\n${judge.stderr}`);
        assert.match(judge.stderr, /GATE RED/, "the coverage refusal is the judge's failure");
        assert.match(
          judge.stderr,
          /kernels\/cmath\.macIntoC64-f32: the promise floor memoryBound is unmeasured on v8/,
          "the failure names the row, the floor and the engine",
        );
      }
      // The verdict path: the tally is the truth — the unmeasured promise
      // names itself in the output and the count (the release gate reds
      // on an unmeasured count above zero).
      const verdictPath = join(dir, "verdict-census.json");
      writeFileSync(verdictPath, JSON.stringify(await widenedFixture({})));
      const verdict = spawnSync(process.execPath, [GATE, "--verdict", verdictPath], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(verdict.status, 0, `the verdict exits 0 when the record judged (the tally is the truth):\n${verdict.stderr}`);
      assert.match(
        verdict.stdout,
        /promise-unmeasured kernels\/cmath\.macIntoC64-f32: the promise floor memoryBound carries no reading on v8/,
        "the verdict names the unmeasured memoryBound promise",
      );
      const tally = /unmeasured=(\d+)/.exec(verdict.stdout);
      assert.ok(tally && Number(tally[1]) >= 1, `the tally's unmeasured count carries the missing reference's face:\n${verdict.stdout.slice(-300)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("numerics: the copyAt declaration's drift law (the stated arithmetic and the declared multiple agree)", () => {
  // The declaration is stated twice — the row's `copyAt` field and the
  // row's own note, which spells the pass's window arithmetic and the
  // multiple it names. The two statements are one fact: a declaration
  // edited without its stated arithmetic (copyAt: 2 on a row whose pass
  // moves 3n bytes — the note still stating the true arithmetic, so the
  // join measures the wrong bytes) is the drift class every generated
  // number is held to, and it reds here, in both directions. The
  // declared set itself is held: a new widened row lands with its stated
  // arithmetic in the set; a retired one leaves it.
  it("every copyAt declaration's note restates the same multiple with the same-bytes clause, and every stated declaration is the row's — in both directions", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    for (const row of ROWS) {
      const stated = [...(row.note ?? "").matchAll(/copyAt:\s*(\d+)/g)].map((m) => Number(m[1]));
      if (row.copyAt !== undefined) {
        assert.ok(
          (row.floors ?? []).includes("memoryBound"),
          `${row.id}: the row declares copyAt: ${row.copyAt} but carries no memoryBound floor — the take measures the widened reference for memory-bound rows alone, so a declaration without the floor is dead surface whose join reads a missing key`,
        );
        assert.ok(
          row.note !== undefined,
          `${row.id}: the row declares copyAt: ${row.copyAt} with no note — the stated arithmetic is the declaration's own record`,
        );
        assert.deepEqual(
          stated,
          [row.copyAt],
          `${row.id}: the note states copyAt ${JSON.stringify(stated)} but the row declares ${row.copyAt} — the stated arithmetic and the declared multiple are one fact, never two; change both together or the join measures the wrong bytes`,
        );
        assert.match(
          row.note,
          /the same bytes/,
          `${row.id}: the note must tie the declared width to the memory-bound baseline's law (the memory copy of the same bytes)`,
        );
      } else {
        assert.deepEqual(
          stated,
          [],
          `${row.id}: the note states copyAt ${JSON.stringify(stated)} but the row declares no multiple — a stated declaration the row does not carry is the same drift`,
        );
      }
    }
    const declared = ROWS.filter((r) => r.copyAt !== undefined).map((r) => `${r.id}:${r.copyAt}`).sort();
    assert.deepEqual(
      declared,
      [
        "kernels/bytes.deinterleave3Into-byte:3",
        "kernels/bytes.interleave3Into-byte:3",
        "kernels/cmath.macIntoC128-f64:2",
        "kernels/cmath.macIntoC64-f32:2",
      ],
      "the declared widened rows are the four same-bytes declarations (the RGB plane pair at 3, the two mac rows at 2) — a new declaration lands with its note's stated arithmetic named here, a retired one leaves the set",
    );
  });
});

describe("numerics: the merge form never drops a stored size (the shrinking take's refusal)", () => {
  // The --rows merge form's shape law: the fresh take measures every size
  // the stored row carries — a merge whose take would silently drop a
  // stored sweep size is a narrower take than the record's own, and it
  // fails before anything writes, naming the operator's lever (widen
  // --sweep). Pinned end to end on the real command: a stored row
  // carrying a sweep size the --sweep none take will not measure, the
  // refusal's message, and the base record untouched after it.
  it("a --rows take narrower than the stored shape set fails before writing, naming widen --sweep", { timeout: 180_000 }, async (t) => {
    if (skipIfSaturated(t)) return;
    const { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "merge-drop-pin-"));
    try {
      const outDir = join(dir, "out");
      mkdirSync(outDir, { recursive: true });
      const basePath = join(outDir, "numerics-census.json");
      // The base carries the axpy row at its bulk size plus one sweep
      // size; the --sweep none take measures the bulk alone, so the
      // merge would drop n=8 — the exact shrinking take the law refuses.
      const base = {
        schema: "rho-numerics/2",
        record: "census",
        rows: {
          "kernels/vectorf32.axpyInto-f32": {
            family: "elementwise",
            module: "kernels/vectorf32",
            op: "axpyInto",
            dtype: "f32",
            class: "Accelerated",
            bound: "memory",
            floors: ["parity", "memoryBound"],
            sizes: {
              "n=4096": { sizeKey: "n=4096", bulk: true, leg: "both" },
              "n=8": { sizeKey: "n=8", bulk: false, leg: "v8" },
            },
          },
        },
        contract: { table: {}, unfiledMisses: [], gapToRows: {} },
      };
      writeFileSync(basePath, JSON.stringify(base));
      const before = readFileSync(basePath, "utf8");
      const run = spawnSync(
        process.execPath,
        [
          join(root, "lab/numerics/numerics-run.mjs"),
          "--records", "census",
          "--rows", "axpyInto-f32",
          "--sweep", "none",
          "--rounds", "1",
          "--skip-wasmtime",
          "--skip-rust",
          "--out-dir", outDir,
        ],
        { cwd: root, encoding: "utf8", timeout: 160_000 },
      );
      assert.equal(run.status, 1, `the shrinking merge take must fail:\n${run.stdout.slice(-1200)}\n${run.stderr.slice(-1200)}`);
      assert.match(
        run.stderr,
        /kernels\/vectorf32\.axpyInto-f32: the merge take measures n=4096 but the stored row carries n=8/,
        "the refusal names the row, the measured set and the dropped size",
      );
      assert.match(run.stderr, /widen --sweep/, "the refusal names the operator's lever");
      assert.match(run.stderr, /never loses a measured size/, "the refusal names the law");
      assert.equal(readFileSync(basePath, "utf8"), before, "the refusal fires before anything writes — the base record is untouched");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("numerics: the boundary record's crossing law (the copy directions pay the crossing the view directions skip)", () => {
  // The host-boundary-copy class's own basis: the copy arms' timed
  // regions carry the crossing (the bulk set beside the module call, the
  // copy-out beside the answer read) and the view arms' do not, so at
  // the bulk face — where the crossing is real work far above the
  // min-of-rounds noise — every copy arm reads strictly above its view
  // arm. The 4096 small face is the crossing-is-the-whole-cost shape,
  // but its walls are noise-dominated (the committed record's own
  // out-copy sits under out-view there); the law's face is the bulk one.
  it("the record carries the bulk and the small faces, and the bulk face's copy arms read above their view arms", () => {
    const record = JSON.parse(readFileSync(join(root, "lab", "results", "numerics-boundary.json"), "utf8"));
    const sizes = Object.values(record.boundary?.sizes ?? {});
    const bulk = sizes.find((e) => e.size >= (1 << 20));
    const small = sizes.find((e) => e.size === 4096);
    assert.ok(bulk, "the boundary record carries no bulk face — the crossing must be measured where it is above noise");
    assert.ok(small, "the boundary record carries no 4096 small face — the shape where the crossing is the whole cost");
    for (const [copy, view] of [["in-copy", "in-view"], ["out-copy", "out-view"]]) {
      assert.ok(
        bulk.arms[copy] > bulk.arms[view],
        `the bulk face's ${copy} reads ${bulk.arms[copy]} against ${view}'s ${bulk.arms[view]} — the copy direction pays the crossing the view direction skips, and a copy arm at or under its view arm is the boundary law broken (the crossing cured away, or a broken measurement): re-take the boundary record`,
      );
    }
  });
});

describe("numerics: the wall law (a reading that is not a positive finite number is a broken reading, never a data point)", () => {
  // The clock seam's lesson, held at the record's own doors: the
  // committed census's wasmtime legs once carried negative scalar walls
  // (the clocked timestamp's unmasked low word sign-extended — the mask
  // cure and its behavioral pins live in the clock-seam describe above),
  // and the negative readings rode into the contract as dishonest
  // ratios: a negative speedup reads as a huge one, a negative ceiling
  // as a hold. The wall law refuses them at every door — deriveContract
  // attaches the findings beside the unfiled misses and the take's exit
  // law fails on them naming the row, engine, size, arm and reading;
  // the gate's judge mode reds on a stored record carrying one; the
  // verdict path names each in its output and counts it in the
  // findings. A zero wall is equally broken: a wall of zero time
  // measured nothing. The committed record reds the judge until the
  // final matrix take re-measures its wasmtime legs healthy on the
  // cured tree — that interim red is the honest state, and these pins
  // hold the law on planted fixtures, not on the committed record.
  const GATE = join(root, "lab", "numerics", "gate.mjs");
  const WALL_ROW = "kernels/cmath.magnitudeIntoC128-f64";

  /** A healthy one-row census fixture (positive walls on both engines;
   * the v8 acceleration ratio holds, so the fixture's verdicts are
   * green). */
  function wallFixture() {
    return {
      schema: "rho-numerics/1",
      record: "census",
      baselines: { jsEngine: { version: "wall-law-pin" } },
      rows: {
        [WALL_ROW]: {
          family: "complex",
          module: "kernels/cmath",
          op: "magnitudeIntoC128",
          dtype: "f64",
          class: "Accelerated",
          floors: ["acceleration"],
          sizes: {
            "n=4096": {
              sizeKey: "n=4096",
              bulk: true,
              leg: "both",
              minMs: { kernels: 67.8179, scalar: 1535.7773, plain: 1741.354, js: 1069.1863 },
              engines: { wasmtime: { minMs: { kernels: 50.876, scalar: 889.0 } } },
            },
          },
        },
      },
      copyReferences: {},
      contract: { table: {} },
    };
  }

  it("a planted negative wall reds deriveContract's verdict path with the finding named", async () => {
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const fixture = wallFixture();
    fixture.rows[WALL_ROW].sizes["n=4096"].engines.wasmtime.minMs.scalar = -1725.031;
    const regen = deriveContract(fixture, new Map());
    const broken = regen.contract.brokenReadings;
    assert.equal(broken.length, 1, "the planted wall is the one broken reading");
    assert.match(broken[0], new RegExp(`${WALL_ROW.replace(/[/.]/g, "\\$&")}@n=4096`), "the finding names the row and the size");
    assert.match(broken[0], /wasmtime arm scalar/, "the finding names the engine and the arm");
    assert.match(broken[0], /-1725\.031/, "the finding names the reading itself");
    assert.match(broken[0], /broken reading/, "the finding names the law");
    // The same refusal at the pure law's own door.
    assert.deepEqual(brokenReadings(fixture), regen.contract.brokenReadings, "the derivation and the law read the same findings");
  });

  it("a planted zero wall reds the same way (a wall of zero time measured nothing)", async () => {
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const fixture = wallFixture();
    fixture.rows[WALL_ROW].sizes["n=4096"].minMs.scalar = 0;
    const regen = deriveContract(fixture, new Map());
    const broken = regen.contract.brokenReadings;
    assert.equal(broken.length, 1, "the planted zero is the one broken reading");
    assert.match(broken[0], /v8 arm scalar/, "the finding names the engine and the arm");
    assert.match(broken[0], /reads 0 /, "the finding names the zero");
    // A NaN wall is the same breach class.
    const nanFixture = wallFixture();
    nanFixture.rows[WALL_ROW].sizes["n=4096"].engines.wasmtime.minMs.kernels = Number.NaN;
    assert.match(deriveContract(nanFixture, new Map()).contract.brokenReadings[0], /reads NaN/, "a NaN wall is a broken reading");
  });

  it("the healthy path stays green — the law never fires on a measurement", async () => {
    const { deriveContract } = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
    const regen = deriveContract(wallFixture(), new Map());
    assert.deepEqual(regen.contract.brokenReadings, [], "the healthy walls ride clean");
    assert.deepEqual(regen.contract.unfiledMisses, [], "the healthy fixture carries no finding at all");
  });

  it("the gate's judge mode reds on a stored negative wall; the verdict path names it", { timeout: 120_000 }, async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const brokenFixture = wallFixture();
    brokenFixture.rows[WALL_ROW].sizes["n=4096"].engines.wasmtime.minMs.scalar = -1725.031;
    const dir = mkdtempSync(join(tmpdir(), "wall-law-pin-"));
    try {
      const path = join(dir, "broken-census.json");
      writeFileSync(path, JSON.stringify(brokenFixture));
      // The judge mode: the stored negative is the one failure, named.
      const judge = spawnSync(process.execPath, [GATE, "--record", path], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(judge.status, 1, `the gate reds on the stored negative:\n${judge.stdout}\n${judge.stderr}`);
      assert.match(judge.stderr, /GATE RED \(1\)/, "the wall finding is the gate's one failure");
      assert.match(judge.stderr, /broken reading/, "the failure names the wall law");
      assert.match(judge.stderr, new RegExp(`${WALL_ROW.replace(/[/.]/g, "\\$&")}@n=4096`), "the failure names the row and the size");
      assert.match(judge.stderr, /wasmtime arm scalar/, "the failure names the engine and the arm");
      assert.match(judge.stderr, /-1725\.031/, "the failure names the reading itself");
      // The verdict path: the tally is the truth, and the broken
      // reading names itself in the output and the findings count.
      const verdict = spawnSync(process.execPath, [GATE, "--verdict", path], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(verdict.status, 0, `the verdict exits 0 when the record judged (the tally is the truth):\n${verdict.stderr}`);
      assert.match(
        verdict.stdout,
        new RegExp(`broken-reading ${WALL_ROW.replace(/[/.]/g, "\\$&")}@n=4096 wasmtime arm scalar: the wall reads -1725\\.031`),
        "the verdict names the broken reading",
      );
      const tally = /findings=(\d+)/.exec(verdict.stdout);
      assert.ok(tally && Number(tally[1]) >= 1, `the tally's findings count carries the broken reading:\n${verdict.stdout.slice(-300)}`);
      // The healthy contrast: the same record with its wall measured
      // rides the judge green.
      const healthyPath = join(dir, "healthy-census.json");
      writeFileSync(healthyPath, JSON.stringify(wallFixture()));
      const healthy = spawnSync(process.execPath, [GATE, "--record", healthyPath], { cwd: root, encoding: "utf8", timeout: 90_000 });
      assert.equal(healthy.status, 0, `the judge stays green on a healthy record:\n${healthy.stdout}\n${healthy.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("numerics: the clocked driver's timestamp assembly (the clock seam)", () => {
  // The clocked spelling reads the WASI monotonic clock into a 16-byte
  // buffer and assembles the 64-bit ns timestamp from its two words. The
  // low word arrives through a signed load; assembled unmasked, any
  // timestamp whose low word's high bit is set (every run past ~2.147 s
  // of process time) sign-extends negative and every ms delta that
  // crosses the boundary reads negative by ~2^32 ns — the census's
  // wasmtime legs rode exactly that. The pin drives the assembled
  // spelling through the real pipeline against a CRAFTED clock whose
  // words straddle the boundary, so the mask is behaviorally pinned, not
  // spelled: the delta must read the crafted interval, positive and
  // exact, and the high word must ride the multiply.
  it("a crafted wasi clock straddling the low word's sign boundary reads positive, exact ms", async () => {
    const { clockedDriverSource, compileDriver, compiler } = await import(
      new URL("../lab/numerics/harness.mjs", import.meta.url).href
    );
    const source = clockedDriverSource({
      init: [],
      passBody: ["r += 1;"],
      sumLines: ["ck = ck + r;"],
    }).replace(/\$\{reps\}/g, "1");
    const wasm = compileDriver(source, "clock-seam-pin");
    // The crafted clock: each call answers the next timestamp in the
    // table, written little-endian into the module's buffer. The first
    // pair straddles the 2^31 ns boundary (t1's low word 3000000000
    // carries the high bit t0's lacks); the second pair carries a
    // nonzero high word so the assembly's multiply rides too.
    const stamps = [2000000000, 3000000000, 0, 4294967296 + 1000000000];
    let calls = 0;
    let instance;
    const clock_time_get = (clockId, precision, timePtr) => {
      if (clockId !== 1) return 22;
      const mem = instance.exports.memory;
      const view = new DataView(mem.buffer);
      const ns = stamps[Math.min(calls, stamps.length - 1)];
      calls += 1;
      view.setBigUint64(timePtr, BigInt.asUintN(64, BigInt(ns)), true);
      return 0;
    };
    const chunks = [];
    instance = await compiler.instantiateRho(wasm.slice(), (t) => chunks.push(t), () => null, {
      imports: { wasi_snapshot_preview1: { clock_time_get } },
    });
    assert.equal(Number(instance.exports.main()), 0, "the clocked driver main() exits 0");
    const line = chunks.join("").trim();
    const m = /^ms=(-?[0-9.eE+-]+) ck=(-?\d+)$/.exec(line);
    assert.ok(m, `the driver line was not 'ms=<f64> ck=<i64>': ${JSON.stringify(line)}`);
    const ms = Number(m[1]);
    // t1 - t0 = 1e9 ns across the sign boundary: exactly 1000 ms, never
    // the unmasked spelling's -3294.967296 (t1's low word read negative).
    assert.equal(
      ms,
      1000,
      `the straddling delta must read 1000 ms — the low word sign-extended (the unmasked spelling reads -3294.967296)`,
    );
  });

  it("the assembled timestamp rides its high word through the multiply", async () => {
    const { clockedDriverSource, compileDriver, compiler } = await import(
      new URL("../lab/numerics/harness.mjs", import.meta.url).href
    );
    const source = clockedDriverSource({
      init: [],
      passBody: ["r += 1;"],
      sumLines: ["ck = ck + r;"],
    }).replace(/\$\{reps\}/g, "1");
    const wasm = compileDriver(source, "clock-seam-pin-high");
    // One clock call pair: t0 = 2^32 ns exactly, t1 = 2^32 + 1e9 — the
    // delta is 1e9 ns with both low words zero, so the ONLY way the
    // answer is right is the high word's multiply (the low words carry
    // nothing; the whole second rides 2^32 * (high1 - high0) plus 1e9).
    let calls = 0;
    let instance;
    const clock_time_get = (clockId, precision, timePtr) => {
      if (clockId !== 1) return 22;
      const view = new DataView(instance.exports.memory.buffer);
      const ns = calls === 0 ? 4294967296 : 4294967296 + 1000000000;
      calls += 1;
      view.setBigUint64(timePtr, BigInt.asUintN(64, BigInt(ns)), true);
      return 0;
    };
    const chunks = [];
    instance = await compiler.instantiateRho(wasm.slice(), (t) => chunks.push(t), () => null, {
      imports: { wasi_snapshot_preview1: { clock_time_get } },
    });
    assert.equal(Number(instance.exports.main()), 0);
    const line = chunks.join("").trim();
    const m = /^ms=(-?[0-9.eE+-]+) ck=(-?\d+)$/.exec(line);
    assert.ok(m, `the driver line was not 'ms=<f64> ck=<i64>': ${JSON.stringify(line)}`);
    assert.equal(Number(m[1]), 1000, `the high-word delta must read 1000 ms`);
  });
});

describe("numerics: the gate reds on every planted arm substitution (live)", () => {
  it("the scalar-for-accelerated plant collapses an accelerated row", async (t) => {
    if (skipIfSaturated(t)) return;
    const { armSources, takeV8 } = await import(new URL("../lab/numerics/harness.mjs", import.meta.url).href);
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const row = ROWS.find((r) => r.id === "kernels/vectorf32.axpyInto-f32");
    const shape = { n: 4096 };
    const cfg = { name: "plant-test-scalar", reps: 400, ...shape };
    const arms = armSources(row, shape, "scalar-for-accelerated");
    const v8 = await takeV8(cfg, { kernels: arms.kernelsArm, scalar: arms.scalarArm, js: { js: row.jsRun(cfg) } }, { rounds: 2, warmups: 2 });
    // The speedup form the record's acceleration ratio keeps: the twin's
    // time over the accelerated arm's. The planted pair is one binary
    // twice, so the speedup reads ~1.0 — far under the 2.5 floor; a
    // plant that failed to plant (the real SIMD walk in the label) reads
    // well over it and reds the pin.
    const gain = v8.minMs.scalar / v8.minMs.kernels;
    assert.ok(
      gain < FLOORS.acceleration.value,
      `the planted row's accelerated arm read ${gain.toFixed(2)}x over its twin — the plant did not collapse the arm`,
    );
  });

  it("the reverse plant collapses the twin the same way", async (t) => {
    if (skipIfSaturated(t)) return;
    const { armSources, takeV8 } = await import(new URL("../lab/numerics/harness.mjs", import.meta.url).href);
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const row = ROWS.find((r) => r.id === "kernels/vectorf32.axpyInto-f32");
    const shape = { n: 4096 };
    const cfg = { name: "plant-test-reverse", reps: 400, ...shape };
    const arms = armSources(row, shape, "accelerated-for-scalar");
    const v8 = await takeV8(cfg, { kernels: arms.kernelsArm, scalar: arms.scalarArm }, { rounds: 2, warmups: 2 });
    const gain = v8.minMs.scalar / v8.minMs.kernels;
    assert.ok(
      gain < FLOORS.acceleration.value,
      `the reverse-planted row read ${gain.toFixed(2)}x — the plant did not collapse the twin`,
    );
  });

  it("the regression plant reds the parity floor (every rho arm planted at opt none)", async (t) => {
    if (skipIfSaturated(t)) return;
    const { armSources, takeV8 } = await import(new URL("../lab/numerics/harness.mjs", import.meta.url).href);
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    // The whole-call dense row is the regression plant's row class: the
    // healthy call rides at parity, and with every rho arm at opt "none"
    // the whole call's own overhead (the shape gate, the fresh NdArray,
    // its data allocation) rides unoptimized too — the parity ratio
    // reads far past the 1.10x bar (measured 3x on this machine). A
    // lean kernel row keeps beating the fround-free JS twin even at opt
    // none, so the pin plants the row class whose parity actually reds;
    // a plant that failed to plant (the optimized walk in the label)
    // reads at or under the bar and reds the pin.
    //
    // The estimator needs its depth: the ratio's two sides are asymmetric
    // (an opt-none wasm walk against an allocating JS twin), and the JS
    // side's windows are where a sibling lane's interference lands — GC
    // churn from the batch's concurrent compiles inflates the js minima
    // while the (allocation-free) calibration kernel reads healthy, so
    // min-of-2 can answer 0.8-0.9x on a shared runner where every local
    // (node, arch) cell reads 2.0-5.3x. Six rounds deepen the min on the
    // JS side, and a breach beside a poisoned window skips rather than
    // answers a misbiased reading (the kernelsconv gate's own law). A
    // breach beside a take whose windows ALL read healthy skips too when
    // their absolute kernel walls leave the dev-class band: the hosted
    // runner class compresses this parity with every ratio guard green
    // (one hosted x86_64 node-26 leg read 0.90x against the 1.10x bar,
    // windows 0.99-1.23x, the poison bar silent) — the floor is a
    // dev-class measurement, and a ratio read off a different machine
    // class is not an answer (RHO_WALLPINS=1 forces past).
    const row = ROWS.find((r) => r.id === "ndarray/numeric.add-f64");
    const shape = { n: 4096 };
    const cfg = { name: "plant-test-regression", reps: 400, ...shape };
    const arms = armSources(row, shape, "scalar-regression");
    const v8 = await takeV8(cfg, { kernels: arms.kernelsArm, scalar: arms.scalarArm, js: { js: row.jsRun(cfg) } }, { rounds: 6, warmups: 2 });
    const parity = v8.minMs.scalar / v8.minMs.js;
    if (parity <= FLOORS.parity.value) {
      const poisoned = v8.calibrationRatios.filter((r) => r.verdict !== "healthy").length;
      if (poisoned > 0) {
        t.skip(`the plant's parity read ${parity.toFixed(2)}x against its ${FLOORS.parity.value}x bar beside ${poisoned} poisoned calibration windows of ${v8.attempts} — a burst inside one arm's window compresses the ratio with no spread the round calibration sees, and the pin skips rather than answer it; the quiet readings live in the numerics census's rows`);
        return;
      }
      const band = hostedBandSkipReason(v8.calibrationRatios, FORCE);
      if (band !== undefined) {
        t.skip(band);
        return;
      }
    }
    assert.ok(
      parity > FLOORS.parity.value,
      `the regression-planted row's parity read ${parity.toFixed(2)}x — the plant did not red the parity floor (min scalar ${v8.minMs.scalar?.toFixed(3)}ms, min js ${v8.minMs.js?.toFixed(3)}ms, ${v8.healthyRounds} healthy rounds of ${v8.attempts} attempts, calibrations ${JSON.stringify(v8.calibrationRatios.map((r) => r.ratio))})`,
    );
  });

  it("the unplanted row holds its acceleration floor (the plant's contrast)", async (t) => {
    if (skipIfSaturated(t)) return;
    const { armSources, takeV8 } = await import(new URL("../lab/numerics/harness.mjs", import.meta.url).href);
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const row = ROWS.find((r) => r.id === "kernels/vectorf32.axpyInto-f32");
    const shape = { n: 4096 };
    const cfg = { name: "plant-test-clean", reps: 400, ...shape };
    const arms = armSources(row, shape, undefined);
    // The contrast needs the tiered SIMD walk: more warm-ups and a
    // longer settle than the plants (whose two arms are the SAME binary
    // by construction — the planted labels claim a 2.5x gain the
    // identical binaries refute, immune to tier noise).
    const v8 = await takeV8(cfg, { kernels: arms.kernelsArm, scalar: arms.scalarArm }, { rounds: 3, warmups: 6, settleMs: 500 });
    // The contrast's speedup: the twin's time over the accelerated
    // arm's — the healthy widened walk reads well over 1.3x.
    const gain = v8.minMs.scalar / v8.minMs.kernels;
    if (gain < 1.3) {
      // A breach beside a take whose calibration windows all read
      // healthy skips when their absolute kernel walls leave the
      // dev-class band: the hosted runner class compresses this gain
      // with every ratio guard green — the same shape that red the
      // parity plant at 0.90x and the vec-refusal floor at 0.820 — so
      // the acceleration floor, a dev-class measurement, skips rather
      // than answer a ratio read off a machine class it was never
      // measured on (RHO_WALLPINS=1 forces past; on the hosted class
      // the pin may then red — that is honest, the operator asked).
      const band = hostedBandSkipReason(v8.calibrationRatios, FORCE);
      if (band !== undefined) {
        t.skip(band);
        return;
      }
    }
    assert.ok(
      gain >= 1.3,
      `the unplanted axpy walk read ${gain.toFixed(2)}x over its SIMD-off twin — the accelerated arm died or the machine is loaded; see lab/results/numerics-census.json`,
    );
  });
});

describe("numerics: the dev-class band guard (the parity floor is a dev-class measurement)", () => {
  // The hosted x86_64 node-26 leg red the regression plant at 0.90x
  // against the 1.10x bar with all six calibration windows healthy
  // (0.99-1.23x): neither loaded nor bursty — a different machine class
  // whose compute-to-memory shape compresses the planted parity outside
  // every local cell. The band guard keys the SAME calibrations the
  // poison guard reads, on their ABSOLUTE wall against the dev-class
  // band the anchor's records name. These units plant readings so the
  // decision is red-proofed without faking a machine: dev readings keep
  // the pin live, planted out-of-band readings skip with the reason
  // naming themselves, and the force flag reads past the guard on the
  // same planted readings.
  it("the band edges ride the anchor's recorded dev population", () => {
    assert.equal(DEV_CLASS_BAND_LOW_MS, 6.4);
    assert.equal(DEV_CLASS_BAND_HIGH_MS, 9.2);
  });

  it("every recorded dev-class reading keeps the pin live", () => {
    // The recorded population: the vec-refusal-cure record's gate
    // readings (7.9556/8.1687ms), the anchor's quiet runs (8.03-8.45ms),
    // its ambient-builds worst (1.05x = 8.4ms).
    const devWalls = [7.9556, 8.03, 8.1687, 8.4, 8.45];
    for (const wallMs of devWalls) {
      assert.equal(readsOutsideDevClassBand(wallMs), false, `${wallMs}ms is a recorded dev-class wall and must not skip`);
    }
    assert.equal(hostedBandSkipReason(devWalls.map((m) => ({ ratio: m / CALIBRATION_REFERENCE_MS })), false), undefined);
  });

  it("a planted hosted-class wall names itself and the band (the compression shape)", () => {
    // The hosted leg's calibration spread rode 0.99-1.23x of the anchor;
    // its 1.23x tail (9.84ms) is what leaves the dev band.
    const reason = hostedBandSkipReason([{ ratio: 0.99 }, { ratio: 1.23 }], false);
    assert.match(reason, /9\.8ms against the dev-class band 6\.4\.\.9\.2ms/);
    assert.match(reason, /the hosted runner compresses the benefit ratios/);
    assert.match(reason, /the floor is a dev-class measurement/);
    assert.match(reason, /RHO_WALLPINS=1 forces past/);
  });

  it("a planted fast-core wall outside the low edge names itself the same way", () => {
    const reason = hostedBandSkipReason([{ ratio: 0.75 }], false);
    assert.match(reason, /6\.0ms against the dev-class band 6\.4\.\.9\.2ms/);
  });

  it("the band edges are in-band; strictly outside is out (the house boundary)", () => {
    assert.equal(readsOutsideDevClassBand(6.4), false);
    assert.equal(readsOutsideDevClassBand(9.2), false);
    assert.equal(readsOutsideDevClassBand(6.39), true);
    assert.equal(readsOutsideDevClassBand(9.21), true);
  });

  it("the force flag reads past the band guard on the same planted readings", () => {
    assert.equal(hostedBandSkipReason([{ ratio: 1.23 }, { ratio: 0.75 }], true), undefined);
  });
});

describe("numerics: the contrast pin's dev-class band guard (the acceleration floor is a dev-class measurement)", () => {
  // The unplanted row's acceleration floor carries the same hosted
  // exposure the parity floor does: a machine class whose
  // compute-to-memory shape compresses the SIMD gain reds the 1.3x bar
  // with every ratio guard green (the vec-refusal floor's 0.820 against
  // its 0.80 bar is the same shape), so the contrast's breach consults
  // the same band sweep over its take's calibration windows — the same
  // constants riding the same anchor, the same skip naming itself,
  // RHO_WALLPINS=1 forcing past. These units drive the sweep the call
  // site calls with planted readings, so the decision is red-proofed
  // without faking a machine: recorded dev windows keep the contrast
  // answering (its real gain assertion stays live), planted
  // out-of-band windows skip with the reason naming themselves, and the
  // force flag reads past on the same planted readings.
  it("the contrast's edges ride the same anchor the floors' do (the one-line re-measure law moves them)", () => {
    assert.equal(DEV_CLASS_BAND_LOW_MS, CALIBRATION_REFERENCE_MS * 0.8);
    assert.equal(DEV_CLASS_BAND_HIGH_MS, CALIBRATION_REFERENCE_MS * 1.15);
    assert.equal(CALIBRATION_REFERENCE_MS, 8);
  });

  it("every recorded dev-class window keeps the contrast answering (the real gain assertion stays live)", () => {
    // The recorded population the floors' records carry: the sweep
    // answers none of them, so a dev breach falls through to the assert
    // and answers honestly — and a green gain never consults the sweep
    // at all. On the dev class the contrast answers, never skips.
    const devWalls = [7.9556, 8.03, 8.1687, 8.4, 8.45];
    for (const wallMs of devWalls) {
      assert.equal(readsOutsideDevClassBand(wallMs), false, `${wallMs}ms is a recorded dev-class wall and must not skip the contrast`);
    }
    assert.equal(hostedBandSkipReason(devWalls.map((m) => ({ ratio: m / CALIBRATION_REFERENCE_MS })), false), undefined);
  });

  it("the planted hosted-class compression skips the contrast's breach naming the wall and the band", () => {
    // The hosted leg's windows rode 0.99-1.23x; its 1.23x tail (9.84ms)
    // leaves the dev band — the compression shape that would squeeze
    // the contrast's gain under its floor.
    const reason = hostedBandSkipReason([{ ratio: 0.99 }, { ratio: 1.23 }], false);
    assert.match(reason, /9\.8ms against the dev-class band 6\.4\.\.9\.2ms/);
    assert.match(reason, /the hosted runner compresses the benefit ratios/);
    assert.match(reason, /RHO_WALLPINS=1 forces past/);
  });

  it("a planted fast-core wall outside the low edge skips the contrast the same way", () => {
    const reason = hostedBandSkipReason([{ ratio: 0.75 }], false);
    assert.match(reason, /6\.0ms against the dev-class band 6\.4\.\.9\.2ms/);
  });

  it("the edges read in-band and strictly outside reads out (the house boundary, the contrast's sweep included)", () => {
    assert.equal(readsOutsideDevClassBand(6.4), false);
    assert.equal(readsOutsideDevClassBand(9.2), false);
    assert.equal(readsOutsideDevClassBand(6.39), true);
    assert.equal(readsOutsideDevClassBand(9.21), true);
  });

  it("the force flag reads past the contrast's band guard on the same planted readings", () => {
    assert.equal(hostedBandSkipReason([{ ratio: 1.23 }, { ratio: 0.75 }], true), undefined);
  });
});

describe("numerics: the harness's own smoke (the pipeline end to end on a two-row surface)", () => {
  // The full census is a bench leg, never a suite test; this leg runs
  // the whole pipeline on the smallest honest surface — the two axpy
  // rows, one round, V8 only, no Rust reference, no boundary leg — and
  // holds the smoke record to the schema and the generation laws: the
  // contract regenerates from the smoke record's own readings, and the
  // README renderer renders its rows. Skip, never guess, when the
  // machine is saturated (the smoke still times real arms).
  it("the smoke census compiles, measures, and generates its contract", { timeout: 600_000 }, async (t) => {
    if (skipIfSaturated(t)) return;
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, rmSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const outDir = mkdtempSync(join(tmpdir(), "numerics-smoke-"));
    try {
      const run = spawnSync(
        process.execPath,
        [
          join(root, "lab/numerics/numerics-run.mjs"),
          "--records", "census",
          "--only", "axpyInto",
          "--rounds", "1",
          "--skip-wasmtime",
          "--skip-rust",
          "--skip-boundary",
          "--out-dir", outDir,
        ],
        { cwd: root, encoding: "utf8", timeout: 540_000 },
      );
      assert.equal(run.status, 0, `the smoke census exits 0:\n${run.stdout.slice(-2000)}\n${run.stderr.slice(-2000)}`);
      const smokePath = join(outDir, "numerics-census.json");
      assert.ok(existsSync(smokePath), "the smoke record was written");
      const smoke = JSON.parse(readFileSync(smokePath, "utf8"));
      assert.equal(smoke.schema, "rho-numerics/2", "the smoke record carries the schema fresh takes stamp");
      assert.ok(smoke.baselines?.jsEngine?.version, "the smoke record names the JS engine");
      assert.ok(smoke.laws?.timing && smoke.laws?.ratioForm && smoke.laws?.exactness, "the smoke record carries the three laws");
      assert.ok(
        smoke.consumers?.definition?.includes("whole public call"),
        "the consumer section states the ONE definition",
      );
      const rowIds = Object.keys(smoke.rows);
      assert.ok(rowIds.length >= 2 && rowIds.every((id) => id.includes("axpyInto")), `the smoke measured the filtered surface: ${rowIds.join(", ")}`);
      for (const [id, row] of Object.entries(smoke.rows)) {
        for (const entry of Object.values(row.sizes)) {
          assert.ok(Number.isFinite(entry.minMs?.kernels) && Number.isFinite(entry.minMs?.scalar) && Number.isFinite(entry.minMs?.js), `${id}: the three arms measured`);
          assert.ok(Number.isFinite(entry.minMs?.plain), `${id}: the plain twin measured`);
          assert.ok(entry.checksum?.startsWith("ck="), `${id}: the checksum line recorded`);
        }
      }
      // The contract regenerates from the smoke record's own readings —
      // the same derivation the committed contract rode, deterministic
      // in the readings.
      const runMod = await import(new URL("../lab/numerics/numerics-run.mjs", import.meta.url).href);
      const remarks = new Map(Object.entries(smoke.vecRemarks ?? {}));
      const regenerated = runMod.deriveContract(smoke, remarks);
      for (const [id, row] of Object.entries(smoke.contract.table)) {
        assert.deepEqual(
          row.floorsMeasured ?? [],
          (regenerated.contract.table[id]?.floorsMeasured ?? []).map((f) => ({ ...f, gaps: f.gaps ?? [] })),
          `${id}: the regenerated floors disagree with the smoke contract's`,
        );
      }
      // The README renderer renders the smoke's rows (the generation
      // mechanics the committed blocks ride).
      const tablesMod = await import(new URL("../lab/numerics/tables.mjs", import.meta.url).href);
      const block = tablesMod.renderPackage(smoke.contract, smoke, tablesMod.PACKAGES[0]);
      assert.ok(block.includes("kernels/vectorf32.axpyInto-f32"), "the renderer renders the smoke's f32 row");
      assert.match(block, /holds|miss/, "the renderer names verdicts");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
