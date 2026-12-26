/**
 * Manifest-aware dependency scopes for the language server (Node side only —
 * the Node-free analysis in analysis.ts never imports this).
 *
 * When an open document lives inside a rho.toml project that declares a
 * `[dependencies]` table, its imports resolve through the same law the CLI
 * enforces: a dependency maps a name to a bare relative path
 * (`geom = "vendor/geom"`) strictly inside its declaring project, or to the
 * npm spelling (`words = { npm = "^4.0.0" }`) routing into the package npm
 * installed under node_modules; an import whose first path segment names a
 * dependency routes into it, each project's own table routes its own files
 * (a dependency may carry its own rho.toml — transitive dependencies), and
 * containment keeps the path-dependency graph acyclic. Every project in the
 * walk — the root and each dependency — routes its files under its
 * configured source root: the `[package].source` the shared grammar's law
 * reads (the same `normalizePackageSource`/`projectSourceRoot` join the
 * CLI's loader carries), the `src` default otherwise. The scopes feed the
 * compiler's project driver, so go-to-definition, hover and diagnostics
 * cross the dependency boundary exactly as the build sees it.
 *
 * The `[dependencies]` reader is a strict line scanner for that one table's
 * subset of TOML, kept deliberately conservative in one direction only: it
 * never accepts what the CLI would reject. Syntax beyond the subset (dotted
 * sub-tables, arrays, multi-key inline tables, unknown escapes) returns no
 * scopes at all, and a dependency entry that breaks a shape law is dropped —
 * the CLI stays the authority that reports a bad manifest precisely, and
 * the editor merely loses resolution for that dependency.
 * `tools/deps-drift.test.mjs` keeps the two readers honest against each
 * other.
 *
 * Installing is npm's job on both sides: the compiler never fetches, and an
 * npm dependency whose package is not installed is dropped here (the build
 * reports it) rather than guessed at.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isBuildTargetName } from "@play-rho/compiler";
import type { ProjectDependency, ProjectScope } from "@play-rho/compiler";
import { nodeModulesPackageRoot } from "@play-rho/compiler/node";
import { ManifestError, normalizePackageSource, projectSourceRoot } from "@play-rho/resolver";

/** The name a dependency may carry (the leading segment of the imports that reach into it). */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Bare keys, exactly the CLI's TOML subset: letters, digits, `_`, `-`. */
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * The `[dependencies]` table of a rho.toml, as written: name to relative
 * path (a string) or npm range (an `{ npm }` object). Null when the text
 * uses syntax beyond the scanner's subset or breaks TOML itself (a key or
 * table set twice, an unterminated string) — the CLI reports those
 * precisely, so the editor resolving nothing is the safe side. Entries that
 * break a shape law (absolute, `..`, `path:`/`file:` prefix, an inline
 * table without exactly the npm key, a name that is not usable in an
 * import) are dropped here, not failed: the table's remaining dependencies
 * keep resolving.
 */
export function dependenciesFromToml(
  text: string,
): Record<string, string | { npm: string } | { package: string; version: string } | { junk: true }> | null {
  const deps: Record<string, string | { npm: string } | { package: string; version: string } | { junk: true }> = {};
  const tables = new Set<string>([""]);
  let current = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = trimComment(rawLine);
    if (line === "") continue;
    if (line.startsWith("[")) {
      const end = line.indexOf("]");
      if (end === -1) return null;
      const name = line.slice(1, end).trim();
      const rest = line.slice(end + 1).trim();
      // Anything after the header but a comment breaks TOML as the CLI reads it.
      if (rest !== "" && !rest.startsWith("#")) return null;
      // Dotted sub-tables (`[dependencies.geom]`) and quoted keys are beyond
      // the subset; a redefined table breaks TOML.
      if (!BARE_KEY.test(name) || tables.has(name)) return null;
      tables.add(name);
      current = name;
      continue;
    }
    if (current !== "dependencies") continue;
    const eq = line.indexOf("=");
    if (eq === -1) return null;
    const key = line.slice(0, eq).trim();
    if (!BARE_KEY.test(key) || key in deps) return null;
    const value = parseDepValue(line.slice(eq + 1).trim());
    if (value === null) return null;
    deps[key] = value;
  }
  return deps;
}

