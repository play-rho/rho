/**
 * The std library's lint gate: `rho lint --std-profile packages/std/src`
 * walks @play-rho/std's source root under the module-example profile (the
 * profile root names the tree whose own units the law judges — the
 * canonical package's source root), and `rho lint packages/std` — the
 * unprofiled walk that expands to every @rho-libs package's source root
 * beside it — plus `rho lint packages/std/tests` for the std test drivers where
 * they live. Every style finding the lints raise is either rewritten by the
 * tool (the redundant-cast singles, the unwrap-or matches W0013 rewrote) or
 * absent: there is no suppression file or allowlist, so the exit status is
 * the whole-library verdict. W0012 is report-only and deliberately silent on
 * every walk with behavior beyond a plain local index read, which is why a
 * clean result here needs no exemptions.
 *
 * The profile is the capability boundary's explicit selection: the run is
 * `rho lint --std-profile packages/std/src` from the repository root, and
 * no directory, route or package name grants compiler behavior — the same
 * tree under a plain `rho lint packages/std` runs the general lints and no
 * W0011, which this suite pins beside the gate. The profiled files lint as
 * the modules they ship as, so the W0011 law applies to the units. This
 * test reads the same reports the human sees and pins every lint family to
 * zero: a finding is a failure to fix in source, never a candidate for
 * suppression.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const CLI = join(fileURLToPath(new URL("../../../packages/cli/", import.meta.url)), "dist", "cli.js");
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function rhoLint(...args) {
  const run = spawnSync(process.execPath, [CLI, "lint", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  return run;
}

describe("the std library's lint gate", () => {
  const run = rhoLint("--std-profile", "packages/std/src");
  const unprofiled = rhoLint("packages/std");
  const drivers = rhoLint("packages/std/tests");

  it("the profiled gate exits 0 with every lint family at zero", () => {
    assert.equal(
      run.status,
      0,
      `rho lint --std-profile packages/std/src must pass:\n${run.stdout}\n${run.stderr}`,
    );
    assert.match(run.stdout, /clean \(\d+ files?\)/, `the lint summary is missing:\n${run.stdout}\n${run.stderr}`);
  });

  it("the same tree without the profile runs no W0011", () => {
    // No directory or route name selects the profile: `rho lint
    // packages/std` runs the general lints, and W0011 is out of that run's
    // scope.
    assert.equal(
      unprofiled.status,
      0,
      `rho lint packages/std must pass:\n${unprofiled.stdout}\n${unprofiled.stderr}`,
    );
    assert.deepEqual(
      unprofiled.stderr.split("\n").filter((line) => line.includes("warning[W0011]")),
      [],
      "the unprofiled run must raise no W0011",
    );
    assert.match(unprofiled.stdout, /clean \(\d+ files?\)/, unprofiled.stdout);
  });

  it("every pub item of every unit carries a /// paragraph (W0010: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0010]"));
    assert.deepEqual(hits, [], `undocumented pub items in the library:\n${hits.join("\n")}`);
  });

  it("every unit's header run carries a fenced rho example (W0011: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0011]"));
    assert.deepEqual(hits, [], `units without a module example:\n${hits.join("\n")}`);
  });

  it("the conservative manual-index-loop lint raises nothing for the library's deliberate walks", () => {
    const printed = run.stderr.split("\n").filter((line) => line.includes("[W0012]"));
    assert.deepEqual(printed, [], `manual-index-loop findings (warnings or hints) in the library:\n${printed.join("\n")}`);
  });

  it("no manual-unwrap-or match stands in the library (W0013: zero)", () => {
    // The unwrapOr census this landing ran over the library found the
    // two-arm shape only in forms the mechanical fix rewrites (plain-value
    // fallbacks), and --fix applied every one; the tree carries none, and a
    // new one fails this gate until it is spelled as `.unwrapOr(...)` or the
    // fix's law refuses it and the shape reports without an automatic edit.
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0013]"));
    assert.deepEqual(hits, [], `manual unwrap-or matches in the library:\n${hits.join("\n")}`);
    console.log("library manual-unwrap-or matches (W0013): 0 (the census shapes were rewritten)");
  });

  it("the redundant-widening-cast singles are rewritten (W0004: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0004]"));
    assert.deepEqual(hits, [], `redundant widening casts in the library:\n${hits.join("\n")}`);
  });

  it("the std test drivers lint clean with no suppression file", () => {
    // The drivers are programs, not shipped units: the same lints walk them
    // where they live (packages/std/tests), and every warning would fail
    // the run.
    assert.equal(
      drivers.status,
      0,
      `rho lint packages/std/tests must pass:\n${drivers.stdout}\n${drivers.stderr}`,
    );
    assert.match(drivers.stdout, /clean \(\d+ files?\)/, drivers.stdout);
  });
});
