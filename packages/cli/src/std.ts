/**
 * The builtin `std` dependency every rho host registers.
 *
 * The toolchain's standard library is an ordinary path dependency named
 * `std`: an import whose first path segment is `std` (`import "std/json";`,
 * or `import "std/json";`) routes into the std root the same way
 * `geom/vec.rho` routes into a `[dependencies] geom` entry — the compiler
 * has no std-specific code. What makes the route first-class is the host:
 * the CLI ships the std sources beside its own dist output, and every host
 * (the CLI, the language server, a browser playground host) hands the
 * compiler one dependency `{ name: "std", root: <the toolchain's std dir> }`
 * unless the project's own rho.toml declares a `[dependencies] std = …`
 * entry — an explicit manifest entry wins, so a project can pin or replace
 * the toolchain's std with a vendored copy.
 *
 * The bundled directory is the DEFAULT leg, not the only one: a project
 * that npm-installed `@play-rho/std` (a pinned older version, say) gets
 * that copy — `resolvedStdDependency` prefers the nearest
 * `node_modules/@play-rho/std` walking up from the project (see
 * `@play-rho/compiler/node`) and falls back to what this package ships.
 * The full order, top to bottom: an explicit `[dependencies] std = …`
 * entry, the npm-installed package, the bundled std.
 *
 * The same law covers the @rho-libs packages: the build copies every
 * package's modules beside dist (`rho-libs/<pkg>/`), a host registers each
 * as a dependency keyed by the name its imports spell
 * (`@rho-libs/graphics` imports spell `graphics/image`), an npm-installed
 * `@rho-libs/<pkg>` above the project outranks the bundled copy, and an
 * explicit `[dependencies] <pkg> = …` manifest entry outranks both. The
 * resolver pulls only the modules a program actually imports, so carrying
 * every package's table costs nothing for a program that names none.
 */

import { existsSync, readdirSync, statSync, realpathSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProjectDependency, ProjectScope } from "@play-rho/compiler";
import { installedStdRoot, nodeModulesPackageRoot } from "@play-rho/compiler/node";

/** The dependency name std imports route through. */
export const BUILTIN_STD_NAME = "std";

/**
 * The std directory that ships with this package: the build copies the std
 * units beside dist, so the directory sits one level above this module's
 * own dist output (`dist/std.js` -> `../std/`). Returns null when the copy
 * is missing — a host without it registers no builtin, and std imports
 * resolve (or fail) like any other relative import.
 */
export function builtinStdRoot(real = false): string | null {
  let root: string;
  try {
    root = fileURLToPath(new URL("../std/", import.meta.url));
  } catch {
    return null;
  }
  try {
    if (!statSync(root).isDirectory()) return null;
  } catch {
    return null;
  }
  if (real) {
    try {
      root = realpathSync(root);
    } catch {
      // Keep the unresolved spelling.
    }
  }
  // Forward slashes, no trailing separator: the display-path spelling the
  // compiler's scope tables and the CLI's prefix checks use.
  const slashed = root.split("\\").join("/");
  return slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
}

/**
 * The @rho-libs package directories that ship with this package: the build
 * copies each package's modules beside dist, so the directory sits one level
 * above this module's own dist output (`dist/std.js` -> `../rho-libs/<pkg>/`).
 * Only directories holding at least one `.rho` unit answer — an empty or
 * half-built tree contributes nothing.
 */
export function builtinLibRoots(): Array<{ name: string; root: string }> {
  const libsDir = fileURLToPath(new URL("../rho-libs/", import.meta.url));
  let entries: string[];
  try {
    entries = readdirSync(libsDir);
  } catch {
    return [];
  }
  const base = libsDir.split("\\").join("/").replace(/\/$/, "");
  const roots: Array<{ name: string; root: string }> = [];
  for (const name of entries.sort()) {
    const root = `${base}/${name}`;
    if (!hasRhoUnit(root)) continue;
    roots.push({ name, root });
  }
  return roots;
}

/**
 * The @rho-libs dependencies a host registers for a project at `fromDir`,
 * by the same resolution order std follows: an npm-installed
 * `@rho-libs/<pkg>` above the project (the version the project pinned)
 * when one exists, else the copy this package bundles. An explicit
 * `[dependencies] <pkg> = …` manifest entry outranks both — the scope
 * builders step aside for declared names (see `withBuiltinPackages`).
 */
