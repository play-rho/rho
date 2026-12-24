/**
 * The npm publication projection: rho.toml's authoring entries, projected
 * one-way onto the `package.json` a publication carries.
 *
 * The direction is the law: rho.toml is the authored authority — identity,
 * version, description, license and the dependency table — and
 * `package.json` is generated from it at pack time into the staging
 * directory. npm and pnpm read the generated artifact; rho's compiler,
 * resolver and tools never read it back to decide identity, routes or
 * dependencies, and an on-disk copy materialized for a local package
 * manager (`rho sync`) is a generated cache that cannot change what a pack
 * emits.
 *
 * The projection spells:
 * - identity: `name`, `version`, `description` (the manifest's, or a
 *   generated line naming the package), `license` (the manifest's, or npm's
 *   `UNLICENSED` — the toolchain never invents a legal grant);
 * - `dependencies` keyed by the ACTUAL npm package names with the author's
 *   ranges, carried verbatim — rho never resolves or satisfies semver. A
 *   path dependency ships inside the package and rides as `file:<path>`;
 *   a target outside the package root refuses here as it does at the
 *   manifest;
 * - `files` carrying rho.toml, the configured source tree, the vendored
 *   path targets, README and LICENSE when they exist;
 * - no `exports` entry reaching a `.rho` file and no toolchain marker: a
 *   pure rho package serves rho imports through its files and rho.toml, not
 *   through a JavaScript surface.
 *
 * One real package has one canonical identity: when several routes map to
 * one package, their ranges must agree or the projection refuses naming the
 * routes, the package and the disagreeing ranges.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { packageTableField } from "./pkgtable.js";
import { isAbsolute, join } from "node:path";
import { ManifestError, type ParsedDependency } from "./manifest.js";

/** The projection's dependencies table: actual npm package name -> range or `file:` path. */
export type ProjectedDependencies = Record<string, string>;

/** One projection, as `rho pack` stages it and `rho sync` materializes it. */
export interface PublicationProjection {
  /** The exact document bytes: JSON, two-space indent, trailing newline. */
  json: string;
  /** The parsed fields, for tools that report on them. */
  fields: {
    name: string;
    version: string;
    description: string;
    license: string;
    files: string[];
    dependencies: ProjectedDependencies;
  };
}

/**
 * Build the projection for one authoring manifest's package table and
 * dependency list. `manifestDir` is the package root the paths hang off;
 * `source` is the configured source root as written (`"src"`, or `"."` at
 * the package root).
 */
export function publicationProjection(
  input: {
    name: string;
    version: string;
    description?: string;
    license?: string;
    source: string;
    manifestDir: string;
    dependencies: ParsedDependency[];
  },
): PublicationProjection {
  const fields = {
    name: input.name,
    version: input.version,
    description: input.description ?? `rho package ${input.name}`,
    license: input.license ?? "UNLICENSED",
    files: filesList(input.manifestDir, input.source, input.dependencies),
    dependencies: dependenciesTable(input.manifestDir, input.dependencies),
  };
  const doc: Record<string, unknown> = {
    name: fields.name,
    version: fields.version,
    description: fields.description,
    license: fields.license,
    files: fields.files,
  };
  if (Object.keys(fields.dependencies).length > 0) {
    doc["dependencies"] = fields.dependencies;
  }
  return { json: JSON.stringify(doc, null, 2) + "\n", fields };
}

/**
 * The files list: rho.toml, the source tree, the vendored path targets,
 * README and LICENSE when they exist. npm itself always includes the
 * manifest, README and LICENSE — the list states them anyway, so the
 * package's own document says what it ships.
 */
function filesList(manifestDir: string, source: string, deps: ParsedDependency[]): string[] {
  const files: string[] = ["rho.toml"];
  if (source === ".") {
    // The sources sit at the package root: list the top-level entries that
    // carry rho sources, not the root itself — `files: ["."]` would sweep
    // the build's target tree and the materialized manifest into the
    // tarball.
    files.push(...topLevelSourceEntries(manifestDir));
  } else {
    files.push(source);
  }
  const seen = new Set(files);
  for (const dep of deps) {
    if (dep.kind !== "path" || dep.path === undefined) continue;
    if (!seen.has(dep.path)) {
      seen.add(dep.path);
      files.push(dep.path);
    }
  }
  for (const candidate of ["README.md", "LICENSE"]) {
    if (!seen.has(candidate) && existsSync(join(manifestDir, candidate))) {
      seen.add(candidate);
      files.push(candidate);
    }
  }
  return files;
}

