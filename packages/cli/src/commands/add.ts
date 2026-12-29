/**
 * The `rho add` / `rho remove` arms — the one command that changes a rho
 * project's dependencies, and the one that undoes it.
 *
 * rho.toml is the one authority for rho imports: `rho add <package>`
 * writes the `[dependencies]` entry (route = the package name's unscoped
 * basename, `--as` overrides) AND installs the package through the
 * project's package manager. The npm side is always `package.json`'s
 * `dependencies` table, keyed by the ACTUAL npm package name and the
 * authored range — never the rho route alias, never devDependencies or
 * peerDependencies, and no npm alias protocol: `rho add @rho-libs/ndarray
 * --as nd` writes `nd = { package = "@rho-libs/ndarray", ... }` into
 * rho.toml while package.json keeps `"@rho-libs/ndarray"` as its key. The
 * package manager installs and writes the lockfile; rho never hand-writes
 * a lockfile.
 *
 * The recorded range is the one the install itself left in `package.json`
 * — npm and pnpm both resolve a spelled range to the version they
 * installed and re-spell it — so rho reads the entry back and records
 * exactly that in rho.toml: the three surfaces (rho.toml, package.json,
 * lockfile) agree by construction. A project whose package.json already
 * carries the package (the npm-first user's state) adds with no second
 * install.
 *
 * The projection law follows the package: a pure rho library's
 * package.json is the generated publication projection of rho.toml, and
 * an add/remove that finds the file rho-generated rewrites it from the
 * edited manifest. A rho application without package.json gets a MINIMAL
 * one from `rho add` (identity, private, empty dependencies — npm records
 * the declared dependency there), never the publication document. Any
 * other package.json — a mixed app's authored JS surface or a scaffold's
 * dev harness — is the author's file: the package manager wrote the one
 * dependency entry, and rho touches nothing else in it.
 *
 * The failure states stay legal and the refusals name their cures:
 * an install that fails leaves rho.toml untouched (a declared dependency
 * needs its install — the resolver's diagnostic names `rho add`); a
 * package whose root carries no rho.toml is not a rho source package and
 * refuses after the install, its npm entry left standing for JS/TS
 * consumption; an already-declared route refuses by name; a package
 * sitting in node_modules without a declared route is not `rho remove`'s
 * target.
 *
 * The package manager is the project's own: a pnpm lockfile or workspace
 * marker above the manifest selects pnpm, a yarn lockfile refuses by name
 * (rho would desync it), and everything else defaults to npm. rho never
 * fetches on its own — every registry step is the package manager's.
 */

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  ManifestError,
  defaultRouteForPackage,
  insertDependencyEntry,
  nodeModulesPackageRoot,
  parseAddSpec,
  removeDependencyEntry,
  renderDependencyEntry,
  routeName,
  syncState,
} from "@play-rho/resolver";
import {
  ManifestError as CliManifestError,
  publicationProjectionFor,
  loadManifest,
  type Manifest,
  type ManifestDependency,
} from "../manifest.js";
import { enclosingManifest } from "./project.js";
import { USAGE_EXIT, displayPath, logInfo, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

/** The package managers `rho add` drives. */
type PackageManager = "npm" | "pnpm";

/** The import-route name shape: a plain path segment, never a scoped identity. */
const ROUTE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** One package manager step, captured so the failure lines can quote it. */
interface PmRun {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** The child's exit status, when it ran and exited (a signal leaves it undefined). */
  status?: number;
  /** The spawn's own failure (the binary is missing), when that is what broke. */
  spawnError?: string;
}

/** Run one package-manager command with the manifest directory as cwd. */
function runPackageManager(dir: string, command: string, args: string[]): PmRun {
  const proc = spawnSync(command, args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (proc.error !== undefined) {
    return { ok: false, stdout: "", stderr: "", spawnError: proc.error.message };
  }
  const status = proc.status ?? undefined;
  return status === undefined
    ? { ok: false, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" }
    : { ok: status === 0, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "", status };
}

/** True when `path` exists (file or directory). */
function pathExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The package manager the project uses: the nearest lockfile or workspace
 * marker walking up from the manifest directory decides — pnpm's markers
 * select pnpm, a yarn lockfile refuses by name, everything else defaults
 * to npm.
 */
function detectPackageManager(dir: string): PackageManager {
  let at = dir;
  for (;;) {
    if (pathExists(join(at, "pnpm-lock.yaml")) || pathExists(join(at, "pnpm-workspace.yaml"))) return "pnpm";
    if (pathExists(join(at, "package-lock.json"))) return "npm";
    if (pathExists(join(at, "yarn.lock"))) {
      throw new ManifestError(
        `yarn.lock found above ${displayPath(dir)} — 'rho add' drives npm and pnpm, and an npm or pnpm install would desync the yarn lockfile; add the dependency with yarn and declare the rho.toml entry by hand`,
      );
    }
    const parent = dirname(at);
    if (parent === at) return "npm";
    at = parent;
  }
}

/**
 * The shared resolver's `ManifestError` as the command's own usage refusal
 * (exit 2), letting other errors throw. The arms throw that class — the
 * resolver's, not this package's — because their refusals originate in the
 * shared add/remove edit layer and the package-manager detection.
 */
function resolverRefusal<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof ManifestError) {
      console.error(`error: ${err.message}`);
      process.exit(USAGE_EXIT);
    }
    throw err;
  }
}

