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
 *   package's configured `[package].source` (default `src`), read from the
 *   rho.toml every resolved dependency carries;
 * - `readonly` — whether rho treats the tree as installed material
 *   (registry and workspace origins) or authored source (a file origin).
 *
 * One refusal guards the whole route law: a resolved root without rho.toml
 * is not a rho package — only rho.toml's presence opts a package into rho
 * source consumption — so the resolver refuses the dependency naming the
 * package and the cure (a rho.toml-carrying package, or JS/TS consumption
 * through the package's own exports). A JS-only package — a compiled-only
 * artifact set with glue for JS consumers, or any other `package.json`-only
 * tree — stays outside the rho source graph this way. The one manifest-less
 * shape that resolves is the compiled-only artifact set a PATH dependency
 * links (its doors are the link flow's subject, never a source import): its
 * entry names the package root, and no source scope routes into it.
 *
 * rho never resolves or satisfies semver: the range rides the entry for the
 * publication projection and the diagnostics, nothing else. Installing is
 * the package manager's job; nothing here fetches. Reading the filesystem
 * with `statSync`/`realpathSync` and one manifest's `[package].source` is
 * the whole footprint.
 */

import { readdirSync, realpathSync, statSync } from "node:fs";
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
 * directory, an npm package that is not installed, or a resolved root that
 * carries no rho.toml — only rho.toml opts a package into rho source
 * consumption. The one manifest-less shape that resolves is the
 * compiled-only artifact set a PATH dependency links (no `.rho` under the
 * root, the route's own `.wasm` beside its artifacts): opaque to sources,
 * owned by the link flow. A registry install without rho.toml is a JS-only
 * package and refuses with the cure.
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
  // The entry gate allows one manifest-less shape through: the compiled-only
  // artifact set a path dependency links (see refuseManifestLessRoot). It is
  // opaque to the source graph — no source root to route into — so its
  // resolved entry names the package root and the link flow owns it.
  const compiledOnly = refuseManifestLessRoot(dep.route, `dependency '${dep.route}' path '${dep.path}'`, root, true);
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
    ...(compiledOnly ? { source: ".", sourceRoot: slashed } : sourceRootOf(slashed)),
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
  // A registry route never links binaries: an install without rho.toml is a
  // JS-only package, refused with the cure whatever its shape.
  refuseManifestLessRoot(dep.route, declaredSpelling(dep, packageName), root, false);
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

/**
 * The cure for a declared-but-uninstalled dependency, in the spelling it
 * declared. `rho add <package>` is the one-command cure — it installs
 * through the project's package manager and leaves the declared entry
 * standing (an entry that already declares the same package and range is
 * not a duplicate); the package manager's own install command is the
 * hand-run fallback. rho never fetches either way.
 */
function notInstalledMessage(dep: ParsedDependency, packageName: string): string {
  if (dep.spelling === "npm") {
    return `dependency '${dep.key}' ({ npm = "${dep.version}" }) is not installed — run 'rho add ${dep.key}' to install it, or 'npm install ${dep.key}' by hand (rho never fetches; installing is the package manager's job)`;
  }
  const table =
    dep.key === packageName
      ? `{ version = "${dep.version}" }`
      : `{ package = "${packageName}", version = "${dep.version}" }`;
  return `dependency '${dep.key}' (${table}) is not installed — run 'rho add ${packageName}' to install it, or 'npm install ${packageName}' by hand (rho never fetches; installing is the package manager's job)`;
}

/** How the entry's rho.toml row spells the dependency, as the diagnostics name it. */
function declaredSpelling(dep: ParsedDependency, packageName: string): string {
  if (dep.spelling === "npm") {
    return `dependency '${dep.key}' ({ npm = "${dep.version}" })`;
  }
  const table =
    dep.key === packageName
      ? `{ version = "${dep.version}" }`
      : `{ package = "${packageName}", version = "${dep.version}" }`;
  return `dependency '${dep.key}' (${table})`;
}

/**
 * The dependency route's entry gate. A resolved root without rho.toml is
 * refused: only the presence of rho.toml opts a package into rho source
 * consumption, so a JS-only package — a compiled `rho build --lib` artifact
 * set with glue for JavaScript consumers, or any other `package.json`-only
 * tree — is never a rho source route. The refusal names the dependency in
 * the spelling it declared and states both cures (declare a rho.toml
 * package, or consume it from JS/TS).
 *
 * One manifest-less shape passes: TRUE is returned when the root is the
 * compiled-only package a PATH dependency links — `<route>.wasm` beside its
 * artifacts with no `.rho` source under the root. It enters no source
 * graph: its doors are the link flow's subject, and the resolved entry
 * answers the package root as its (unused) source root. Registry routes
 * never take this branch (`allowCompiledOnly` false) — an install without
 * rho.toml is refused whatever its shape.
 */
function refuseManifestLessRoot(
  route: string,
  dependencySpelling: string,
  root: string,
  allowCompiledOnly: boolean,
): boolean {
  if (exists(pathJoin(root, "rho.toml"))) return false;
  if (allowCompiledOnly && exists(pathJoin(root, `${route}.wasm`)) && !carriesRhoSource(root)) return true;
  throw new ManifestError(
    `${dependencySpelling} resolves to '${root}', which carries no rho.toml — only a package whose root carries rho.toml enters the rho source graph, and a route import into it is refused; give the package a rho.toml (its identity and source root) to consume it from rho source, or consume it from JS/TS through its package.json exports instead of a rho dependency route (the route '${route}' imports rho sources, which the package does not declare)`,
  );
}

/** True when `dir` or anything under it holds a `.rho` file (every entry walked — the same walk the link's binary law reads). */
function carriesRhoSource(dir: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of entries) {
    const full = pathJoin(dir, name);
    if (name.endsWith(".rho")) return true;
    try {
      if (statSync(full).isDirectory() && carriesRhoSource(full)) return true;
    } catch {
      // Unreadable entries contribute nothing.
    }
  }
  return false;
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
 * The source root a resolved rho package's imports answer under. A package
 * carrying rho.toml is a rho package: its configured `[package].source`
 * (default `src`) is the law. The entry gate admits one manifest-less
 * shape — the compiled-only artifact set a path dependency links — and its
 * caller answers the package root directly; no other manifest-less root
 * resolves, so there is no manifest-less fallback here.
 */
function sourceRootOf(root: string): { source: string; sourceRoot: string } {
  const configured = configuredSource(root) ?? "src";
  return { source: configured, sourceRoot: projectSourceRoot(root, configured) };
}

/**
 * The `[package].source` a package's rho.toml configures, or null when the
 * table spells no `source`. A bad configured value is refused with the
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
