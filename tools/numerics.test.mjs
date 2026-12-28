import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as osMod from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The unified numerical harness's pins: the operation table's coverage
 * against the packages' own perf-class manifest and exported surface,
 * the committed records' schema and contract coherence, and the plant —
 * the gate must red on every planted arm substitution, live.
 *
 * The full records are taken by `lab/numerics/numerics-run.mjs` under
 * the memory-bounded runner (minutes; the coordinator's gates run it);
 * these pins keep the harness honest between takes: the surface can't
 * drift from the census rows, a committed record can't go stale against
 * its own readings, and the plant can't stop breaching.
 *
 * The live plant pins judge ratios between arms measured interleaved in
 * one process with the repo's calibration guard (a round past the burst
 * bar is poisoned and never counted; the min rides every round's
 * samples), and skip with the named reason when the 1-minute load
 * average sits at or over the saturation bar — a bound that breaches on
 * a loaded machine is a false red by construction.
 */

const FLOORS = {
  parity: { value: 1.1, promise: true },
  acceleration: { value: 2.5, promise: true, higherIsBetter: true },
  memoryBound: { value: 2.0, promise: true },
  rustBand: { value: 1.5, promise: false },
  smallArray: { value: 15.0, promise: false },
};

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
    const { FLOORS: schemaFloors } = await import(new URL("../lab/numerics/schema.mjs", import.meta.url).href);
    for (const [name, law] of Object.entries(schemaFloors)) {
      assert.equal(law.value, FLOORS[name].value, `the schema floor ${name} drifted from the pin`);
      assert.equal(!!law.promise, FLOORS[name].promise, `the schema floor ${name}'s promise class drifted`);
    }
    for (const row of ROWS) {
      for (const f of row.floors ?? []) {
        assert.ok(schemaFloors[f], `${row.id}: the floor ${f} is not in the schema's catalog`);
      }
      if (row.class === "Accelerated") {
        assert.ok(
          (row.floors ?? []).includes("acceleration") || (row.floors ?? []).includes("memoryBound"),
          `${row.id}: an Accelerated row carries neither the acceleration floor nor the copy multiple`,
        );
      }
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
      assert.equal(record.schema, "rho-numerics/1", `${kind}: the schema name`);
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
        const holds = f.higherIsBetter ? f.ratio >= law.value : f.ratio <= law.value;
        verdicts.push({ promise: law.promise, holds });
      }
      const verdict = verdicts.every((v) => !v.promise || v.holds) ? "promise-holds" : "promise-miss";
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
  });

  it("every census row's surface key matches the operation table (the drift guard)", async () => {
    const record = JSON.parse(readFileSync(censusPath, "utf8"));
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const tableIds = new Set(ROWS.map((r) => `${r.module}.${r.op}-${r.dtype}`));
    const censusIds = new Set(Object.keys(record.rows));
    for (const id of tableIds) {
      assert.ok(censusIds.has(id), `the table declares ${id} but the census record carries no row for it — the record is stale against the surface`);
    }
    for (const id of censusIds) {
      assert.ok(tableIds.has(id), `the census record carries ${id} but the table does not declare it`);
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
    // band 1.34-1.51 across sessions and machines).
    const parityBar = 1.1;
    for (const tax of ["fieldPathReadWrite", "fieldPathReadOnly", "monoTraitCall", "paramBound"]) {
      assert.equal(typeof record.taxes?.[tax], "number", `the tax reading ${tax} is missing`);
      assert.ok(
        record.taxes[tax] <= parityBar,
        `${tax}: the tax multiple reads ${record.taxes[tax]} — the cure regressed above parity`,
      );
    }
    const wtBars = { "field-path-readwrite": parityBar, "field-path-readonly": parityBar, "mono-trait-call": 1.8, "param-bound": parityBar };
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
    assert.ok(
      gain >= 1.3,
      `the unplanted axpy walk read ${gain.toFixed(2)}x over its SIMD-off twin — the accelerated arm died or the machine is loaded; see lab/results/numerics-census.json`,
    );
  });
});

