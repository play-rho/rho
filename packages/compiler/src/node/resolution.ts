/**
 * The node_modules legs of the import law, as code a Node host runs.
 *
 * rho's packaging story leans on npm for distribution and installation:
 * `npm install` puts .rho sources under `node_modules/`, and the hosts that
 * read manifests (the CLI, the language server) map import paths onto those
 * directories with the helpers below. The resolution law they implement:
 *
 * - A lookup starts at the declaring project's directory (or, for a
 *   manifest-less single file, the file's directory) and walks UP through
 *   the ancestors, checking `<ancestor>/node_modules/<name>` at each step —
 *   the nearest node_modules wins, exactly the way Node itself resolves a
 *   bare specifier. A project that installed a package shadows anything a
 *   parent workspace installed.
 * - An npm dependency's rho root is the installed package directory itself:
 *   a rho npm package simply ships its `.rho` files under the package root
 *   (subdirectories give qualified sub-imports), so `import "pkg/mod";`
 *   resolves `node_modules/pkg/mod.rho`. No manifest key declares this;
 *   the files are the declaration.
 * - The toolchain's standard library installs as `@play-rho/std`. Its leg
 *   answers at the installed package directory itself — the units ship at
 *   the package root, the same npm law every rho package follows, so
 *   `import "std/x";` resolves `node_modules/@play-rho/std/x.rho`. (A
 *   package published before the packages law carried the units one level
 *   down under `std/`; that layout still answers, for an older pinned
 *   install.) A project that installed the package compiles against it in
 *   preference to the std the toolchain bundles. An explicit
 *   `[dependencies] std = …` manifest entry still outranks both (that law
 *   lives in the hosts' scope builders).
 *
 * Installing is npm's job; nothing here fetches. The module reads the
 * filesystem with `statSync` only — no package.json parsing, no network,
 * no caching beyond the calls themselves.
 *
 * This is the one Node-only module of @play-rho/compiler. The package's
 * main entry stays free of `node:` imports for the browser bundle; hosts
 * that run in Node import this through the `@play-rho/compiler/node`
 * subpath, and browser hosts simply have no node_modules to walk.
 */

import { readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The installed rho package `name` resolves to, or null when no ancestor of
 * `fromDir` has one: the nearest `node_modules/<name>` directory walking up
 * from `fromDir` (inclusive). Scoped names work — the segments of
 * `@scope/pkg` join into `node_modules/@scope/pkg`. The returned path uses
 * forward slashes (the display-path spelling every scope table matches
 * against).
 */
export function nodeModulesPackageRoot(fromDir: string, name: string): string | null {
  let dir = normalizeDir(fromDir);
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (isDirectory(candidate)) return candidate.split("\\").join("/");
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The installed toolchain std for `fromDir`, or null when `@play-rho/std`
 * is not installed above it: the nearest `node_modules/@play-rho/std`
 * walking up, answering the directory its `std/…` imports route under —
 * the package root, where the units ship (the current npm layout); a
 * package published before the packages law carried them one level down
 * under `std/`, and that layout answers when the root holds no units. With
 * `real`, the path goes through the filesystem first (`realpathSync`), for
 * hosts whose prefix matching needs the resolved spelling.
 */
export function installedStdRoot(fromDir: string, real = false): string | null {
  const pkg = nodeModulesPackageRoot(fromDir, "@play-rho/std");
  if (pkg === null) return null;
  // The current layout: units at the package root. The legacy one: one
  // level down, under std/ — answers only when the root holds no units.
  const root = hasRhoUnit(pkg) ? pkg : `${pkg}/std`;
  if (!isDirectory(root)) return null;
  if (!real) return root;
  try {
    return normalizeDir(realpathSync(root));
  } catch {
    // Keep the unresolved spelling.
    return root;
  }
}

/** True when `dir` directly holds at least one `.rho` unit. */
function hasRhoUnit(dir: string): boolean {
  try {
    return readdirSync(dir).some((name) => name.endsWith(".rho"));
  } catch {
    return false;
  }
}

/** Absolute, forward-slashed, no trailing separator. */
function normalizeDir(dir: string): string {
  const slashed = dir.split("\\").join("/");
  const noTrailing = slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
  return noTrailing;
}

/** True when `path` exists and is a directory (symlinks followed). */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
