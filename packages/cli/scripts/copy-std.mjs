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
 * preserving the relative layout.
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
// The @rho-libs packages: every package directory under packages/rho-libs
// with at least one .rho unit at its root, copied per package (the module
// set an npm install of that package ships, minus its manifests).
let libs = 0;
try {
  for (const entry of readdirSync(repoLibs, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const libUnits = rhoFiles(join(repoLibs, entry.name)).filter(([dir]) => dir === join(repoLibs, entry.name));
    if (libUnits.length === 0) continue;
    const target = join(libsOutDir, entry.name);
    mkdirSync(target, { recursive: true });
    for (const [, name] of libUnits) copyFileSync(join(repoLibs, entry.name, name), join(target, name));
    libs += 1;
  }
} catch {
  throw new Error(`copy-std: cannot read the @rho-libs packages at ${repoLibs} — run inside the rho workspace`);
}
console.log(`copy-std: ${units.length} std units -> ${outDir}, ${libs} @rho-libs packages -> ${libsOutDir}`);
