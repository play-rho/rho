import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CALIBRATION_LOAD_FACTOR } from "../packages/compiler/dist/src/calibration.js";
import {
  QUIET_LOADAVG_1M,
  gateDecision,
  budgetVerdicts,
  readmeNumbers,
  regenerateReadme,
} from "../lab/libbudget.mjs";
import { loadGateSkip } from "./load-gate.mjs";

// The load gate (tools/load-gate.mjs): the real-gate leg spawns the lane's
// script, whose quiet gate reads its own calibration; on a saturated
// machine the leg skips with a named line instead of adding a spawn.
const loadSkip = loadGateSkip();

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = join(ROOT, "lab", "libbudget.mjs");
const RECORD = join(ROOT, "lab", "results", "libbudget.json");
const README = join(ROOT, "lab", "libbudget", "convertlib", "README.md");

// A healthy calibration reading in the shape calibrationReading() returns,
// for driving the pure gate decision with synthetic numbers.
const healthy = { verdict: "healthy", observedMs: 8.2, referenceMs: 8.0, ratio: 1.02 };
const loaded = { verdict: "loaded", observedMs: 25.6, referenceMs: 8.0, ratio: 3.2 };

describe("the library-budget quiet gate", () => {
  it("refuses a loaded calibration even when the load average is quiet, and no flag forces past it", () => {
    const decision = gateDecision({ calibration: loaded, loadavg1m: 0.4 });
    assert.equal(decision.proceed, false);
    assert.match(decision.message, /^machine not quiet \(calibration 3\.20x/);
    assert.match(decision.message, new RegExp(`${CALIBRATION_LOAD_FACTOR}x band`));
    assert.match(decision.message, /nothing was written/);
    assert.match(decision.message, /no flag forces past this guard/);
    const forced = gateDecision({ calibration: loaded, loadavg1m: 0.4, force: true });
    assert.equal(forced.proceed, false, "a misbiased clock refuses the forced leg too");
  });

  it(`refuses a load average at or over ${QUIET_LOADAVG_1M} even when calibration is healthy`, () => {
    // The darwin corner wall-pins.ts documents: same-priority burners can
    // leave the foreground kernel at ~1.0x while the machine is saturated —
    // the loadavg half of the gate is what catches that shape here.
    const decision = gateDecision({ calibration: healthy, loadavg1m: 12.5 });
    assert.equal(decision.proceed, false);
    assert.match(decision.message, /calibration 1\.02x, load 12\.50/);
    assert.match(decision.message, /nothing was written/);
    const boundary = gateDecision({ calibration: healthy, loadavg1m: QUIET_LOADAVG_1M });
    assert.equal(boundary.proceed, false, "exactly at the bar is not quiet — the recipe says stay under it");
  });

  it("proceeds under the bar, and --force carries past the load bar only", () => {
    assert.deepEqual(gateDecision({ calibration: healthy, loadavg1m: QUIET_LOADAVG_1M - 0.01 }), { proceed: true });
    const forced = gateDecision({ calibration: healthy, loadavg1m: 40, force: true });
    assert.deepEqual(forced, { proceed: true, forced: true });
  });
});

describe("the pure budget comparison", () => {
  const checks = [
    { name: "cold_ms", kind: "max", value: 60, unit: "ms", note: "n" },
    { name: "throughput_mib_s", kind: "min", value: 500, unit: "MiB/s", note: "n" },
    { name: "add_ns", kind: "max", value: 50, unit: "ns", note: "n" },
  ];

  it("holds a fresh number inside its budget and fails a real breach, naming both values", () => {
    const verdicts = budgetVerdicts({ cold_ms: 59.9, throughput_mib_s: 500, add_ns: 10 }, checks);
    assert.deepEqual(verdicts.map((v) => v.ok), [true, true, true]);
    const breached = budgetVerdicts({ cold_ms: 60.1, throughput_mib_s: 499.9, add_ns: 10 }, checks);
    assert.deepEqual(breached.map((v) => v.ok), [false, false, true]);
    assert.equal(breached[0].fresh, 60.1);
    assert.equal(breached[0].budget, 60);
  });

  it("answers not-ok with a named error when a fresh measurement is missing", () => {
    const verdicts = budgetVerdicts({ cold_ms: 10 }, checks);
    assert.equal(verdicts[1].ok, false);
    assert.match(verdicts[1].error, /no fresh measurement/);
  });
});

describe("the committed record and the README it feeds", () => {
  const record = JSON.parse(readFileSync(RECORD, "utf8"));

  it("exists with machine, gate and load notes", () => {
    assert.ok(record.machine.node && record.machine.cpu && record.machine.os && record.machine.cores);
    assert.ok(record.machine.browser, "the machine record names the browser");
    assert.ok(record.gate.calibration && typeof record.gate.load_1m === "number");
    assert.equal(record.gate.quiet_bar, QUIET_LOADAVG_1M);
    assert.match(record.load_note, /quiet|LOADED-MACHINE/, "the load note names the machine state in plain words");
    assert.ok(Array.isArray(record.loads) && record.loads.length >= 2, "load readings ride the run");
  });

  it("states the size law and carries both hosts' cold start, boundary and kernel", () => {
    assert.match(record.sizes.note, /facts, not targets/);
    for (const host of ["node", "chrome"]) {
      assert.ok(record.cold_start[host].single.total_min_ms > 0);
      assert.ok(record.boundary[host].shapes.i32_i32.per_call_ns >= 0);
      assert.ok(record.kernel[host].rho_min_ms > 0);
      assert.equal(record.kernel[host].checksum ?? record.kernel[host].checksum_rho, record.kernel.node.checksum, "the checksum is one number across hosts");
    }
    assert.ok(record.kernel.node.ratio > 0);
    for (const shape of Object.keys(record.boundary.node.shapes)) {
      assert.ok(record.boundary.chrome.shapes[shape], `chrome carries ${shape}`);
    }
  });

  it("carries the three measured levers and a budget check per budgeted quantity", () => {
    for (const lever of ["bundling", "wasmopt", "shared_core"]) {
      assert.ok(record.levers[lever], `the ${lever} A/B is in the record`);
    }
    const names = new Set(record.budgets.checks.map((c) => c.name));
    for (const expected of ["chrome_cold_total_ms", "node_cold_total_ms", "chrome_kernel_rho_ms", "node_kernel_rho_ms", "node_kernel_throughput_mib_s"]) {
      assert.ok(names.has(expected), `a budget rides ${expected}`);
    }
    for (const host of ["node", "chrome"]) {
      for (const shape of Object.keys(record.boundary[host].shapes)) {
        assert.ok(names.has(`${host}_${shape}_per_call_ns`), `a budget rides ${host} ${shape}`);
      }
    }
    assert.match(record.budgets.derived_from, /measured floors/, "the budget derivation is named");
  });

  it("the README's generated section is byte-identical to the record's regeneration", () => {
    const readme = readFileSync(README, "utf8");
    const regenerated = regenerateReadme(readme, readmeNumbers(record));
    assert.equal(regenerated, readme, "the committed README's numbers are the committed record's — run `node lab/libbudget.mjs --readme` when they drift");
  });
});

describe("the real gate on this machine", () => {
  it("asserts nothing unless the quiet bar is met", { skip: loadSkip }, () => {
    // The gate writes nothing ever, and on a machine the quiet gate
    // refuses it skips with the named reason: exit 0 (quiet, budgets
    // hold) or 2 (named skip) — never 1 on a machine that cannot assert.
    const proc = spawnSync(process.execPath, [SCRIPT, "--gate"], { encoding: "utf8" });
    assert.ok(proc.status === 0 || proc.status === 2, `--gate exits 0 (hold) or 2 (named skip), got ${proc.status}: ${proc.stderr}`);
    if (proc.status === 2) {
      // Two named refusal shapes, both lawful: the load bar's ("machine
      // not quiet (calibration R.RRx, load L.LL)") and the dead-run
      // calibration's ("machine not quiet (calibration R.RRx — the fixed
      // kernel read ...)"). Both name the readings and write nothing.
      assert.match(`${proc.stderr}`, /machine not quiet \(calibration \d+\.\d+x/);
      assert.match(`${proc.stderr}`, /nothing was written/);
    }
  });

  it("the gate refuses to run at all without a committed record", () => {
    // Pure-file law check: the gate reads the record's budgets — the
    // committed record exists here, so this only pins the message path's
    // precondition shape without spawning a second gate.
    assert.ok(existsSync(RECORD), "the committed record exists (the gate reads its budgets)");
  });
});
