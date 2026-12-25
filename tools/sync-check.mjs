#!/usr/bin/env node
/**
 * The materialization drift gate: every tracked rho source package answers
 * `rho sync --check` green. rho.toml is the authored authority and the
 * package.json beside it is a generated cache; the check reads the
 * projection-owned fields only — identity (name, version, description,
 * license), files, dependencies — so the authored npm-surface fields the
 * workspace maintains in the same files (scripts, engines, keywords,
 * repository) are not drift. `exports` sits outside the drift check's
 * reading too, but under a harder file law the metadata and pack gates
 * hold: a pure rho source package authors no JavaScript surface, so its
 * tracked package.json carries no exports table at all (the pack gate's
 * staged-projection legs and the authored-surface merge hold the same
 * law). A red package here means its
 * materialized copy no longer carries rho.toml's answers: rerun
 * `rho sync --force` on it after fixing the manifest (or the copy's owner).
 *
 * The package set is the catalog's, not a hand-kept list: @play-rho/std plus
 * every @rho-libs package, in tools/package-catalog.mjs.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { LIBRARIES } from "./package-catalog.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "packages", "cli", "dist", "cli.js");

const packages = [join(ROOT, "packages", "std")];
for (const lib of LIBRARIES) packages.push(join(ROOT, "packages", "rho-libs", lib.pkg));

if (!existsSync(CLI)) {
  console.error("sync-check: packages/cli/dist/cli.js is missing — run `pnpm build` first");
  process.exit(1);
}

const drifted = [];
for (const dir of packages) {
  const run = spawnSync(process.execPath, [CLI, "sync", "--check", dir], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const label = relative(ROOT, dir);
  if (run.status === 0) {
    console.log(`sync-check: ${label} — in sync`);
  } else {
    drifted.push(label);
    console.error(`sync-check: ${label} — drift (exit ${run.status})`);
    for (const line of `${run.stdout}${run.stderr}`.split("\n")) {
      if (line.trim() !== "") console.error(`  ${line}`);
    }
  }
}

if (drifted.length > 0) {
  console.error(`sync-check: RED — ${drifted.length} package(s) drifted: ${drifted.join(", ")}`);
  console.error("sync-check: the materialized package.json must carry rho.toml's projection on the rho-owned fields; rerun 'rho sync --force <package>' to rewrite it");
  process.exit(1);
}
console.log(`sync-check: GREEN — ${packages.length} rho source packages in sync with their rho.toml projections`);
