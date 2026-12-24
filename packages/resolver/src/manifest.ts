/**
 * The authoring manifest's shared grammar: the `[package]` identity keys,
 * the `[package].source` root law and the `[dependencies]` table, as one
 * implementation every consumer imports.
 *
 * rho.toml is the sole authored authority for a rho project or package: the
 * identity (`name`, `version`, description, license), the source root, the
 * executable entry and the dependency table all live here, and the npm
 * `package.json` a publication carries is a projection of this file, never a
 * second place to author any of it. This module holds the grammar both sides
 * of that law read: the CLI's full manifest loader reports these errors to
 * the author, and the resolver reads the same entries off installed
 * dependencies to route their imports.
 *
 * The `[dependencies]` table declares one dependency per import route — the
 * table's key is the leading segment of the imports that reach into the
 * dependency. Three spellings:
 *
 *   geom = "vendor/geom"                              # a local path
 *   words = { version = "^4.0.0" }                    # an npm package (the
 *                                                     # route is the name)
 *   std = { package = "@play-rho/std", version = "^0.1.0" }
 *                                                     # the npm identity is
 *                                                     # spelled out
 *
 * `package` decouples the route from the npm identity, so a user std is
 * `std = { package = "@alice/rho-std", version = "^1.0.0" }` with no alias
 * tricks. `version` is the npm range the author writes, carried verbatim —
 * rho never resolves or satisfies semver; installing is the package
 * manager's job. A route key is a plain name (the npm spelling's scoped
 * keys — `@scope/pkg = { npm = "..." }` — name the package AND the route in
 * one, which is why that spelling stays accepted beside the route/package
 * one); a scoped key with the route/package grammar is refused with the
 * `package =` fix, because a route is an import path segment, never a
 * scoped name.
 *
 * The path spelling's lexical laws (relative, no `..`, strictly inside the
 * declaring project) are checked here; the filesystem laws (the directory
 * exists, the npm package is installed) are the resolver's (`resolve.ts`).
 *
 * Errors are `ManifestError`s whose messages are complete user-facing
 * lines: the caller's display path for rho.toml rides in, so the texts read
 * the same from every consumer.
 */

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseToml } from "./toml.js";

/** Load failed: the message is the full `error: …` line to print. */
export class ManifestError extends Error {}

/** A package name spelling: plain names, or `@scope/name` with both segments non-empty. */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SCOPED_NAME_PATTERN = /^@[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Three numbers with an optional -suffix: the manifest's own version shape. */
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;

/**
 * The import route a dependency key spells: the key as written, except a
 * scoped npm key (`@rho-libs/graphics`) routes under its unscoped suffix
 * (`graphics`) — the key of the npm spelling names the package and the
 * route in one, and the scope is the registry identity, not the route.
 */
export function routeName(depKey: string): string {
  const at = depKey.lastIndexOf("/");
  return depKey.startsWith("@") && at > 0 ? depKey.slice(at + 1) : depKey;
}

export function isValidNpmPackageName(name: string): boolean {
  return NAME_PATTERN.test(name) || SCOPED_NAME_PATTERN.test(name);
}

/** The name of a parsed TOML value's type, as the manifest's type errors print it. */
export function typeName(value: unknown): string {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "integer";
  if (typeof value === "object") return "table";
  return typeof value;
}

/**
 * The `[package].source` root, normalized: forward slashes, no trailing
 * slash, no leading `./` — `"src"`, or `"."` when the sources sit at the
 * package root. The lexical laws: a non-empty relative directory inside the
 * package; absolute paths and `..` climbs are refused with the pointed fix.
 * The filesystem law rides beside it (`validatePackageSourceRoot`, answered
 * at manifest load): the configured root must exist as a directory, so no
 * consumer compiles, packs or publishes a projection whose sources are not
 * there.
 */
export function normalizePackageSource(displayPath: string, raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ManifestError(
      `${displayPath}: '[package] source' must be a quoted relative directory, found ${typeName(raw)}`,
    );
  }
  if (raw.length === 0) {
    throw new ManifestError(
      `${displayPath}: invalid source '' — the source root is a directory inside the package, relative to rho.toml (the default is "src")`,
    );
  }
  if (isAbsolute(raw)) {
    throw new ManifestError(
      `${displayPath}: invalid source '${raw}' — the source root is a directory inside the package, relative to rho.toml`,
    );
  }
  if (raw.split(/[\\/]/).includes("..")) {
    throw new ManifestError(
      `${displayPath}: invalid source '${raw}' — the source root must not climb out of the package with '..'`,
    );
  }
  const slashed = raw.split("\\").join("/");
  const noLead = slashed.startsWith("./") ? slashed.slice(2) : slashed;
  const noTail = noLead.length > 1 && noLead.endsWith("/") ? noLead.slice(0, -1) : noLead;
  return noTail === "" ? "." : noTail;
}