/** The package.json beside a manifest, as text; null when absent. */
function packageJsonText(manifestDir: string): string | null {
  try {
    return readFileSync(join(manifestDir, "package.json"), "utf8");
  } catch {
    return null;
  }
}

/**
 * The project's package.json dependencies table, or an empty one when the
 * file or the table is absent. Only `dependencies` is a rho concern —
 * devDependencies and peerDependencies are the JS toolchain's own.
 */
function packageJsonDependencies(manifestDir: string): Record<string, string> {
  const text = packageJsonText(manifestDir);
  if (text === null) return {};
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return {};
  }
  const deps = (doc as { dependencies?: unknown } | null)?.dependencies;
  if (deps === undefined || deps === null || typeof deps !== "object" || Array.isArray(deps)) return {};
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(deps as Record<string, unknown>)) {
    if (typeof range === "string") out[name] = range;
  }
  return out;
}

/** A range no registry install writes: the workspace/file link spellings name another tree. */
function isLinkedRange(range: string): boolean {
  return (
    range.startsWith("workspace:") ||
    range.startsWith("file:") ||
    range.startsWith("link:") ||
    range.startsWith("portal:")
  );
}

/**
 * The minimal package.json a rho application gets when `rho add` runs in
 * a project that carries none: identity from the manifest, private (an
 * application does not publish — `rho pack` generates the publication
 * document when one ships), and the empty dependencies table npm records
 * the declared dependency into.
 */
function minimalAppPackageJson(manifest: Manifest): string {
  return `${JSON.stringify({ name: manifest.name, version: manifest.version, private: true, dependencies: {} }, null, 2)}\n`;
}

/**
 * The registry's latest version for one package, through the project's
 * package manager. A lookup, not an install — rho never fetches beyond
 * what the package manager itself reads. A failed lookup carries the
 * package manager's own first error line back, so the refusal can name the
 * real reason (a 404 reads as `npm error code E404`; an offline registry
 * names its network failure) instead of leaving every failure looking the
 * same.
 */
