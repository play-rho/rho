/**
 * The disk resolver + builtin-std scopes the repo's tool tests compile with,
 * spelled once: an import candidate — always a file path (`x.rho`, or a
 * directory module's entry `x/mod.rho`) — resolves against the importing
 * file's directory, except a dependency-routed candidate, which arrives as a
 * rooted display path and resolves against its own root. A candidate that
 * answers nothing is a null, never an error: the candidate law probes both
 * module shapes and expects the misses.
 *
 * The directory-module law rides the same answer shape the CLI's own disk
 * resolver spells (packages/cli/src/embed.ts): a probe whose FILE NAME is
 * the entry — `mod.rho`, exact — answers the whole directory module
 * (ResolvedModule): the entry plus its sibling units, sorted, each `*.rho`
 * directly under the entry's directory, the `*.test.rho` drivers excluded.
 * A string answer for such a probe would hide the siblings from the
 * namespace merge — the entry's bare references to its siblings' names
 * would not resolve — so a disk host always enumerates.
 *
 * `stdScopes()` registers the repo's whole dependency table exactly the way
 * the CLI's `singleFileScopes` does — the builtin std over the repo's std/
 * tree plus every @rho-libs package over its own root — so a test compiling
 * `demo/tools/x/main.rho` resolves `import "std/csv";` and
 * `import "csv/csv";` alike without spelling the relative climb the tree
 * retired. The resolver pulls only the modules the program actually
 * imports, so the wide table is the honest spelling of "the repo's packages".
 */
import { basename, dirname, join, resolve } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { repoDependencyTable, STD_ROOT as stdDir } from "./package-catalog.mjs";

export const root = fileURLToPath(new URL("../", import.meta.url));
export { stdDir };

/** The repo's dependency table, root scope first. */
export function stdScopes(dir = root) {
  return [{ dir, dependencies: repoDependencyTable() }];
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

/** The file's text, or null when it cannot be read. */
function readFileOrNull(candidate) {
  try {
    return readFileSync(candidate, "utf8");
  } catch {
    return null;
  }
}

/**
 * One import candidate's answer under the module law: a located source
 * (`{ source, display }`) for a file module, the whole directory module
 * (`{ entry, files }`) for an entry probe, null when nothing answers. The
 * display path is the one actually read, forward-slashed — one file answering
 * under two candidate spellings counts as the one module it is.
 */
export function resolveCandidate(candidate, importingFile) {
  const target = resolverTarget(candidate, importingFile);
  const slashed = target.split("\\").join("/");
  // The directory-entry probe is the candidate whose FILE NAME is the
  // entry — `mod.rho`, exact. A suffix test would read every unit whose
  // stem ends in "mod" (`lonemod.rho`) as an entry and enumerate its whole
  // directory into the module's namespace.
  if (basename(target) !== "mod.rho") {
    const source = readFileOrNull(target);
    return source === null ? null : { source, display: slashed };
  }
  const entry = readFileOrNull(target);
  if (entry === null) return null;
  const dir = dirname(target);
  const files = [{ path: slashed, source: entry }];
  let siblings;
  try {
    siblings = readdirSync(dir, { withFileTypes: true })
      .filter(
        (entry2) =>
          entry2.isFile() &&
          entry2.name.endsWith(".rho") &&
          entry2.name !== "mod.rho" &&
          !entry2.name.endsWith(".test.rho"),
      )
      .map((entry2) => entry2.name)
      .sort();
  } catch {
    siblings = [];
  }
  for (const name of siblings) {
    const source = readFileOrNull(join(dir, name));
    if (source !== null) files.push({ path: `${slashed}/${name}`, source });
  }
  return { entry: slashed, files };
}

/** The disk resolver every tool test compiles with (see the module doc). */
export function diskResolver() {
  return resolveCandidate;
}