/**
 * The source root's filesystem law, answered at manifest load — the one
 * point every manifest consumer reads through — so a root that names a
 * file, or names nothing, refuses before any command compiles, packs or
 * publishes it: `rho sync` must never materialize a projection whose
 * sources are not there, and the derived entry's own downstream refusal
 * never gets to stand in for the root's. The message names the manifest
 * and the key, the same discipline as the lexical refusals above. The
 * package-root spelling (`"."`) needs no probe: the manifest's own
 * directory exists by construction.
 */
export function validatePackageSourceRoot(displayPath: string, dir: string, source: string): void {
  if (source === ".") return;
  const root = projectSourceRoot(dir, source);
  let isDirectory = false;
  try {
    isDirectory = statSync(root).isDirectory();
  } catch {
    throw new ManifestError(
      `${displayPath}: invalid source '${source}' — the source root does not exist inside the package; '[package] source' names the directory the sources live in, relative to rho.toml`,
    );
  }
  if (!isDirectory) {
    throw new ManifestError(
      `${displayPath}: invalid source '${source}' — the source root names a file; '[package] source' names the directory the sources live in, relative to rho.toml`,
    );
  }
}

/** One parsed `[dependencies]` entry, before any filesystem work. */
export interface ParsedDependency {
  /** The table's key exactly as written (scoped for the npm spelling). */
  key: string;
  /** The import route the key spells (the unscoped suffix of a scoped key). */
  route: string;
  /** `"path"` for the string spelling, `"registry"` for both table spellings. */
  kind: "path" | "registry";
  /** Which spelling declared it, as the diagnostics name it. */
  spelling: "path" | "npm" | "package";
  /** The path exactly as written, for a `"path"` dependency. */
  path?: string;
  /** The absolute root, for a `"path"` dependency, resolved against `dir`. */
  root?: string;
  /** The actual npm package name, for a `"registry"` dependency. */
  packageName?: string;
  /** The author's version range, for a `"registry"` dependency. */
  version?: string;
}

/**
 * The `[dependencies]` table's grammar, as one parse every consumer shares.
 * `displayPath` is the manifest's path as the caller displays it (every
 * error names it); `dir` is the manifest's directory, against which path
 * dependencies resolve.
 *
 * `std = false` (the removal spelling) comes back in `stdDisabled`, apart
 * from the table: it names no dependency, so it never rides `dependencies`.
 */