function registryLatest(dir: string, pm: PackageManager, name: string): { ok: true; version: string } | { ok: false; detail: string } {
  const args = pm === "npm" ? ["view", name, "version", "--json"] : ["view", name, "version"];
  const run = runPackageManager(dir, pm, args);
  if (!run.ok) {
    const firstLine = [run.stderr, run.stdout]
      .join("\n")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "");
    return {
      ok: false,
      detail: firstLine !== undefined && firstLine !== "" ? firstLine.slice(0, 200) : "it answered nothing",
    };
  }
  const text = run.stdout.trim();
  if (text.length === 0) return { ok: false, detail: "it answered nothing" };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "string" && parsed.length > 0) return { ok: true, version: parsed };
    if (typeof parsed === "number") return { ok: true, version: String(parsed) };
  } catch {
    // Plain output: fall through to the line scan.
  }
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^\d+\.\d+\.\d+/.test(l));
  const version = line?.split(/[\s",]+/)[0];
  return version !== undefined ? { ok: true, version } : { ok: false, detail: `it answered '${text.slice(0, 200)}'` };
}

/**
 * The package.json projection state for an about-to-happen manifest edit:
 * true when the on-disk file (if any) is exactly the projection's own
 * materialization — the pure rho library's generated file — so the edit
 * regenerates it. Anything else (absent, authored JS surface, a
 * scaffold's dev harness, an npm-rewritten copy) stays the author's or
 * npm's: the package manager wrote the dependency entry, and rho rewrites
 * nothing.
 */
function projectionOwned(manifest: Manifest): boolean {
  const onDisk = packageJsonText(manifest.dir);
  if (onDisk === null) return false;
  const projection = withManifestErrors(() => publicationProjectionFor(manifest));
  return syncState(projection.json, onDisk) === "synced";
}

/** Rewrite package.json from the loaded (post-edit) manifest's projection. */
function regenerateProjection(manifest: Manifest): void {
  const target = join(manifest.dir, "package.json");
  const projection = withManifestErrors(() => publicationProjectionFor(manifest));
  try {
    writeFileSync(target, projection.json, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // This package's own ManifestError class, so the shared
    // withManifestErrors wrapper (which tests for it) turns the throw into
    // one clean exit-1 line instead of a stack trace.
    throw new CliManifestError(
      `failed to write '${displayPath(target)}': ${msg} — the manifest edit stands; free the file and rerun 'rho sync' to regenerate the projection`,
    );
  }
  console.log(`rewrote ${displayPath(target)} from rho.toml's publication projection`);
}

/**
 * True for an input that names a path rather than a package: a separator
 * anywhere, or a leading `~`. A scoped npm identity (`@scope/name`)
 * carries a separator by grammar and is a registry package, so the
 * leading `@` spellings stay out; everything else falls through to the
 * name-grammar refusal, which owns names like `my.pkg` and `two words`.
 */
function looksLikePath(input: string): boolean {
  if (input.startsWith("@")) return false;
  return input.includes("/") || input.includes("\\") || input.startsWith("~");
}

/** Parse and validate `--as <route>`: a plain import path segment. */
function aliasRouteOf(cmd: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!ROUTE_PATTERN.test(value)) {
    console.error(
      `error: invalid route '${value}' for 'rho ${cmd}' — a route is an import path segment (letters, digits, '.', '_' or '-', starting with a letter or digit); a scoped npm identity is not a route`,
    );
    process.exit(USAGE_EXIT);
  }
  return value;
}

/** The `[dependencies]` entry whose key or route spells `route`, in manifest order. */
function declaredDependency(manifest: Manifest, route: string): ManifestDependency | undefined {
  return manifest.dependencies.find((dep) => dep.name === route || routeName(dep.name) === route);
}

/** How a declared entry spells itself, as the refusals and reports name it. */
function describeDependency(dep: ManifestDependency): string {
  if (dep.kind === "path") return `${dep.name} = "${dep.path}"`;
  if (dep.spelling === "npm") return `${dep.name} = { npm = "${dep.range}" }`;
  return dep.packageName !== "" && dep.packageName !== dep.name
    ? `${dep.name} = { package = "${dep.packageName}", version = "${dep.range}" }`
    : `${dep.name} = { version = "${dep.range}" }`;
}

/** The entry the install left in package.json, as the recorded rho.toml range. */
function installedRangeOf(manifestDir: string, name: string, fallback: string): string {
  const range = packageJsonDependencies(manifestDir)[name];
  return range !== undefined && !isLinkedRange(range) ? range : fallback;
}

/** Edit rho.toml on disk with one row operation, rewrite, and re-validate by loading it back. */
function editManifestText(
  manifest: Manifest,
  edit: (text: string) => { ok: true; text: string } | { ok: false; error: string },
): void {
  let text: string;
  try {
    text = readFileSync(manifest.filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to read '${displayPath(manifest.filePath)}': ${msg}`);
    process.exit(1);
  }
  const result = edit(text);
  if (!result.ok) {
    console.error(`error: ${result.error}`);
    process.exit(USAGE_EXIT);
  }
  try {
    writeFileSync(manifest.filePath, result.text, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(manifest.filePath)}': ${msg}`);
    process.exit(1);
  }
  withManifestErrors(() => loadManifest(manifest.filePath));
}

/** The `rho add` arm: declare a dependency in rho.toml's [dependencies] and install it. */
export async function runAdd({ args, cmd }: CommandContext): Promise<void> {
  const { input, values } = parseArgs(
    cmd,
    args.slice(1),
    ["--as"],
    "accepted flags: --as <route>",
    ["--as"],
    false,
    false,
  );
  // A path-shaped input is a hand-written rho.toml entry, never an add:
  // refuse here with that cure, before the name-grammar refusal answers
  // with a spelled example ('../x@^1.0.0') that cannot work either.
  if (looksLikePath(input)) {
    console.error(
      `error: '${input}' is a path, and 'rho add' installs registry packages by name ('<name>[@<range>]', a scoped package spells '@scope/name') — ` +
        `a path or vendored dependency is a hand-written rho.toml entry: '<route> = "${input}"' under '[dependencies]' ('rho remove <route>' undoes an add)`,
    );
    process.exit(USAGE_EXIT);
  }
  const spec = resolverRefusal(() => parseAddSpec(input));
  const manifest = enclosingManifest(cmd);
  const route = aliasRouteOf(cmd, values.get("--as")) ?? defaultRouteForPackage(spec.name);
  const pm = resolverRefusal(() => detectPackageManager(manifest.dir));

  const declared = declaredDependency(manifest, route);
  if (declared !== undefined && declared.kind === "path") {
    console.error(
      `error: dependency route '${route}' is already declared as a path dependency (${describeDependency(declared)}) — 'rho add' drives registry packages; remove the path entry first or import the package under another route`,
    );
    process.exit(USAGE_EXIT);
  }
  if (declared !== undefined && declared.packageName !== spec.name) {
    console.error(
      `error: dependency route '${route}' is already declared for '${declared.packageName}' (${describeDependency(declared)}) — one route has one package; pass --as <other-route> to import '${spec.name}' under a different route, or 'rho remove ${route}' first`,
    );
    process.exit(USAGE_EXIT);
  }

  const installed = nodeModulesPackageRoot(manifest.dir, spec.name) !== null;
  if (declared !== undefined && installed) {
    if (spec.explicitRange !== undefined && spec.explicitRange !== declared.range) {
      console.error(
        `error: dependency route '${route}' is declared with version '${declared.range}' (${describeDependency(declared)}) — 'rho add ${spec.name}@${spec.explicitRange}' would change it; 'rho remove ${route}' and add again is the way to change a declared range`,
      );
      process.exit(USAGE_EXIT);
    }
    console.log(
      `'${route}' is already declared (${describeDependency(declared)}) and '${spec.name}' is installed — nothing to do`,
    );
    process.exit(0);
  }

  // The npm surface: a project without package.json gets the minimal app
  // document first, so the install records the dependency in a file rho
  // wrote, not one npm improvised.
  if (packageJsonText(manifest.dir) === null) {
    writeFileSync(join(manifest.dir, "package.json"), minimalAppPackageJson(manifest), "utf8");
    console.log(`wrote ${displayPath(join(manifest.dir, "package.json"))} (the minimal app manifest — npm records the declared dependency there)`);
  }

  // Whether the projection owns package.json, read BEFORE anything
  // changes: only the projection's own materialization is regenerated
  // after the edit.
  const owned = projectionOwned(manifest);

  // The range: explicit on the argument, else the one package.json already
  // carries (the npm-first user's own install), else the registry's
  // latest. A declared-but-uninstalled entry keeps its own range as the
  // request — the manifest is the authority and `rho add` completes the
  // install.
  const carried = packageJsonDependencies(manifest.dir)[spec.name];
  const requested =
    declared !== undefined
      ? declared.range
      : (spec.explicitRange ?? (carried !== undefined && !isLinkedRange(carried) ? carried : undefined));
  let request = requested;
  if (request === undefined) {
    logInfo(`looking up the registry's latest ${spec.name} with ${pm}`);
    const latest = registryLatest(manifest.dir, pm, spec.name);
    if (!latest.ok) {
      console.error(
        `error: cannot read the registry's latest version for '${spec.name}' (${pm} view: ${latest.detail}) — check the package name and the network, or spell the range explicitly: 'rho add ${spec.name}@<range>'`,
      );
      process.exit(1);
    }
    request = `^${latest.version}`;
  }

  // Already carried by a hand `npm install` (package.json + node_modules
  // agree with no rho.toml entry): the install step is done — the add
  // writes the route and nothing else.
  const alreadyInstalled = declared === undefined && installed && carried !== undefined;
  if (!alreadyInstalled) {
    const installArgs =
      pm === "npm"
        ? ["install", `${spec.name}@${request}`, "--save-exact", "--no-audit", "--no-fund"]
        : ["add", `${spec.name}@${request}`];
    logInfo(`${pm} ${installArgs.join(" ")} (in ${displayPath(manifest.dir)})`);
    const run = runPackageManager(manifest.dir, pm, installArgs);
    if (!run.ok) {
      const detail = [run.stderr, run.stdout].map((s) => s.trim()).filter((s) => s !== "").join("\n");
      if (run.spawnError !== undefined) {
        console.error(
          `error: '${pm}' could not run (${run.spawnError}) — rho.toml is untouched; install '${spec.name}' with the project's package manager and run 'rho add ${spec.name}' again`,
        );
      } else {
        console.error(
          `error: '${pm} ${installArgs.join(" ")}' failed (exit ${run.status ?? "unknown"}) — rho.toml is untouched${detail !== "" ? `:\n${detail}` : ""}`,
        );
      }
      process.exit(1);
    }
  } else {
    logInfo(`'${spec.name}' is already installed — skipping the install step`);
  }

  // The route law's entry gate, answered before any manifest edit: the
  // installed package root must carry rho.toml — a JS-only package cannot
  // serve rho imports, and a declared route into it would refuse on every
  // compile. The npm entry the install wrote stays: JS/TS consumption is
  // the ordinary path for such a package.
  const root = nodeModulesPackageRoot(manifest.dir, spec.name);
  if (root === null) {
    console.error(
      `error: '${spec.name}' did not land under node_modules — the install reported success but no package root resolves; rho.toml is untouched`,
    );
    process.exit(1);
  }
  if (!pathExists(join(root, "rho.toml"))) {
    console.error(
      `error: '${spec.name}' resolves to '${displayPath(root)}', which carries no rho.toml — a rho dependency route imports rho sources, and this package declares none; consume it from JS/TS through its package.json exports instead (the npm dependency entry stays)`,
    );
    process.exit(1);
  }

  // The recorded range is the one the install itself left in package.json,
  // so rho.toml, package.json and the lockfile agree by construction.
  const range = installedRangeOf(manifest.dir, spec.name, request);

  if (declared === undefined) {
    editManifestText(manifest, (text) => insertDependencyEntry(text, route, spec.name, range));
    console.log(`added ${renderDependencyEntry(route, spec.name, range)} to ${displayPath(manifest.filePath)}`);
  } else if (range !== declared.range) {
    // The package manager re-spelled the range (npm and pnpm record the
    // version they installed): the entry updates to keep the three
    // surfaces agreeing, rho.toml staying the authority that now carries
    // what the install actually recorded.
    const previous = describeDependency(declared);
    editManifestText(manifest, (text) => updateDependencyRow(text, declared, range));
    console.log(`updated ${previous} to ${renderDependencyEntry(declared.name, declared.packageName, range)} in ${displayPath(manifest.filePath)} (the install's recorded range)`);
  }
  console.log(`installed ${spec.name}@${range} with ${pm}${alreadyInstalled ? " (already carried)" : ""}`);

  const fresh = withManifestErrors(() => loadManifest(manifest.filePath));
  if (owned) withManifestErrors(() => regenerateProjection(fresh));
  console.log(`import "${route}/..." resolves through the declared route now`);
  process.exit(0);
}

/**
 * Rewrite one declared registry row's range in place (the key and the
 * package stay, the range follows the install's record). Refuses when the
 * row is gone — the manifest changed under the running command.
 */
function updateDependencyRow(
  text: string,
  dep: ManifestDependency,
  range: string,
): { ok: true; text: string } | { ok: false; error: string } {
  const separator = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => line.trim() === renderDependencyRowLine(dep));
  if (at === -1) {
    return {
      ok: false,
      error: `the [dependencies] row for '${dep.name}' is gone from rho.toml — the manifest changed while 'rho add' ran; rerun the command`,
    };
  }
  lines[at] = renderDependencyEntry(dep.name, dep.packageName, range);
  return { ok: true, text: lines.join(separator) };
}

