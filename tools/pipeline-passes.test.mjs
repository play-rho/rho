/**
 * The per-pass owner/status table's drift pin (spec/internals/pipeline.md,
 * "The pass registry: owner and status" — the registry's published
 * status-table rules).
 *
 * The pipeline's pass registry (`PIPELINE_PASSES` in
 * packages/compiler/src/pipeline.ts) is the source of truth for what runs;
 * the spec table publishes, per pass, its owner (the record that states
 * its laws) and its status. This pin holds the table to the registry:
 *
 * - every descriptor appears exactly once, in registry order — a pass
 *   added without its table row, or a row left behind by a rename, reds;
 * - each row's phase and dialect cells spell the descriptor's values;
 * - each row's engines cell agrees with the registry's own inclusion
 *   gates, evaluated at the speed level under both pipeline engines with
 *   the flag-gated passes' switches off: the vocabulary is the table's
 *   cell set ("both engines" / "legacy side" / "oir side" /
 *   "flag-gated"), and a pass whose prerequisites name the SIMD tier
 *   says so in the cell.
 *
 * The owner and status columns are prose and stay hand-checked; the
 * columns this pin reads are the ones a descriptor carries in code.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(new URL("../", import.meta.url)));
const SPEC = join(REPO, "spec", "internals", "pipeline.md");
const TABLE_HEADING = "## The pass registry: owner and status";

const spec = readFileSync(SPEC, "utf8");
const tableStart = spec.indexOf(TABLE_HEADING);
const tableText = spec.slice(tableStart, spec.indexOf("## The optimization levels", tableStart));

const tableRows = tableText
  .split("\n")
  .filter((line) => line.startsWith("| ") && !line.includes("| --- "))
  .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/pipeline.js")).href);
const { PIPELINE_PASSES } = compiler;

/** The engines cell the registry's own gates answer: the speed level
 * under both pipeline engines, the flag-gated switches off, the SIMD tier
 * on. Four classes, the table's vocabulary. */
function enginesCellOf(pass) {
  const features = new Set(["simd"]);
  const legacy = { level: "speed", optPipeline: "legacy", features };
  const oir = { level: "speed", optPipeline: "oir", features };
  const runsLegacy = pass.included ? pass.included(legacy) : true;
  const runsOir = pass.included ? pass.included(oir) : true;
  if (runsLegacy && runsOir) return "both engines";
  if (runsLegacy) return "legacy side";
  if (runsOir) return "oir side";
  return "flag-gated";
}

describe("pipeline-passes: the spec table is the registry's", () => {
  it("the table exists and carries the header the prose promises", () => {
    assert.ok(tableStart >= 0, "pipeline.md must carry the pass-registry table's section");
    const header = tableRows[0];
    assert.deepEqual(
      header.slice(0, 6),
      ["pass", "phase", "dialect", "engines", "owner (the pass's laws live here)", "status"],
      "the table's columns are the six the prose names",
    );
  });

  it("every registry pass appears exactly once, in registry order", () => {
    const rows = tableRows.slice(1);
    const names = rows.map((r) => r[0]);
    const expected = PIPELINE_PASSES.map((p) => p.name);
    assert.deepEqual(
      names,
      expected,
      "the table's rows must be the registry's passes in the registry's own order (a new descriptor needs its row; a renamed pass needs its row renamed)",
    );
    const seen = new Set(names);
    for (const name of expected) {
      assert.equal(seen.has(name), true, `${name} missing from the table`);
    }
  });

  it("each row's phase and dialect spell the descriptor's values", () => {
    const rows = new Map(tableRows.slice(1).map((r) => [r[0], r]));
    for (const pass of PIPELINE_PASSES) {
      const row = rows.get(pass.name);
      assert.ok(row, `${pass.name} has no row`);
      assert.equal(row[1], pass.phase, `${pass.name}: the phase cell must spell the descriptor's phase`);
      assert.equal(row[2], pass.dialect, `${pass.name}: the dialect cell must spell the descriptor's dialect`);
    }
  });

  it("each row's engines cell agrees with the registry's own inclusion gates", () => {
    const rows = new Map(tableRows.slice(1).map((r) => [r[0], r]));
    for (const pass of PIPELINE_PASSES) {
      const row = rows.get(pass.name);
      assert.ok(row, `${pass.name} has no row`);
      const cell = row[3];
      const computed = enginesCellOf(pass);
      assert.ok(
        cell.startsWith(computed),
        `${pass.name}: the engines cell '${cell}' must start with what the registry's gates answer ('${computed}')`,
      );
      const needsSimd = (pass.requires ?? []).includes("simd");
      if (needsSimd) {
        assert.ok(cell.includes("simd tier"), `${pass.name}: a SIMD-prerequisite pass says so in its engines cell`);
      } else {
        assert.ok(!cell.includes("simd"), `${pass.name}: the cell names the simd tier but the descriptor does not require it`);
      }
    }
  });

  it("every row carries a non-empty owner and status cell", () => {
    for (const row of tableRows.slice(1)) {
      assert.ok(row[4].length > 0, `${row[0]}: the owner cell is empty`);
      assert.ok(row[5].length > 0, `${row[0]}: the status cell is empty`);
    }
  });
});
