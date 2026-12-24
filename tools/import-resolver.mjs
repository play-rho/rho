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
 * directly under the entry's directory, plus each sub-module's tree (a
 * subdirectory holding its own `mod.rho` — the namespace merge the
 * cut-and-paste law needs), the `*.test.rho` drivers excluded, and a probe
 * nested inside another directory module answering that tree without the
 * enclosing entries. A string answer for such a probe would hide the
 * siblings from the namespace merge — the entry's bare references to its
 * siblings' names would not resolve — so a disk host always enumerates.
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
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { repoDependencyTable, STD_ROOT as stdDir } from "./package-catalog.mjs";

export const root = fileURLToPath(new URL("../", import.meta.url));
export { stdDir };

/** The repo's dependency table, root scope first. */
export function stdScopes(dir = join(root, "tools")) {
  // The default scope dir is deliberately NOT the repository root: the root
  // carries the legacy `std/` tree beside the std dependency's root, and a
  // scope dir holding a physical `std/` would answer a routed import from
  // both locations — the ambiguity error. The routes resolve through the
  // table; the driver's own relative imports ride its own directory.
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
 *
 * The entry probe answers the whole module tree: the entry first, then the
 * siblings sorted, each `*.rho` directly under the entry's directory, then
 * each sub-module's tree (a subdirectory holding its own `mod.rho`) — the
 * module's whole namespace merges, so a directory-module split is cut and
 * paste. A directory without `mod.rho` is a plain folder of file modules and
 * stays outside; the `*.test.rho` drivers stay outside (they are roots
 * `rho test` runs, never units an import merges). A probe nested inside
 * another directory module (a sub-module import) answers the enclosing
 * module's tree WITHOUT the enclosing entries — the enclosing namespace
 * minus the entries above it, the namespace the sub-module's own files
 * speak.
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
  const files = [{ path: slashed, source: entry }];
  // The topmost enclosing directory module: a nested probe (a sub-module)
  // walks that tree with the enclosing entries left out.
  const probeDir = dirname(target);
  let top = probeDir;
  for (;;) {
    const parent = dirname(top);
    if (parent === top || !existsSync(join(parent, "mod.rho"))) break;
    top = parent;
  }
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of entries) {
      const child = join(dir, item.name);
      if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
        if (item.name === "mod.rho" && (dir === top || child === target)) continue;
        const source = readFileOrNull(child);
        if (source !== null) files.push({ path: child.split("\\").join("/"), source });
      } else if (item.isDirectory() && existsSync(join(child, "mod.rho"))) {
        walk(child);
      }
    }
  };
  walk(top);
  return { entry: slashed, files };
}

/** The disk resolver every tool test compiles with (see the module doc). */
export function diskResolver() {
  return resolveCandidate;
}
