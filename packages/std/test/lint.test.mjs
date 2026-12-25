/**
 * The std library's lint gate: `rho lint --std-profile packages/std/src`
 * walks @play-rho/std's source root under the module-example profile (the
 * profile root names the tree whose own units the law judges — the
 * canonical package's source root), and `rho lint packages/std` — the
 * unprofiled walk that expands to every @rho-libs package's source root
 * beside it — plus `rho lint packages/std/tests` for the std test drivers where
 * they live. Every style finding the lints raise is either rewritten by
 * the tool (the 2026-12 sweep's hand-verified rewrites, the
 * redundant-cast singles, the unwrap-or matches W0212 rewrote) or recorded
 * as a deliberate keep — the units' keeps in `packages/std/lint-keeps.toml`,
 * each @rho-libs package's in its own `lint-keeps.toml` at the package
 * root, and the drivers' in the package's own `lint-keeps.toml` (one keep home per package).
 * The runs honor the keep files and refuse a stale entry (one whose finding
 * moved or was fixed), so the lists stay every keep's honest home and the
 * exit status is the whole-library verdict.
 *
 * The profile is the capability boundary's explicit selection: the run is
 * `rho lint --std-profile packages/std/src` from the repository root, and
 * no directory, route or package name grants compiler behavior — the same
 * tree under a plain `rho lint packages/std` runs the general lints and no
 * W0208, which this suite pins beside the gate. The profiled files lint as
 * the modules they ship as, so the W0208 law applies to the units. This
 * test reads the same reports the human sees and pins the doc lints to
 * zero, the style lints to their keep-backed state, and the keep counts
 * non-empty (so the lints' coverage is proven, never assumed); the counts
 * print on every run without the suite pinning a moving number.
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

  it("the profiled gate exits 0: every finding is rewritten or a named keep", () => {
    assert.equal(
      run.status,
      0,
      `rho lint --std-profile packages/std/src must pass:\n${run.stdout}\n${run.stderr}`,
    );
    assert.match(
      run.stdout,
      /clean \(\d+ files?\)|\d+ keeps? honored/,
      `the lint summary is missing:\n${run.stdout}\n${run.stderr}`,
    );
  });

  it("the same tree without the profile runs no W0208 and no stale W0208 keep", () => {
    // No directory or route name selects the profile: `rho lint
    // packages/std` runs the general lints, and the W0208 keeps are out of
    // that run's scope.
    assert.equal(
      unprofiled.status,
      0,
      `rho lint packages/std must pass:\n${unprofiled.stdout}\n${unprofiled.stderr}`,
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
    assert.deepEqual(hits, [], `undocumented pub items in the library:\n${hits.join("\n")}`);
  });

  it("every unit's header run carries a fenced rho example (W0208: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0208]"));
    assert.deepEqual(hits, [], `units without a module example:\n${hits.join("\n")}`);
  });

  it("the manual-index-loop backlog stands only as named keeps (non-empty, the count prints)", () => {
    const printed = run.stderr.split("\n").filter((line) => line.includes("warning[W0209]"));
    assert.deepEqual(printed, [], `unkept manual-index-loop findings in the library:\n${printed.join("\n")}`);
    const keeps = /(\d+) keeps? honored/.exec(run.stdout);
    assert.ok(
      keeps !== undefined && Number(keeps[1]) > 0,
      "the keep list must name the library's deliberate manual-index loops — an empty list means the backlog vanished without a rewrite, and the lints' coverage is unproven",
    );
    // The count is a watch line, not a pin: printed on every run, so a
    // rewrite session can watch it fall without the suite pinning a moving
    // number.
    console.log(`library manual-index-loop keeps (W0209): ${keeps[1]} named across the keep files (@play-rho/std's and the packages' own)`);
  });

  it("no manual-unwrap-or match stands in the library (W0212: zero)", () => {
    // The unwrapOr census this landing ran over the library found the
    // two-arm shape only in forms the mechanical fix rewrites (plain-value
    // fallbacks), and --fix applied every one; the tree carries none, and a
    // new one fails this gate until it is spelled as `.unwrapOr(...)` or the
    // fix's law refuses it and the shape is recorded as a keep.
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0212]"));
    assert.deepEqual(hits, [], `manual unwrap-or matches in the library:\n${hits.join("\n")}`);
    console.log("library manual-unwrap-or matches (W0212): 0 (the census shapes were rewritten)");
  });

  it("the redundant-widening-cast singles are rewritten (W0211: zero)", () => {
    const hits = run.stderr.split("\n").filter((line) => line.includes("warning[W0211]"));
    assert.deepEqual(hits, [], `redundant widening casts in the library:\n${hits.join("\n")}`);
  });

  it("the keep lists name no stale entry", () => {
    const stale = run.stderr.split("\n").filter((line) => line.includes("stale keep"));
    assert.deepEqual(stale, [], `stale keeps under the library's keep files:\n${stale.join("\n")}`);
  });

  it("the std test drivers lint clean against their own keep file", () => {
    // The drivers are programs, not shipped units: the same style lints
    // walk them where they live (packages/std/tests), their deliberate
    // manual-index loops kept in the package's lint-keeps.toml (the nearest
    // keep file walking up — one keep home per package).
    assert.equal(
      drivers.status,
      0,
      `rho lint packages/std/tests must pass:\n${drivers.stdout}\n${drivers.stderr}`,
    );
    const stale = drivers.stderr.split("\n").filter((line) => line.includes("stale keep"));
    assert.deepEqual(stale, [], `stale keeps in packages/std/lint-keeps.toml:\n${stale.join("\n")}`);
  });
});
