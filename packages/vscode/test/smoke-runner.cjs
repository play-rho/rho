/**
 * Integration checks that run inside a real VS Code extension host, launched
 * by `@vscode/test-electron` from `test/smoke.test.mjs` (the `rho.lsp` smoke
 * script). The host requires this file and calls `run()`.
 *
 * The rho extension under development is loaded with its real manifest,
 * activation events and TextMate machinery; its client talks to the real
 * rho-lsp server over stdio. This file asserts what only a real host can
 * prove: the extension activates on a `.rho` file, diagnostics from the
 * server reach `vscode.languages.getDiagnostics`, and the completion
 * provider is reachable through the command that powers the editor UI.
 */

const assert = require("node:assert/strict");

/** How long the smoke runner waits for the language server to answer. */
const SERVER_TIMEOUT_MS = 30000;

function run() {
  const vscode = require("vscode");
  return (async () => {
    const extension = vscode.extensions.getExtension("play-rho.rho");
    assert.ok(extension, "the rho extension is not loaded in the development host");
    await extension.activate();

    const file = process.env.RHO_SMOKE_FILE;
    assert.ok(file, "RHO_SMOKE_FILE is not set");

    const uri = vscode.Uri.file(file);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);

    // Activation starts rho-lsp and re-opens the documents it finds; the
    // server's diagnostics must then arrive through the client.
    const deadline = Date.now() + SERVER_TIMEOUT_MS;
    let diagnostics = [];
    let sawError = false;
    while (Date.now() < deadline) {
      diagnostics = vscode.languages.getDiagnostics(uri);
      sawError = diagnostics.some(
        (d) => d.source === "rho" && d.severity === vscode.DiagnosticSeverity.Error,
      );
      if (sawError) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(
      sawError,
      "no rho diagnostic arrived; got: " +
        JSON.stringify(diagnostics.map((d) => ({ source: d.source, message: d.message }))),
    );
    assert.match(
      diagnostics.find((d) => d.source === "rho").message,
      /expected 'i32', found 'string'/,
      "the diagnostic should name the type error",
    );

    // The server advertises a completion provider; the client registers a
    // VS Code provider on top of it. This is the command the editor's
    // suggest widget runs.
    const list = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      uri,
      new vscode.Position(2, 0),
    );
    const items = Array.isArray(list) ? list : (list && list.items) || [];
    const labels = items.map((item) => item.label);
    for (const expected of ["fn", "let", "i32", "main"]) {
      assert.ok(
        labels.includes(expected),
        `completion should offer '${expected}' (got: ${labels.join(", ") || "nothing"})`,
      );
    }
  })();
}

module.exports = { run };
