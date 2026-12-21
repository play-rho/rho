/**
 * The disk resolver the compiler's std-backed tests compile with: the module
 * law's answer over a real tree. A file module answers a located source; a
 * directory module's entry probe (`x/mod.rho`) answers the WHOLE module —
 * the entry first, then its sibling units sorted, then each sub-module's
 * tree (a subdirectory holding its own `mod.rho`) — because the module's
 * namespace merges across those files and a bare string answer would read
 * one unit's entry as the whole module, dropping its siblings. The
 * `*.test.rho` drivers stay outside (they are roots `rho test` runs, never
 * units an import merges), and a probe nested inside another directory
 * module (a sub-module import) answers the enclosing tree without the
 * entries above it.
 *
 * `gate` restricts which rooted paths answer at all — a std-root test keeps
 * a same-named file under the project from becoming a second resolution.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { ProjectOptions } from "../src/index.js";

const slashed = (p: string): string => p.split("\\").join("/");

export function diskModuleResolver(
  gate?: (rooted: string) => boolean,
): NonNullable<ProjectOptions["resolve"]> {
  return (candidate, importingFile) => {
    // Two candidate shapes arrive, and the compiler marks them apart: a
    // scope or dependency root's joined display reads as-is (absolute, or
    // `./`-prefixed when the root spelled itself relative), while an
    // as-written spelling resolves against the importing file's directory.
    const rooted =
      candidate.startsWith("/") || candidate.startsWith("./")
        ? resolve(candidate)
        : resolve(dirname(importingFile === "<root>" ? process.cwd() : importingFile), candidate);
    if (gate !== undefined && !gate(rooted)) return null;
    // The directory-entry probe is the candidate whose FILE NAME is the
    // entry — `mod.rho`, exact. A suffix test would read every unit whose
    // stem ends in "mod" as an entry.
    if (basename(rooted) !== "mod.rho") {
      try {
        return { source: readFileSync(rooted, "utf8"), display: slashed(rooted) };
      } catch {
        return null;
      }
    }
    const source = readEntry(rooted);
    if (source === null) return null;
    const files: Array<{ path: string; source: string }> = [{ path: slashed(rooted), source }];
    // The topmost enclosing directory module: a nested probe (a sub-module)
    // walks that tree with the enclosing entries left out.
    const probeDir = dirname(rooted);
    let top = probeDir;
    for (;;) {
      const parent = dirname(top);
      if (parent === top || !existsSync(join(parent, "mod.rho"))) break;
      top = parent;
    }
    const walk = (dir: string): void => {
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
          if (item.name === "mod.rho" && (dir === top || child === rooted)) continue;
          try {
            files.push({ path: slashed(child), source: readFileSync(child, "utf8") });
          } catch {
            // An unreadable sibling stays outside the namespace.
          }
        } else if (item.isDirectory() && existsSync(join(child, "mod.rho"))) {
          walk(child);
        }
      }
    };
    walk(top);
    return { entry: slashed(rooted), files };
  };
}

/** The file's text, or null when it cannot be read. */
function readEntry(candidate: string): string | null {
  try {
    return readFileSync(candidate, "utf8");
  } catch {
    return null;
  }
}
