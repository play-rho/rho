#!/usr/bin/env node
/**
 * The clean-build law's teeth: "a clean build leaves `git status`
 * clean". The root `build` script runs this check after every package's
 * build has finished, and refuses the build when the tree carries a
 * visible `.rho.d.ts` trace.
 *
 * Why `.rho.d.ts` is the checked pattern: the bundler plugins' declaration
 * passes drop sidecars beside every `.rho` source they walk (the declaration
 * law: source-side `.rho.d.ts` is an ephemeral, gitignored bundler-dev
 * convenience — packages/esbuild-plugin/src/index.ts walks
 * `absWorkingDir ?? process.cwd()`, the vite plugin walks the vite root),
 * and one esbuild build from an unpinned working directory once dirtied
 * the checkout with a few hundred of them, flipping the tracked fixture
 * declarations on the way. After the build, any such trace is either an
 * unignored sidecar the ignore rules lost, or a tracked fixture whose
 * canonical content a foreign generator overwrote — both a real violation:
 *
 *   - an untracked `*.rho.d.ts` file: add the ignore rule (or stop the
 *     writer) — the root `.gitignore` carries the pattern and names the
 *     deliberately tracked fixture declarations;
 *   - a modified tracked fixture (the declarations under
 *     packages/vite-plugin/test/fixture-dev, -shape, -simd and -trap, and
 *     packages/esbuild-plugin/test/fixture and fixture-externs): the
 *     file's own generator's
 *     suite owns it — run that suite to regenerate the canonical content,
 *     `git restore` the file, or commit the regenerated contract when the
 *     generator itself moved (ded35a484's law).
 *
 * Outside a git worktree (an exported tree, a tarball staging) there is no
 * status to read and the check skips with a named line.
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const top = spawnSync("git", ["-C", ROOT, "rev-parse", "--show-toplevel"], {
  encoding: "utf8",
});
if (top.status !== 0) {
  console.log("build-tree-check: not a git worktree; no status to read — skipped");
  process.exit(0);
}

const status = spawnSync(
  "git",
  ["-C", ROOT, "status", "--porcelain", "--untracked-files=all"],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (status.status !== 0) {
  console.error(`build-tree-check: git status failed: ${status.stderr}`);
  process.exit(1);
}

const traces = status.stdout
  .split("\n")
  .filter((line) => line !== "")
  .filter((line) => {
    // `XY path`, `XY "path"`, rename lines spell the path after ` -> `.
    const path = line.includes(" -> ")
      ? line.slice(line.lastIndexOf(" -> ") + 4)
      : line.slice(3);
    return path.replace(/^"|"$/g, "").endsWith(".rho.d.ts");
  });

if (traces.length === 0) {
  console.log("build-tree-check: git status carries no .rho.d.ts trace — clean");
  process.exit(0);
}

console.error(
  [
    "build-tree-check: the build left .rho.d.ts traces in git status — the",
    "139 acceptance (a clean build leaves git status clean) is violated:",
    "",
    ...traces.map((line) => `  ${line}`),
    "",
    "Cures: an untracked sidecar means an ignore rule lost its writer — the",
    "root .gitignore carries the *.rho.d.ts pattern; a modified tracked",
    "fixture declaration is owned by its generator's suite (packages/",
    "vite-plugin or packages/esbuild-plugin tests regenerate it) — restore",
    "or commit the canonical content before building.",
  ].join("\n"),
);
process.exit(1);
