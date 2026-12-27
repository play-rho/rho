/** Where the file-walking commands find their inputs: the one recursive
 * `*.rho` search `rho test`, `rho bench` and `rho fmt` share, the std
 * tree's expansion over the @rho-libs workspace, and the per-convention
 * wrappers. The skips and the sorted order are the search's law.
 */

import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { displayPath } from "./shared.js";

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
 * One directory the search could not read: its path and readdir's errno
 * code (`EACCES` on a locked directory, `EPERM` on some hosts and mounts).
 */
export interface UnreadableDir {
  dir: string;
  code: string;
}

/**
 * A `*.rho` search's answer: the files it found, and the directories the
 * walk could not read. A permission-refused directory is NOT silently
 * empty — it may well hold files the search was asked for — so the walk
 * records it and the caller's nothing-found refusal names it: a skip is a
 * named line, never a silent one. Any other readdir failure (an ENOENT
 * race with a directory deleted mid-walk) still counts as empty: the walk
 * can say nothing about what it never saw.
 */
export interface RhoFileWalk {
  files: string[];
  blocked: UnreadableDir[];
}

/**
 * Every file under `root` whose name ends with `suffix`, recursively — the
 * one search `rho test` (for `*.test.rho`), `rho bench` (for
 * `*.bench.rho`) and `rho fmt`/`rho lint` (for `*.rho`) share. The search
 * skips `node_modules`, the build output directories `build`, `dist` and
 * `target`, and hidden entries (a leading dot), and it never follows
 * symlinks, so a cycle cannot loop the walk. Both answers are sorted, so a
 * run reports them in the same order every time.
 */
export function discoverRhoFiles(root: string, suffix: string): RhoFileWalk {
  const found: string[] = [];
  const blocked: UnreadableDir[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        blocked.push({ dir, code });
      }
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
  return { files: found.sort(), blocked };
}

/** Every `*.test.rho` under `root`, recursively — see `discoverRhoFiles`. */
export function discoverTests(root: string): RhoFileWalk {
  return discoverRhoFiles(root, ".test.rho");
}

/** Every `*.bench.rho` under `root`, recursively — the convention `rho bench` searches by. */
export function discoverBenchFiles(root: string): RhoFileWalk {
  return discoverRhoFiles(root, ".bench.rho");
}

/**
 * The nothing-found refusal's clause for a walk's blocked directories:
 * `; unreadable directories skipped: locked (EACCES), other (EPERM)` —
 * each directory displayed the project commands' way (relative to the
 * working directory when shorter), the whole clause sorted and
 * deduplicated for a stable line. Empty when nothing was blocked.
 */
export function blockedNote(blocked: UnreadableDir[]): string {
  if (blocked.length === 0) return "";
  const named = [
    ...new Set(blocked.map((b) => `${displayPath(b.dir)} (${b.code})`)),
  ]
    .sort()
    .join(", ");
  return `; unreadable directories skipped: ${named}`;
}
