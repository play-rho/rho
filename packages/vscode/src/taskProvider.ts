/**
 * The `vscode`-speaking half of the rho task type: the TaskProvider that
 * surfaces project builds and tests in the task list (and resolves
 * `tasks.json` entries), plus the command handlers behind
 * `rho: Build Project` / `rho: Run Tests`.
 */
import { dirname } from "node:path";
import * as vscode from "vscode";
import {
  PROBLEM_MATCHER,
  PROBLEM_MATCHER_TEST,
  TASK_SOURCE,
  TASK_TYPE,
  asRhoDefinition,
  discoverTasksIn,
  manifestExistsAbove,
  taskArgs,
  taskGroup,
  taskName,
  type RhoTaskDefinition,
} from "./tasks.js";

/** The `rho.cli.path` value, read fresh on every use so settings changes apply at once. */
export function cliPathOf(): string {
  return vscode.workspace.getConfiguration("rho").get<string>("cli.path", "rho");
}

/** A `vscode.Task` for a definition, with the `$rho` problem matcher attached. */
export function makeTask(
  definition: RhoTaskDefinition,
  scope: vscode.WorkspaceFolder | vscode.TaskScope,
  cliPath: string,
  cwd?: string,
): vscode.Task {
  const folder =
    scope !== vscode.TaskScope.Global && scope !== vscode.TaskScope.Workspace && "uri" in scope
      ? scope
      : undefined;
  const workingDir = cwd ?? folder?.uri.fsPath;
  const execution = new vscode.ShellExecution(
    cliPath,
    taskArgs(definition),
    workingDir !== undefined ? { cwd: workingDir } : {},
  );
  const group = taskGroup(definition.command);
  const task = new vscode.Task(definition, scope, taskName(definition), TASK_SOURCE, execution, [
    PROBLEM_MATCHER,
    PROBLEM_MATCHER_TEST,
  ]);
  // `isDefault` cannot be set through the API (it stays a user-config
  // concern), so the group alone marks the tasks; README documents how to
  // bind Cmd+Shift+B.
  if (group === "build") {
    task.group = vscode.TaskGroup.Build;
  } else if (group === "test") {
    task.group = vscode.TaskGroup.Test;
  }
  task.detail =
    definition.file !== undefined
      ? `Single-file ${definition.command} of ${definition.file}`
      : "Project-wide (rho.toml found by walking up from the workspace folder)";
  return task;
}

/**
 * Provides `rho` tasks: project build/test where a manifest exists, one
 * build per top-level `.rho` file otherwise. `resolveTask` fills the shell
 * execution for `tasks.json` entries and for the statically contributed
 * defaults; a definition we do not understand resolves to undefined, which
 * makes VS Code report the task as invalid instead of running something
 * unintended.
 */
export class RhoTaskProvider implements vscode.TaskProvider {
  provideTasks(token?: vscode.CancellationToken): vscode.Task[] {
    const cliPath = cliPathOf();
    const tasks: vscode.Task[] = [];
    const folders = vscode.workspace.workspaceFolders ?? [];
    for (const folder of folders) {
      for (const definition of discoverTasksIn(folder.uri.fsPath)) {
        if (token?.isCancellationRequested) return tasks;
        tasks.push(makeTask(definition, folder, cliPath));
      }
    }
    return tasks;
  }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    const definition = asRhoDefinition(task.definition);
    if (definition === undefined) return undefined;
    const folder =
      task.scope !== undefined &&
      task.scope !== vscode.TaskScope.Global &&
      task.scope !== vscode.TaskScope.Workspace
        ? task.scope
        : vscode.workspace.workspaceFolders?.[0];
    if (folder === undefined) return undefined;
    return makeTask(definition, folder, cliPathOf());
  }
}

/**
 * The subcommands the run commands drive. `run` runs the program (a `rho
 * run` task, the project's entry or the focused file); build and test keep
 * their own commands.
 */
