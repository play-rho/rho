/**
 * The rho task type: the pure definition/argument helpers against real
 * workspace layouts (a project with a rho.toml manifest, a bare folder of
 * .rho files, an empty folder), the provider class against a fake VS Code
 * API, and the contributed `$rho` problem matcher against the REAL rho CLI
 * — a failing `rho build` and a failing `rho test` produce the exact lines
 * the matcher must map to Problems-panel entries, and a passing build must
 * produce none.
 *
 * Run `pnpm build` first: the extension modules and the CLI are loaded from
 * their build output.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import Module, { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const CLI = join(HERE, "..", "cli", "dist", "cli.js");
const require = createRequire(import.meta.url);

/**
 * The task modules import "vscode" at load; a minimal stand-in (the same
 * trick `extension.test.mjs` uses) satisfies it and records what the
 * provider creates.
 */
const fakeVscode = {
  StatusBarAlignment: { Left: 1, Right: 2 },
  TaskGroup: { Build: { kind: "build" }, Test: { kind: "test" } },
  TaskScope: { Global: 1, Workspace: 2 },
  Uri: {
    file: (filePath) => ({ scheme: "file", fsPath: filePath, toString: () => `file://${filePath}` }),
  },
  ShellExecution: class ShellExecution {
    constructor(command, args, options) {
      Object.assign(this, { command, args, options });
    }
  },
  Task: class Task {
    constructor(definition, scope, name, source, execution, problemMatchers) {
      Object.assign(this, { definition, scope, name, source, execution, problemMatchers });
    }
  },
  window: {
    activeTextEditor: undefined,
    showErrorMessage: async (message) => {
      fakeVscode.window.lastErrorMessage = message;
      return undefined;
    },
    lastErrorMessage: undefined,
  },
  workspace: {
    workspaceFolders: undefined,
    getWorkspaceFolder: (uri) =>
      (fakeVscode.workspace.workspaceFolders ?? []).find(
        (folder) => uri.fsPath === folder.uri.fsPath || uri.fsPath.startsWith(folder.uri.fsPath + "/"),
      ),
    // The real rule the fallback relies on: the path relative to the owning
    // folder, prefixed with the folder's name only when the same relative
    // path exists in more than one folder (an ambiguous spelling).
    asRelativePath: (uri) => {
      const folders = fakeVscode.workspace.workspaceFolders ?? [];
      const owner = folders.find(
        (folder) => uri.fsPath === folder.uri.fsPath || uri.fsPath.startsWith(folder.uri.fsPath + "/"),
      );
      if (owner === undefined) return uri.fsPath;
      const { relative, join } = require("node:path");
      const { existsSync } = require("node:fs");
      const rel = relative(owner.uri.fsPath, uri.fsPath);
      const ambiguous = folders.filter((folder) => existsSync(join(folder.uri.fsPath, rel))).length > 1;
      return ambiguous ? join(owner.name, rel) : rel;
    },
    getConfiguration: () => ({ get: (key, fallback) => (key === "cli.path" ? fakeVscode.cliPath ?? fallback : fallback) }),
  },
  tasks: {
    fetchTasks: async () => [],
    executeTask: async (task) => {
      fakeVscode.tasks.executed.push(task);
    },
    executed: [],
  },
  cliPath: undefined,
};
const originalLoad = Module._load;
Module._load = function patched(request, ...rest) {
  return request === "vscode" ? fakeVscode : originalLoad.call(this, request, ...rest);
};

// Loaded with the patch in place (this file runs in its own node --test process).
const {
  asRhoDefinition,
  discoverTasksIn,
  manifestExistsAbove,
  taskArgs,
  taskName,
  TASK_TYPE,
  PROBLEM_MATCHER,
  PROBLEM_MATCHER_TEST,
} = require("../dist/tasks.js");
const { RhoTaskProvider, makeTask, runRhoTask } = require("../dist/taskProvider.js");
const manifest = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));

