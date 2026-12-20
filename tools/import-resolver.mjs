/**
 * The disk resolver + builtin-std scopes the repo's tool tests compile with,
 * spelled once: an import candidate — always a file path (`x.rho`, or a
 * directory module's entry `x/mod.rho`) — resolves against the importing
 * file's directory, except a dependency-routed candidate, which arrives as a
 * rooted display path and resolves against its own root. A candidate that
 * answers nothing is a null, never an error: the candidate law probes both
 * module shapes and expects the misses.
 *
 * `stdScopes()` registers the toolchain's std exactly the way the CLI's
 * `singleFileScopes` does, so a test compiling `demo/tools/x/main.rho`
 * resolves `import "std/csv";` from the repo's std/ tree without spelling
 * the relative climb the tree retired.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const stdDir = join(root, "std");

/** The builtin `std` dependency over the repo's std tree, root scope first. */
export function stdScopes(dir = root) {
  return [{ dir, dependencies: [{ name: "std", root: stdDir, builtin: true }] }];
}

/**
 * The file one import candidate names: a ROOTED candidate — absolute, or
 * `./`-prefixed when the root spelled itself relative — reads as-is; an
 * as-written spelling resolves against the importing file's directory. The
 * compiler marks the two shapes apart, so a scope-root probe can never
 * answer under the importing file's own directory (and one module cannot
 * answer twice).
 */
export function resolverTarget(candidate, importingFile) {
  if (candidate.startsWith("/") || candidate.startsWith("./")) {
    return resolve(candidate);
  }
  return resolve(dirname(importingFile === "<root>" ? root : importingFile), candidate);
}

/** The disk resolver every tool test compiles with (see the module doc). */
export function diskResolver() {
  return (candidate, importingFile) => {
    const target = resolverTarget(candidate, importingFile);
    try {
      // A located answer: the display path actually read rides the source,
      // so one file answering under two candidate spellings counts as the
      // one module it is.
      return { source: readFileSync(target, "utf8"), display: target.split("\\").join("/") };
    } catch {
      return null;
    }
  };
}
