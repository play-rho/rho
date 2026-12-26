/** Where the file-walking commands find their inputs: the one recursive
 * `*.rho` search `rho test`, `rho bench` and `rho fmt` share, the std
 * tree's expansion over the @rho-libs workspace, and the per-convention
 * wrappers. The skips and the sorted order are the search's law.
 */

import { readdirSync } from "node:fs";
import { basename, join } from "node:path";

/** Directories a `rho test` / `rho fmt` search never enters. */
const SKIPPED_SEARCH_DIRS = new Set(["node_modules", "build", "dist", "target"]);

/**
 * The directory roots a library-walking command (fmt, lint) covers when the
 * caller names the toolchain's std tree: the std source root itself PLUS
 * every @rho-libs package in the sibling `packages/rho-libs/` workspace —
 * the whole library surface the packages law ships. Any other directory
 * stands for itself: the expansion recognizes a std tree by its name, its
 * units (directly under the directory, or under the `src/` root a
 * carrying rho.toml declares), and that sibling workspace — never by a
 * hardcoded path.
 */
export function expandLibraryRoots(base: string): string[] {
  if (basename(base) !== "std") return [base];
  // The std tree spells the whole library: its own units plus every
  // @rho-libs package's. A tree's units sit either directly under the
  // directory (the vendored-copy layout) or under its source root `src/`
  // (a package carrying its own rho.toml) — whichever answers.
  const unitsRoot = (dir: string): string | null => {
    const src = join(dir, "src");
    const hasUnits = (root: string): boolean => {
      try {
        return readdirSync(root).some((name) => name.endsWith(".rho"));
      } catch {
        return false;
      }
    };
    if (hasUnits(src)) return src;
    return hasUnits(dir) ? dir : null;
  };
  const own = unitsRoot(base);
  if (own === null) return [base];
  const roots: string[] = [own];
  for (const candidate of [join(base, "..", "packages", "rho-libs")]) {
    let entries;
    try {
      entries = readdirSync(candidate, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const pkgRoot = unitsRoot(join(candidate, entry.name));
      if (pkgRoot !== null) roots.push(pkgRoot);
    }
  }
  return roots;
}

/**
 * Every file under `root` whose name ends with `suffix`, recursively — the
 * one search `rho test` (for `*.test.rho`) and `rho fmt` (for `*.rho`) share.
 * The search skips `node_modules`, the build output directories `build`,
 * `dist` and `target`, and hidden entries (a leading dot), and it never
 * follows symlinks, so a cycle cannot loop the walk. The result is sorted, so
 * a run reports its files in the same order every time.
 */
export function discoverRhoFiles(root: string, suffix: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // A directory that cannot be read simply holds nothing to run.
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_SEARCH_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found.sort();
}

/** Every `*.test.rho` under `root`, recursively — see `discoverRhoFiles`. */
export function discoverTests(root: string): string[] {
  return discoverRhoFiles(root, ".test.rho");
}

/** Every `*.bench.rho` under `root`, recursively — the convention `rho bench` searches by. */
export function discoverBenchFiles(root: string): string[] {
  return discoverRhoFiles(root, ".bench.rho");
}
