/**
 * Integration checks for a `rho.toml` project workspace, run inside a real
 * VS Code extension host by `test/smoke.test.mjs` (the opt-in smoke). This
 * is the other half of the activation promise: the loose-.rho workspace leg
 * (`smoke-runner.cjs`) covers a folder of standalone files, this runner
 * covers a project with a manifest.
 *
 * The extension must activate against the manifest workspace, the language
 * server must answer over a project file (diagnostics for the broken
 * program, hover on its `main`), the task list must offer the project's
 * build and test tasks (definitions without a file argument — the
 * manifest-discovery shape, not per-file builds), and the status bar must
 * name the toolchain version of the configured CLI.
 */

const assert = require("node:assert/strict");

/** How long the runner waits for the language server. */
const SERVER_TIMEOUT_MS = 30000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(what, probe, timeoutMs = SERVER_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await probe();
    if (latest) return latest;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function run() {
  const vscode = require("vscode");
  return (async () => {
    const extension = vscode.extensions.getExtension("play-rho.rho");
    assert.ok(
      extension,
      "the rho extension is not loaded in the development host",
    );
    await extension.activate();
    assert.equal(
      typeof extension.exports.refreshToolchain,
      "function",
      "the activation API answers",
    );
    assert.equal(
      typeof extension.exports.statusBarState,
      "function",
      "the status bar surface answers",
    );

    // -------------------------------------------------------------------
    // The language server over a project file: diagnostics for the broken
    // program, then hover on its main — two real request shapes through the
    // client started against the manifest workspace.
    // -------------------------------------------------------------------
    const mainPath = process.env.RHO_PROJECT_MAIN;
    assert.ok(mainPath, "RHO_PROJECT_MAIN is not set");
    const uri = vscode.Uri.file(mainPath);
    await vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(uri),
    );
    await until("the project file's rho diagnostic", () =>
      vscode.languages
        .getDiagnostics(uri)
        .some(
          (d) =>
            d.source === "rho" &&
            d.severity === vscode.DiagnosticSeverity.Error,
        ),
    );
    assert.match(
      vscode.languages.getDiagnostics(uri).find((d) => d.source === "rho")
        .message,
      /expected 'i32', found 'string'/,
      "the diagnostic names the type error",
    );

    const hovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      uri,
      new vscode.Position(0, 4),
    );
    assert.ok(
      Array.isArray(hovers) && hovers.length > 0,
      "hover answers on the function name",
    );
    const hoverText = hovers[0].contents
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(hoverText, /fn main\(\) -> i32/);

    // -------------------------------------------------------------------
    // The task list offers the project's tasks: build and test without a
    // file argument, the manifest-discovery shape.
    // -------------------------------------------------------------------
    const tasks = await vscode.tasks.fetchTasks({ type: "rho" });
    const projectTasks = tasks.filter(
      (task) => task.definition.file === undefined,
    );
    assert.deepEqual(
      projectTasks.map((task) => task.definition.command).sort(),
      ["build", "test"],
      `the manifest workspace offers project build and test (got: ${tasks.map((t) => JSON.stringify(t.definition)).join(", ")})`,
    );
    assert.equal(
      tasks.some((task) => task.definition.file !== undefined),
      false,
      "no per-file builds where a manifest rules the folder",
    );

    // -------------------------------------------------------------------
    // The status bar names the configured CLI's version.
    // -------------------------------------------------------------------
    await extension.exports.refreshToolchain();
    const status = extension.exports.statusBarState();
    assert.match(
      status.text,
      /^rho \d+\.\d+\.\d+$/,
      `the status bar should name the toolchain version (got ${status.text})`,
    );
  })();
}

module.exports = { run };
