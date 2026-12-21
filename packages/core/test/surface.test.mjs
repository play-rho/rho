/**
 * The core surface record's freshness pin (item 52 phase 2): the committed
 * `SURFACE.md` must equal the render `tools/gen-core-surface.mjs` produces
 * from the emitter's own tables today. A drift means the runtime registry,
 * the boundary membership or the fixed low-memory constants moved without
 * regenerating the record — regenerate (`node tools/gen-core-surface.mjs`)
 * and review the diff before committing; the record cannot go stale
 * silently, which is the point.
 *
 * The same leg checks the record's coverage structurally: every fixed
 * runtime function's name appears in the committed page (the table is the
 * registry's index, so a row dropped from the render is a finding, not a
 * smaller file).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderCoreSurface } from "../../../tools/gen-core-surface.mjs";
import { buildRuntimeDefs } from "../../../packages/compiler/dist/src/wasm/emit/runtimedefs.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

describe("the core surface record", () => {
  it("SURFACE.md equals the render from the emitter's tables", () => {
    const committed = readFileSync(`${ROOT}SURFACE.md`, "utf8");
    assert.equal(renderCoreSurface(), committed, "SURFACE.md drifted from the registry — regenerate it");
  });

  it("the record names every fixed runtime function", () => {
    const committed = readFileSync(`${ROOT}SURFACE.md`, "utf8");
    for (const [name] of buildRuntimeDefs()) {
      assert.ok(
        committed.includes(`| \`${name}\` |`),
        `the record carries no row for the fixed runtime function '${name}'`,
      );
    }
  });
});
