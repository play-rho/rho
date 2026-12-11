/**
 * The rho.toml manifest and the project commands around it (`rho init`,
 * `rho new`, manifest-aware `rho build`/`rho run`/`rho test`, `rho package`).
 *
 * A manifest is optional: single-file commands (`rho build x.rho`) behave
 * exactly as before. When a command wants a project, the manifest is found by
 * walking up from the working directory, the way cargo does. Defaults are
 * forgiving — `name` defaults to the project directory's name, `version` to
 * `0.1.0`, `entry` to `src/main.rho` — while a key that is misspelled or
 * badly typed is a hard, positioned error, never a silent fallback.
 */

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseToml } from "./toml.js";

/** The parsed rho.toml, with defaults filled in and paths made absolute. */
export interface Manifest {
  /** Absolute directory containing rho.toml; every layout path hangs off it. */
  dir: string;
  /** Absolute path to the rho.toml itself. */
  filePath: string;
  /** The package name (explicit, or the project directory's name). */
  name: string;
  /** The package version (explicit, or `0.1.0`). */
  version: string;
  /** The entry file, relative to the manifest directory (`src/main.rho`). */
  entry: string;
}

/** Load failed: the message is the full `error: …` line to print. */
export class ManifestError extends Error {}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;

/** Look for rho.toml in `from` and each parent, up to the filesystem root. */
export function findManifest(from: string): string | null {
  let dir = resolve(from);
  for (;;) {
    const candidate = join(dir, "rho.toml");
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not here; keep walking.
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Parse and validate the manifest at `filePath`. Throws `ManifestError` with
 * a complete, user-facing message for every malformed case: bad TOML syntax
 * (with line and column), an unknown table or key, a value of the wrong type,
 * a name/version that cannot be used in file names, or an entry that escapes
 * the project directory.
 */
export function loadManifest(filePath: string): Manifest {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ManifestError(`failed to read '${filePath}': ${msg}`);
  }
  const parsed = parseToml(text);
  if (!parsed.ok) {
    const { line, column, message } = parsed.error;
    throw new ManifestError(`${filePath}:${line}:${column}: ${message}`);
  }
  const root = parsed.root;

  for (const key of Object.keys(root)) {
    if (key !== "package") {
      throw new ManifestError(
        `${filePath}: unknown table '[${key}]' — rho.toml only has a '[package]' table`,
      );
    }
  }

  const dir = dirname(filePath);
  const pkg = root["package"];
  if (pkg === undefined) {
    throw new ManifestError(`${filePath}: missing '[package]' table`);
  }
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
    throw new ManifestError(`${filePath}: '[package]' must be a table`);
  }

  let name = basename(dir);
  let version = "0.1.0";
  let entry = "src/main.rho";
  for (const key of Object.keys(pkg)) {
    const value = pkg[key];
    if (key === "name" || key === "version" || key === "entry") {
      if (typeof value !== "string") {
        throw new ManifestError(
          `${filePath}: '${key}' must be a quoted string, found ${
            typeof value === "boolean" ? "boolean" : typeof value === "number" ? "integer" : typeof value
          }`,
        );
      }
      if (key === "name") name = value;
      else if (key === "version") version = value;
      else entry = value;
    } else {
      throw new ManifestError(
        `${filePath}: unknown '[package]' key '${key}' — known keys: name, version, entry`,
      );
    }
  }

  if (!NAME_PATTERN.test(name)) {
    throw new ManifestError(
      `${filePath}: invalid package name '${name}' — use letters, digits, '.', '_' or '-', starting with a letter or digit`,
    );
  }
  if (!VERSION_PATTERN.test(version)) {
    throw new ManifestError(
      `${filePath}: invalid version '${version}' — use three numbers like '0.1.0' (optional -suffix)`,
    );
  }
  if (isAbsolute(entry) || entry.split(/[\\/]/).includes("..") || !entry.endsWith(".rho")) {
    throw new ManifestError(
      `${filePath}: invalid entry '${entry}' — the entry is a .rho path inside the project, relative to rho.toml`,
    );
  }

  return { dir, filePath, name, version, entry };
}

/**
 * The entry file's absolute path, checked to exist — the check the commands
 * that compile the entry (`rho build`, `rho run`, `rho package`) need;
 * manifest-only commands (`rho test`) deliberately do not.
 */
export function entryPath(manifest: Manifest): string {
  const path = join(manifest.dir, manifest.entry);
  if (!entryExists(path)) {
    throw new ManifestError(`${manifest.filePath}: entry '${manifest.entry}' does not exist`);
  }
  return path;
}

function entryExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Where a project's build output lives: `target/<name>/<name>.wasm`. */
export function buildArtifactPath(manifest: Manifest): string {
  return join(manifest.dir, "target", manifest.name, `${manifest.name}.wasm`);
}

/** Where `rho package` writes: `target/package/<name>-<version>.zip`. */
export function packageArchivePath(manifest: Manifest): string {
  return join(manifest.dir, "target", "package", `${manifest.name}-${manifest.version}.zip`);
}

/**
 * The three scaffold files `rho init` writes, as a map from
 * manifest-relative path to content. Exported so the tests can assert on the
 * exact bytes and the CLI can keep "write" and "kept" apart.
 */
export function scaffoldFiles(projectName: string): Record<string, string> {
  return {
    "rho.toml": [
      "[package]",
      `name = "${projectName}"`,
      'version = "0.1.0"',
      "",
      "# The program's entry file; the default is src/main.rho.",
      '# entry = "src/main.rho"',
      "",
    ].join("\n"),
    [join("src", "main.rho")]: [
      "fn main() -> i32 {",
      '  println("hello, world");',
      "  0",
      "}",
      "",
    ].join("\n"),
    ".gitignore": "/target\n",
  };
}

/**
 * A usable package name for a scaffold in `dir`: the directory's name with
 * anything outside the allowed alphabet replaced by '-', collapsed, and an
 * empty result rejected — a directory called `my app!` scaffolds `my-app`.
 */
export function scaffoldName(dir: string): string {
  const raw = basename(resolve(dir));
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  if (!NAME_PATTERN.test(cleaned)) {
    throw new ManifestError(
      `cannot derive a package name from '${raw}' — pass a project directory whose name works as a package name`,
    );
  }
  return cleaned;
}

/**
 * True when `candidate` (already resolved) is `manifest.dir` itself or lives
 * under it — the guard that keeps a bad entry path from reaching outside.
 */
export function isInsideProject(manifest: Manifest, candidate: string): boolean {
  const rel = relative(manifest.dir, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(`..${sep}`);
}