/** A line with surrounding spaces removed and a full-line comment dropped. */
function trimComment(rawLine: string): string {
  const line = rawLine.trim();
  return line.startsWith("#") ? "" : line;
}

/**
 * One dependency value: a basic or literal string, a single-key inline
 * table, or the route/package grammar's two-key table, then nothing but
 * spaces and an optional comment. The escapes are exactly the CLI subset's
 * (`\"`, `\\`, `\n`, `\r`, `\t`, `\b`, `\f`, `\uXXXX`); anything else —
 * arrays, numbers, booleans, a third pair or non-string values, unknown
 * escapes — is null (the scanner bails; the CLI reports it). A single-key
 * table answers as the npm spelling when the key is `npm`, the shape
 * violation the `{ junk }` marker carries otherwise (the entry is dropped,
 * not fatal); the `package`/`version` pair answers as the route/package
 * spelling.
 */
function parseDepValue(
  rest: string,
): string | { npm: string } | { package: string; version: string } | { junk: true } | null {
  if (rest.startsWith('"') || rest.startsWith("'")) {
    const scanned = scanString(rest);
    if (scanned === null) return null;
    return scanned.tail === "" || scanned.tail.startsWith("#") ? scanned.value : null;
  }
  if (rest.startsWith("{")) {
    // The shapes that scan: `{ key = "string" }` (spaces optional) and the
    // route/package grammar's `{ package = "...", version = "..." }` — two
    // pairs, comma-separated, either order. Anything else (a third pair, a
    // non-string value, an unknown key pair) bails: the CLI reports it.
    const close = rest.lastIndexOf("}");
    if (close === -1) return null;
    const tail = rest.slice(close + 1).trim();
    if (tail !== "" && !tail.startsWith("#")) return null;
    const inner = rest.slice(1, close).trim();
    const pairs: Array<[string, string]> = [];
    let at = inner;
    for (;;) {
      const eq = at.indexOf("=");
      if (eq === -1) return null;
      const key = at.slice(0, eq).trim();
      if (!BARE_KEY.test(key)) return null;
      const stringified = scanString(at.slice(eq + 1).trim());
      if (stringified === null) return null;
      pairs.push([key, stringified.value]);
      if (stringified.tail === "") break;
      if (!stringified.tail.startsWith(",")) return null;
      at = stringified.tail.slice(1).trim();
    }
    if (pairs.length === 1) {
      return pairs[0]![0] === "npm" ? { npm: pairs[0]![1] } : { junk: true };
    }
    if (pairs.length === 2 && pairs.every(([k]) => k === "package" || k === "version")) {
      const pkg = pairs.find(([k]) => k === "package")![1];
      const ver = pairs.find(([k]) => k === "version")![1];
      return { package: pkg, version: ver };
    }
    return { junk: true };
  }
  return null;
}

/**
 * One string at the start of `rest` — basic (`"…"`, the CLI subset's
 * escapes) or literal (`'…'`, raw) — as the value plus the unscanned tail.
 * Anything malformed is null.
 */
