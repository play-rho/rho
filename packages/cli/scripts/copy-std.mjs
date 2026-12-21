/**
 * Build step for @play-rho/cli: copy the toolchain's library packages beside
 * the compiled dist output, so the shipped package carries the directories
 * the builtin dependencies resolve to (see src/std.ts): the std units to
 * `std/` (the builtin `std` dependency's root) and every @rho-libs package's
 * modules to `rho-libs/<pkg>/` (the dependency keyed by the package name its
 * imports spell). The repo's std/ directory holds the units at its top
 * level; `std/tests/` and the keep file stay behind — those are repo-side
 * test drivers and the lint gate's keeps, not library units. A directory
 * module (a `x/` folder holding `mod.rho`) copies as the whole folder,
 * preserving the relative layout — the std tree recursively, and each
 * @rho-libs package's module tree with the same skips (`node_modules` and
 * the manifests are the package's own plumbing, never library units).
 */
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
// scripts/ -> packages/cli -> packages -> the repo root, whose std/ tree and
// rho-libs/ packages hold the library sources.
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const repoStd = join(repoRoot, "std");
const repoLibs = join(repoRoot, "packages", "rho-libs");
const outDir = join(pkgDir, "std");
const libsOutDir = join(pkgDir, "rho-libs");

/** The directory names that are never library units, whichever side. */
const SKIPPED_DIRS = new Set(["target", "tests", "node_modules", "dist"]);

/** Every .rho file under `root`, recursively, as [containing dir, name] pairs. */
function rhoFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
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
// The @rho-libs packages: every package directory under packages/rho-libs
// with at least one .rho unit at its root (a file module or a directory
// module's entry), copied per package with its whole module tree (the module
// set an npm install of that package ships, minus its manifests).
let libs = 0;
try {
  for (const entry of readdirSync(repoLibs, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const pkgRoot = join(repoLibs, entry.name);
    const libUnits = rhoFiles(pkgRoot).filter(([dir]) => dir === pkgRoot);
    if (libUnits.length === 0) continue;
    const target = join(libsOutDir, entry.name);
    mkdirSync(target, { recursive: true });
    for (const [dir, name] of rhoFiles(pkgRoot)) {
      const rel = dir.slice(pkgRoot.length);
      const targetDir = join(target, rel);
      mkdirSync(targetDir, { recursive: true });
      copyFileSync(join(dir, name), join(targetDir, name));
    }
    libs += 1;
  }
} catch {
  throw new Error(`copy-std: cannot read the @rho-libs packages at ${repoLibs} — run inside the rho workspace`);
}
console.log(`copy-std: ${units.length} std units -> ${outDir}, ${libs} @rho-libs packages -> ${libsOutDir}`);