export function resolvedPackageDependencies(fromDir: string): ProjectDependency[] {
  const bundled = new Map(builtinLibRoots().map((lib) => [lib.name, lib.root]));
  const deps: ProjectDependency[] = [];
  for (const [name, bundledRoot] of bundled) {
    const installed = nodeModulesPackageRoot(fromDir, `@rho-libs/${name}`);
    const root = installed !== null && hasRhoUnit(installed) ? installed : bundledRoot;
    deps.push({ name, root, builtin: true });
  }
  return deps;
}

/**
 * True when `dir` directly holds at least one module in either shape — a
 * `.rho` file or a directory holding an entry `mod.rho`.
 */
function hasRhoUnit(dir: string): boolean {
  try {
    return readdirSync(dir, { withFileTypes: true }).some(
      (entry) =>
        (entry.isFile() && entry.name.endsWith(".rho")) ||
        (entry.isDirectory() && existsSync(join(dir, entry.name, "mod.rho"))),
    );
  } catch {
    return false;
  }
}

/**
 * The std dependency a host registers for a project at `fromDir`, by the
 * full resolution order: the npm-installed `@play-rho/std` when one sits in
 * a node_modules above the project (the version the project pinned), else
 * the std this package bundles. Null when neither exists. An explicit
 * `[dependencies] std = …` manifest entry outranks both — `withBuiltinStd`
 * already keeps that law by stepping aside for any declared entry.
 */
export function resolvedStdDependency(fromDir: string, real = false): ProjectDependency | null {
  const root = installedStdRoot(fromDir, real) ?? builtinStdRoot(real);
  return root === null ? null : { name: BUILTIN_STD_NAME, root, builtin: true };
}

/**
 * Append the builtin `std` dependency to a project's scope table — to the
 * ROOT scope (index 0), whose table routes the project's own files — unless
 * the table already declares a `std` entry (the manifest's explicit choice
 * wins) or this package ships no std. Passing an explicit `root` overrides
 * the discovered one (the CLI's realpath-spelled commands pass the
 * filesystem-resolved root so prefix matching keeps working).
 */
export function withBuiltinStd(
  scopes: ProjectScope[],
  root: string | null = builtinStdRoot(),
): ProjectScope[] {
  if (scopes.length === 0 || root === null) return scopes;
  const [project, ...dependencies] = scopes;
  if (project!.dependencies.some((dep) => dep.name === BUILTIN_STD_NAME)) return scopes;
  return [
    {
      ...project!,
      dependencies: [...project!.dependencies, { name: BUILTIN_STD_NAME, root, builtin: true }],
    },
    ...dependencies,
  ];
}

/**
 * Append the builtin @rho-libs dependencies to a project's scope table — to
 * the ROOT scope (index 0), beside the builtin `std` — unless the table
 * already declares that name (the manifest's explicit choice wins) or this
 * package bundles no libraries. Call after `withBuiltinStd`, which owns the
 * same stepping-aside law for `std` itself.
 */
export function withBuiltinPackages(scopes: ProjectScope[]): ProjectScope[] {
  if (scopes.length === 0) return scopes;
  const [project, ...dependencies] = scopes;
  const resolved = resolvedPackageDependencies(project!.dir);
  const declared = new Set(project!.dependencies.map((dep) => dep.name));
  const additions = resolved.filter((dep) => !declared.has(dep.name));
  if (additions.length === 0) return scopes;
  return [
    {
      ...project!,
      dependencies: [...project!.dependencies, ...additions],
    },
    ...dependencies,
  ];
}

/**
 * The units each dependency of the ROOT scope offers — the table the
 * compiler's forgotten-import diagnostic reads. The root scope's table is
 * the one that routes the project's own files (the builtin `std` included),
 * so its dependencies are the imports a missing-qualifier diagnostic can
 * honestly name; a dependency root that cannot be read contributes nothing.
 * The values are the units directly under the root, in readdir order — the
 * `.rho` stems and, the module law's second shape, the `x/` directories
 * holding an entry `mod.rho` (a directory without one is a plain folder of
 * file modules and contributes its files, never its own name).
 */
export function dependencyUnitsFor(scopes: ProjectScope[]): ReadonlyMap<string, string[]> {
  const table = new Map<string, string[]>();
  const root = scopes[0];
  if (root === undefined) return table;
  for (const dep of root.dependencies) {
    if (table.has(dep.name)) continue;
    let entries: Dirent[];
    try {
      entries = readdirSync(dep.root, { withFileTypes: true });
    } catch {
      continue;
    }
    const units: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".rho")) {
        units.push(entry.name.slice(0, -".rho".length));
      } else if (entry.isDirectory() && existsSync(join(dep.root, entry.name, "mod.rho"))) {
        units.push(entry.name);
      }
    }
    table.set(dep.name, units);
  }
  return table;
}
