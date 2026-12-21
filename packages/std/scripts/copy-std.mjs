/**
 * Build step for @play-rho/std: copy the toolchain's std units into the
 * package, at the package root — the npm layout law (a rho npm package
 * ships its .rho files under the package root, so `import "std/<unit>";`
 * resolves `node_modules/@play-rho/std/<unit>.rho`; see
 * @play-rho/compiler/node's resolution doc). The repo's std/ directory is
 * the only source of truth; `std/tests/` and the keep file stay behind —
 * those are repo-side test drivers and the lint gate's keeps, not library
 * units. A directory module (a `x/` folder holding `mod.rho`) copies as
 * the whole folder, preserving the relative layout.
 */
import { existsSync, mkdirSync, readdirSync, copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
// scripts/ -> packages/std -> packages -> the repo root, whose std/ holds the units.
const repoStd = fileURLToPath(new URL("../../../std/", import.meta.url));
const outDir = pkgDir;

const stale = join(pkgDir, "std");
try {
  rmSync(stale, { recursive: true });
} catch {
  // Nothing to clean: the pre-package-law layout (units under std/) is absent.
}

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
// The package mirrors the source tree exactly: a top-level entry the source
// no longer holds (a unit the splits moved into a directory module) is
// stale — a file left behind would answer an import beside its replacement
// and make every sibling import ambiguous.
const sourceTop = new Set(readdirSync(repoStd).filter((name) => !name.startsWith(".") && name !== "tests" && name !== "target"));
for (const entry of readdirSync(outDir, { withFileTypes: true })) {
  if (sourceTop.has(entry.name)) continue;
  if (entry.isFile() && entry.name.endsWith(".rho")) {
    rmSync(join(outDir, entry.name));
  } else if (entry.isDirectory() && existsSync(join(outDir, entry.name, "mod.rho"))) {
    rmSync(join(outDir, entry.name), { recursive: true });
  }
}
for (const [dir, name] of units) {
  const rel = dir.slice(repoStd.length);
  const target = join(outDir, rel);
  mkdirSync(target, { recursive: true });
  copyFileSync(join(dir, name), join(target, name));
}
console.log(`copy-std: ${units.length} units -> ${outDir}`);
