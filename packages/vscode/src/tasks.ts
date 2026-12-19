/**
 * The `rho` task type: build, check, test and fmt tasks running the rho CLI,
 * with the contributed `$rho` problem matcher turning the compiler's
 * `file:line:col: error[CODE]: message` stderr output — and `rho test`'s
 * `✘ file — reason at file:line:col` failure lines — into Problems-panel
 * entries. Kept free of the `vscode` module entirely, so the helpers are
 * unit-tested headless; the `vscode`-speaking provider class lives in
 * `./taskProvider.js`.
 */
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** The task type this extension owns, as contributed to VS Code. */
export const TASK_TYPE = "rho";

/** The task source shown in the task list (grouped under "rho"). */
export const TASK_SOURCE = "rho";

/** The problem matcher labels contributed in package.json. */
export const PROBLEM_MATCHER = "$rho";
export const PROBLEM_MATCHER_TEST = "$rho-test";

/** The rho subcommands a task may run. */
export type RhoCommand = "build" | "check" | "test" | "fmt" | "run";

/** The shape of a `tasks.json` entry: `{ "type": "rho", "command": "build" }`. */
export interface RhoTaskDefinition {
  type: typeof TASK_TYPE;
  command: RhoCommand;
  /** An explicit .rho file argument; without one the command runs project-wide. */
  file?: string;
  /** Extra arguments appended after the subcommand. */
  args?: string[];
}

export function isRhoCommand(value: unknown): value is RhoCommand {
  return value === "build" || value === "check" || value === "test" || value === "fmt" || value === "run";
}

/** Whether a definition looks like one of ours (the type discriminator checked first). */
export function asRhoDefinition(definition: unknown): RhoTaskDefinition | undefined {
  if (typeof definition !== "object" || definition === null) return undefined;
  const candidate = definition as { type?: unknown; command?: unknown; file?: unknown; args?: unknown };
  if (candidate.type !== TASK_TYPE || !isRhoCommand(candidate.command)) return undefined;
  return {
    type: TASK_TYPE,
    command: candidate.command,
    ...(typeof candidate.file === "string" && candidate.file.length > 0 ? { file: candidate.file } : {}),
    ...(Array.isArray(candidate.args) && candidate.args.every((a) => typeof a === "string")
      ? { args: candidate.args as string[] }
      : {}),
  };
}

/** The task's display name: `rho build`, `rho build main.rho`, `rho test`. */
export function taskName(definition: RhoTaskDefinition): string {
  return `rho ${definition.command}${definition.file !== undefined ? ` ${definition.file}` : ""}`;
}

/** The CLI arguments for a definition, in execution order. */
export function taskArgs(definition: RhoTaskDefinition): string[] {
  return [definition.command, ...(definition.file !== undefined ? [definition.file] : []), ...(definition.args ?? [])];
}

/** The task group a command belongs to (build, test), or undefined. */
export function taskGroup(command: RhoCommand): "build" | "test" | undefined {
  if (command === "build" || command === "run") return "build";
  if (command === "test") return "test";
  return undefined;
}

/**
 * Whether a `rho.toml` manifest is reachable from `folderPath`: the folder
 * itself or any directory above it (the CLI finds the manifest by walking
 * up, so a workspace folder nested inside a bigger project still counts as
 * a project). A bare subcommand refuses without one, so the run/build/test
 * commands fall back to the active file when this answers false.
 */
export function manifestExistsAbove(folderPath: string): boolean {
  let current = folderPath;
  while (true) {
    if (existsSync(join(current, "rho.toml"))) {
      return true;
    }
    const parent = dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}

/**
 * The tasks provided for one workspace folder: project tasks when a
 * `rho.toml` manifest is present (the CLI walks up for it), otherwise a
 * single-file build task per top-level `.rho` file — plus, without a
 * manifest, the bare `rho test` task when `*.test.rho` suites exist under
 * the folder (the CLI's own search: `rho test` with no paths runs every
 * suite under the current directory, manifest or not, and refuses when
 * none exists — so the task is offered only when the run would find one).
 */
export function discoverTasksIn(folderPath: string): RhoTaskDefinition[] {
  if (existsSync(join(folderPath, "rho.toml"))) {
    return [
      { type: TASK_TYPE, command: "build" },
      { type: TASK_TYPE, command: "test" },
    ];
  }
  const rhoFiles = existsSync(folderPath)
    ? readdirSync(folderPath, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".rho"))
        .map((entry) => entry.name)
        .sort()
    : [];
  const tasks: RhoTaskDefinition[] = rhoFiles.map((file) => ({
    type: TASK_TYPE,
    command: "build" as const,
    file,
  }));
  if (hasTestSuiteIn(folderPath)) {
    tasks.push({ type: TASK_TYPE, command: "test" });
  }
  return tasks;
}

/**
 * Whether any `*.test.rho` file exists under `folderPath`, searched
 * recursively like the CLI's bare `rho test` search. Tool directories that
 * can never hold tests are skipped, so a node_modules tree cannot slow the
 * task list down.
 */
export function hasTestSuiteIn(folderPath: string): boolean {
  const skip = new Set(["node_modules", ".git", "target", ".vscode"]);
  const walk = (dir: string): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false; // a directory that vanished or cannot be read has no suites
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".test.rho")) return true;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !skip.has(entry.name)) {
        if (walk(join(dir, entry.name))) return true;
      }
    }
    return false;
  };
  return existsSync(folderPath) && walk(folderPath);
}