describe("rho task definitions", () => {
  it("builds names and CLI arguments from a definition", () => {
    assert.equal(taskName({ type: TASK_TYPE, command: "build" }), "rho build");
    assert.equal(taskName({ type: TASK_TYPE, command: "build", file: "main.rho" }), "rho build main.rho");
    assert.equal(taskName({ type: TASK_TYPE, command: "test" }), "rho test");
    assert.deepEqual(taskArgs({ type: TASK_TYPE, command: "build" }), ["build"]);
    assert.deepEqual(taskArgs({ type: TASK_TYPE, command: "build", file: "m.rho" }), ["build", "m.rho"]);
    assert.deepEqual(taskArgs({ type: TASK_TYPE, command: "test", args: ["--wasmtime"] }), ["test", "--wasmtime"]);
    assert.deepEqual(taskArgs({ type: TASK_TYPE, command: "run", file: "a.rho", args: ["--dts"] }), ["run", "a.rho", "--dts"]);
  });

  it("accepts only well-formed definitions of its own type", () => {
    assert.equal(asRhoDefinition({ type: "rho", command: "build" })?.command, "build");
    assert.equal(asRhoDefinition({ type: "shell", command: "build" }), undefined, "a foreign type is not ours");
    assert.equal(asRhoDefinition({ type: "rho", command: "rm -rf" }), undefined, "an unknown subcommand is not ours");
    assert.equal(asRhoDefinition({ type: "rho" }), undefined, "a missing command is not ours");
    assert.equal(asRhoDefinition(null), undefined);
    assert.equal(asRhoDefinition({ type: "rho", command: "build", file: "x.rho" })?.file, "x.rho");
    assert.equal(asRhoDefinition({ type: "rho", command: "build", file: "" })?.file, undefined, "an empty file is dropped");
    assert.deepEqual(asRhoDefinition({ type: "rho", command: "test", args: ["--list"] })?.args, ["--list"]);
    assert.equal(asRhoDefinition({ type: "rho", command: "test", args: [42] })?.args, undefined, "non-string args are dropped");
  });

  it("groups build and test tasks but not check or fmt", () => {
    const { taskGroup } = require("../dist/tasks.js");
    assert.equal(taskGroup("build"), "build");
    assert.equal(taskGroup("run"), "build");
    assert.equal(taskGroup("test"), "test");
    assert.equal(taskGroup("check"), undefined);
    assert.equal(taskGroup("fmt"), undefined);
  });
});

