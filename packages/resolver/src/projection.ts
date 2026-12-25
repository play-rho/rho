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
 *
 * A MIXED package — rho sources plus an authored JS surface — merges this
 * projection with the authored `package.json` at pack time
 * (`mergeAuthoredSurface`): the rho-owned identity and dependency entries
 * come from the projection, every authored JS-surface field is preserved,
 * and the files lists join. One rule holds for every package, pure or
 * mixed: no `exports` entry may reach a `.rho` source file — rho sources
 * serve rho imports through rho.toml, and an authored facade points at
 * compiled artifacts — so the merge refuses a `.rho`-reaching entry naming
 * the package and the cure.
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

/**
 * The mixed package's merged publication document (`rho pack` over a rho
 * project that authors a JS surface in `package.json`): the authored
 * document with the projection's rho-owned fields merged in — the identity
 * (name, version, description, license) and the dependency entries come
 * from rho.toml's projection, every other authored field (the `exports` the
 * JS consumers resolve through, `types`, `scripts`, `engines`, keywords,
 * repository — the whole JS surface) is preserved verbatim, and the `files`
 * list is the authored list extended with the projection's own entries.
 *
 * The direction is the mixed package's law: rho.toml stays the authored
 * authority for the rho identity and the rho dependencies even in a package
 * whose JS surface is hand-maintained, and the authored file stays the
 * authority for the JS surface — the merge replaces the authored identity
 * fields and ADDS the rho dependency entries, never the reverse. A name
 * both surfaces spell with different ranges refuses (one package, one
 * identity), under the workspace protocol's own spelling: a `workspace:`
 * range names its published form, the same substitution the drift check
 * reads.
 *
 * Null when the authored document spells no JS surface (none of `exports`,
 * `main`, `types`, `bin`): it is a materialized cache or a stale copy, and
 * packing regenerates the plain projection exactly as a pure rho package's
 * pack does — the caller prints its not-read note and the merged path never
 * runs. An unparseable file is the same null: a document rho cannot read is
 * not a JS surface it can merge.
 *
 * A `.rho`-reaching `exports` entry refuses for every package, pure or
 * mixed: a pure rho package's publication surface is rho source through
 * rho.toml — a `./*`-style wildcard would expose every staged source to
 * npm's module resolution — and even a mixed package's authored facade
 * points only at compiled artifacts, never at `.rho` files. The refusal
 * names the package, the offending entries and the cure.
 */
export interface MergedPublication {
  /** The merged document bytes: JSON, two-space indent, trailing newline. */
  json: string;
  /**
   * The merged `files` list: the authored entries first (negations
   * included — npm's own reading), the projection's entries appended when
   * the authored list does not already name them. The staged document's
   * own field.
   */
  files: string[];
  /**
   * The authored `files` entries that name content to stage, in authored
   * order — non-negation strings only. The negations ride the merged
   * document alone (npm's own reading); the caller stages these entries
   * beside the projection's own tree.
   */
  authoredFiles: string[];
}

export function mergeAuthoredSurface(
  projection: PublicationProjection,
  authoredText: string,
): MergedPublication | null {
  const authored = parseDoc(authoredText);
  if (authored === null) return null;
  if (!["exports", "main", "types", "bin"].some((field) => authored[field] !== undefined)) {
    return null;
  }
  refuseRhoReachingExports(projection.fields.name, authored["exports"]);
  const merged: Record<string, unknown> = { ...authored };
  // The rho-owned identity: rho.toml's words, replacing whatever the
  // authored document spells there (the authored file's identity rows are
  // the author's convenience copy, aligned or stale — the projection's are
  // the law).
  merged["name"] = projection.fields.name;
  merged["version"] = projection.fields.version;
  merged["description"] = projection.fields.description;
  merged["license"] = projection.fields.license;
  // The dependencies table: the authored JS dependencies preserved, the
  // projected rho dependency entries added, and a name both spell must
  // agree — the workspace spelling's published form is the comparison, the
  // same reading the drift check applies.
  const authoredDeps = depsTable(authored["dependencies"]);
  if (authoredDeps === null) {
    throw new ManifestError(
      `cannot publish: the authored package.json carries a 'dependencies' field that is not a table — a mixed package's JS dependencies and rho.toml's projected rho dependencies share one table`,
    );
  }
  const table: ProjectedDependencies = {};
  for (const [name, range] of Object.entries(authoredDeps)) {
    if (typeof range !== "string") {
      throw new ManifestError(
        `cannot publish: the authored package.json dependency '${name}' must be a range string, found ${typeof range}`,
      );
    }
    table[name] = range;
  }
  for (const [name, range] of Object.entries(projection.fields.dependencies)) {
    const authoredRange = table[name];
    if (authoredRange !== undefined && publishedRange(authoredRange, projection.fields.version) !== range) {
      throw new ManifestError(
        `cannot publish: the authored package.json and rho.toml disagree on the dependency '${name}' ('${authoredRange}' and '${range}') — one package has one identity; give both surfaces the same range, or drop the duplicate from package.json`,
      );
    }
    table[name] = range;
  }
  merged["dependencies"] = table;
  // The files list: the authored entries first (negations included — npm's
  // own reading), the projection's entries appended when the authored list
  // does not already name them, so the staged document names everything the
  // package ships.
  const authoredFilesRaw = authored["files"];
  const authoredFilesList = Array.isArray(authoredFilesRaw)
    ? authoredFilesRaw.filter((entry): entry is string => typeof entry === "string")
    : [];
  const files = [...authoredFilesList];
  for (const entry of projection.fields.files) {
    if (!files.includes(entry)) files.push(entry);
  }
  merged["files"] = files;
  return {
    json: JSON.stringify(merged, null, 2) + "\n",
    files,
    authoredFiles: authoredFilesList.filter((entry) => !entry.startsWith("!")),
  };
}

