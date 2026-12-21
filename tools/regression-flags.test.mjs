/**
 * The fast leg of the per-commit regression flags (tools/regression-flags.mjs):
 * the tool itself is a manual / pre-release gate and is NOT wired into the
 * suite — this leg runs it against FIXTURE records in a temp results dir so
 * the fast suite pays two short compute-family runs and nothing more, and
 * pins the tool's decision law, values only:
 *
 *   - a bar far above any honest fresh wall exits 0 with no flag;
 *   - a bar far below one (fresh min > bar * factor) exits 1 with the FLAG
 *     line naming fresh and bar;
 *   - a record whose checksum disagrees with the fresh kernel's printed
 *     line is STALE — reported loudly, never compared, exit 0;
 *   - the calibration guard: on a uniformly slow machine the tool skips
 *     with a named reason and exits 0, and this leg accepts that skip
 *     (skip-cleanly, the wall-pins law) instead of demanding the flag.
 *
 * The fresh runs here are the real compute kernels (fft, resize) through
 * the real compiler, so the leg also proves the tool end-to-end: compile,
 * instantiate, the house churn-guarded timing, and the verdict lines.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { parseChecksum, readRhoKernel } from "../lab/common.mjs";

const TOOL = fileURLToPath(new URL("./regression-flags.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("..", import.meta.url));

/** The real golden checksum the fresh fft run must print (the checksum law's fixture input). */
async function goldenLine(name) {
  const source = readRhoKernel(name);
  const built = compile(source);
  if (!built.ok) throw new Error(`${name} failed to compile`);
  const captured = { text: "" };
  const instance = await instantiateRho(built.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  instance.exports.main();
  if (instance.exports.__rho_live_objects() !== 0) throw new Error(`${name} leaked`);
  return parseChecksum(captured.text);
}

/** A compute-family fixture record: the two cheap kernels, the given bars. */
async function writeFixture(dir, fftBar, resizeBar, { stale = false } = {}) {
  const fftGolden = await goldenLine("fft");
  const resizeGolden = await goldenLine("resize");
  const record = {
    date: "2026-12-21",
    machine: { load_note: "fixture" },
    kernels: {
      fft: {
        checksums: { default: stale ? "123456789012345789" : fftGolden },
        rho_ms: fftBar,
        churn_guard: { ok: true },
      },
      resize: {
        checksums: { default: resizeGolden },
        rho_ms: resizeBar,
        churn_guard: { ok: true },
      },
    },
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "compute-baseline.json"), JSON.stringify(record, null, 2) + "\n");
}

function runTool(resultsDir, extraArgs = []) {
  return spawnSync(process.execPath, [TOOL, "--results-dir", resultsDir, "--families", "compute", ...extraArgs], {
    encoding: "utf8",
    timeout: 300000,
    cwd: REPO,
  });
}

/** The calibration guard's skip marker — the leg accepts it instead of any verdict. */
function wasCalibrationSkipped(stdout) {
  return stdout.includes("SKIP regression-flags");
}

describe("per-commit regression flags (fast leg, fixture bars)", () => {
  it("a huge bar exits 0 with no flag", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-regression-flags-test-"));
    try {
      await writeFixture(dir, 1e9, 1e9);
      const proc = runTool(dir);
      assert.equal(proc.status, 0, `exit 0 expected: ${proc.stderr?.slice(0, 300)}`);
      if (wasCalibrationSkipped(proc.stdout)) return; // uniformly slow machine: skip cleanly
      assert.match(proc.stdout, /regression-flags: 0 flag\(s\)/);
      assert.doesNotMatch(proc.stdout, /FLAG \w+:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a bar far below the fresh wall flags and exits 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-regression-flags-test-"));
    try {
      await writeFixture(dir, 0.000001, 0.000001);
      const proc = runTool(dir);
      if (wasCalibrationSkipped(proc.stdout)) {
        assert.equal(proc.status, 0, "a calibration skip must exit 0");
        return;
      }
      // A bursty machine can fail the fresh runs' churn re-checks; the law
      // then says unjudged, not flag. Accept either honest outcome and pin
      // its exact shape: exit 1 only with FLAG lines present, exit 0 only
      // without them (the calibration skip or churn-unjudged rows).
      if (proc.status === 1) {
        assert.match(proc.stdout, /FLAG (fft|resize): fresh \d/);
        assert.match(proc.stdout, /regression-flags: [12] flag\(s\)/);
      } else {
        assert.doesNotMatch(proc.stdout, /FLAG (fft|resize):/);
        assert.ok(
          /UNJUDGED FRESH|SKIP regression-flags/.test(proc.stdout),
          "exit 0 on a tiny bar needs the calibration skip or churn-unjudged rows",
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a record whose checksum moved is STALE — reported, never compared, exit 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-regression-flags-test-"));
    try {
      await writeFixture(dir, 0.000001, 1e9, { stale: true });
      const proc = runTool(dir);
      assert.equal(proc.status, 0, `a stale row is unjudged, never a flag: ${proc.stdout?.slice(0, 300)}`);
      if (wasCalibrationSkipped(proc.stdout)) return;
      assert.match(proc.stdout, /STALE fft/);
      assert.match(proc.stdout, /regression-flags: 0 flag\(s\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
