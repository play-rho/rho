/**
 * Manifest-aware dependency scopes for the language server (Node side only —
 * the Node-free analysis in analysis.ts never imports this).
 *
 * When an open document lives inside a rho.toml project that declares a
 * `[dependencies]` table, its imports resolve through the same law the CLI
 * enforces: a dependency maps a name to a bare relative path
 * (`geom = "vendor/geom"`) strictly inside its declaring project, an import
 * whose first path segment names a dependency routes into it, each project's
 * own table routes its own files (a dependency may carry its own rho.toml —
 * transitive path dependencies), and containment keeps the graph acyclic.
 * The scopes feed the compiler's project driver, so go-to-definition, hover
 * and diagnostics cross the dependency boundary exactly as the build sees it.
 *
 * The `[dependencies]` reader is a strict line scanner for that one table's
 * subset of TOML, kept deliberately conservative in one direction only: it
 * never accepts what the CLI would reject. Syntax beyond the subset (dotted
 * sub-tables, arrays, inline tables, unknown escapes) returns no scopes at
 * all, and a dependency entry that breaks a shape law is dropped — the CLI
 * stays the authority that reports a bad manifest precisely, and the editor
 * merely loses resolution for that dependency. `tools/deps-drift.test.mjs`
 * keeps the two readers honest against each other.
 *
 * There is no registry, no git resolution and no lockfile: path dependencies
 * only, everywhere.
 */

import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { builtinStdDependency, withBuiltinStd } from "@play-rho/cli/std";
import type { ProjectDependency, ProjectScope } from "@play-rho/compiler";

/** The name a dependency may carry (the leading segment of the imports that reach into it). */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Bare keys, exactly the CLI's TOML subset: letters, digits, `_`, `-`. */
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * The `[dependencies]` table of a rho.toml, as written: name to relative
 * path. Null when the text uses syntax beyond the scanner's subset or breaks
 * TOML itself (a key or table set twice, an unterminated string) — the CLI
 * reports those precisely, so the editor resolving nothing is the safe side.
 * Entries that break a shape law (absolute, `..`, `path:`/`file:` prefix, a
 * name that is not usable in an import) are dropped here, not failed: the
 * table's remaining dependencies keep resolving.
 */
export function dependenciesFromToml(text: string): Record<string, string> | null {
  const deps: Record<string, string> = {};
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
 * One dependency value: a basic or literal string, then nothing but spaces
 * and an optional comment. The escapes are exactly the CLI subset's
 * (`\"`, `\\`, `\n`, `\r`, `\t`, `\b`, `\f`, `\uXXXX`); anything else —
 * arrays, inline tables, numbers, booleans, unknown escapes — is null.
 */
function parseDepValue(rest: string): string | null {
  if (rest.startsWith('"')) {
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
    const tail = rest.slice(i).trim();
    return tail === "" || tail.startsWith("#") ? value : null;
  }
  if (rest.startsWith("'")) {
    const end = rest.indexOf("'", 1);
    if (end === -1) return null;
    const tail = rest.slice(end + 1).trim();
    return tail === "" || tail.startsWith("#") ? rest.slice(1, end) : null;
  }
  return null;
}

/**
 * Whether one dependency entry (as written) satisfies the shape laws the
 * CLI enforces: relative, no `..`, no `path:`/`file:` prefix, a usable name.
 * The filesystem laws (the directory exists and is one) and self-pointing
 * are the walk's.
 */
function shapeLawViolation(name: string, path: string): boolean {
  if (!NAME_PATTERN.test(name)) return true;
  if (path.length === 0) return true;
  if (path.startsWith("path:") || path.startsWith("file:")) return true;
  if (isAbsolute(path)) return true;
  if (path.split(/[\\/]/).includes("..")) return true;
  return false;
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

  const scopeOfTable = (projectDir: string, table: Record<string, string>): ProjectScope => {
    const dependencies: ProjectDependency[] = [];
    for (const [name, path] of Object.entries(table)) {
      if (shapeLawViolation(name, path)) continue;
      const rootDir = resolve(projectDir, path);
      if (rootDir === projectDir) continue; // a dep pointing at the project itself
      dependencies.push({ name, root: rootDir.split("\\").join("/") });
    }
    return { dir: projectDir.split("\\").join("/"), dependencies };
  };

  const visit = (projectDir: string, table: Record<string, string>): void => {
    if (seen.has(projectDir)) return;
    seen.add(projectDir);
    visiting.add(projectDir);
    const scope = scopeOfTable(projectDir, table);
    scopes.push(scope);
    for (const dep of scope.dependencies) {
      if (visiting.has(dep.root)) continue; // containment violation: skip, never loop
      const depManifestPath = join(dep.root, "rho.toml");
      let hasManifest = false;
      try {
        hasManifest = statSync(depManifestPath).isFile();
      } catch {
        hasManifest = false;
      }
      if (hasManifest) {
        let depText: string;
        try {
          depText = readFileSync(depManifestPath, "utf8");
        } catch {
          continue;
        }
        const depTable = dependenciesFromToml(depText);
        if (depTable === null) continue;
        visit(dep.root, depTable);
      } else if (!seen.has(dep.root)) {
        seen.add(dep.root);
        scopes.push({ dir: dep.root, dependencies: [] });
      }
      visiting.delete(dep.root);
    }
  };

  visit(dir, root);
  return scopes;
}

/**
 * The dependency scopes a file's analysis compiles with: the manifest walk
 * above with the builtin `std` dependency riding the root scope's table, so
 * `import "std/json";` resolves in the editor exactly as the build resolves
 * it — the CLI registers the same builtin dependency (see
 * `@play-rho/cli/std`). A file outside any rho.toml project still gets the
 * builtin alone: the CLI's single-file commands run with it too. When the
 * CLI package ships no std directory, no builtin is added and std imports
 * resolve (or fail) like any other relative import.
 */
export function projectScopesFor(filePath: string): ProjectScope[] {
  const walked = dependencyScopesFor(filePath);
  if (walked === null) {
    const dir = dirname(filePath).split("\\").join("/");
    const dep = builtinStdDependency();
    return [{ dir, dependencies: dep === null ? [] : [dep] }];
  }
  return withBuiltinStd(walked);
}
