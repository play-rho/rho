/**
 * The node_modules install the repo's CLI-driving tools compile against:
 * the `@play-rho/std` package (and any @rho-libs route named) linked under
 * the repo's own node_modules, the layout a workspace hoist leaves. The
 * CLI-driven legs give their projects a rho.toml that declares the routes;
 * the nearest node_modules walk answers the install from here. A tool
 * calls `ensureStdInstall()` once before its first CLI spawn.
 *
 * The health law answers the nearest-walk hazard: a manifest resolution
 * takes the FIRST `node_modules/<name>` on the way up from the project, so
 * when this checkout's own install lacks a route — a worktree installed
 * before the library landed, a route `pnpm install` never hoists because
 * the root package.json does not name it — the walk silently continues
 * into a parent checkout's node_modules and compiles THAT tree's sources
 * under this checkout's name. A link is therefore healthy only when it
 * resolves to THIS checkout's own package directory; a link answering a
 * sibling checkout, a dangling one, a shadowing real directory, and a
 * missing one are all replaced, never trusted. tools/workspace-links.test.mjs
 * pins the law and the nearest-walk invariant over the repo's declared
 * routes.
 */

import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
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
 * `routes` omits it. A link that already resolves to this checkout's own
 * package answers as it stands; anything else — a foreign target, a
 * dangling target, a vanished target, a real directory shadowing the
 * workspace layout — is replaced with the checkout's own link.
 */
export function ensureStdInstall(routes = []) {
  const all = routes.includes("std") ? routes : ["std", ...routes];
  for (const route of all) {
    const scope = identityOf(route).slice(0, identityOf(route).indexOf("/"));
    const base = join(REPO, "node_modules", scope);
    const link = join(base, identityOf(route).slice(scope.length + 1));
    const checkout = checkoutOf(route);
    let healthy = false;
    try {
      healthy =
        existsSync(join(checkout, "rho.toml")) &&
        realpathSync(link) === realpathSync(checkout);
    } catch {
      healthy = false;
    }
    if (healthy) continue;
    mkdirSync(base, { recursive: true });
    // rmSync over the link path: a symlink unlinks, a shadowing real
    // directory (itself the broken state — the workspace layout owns this
    // path) removes, a missing entry answers to force. The symlink that
    // follows always names this checkout's own directory.
    rmSync(link, { force: true, recursive: true });
    try {
      symlinkSync(checkout, link, "dir");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
}
