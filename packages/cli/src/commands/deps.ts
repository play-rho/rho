/**
 * The `rho deps` arm — read the dependency table the one authority
 * records, and check that the package manager's books agree with it.
 *
 * Plain `rho deps` answers the table: one line per `[dependencies]` entry —
 * the import route, the npm package it names, the recorded range, and the
 * tree the entry resolves into (the path dependency's directory, or the
 * installed package under the project's Node tree). The table is the whole
 * route law; this is its window, the same walk the resolver takes.
 *
 * `rho deps --check` is the drift law: every registry dependency the table
 * declares must be recorded in `package.json`'s `dependencies` under the
 * same npm name and range — the state `rho add`'s install leaves, which a
 * hand edit on either side breaks. A declared-but-uninstalled package, a
 * missing npm entry, a range disagreement and a link spelling where a
 * range is declared each fail, named, with the cure: `rho add <package>`
 * completes an add (or the package manager's install alone when the entry
 * is already right), `rho remove` undoes an entry that should not stand.
 * package.json's npm entries the table does not declare are nobody's
 * drift — a mixed app's JS dependencies live there — and nothing reads
 * them back as rho routes.
 *
 * The lockfile is not parsed here: it is the package manager's own book,
 * and the install step (`rho add`'s, or the author's) is what keeps it
 * agreeing with a package.json this check found right.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dependencyDrift, nodeModulesPackageRoot } from "@play-rho/resolver";
import { findManifest, loadManifest, type Manifest, type ManifestDependency } from "../manifest.js";
import { isProjectInput, manifestFromInput } from "./project.js";
import { USAGE_EXIT, displayPath, parseArgs, withManifestErrors } from "./shared.js";
import type { CommandContext } from "./context.js";

/** The npm books' dependencies table, or an empty one. */
function packageDependencies(manifestDir: string): Record<string, string> {
  const target = join(manifestDir, "package.json");
  if (!existsSync(target)) return {};
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(target, "utf8"));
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

/** How a declared entry names its package: the npm name, or the spelled path. */
function packageOf(dep: ManifestDependency): string {
  return dep.kind === "npm" ? dep.packageName : `"${dep.path}"`;
}

/** The installed tree the entry resolves into, or `not installed`. */
function installedOf(manifest: Manifest, dep: ManifestDependency): string {
  if (dep.kind === "path") {
    return dep.root !== "" ? displayPath(dep.root) : "not installed";
  }
  const root = nodeModulesPackageRoot(manifest.dir, dep.packageName);
  return root !== null ? displayPath(root) : "not installed";
}

/** The shared grammar's parsed shape of one declared entry, for the drift check. */
function toParsedDependency(dep: ManifestDependency): {
  key: string;
  route: string;
  kind: "path" | "registry";
  spelling: "path" | "npm" | "package";
  path?: string;
  root?: string;
  packageName?: string;
  version?: string;
} {
  return dep.kind === "path"
    ? { key: dep.name, route: dep.name, kind: "path", spelling: "path", path: dep.path, root: dep.root }
    : {
        key: dep.name,
        route: dep.name,
        kind: "registry",
        spelling: dep.spelling === "npm" ? "npm" : "package",
        packageName: dep.packageName,
        version: dep.range,
      };
}

/** The `rho deps` arm: the dependency table as the authority records it, plus the drift check. */
export async function runDeps({ args, cmd }: CommandContext): Promise<void> {
  const { input, flags } = parseArgs(
    cmd,
    args.slice(1),
    ["--check"],
    "accepted flags: --check",
    [],
    false,
    true,
  );
  if (input !== "" && !isProjectInput(input)) {
    console.error(
      `error: '${input}' is not a project directory or a rho.toml — 'rho deps' reads the enclosing project's dependency table`,
    );
    process.exit(USAGE_EXIT);
  }
  const manifest =
    input === "" ? enclosingOrRefuse(cmd) : manifestFromInput(cmd, input);

  for (const dep of manifest.dependencies) {
    const route = dep.name.padEnd(14);
    const pkg = packageOf(dep).padEnd(28);
    const range = (dep.kind === "npm" ? dep.range : "path").padEnd(12);
    console.log(`${route}${pkg}${range}${installedOf(manifest, dep)}`);
  }

  if (!flags.has("--check")) {
    process.exit(0);
  }

  // The drift law: the table's registry entries against the npm books.
  const parsed = withManifestErrors(() => manifest.dependencies.map(toParsedDependency));
  const findings = dependencyDrift(parsed, packageDependencies(manifest.dir));

  // Declared-but-uninstalled is the resolver's own refusal state: name it
  // beside the drift findings, the cure the resolver's diagnostic carries.
  const uninstalled = manifest.dependencies.filter(
    (dep) => dep.kind === "npm" && nodeModulesPackageRoot(manifest.dir, dep.packageName) === null,
  );

  if (findings.length === 0 && uninstalled.length === 0) {
    console.log(`${displayPath(manifest.filePath)}'s [dependencies] and package.json agree`);
    process.exit(0);
  }
  for (const finding of findings) {
    if (finding.kind === "missing") {
      console.error(
        `error: dependency route '${finding.route}' (${finding.packageName} = ${finding.declared}) has no package.json entry — run 'rho add ${finding.packageName}' to install it, or add the npm dependency by hand`,
      );
    } else if (finding.kind === "range") {
      console.error(
        `error: dependency route '${finding.route}' declares ${finding.declared} but package.json carries '${finding.carried}' — one dependency has one range; align the two (a 'rho remove ${finding.route}' and 'rho add ${finding.packageName}@<range>' again records what the install wrote)`,
      );
    } else {
      console.error(
        `error: dependency route '${finding.route}' declares the registry range ${finding.declared} but package.json carries the link '${finding.carried}' — the workspace surface is the author's; align the two if this route means the registry package`,
      );
    }
  }
  for (const dep of uninstalled) {
    console.error(
      `error: dependency route '${dep.name}' (${dep.packageName} = ${dep.range}) is not installed — run 'rho add ${dep.packageName}' to install it, or 'npm install ${dep.packageName}' by hand`,
    );
  }
  process.exit(1);
}

/** The enclosing project's manifest, or the refusal naming `rho init`. */
function enclosingOrRefuse(cmd: string): Manifest {
  const found = findManifest(process.cwd());
  if (found === null) {
    console.error(
      `error: no rho.toml found in this directory or above — 'rho ${cmd}' reads a rho project's dependency table; 'rho init' scaffolds one`,
    );
    process.exit(USAGE_EXIT);
  }
  return withManifestErrors(() => loadManifest(found));
}