describe("numerics: the cumulative rows' cross-engine law compares like with like", () => {
  // The rows whose pass evolves its own state across passes (an
  // accumulate or an in-place decay): their last pass's output — and so
  // their checksum — is a function of the rep count. The harness's
  // wasmtime leg otherwise scales the rep count up (repsFor), and the
  // two legs would run different programs whose checksums legitimately
  // differ: cmath.macIntoC128 answered -1738389456165011456 on V8 (400
  // passes) against 8142367388797501440 under wasmtime (16000 passes)
  // on 2026-12-29 — a protocol artifact both engines' modules are free
  // of (lab/results/macinto-engines-2026-12-29.json). The named set
  // must carry repsLocked so both legs run the SAME rep count.
  const CUMULATIVE_ROW_IDS = [
    "kernels/cmath.macIntoC128-f64",
    "kernels/cmath.macIntoC64-f32",
    "ndarray/numeric.mulScalarInto-f32",
    "kernels/bytes.addInto-byte",
  ];

  it("every row whose pass evolves its state cumulatively carries repsLocked", async () => {
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    for (const id of CUMULATIVE_ROW_IDS) {
      const row = ROWS.find((r) => r.id === id);
      assert.ok(row, `${id}: the census table spells no such row — the named cumulative set must match the table`);
      assert.equal(
        row.repsLocked,
        true,
        `${id}: its pass accumulates into its own state across passes, so its checksum is a function of the rep count — the row must carry repsLocked or the cross-engine law compares different programs`,
      );
    }
  });

  it("macIntoC128 answers bit-identical under both engines at equal reps, and the rep count moves the checksum (live)", async (t) => {
    if (skipIfSaturated(t)) return;
    const { compileDriver, plainDriverSource, clockedDriverSource, instantiateArmV8, runClockedWasmtime, parseCk, detectWasmtime } = await import(
      new URL("../lab/numerics/harness.mjs", import.meta.url).href,
    );
    const wasmtimePresent = detectWasmtime();
    if (!wasmtimePresent) {
      t.skip("no wasmtime on PATH — the cross-engine pin's wasmtime leg skips, the V8 legs carry the pin (the sweep's skip law, named)");
      return;
    }
    const { ROWS } = await import(new URL("../lab/numerics/table.mjs", import.meta.url).href);
    const row = ROWS.find((r) => r.id === "kernels/cmath.macIntoC128-f64");
    const shape = { n: 4096, bulk: true, leg: "both" };
    const spell = (gen, cfg) =>
      gen({
        imports: row.driver.imports,
        helper: row.driver.helper,
        init: row.driver.init,
        passBody: row.driver.libPass(shape),
        sumLines: row.driver.sum(shape),
      }).replace(/\$\{(\w+)\}/g, (whole, key) => (cfg[key] !== undefined ? String(cfg[key]) : whole));

    // Equal reps: the two engines' modules are deterministic, so the
    // checksums must be BYTE-identical — the law the gate reads.
    const plain = compileDriver(spell(plainDriverSource, { reps: 400, n: 4096 }), "cross-engine-mac-v8", undefined);
    const clocked = compileDriver(spell(clockedDriverSource, { reps: 400, n: 4096 }), "cross-engine-mac-wt", undefined);
    const arm = await instantiateArmV8(plain);
    arm.run();
    const v8ck = parseCk(arm.lastLine());
    const wt = runClockedWasmtime(["wasmtime", "run"], clocked, "cross-engine-mac-pin");
    assert.equal(
      String(v8ck),
      String(wt.ck),
      `the same driver at the same rep count answered V8 ${v8ck} vs wasmtime ${wt.ck} — an engine divergence is a bug, not a rounding story`,
    );

    // The mechanism the lock exists for: one more pass moves the
    // accumulator, so a rep-count mismatch between the legs is visible
    // in the checksum (the protocol artifact the 2026-12-29 gate red
    // rode). The pin holds the dependence true so a future driver that
    // stops accumulating cannot silently retire the lock's meaning.
    const plusOne = compileDriver(spell(plainDriverSource, { reps: 401, n: 4096 }), "cross-engine-mac-plus-one", undefined);
    const arm2 = await instantiateArmV8(plusOne);
    arm2.run();
    const v8ckPlusOne = parseCk(arm2.lastLine());
    assert.notEqual(
      String(v8ck),
      String(v8ckPlusOne),
      "the mac row's checksum is a function of the rep count on V8 alone — the accumulation the repsLocked law names died",
    );
  });
});