describe("task discovery over real workspace layouts", () => {
  it("offers project build and test where a rho.toml manifest exists", () => {
    const folder = mkdtempSync(join(tmpdir(), "rho-vscode-taskproj-"));
    try {
      writeFileSync(join(folder, "rho.toml"), '[package]\nname = "probe"\nversion = "0.1.0"\n');
      writeFileSync(join(folder, "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      assert.deepEqual(discoverTasksIn(folder), [
        { type: TASK_TYPE, command: "build" },
        { type: TASK_TYPE, command: "test" },
      ]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("offers one single-file build per top-level .rho file without a manifest", () => {
    const folder = mkdtempSync(join(tmpdir(), "rho-vscode-taskfiles-"));
    try {
      writeFileSync(join(folder, "b.rho"), "fn main() -> i32 {\n  2\n}\n");
      writeFileSync(join(folder, "a.rho"), "fn main() -> i32 {\n  1\n}\n");
      writeFileSync(join(folder, "notes.md"), "not rho\n");
      const nested = join(folder, "nested");
      const { mkdirSync } = require("node:fs");
      mkdirSync(nested);
      writeFileSync(join(nested, "c.rho"), "fn main() -> i32 {\n  3\n}\n");
      assert.deepEqual(discoverTasksIn(folder), [
        { type: TASK_TYPE, command: "build", file: "a.rho" },
        { type: TASK_TYPE, command: "build", file: "b.rho" },
      ], "sorted by name, top-level only, non-.rho ignored");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("offers the bare test task without a manifest when *.test.rho suites exist under the folder", () => {
    // The CLI's law this rides on: bare `rho test` runs every suite under
    // the current directory, manifest or not (verified against the real CLI
    // below), and refuses when none exists — so the task is offered only
    // when the run would find one.
    const folder = mkdtempSync(join(tmpdir(), "rho-vscode-tasktests-"));
    try {
      writeFileSync(join(folder, "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      assert.deepEqual(discoverTasksIn(folder), [
        { type: TASK_TYPE, command: "build", file: "main.rho" },
      ], "no suite, no test task");
      writeFileSync(join(folder, "math.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      assert.deepEqual(discoverTasksIn(folder), [
        { type: TASK_TYPE, command: "build", file: "main.rho" },
        { type: TASK_TYPE, command: "build", file: "math.test.rho" },
        { type: TASK_TYPE, command: "test" },
      ], "the bare test task rides beside the per-file builds (the suite is a top-level .rho too)");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("finds the suite nested under the folder, the way bare rho test searches", () => {
    const { mkdirSync } = require("node:fs");
    const folder = mkdtempSync(join(tmpdir(), "rho-vscode-tasknested-"));
    try {
      mkdirSync(join(folder, "src", "deep"), { recursive: true });
      writeFileSync(join(folder, "src", "deep", "suite.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      assert.deepEqual(discoverTasksIn(folder), [{ type: TASK_TYPE, command: "test" }]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("leaves suites under tool directories out of the task list", () => {
    const { mkdirSync } = require("node:fs");
    const folder = mkdtempSync(join(tmpdir(), "rho-vscode-tasktool-"));
    try {
      for (const tool of ["node_modules", ".git", "target"]) {
        mkdirSync(join(folder, tool, "pkg"), { recursive: true });
        writeFileSync(join(folder, tool, "pkg", "suite.test.rho"), "fn main() -> i32 {\n  0\n}\n");
      }
      writeFileSync(join(folder, "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      assert.deepEqual(discoverTasksIn(folder), [
        { type: TASK_TYPE, command: "build", file: "main.rho" },
      ], "a suite under node_modules/.git/target is not a workspace test task");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("grounds the test-task gate in the real CLI: bare rho test passes with a suite and refuses without one", () => {
    const withSuite = mkdtempSync(join(tmpdir(), "rho-vscode-clitest-"));
    const withoutSuite = mkdtempSync(join(tmpdir(), "rho-vscode-clinotest-"));
    try {
      writeFileSync(
        join(withSuite, "suite.test.rho"),
        'fn main() -> i32 {\n  assert(1 == 1, "holds");\n  0\n}\n',
      );
      const passing = spawnSync(process.execPath, [CLI, "test"], { cwd: withSuite, encoding: "utf8" });
      assert.equal(passing.status, 0, `a suite passes bare rho test: ${passing.stdout} ${passing.stderr}`);
      const refusing = spawnSync(process.execPath, [CLI, "test"], { cwd: withoutSuite, encoding: "utf8" });
      // Exit 2 per the exit-code law (every command's manual states its
      // side in its Exit row): a run finding no suite is a
      // usage refusal, distinct from a compile failure's 1. This pin
      // carried the old shared code and missed that law's re-record.
      assert.equal(refusing.status, 2, "no suite anywhere is a refusal, not an empty pass");
      assert.match(
        (refusing.stdout ?? "") + (refusing.stderr ?? ""),
        /no '\*\.test\.rho' test files found/,
        "the refusal names the missing suites",
      );
    } finally {
      rmSync(withSuite, { recursive: true, force: true });
      rmSync(withoutSuite, { recursive: true, force: true });
    }
  });

  it("offers nothing in an empty or missing folder", () => {
    const folder = mkdtempSync(join(tmpdir(), "rho-vscode-taskepty-"));
    try {
      assert.deepEqual(discoverTasksIn(folder), []);
      assert.deepEqual(discoverTasksIn(join(folder, "does-not-exist")), []);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("finds a manifest in the folder itself or any folder above it, like the CLI's walk-up", () => {
    const { mkdirSync } = require("node:fs");
    const outer = mkdtempSync(join(tmpdir(), "rho-vscode-manifestup-"));
    try {
      writeFileSync(join(outer, "rho.toml"), '[package]\nname = "probe"\nversion = "0.1.0"\n');
      const nested = join(outer, "packages", "app");
      mkdirSync(nested, { recursive: true });
      const bare = join(outer, "bare");
      mkdirSync(bare);
      assert.equal(manifestExistsAbove(outer), true, "the folder's own manifest");
      assert.equal(manifestExistsAbove(nested), true, "a manifest above a nested workspace folder");
      const elsewhere = mkdtempSync(join(tmpdir(), "rho-vscode-manifestnone-"));
      try {
        const deep = join(elsewhere, "packages", "app");
        mkdirSync(deep, { recursive: true });
        assert.equal(manifestExistsAbove(deep), false, "no manifest anywhere above");
      } finally {
        rmSync(elsewhere, { recursive: true, force: true });
      }
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });
});

describe("the task provider against the fake VS Code", () => {
  it("provides folder tasks with the problem matcher and a shell execution", () => {
    const folderPath = mkdtempSync(join(tmpdir(), "rho-vscode-providertasks-"));
    try {
      writeFileSync(join(folderPath, "rho.toml"), '[package]\nname = "probe"\nversion = "0.1.0"\n');
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: folderPath }, name: "probe", index: 0 }];
      fakeVscode.cliPath = "rho-from-config";

      const provider = new RhoTaskProvider();
      const tasks = provider.provideTasks();
      assert.equal(tasks.length, 2);
      const build = tasks.find((task) => task.name === "rho build");
      const test = tasks.find((task) => task.name === "rho test");
      assert.ok(build && test);
      assert.deepEqual(build.problemMatchers, [PROBLEM_MATCHER, PROBLEM_MATCHER_TEST]);
      assert.equal(build.execution.command, "rho-from-config", "the CLI path comes from rho.cli.path");
      assert.deepEqual(build.execution.args, ["build"]);
      assert.equal(build.execution.options.cwd, folderPath, "the task runs inside the workspace folder");
      assert.equal(build.group, fakeVscode.TaskGroup.Build);
      assert.equal(test.group, fakeVscode.TaskGroup.Test);
    } finally {
      fakeVscode.workspace.workspaceFolders = undefined;
      fakeVscode.cliPath = undefined;
      rmSync(folderPath, { recursive: true, force: true });
    }
  });

  it("resolves a tasks.json definition and rejects a foreign one", () => {
    const folderPath = mkdtempSync(join(tmpdir(), "rho-vscode-resolvetask-"));
    try {
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: folderPath }, name: "probe", index: 0 }];
      fakeVscode.cliPath = "/opt/rho/bin/rho";
      const provider = new RhoTaskProvider();

      const resolved = provider.resolveTask({
        definition: { type: "rho", command: "test", args: ["--list"] },
        scope: fakeVscode.workspace.workspaceFolders[0],
        name: "rho test",
      });
      assert.ok(resolved !== undefined, "our own definition resolves");
      assert.deepEqual(resolved.execution.args, ["test", "--list"]);
      assert.equal(resolved.execution.command, "/opt/rho/bin/rho");
      assert.equal(resolved.execution.options.cwd, folderPath);

      assert.equal(
        provider.resolveTask({ definition: { type: "shell", command: "echo" }, scope: fakeVscode.workspace.workspaceFolders[0] }),
        undefined,
        "a foreign task type is left to its own provider",
      );
    } finally {
      fakeVscode.workspace.workspaceFolders = undefined;
      fakeVscode.cliPath = undefined;
      rmSync(folderPath, { recursive: true, force: true });
    }
  });
});

describe("the rho build/check/test/fmt/run commands", () => {
  let healthyCli;

  before(() => {
    // A wrapper that answers the version probe the commands run before
    // starting a task: the probe is the gate — a command whose CLI cannot be
    // probed must refuse instead of starting a dead terminal.
    healthyCli = join(tmpdir(), `rho-vscode-fake-cli-${process.pid}-${Math.random().toString(36).slice(2)}`);
    writeFileSync(healthyCli, "#!/bin/sh\necho \"rho 9.9.9 — stub build\"\n", { mode: 0o755 });
    fakeVscode.cliPath = healthyCli;
  });

  after(() => {
    fakeVscode.cliPath = undefined;
    try {
      rmSync(healthyCli, { force: true });
    } catch {
      // a scratch wrapper that already vanished is fine
    }
  });

  it("execute the matching provided task when a workspace folder exists", async () => {
    const folderPath = mkdtempSync(join(tmpdir(), "rho-vscode-runcmd-"));
    try {
      writeFileSync(join(folderPath, "rho.toml"), '[package]\nname = "probe"\nversion = "0.1.0"\n');
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: folderPath }, name: "probe", index: 0 }];
      fakeVscode.tasks.executed.length = 0;

      assert.equal(await runRhoTask("build"), true);
      assert.equal(fakeVscode.tasks.executed.length, 1);
      assert.deepEqual(fakeVscode.tasks.executed[0].definition, { type: TASK_TYPE, command: "build" });

      fakeVscode.tasks.executed.length = 0;
      assert.equal(await runRhoTask("test"), true);
      assert.deepEqual(fakeVscode.tasks.executed[0].definition, { type: TASK_TYPE, command: "test" });

      fakeVscode.tasks.executed.length = 0;
      assert.equal(await runRhoTask("run"), true);
      assert.deepEqual(fakeVscode.tasks.executed[0].definition, { type: TASK_TYPE, command: "run" });
    } finally {
      fakeVscode.workspace.workspaceFolders = undefined;
      fakeVscode.tasks.executed.length = 0;
      rmSync(folderPath, { recursive: true, force: true });
    }
  });

  it("targets the focused document's folder in a multi-root workspace", async () => {
    const { join: joinPath } = require("node:path");
    const first = mkdtempSync(join(tmpdir(), "rho-vscode-multiroot-a-"));
    const second = mkdtempSync(join(tmpdir(), "rho-vscode-multiroot-b-"));
    try {
      for (const [folder, name] of [[first, "first"], [second, "second"]]) {
        writeFileSync(joinPath(folder, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
        writeFileSync(joinPath(folder, "main.rho"), "fn main() -> i32 {\n  0\n}\n");
      }
      fakeVscode.workspace.workspaceFolders = [
        { uri: { fsPath: first }, name: "first", index: 0 },
        { uri: { fsPath: second }, name: "second", index: 1 },
      ];
      const provider = new RhoTaskProvider();
      const tasks = provider.provideTasks();
      fakeVscode.tasks.fetchTasks = async () => tasks;
      fakeVscode.tasks.executed.length = 0;

      // The focused file lives in the SECOND folder: its project task runs,
      // not the first folder's.
      const docUri = { scheme: "file", fsPath: joinPath(second, "main.rho"), toString: () => `file://${joinPath(second, "main.rho")}` };
      fakeVscode.window.activeTextEditor = { document: { languageId: "rho", uri: docUri } };
      assert.equal(await runRhoTask("build"), true);
      assert.equal(fakeVscode.tasks.executed.length, 1);
      assert.equal(fakeVscode.tasks.executed[0].scope.uri.fsPath, second, "the second folder's task ran");
      assert.deepEqual(fakeVscode.tasks.executed[0].definition, { type: TASK_TYPE, command: "build" });
    } finally {
      fakeVscode.workspace.workspaceFolders = undefined;
      fakeVscode.window.activeTextEditor = undefined;
      fakeVscode.tasks.fetchTasks = async () => [];
      fakeVscode.tasks.executed.length = 0;
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
    }
  });

  it("falls back to the focused file where no manifest is reachable", async () => {
    const folderPath = mkdtempSync(join(tmpdir(), "rho-vscode-nomanifest-"));
    try {
      writeFileSync(joinPath_(folderPath, "app.rho"), "fn main() -> i32 {\n  7\n}\n");
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: folderPath }, name: "scratch", index: 0 }];
      const docUri = { scheme: "file", fsPath: joinPath_(folderPath, "app.rho"), toString: () => `file://${joinPath_(folderPath, "app.rho")}` };
      fakeVscode.window.activeTextEditor = { document: { languageId: "rho", uri: docUri } };
      fakeVscode.tasks.executed.length = 0;

      // A bare subcommand is refused by the CLI here, so the focused file
      // becomes the target (the workspace-relative spelling, cwd = folder).
      for (const command of ["build", "run", "test"]) {
        assert.equal(await runRhoTask(command), true);
        const task = fakeVscode.tasks.executed[fakeVscode.tasks.executed.length - 1];
        assert.deepEqual(task.definition, { type: TASK_TYPE, command, file: "app.rho" });
        assert.equal(task.execution.options.cwd, folderPath);
      }
    } finally {
      fakeVscode.workspace.workspaceFolders = undefined;
      fakeVscode.window.activeTextEditor = undefined;
      fakeVscode.tasks.executed.length = 0;
      rmSync(folderPath, { recursive: true, force: true });
    }
  });

  it("refuses to run with neither a folder nor a rho file in the editor", async () => {
    fakeVscode.workspace.workspaceFolders = undefined;
    fakeVscode.window.activeTextEditor = undefined;
    fakeVscode.window.lastErrorMessage = undefined;
    assert.equal(await runRhoTask("build"), false);
    assert.match(fakeVscode.window.lastErrorMessage, /nothing to build/);
    assert.equal(await runRhoTask("check"), false);
    assert.match(fakeVscode.window.lastErrorMessage, /nothing to check/);
    assert.equal(await runRhoTask("test"), false);
    assert.match(fakeVscode.window.lastErrorMessage, /no tests to run/);
    assert.equal(await runRhoTask("run"), false);
    assert.match(fakeVscode.window.lastErrorMessage, /nothing to run/);
    assert.equal(await runRhoTask("fmt"), false);
    assert.match(fakeVscode.window.lastErrorMessage, /nothing to format/);
  });

  it("refuses to start a task the CLI cannot run, with the install dialog instead", async () => {
    const folderPath = mkdtempSync(join(tmpdir(), "rho-vscode-missingcli-"));
    try {
      writeFileSync(join(folderPath, "rho.toml"), '[package]\nname = "probe"\nversion = "0.1.0"\n');
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: folderPath }, name: "probe", index: 0 }];
      fakeVscode.cliPath = "/no/such/rho-toolchain-binary";
      fakeVscode.tasks.executed.length = 0;
      fakeVscode.window.lastErrorMessage = undefined;

      // The build would die in a terminal ("command not found") with nothing
      // actionable; the command answers the dialog instead and starts
      // nothing.
      for (const command of ["build", "check", "test", "fmt", "run"]) {
        fakeVscode.window.lastErrorMessage = undefined;
        assert.equal(await runRhoTask(command), false, `${command} starts no task`);
      }
      assert.equal(fakeVscode.tasks.executed.length, 0, "no task was started");
      assert.match(fakeVscode.window.lastErrorMessage, /rho CLI was not found/);
      assert.match(fakeVscode.window.lastErrorMessage, /npm install -g @play-rho\/cli/);
    } finally {
      fakeVscode.workspace.workspaceFolders = undefined;
      fakeVscode.cliPath = healthyCli;
      fakeVscode.tasks.executed.length = 0;
      rmSync(folderPath, { recursive: true, force: true });
    }
  });
});

/** join spelled once for the tests above. */
function joinPath_(a, b) {
  return require("node:path").join(a, b);
}

// ---------------------------------------------------------------------------
// The $rho problem matcher against the real CLI
// ---------------------------------------------------------------------------

const matcherContribution = manifest.contributes.problemMatchers.find((matcher) => matcher.name === "rho");
const testMatcherContribution = manifest.contributes.problemMatchers.find((matcher) => matcher.name === "rho-test");
const compilePattern = matcherContribution.pattern;
const testFailurePattern = testMatcherContribution.pattern;

/** Run the real CLI in a directory, capturing both streams. */
function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** The first problem the matcher's compiled patterns find in a line. */
function matchLine(line) {
  for (const [pattern, groups] of [
    [compilePattern, { file: 1, line: 2, column: 3, severity: 4, code: 5, message: 6 }],
    [testFailurePattern, { message: 1, file: 2, line: 3, column: 4 }],
  ]) {
    const found = new RegExp(pattern.regexp).exec(line);
    if (found === null) continue;
    const problem = {};
    for (const [field, index] of Object.entries(groups)) {
      if (found[index] !== undefined) problem[field] = found[index];
    }
    return problem;
  }
  return null;
}

describe("the $rho problem matcher against real CLI output", () => {
  const workspace = mkdtempSync(join(tmpdir(), "rho-vscode-matcher-"));
  const BROKEN = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';

  it("is contributed with a compiler pattern and a test-failure pattern", () => {
    assert.ok(matcherContribution, "the manifest must contribute a matcher named rho");
    assert.ok(testMatcherContribution, "the manifest must contribute a matcher named rho-test");
    assert.equal(matcherContribution.source, "rho", "problems carry the same source the LSP diagnostics use");
    assert.ok(existsSync(CLI), "the CLI must be built: run `pnpm build` first");
    assert.match(compilePattern.regexp, /error\|warning/);
  });

  it("maps a failing rho build's stderr to file, line, column, severity, code and message", () => {
    writeFileSync(join(workspace, "broken.rho"), BROKEN);
    const { status, stderr } = runCli(["build", "broken.rho"], workspace);
    assert.equal(status, 1, "the build must actually fail for this test to mean anything");

    const line = stderr.split("\n").find((entry) => matchLine(entry) !== null);
    assert.ok(line !== undefined, `no stderr line matched: ${JSON.stringify(stderr)}`);
    const problem = matchLine(line);
    assert.equal(problem.file, "broken.rho");
    assert.equal(problem.line, "2");
    assert.equal(problem.column, "16");
    assert.equal(problem.severity, "error");
    assert.equal(problem.code, "E0208");
    assert.equal(problem.message, "initializing 'x': expected 'i32', found 'string'");
  });

  it("maps a parse error without a code the same way", () => {
    writeFileSync(join(workspace, "parseerr.rho"), "fn main() -> i32 {\n  let = 3;\n  x\n}\n");
    const { status, stderr } = runCli(["check", "parseerr.rho"], workspace);
    assert.equal(status, 1);
    const problem = stderr
      .split("\n")
      .map(matchLine)
      .find((entry) => entry !== null);
    assert.equal(problem.file, "parseerr.rho");
    assert.equal(problem.line, "2");
    assert.equal(problem.column, "7");
    assert.equal(problem.code, "E0100");
  });

  it("maps a runtime test failure's `at file:line:col` to a problem", () => {
    writeFileSync(join(workspace, "lib.rho"), "pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n");
    writeFileSync(
      join(workspace, "lib.test.rho"),
      'import "lib";\n\nfn main() -> i32 {\n  assert(lib.add(1, 2) == 4, "add broken");\n  0\n}\n',
    );
    const { status, stdout } = runCli(["test", "lib.test.rho"], workspace);
    assert.equal(status, 1, "the test must actually fail for this test to mean anything");

    const line = stdout.split("\n").find((entry) => matchLine(entry) !== null);
    assert.ok(line !== undefined, `no stdout line matched: ${JSON.stringify(stdout)}`);
    const problem = matchLine(line);
    assert.equal(problem.message, "assertion failed: add broken");
    assert.equal(problem.file, "lib.test.rho");
    assert.equal(problem.line, "4");
    assert.equal(problem.column, "3");
  });

  it("maps a leaking test's exit report to a problem at the allocation site", () => {
    // A reference cycle leaves its objects alive at exit — the leak exit
    // check fails the test, the verdict naming the report's first
    // allocation site as `at file:line:col`, the same shape the runtime
    // failure verdicts carry, so the editor's problem list shows the
    // diagnostic right on the allocating line.
    writeFileSync(
      join(workspace, "cycle.test.rho"),
      [
        "// title: cycle — two nodes linked through an Option payload",
        "struct Node { peer: Option[Node] }",
        "fn main() -> i32 {",
        "  let mut a = Node { peer: None };",
        "  let mut b = Node { peer: None };",
        "  a.peer = Some(b);",
        "  b.peer = Some(a);",
        "  0",
        "}",
        "",
      ].join("\n"),
    );
    const { status, stdout } = runCli(["test", "cycle.test.rho"], workspace);
    assert.equal(status, 1, "the leaking test must actually fail for this test to mean anything");
    // 2, not 4: the payload boxes the pre-inline-enum tree counted are
    // gone — `Some(x)` stores the value member-wise in the node's own
    // group, so the cycle's exit leak is the two Node structs alone.
    assert.match(stdout, /2 live objects at exit at cycle\.test\.rho:4:15/);

    const line = stdout.split("\n").find((entry) => matchLine(entry) !== null);
    assert.ok(line !== undefined, `no stdout line matched: ${JSON.stringify(stdout)}`);
    const problem = matchLine(line);
    assert.equal(problem.message, "2 live objects at exit");
    assert.equal(problem.file, "cycle.test.rho");
    assert.equal(problem.line, "4");
    assert.equal(problem.column, "15");
  });

  it("maps a test file that fails to compile through the compiler pattern", () => {
    writeFileSync(join(workspace, "compile.test.rho"), 'fn main() -> i32 {\n  assert(1 == "", "x");\n  0\n}\n');
    const { status, stdout, stderr } = runCli(["test", "compile.test.rho"], workspace);
    assert.equal(status, 1);
    // rho test's summary lines go to stdout, its compiler diagnostics to
    // stderr; the terminal's problem matcher sees the two interleaved.
    const problem = (stdout + "\n" + stderr)
      .split("\n")
      .map(matchLine)
      .find((entry) => entry !== null);
    assert.ok(problem, "the compiler diagnostic inside the test run must match");
    assert.equal(problem.file, "compile.test.rho");
    assert.equal(problem.line, "2");
    assert.equal(problem.severity, "error");
    assert.match(problem.message, /compare|expected/);
  });

  it("matches nothing on a passing build or a passing test", () => {
    writeFileSync(join(workspace, "main.rho"), "fn main() -> i32 {\n  0\n}\n");
    writeFileSync(join(workspace, "quiet.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n");
    writeFileSync(
      join(workspace, "quiet.test.rho"),
      'import "quiet";\n\nfn main() -> i32 {\n  assert(quiet.twice(3) == 6, "twice");\n  0\n}\n',
    );
    const build = runCli(["build", "main.rho"], workspace);
    assert.equal(build.status, 0, `the build must pass: ${build.stderr}`);
    const test = runCli(["test", "quiet.test.rho"], workspace);
    assert.equal(test.status, 0, `the test must pass: ${test.stdout}`);

    for (const text of [build.stdout, build.stderr, test.stdout, test.stderr]) {
      const matched = text
        .split("\n")
        .map(matchLine)
        .find((entry) => entry !== null);
      assert.equal(matched, undefined, `a passing run must produce no problems: ${JSON.stringify(text)}`);
    }
  });

  it("matches absolute file paths too (single-file build from elsewhere)", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "rho-vscode-matcher-abs-"));
    try {
      const file = join(elsewhere, "absolute.rho");
      writeFileSync(file, BROKEN);
      const { status, stderr } = runCli(["check", file], workspace);
      assert.equal(status, 1);
      const problem = stderr
        .split("\n")
        .map(matchLine)
        .find((entry) => entry !== null);
      assert.equal(problem.file, file, "autoDetect fileLocation accepts the absolute path");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
