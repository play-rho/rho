/**
 * The skip-all close-path pin for the realhw platform-scenarios leg.
 *
 * When every leg of packages/realhw/test/scenarios.test.mjs skips at the
 * suite level (the load gate's calibration guard firing on a uniformly slow
 * machine), the suite's before() hook returns early and never creates the
 * HTTP server or browser. Its after() hook must then close only what was
 * opened: an unconditional promise over the missing server never settles,
 * which is how the Engine-matrix Chrome leg ran all five tests skipped and
 * then hung to the legs' 180s wall timeout. This child run forces the named
 * skip and asserts the process exits 0 promptly with all five skipped.
 *
 * The force-skip variable only makes a skip more likely; it never overrides
 * the calibration guard, so the gate's own law stays untouched.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));

// Generous against a loaded machine, far under the 180s wall timeout the
// hung leg used to burn.
const CHILD_TIMEOUT_MS = 30_000;

describe("the platform scenarios' skip-all path", () => {
  it("all five legs skip and the process exits 0 promptly", () => {
    const started = Date.now();
    // The parent node:test worker exports its own test context; the child
    // must run as an ordinary process or it refuses the nested test files.
    const env = { ...process.env, RHO_REALHW_SCENARIOS_FORCE_SKIP: "1" };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "packages/realhw/test/scenarios.test.mjs"],
      {
        cwd: REPO,
        env,
        encoding: "utf8",
        timeout: CHILD_TIMEOUT_MS,
      },
    );
    const elapsed = Date.now() - started;
    const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    assert.equal(run.error, undefined, `the skip-all child failed to run: ${run.error?.message}\n${output}`);
    assert.equal(run.signal, null, `the skip-all child was killed by ${run.signal} after ${elapsed}ms\n${output}`);
    assert.equal(run.status, 0, `the skip-all child must exit 0 (got ${run.status})\n${output}`);
    assert.match(output, /# skipped 5/, `all five legs must report skipped\n${output}`);
    assert.match(output, /# pass 0\n/, `no leg may pass on the forced-skip path\n${output}`);
    assert.match(output, /# fail 0\n/, `no leg may fail on the forced-skip path\n${output}`);
    assert.match(output, /forced skip — the skip-all close-path pin/, `the named skip must name its reason\n${output}`);
    assert.ok(
      elapsed < CHILD_TIMEOUT_MS,
      `the skip-all child must exit on its own, not at the ${CHILD_TIMEOUT_MS}ms spawn timeout (took ${elapsed}ms)`,
    );
  });
});
