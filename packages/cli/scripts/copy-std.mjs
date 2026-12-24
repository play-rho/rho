/**
 * Build step for @play-rho/cli: copy the toolchain's library packages beside
 * the compiled dist output, so the shipped package carries the directories
 * the builtin dependencies resolve to (see src/std.ts): the std units to
 * `std/` (the builtin `std` dependency's root) and every @rho-libs package's
 * modules to `rho-libs/<pkg>/` (the dependency keyed by the name its imports
 * spell). The sources are the packages' own source roots —
 * `packages/std/src/` and `packages/rho-libs/<pkg>/src/`, the trees the
 * packages' rho.toml manifests declare. A directory module (a `x/` folder
 * holding `mod.rho`) copies as the whole folder, preserving the relative
 * layout.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
// scripts/ -> packages/cli -> packages: the std package and the rho-libs
// workspace whose source roots hold the library sources.
const packagesDir = dirname(pkgDir);
const stdSrc = join(packagesDir, "std", "src");
const libsDir = join(packagesDir, "rho-libs");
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
  units = rhoFiles(stdSrc);
} catch {
  throw new Error(`copy-std: cannot read the std units at ${stdSrc} — run inside the rho workspace`);
}
if (units.length === 0) {
  throw new Error(`copy-std: no std units found under ${stdSrc}`);
}
mkdirSync(outDir, { recursive: true });
// The bundle mirrors the source tree exactly: a top-level entry the source
// no longer holds is stale — a flat file left behind answers an import
// beside its directory-module replacement and makes every sibling import
// ambiguous.
const sourceTop = new Set(readdirSync(stdSrc).filter((name) => !name.startsWith(".") && !SKIPPED_DIRS.has(name)));
for (const entry of readdirSync(outDir, { withFileTypes: true })) {
  if (sourceTop.has(entry.name)) continue;
  if (entry.isFile() && entry.name.endsWith(".rho")) {
    rmSync(join(outDir, entry.name));
  } else if (entry.isDirectory() && existsSync(join(outDir, entry.name, "mod.rho"))) {
    rmSync(join(outDir, entry.name), { recursive: true });
  }
}
for (const [dir, name] of units) {
  const rel = dir.slice(stdSrc.length);
  const target = join(outDir, rel);
  mkdirSync(target, { recursive: true });
  copyFileSync(join(dir, name), join(target, name));
}
// The @rho-libs packages: every package directory under packages/rho-libs
// whose source root (`src/`) holds at least one module in either shape — a
// `.rho` file directly under the root or a directory module (an `x/` folder
// with `mod.rho`) — copied per package with its whole module tree (the
// module set an npm install of that package ships).
let libs = 0;
try {
  for (const entry of readdirSync(libsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const pkgRoot = join(libsDir, entry.name);
    const srcRoot = join(pkgRoot, "src");
    if (!existsSync(srcRoot)) continue;
    const atRoot = readdirSync(srcRoot, { withFileTypes: true });
    const libUnits = atRoot.filter(
      (e) =>
        (e.isFile() && e.name.endsWith(".rho")) ||
        (e.isDirectory() && existsSync(join(srcRoot, e.name, "mod.rho"))),
    );
    if (libUnits.length === 0) continue;
    const target = join(libsOutDir, entry.name);
    mkdirSync(target, { recursive: true });
    // The package's bundle mirrors its source root exactly: a top-level
    // entry the source root no longer holds is stale (a flat file beside
    // its directory-module replacement makes sibling imports ambiguous).
    const sourceRootTop = new Set(readdirSync(srcRoot).filter((name) => !name.startsWith(".") && !SKIPPED_DIRS.has(name)));
    for (const item of readdirSync(target, { withFileTypes: true })) {
      if (sourceRootTop.has(item.name)) continue;
      const stale = join(target, item.name);
      if (item.isFile() && item.name.endsWith(".rho")) {
        rmSync(stale);
      } else if (item.isDirectory() && existsSync(join(stale, "mod.rho"))) {
        rmSync(stale, { recursive: true });
      }
    }
    for (const [dir, name] of rhoFiles(srcRoot)) {
      const rel = dir.slice(srcRoot.length);
      const targetDir = join(target, rel);
      mkdirSync(targetDir, { recursive: true });
      copyFileSync(join(dir, name), join(targetDir, name));
    }
    libs += 1;
  }
} catch {
  throw new Error(`copy-std: cannot read the @rho-libs packages at ${libsDir} — run inside the rho workspace`);
}
console.log(`copy-std: ${units.length} std units -> ${outDir}, ${libs} @rho-libs packages -> ${libsOutDir}`);
