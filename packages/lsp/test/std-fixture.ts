/**
 * The standard-library fixture the editor tests compile against: the
 * `@play-rho/std` package declared the way a real consumer spells it —
 * the rho.toml entry plus the node_modules install (a symlink to this
 * repo's own checkout, the layout a workspace install leaves). The LSP's
 * manifest walk then routes `std/...` imports exactly as the build does:
 * through the declared dependency, never through a toolchain copy.
 */

import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The std package's canonical checkout in this repo. */
export const STD_PKG_ROOT = fileURLToPath(new URL("../../../../packages/std", import.meta.url));

/** The units root `std/...` imports route under: the package's source root. */
export const STD_UNITS_ROOT = join(STD_PKG_ROOT, "src");

/** One declared dependency: the import route and the package checkout it resolves to. */
interface DeclaredDependency {
  /** The route the imports spell (`std`, `collections`). */
  route: string;
  /** The package directory the install lays down (the symlink's target). */
  root: string;
  /** The npm package identity (`@play-rho/std`). */
  packageName: string;
}

/**
 * Declare `deps` in `projectDir`: each route gets its `[dependencies]`
 * entry and its node_modules install (a symlink to the given checkout, the
 * layout a workspace install leaves). A fresh temp directory each call, so
 * the links never collide with prior ones.
 */
export function declareDependencies(projectDir: string, deps: DeclaredDependency[]): void {
  const entries: string[] = [];
  for (const dep of deps) {
    const scope = dep.packageName.includes("/")
      ? dep.packageName.slice(0, dep.packageName.indexOf("/"))
      : "";
    const base = scope !== "" ? join(projectDir, "node_modules", scope) : join(projectDir, "node_modules");
    mkdirSync(base, { recursive: true });
    symlinkSync(dep.root, join(base, dep.packageName.slice(scope === "" ? 0 : scope.length + 1)), "dir");
    entries.push(`${dep.route} = { package = "${dep.packageName}", version = "^0.1.0" }`);
  }
  writeFileSync(
    join(projectDir, "rho.toml"),
    [
      "[package]",
      'name = "std-consumer"',
      'version = "0.1.0"',
      "",
      "[dependencies]",
      ...entries,
      "",
    ].join("\n"),
  );
}

/**
 * Declare the standard library in `projectDir` — the one dependency most
 * editor tests resolve.
 */
export function declareStdDependency(projectDir: string): void {
  declareDependencies(projectDir, [
    { route: "std", root: STD_PKG_ROOT, packageName: "@play-rho/std" },
  ]);
}
