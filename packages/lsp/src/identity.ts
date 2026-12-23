/**
 * The startup self-check: the compiler's identity, hashed, against the hash
 * the server artifact recorded at build time.
 *
 * The artifact (this package's dist) records, during its build, a content
 * hash of the `@play-rho/compiler` tree it was built and type-checked
 * against. At startup the server recomputes the hash over the compiler it
 * actually resolved and compares. The check is INERT: a mismatch (a server
 * launched against a different compiler build than its artifact was made
 * with) logs a warning naming both hashes and the session goes on — the
 * server serves, it only says so. An unrecorded artifact (a bare `tsc`
 * build that skipped the record step) and an unresolvable compiler are
 * equally inert: nothing throws, nothing exits.
 *
 * Server-side only (fs, crypto): the playground-shared analysis modules
 * never import this file.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The record the build step writes (`tools/record-compiler-identity.mjs`). */
export interface CompilerIdentityRecord {
  compiler: string;
  version: string;
  hash: string;
}

/** What the self-check concluded, with the hashes it saw. */
export interface IdentityCheckResult {
  /** match | mismatch | the artifact records nothing | the compiler could not be hashed. */
  status: "match" | "mismatch" | "unrecorded" | "unavailable";
  recorded: CompilerIdentityRecord | undefined;
  actualHash: string | undefined;
}

/** The artifact's recorded identity, read from `dist`'s own directory. */
export function recordedCompilerIdentity(distDir: string): CompilerIdentityRecord | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(distDir, "compiler-identity.json"), "utf8");
  } catch {
    return undefined;
  }
  try {
    const record = JSON.parse(raw) as Partial<CompilerIdentityRecord>;
    if (
      typeof record.compiler !== "string" ||
      typeof record.version !== "string" ||
      typeof record.hash !== "string"
    ) {
      return undefined;
    }
    return { compiler: record.compiler, version: record.version, hash: record.hash };
  } catch {
    return undefined;
  }
}

/**
 * The content hash of a directory tree: every readable file, sorted by its
 * slash-normalized relative path, the path and the bytes feeding one sha256.
 * An unreadable entry is skipped (the hash is best-effort by the inert
 * law); a directory that cannot be listed answers undefined.
 */
export function hashTree(dir: string): string | undefined {
  const files: string[] = [];
  const walk = (base: string): boolean => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(base, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const child = join(base, entry.name);
      if (entry.isDirectory()) {
        if (!walk(child)) return false;
      } else if (entry.isFile()) {
        files.push(child);
      }
    }
    return true;
  };
  if (!walk(dir)) return undefined;
  files.sort((a, b) => a.localeCompare(b));
  const hash = createHash("sha256");
  for (const file of files) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      return undefined;
    }
    hash.update(relative(dir, file).split("\\").join("/"));
    hash.update(new Uint8Array([0]));
    hash.update(bytes);
  }
  return hash.digest("hex");
}

/**
 * The package root of the module the given module URL resolves to: the
 * nearest enclosing directory whose package.json names the package. Used
 * to locate `@play-rho/compiler`'s tree the way the running server loaded
 * it — the real resolution, not a guess from cwd.
 */
export function packageRootOf(packageJsonUrl: string, packageName: string): string | undefined {
  let dir = dirname(fileURLToPath(packageJsonUrl));
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown };
      if (manifest.name === packageName) return dir;
    } catch {
      // Not a package root (or unreadable): keep walking up.
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The compiler package root resolved the way THIS module resolves it, or
 * undefined: `import.meta.resolve` answers the main entry's URL (the ESM
 * resolver, so the import-only exports condition applies), then the
 * nearest enclosing package root — read straight from disk, so nothing
 * about the package's layout is assumed. */
export function resolveCompilerRoot(): string | undefined {
  let entry: string;
  try {
    entry = import.meta.resolve("@play-rho/compiler");
  } catch {
    return undefined;
  }
  return packageRootOf(entry, "@play-rho/compiler");
}

/** The compiler's dist tree, hashed now. */
export function computeCompilerHash(compilerRoot: string): string | undefined {
  let distDir = join(compilerRoot, "dist");
  try {
    statSync(distDir);
  } catch {
    // Some layouts ship sources without a dist; hash the package root.
    distDir = compilerRoot;
  }
  return hashTree(distDir);
}

/**
 * The self-check itself, inert on every path: the recorded hash against the
 * compiler this server resolved. `distDir` defaults to this module's own
 * compiled directory (the artifact's dist); `compilerRoot` defaults to the
 * resolution `@play-rho/compiler` answers here and now.
 */
export function selfCheckCompilerIdentity(
  opts: { distDir?: string; compilerRoot?: string } = {},
): IdentityCheckResult {
  const distDir = opts.distDir ?? dirname(fileURLToPath(import.meta.url));
  const recorded = recordedCompilerIdentity(distDir);
  if (recorded === undefined) return { status: "unrecorded", recorded: undefined, actualHash: undefined };
  const root = opts.compilerRoot ?? resolveCompilerRoot();
  if (root === undefined) return { status: "unavailable", recorded, actualHash: undefined };
  const actualHash = computeCompilerHash(root);
  if (actualHash === undefined) return { status: "unavailable", recorded, actualHash: undefined };
  return {
    status: actualHash === recorded.hash ? "match" : "mismatch",
    recorded,
    actualHash,
  };
}

/** The one-line voice the startup log (and the mismatch warning) carries. */
export function identityCheckMessage(result: IdentityCheckResult): string {
  switch (result.status) {
    case "match":
      return `rho-lsp compiler identity verified (@play-rho/compiler ${result.recorded?.version}, hash ${shortHash(result.actualHash)}).`;
    case "mismatch":
      return (
        `rho-lsp compiler identity mismatch: the artifact was built against @play-rho/compiler ` +
        `${result.recorded?.version} (hash ${shortHash(result.recorded?.hash)}) but resolved ` +
        `hash ${shortHash(result.actualHash)} — the session continues; restart the language server after rebuilding if answers look stale.`
      );
    case "unrecorded":
      return "rho-lsp compiler identity not recorded in this artifact (a bare tsc build); the self-check stays quiet.";
    case "unavailable":
      return `rho-lsp compiler identity could not be hashed (@play-rho/compiler ${result.recorded?.version} did not resolve to a readable tree); the session continues.`;
  }
}

function shortHash(hash: string | undefined): string {
  return hash === undefined ? "?" : hash.slice(0, 12);
}