/** The top-level entries of `dir` that carry at least one `.rho` file, sorted. */
function topLevelSourceEntries(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries.sort()) {
    if (name === "node_modules" || name === "target" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (name.endsWith(".rho")) {
      out.push(name);
      continue;
    }
    try {
      if (!statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    if (carriesRhoSource(full)) out.push(name);
  }
  return out;
}

/** True when `dir` or anything under it holds a `.rho` file. */
function carriesRhoSource(dir: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "target" || name.startsWith(".")) continue;
    const full = join(dir, name);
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
 * The dependencies table: one entry per actual npm package name. Registry
 * dependencies carry the author's range verbatim; a path dependency rides
 * as `file:<path>` — it ships inside the package, so a consuming install
 * resolves it in place. Several routes mapping to one package need their
 * ranges to agree; one package reached through two different path targets
 * is the same identity conflict in file form.
 */
function dependenciesTable(manifestDir: string, deps: ParsedDependency[]): ProjectedDependencies {
  const table: ProjectedDependencies = {};
  const byName = new Map<string, { range: string; routes: string[] }>();
  for (const dep of deps) {
    if (dep.kind === "path") {
      refuseEscapingTarget(manifestDir, dep);
      const identity = pathDependencyIdentity(manifestDir, dep);
      const range = `file:${dep.path}`;
      recordDependency(byName, identity, range, dep.route);
      continue;
    }
    const name = dep.packageName ?? dep.key;
    recordDependency(byName, name, dep.version!, dep.route);
  }
  for (const [name, entry] of [...byName.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    table[name] = entry.range;
  }
  return table;
}

/** One identity, one range: a second route naming the same identity must agree. */
function recordDependency(
  byName: Map<string, { range: string; routes: string[] }>,
  name: string,
  range: string,
  route: string,
): void {
  const earlier = byName.get(name);
  if (earlier === undefined) {
    byName.set(name, { range, routes: [route] });
    return;
  }
  if (earlier.range !== range) {
    throw new ManifestError(
      `cannot publish: routes '${earlier.routes.join("', '")}' and '${route}' all map to the package '${name}' with different ranges ('${earlier.range}' and '${range}') — one package has one identity; give the routes the same range, or map them to different packages with 'package = ...'`,
    );
  }
  earlier.routes.push(route);
}

/**
 * A path dependency ships inside the package: a target outside the package
 * root cannot ride a tarball, so the projection refuses it here as the
 * manifest's lexical laws do at parse time.
 */
function refuseEscapingTarget(manifestDir: string, dep: ParsedDependency): void {
  const root = dep.root ?? join(manifestDir, dep.path!);
  const dir = manifestDir.split("\\").join("/");
  const target = root.split("\\").join("/");
  if (isAbsolute(dep.path!) || !(target === dir || target.startsWith(`${dir}/`))) {
    throw new ManifestError(
      `cannot publish: dependency '${dep.route}' path '${dep.path}' lies outside the package — a published package ships its path dependencies; keep the target inside the package or declare it as an npm dependency`,
    );
  }
}

/**
 * The npm identity a vendored path dependency publishes under: its
 * rho.toml `[package].name` when it carries one, the route otherwise. Two
 * routes mapping to the same identity through different targets refuse,
 * exactly as two ranges for one registry package do.
 */
function pathDependencyIdentity(manifestDir: string, dep: ParsedDependency): string {
  const root = dep.root ?? join(manifestDir, dep.path!);
  return packageTableField(root, "name") ?? dep.route;
}

/** The `rho sync` drift law: how an on-disk materialization compares to the projection. */
export type SyncState = "synced" | "missing" | "drift";

/** Compare the projection's bytes against an on-disk materialization (null when absent). */
export function syncState(projectedJson: string, onDisk: string | null): SyncState {
  if (onDisk === null) return "missing";
  return onDisk === projectedJson ? "synced" : "drift";
}