function scanString(rest: string): { value: string; tail: string } | null {
  const quote = rest[0];
  if (quote === "'") {
    const end = rest.indexOf("'", 1);
    if (end === -1) return null;
    return { value: rest.slice(1, end), tail: rest.slice(end + 1).trim() };
  }
  if (quote !== '"') return null;
  let value = "";
  let i = 1;
  for (;;) {
    if (i >= rest.length) return null; // unterminated
    const ch = rest[i]!;
    if (ch === '"') {
      i += 1;
      break;
    }
    if (ch === "\\") {
      const esc = rest[i + 1];
      if (esc === undefined) return null;
      if (esc === "u") {
        const hex = rest.slice(i + 2, i + 6);
        if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return null;
        value += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      const known: Record<string, string> = {
        '"': '"',
        "\\": "\\",
        n: "\n",
        r: "\r",
        t: "\t",
        b: "\b",
        f: "\f",
      };
      if (!(esc in known)) return null;
      value += known[esc]!;
      i += 2;
      continue;
    }
    value += ch;
    i += 1;
  }
  return { value, tail: rest.slice(i).trim() };
}

/**
 * The `[package].source` root a manifest spells, as the shared grammar's law
 * reads it: the normalized directory ("src" when the field is absent), or
 * null when the answer is not available to this reader — the `[package]`
 * table uses syntax beyond the subset, the field is not a quoted string, or
 * the spelling breaks the lexical laws (absolute, `..`, empty) the CLI
 * refuses the manifest for. Null is the reader's degradation, never a
 * guess: the caller keeps yesterday's root, and the build reports the
 * manifest precisely.
 *
 * The table walk is the dependency reader's, held to the same subset: bare
 * table headers, bare keys, quoted values, full-line comments — and the
 * same bail rules, so a header beyond the subset anywhere blinds this
 * answer exactly as it blinds the dependency table (the reader's
 * established shape: beyond the subset, degrade to the caller's fallback).
 */
function packageSourceFromToml(text: string): string | null {
  let current = "";
  let source: string | null = null;
  const tables = new Set<string>([""]);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = trimComment(rawLine);
    if (line === "") continue;
    if (line.startsWith("[")) {
      const end = line.indexOf("]");
      if (end === -1) return null;
      const name = line.slice(1, end).trim();
      const rest = line.slice(end + 1).trim();
      if (rest !== "" && !rest.startsWith("#")) return null;
      if (!BARE_KEY.test(name) || tables.has(name)) return null;
      tables.add(name);
      current = name;
      continue;
    }
    if (current !== "package") continue;
    const eq = line.indexOf("=");
    if (eq === -1) return null;
    const key = line.slice(0, eq).trim();
    if (!BARE_KEY.test(key)) return null;
    if (key === "source") {
      if (source !== null) return null; // the field set twice: TOML dup, the CLI errors
      const scanned = scanString(line.slice(eq + 1).trim());
      if (scanned === null) return null;
      if (scanned.tail !== "" && !scanned.tail.startsWith("#")) return null;
      source = scanned.value;
    }
  }
  if (source === null) return "src";
  try {
    return normalizePackageSource("rho.toml", source);
  } catch (err) {
    if (err instanceof ManifestError) return null;
    throw err;
  }
}

/**
 * The source root a manifest's imports answer under, in the editor exactly
 * as in the build: a spelled `[package].source` (or the `src` default)
 * joined onto the package root — the same `projectSourceRoot` join the
 * CLI's scope walk carries. `text` null (the manifest is beyond the
 * reader's subset, or its source answer is unavailable) answers the
 * caller's fallback: the root project keeps its manifest directory, a
 * dependency keeps the src-if-it-exists shape — yesterday's roots, never a
 * guessed spelling.
 */
function sourceRootOf(projectDir: string, text: string | null, beyondSubsetFallback: string): string {
  if (text !== null) {
    const source = packageSourceFromToml(text);
    if (source !== null) return projectSourceRoot(projectDir, source);
  }
  return beyondSubsetFallback;
}

/**
 * The dependency root yesterday's reader answered with, kept for manifests
 * beyond this reader's subset: `src` when the package carries one, the
 * package root otherwise. The build reads such a manifest precisely (the
 * CLI's loader refuses it or routes it exactly); the editor degrades to
 * this shape rather than guessing a root it cannot see.
 */
function dependencyFallbackRoot(packageRoot: string): string {
  const src = join(packageRoot, "src");
  try {
    if (statSync(src).isDirectory()) return src.split("\\").join("/");
  } catch {
    // No src directory: the package root keeps answering.
  }
  return packageRoot;
}

/**
 * Whether one dependency entry (as written) satisfies the shape laws the
 * CLI enforces: a string is a path — relative, no `..`, no
 * `path:`/`file:` prefix; an inline table carries exactly the npm key with
 * a non-empty range, or exactly the package/version pair with non-empty
 * strings. A usable name is every entry's law. The filesystem laws (the
 * path directory exists and is one, the npm package is installed) and
 * self-pointing are the walk's.
 */
function shapeLawViolation(
  name: string,
  value: string | { npm: string } | { package: string; version: string } | { junk: true },
): boolean {
  if (!NAME_PATTERN.test(name)) return true;
  if (typeof value === "string") {
    if (value.length === 0) return true;
    if (value.startsWith("path:") || value.startsWith("file:")) return true;
    if (isAbsolute(value)) return true;
    if (value.split(/[\\/]/).includes("..")) return true;
    return false;
  }
  if ("junk" in value) return true;
  if ("npm" in value) return value.npm.length === 0;
  return value.package.length === 0 || value.version.length === 0;
}

