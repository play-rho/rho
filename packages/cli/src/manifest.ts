/**
 * The rho.toml manifest and the project commands around it (`rho init`,
 * `rho new`, manifest-aware `rho build`/`rho run`/`rho test`, `rho package`).
 *
 * A manifest is optional: single-file commands (`rho build x.rho`) behave
 * exactly as before. When a command wants a project, the manifest is found by
 * walking up from the working directory, the way cargo does. Defaults are
 * forgiving — `name` defaults to the project directory's name, `version` to
 * `0.1.0`, `entry` to `src/main.rho`, and the optional `[build]` section to
 * trap-mode OOM reporting with one initial memory page and no cap — while a
 * key that is misspelled or badly typed is a hard, positioned error, never a
 * silent fallback.
 */

import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseToml, TomlValue } from "./toml.js";

/**
 * The `[build]` section of rho.toml, resolved: the build-time emit options
 * (see `EmitOptions` in @play-rho/compiler) with defaults filled in. The
 * command-line flags (`--initial-pages` and friends) override its keys.
 */
export interface BuildConfig {
  /** How a failed memory grow reports: the trap record (`"trap"`) or the imported `rho.oom` (`"hook"`). */
  oom: "trap" | "hook";
  /**
   * Initial linear memory in 64 KiB pages; absent: the compiler auto-fits the
   * initial size to the module's static data (a literal-heavy module no longer
   * needs the page count spelled out).
   */
  initialPages?: number;
  /** Maximum linear memory in 64 KiB pages; absent: memory grows unbounded. */
  maxPages?: number;
  /** Fixed-size mode: the maximum is pinned at the initial size, growth takes the OOM path. */
  fixedMemory: boolean;
  /**
   * The call-depth limit, spelled as the `depth-limit` key: a positive
   * integer (the compiler's default is 5000), or 0 to disable the check
   * entirely — TOML has no spelling for the compiler API's `false`, so 0 is
   * the one documented way to turn the check off. Absent: the compiler's
   * default applies.
   */
  depthLimit?: number;
  /** The module's name, written into the wasm `name` section; absent: none written. */
  moduleName?: string;
  /**
   * Generate TypeScript declarations next to the module: `rho build` writes
   * `<output>.d.ts` from the module's `rho_abi` section, and `rho package`
   * ships the declarations in the archive. Absent or false: none.
   */
  dts?: boolean;
}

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
  /** The resolved `[build]` section: memory shape and OOM reporting. */
  build: BuildConfig;
}

/** Load failed: the message is the full `error: …` line to print. */
export class ManifestError extends Error {}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;