export function parseDependenciesGrammar(
  displayPath: string,
  dir: string,
  table: Record<string, unknown>,
): { dependencies: ParsedDependency[]; stdDisabled: boolean } {
  const deps: ParsedDependency[] = [];
  let stdDisabled = false;
  for (const key of Object.keys(table)) {
    const value = table[key];
    if (key === "std" && value === false) {
      // The removal spelling. Recorded apart; no dependency entry exists for
      // it, so the dependency walk and every std-routed lookup see nothing.
      stdDisabled = true;
      continue;
    }
    if (key === "std" && value === true) {
      throw new ManifestError(
        `${displayPath}: dependency 'std' must be a quoted relative path, an { npm = "..." } table, or false — 'std = true' spells nothing: drop the entry to keep the builtin std, spell a path to replace it, or spell 'std = false' to remove it`,
      );
    }
    if (!NAME_PATTERN.test(key) && !SCOPED_NAME_PATTERN.test(key)) {
      throw new ManifestError(
        `${displayPath}: invalid dependency name '${key}' — use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped npm package spells '@scope/name'`,
      );
    }
    if (typeof value === "string") {
      if (SCOPED_NAME_PATTERN.test(key)) {
        throw new ManifestError(
          `${displayPath}: dependency '${key}' — a scoped name is an npm package; spell it '${key}' = { npm = "..." }`,
        );
      }
      deps.push(parsePathDependency(displayPath, dir, key, value));
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new ManifestError(
        `${displayPath}: dependency '${key}' must be a quoted relative path or a { package = "...", version = "..." } table, found ${typeName(value)}`,
      );
    }
    deps.push(parseRegistryDependency(displayPath, key, value as Record<string, unknown>));
  }
  return { dependencies: deps, stdDisabled };
}

/** The path spelling: a bare relative path, resolved against the manifest's directory. */
function parsePathDependency(
  displayPath: string,
  dir: string,
  key: string,
  value: string,
): ParsedDependency {
  if (value.length === 0) {
    throw new ManifestError(`${displayPath}: dependency '${key}' has an empty path`);
  }
  if (value.startsWith("path:") || value.startsWith("file:")) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' '${value}' — a quoted string is a bare relative path like "vendor/geom"; an npm dependency is the table spelling, '${key}' = { package = "...", version = "..." }`,
    );
  }
  if (isAbsolute(value)) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' '${value}' must be a relative path, relative to rho.toml`,
    );
  }
  if (value.split(/[\\/]/).includes("..")) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' '${value}' must not climb out of the project with '..'`,
    );
  }
  const root = resolve(dir, value);
  if (root === dir) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' must not point at the project itself`,
    );
  }
  // Relative with no `..` segment and not the project itself: the root is
  // strictly inside the declaring project. That containment is load-bearing
  // — the archive mirrors dependency sources at their project-relative
  // paths, and every dependency edge points strictly down the directory
  // tree as spelled. A symlink target may still lie back up the tree, so
  // acyclicity is not a consequence of the spelling: the dependency walk
  // guards every edge by canonical identity (the `circular dependency`
  // error).
  return { key, route: routeName(key), kind: "path", spelling: "path", path: value, root };
}

