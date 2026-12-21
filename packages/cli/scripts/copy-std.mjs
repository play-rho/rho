/**
 * Build step for @play-rho/cli: copy the toolchain's std units beside the
 * compiled dist output, so the shipped package carries the std directory the
 * builtin `std` dependency resolves to (see src/std.ts). The repo's std/
 * directory holds the units at its top level; `std/tests/` and the keep file
 * stay behind — those are repo-side test drivers and the lint gate's keeps,
 * not library units. The copy is the @play-rho/std package's module set and
 * nothing else: the @rho-libs packages are dependencies, resolved from their
 * own package roots (node_modules), never bundled into the CLI's std. A
 * directory module (a `x/` folder holding `mod.rho`) copies as the whole
 * folder, preserving the relative layout.
 */
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
// scripts/ -> packages/cli -> packages -> the repo root, whose std/ holds the units.
const repoStd = fileURLToPath(new URL("../../../std/", import.meta.url));
const outDir = join(pkgDir, "std");

/** Every .rho file under `root`, recursively, as [containing dir, name] pairs. */
function rhoFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "target" || entry.name === "tests") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".rho")) found.push([dir, entry.name]);
    }
  };
  walk(root);
  return found;
}

let units;
try {
  units = rhoFiles(repoStd);
} catch {
  throw new Error(`copy-std: cannot read the std units at ${repoStd} — run inside the rho workspace`);
}
if (units.length === 0) {
  throw new Error(`copy-std: no std units found under ${repoStd}`);
}
mkdirSync(outDir, { recursive: true });
for (const [dir, name] of units) {
  const rel = dir.slice(repoStd.length);
  const target = join(outDir, rel);
  mkdirSync(target, { recursive: true });
  copyFileSync(join(dir, name), join(target, name));
}
console.log(`copy-std: ${units.length} units -> ${outDir}`);