/**
 * The dependency scopes of the project `filePath` lives in, or null when it
 * sits outside any rho.toml project or the manifest uses syntax beyond the
 * reader's subset. The walk mirrors the CLI's: the project first, then each
 * dependency depth-first in manifest order; a dependency that declares its
 * own rho.toml contributes its own scope, so its files route imports against
 * their own table. A dependency root that does not exist or is not a
 * directory is dropped (the build reports it); a visited-set guard turns a
 * containment violation into a stop, not a loop.
 */
export function dependencyScopesFor(filePath: string): ProjectScope[] | null {
  let manifestPath: string | null = null;
  let dir = dirname(filePath);
  for (;;) {
    const candidate = join(dir, "rho.toml");
    let isFile = false;
    try {
      isFile = statSync(candidate).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) {
      manifestPath = candidate;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  if (manifestPath === null) return null;

  let text: string;
  try {
    text = readFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
  const root = dependenciesFromToml(text);
  if (root === null) return null;

  const scopes: ProjectScope[] = [];
  const visiting = new Set<string>();
  const seen = new Set<string>();

  /** One routed dependency: the physical package root the recursion walks
   * and the manifest text it read. */
  interface RoutedDependency {
    packageRoot: string;
    manifestText: string | null;
  }

  const scopeOfTable = (
    projectDir: string,
    manifestText: string | null,
    table: Record<string, string | { npm: string } | { package: string; version: string } | { junk: true }>,
  ): { scope: ProjectScope; routed: RoutedDependency[] } => {
    const dependencies: ProjectDependency[] = [];
    const routed: RoutedDependency[] = [];
    for (const [name, value] of Object.entries(table)) {
      if (shapeLawViolation(name, value)) continue;
      let packageRoot: string;
      if (typeof value === "string") {
        const rootDir = resolve(projectDir, value);
        if (rootDir === projectDir) continue; // a dep pointing at the project itself
        // The route law's entry gate, in the reader's silent subset: only a
        // target carrying rho.toml routes — a manifest-less directory is not
        // a rho package (the compile refuses it with the cure).
        if (!statSync(join(rootDir, "rho.toml"), { throwIfNoEntry: false })?.isFile()) continue;
        packageRoot = rootDir;
      } else {
        // The table spellings: the installed package answers — the npm
        // spelling's package is the route itself, the route/package
        // spelling names the package — or the entry is dropped (the build
        // reports a missing install).
        if (!("npm" in value || "package" in value)) continue;
        const walked = nodeModulesPackageRoot(projectDir, "npm" in value ? name : value.package);
        if (walked === null) continue;
        // The canonical tree: the install's realpath — one directory on
        // disk is one scope, however the node_modules link spelled it, the
        // same answer the resolver's walk gives every other consumer.
        const installed = realpathSync(walked);
        installedTreeRoots.add(installed);
        // Only a rho.toml opts an install into rho source consumption (the
        // same gate the resolver's walk refuses on — the compile reports
        // it): a manifest-less install contributes no route here.
        if (!statSync(join(installed, "rho.toml"), { throwIfNoEntry: false })?.isFile()) continue;
        packageRoot = installed;
      }
      // The dependency's manifest, read once: its `[package].source` routes
      // its imports, its own table is the recursion's. The imports answer
      // under the source root — the shared grammar's law, the same join the
      // CLI's scope walk carries (a spelled root, the `src` default).
      let depText: string | null = null;
      try {
        depText = readFileSync(join(packageRoot, "rho.toml"), "utf8");
      } catch {
        depText = null;
      }
      const root = sourceRootOf(packageRoot, depText, dependencyFallbackRoot(packageRoot))
        .split("\\")
        .join("/");
      dependencies.push({ name, root });
      routed.push({ packageRoot, manifestText: depText });
    }
    // The scope's dir is the source root the project's own files answer
    // under — the same `projectSourceRoot` dir every consumer's walk
    // carries. Beyond the subset (the manifest text unreadable) the
    // manifest directory keeps answering — yesterday's root, never a guess.
    const dir = sourceRootOf(projectDir, manifestText, projectDir)
      .split("\\")
      .join("/");
    return { scope: { dir, dependencies }, routed };
  };

  const visit = (
    projectDir: string,
    manifestText: string | null,
    table: Record<string, string | { npm: string } | { package: string; version: string } | { junk: true }>,
  ): void => {
    if (seen.has(projectDir)) return;
    seen.add(projectDir);
    visiting.add(projectDir);
    const { scope, routed } = scopeOfTable(projectDir, manifestText, table);
    scopes.push(scope);
    for (const dep of routed) {
      if (visiting.has(dep.packageRoot)) continue; // containment violation: skip, never loop
      // Every routed dependency carries rho.toml (the route law's entry
      // gate dropped the manifest-less ones): its own table recurses, the
      // transitive graph the reader answers.
      if (dep.manifestText === null) continue;
      const depTable = dependenciesFromToml(dep.manifestText);
      if (depTable === null) continue;
      visit(dep.packageRoot, dep.manifestText, depTable);
      visiting.delete(dep.packageRoot);
    }
  };

  visit(dir, text, root);
  return scopes;
}

/**
 * The build target the manifest above `filePath` names (`[host] target =
 * "browser"`), or null when no manifest answers, the table is absent, or the
 * spelling is anything the scanner cannot read. The same strict line scanner
 * the dependency walk runs, held to the same law: never accept what the CLI
 * would reject — a value outside the compiler's target vocabulary reads as
 * null here (the CLI reports it precisely), and the analysis selects against
 * the default target, the same default the CLI's build without the table
 * compiles under.
 */
export function manifestTargetFor(filePath: string): string | null {
  let manifestPath: string | null = null;
  let dir = dirname(filePath);
  for (;;) {
    const candidate = join(dir, "rho.toml");
    let isFile = false;
    try {
      isFile = statSync(candidate).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) {
      manifestPath = candidate;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  if (manifestPath === null) return null;
  let text: string;
  try {
    text = readFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
  let current = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = trimComment(rawLine);
    if (line === "") continue;
    if (line.startsWith("[")) {
      const end = line.indexOf("]");
      if (end === -1) return null;
      const name = line.slice(1, end).trim();
      if (!BARE_KEY.test(name)) return null;
      current = name;
      continue;
    }
    if (current !== "host") continue;
    const eq = line.indexOf("=");
    if (eq === -1) return null;
    const key = line.slice(0, eq).trim();
    if (!BARE_KEY.test(key)) return null;
    if (key !== "target") continue;
    const scanned = scanString(line.slice(eq + 1).trim());
    if (scanned === null || (scanned.tail !== "" && !scanned.tail.startsWith("#"))) return null;
    return isBuildTargetName(scanned.value) ? scanned.value : null;
  }
  return null;
}

/**
 * The dependency scopes a file's analysis compiles with: the manifest walk
 * above, verbatim — the rho.toml table is the whole route law, in the
 * editor exactly as in the build (the CLI walks the same graph). A file
 * outside any rho.toml project compiles with no dependencies at all; an
 * analysis resolver that answers std-prefixed misses wraps itself with the
 * undeclared-std cure (`resolverWithStdCure` in @play-rho/cli/embed), the
 * same voice the CLI's commands print.
 */
/** The realpath'd roots the subset reader saw installed material at: the
 * trees a rename must never edit (an npm install is not authored source;
 * a vendored path entry is). Canonical spellings only — the reader
 * realpaths before recording. */
const installedTreeRoots = new Set<string>();

/**
 * The installed tree `filePath` sits under, or null when the file is
 * authored source. The rename law reads this: an installed dependency's
 * units cannot be renamed, a vendored dependency's can.
 */
export function installedTreeFor(filePath: string): string | null {
  const canonical = filePath.split("\\").join("/");
  for (const root of installedTreeRoots) {
    if (canonical === root || canonical.startsWith(`${root}/`)) return root;
  }
  return null;
}

export function projectScopesFor(filePath: string): ProjectScope[] {
  const walked = dependencyScopesFor(filePath);
  if (walked === null) {
    const dir = dirname(filePath).split("\\").join("/");
    return [{ dir, dependencies: [] }];
  }
  return walked;
}
