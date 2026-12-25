/**
 * The materialization drift gate, pinned: every tracked rho source package
 * (@play-rho/std plus every @rho-libs package, the catalog's set) answers
 * `rho sync --check` green — each materialized package.json beside its
 * rho.toml carries the projection on every rho-owned field. The gate is a
 * release gate (docs/release-gates.md); this pin is its fast-suite leg, so a
 * hand-edited materialized copy or a projection law change that leaves a
 * package stale answers here, not only at release time.
 *
 * The leg spawns the gate's own process tree (one CLI per tracked package),
 * so it rides the shared load gate like every other spawn-heavy file.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { loadGateSkip } from "./load-gate.mjs";
import { LIBRARIES } from "./package-catalog.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const GATE = fileURLToPath(new URL("./sync-check.mjs", import.meta.url));

// The tracked set is the catalog's: @play-rho/std plus every @rho-libs
// package, so the tally the gate prints moves with the catalog and the pin
// reads the count from the same table instead of restating a literal.
const SOURCE_PACKAGES = 1 + LIBRARIES.length;

describe("the sync-check release gate over the tracked rho source packages", { skip: loadGateSkip() }, () => {
  it("answers GREEN: every tracked package's materialized copy carries rho.toml's projection", () => {
    assert.ok(existsSync(GATE), "the gate script is present");
    const run = spawnSync(process.execPath, [GATE], { cwd: REPO, encoding: "utf8" });
    assert.equal(
      run.status,
      0,
      `sync-check went RED (exit ${run.status}):\n${run.stdout}\n${run.stderr}`,
    );
    // The tally line names the whole set: one package count, no drift list.
    assert.match(
      run.stdout,
      new RegExp(`sync-check: GREEN — ${SOURCE_PACKAGES} rho source packages in sync with their rho\\.toml projections`),
    );
    assert.match(run.stdout, /packages\/std — in sync/);
    assert.ok(!run.stdout.includes("drift"), JSON.stringify(run.stdout));
  });
});
