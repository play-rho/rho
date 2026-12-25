/**
 * The standard-library fixture the CLI's black-box tests compile against:
 * the `@play-rho/std` package declared the way a real consumer spells it —
 * the rho.toml entry plus the node_modules install (a symlink to this
 * repo's own checkout, the layout a workspace install leaves). The CLI's
 * manifest walk then routes `std/...` imports exactly as a user project's
 * build does: through the declared dependency, never through a toolchain
 * copy.
 */

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The std package's canonical checkout in this repo. */
export const STD_PKG_ROOT = fileURLToPath(new URL("../../../packages/std", import.meta.url));

/** The units root `std/...` imports route under: the package's source root. */
export const STD_UNITS_ROOT = join(STD_PKG_ROOT, "src");

/**
 * Install one declared dependency into `projectDir`: a symlink under its
 * node_modules (scope-aware) laid out exactly as npm leaves it.
 */
export function installPackage(projectDir, packageName, packageRoot) {
  const scope = packageName.includes("/") ? packageName.slice(0, packageName.indexOf("/")) : "";
  const base =
    scope !== "" ? join(projectDir, "node_modules", scope) : join(projectDir, "node_modules");
  mkdirSync(base, { recursive: true });
  const link = join(base, packageName.slice(scope === "" ? 0 : scope.length + 1));
  try {
    symlinkSync(packageRoot, link, "dir");
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  return link;
}

/**
 * Declare the standard library plus the @rho-libs packages named by
 * `routes` in `projectDir`: one `[dependencies]` entry and one install per
 * route, the whole table a consumer of those packages spells. Transitive
 * routes resolve from the same node_modules (the walk starts at each
 * install's own path), so a package whose rho.toml declares siblings needs
 * them spelled here too.
 */
export function declareWorkspace(projectDir, routes = []) {
  const packages = [{ route: "std", packageName: "@play-rho/std", root: STD_PKG_ROOT }];
  for (const route of routes) {
    packages.push({
      route,
      packageName: `@rho-libs/${route}`,
      root: join(STD_PKG_ROOT, "..", "rho-libs", route),
    });
  }
  const entries = packages.map(
    (dep) => `${dep.route} = { package = "${dep.packageName}", version = "^0.1.0" }`,
  );
  writeFileSync(
    join(projectDir, "rho.toml"),
    ["[package]", 'name = "std-consumer"', 'version = "0.1.0"', "", "[dependencies]", ...entries, ""].join("\n"),
  );
  for (const dep of packages) installPackage(projectDir, dep.packageName, dep.root);
}

/**
 * Declare the standard library in `projectDir`: the `[dependencies]` entry
 * (appended to `manifestLines` when given, else a whole manifest written)
 * and the install under its node_modules.
 */
export function declareStdDependency(projectDir) {
  installPackage(projectDir, "@play-rho/std", STD_PKG_ROOT);
  const entry = 'std = { package = "@play-rho/std", version = "^0.1.0" }';
  // A manifest the project already carries keeps its tables; the
  // [dependencies] section joins it (a section already there gains the
  // entry). Without one, the minimal manifest is written.
  let existing;
  try {
    existing = readFileSync(join(projectDir, "rho.toml"), "utf8");
  } catch {
    existing = null;
  }
  if (existing === null) {
    writeFileSync(
      join(projectDir, "rho.toml"),
      ["[package]", 'name = "std-consumer"', 'version = "0.1.0"', "", "[dependencies]", entry, ""].join("\n"),
    );
    return;
  }
  const lines = existing.split("\n");
  const at = lines.findIndex((line) => line.trim() === "[dependencies]");
  const withTable =
    at !== -1
      ? [...lines.slice(0, at + 1), entry, ...lines.slice(at + 1)].join("\n")
      : `${existing}${existing.endsWith("\n") ? "" : "\n"}\n[dependencies]\n${entry}\n`;
  writeFileSync(join(projectDir, "rho.toml"), withTable);
}
