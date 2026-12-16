/**
 * The std library's documentation completeness pin: every pub item of every
 * shipped std unit carries a `///` doc-comment run, checked through the real
 * generator (`generateApiDoc` from @play-rho/cli — the same function the
 * site's /api page and `rho doc` render from). The 2026-12 survey found 65
 * empty doc cells across 25 units; this test is the law that keeps them
 * filled: a new pub item without a doc comment fails here, with the full
 * list of offenders (not just the first), so docs cannot rot silently.
 *
 * Scope: the top-level pub surface — `pub fn`, `pub struct`, `pub enum`,
 * `pub trait` and every `impl` block of each unit. Method-level `doc`
 * fields (trait and impl methods, carried additively by the JSON) are
 * optional metadata today and are not pinned here. Only the units directly
 * under std/ are pinned: the files under std/tests/ are internal test
 * drivers, not part of the documented API surface.
 *
 * The allowlist below is for cells that legitimately carry no doc comment.
 * It is empty; when an entry becomes truly necessary, keep it with a
 * one-line reason — never delete the check.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateApiDoc } from "../packages/cli/dist/doc.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const stdDir = join(root, "std");

/**
 * Doc cells that are allowed to stay empty: `"<unit>/<Kind>/<name>"`.
 * Every entry must carry the reason it cannot be documented.
 */
const DOC_CELL_ALLOWLIST = [];

describe("std sources are fully documented", () => {
  it("every pub item of every std unit carries a /// doc-comment run", () => {
    const units = readdirSync(stdDir).filter((f) => f.endsWith(".rho")).sort();
    assert.ok(units.length >= 30, `expected the full unit list, found ${units.length}`);
    const empty = [];
    for (const unit of units) {
      const source = readFileSync(join(stdDir, `${unit}`), "utf8");
      const doc = generateApiDoc(source, { name: unit.replace(/\.rho$/, ""), path: `std/${unit}` });
      // A parse error silently shrinks the documented surface, so a unit
      // that does not parse fails the pin outright (rho doc refuses it too).
      assert.deepEqual(
        doc.diagnostics.map((d) => d.message),
        [],
        `std/${unit} does not parse, so its doc surface is not trustworthy`,
      );
      const cells = [
        ...doc.functions.map((i) => ["fn", i]),
        ...doc.structs.map((i) => ["struct", i]),
        ...doc.enums.map((i) => ["enum", i]),
        ...doc.traits.map((i) => ["trait", i]),
        ...doc.impls.map((i) => ["impl", i]),
      ];
      for (const [kind, item] of cells) {
        if (item.doc === undefined || item.doc.trim() === "") {
          empty.push(`${unit.replace(/\.rho$/, "")}/${kind}/${item.name}`);
        }
      }
    }
    const unlisted = empty.filter((cell) => !DOC_CELL_ALLOWLIST.includes(cell));
    const stale = DOC_CELL_ALLOWLIST.filter((cell) => !empty.includes(cell));
    assert.deepEqual(
      unlisted,
      [],
      `empty doc cells in the std pub surface (document them, or allowlist with a reason):\n  ${unlisted.join("\n  ")}`,
    );
    assert.deepEqual(
      stale,
      [],
      `allowlist entries that no longer match any empty cell (remove them):\n  ${stale.join("\n  ")}`,
    );
  });
});
