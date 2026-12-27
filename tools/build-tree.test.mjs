/**
 * The build-tree hygiene pins: the todo-139 acceptance ("a clean build
 * leaves `git status` clean") enforced where it can rot.
 *
 * Three laws, each pinned here because each was observed breaking:
 *
 * 1. The ignore classification. Source-side `.rho.d.ts` declarations are
 *    the bundler plugins' ephemeral dev-loop convenience (the 139f law:
 *    gitignored, never shipped) — the root `.gitignore` must ignore the
 *    pattern for every tree the plugins' declaration passes walk, and must
 *    un-ignore the seven fixture declarations the vite and esbuild plugin
 *    suites pin as tracked content contracts. One esbuild build from an
 *    unpinned working directory once dirtied the checkout with a few
 *    hundred untracked sidecars because the rule was missing; this pin
 *    keeps the rule from quietly disappearing the same way.
 * 2. The fixture contracts. Each tracked fixture declaration reads its own
 *    generator's current output — the vite fixtures carry the
 *    `@play-rho/vite-plugin` attribution (the lazy, promise-shaped flavor),
 *    the esbuild fixtures the `@play-rho/esbuild-plugin` one (ded35a484's
 *    law). A foreign generator's walk over the fixture tree flips the
 *    attribution line first; this pin turns that flip red in the fast
 *    suite, within one run, without waiting for a build gate.
 * 3. The wiring and the cwd law. The root `build` script ends in
 *    tools/build-tree-clean.mjs (the acceptance's exact point — the gate
 *    refuses a build that dirtied the tree, naming files and cures), and
 *    the site's prepare script never chdirs: its vite-plugin probe once
 *    left the process cwd parked in the fixture directory for the rest of
 *    the script, a latent trap for every later relative path.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The seven deliberately tracked fixture declarations, by owning plugin. */
const TRACKED_FIXTURES = {
  vite: [
    "packages/vite-plugin/test/fixture-dev/src/app.rho.d.ts",
    "packages/vite-plugin/test/fixture-shape/lib.rho.d.ts",
    "packages/vite-plugin/test/fixture-simd/app.rho.d.ts",
    "packages/vite-plugin/test/fixture-trap/app.rho.d.ts",
  ],
  esbuild: [
    "packages/esbuild-plugin/test/fixture/lib.rho.d.ts",
    "packages/esbuild-plugin/test/fixture/math.rho.d.ts",
    "packages/esbuild-plugin/test/fixture-externs/math.rho.d.ts",
  ],
};

/** The trees one unpinned bundler walk flooded, spelled as sample paths. */
const FLOOD_SAMPLES = [
  "examples/closures.rho.d.ts",
  "examples/projects/linalg/src/linalg.rho.d.ts",
  "lab/kernels/mandel.rho.d.ts",
  "packages/std/src/atomic.rho.d.ts",
  "packages/rho-libs/collections/src/sort.rho.d.ts",
  "packages/core/alloc/mod.rho.d.ts",
  "demo/electron/programs/fibonacci.rho.d.ts",
  "demo/interop/js-caller/src/geom.rho.d.ts",
  "tools/wasi-app/main.rho.d.ts",
  "tests/examples/arrays.test.rho.d.ts",
  "showcase/logsum/src/main.rho.d.ts",
  "packages/cli/test/fixtures/reporters/x.rho.d.ts",
  "packages/site/test/fixtures/interop-demo/app.rho.d.ts",
];

describe("build-tree hygiene (the 139 acceptance's teeth)", () => {
  it("the root .gitignore ignores the sidecar pattern across the flood trees and un-ignores the tracked fixtures", () => {
    const all = [...FLOOD_SAMPLES, ...TRACKED_FIXTURES.vite, ...TRACKED_FIXTURES.esbuild];
    const run = spawnSync("git", ["-C", ROOT, "check-ignore", "--", ...all], {
      encoding: "utf8",
    });
    // `check-ignore` exits 0 when at least one path is ignored and prints
    // only those; a non-zero status here means nothing was ignored, which
    // is itself the regression for the flood samples.
    const ignored = new Set(
      (run.status === 0 ? run.stdout : "").split("\n").filter((line) => line !== ""),
    );
    for (const sample of FLOOD_SAMPLES) {
      assert.ok(
        ignored.has(sample),
        `the sidecar pattern must be ignored at '${sample}' — the flood trees lost their rule`,
      );
    }
    for (const fixture of [...TRACKED_FIXTURES.vite, ...TRACKED_FIXTURES.esbuild]) {
      assert.ok(
        !ignored.has(fixture),
        `'${fixture}' is a tracked content contract — the negation must keep it out of the ignore set`,
      );
    }
  });

  it("each tracked fixture declaration reads its own generator's attribution", () => {
    for (const fixture of TRACKED_FIXTURES.vite) {
      const first = readFileSync(join(ROOT, fixture), "utf8").split("\n")[0];
      assert.ok(
        first.includes("@play-rho/vite-plugin"),
        `'${fixture}' drifted to a foreign generator: ${first}`,
      );
    }
    for (const fixture of TRACKED_FIXTURES.esbuild) {
      const first = readFileSync(join(ROOT, fixture), "utf8").split("\n")[0];
      assert.ok(
        first.includes("@play-rho/esbuild-plugin"),
        `'${fixture}' drifted to a foreign generator: ${first}`,
      );
    }
  });

  it("the vite fixtures carry the lazy flavor's promise-shaped declarations", () => {
    // The vite plugin's wrappers answer promises (the lazy runtime loads
    // the wasm on the first wrapper), so its declarations say Promise
    // throughout; the esbuild flavor's are synchronous. The shape flip
    // was the other half of the flood's fixture damage.
    for (const fixture of TRACKED_FIXTURES.vite) {
      const text = readFileSync(join(ROOT, fixture), "utf8");
      assert.ok(
        text.includes("Promise<"),
        `'${fixture}' lost the vite flavor's promise-shaped signatures`,
      );
    }
  });

  it("the root build script ends in the tree-clean check", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.ok(
      pkg.scripts.build.endsWith("&& node tools/build-tree-clean.mjs"),
      "the build gate must run the tree-clean check as its last command — the acceptance's exact point (the recursive build itself rides the memory-bounded runner, so the check's position is the pinned shape, not the wrapper's spelling)",
    );
  });

  it("the site prepare script never chdirs", () => {
    const prepare = readFileSync(join(ROOT, "packages", "site", "prepare.mjs"), "utf8");
    assert.ok(
      !prepare.includes("process.chdir"),
      "prepare.mjs chdirs again — the vite-plugin probe once left the cwd parked in the fixture directory for the rest of the script",
    );
  });

  it("the tree-clean check passes on this tree", () => {
    const run = spawnSync(process.execPath, [join(ROOT, "tools", "build-tree-clean.mjs")], {
      encoding: "utf8",
    });
    assert.equal(
      run.status,
      0,
      `the tree-clean check refused this tree:\n${run.stderr || run.stdout}`,
    );
  });
});
