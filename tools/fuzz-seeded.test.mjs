/**
 * The fuzz harness's seeded reproducibility, pinned with short runs so the
 * fast suite stays fast: the same seeds drive the same draws, so two runs
 * over the same seed window print the same summary (modulo the elapsed-time
 * figures) and exit 0 — and the gen seed that once exposed the
 * canonicalizer's span-key false positive (`segmentSpans` escaping the
 * AST-comparison filter, fixed 2026-12) stays green.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FUZZ = fileURLToPath(new URL("./fuzz.mjs", import.meta.url));

function fuzz(...args) {
  const proc = spawnSync(process.execPath, [FUZZ, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/**
 * Strip the elapsed-time figures the run legitimately varies in. The
 * summary's trailing ", Ns" rides the whole run's wall time, so the strip
 * must anchor past the summary line's own newline — a plain `$` never
 * matches before it, and two back-to-back runs that straddle a second
 * boundary would compare unequal on the one figure the law says to aside.
 */
const detime = (s) => s.replace(/\(\d+ s\)/g, "(T s)").replace(/, \d+s(?=\n|$)/, ", Ts");

describe("the fuzz harness's seeded reproducibility", () => {
  it("the same seeds twice print the same findings summary and exit 0", () => {
    const a = fuzz("--seeds", "6", "--mode", "gen", "--quiet");
    const b = fuzz("--seeds", "6", "--mode", "gen", "--quiet");
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.match(a.stdout, /^FUZZ OK — 6 seeds,/);
    assert.equal(
      detime(a.stdout),
      detime(b.stdout),
      "same seed window, same draws: the summaries must agree byte for byte (times aside)",
    );
  });

  it("the gen seeds that exposed the segmentSpans canon false positive stay green", () => {
    // Seeds 1-2 generate a From impl whose qualified callee carries
    // segmentSpans beside a formatter layout change; before the canon filter
    // dropped plural span keys, seed 2 failed as "formatter changed the AST".
    const run = fuzz("--seeds", "2", "--start", "1", "--mode", "gen");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^FUZZ OK — 2 seeds,/m);
    assert.equal(run.stdout.includes("FUZZ FAIL"), false);
  });
});
