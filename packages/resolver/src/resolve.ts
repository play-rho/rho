/**
 * The route resolver: one dependency entry of rho.toml, resolved to the
 * physical package or directory its imports route into.
 *
 * For a registry dependency the resolver locates the installed package by
 * its ACTUAL name (`package`, defaulting to the route) through the
 * declaring project's Node tree — the nearest `node_modules/<name>` walking
 * up from the declaring directory, hoisted or nested, exactly the way Node
 * resolves a bare specifier. A custom route therefore needs no npm alias:
 * `std = { package = "@alice/rho-std", version = "^1.0.0" }` finds
 * `node_modules/@alice/rho-std` whether a workspace hoisted it beside the
 * project or the declaring package carries it nested. A path dependency
 * resolves in place; it need not be installed by npm.
 *
 * The answer carries everything a consumer needs, read once so no host
 * re-invents discovery:
 * - `root` — the package directory as the install laid it out (forward
 *   slashes), the spelling a host displays;
 * - `canonicalRoot` — the same directory through the filesystem
 *   (`realpathSync`), the identity prefix matching compares against;
 * - `origin` — where the bits physically came from: `"file"` (a path
 *   dependency, authored in place), `"workspace"` (the installed directory
 *   is a link into an authored tree — an npm/pnpm workspace package), or
 *   `"registry"` (an extracted install, inside node_modules — npm's
 *   extracted tarballs and pnpm's store links alike);
 * - `sourceRoot` — the directory the route's imports resolve under: the
 *   package's configured `[package].source` (default `src`) when it carries
 *   rho.toml, the package root itself when it does not (a plain source
 *   directory, the npm layout whose files are their own declaration);
 * - `readonly` — whether rho treats the tree as installed material
 *   (registry and workspace origins) or authored source (a file origin).
 *
 * rho never resolves or satisfies semver: the range rides the entry for the
 * publication projection and the diagnostics, nothing else. Installing is
 * the package manager's job; nothing here fetches. Reading the filesystem
 * with `statSync`/`realpathSync` and one manifest's `[package].source` is
 * the whole footprint.
 */

import { realpathSync, statSync } from "node:fs";
import { dirname, join as pathJoin } from "node:path";
import { ManifestError, normalizePackageSource, projectSourceRoot, type ParsedDependency } from "./manifest.js";
import { packageTableField } from "./pkgtable.js";

/** Where a resolved dependency's bits physically live. */
export type DependencyOrigin = "registry" | "workspace" | "file";

/** One dependency entry, resolved to its physical package or directory. */
export interface ResolvedDependency {
  /** The import route the entry's key spelled. */
  route: string;
  /** The table's key exactly as written. */
  key: string;
  /** The actual npm package name ("" for a path dependency). */
  packageName: string;
  /** The author's version range, for a registry dependency. */
  version?: string;
  /** The path exactly as written, for a path dependency. */
  path?: string;
  /** Where the bits physically came from. */
  origin: DependencyOrigin;
  /** The package root as the install laid it out (forward slashes). */
  root: string;
  /** The package root through the filesystem (realpath). */
  canonicalRoot: string;
  /** The configured source directory as written (`"src"`, or `"."` at the root). */
  source: string;
  /** The directory the route's imports resolve under: `root` plus `source`. */
  sourceRoot: string;
  /** True when the tree is installed material (registry or workspace origin). */
  readonly: boolean;
}

/**
 * Resolve one dependency entry of a project whose manifest directory is
 * `fromDir`. Throws `ManifestError` with the complete user-facing line when
 * the entry cannot resolve: a path target that is missing or not a
 * directory, an npm package that is not installed.
 */
export function resolveDependency(fromDir: string, dep: ParsedDependency): ResolvedDependency {
  if (dep.kind === "path") {
    return resolvePathDependency(dep);
  }
  return resolveRegistryDependency(fromDir, dep);
}

/** A path dependency: the declared root, checked to exist and be a directory. */
function resolvePathDependency(dep: ParsedDependency): ResolvedDependency {
  const root = dep.root!;
  let stats;
  try {
    stats = statSync(root);
  } catch {
    throw new ManifestError(
      `dependency '${dep.route}' path '${dep.path}' does not exist`,
    );
  }
  if (!stats.isDirectory()) {
    throw new ManifestError(
      `dependency '${dep.route}' path '${dep.path}' is not a directory`,
    );
  }
  const slashed = root.split("\\").join("/");
  const canonical = canonicalOf(slashed);
  return {
    route: dep.route,
    key: dep.key,
    packageName: "",
    ...(dep.version !== undefined ? { version: dep.version } : {}),
    ...(dep.path !== undefined ? { path: dep.path } : {}),
    origin: "file",
    root: slashed,
    canonicalRoot: canonical,
    ...sourceRootOf(slashed),
    readonly: false,
  };
}

