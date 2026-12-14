/**
 * Build step for @play-rho/cli: copy the toolchain's std units beside the
 * compiled dist output, so the shipped package carries the std directory the
 * builtin `std` dependency resolves to (see src/std.ts). The repo's std/
 * directory holds the units at its top level; `std/tests/` stays behind —
 * those are repo-side test drivers, not library units.
 */
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
// scripts/ -> packages/cli -> packages -> the repo root, whose std/ holds the units.
const repoStd = fileURLToPath(new URL("../../../std/", import.meta.url));
const outDir = join(pkgDir, "std");

let units;
try {
  units = readdirSync(repoStd, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(".rho"),
  );
} catch {
  throw new Error(`copy-std: cannot read the std units at ${repoStd} — run inside the rho workspace`);
}
if (units.length === 0) {
  throw new Error(`copy-std: no std units found under ${repoStd}`);
}
try {
  statSync(outDir).isDirectory();
} catch {
  mkdirSync(outDir, { recursive: true });
}
for (const unit of units) {
  copyFileSync(join(repoStd, unit.name), join(outDir, unit.name));
}
console.log(`copy-std: ${units.length} units -> ${outDir}`);
