/**
 * The per-pass owner/status table's drift pin (spec/internals/pipeline.md,
 * "The pass registry: owner and status" — the registry's published
 * status-table rules, one pipeline with no engine axis).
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
 *   gates, evaluated with the switch-bearing passes' switches off (the
 *   A/B bag's defaults): the vocabulary is the table's cell set
 *   ("both levels" / "speed only" / "flag-gated"), and a pass whose
 *   prerequisites name the SIMD tier says so in the cell. The migration's
 *   engine cells ("legacy side" / "oir side") died with the flip — a
 *   descriptor gated on anything but the level, the tier and the build
 *   faces is a table drift the pin names.
 *
 * The owner and status columns are prose and stay hand-checked; the
 * columns this pin reads are the ones a descriptor carries in code.
 * One prose law this pin still enforces, because a stale pointer here
 * misdirects every reader of the gate: the page cites lab/results
 * records as the faces the differential gate and the A/Bs read TODAY,
 * and a cited record that carries a supersededBy header is a stale
 * pointer the pin reds (the record's decision-history citations live
 * in spec/internals/optimization-ir.md, which reads history on
 * purpose and is out of this pin's scope).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(new URL("../", import.meta.url)));
const SPEC = join(REPO, "spec", "internals", "pipeline.md");
const TABLE_HEADING = "## The pass registry: owner and status";

const spec = readFileSync(SPEC, "utf8");
const tableStart = spec.indexOf(TABLE_HEADING);
// The slice is the registry table's own section — from its heading to the
// next '## ' heading — so a section that joins the page beside it never
// contributes rows to this pin's reading.
const tableText = spec.slice(tableStart, spec.indexOf("\n## ", tableStart));

const tableRows = tableText
  .split("\n")
  .filter((line) => line.startsWith("| ") && !line.includes("| --- "))
  .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));

const compiler = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/pipeline.js")).href);
const { PIPELINE_PASSES } = compiler;

/** The engines cell the registry's own gates answer: the levels the
 * pass runs at (the switch-bearing gates read the A/B bag's absent
 * defaults, so a switch-bearing pass reads "flag-gated" exactly as the
 * table's vocabulary spells), the SIMD tier on. Three classes, the
 * table's vocabulary. */
function enginesCellOf(pass) {
  const features = new Set(["simd"]);
  const speed = { level: "speed", features };
  const size = { level: "size", features };
  const runsSpeed = pass.included ? pass.included(speed) : true;
  const runsSize = pass.included ? pass.included(size) : true;
  if (runsSpeed && runsSize) return "both levels";
  if (runsSpeed) return "speed only";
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

  it("every lab/results record the page cites as a face answers fresh — a supersededBy header on a cited record reds", () => {
    // The gate's comparison target is a record, and this page names the
    // records the gate and the compile-time A/Bs read today. When a
    // legitimate optimizer change re-records a face, the old file stays
    // on disk (the record's decision history cites it) but carries a
    // supersededBy header naming its successor — so a citation to it is
    // a stale pointer, not history. This page's citations are all live
    // pointers by role (the history page is optimization-ir.md), so
    // every record the page names must answer fresh: the file exists,
    // and no supersededBy header marks it moved.
    const cited = [
      ...new Set([...spec.matchAll(/lab\/results\/([A-Za-z0-9._-]+\.json)/g)].map((m) => m[1])),
    ];
    assert.ok(cited.length > 0, "the page must cite the records its gate and A/Bs read — the guard reads the citations");
    for (const name of cited) {
      const path = join(REPO, "lab", "results", name);
      assert.ok(existsSync(path), `${name}: the page cites a record that does not exist`);
      const record = JSON.parse(readFileSync(path, "utf8"));
      assert.equal(
        record.supersededBy,
        undefined,
        `${name}: the page cites it as a live face but the record carries a supersededBy header — re-voice the citation to the successor the header names`,
      );
    }
  });
});
