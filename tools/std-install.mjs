/**
 * The node_modules install the repo's CLI-driving tools compile against:
 * the `@play-rho/std` package (and any @rho-libs route named) linked under
 * the repo's own node_modules, the layout a workspace hoist leaves. The
 * CLI-driven legs give their projects a rho.toml that declares the routes;
 * the nearest node_modules walk answers the install from here. A tool
 * calls `ensureStdInstall()` once before its first CLI spawn.
 */

import { existsSync, mkdirSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const STD_PKG = join(REPO, "packages", "std");
const LIBS = join(REPO, "packages", "rho-libs");

/** The npm identity a route's install carries: @play-rho/std, @rho-libs/<route>. */
function identityOf(route) {
  return route === "std" ? "@play-rho/std" : `@rho-libs/${route}`;
}

/** The package checkout a route's install links to. */
function checkoutOf(route) {
  return route === "std" ? STD_PKG : join(LIBS, route);
}

/**
 * Link every named route under `<repo>/node_modules`, `std` included when
 * `routes` omits it. Existing links answer as they stand; a link whose
 * target vanished is refreshed.
 */
export function ensureStdInstall(routes = []) {
  const all = routes.includes("std") ? routes : ["std", ...routes];
  for (const route of all) {
    const scope = identityOf(route).slice(0, identityOf(route).indexOf("/"));
    const base = join(REPO, "node_modules", scope);
    const link = join(base, identityOf(route).slice(scope.length + 1));
    let healthy = false;
    try {
      healthy = statSync(link).isDirectory() && existsSync(join(link, "rho.toml"));
    } catch {
      healthy = false;
    }
    if (healthy) continue;
    mkdirSync(base, { recursive: true });
    try {
      symlinkSync(checkoutOf(route), link, "dir");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
}
