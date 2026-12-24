/**
 * The std tree's own lint gate: `rho lint --std-profile std` exits 0. Every
 * style finding the lints raise is either rewritten by the tool (the
 * 2026-12 sweep's hand-verified rewrites, the redundant-cast singles, the
 * unwrap-or matches W0212 rewrote) or recorded as a deliberate keep in
 * `std/lint-keeps.toml` — one [keep.<label>] table per finding the sweep
 * judged and chose to leave, with its reason — the std tree's keeps in
 * `std/lint-keeps.toml`, and each @rho-libs package's in its own
 * `lint-keeps.toml` at the package root (the packages law's one keep home
 * per tree). The run honors the keep files and refuses a stale entry (one
 * whose finding moved or was fixed), so the lists stay every keep's honest
 * home and the exit status is the whole-library verdict — the profiled run
 * walks the std tree and every package.
 *
 * The profile is the module-example law's explicit selection: the run is
 * `rho lint --std-profile std` from the repository root, exactly the
 * command std's CI and release tooling passes — the files lint as the
 * modules they ship as, and the W0208 law applies to the profiled units.
 * No directory or route name selects the profile: the same tree under a
 * plain `rho lint std` runs the general lints and no W0208, which this
 * suite pins beside the gate. This test reads the same report the human
 * sees and pins the doc lints to zero, the style lints to their keep-backed
 * state, and the keep count non-empty (so the lints' std coverage is
 * proven, never assumed); the count prints on every run without the suite
 * pinning a moving number.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const CLI = join(fileURLToPath(new URL("../../../packages/cli/", import.meta.url)), "dist", "cli.js");
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function lintStd(profiled) {
  const run = spawnSync(process.execPath, [CLI, "lint", ...(profiled ? ["--std-profile", "std"] : ["std"])], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  return run;
}

describe("the std tree's lint gate", () => {
  const run = lintStd(true);
  const unprofiled = lintStd(false);

  it("the profiled gate exits 0: every finding is rewritten or a named keep", () => {
    assert.equal(
      run.status,
      0,
      `rho lint --std-profile std must pass:\n${run.stdout}\n${run.stderr}`,
    );
    assert.match(
      run.stdout,
      /clean \(\d+ files?\)|\d+ keeps? honored/,
      `the lint summary is missing:\n${run.stdout}\n${run.stderr}`,
    );
  });

  it("the same tree without the profile runs no W0208 and no stale W0208 keep", () => {
    // No directory or route name selects the profile: `rho lint std` runs
    // the general lints, and the W0208 keeps are out of that run's scope.
    assert.equal(
      unprofiled.status,
      0,
      `rho lint std must pass:\n${unprofiled.stdout}\n${unprofiled.stderr}`,
    );
    assert.deepEqual(
      unprofiled.stderr.split("\n").filter((line) => line.includes("warning[W0208]")),
      [],
      "the unprofiled run must raise no W0208",
    );
    assert.doesNotMatch(unprofiled.stderr, /stale keep.*W0208/);
  });

  it("every pub item of every unit carries a /// paragraph (W0207: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0207]"));
    assert.deepEqual(hits, [], `undocumented pub items in std:\n${hits.join("\n")}`);
  });

  it("every unit's header run carries a fenced rho example (W0208: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0208]"));
    assert.deepEqual(hits, [], `units without a module example:\n${hits.join("\n")}`);
  });

  it("the manual-index-loop backlog stands only as named keeps (non-empty, the count prints)", () => {
    const printed = run.stderr.split("\n").filter((line) => line.includes("warning[W0209]"));
    assert.deepEqual(printed, [], `unkept manual-index-loop findings in std:\n${printed.join("\n")}`);
    const keeps = /(\d+) keeps? honored/.exec(run.stdout);
    assert.ok(
      keeps !== undefined && Number(keeps[1]) > 0,
      "the keep list must name std's deliberate manual-index loops — an empty list means the backlog vanished without a rewrite, and the lints' std coverage is unproven",
    );
    // The count is a watch line, not a pin: printed on every run, so a
    // rewrite session can watch it fall without the suite pinning a
    // moving number.
    console.log(`std manual-index-loop keeps (W0209): ${keeps[1]} named across the keep files (std's and the packages' own)`);
  });

  it("no manual-unwrap-or match stands in std (W0212: zero)", () => {
    // The unwrapOr census this landing ran over std found the two-arm shape
    // only in forms the mechanical fix rewrites (plain-value fallbacks), and
    // --fix applied every one; the tree carries none, and a new one fails
    // this gate until it is spelled as `.unwrapOr(...)` or the fix's law
    // refuses it and the shape is recorded as a keep.
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0212]"));
    assert.deepEqual(hits, [], `manual unwrap-or matches in std:\n${hits.join("\n")}`);
    console.log("std manual-unwrap-or matches (W0212): 0 (the census shapes were rewritten)");
  });

  it("the redundant-widening-cast singles are rewritten (W0211: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0211]"));
    assert.deepEqual(hits, [], `redundant widening casts in std:\n${hits.join("\n")}`);
  });

  it("the keep list names no stale entry", () => {
    const stale = run.stderr.split("\n").filter((line) => line.includes("stale keep"));
    assert.deepEqual(stale, [], `stale keeps in std/lint-keeps.toml:\n${stale.join("\n")}`);
  });
});
