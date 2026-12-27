/**
 * The drift check: rho.toml's `[dependencies]` table, the project's
 * `package.json` dependencies entry and the lockfile, one agreement law.
 *
 * rho.toml is the rho dependency authority — every registry dependency the
 * table declares must be recorded where the package manager keeps its own
 * books, under the same npm package name and (modulo the workspace
 * protocol's own spelling) the same range:
 *
 * - `missing` — the table declares the package, package.json's
 *   `dependencies` does not carry it: a hand rho.toml edit without the
 *   install (or a `rho add` whose install was undone). The cure is the
 *   package manager's install, or `rho add <package>` which also rewrites
 *   nothing — the entry stands, the install is what is missing.
 * - `range` — both surfaces spell the package but with different ranges
 *   (a hand edit on either side). The cure is aligning the two (or
 *   `rho remove` + `rho add` again, which records what the install wrote).
 * - `linked` — package.json carries the package under a link spelling
 *   (`file:`, `workspace:`, `link:`, `portal:`) where rho.toml declares a
 *   registry range. The workspace surface is the author's; the check
 *   reports it rather than calling it drift.
 *
 * package.json may carry any number of npm entries rho.toml does not
 * declare — a mixed app's JS dependencies live there — and none of them is
 * drift. The check reads ONE direction only: the rho table must be
 * reflected in the npm books; npm's books are never read back as rho
 * routes. The lockfile is not parsed here: the package manager owns it,
 * and `rho add`'s install (the writer of all three surfaces) is what keeps
 * it agreeing — a package.json the check finds agreeing is the state the
 * install left.
 *
 * Pure string in, findings out: the caller reads the files and shows the
 * findings in its own voice.
 */

import type { ParsedDependency } from "./manifest.js";

/** One disagreement between the rho table and the npm books. */
export interface DependencyDrift {
  /** The import route the entry spells. */
  route: string;
  /** The npm package the entry names. */
  packageName: string;
  /** The range rho.toml records. */
  declared: string;
  /** What kind of disagreement this is. */
  kind: "missing" | "range" | "linked";
  /** The range package.json carries, for `range` and `linked`. */
  carried?: string;
}

/** The lockfile markers a repo may carry; `yarn.lock` is the one rho does not drive. */
export type LockfileState = "none" | "npm" | "pnpm" | "yarn";

/**
 * Compare one manifest's registry dependencies against a `package.json`
 * dependencies table (parsed, or the raw document's `dependencies` field).
 * Findings in manifest order — the table's own order, so a report reads
 * the way the author wrote the table.
 */
export function dependencyDrift(
  dependencies: ParsedDependency[],
  packageJsonDependencies: Record<string, string> | undefined,
): DependencyDrift[] {
  const carried = packageJsonDependencies ?? {};
  const findings: DependencyDrift[] = [];
  for (const dep of dependencies) {
    if (dep.kind !== "registry") continue;
    const name = dep.packageName ?? dep.key;
    const declared = dep.version ?? "";
    const range = carried[name];
    if (range === undefined) {
      findings.push({ route: dep.route, packageName: name, declared, kind: "missing" });
      continue;
    }
    if (range === declared) continue;
    // The workspace protocol's spelling names the range npm's publish
    // substitutes — the workspace surface's own convention, not drift.
    if (range.startsWith("workspace:")) continue;
    if (range.startsWith("file:") || range.startsWith("link:") || range.startsWith("portal:")) {
      findings.push({ route: dep.route, packageName: name, declared, kind: "linked", carried: range });
      continue;
    }
    findings.push({ route: dep.route, packageName: name, declared, kind: "range", carried: range });
  }
  return findings;
}

/**
 * The lockfile the project's books are kept in, from the directory's own
 * markers (not a walk — the lockfile lives beside the package.json the
 * dependencies ride). `none` names a project whose package.json no lock
 * commits; npm and pnpm are the managers `rho add` drives, and a
 * `yarn.lock` is named so the caller can refuse an install that would
 * desync it.
 */
export function lockfileStateOf(markers: {
  packageLock: boolean;
  pnpmLock: boolean;
  yarnLock: boolean;
}): LockfileState {
  if (markers.pnpmLock) return "pnpm";
  if (markers.packageLock) return "npm";
  if (markers.yarnLock) return "yarn";
  return "none";
}
