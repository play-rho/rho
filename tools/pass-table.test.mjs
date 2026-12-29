import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  renderSubstrateTableSection,
  substratePassesOf,
  factsQueriesOf,
  checkCommitted,
  SECTION_HEADING,
} from "./gen-pass-table.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const SPEC = `${REPO}/spec/internals/pipeline.md`;
const NEXT_HEADING = "## The optimization levels";
const REGISTRY_HEADING = "## The pass registry: owner and status";

/**
 * The substrate pass table's drift pin (spec/internals/pipeline.md,
 * "The substrate pass table: the oir directory"). tools/gen-pass-table.mjs
 * renders the section from the pass registry, the wired pass files'
 * headers, the facts layer's query vocabulary and the registry's own
 * gates; this pin re-renders it in memory and holds the committed bytes
 * to it — a renamed pass, a moved home file, a re-gated step, a consumed
 * fact or an edited header line reds until the section is re-rendered
 * with `node tools/gen-pass-table.mjs`.
 */

const spec = readFileSync(SPEC, "utf8");

function sectionSlice(markdown) {
  const start = markdown.indexOf(SECTION_HEADING);
  if (start === -1) return null;
  const next = markdown.indexOf("\n## ", start);
  return next === -1 ? null : markdown.slice(start, next);
}

describe("the substrate pass table (spec/internals/pipeline.md from tools/gen-pass-table.mjs)", () => {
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
    assert.equal(section, await renderSubstrateTableSection(), "rerun `node tools/gen-pass-table.mjs` after changing the sources");
    const verdict = await checkCommitted();
    assert.equal(verdict.stale, false, "the generator's --check mode must answer fresh on the committed bytes");
  });

  it("publishes exactly the registry-wired oir passes, in registry order, with the step cell numbering them", async () => {
    const section = sectionSlice(spec);
    const rows = section
      .split("\n")
      .filter((line) => /^\| \d+ \|/.test(line))
      .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
    const expected = substratePassesOf();
    assert.deepEqual(
      rows.map((row) => row[1]),
      expected.map((row) => `\`${row.name}\``),
      "the table's rows are the registry's wired oir passes in the registry's own order",
    );
    assert.deepEqual(
      rows.map((row) => row[2]),
      expected.map((row) => `\`${row.file}\``),
      "each row's home file cell is the file the registry imports the pass from",
    );
    assert.deepEqual(
      rows.map((row) => row[0]),
      expected.map((_, i) => String(i + 1)),
      "the step cell is the pass's registry position, one-based, in order",
    );
  });

  it("every home file exists, every row states its status, and a reads-facts cell names only facts.ts queries", () => {
    const section = sectionSlice(spec);
    const queries = new Set(factsQueriesOf());
    for (const line of section.split("\n").filter((l) => /^\| \d+ \|/.test(l))) {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      const file = cells[2].replace(/`/g, "");
      assert.ok(existsSync(`${REPO}/${file}`), `${file}: the row's home file does not exist`);
      assert.ok(cells[5].length > 0, `${cells[1]}: the status cell is empty`);
      const queriesPart = cells[3].split("; declared analyses:")[0];
      for (const query of queriesPart.match(/`(\w+)`/g) ?? []) {
        assert.ok(
          queries.has(query.replace(/`/g, "")),
          `${cells[1]}: the reads-facts cell names '${query}', which facts.ts does not carry`,
        );
      }
    }
  });
});
