/**
 * The per-pass owner/status table's drift pin (spec/internals/
 * optimization-ir.md, "## The per-pass table"). tools/per-pass-table.mjs
 * renders the section from the oir directory listing, each module's
 * header block, the pipeline wiring and the record's decision-4 step
 * list; this pin re-renders it in memory and holds the committed bytes
 * to it — a moved, renamed, re-owned, added or deleted module in
 * packages/compiler/src/oir/ reds until the section is re-rendered with
 * `node tools/per-pass-table.mjs`.
 *
 * Beyond the byte law, the pin checks the table's own: the module
 * inventory is the directory listing itself (never a hand list — a
 * deleted file's row must be gone, a new file's row must be there),
 * every row's home file exists and declares its pass cell's entry as an
 * exported function, every status cell spells the single-pipeline law's
 * one word, and the registry's wired descriptors all appear beside their
 * entry functions. The tamper leg proves the guard sees its own
 * patterns: a hand-edited cell and a lost row both read stale.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  renderSection,
  spliceSection,
  checkCommitted,
  deriveRows,
  wiringOf,
  SECTION_HEADING,
  NEXT_HEADING,
} from "./per-pass-table.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const SPEC = `${REPO}/spec/internals/optimization-ir.md`;
const OIR_DIR = "packages/compiler/src/oir";
const DECISION6_HEADING = "## Decision 6 — amendment: the substrate is the pipeline (2026-12-29)";

const spec = readFileSync(SPEC, "utf8");

function sectionSlice(markdown) {
  const start = markdown.indexOf(SECTION_HEADING);
  if (start === -1) return null;
  const next = markdown.indexOf("\n## ", start);
  return next === -1 ? null : markdown.slice(start, next);
}

/** The section's table rows as cell arrays (the separator excluded). */
function tableRowsOf(section) {
  return section
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.includes("| --- "))
    .slice(1)
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
}

describe("the per-pass table (spec/internals/optimization-ir.md from tools/per-pass-table.mjs)", () => {
  it("exists, sits between decision 6 and the status section, and is byte-identical to the rendered section", () => {
    const section = sectionSlice(spec);
    assert.ok(section !== null, "optimization-ir.md must carry the generated per-pass table");
    const decision6At = spec.indexOf(DECISION6_HEADING);
    const sectionAt = spec.indexOf(SECTION_HEADING);
    const nextAt = spec.indexOf(`\n${NEXT_HEADING}`);
    assert.ok(decision6At !== -1, "the record must carry decision 6 (the section's upper bound)");
    assert.ok(
      decision6At < sectionAt && sectionAt < nextAt,
      "the generated section sits after decision 6 and above '## Status' — the record's law reads first",
    );
    assert.equal(section, renderSection(), "rerun `node tools/per-pass-table.mjs` after changing the sources");
    const verdict = checkCommitted();
    assert.equal(verdict.stale, false, "the generator's --check mode must answer fresh on the committed bytes");
  });

  it("the table's homes are exactly the oir directory's modules — the listing is the inventory, not a hand list", () => {
    const listing = readdirSync(`${REPO}/${OIR_DIR}`).filter((f) => f.endsWith(".ts")).sort();
    const homes = tableRowsOf(sectionSlice(spec)).map((cells) => cells[1]);
    const listed = listing.map((f) => `${OIR_DIR}/${f}`);
    assert.deepEqual(
      [...new Set(homes)].sort(),
      listed,
      "the table's home set must be the oir listing itself — a deleted module's row is gone, a new module's row is there",
    );
    const rows = deriveRows();
    assert.ok(rows.length >= listing.length, "a home registering two entries carries a row for each");
  });

  it("every row's home exists and declares its pass cell's entry as an exported function", () => {
    for (const cells of tableRowsOf(sectionSlice(spec))) {
      const [pass, home] = cells;
      assert.ok(existsSync(`${REPO}/${home}`), `${home}: the row's home file does not exist`);
      const entry = (pass.match(/`(\w+)`/g) ?? []).slice(-1)[0]?.replace(/`/g, "");
      assert.ok(entry, `${pass}: the pass cell names no entry function`);
      const src = readFileSync(`${REPO}/${home}`, "utf8");
      assert.match(
        src,
        new RegExp(`^export (?:async )?function ${entry}\\b`, "m"),
        `${home}: the pass cell's entry '${entry}' is not a function the home exports`,
      );
    }
  });

  it("every status cell spells the single-pipeline law's one word", () => {
    const rows = tableRowsOf(sectionSlice(spec));
    assert.ok(rows.length > 0, "the table carries no rows");
    for (const cells of rows) {
      assert.equal(cells[4], "substrate", `${cells[0]}: the status cell must read substrate (decision 6: one pipeline, no engine axis)`);
    }
  });

  it("the registry's wired descriptors appear beside their entry functions", () => {
    const { importsByBase, descriptorOf } = wiringOf();
    const passCells = tableRowsOf(sectionSlice(spec)).map((cells) => cells[0]);
    for (const [base, names] of importsByBase) {
      const wired = names.filter((n) => descriptorOf.has(n));
      for (const entry of wired) {
        const cell = `\`${descriptorOf.get(entry)}\` (\`${entry}\`)`;
        assert.ok(
          passCells.includes(cell),
          `${base}: the registry wires '${entry}' as '${descriptorOf.get(entry)}' — the table must carry the pass cell '${cell}'`,
        );
      }
    }
  });

  it("the tamper leg: a hand-edited cell and a lost row read stale to the generator", () => {
    const section = sectionSlice(spec);
    assert.ok(section !== null, "the section must exist for the tamper law to mean anything");
    // A hand-edited status cell: the generator re-renders over it, so
    // --check answers stale — the same whole-page comparison the pin's
    // byte law runs.
    const tamperedCell = spec.replace("| substrate |", "| legacy |");
    assert.notEqual(tamperedCell, spec, "the tampered page must differ from the committed page");
    assert.notEqual(spliceSection(tamperedCell), tamperedCell, "a hand-edited status cell must read stale");
    // A lost row: a hand deletion of the last table line reads stale too.
    const lastRowLine = section.split("\n").filter((l) => l.startsWith("| ")).slice(-1)[0];
    assert.ok(lastRowLine !== undefined, "the section carries no table rows");
    const tamperedRow = spec.replace(`\n${lastRowLine}`, "");
    assert.notEqual(tamperedRow, spec, "the row-deleted page must differ from the committed page");
    assert.notEqual(spliceSection(tamperedRow), tamperedRow, "a hand-deleted table row must read stale");
  });
});
