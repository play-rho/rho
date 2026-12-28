/**
 * The std test-pack driver map pin: `packages/std/tests/README.md` carries
 * a table naming, for every `@rho-libs` unit in the package catalog, the
 * driver files that exercise it and the doc-example suites that hold its
 * rendered fences.
 *
 * The gate parses the markdown table and refuses:
 * - a catalog unit with no row, or a row naming a unit outside the catalog;
 * - a named driver path that no longer exists on disk;
 * - a row with no driver at all.
 *
 * The fixture leg proves a missing driver path reds the same validator.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIBRARIES } from "./package-catalog.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url)).replace(/\/+$/, "");
const README = join(ROOT, "packages", "std", "tests", "README.md");

/** Every catalog unit, as the table's first column spells it. */
function catalogUnits() {
  return LIBRARIES.flatMap((lib) => lib.modules.map((unit) => `${lib.pkg}/${unit}`)).sort();
}

/**
 * Read the driver-map rows out of the README's markdown table: the unit
 * name and every backticked `.rho` path in the remaining cells. Returns
 * an array of `{ unit, paths }`.
 */
export function driverMapRows(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "| Unit | Driver files | Doc-fence pins |");
  assert.ok(start >= 0, "the driver map table header is missing from packages/std/tests/README.md");
  const rows = [];
  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) break;
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    assert.equal(cells.length, 3, `driver map row has ${cells.length} columns, expected 3: ${line}`);
    const unitMatch = /^`([^`]+)`$/.exec(cells[0]);
    assert.ok(unitMatch, `driver map unit cell is not a single backticked unit: ${cells[0]}`);
    const paths = [];
    for (const cell of cells.slice(1)) {
      for (const match of cell.matchAll(/`([^`]+\.rho)`/g)) paths.push(match[1]);
    }
    rows.push({ unit: unitMatch[1], paths });
  }
  return rows;
}

/**
 * Validate the driver map against the catalog and the filesystem. Returns
 * a list of readable problems; empty means the map is sound.
 */
export function validateDriverMap(markdown, fileExists = (rel) => existsSync(join(ROOT, rel))) {
  const rows = driverMapRows(markdown);
  const problems = [];
  const expected = new Set(catalogUnits());
  const seen = new Set();
  for (const row of rows) {
    if (!expected.has(row.unit)) problems.push(`row names '${row.unit}', which is not a catalog unit`);
    if (seen.has(row.unit)) problems.push(`duplicate row for '${row.unit}'`);
    seen.add(row.unit);
    if (row.paths.length === 0) problems.push(`row '${row.unit}' names no driver file`);
    for (const path of row.paths) {
      if (!fileExists(path)) problems.push(`'${row.unit}' names '${path}', which does not exist`);
    }
  }
  for (const unit of expected) {
    if (!seen.has(unit)) problems.push(`catalog unit '${unit}' has no driver-map row`);
  }
  return problems;
}

describe("the std test-pack driver map", () => {
  const markdown = readFileSync(README, "utf8");

  it("maps every catalog unit to existing driver files", () => {
    assert.deepEqual(validateDriverMap(markdown), []);
  });

  it("the gate refuses a renamed driver file and a missing catalog unit", () => {
    const renamed = markdown.replace("packages/std/tests/deque_api.rho", "packages/std/tests/renamed_deque_driver.rho");
    assert.notEqual(renamed, markdown, "the fixture rewrite found no deque driver row");
    const missing = validateDriverMap(renamed);
    assert.ok(
      missing.some((p) => p.includes("renamed_deque_driver.rho")),
      `the renamed driver went unnoticed: ${missing.join("; ")}`,
    );
    const dropped = markdown.replace(/^\| `xml\/xml` \|.*\n/m, "");
    assert.notEqual(dropped, markdown, "the fixture rewrite found no xml row");
    assert.ok(
      validateDriverMap(dropped).some((p) => p.includes("xml/xml")),
      "a dropped unit row went unnoticed",
    );
  });
});