/**
 * A registry dependency: the installed package for the ACTUAL name, found
 * through the declaring project's Node tree (the nearest
 * `node_modules/<name>` walking up from `fromDir`, hoisted or nested).
 */
function resolveRegistryDependency(fromDir: string, dep: ParsedDependency): ResolvedDependency {
  const packageName = dep.packageName ?? dep.key;
  const root = nodeModulesPackageRoot(fromDir, packageName);
  if (root === null) {
    throw new ManifestError(notInstalledMessage(dep, packageName));
  }
  const canonical = canonicalOf(root);
  return {
    route: dep.route,
    key: dep.key,
    packageName,
    ...(dep.version !== undefined ? { version: dep.version } : {}),
    origin: originOf(root, canonical),
    root,
    canonicalRoot: canonical,
    // The source root hangs off `root` — the spelling the consuming host
    // passes to the compiler, so the candidate paths it builds resolve
    // against the same tree — while `canonicalRoot` stays the identity the
    // origin law compares against.
    ...sourceRootOf(root),
    readonly: true,
  };
}

/** The cure for a declared-but-uninstalled dependency, in the spelling it declared. */
function notInstalledMessage(dep: ParsedDependency, packageName: string): string {
  if (dep.spelling === "npm") {
    return `dependency '${dep.key}' ({ npm = "${dep.version}" }) is not installed — run 'npm install ${dep.key}' (rho never fetches; installing is npm's job)`;
  }
  const table =
    dep.key === packageName
      ? `{ version = "${dep.version}" }`
      : `{ package = "${packageName}", version = "${dep.version}" }`;
  return `dependency '${dep.key}' (${table}) is not installed — run 'npm install ${packageName}' (rho never fetches; installing is npm's job)`;
}

/**
 * The nearest `node_modules/<name>` walking up from `fromDir` (inclusive) —
 * the resolution law Node itself uses, so a project shadows anything a
 * parent workspace installed and a nested install shadows a hoisted one.
 */
export function nodeModulesPackageRoot(fromDir: string, name: string): string | null {
  let dir = normalizeDir(fromDir);
  for (;;) {
    const candidate = pathJoin(dir, "node_modules", ...name.split("/"));
    if (isDirectory(candidate)) return candidate.split("\\").join("/");
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Physical origin of an installed package: a symlink whose target leaves
 * the node_modules tree points at authored source — a workspace package;
 * everything else (an extracted tarball, a store link into
 * `node_modules/.pnpm`) is registry material.
 */
function originOf(root: string, canonical: string): "registry" | "workspace" {
  if (canonical === root) return "registry";
  return canonical.includes("/node_modules/") ? "registry" : "workspace";
}

/**
 * The source root a resolved package's imports answer under. A package
 * carrying rho.toml is a rho package: its configured `[package].source`
 * (default `src`) is the law. A directory without rho.toml is a plain
 * source tree — the files are their own declaration, and its root is the
 * source root. The configured value is read once and carried as the
 * resolved `source`/`sourceRoot` fields.
 */
function sourceRootOf(root: string): { source: string; sourceRoot: string } {
  if (!exists(pathJoin(root, "rho.toml"))) {
    return { source: ".", sourceRoot: root };
  }
  const configured = configuredSource(root) ?? "src";
  return { source: configured, sourceRoot: projectSourceRoot(root, configured) };
}

/**
 * The `[package].source` a package's rho.toml configures, or null when the
 * directory carries no rho.toml. A bad configured value is refused with the
 * same pointed law the authoring manifest enforces.
 */
function configuredSource(pkgRoot: string): string | null {
  const raw = packageTableField(pkgRoot, "source");
  if (raw === null) return null;
  return normalizePackageSource(`${pkgRoot}/rho.toml`, raw);
}

/** Absolute, forward-slashed, no trailing separator. */
function normalizeDir(dir: string): string {
  const slashed = dir.split("\\").join("/");
  const noTrailing = slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
  return noTrailing;
}

/** The filesystem-canonical spelling of an absolute path, when it resolves. */
function canonicalOf(path: string): string {
  try {
    return normalizeDir(realpathSync(path));
  } catch {
    // Keep the unresolved spelling.
    return path;
  }
}

/** True when `path` exists and is a directory (symlinks followed). */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** True when `path` exists at all (symlinks followed). */
function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}
