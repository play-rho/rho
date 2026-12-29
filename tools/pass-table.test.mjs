import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderSubstrateTableSection, substratePassesOf, SECTION_HEADING } from "./pass-table.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const SPEC = `${REPO}/spec/internals/pipeline.md`;
const NEXT_HEADING = "## The optimization levels";
const REGISTRY_HEADING = "## The pass registry: owner and status";

/**
 * The substrate pass table's drift pin (spec/internals/pipeline.md,
 * "The substrate pass table: the oir directory"). tools/pass-table.mjs
 * renders the section from the pass registry, the wired pass files'
 * headers and the registry's own gates; this pin re-renders it in memory
 * and holds the committed bytes to it — a renamed pass, a moved home
 * file, a re-gated step or an edited header line reds until the section
 * is re-rendered with `node tools/pass-table.mjs`.
 */

const spec = readFileSync(SPEC, "utf8");

function sectionSlice(markdown) {
  const start = markdown.indexOf(SECTION_HEADING);
  if (start === -1) return null;
  const next = markdown.indexOf("\n## ", start);
  return next === -1 ? null : markdown.slice(start, next);
}

describe("the substrate pass table (spec/internals/pipeline.md from tools/pass-table.mjs)", () => {
  it("exists, sits between the registry table and the optimization levels, and is byte-identical to the rendered section", async () => {
    const section = sectionSlice(spec);
    assert.ok(section !== null, "pipeline.md must carry the generated substrate pass table");
    const registryAt = spec.indexOf(REGISTRY_HEADING);
    const sectionAt = spec.indexOf(SECTION_HEADING);
    const nextAt = spec.indexOf(NEXT_HEADING);
    assert.ok(registryAt !== -1, "pipeline.md must carry the registry table's section");
    assert.ok(
      registryAt < sectionAt && sectionAt < nextAt,
      "the generated section sits after the registry table and above '## The optimization levels' — the registry pin's slice reads the registry table alone",
    );
    assert.equal(section, await renderSubstrateTableSection(), "rerun `node tools/pass-table.mjs` after changing the sources");
  });

  it("publishes exactly the registry-wired oir passes, in registry order", async () => {
    const section = sectionSlice(spec);
    const rows = section
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
    const expected = substratePassesOf();
    assert.deepEqual(
      rows.map((row) => row[0]),
      expected.map((row) => `\`${row.name}\``),
      "the table's rows are the registry's wired oir passes in the registry's own order",
    );
    assert.deepEqual(
      rows.map((row) => row[1]),
      expected.map((row) => `\`${row.file}\``),
      "each row's home file cell is the file the registry imports the pass from",
    );
  });

  it("every home file exists and every row states its status", () => {
    const section = sectionSlice(spec);
    for (const line of section.split("\n").filter((l) => l.startsWith("| `"))) {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      const file = cells[1].replace(/`/g, "");
      assert.ok(existsSync(`${REPO}/${file}`), `${file}: the row's home file does not exist`);
      assert.ok(cells[3].length > 0, `${cells[0]}: the status cell is empty`);
    }
  });
});