/** The table spellings: the route/package grammar, and beside it the npm spelling. */
function parseRegistryDependency(
  displayPath: string,
  key: string,
  value: Record<string, unknown>,
): ParsedDependency {
  const keys = Object.keys(value);
  const isNpmSpelling = keys.includes("npm");
  const isRouteSpelling = keys.includes("package") || keys.includes("version");
  if (isNpmSpelling && isRouteSpelling) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' mixes the two table spellings — an npm range spells '${key}' = { npm = "..." }, a route and its package spell '${key}' = { package = "...", version = "..." }; spell one`,
    );
  }
  if (isNpmSpelling) {
    if (keys.length > 1) {
      throw new ManifestError(
        `${displayPath}: dependency '${key}' accepts only the 'npm' key ({ npm = "..." }), found '${keys.filter((k) => k !== "npm").join("', '")}'`,
      );
    }
    const range = value["npm"];
    if (range === undefined) {
      throw new ManifestError(
        `${displayPath}: dependency '${key}' must spell a range: '${key}' = { npm = "..." }`,
      );
    }
    if (typeof range !== "string" || range.length === 0) {
      throw new ManifestError(
        `${displayPath}: dependency '${key}': 'npm' must be a non-empty quoted version range, found ${typeName(range)}`,
      );
    }
    return {
      key,
      route: routeName(key),
      kind: "registry",
      spelling: "npm",
      packageName: key,
      version: range,
    };
  }
  // The route/package grammar. An empty table names neither spelling, so
  // the refusal shows both.
  if (keys.length === 0) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' must spell a range: '${key}' = { version = "..." } or '${key}' = { npm = "..." }`,
    );
  }
  // The key is the ROUTE — a scoped key would name an npm identity, which
  // is what `package` is for; the fix spells the decoupling the grammar
  // exists for.
  if (SCOPED_NAME_PATTERN.test(key)) {
    const pkg = routeName(key);
    throw new ManifestError(
      `${displayPath}: dependency '${key}' — a scoped name is an npm package identity, not an import route; spell '${pkg} = { package = "${key}", version = "..." }'`,
    );
  }
  for (const k of keys) {
    if (k !== "package" && k !== "version") {
      throw new ManifestError(
        `${displayPath}: dependency '${key}' accepts only the 'package' and 'version' keys ({ package = "...", version = "..." }), found '${k}'`,
      );
    }
  }
  let packageName = key;
  const rawPackage = value["package"];
  if (rawPackage !== undefined) {
    if (typeof rawPackage !== "string" || rawPackage.length === 0) {
      throw new ManifestError(
        `${displayPath}: dependency '${key}': 'package' must be a quoted npm package name, found ${typeName(rawPackage)}`,
      );
    }
    if (!isValidNpmPackageName(rawPackage)) {
      throw new ManifestError(
        `${displayPath}: dependency '${key}': invalid npm package name '${rawPackage}' — use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped package spells '@scope/name'`,
      );
    }
    packageName = rawPackage;
  }
  const rawVersion = value["version"];
  if (rawVersion === undefined) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}' must spell a version range: '${key}' = { version = "..." }${packageName !== key ? ` (the package stays '${packageName}')` : ""}`,
    );
  }
  if (typeof rawVersion !== "string" || rawVersion.length === 0) {
    throw new ManifestError(
      `${displayPath}: dependency '${key}': 'version' must be a non-empty quoted version range, found ${typeName(rawVersion)}`,
    );
  }
  return {
    key,
    route: key,
    kind: "registry",
    spelling: "package",
    packageName,
    version: rawVersion,
  };
}

/** The `[package]` table's identity keys, as the authoring grammar reads them. */
export interface AuthoringPackage {
  /** The package name (explicit, or the project directory's name). */
  name: string;
  /** The package version (explicit, or `0.1.0`). */
  version: string;
  /** The source root, normalized (`"src"`, or `"."` at the package root). */
  source: string;
  /** The entry file, relative to the manifest directory, when spelled. */
  entry?: string;
  description?: string;
  license?: string;
  namespace?: string;
}

/** One authoring manifest, as the shared reader answers it. */
export interface AuthoringManifest {
  /** Absolute directory containing rho.toml. */
  dir: string;
  /** Absolute path to the rho.toml itself. */
  filePath: string;
  pkg: AuthoringPackage;
  /** The `[dependencies]` table, in manifest order. */
  dependencies: ParsedDependency[];
  /** The `[dependencies] std = false` removal spelling, apart from the table. */
  stdDisabled: boolean;
}

/**
 * Read one rho.toml's authoring entries: the `[package]` identity (name,
 * version, source, entry, description, license, namespace — an unknown key
 * there is refused) and the `[dependencies]` table. Tables this reader does
 * not author — `[build]`, `[web]`, `[host]`, and the rest — are not this
 * reader's grammar and pass through unjudged: the tooling that compiles
 * reports them, the resolver routes with what it reads here.
 */