/** The wasm memory-limit range: pages are 64 KiB, the limit field is 16-bit. */
const MAX_PAGES = 65536;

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
    if (key !== "package" && key !== "build") {
      throw new ManifestError(
        `${filePath}: unknown table '[${key}]' — rho.toml only has '[package]' and '[build]' tables`,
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
  let build: BuildConfig = { oom: "trap", fixedMemory: false };
  for (const key of Object.keys(pkg)) {
    const value = pkg[key];
    if (key === "name" || key === "version" || key === "entry") {
      if (typeof value !== "string") {
        throw new ManifestError(`${filePath}: '${key}' must be a quoted string, found ${typeName(value)}`);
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

  const rawBuild = root["build"];
  if (rawBuild !== undefined) {
    if (typeof rawBuild !== "object" || rawBuild === null || Array.isArray(rawBuild)) {
      throw new ManifestError(`${filePath}: '[build]' must be a table`);
    }
    build = parseBuildSection(filePath, rawBuild);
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

  return { dir, filePath, name, version, entry, build };
}

/** The name of a parsed TOML value's type, as the manifest's type errors print it. */
function typeName(value: TomlValue | undefined): string {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "integer";
  if (typeof value === "object") return "table";
  return typeof value;
}

/**
 * One page-count key of `[build]` (`initial-pages`, `max-pages`): an integer
 * in the wasm memory-limit range 1..65536, or a positioned `ManifestError`
 * naming the key and the constraint.
 */
function parsePagesValue(filePath: string, key: string, value: TomlValue | undefined): number {
  if (typeof value !== "number") {
    throw new ManifestError(`${filePath}: '${key}' must be an integer, found ${typeName(value)}`);
  }
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGES) {
    throw new ManifestError(
      `${filePath}: invalid ${key} '${value}' — must be an integer from 1 to ${MAX_PAGES}`,
    );
  }
  return value;
}

/**
 * The `[build]` table: build-time emit options the compiler shapes the
 * module's linear memory and OOM reporting with (see `EmitOptions` in
 * @play-rho/compiler). Every key is optional; unknown or badly typed keys are
 * hard errors naming the key, and the cross-key laws (a maximum at least the
 * initial size; `fixed-memory` only with no other maximum) are checked here,
 * so the compiler never sees a combination it would reject.
 */
function parseBuildSection(filePath: string, table: Record<string, TomlValue | undefined>): BuildConfig {
  const build: BuildConfig = { oom: "trap", fixedMemory: false };
  let maxPages: number | undefined;
  for (const key of Object.keys(table)) {
    const value = table[key];
    if (key === "oom") {
      if (typeof value !== "string") {
        throw new ManifestError(`${filePath}: 'oom' must be a quoted string, found ${typeName(value)}`);
      }
      if (value !== "trap" && value !== "hook") {
        throw new ManifestError(`${filePath}: invalid oom '${value}' — use "trap" or "hook"`);
      }
      build.oom = value;
    } else if (key === "initial-pages") {
      build.initialPages = parsePagesValue(filePath, "initial-pages", value);
    } else if (key === "max-pages") {
      maxPages = parsePagesValue(filePath, "max-pages", value);
    } else if (key === "fixed-memory") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${filePath}: 'fixed-memory' must be true or false, found ${typeName(value)}`,
        );
      }
      build.fixedMemory = value;
    } else if (key === "module-name") {
      if (typeof value !== "string") {
        throw new ManifestError(
          `${filePath}: 'module-name' must be a quoted string, found ${typeName(value)}`,
        );
      }
      build.moduleName = value;
    } else if (key === "depth-limit") {
      if (typeof value !== "number") {
        throw new ManifestError(
          `${filePath}: 'depth-limit' must be an integer, found ${typeName(value)}`,
        );
      }
      // 0 disables the call-depth check (TOML has no spelling for the
      // compiler API's `false`); anything above i32::MAX could never be a
      // limit the prologue's compare carries.
      if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) {
        throw new ManifestError(
          `${filePath}: invalid depth-limit '${value}' — must be an integer from 0 to 2147483647 (0 disables the check)`,
        );
      }
      build.depthLimit = value;
    } else if (key === "dts") {
      if (typeof value !== "boolean") {
        throw new ManifestError(
          `${filePath}: 'dts' must be true or false, found ${typeName(value)}`,
        );
      }
      build.dts = value;
    } else {
      throw new ManifestError(
        `${filePath}: unknown '[build]' key '${key}' — known keys: oom, initial-pages, max-pages, fixed-memory, depth-limit, module-name, dts`,
      );
    }
  }
  // With no explicit initial-pages the compiler auto-fits and validates the
  // maximum against the effective initial itself; these cross-key laws only
  // constrain what the manifest spelled out.
  if (build.initialPages !== undefined && maxPages !== undefined && maxPages < build.initialPages) {
    throw new ManifestError(
      `${filePath}: invalid max-pages '${maxPages}' — must be at least initial-pages (${build.initialPages})`,
    );
  }
  if (
    build.fixedMemory &&
    maxPages !== undefined &&
    build.initialPages !== undefined &&
    maxPages !== build.initialPages
  ) {
    throw new ManifestError(
      `${filePath}: invalid fixed-memory — it pins the memory maximum at initial-pages (${build.initialPages}), but 'max-pages' is ${maxPages} — drop 'max-pages' or set it to ${build.initialPages}`,
    );
  }
  // Fixed mode pins the maximum at the initial size, so no maximum is carried.
  if (!build.fixedMemory && maxPages !== undefined) build.maxPages = maxPages;
  return build;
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
      "# Build-time memory and out-of-memory reporting; every key is optional.",
      "# [build]",
      '# How a failed memory grow reports: "trap" (the default) fills the trap',
      '# record and traps; "hook" imports rho.oom and throws RhoOOM instead.',
      '# oom = "trap"',
      "# Linear memory in 64 KiB pages: the initial size (1..65536, default 1).",
      "# initial-pages = 1",
      "# The maximum in pages, at least initial-pages; absent, memory grows",
      "# unbounded.",
      "# max-pages = 16",
      "# true pins the maximum at initial-pages: memory never grows.",
      "# fixed-memory = false",
      "# The call-depth check's limit (default 5000): a function prologue traps",
      "# when the call depth passes it. 0 disables the check entirely.",
      "# depth-limit = 5000",
      "# The module's name, written into the wasm name section for profilers.",
      '# module-name = "hello"',
      "# Write TypeScript declarations for the module's exported functions next",
      "# to it (<name>.d.ts); rho package ships them in the archive.",
      "# dts = false",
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