/**
 * The one rule every publication obeys, pure or mixed: no `exports` entry
 * may reach a `.rho` source file. The staged tarball ships the package's
 * rho sources, so a wildcard target (`./*` -> `./*`) or a spelled `.rho`
 * path hands npm's module resolution the sources a pure package serves
 * through rho.toml — and even an authored mixed facade points only at
 * compiled artifacts. The refusal names the package, the offending entries
 * and the cure.
 */
function refuseRhoReachingExports(packageName: string, exportsField: unknown): void {
  const targets: string[] = [];
  collectExportsTargets(exportsField, targets);
  const reaching = targets.filter(reachesRhoSource);
  if (reaching.length === 0) return;
  throw new ManifestError(
    `cannot publish: the authored package.json of '${packageName}' spells 'exports' entries reaching .rho sources (${reaching
      .map((target) => `'${target}'`)
      .join(", ")}) — a rho package's rho sources serve rho imports through rho.toml, never through a JavaScript surface; drop the .rho-reaching exports entries, or point an authored JS facade only at compiled artifacts (a mixed package's facade never exports .rho sources)`,
  );
}

/** The string targets an `exports` field can resolve, conditions and arrays included. */
function collectExportsTargets(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectExportsTargets(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const nested of Object.values(value)) collectExportsTargets(nested, out);
  }
}

/**
 * True when an `exports` target can resolve a `.rho` source file: a spelled
 * `.rho` path does directly, and a wildcard does whenever its trailing
 * segment carries no literal extension that excludes `.rho` (`"./*"` can
 * name a staged source; `"./*.js"` cannot).
 */
function reachesRhoSource(target: string): boolean {
  if (target.includes(".rho")) return true;
  if (!target.includes("*")) return false;
  const tail = target.slice(target.lastIndexOf(".") + 1);
  return tail.includes("*");
}

/**
 * The `rho sync` drift law: how an on-disk materialization compares to the
 * projection. Two surfaces, one authority. The projection owns the fields it
 * generates — the identity (name, version, description, license), the files
 * list and the dependencies table — and the drift check reads only those. A
 * materialization carrying authored npm-surface fields on top (scripts,
 * engines, keywords, repository, exports, and any field the projection does
 * not own) is NOT drift: those fields belong to the workspace and npm
 * surface a hand maintains, outside rho's contract. Inside the owned fields
 * the materialization must still carry rho's answers:
 * - identity equal, field for field;
 * - the projected ship-set present in `files` — entries the npm surface adds
 *   on top of it (a build-cache negation, say) ride above the contract;
 * - a dependencies table equal to the projection's, under the workspace
 *   protocol's own spelling: a `workspace:` range names its published form
 *   (the bare operators substitute the package's own version — which the
 *   identity check already holds equal — and a spelled range keeps its
 *   text), the substitution npm's publish performs.
 */
export type SyncState = "synced" | "missing" | "drift";

/** Compare the projection's document against an on-disk materialization (null when absent). */
export function syncState(projectedJson: string, onDisk: string | null): SyncState {
  if (onDisk === null) return "missing";
  if (onDisk === projectedJson) return "synced";
  const projected = parseDoc(projectedJson);
  const materialized = parseDoc(onDisk);
  // rho writes JSON; a copy that does not parse is not a materialization
  // rho's projection can own — drift by the only reading available.
  if (projected === null || materialized === null) return "drift";
  for (const field of ["name", "version", "description", "license"] as const) {
    if (materialized[field] !== projected[field]) return "drift";
  }
  const projectedFiles = projected["files"];
  const listedFiles = materialized["files"];
  if (Array.isArray(projectedFiles)) {
    if (!Array.isArray(listedFiles)) return "drift";
    for (const entry of projectedFiles) {
      if (!listedFiles.includes(entry)) return "drift";
    }
  } else if (listedFiles !== undefined) {
    return "drift";
  }
  const projectedDeps = depsTable(projected["dependencies"]);
  const listedDeps = depsTable(materialized["dependencies"]);
  if (projectedDeps === null || listedDeps === null) return "drift";
  const version = typeof projected["version"] === "string" ? projected["version"] : "";
  const names = new Set([...Object.keys(projectedDeps), ...Object.keys(listedDeps)]);
  for (const name of names) {
    if (publishedRange(listedDeps[name], version) !== projectedDeps[name]) return "drift";
  }
  return "synced";
}

/** Parse a projection-shaped document; null when it is not a JSON object. */
function parseDoc(text: string): Record<string, unknown> | null {
  try {
    const doc = JSON.parse(text) as unknown;
    if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return null;
    return doc as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The dependencies field as a table; null when the field is present but not a table. */
function depsTable(value: unknown): Record<string, unknown> | null {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * The published form of an on-disk dependency range: a `workspace:` range is
 * the workspace surface's spelling of the range npm's publish substitutes —
 * the bare operators ride the package's own version, a spelled range keeps
 * its text — and any other range is the author's, verbatim.
 */
function publishedRange(range: unknown, version: string): unknown {
  if (typeof range !== "string" || !range.startsWith("workspace:")) return range;
  const rest = range.slice("workspace:".length);
  if (rest === "^" || rest === "~") return `${rest}${version}`;
  if (rest === "*") return version;
  return rest;
}