export function loadAuthoringManifest(filePath: string): AuthoringManifest {
  let text: string;
  try {
    text = readManifestText(filePath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ManifestError(`failed to read '${filePath}': ${msg}`);
  }
  const parsed = parseToml(text);
  if (!parsed.ok) {
    const { line, column, message } = parsed.error;
    throw new ManifestError(`${filePath}:${line}:${column}: ${message}`);
  }
  const root = parsed.root as Record<string, unknown>;
  const dir = dirname(filePath);
  const display = filePath;

  const rawPkg = root["package"];
  if (rawPkg === undefined) {
    throw new ManifestError(`${display}: missing '[package]' table`);
  }
  if (typeof rawPkg !== "object" || rawPkg === null || Array.isArray(rawPkg)) {
    throw new ManifestError(`${display}: '[package]' must be a table`);
  }
  const pkgTable = rawPkg as Record<string, unknown>;
  const pkg: AuthoringPackage = {
    name: basename(dir),
    version: "0.1.0",
    source: "src",
  };
  for (const key of Object.keys(pkgTable)) {
    const value = pkgTable[key];
    switch (key) {
      case "name":
      case "version":
      case "entry":
      case "namespace":
      case "description":
      case "license":
        if (typeof value !== "string") {
          throw new ManifestError(
            `${display}: '${key}' must be a quoted string, found ${typeName(value)}`,
          );
        }
        if (key === "name") pkg.name = value;
        else if (key === "version") pkg.version = value;
        else if (key === "entry") pkg.entry = value;
        else if (key === "namespace") pkg.namespace = value;
        else if (key === "description") pkg.description = value;
        else pkg.license = value;
        break;
      case "source":
        pkg.source = normalizePackageSource(display, value);
        validatePackageSourceRoot(display, dir, pkg.source);
        break;
      default:
        throw new ManifestError(
          `${display}: unknown '[package]' key '${key}' — known keys: name, version, source, entry, namespace, description, license`,
        );
    }
  }
  if (!NAME_PATTERN.test(pkg.name) && !SCOPED_NAME_PATTERN.test(pkg.name)) {
    throw new ManifestError(
      `${display}: invalid package name '${pkg.name}' — use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped npm identity spells '@scope/name'`,
    );
  }
  if (!VERSION_PATTERN.test(pkg.version)) {
    throw new ManifestError(
      `${display}: invalid version '${pkg.version}' — use three numbers like '0.1.0' (optional -suffix)`,
    );
  }
  if (pkg.entry !== undefined) {
    validateEntryPath(display, pkg.entry);
  }

  let dependencies: ParsedDependency[] = [];
  let stdDisabled = false;
  const rawDependencies = root["dependencies"];
  if (rawDependencies !== undefined) {
    if (typeof rawDependencies !== "object" || rawDependencies === null || Array.isArray(rawDependencies)) {
      throw new ManifestError(`${display}: '[dependencies]' must be a table`);
    }
    const parsedTable = parseDependenciesGrammar(display, dir, rawDependencies as Record<string, unknown>);
    dependencies = parsedTable.dependencies;
    stdDisabled = parsedTable.stdDisabled;
  }
  return { dir, filePath, pkg, dependencies, stdDisabled };
}

/** The entry's lexical laws: a `.rho` path inside the project, relative to rho.toml. */
export function validateEntryPath(displayPath: string, entry: string): void {
  if (isAbsolute(entry) || entry.split(/[\\/]/).includes("..") || !entry.endsWith(".rho")) {
    throw new ManifestError(
      `${displayPath}: invalid entry '${entry}' — the entry is a .rho path inside the project, relative to rho.toml`,
    );
  }
}

/** The entry file's manifest-relative default: `<source>/main.rho`. */
export function defaultEntry(source: string): string {
  return source === "." ? "main.rho" : `${source}/main.rho`;
}

/** The absolute source root of a project: the manifest directory plus the configured source. */
export function projectSourceRoot(dir: string, source: string): string {
  return source === "." ? dir : join(dir, source);
}

function readManifestText(filePath: string): string {
  return readFileSync(filePath, "utf8");
}