/** The exact row text a manifest spells for one declared entry. */
function renderDependencyRowLine(dep: ManifestDependency): string {
  if (dep.kind === "path") return `${dep.name} = "${dep.path}"`;
  if (dep.spelling === "npm") return `${dep.name} = { npm = "${dep.range}" }`;
  return renderDependencyEntry(dep.name, dep.packageName, dep.range);
}

/** The `rho remove` arm: drop a `[dependencies]` entry and uninstall its package. */
export async function runRemove({ args, cmd }: CommandContext): Promise<void> {
  const { input } = parseArgs(cmd, args.slice(1), [], "accepted flags: (none)", [], false, false);
  if (!ROUTE_PATTERN.test(input)) {
    console.error(
      `error: '${input}' is not a dependency route — 'rho remove <route>' names the [dependencies] entry's key (the import route), not a package path or file`,
    );
    process.exit(USAGE_EXIT);
  }
  const manifest = enclosingManifest(cmd);
  const pm = resolverRefusal(() => detectPackageManager(manifest.dir));

  const declared = declaredDependency(manifest, input);
  if (declared === undefined) {
    const hoisted = nodeModulesPackageRoot(manifest.dir, input);
    if (hoisted !== null) {
      console.error(
        `error: '${input}' is not declared in rho.toml's [dependencies] — nothing to remove; it resolves at '${displayPath(hoisted)}' riding another package's install or a hand 'npm install', and the package manager is what removes it`,
      );
    } else {
      console.error(
        `error: '${input}' is not declared in rho.toml's [dependencies] — nothing to remove; 'rho remove' takes a declared route (the [dependencies] keys in rho.toml)`,
      );
    }
    process.exit(USAGE_EXIT);
  }

  const owned = projectionOwned(manifest);

  if (declared.kind === "npm") {
    const uninstallArgs = pm === "npm" ? ["uninstall", declared.packageName] : ["remove", declared.packageName];
    logInfo(`${pm} ${uninstallArgs.join(" ")} (in ${displayPath(manifest.dir)})`);
    const run = runPackageManager(manifest.dir, pm, uninstallArgs);
    if (!run.ok) {
      const detail = [run.stderr, run.stdout].map((s) => s.trim()).filter((s) => s !== "").join("\n");
      console.error(
        `error: '${pm} ${uninstallArgs.join(" ")}' failed (exit ${run.status ?? "unknown"}) — the rho.toml entry stands${detail !== "" ? `:\n${detail}` : ""}`,
      );
      process.exit(1);
    }
  }

  editManifestText(manifest, (text) => removeDependencyEntry(text, declared.name));
  console.log(`removed ${describeDependency(declared)} from ${displayPath(manifest.filePath)}`);
  if (declared.kind === "npm") {
    console.log(`uninstalled ${declared.packageName} with ${pm}`);
  }

  const fresh = withManifestErrors(() => loadManifest(manifest.filePath));
  if (owned) withManifestErrors(() => regenerateProjection(fresh));
  process.exit(0);
}