export type RunCommand = "build" | "test" | "run";

/**
 * Run the best task for a command (`rho: Build Project`, `rho: Run Tests`,
 * `rho: Run Project`). The folder is the one the user is looking at: the
 * active document's workspace folder in a multi-root workspace, the first
 * folder otherwise. A project task runs there when a manifest is reachable;
 * without one a bare subcommand is refused by the CLI, so the focused `.rho`
 * file becomes the target. Returns whether a task was started.
 */
export async function runRhoTask(command: RunCommand): Promise<boolean> {
  const activeDoc = vscode.window.activeTextEditor?.document;
  const singleFile =
    activeDoc?.languageId === "rho" && activeDoc.uri.scheme === "file"
      ? activeDoc.uri.fsPath
      : undefined;
  // The focused document's folder wins over the first workspace folder: in a
  // multi-root workspace `workspaceFolders[0]` is often not the project the
  // user is editing. A `.rho` file outside every folder stands alone.
  const folder =
    singleFile !== undefined
      ? vscode.workspace.getWorkspaceFolder(activeDoc!.uri) ?? undefined
      : vscode.workspace.workspaceFolders?.[0];

  if (folder === undefined && singleFile === undefined) {
    void vscode.window.showErrorMessage(
      command === "build"
        ? "rho: nothing to build — open a .rho file or a workspace folder."
        : command === "test"
          ? "rho: no tests to run — open a .rho file or a workspace folder."
          : "rho: nothing to run — open a .rho file or a workspace folder.",
    );
    return false;
  }

  // A project task only exists where the CLI can find a manifest (it walks
  // up from the folder, like the tasks.json paragraph documents); without
  // one, a bare subcommand is refused, and the focused file is the target.
  const hasProject =
    folder !== undefined && manifestExistsAbove(folder.uri.fsPath);
  const wantedFile =
    folder === undefined || !hasProject ? singleFile : undefined;
  // The task's file argument is resolved against the task's cwd (the folder),
  // so the workspace-relative spelling is preferred — except across roots
  // with colliding names, where the relative path is folder-prefixed and the
  // absolute path stays unambiguous.
  const wantedArg =
    wantedFile !== undefined && folder !== undefined
      ? relativeOrAbsolute(wantedFile, folder.uri.fsPath)
      : wantedFile;

  const tasks = await vscode.tasks.fetchTasks({ type: TASK_TYPE });
  const match = tasks.find((task) => {
    const def = asRhoDefinition(task.definition);
    if (def === undefined || def.command !== command || def.file !== wantedArg) {
      return false;
    }
    const scope =
      task.scope !== undefined &&
      task.scope !== vscode.TaskScope.Global &&
      task.scope !== vscode.TaskScope.Workspace &&
      "uri" in task.scope
        ? task.scope
        : undefined;
    // In a multi-root workspace the same file name can exist in several
    // folders: only a task scoped to the chosen folder — or one without a
    // folder scope — runs what the user is looking at.
    return scope === undefined || folder === undefined || scope.uri.fsPath === folder.uri.fsPath;
  });
  if (match !== undefined) {
    await vscode.tasks.executeTask(match);
    return true;
  }
  const definition: RhoTaskDefinition =
    wantedArg !== undefined ? { type: TASK_TYPE, command, file: wantedArg } : { type: TASK_TYPE, command };
  const task = makeTask(
    definition,
    folder ?? vscode.TaskScope.Workspace,
    cliPathOf(),
    folder === undefined && wantedFile !== undefined ? dirname(wantedFile) : undefined,
  );
  await vscode.tasks.executeTask(task);
  return true;
}

/** The workspace-relative spelling of `filePath` from `folderPath`, or the absolute one when relative is ambiguous. */
function relativeOrAbsolute(filePath: string, folderPath: string): string {
  const relative = vscode.workspace.asRelativePath(vscode.Uri.file(filePath), false);
  return relative.includes("/") ? filePath : relative;
}
