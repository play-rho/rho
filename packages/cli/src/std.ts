/**
 * The builtin `std` dependency every rho host registers.
 *
 * The toolchain's standard library is an ordinary path dependency named
 * `std`: an import whose first path segment is `std` (`import "std/json";`,
 * or `import "std/json.rho";`) routes into the std root the same way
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
 * `node_modules/@play-rho/std/std` walking up from the project (see
 * `@play-rho/compiler/node`) and falls back to what this package ships.
 * The full order, top to bottom: an explicit `[dependencies] std = …`
 * entry, the npm-installed package, the bundled std.
 */

import { readdirSync, statSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ProjectDependency, ProjectScope } from "@play-rho/compiler";
import { installedStdRoot } from "@play-rho/compiler/node";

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

/** The builtin dependency entry, or null when this package ships no std. */
export function builtinStdDependency(real = false): ProjectDependency | null {
  const root = builtinStdRoot(real);
  return root === null ? null : { name: BUILTIN_STD_NAME, root, builtin: true };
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
 * The units each dependency of the ROOT scope offers — the table the
 * compiler's forgotten-import diagnostic reads. The root scope's table is
 * the one that routes the project's own files (the builtin `std` included),
 * so its dependencies are the imports a missing-qualifier diagnostic can
 * honestly name; a dependency root that cannot be read contributes nothing.
 * The values are the `.rho` stems directly under the root, in readdir order.
 */
export function dependencyUnitsFor(scopes: ProjectScope[]): ReadonlyMap<string, string[]> {
  const table = new Map<string, string[]>();
  const root = scopes[0];
  if (root === undefined) return table;
  for (const dep of root.dependencies) {
    if (table.has(dep.name)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dep.root);
    } catch {
      continue;
    }
    table.set(
      dep.name,
      entries.filter((entry) => entry.endsWith(".rho")).map((entry) => entry.slice(0, -".rho".length)),
    );
  }
  return table;
}
