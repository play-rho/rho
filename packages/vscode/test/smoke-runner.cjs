/**
 * Integration checks that run inside a real VS Code extension host, launched
 * by `@vscode/test-electron` from `test/smoke.test.mjs` (the `rho.lsp` smoke
 * script). The host requires this file and calls `run()`.
 *
 * The rho extension under development is loaded with its real manifest,
 * activation events, snippets and TextMate machinery; its client talks to
 * the real rho-lsp server over stdio, and its tasks run the real rho CLI
 * through the `rho.cli.path` wrapper the launcher wrote into the scratch
 * workspace. This file asserts what only a real host can prove:
 *
 * - the extension activates on a `.rho` file and server diagnostics reach
 *   `vscode.languages.getDiagnostics` (source === "rho"; every later query
 *   waits for them first),
 * - the editor-facing providers are reachable through the commands the UI
 *   runs: completions (with the whole-form keyword snippets and the
 *   `Type.new()` constructor sugar after a typed `Map.`), hover, outline
 *   symbols, references, go-to-definition, quick fixes (the lightbulb's code
 *   actions, applied for real until the program compiles),
 * - format-on-save rewrites a saved file on disk (the whole-document format
 *   path through the language server),
 * - the `rho` task type provides build tasks and running one maps the real
 *   CLI's stderr onto Problems entries through the `$rho` matcher,
 * - the status bar reports the toolchain version of that same CLI.
 */

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

/** How long the smoke runner waits for the language server or a task. */
const SERVER_TIMEOUT_MS = 30000;
const TASK_TIMEOUT_MS = 60000;

const FORMATTED_MATCH = /let total = 1;/;
const BROKEN_SOURCE = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';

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
    assert.ok(extension, "the rho extension is not loaded in the development host");
    await extension.activate();

    const file = process.env.RHO_SMOKE_FILE;
    const unopenedFile = process.env.RHO_SMOKE_UNOPENED;
    assert.ok(file, "RHO_SMOKE_FILE is not set");
    assert.ok(unopenedFile, "RHO_SMOKE_UNOPENED is not set");

    const uri = vscode.Uri.file(file);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);

    // ---------------------------------------------------------------------
    // Diagnostics from the language server, and everything that waits on them.
    // ---------------------------------------------------------------------
    await until(
      "a rho diagnostic from the language server",
      () =>
        vscode.languages
          .getDiagnostics(uri)
          .some((d) => d.source === "rho" && d.severity === vscode.DiagnosticSeverity.Error),
    );
    const published = vscode.languages.getDiagnostics(uri).filter((d) => d.source === "rho");
    assert.match(
      published.find((d) => d.severity === vscode.DiagnosticSeverity.Error).message,
      /expected 'i32', found 'string'/,
      "the diagnostic should name the type error",
    );

    // The completion provider, through the command the suggest widget runs.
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

    // Hover, through the command the editor runs on hover.
    const hovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      uri,
      new vscode.Position(0, 4),
    );
    assert.ok(
      Array.isArray(hovers) && hovers.length > 0,
      `hover should answer on the function name (got: ${JSON.stringify(hovers)})`,
    );
    const hoverText = hovers[0].contents
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(hoverText, /fn main\(\) -> i32/);

    // The outline, through the command the breadcrumb picker runs.
    const symbols = await vscode.commands.executeCommand(
      "vscode.executeDocumentSymbolProvider",
      uri,
    );
    assert.ok(Array.isArray(symbols) && symbols.length >= 1, "the outline should list top-level symbols");
    assert.equal(symbols[0].name, "main");
    assert.equal(symbols[0].kind, vscode.SymbolKind.Function);

    // Find References, through the command the context menu runs.
    const references = await vscode.commands.executeCommand(
      "vscode.executeReferenceProvider",
      uri,
      new vscode.Position(2, 2),
    );
    assert.ok(Array.isArray(references) && references.length === 2, "the declaration and the tail use");

    // Go to definition, through the command F12 runs.
    const definitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      uri,
      new vscode.Position(2, 2),
    );
    const definitionList = Array.isArray(definitions) ? definitions : [definitions];
    assert.equal(definitionList.length, 1);
    assert.equal(definitionList[0].range.start.line, 1, "the let binding");

    // ---------------------------------------------------------------------
    // Code actions (the lightbulb): a fixable program carries the turbofish
    // removal and the missing-import insertion, completions carry the
    // whole-form keyword snippets, and applying the fixes leaves a compiling
    // program. The `type` command flakes on focus, so the document is fixed
    // through applyEdit, the way the lightbulb menu applies a quick fix.
    // ---------------------------------------------------------------------
    const fixablePath = process.env.RHO_SMOKE_FIXABLE;
    const helperPath = process.env.RHO_SMOKE_HELPER;
    assert.ok(fixablePath, "RHO_SMOKE_FIXABLE is not set");
    assert.ok(helperPath, "RHO_SMOKE_HELPER is not set");
    const fixableUri = vscode.Uri.file(fixablePath);
    const fixableDoc = await vscode.workspace.openTextDocument(fixableUri);
    await vscode.window.showTextDocument(fixableDoc);
    await until(
      "the fixable program's rho diagnostics",
      () => vscode.languages.getDiagnostics(fixableUri).some((d) => d.source === "rho"),
    );

    const wholeFile = new vscode.Range(new vscode.Position(0, 0), new vscode.Position(99, 0));
    const requestActions = () =>
      vscode.commands.executeCommand("vscode.executeCodeActionProvider", fixableUri, wholeFile);

    // Completions carry the whole-form keyword snippets: picking `fn` leaves
    // a template, not a bare keyword.
    const suggestions = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      fixableUri,
      new vscode.Position(0, 0),
    );
    const suggestionItems = Array.isArray(suggestions) ? suggestions : (suggestions && suggestions.items) || [];
    const fnItem = suggestionItems.find((item) => item.label === "fn");
    assert.ok(fnItem, "the fn keyword is completable");
    assert.ok(fnItem.insertText instanceof vscode.SnippetString, "fn completes as a snippet");
    assert.match(fnItem.insertText.value, /\{\n\s+\$0\n\s*\}/, "the snippet template has a body line and cursor");

    // Apply the quick fixes the way the lightbulb menu does — one edit at a
    // time, re-asking between (the second fix's ranges are the new text's) —
    // until the program compiles: no rho diagnostics remain. The edits land
    // in the open document; the server's didChange drives the diagnostics.
    const importFix = (await requestActions()).find((a) => a.title.includes('Import "helper.rho"'));
    assert.ok(importFix, "the unknown helper fn gets the missing-import fix");
    assert.ok(await vscode.workspace.applyEdit(importFix.edit), "the import fix applies");
    await until("the import fix to settle", () => fixableDoc.getText().includes('import "helper.rho";'));

    const turbofish = (await requestActions()).find((a) => a.title.includes("Remove explicit type arguments"));
    assert.ok(turbofish, "the turbofish hint gets a quick fix");
    assert.ok(await vscode.workspace.applyEdit(turbofish.edit), "the turbofish fix applies");

    await until(
      "the fixed program to compile clean",
      () => vscode.languages.getDiagnostics(fixableUri).filter((d) => d.source === "rho").length === 0,
    );
    const fixedText = fixableDoc.getText();
    assert.ok(fixedText.includes("id(5)"), "the turbofish group is gone, the call stays");
    assert.ok(!fixedText.includes("id[i32]"), "no explicit type arguments remain");
    assert.match(fixedText, /^import "helper\.rho";/, "the import line was inserted at the top");

    // ---------------------------------------------------------------------
    // The constructor sugar: type `Map.` into an initializer hole (an
    // applyEdit, since the `type` command flakes on focus), the completion
    // provider offers the `new()` snippet, and accepting it leaves a program
    // that compiles — the fresh-spelling loop a new user runs through.
    // ---------------------------------------------------------------------
    const constructorsPath = process.env.RHO_SMOKE_CONSTRUCTORS;
    assert.ok(constructorsPath, "RHO_SMOKE_CONSTRUCTORS is not set");
    const constructorsUri = vscode.Uri.file(constructorsPath);
    const constructorsDoc = await vscode.workspace.openTextDocument(constructorsUri);
    await vscode.window.showTextDocument(constructorsDoc);
    await until(
      "the hole program's rho diagnostics",
      () => vscode.languages.getDiagnostics(constructorsUri).some((d) => d.source === "rho"),
    );

    // Type `Map.` before the initializer's `;` (line 1: `... = ;`).
    const holeLine = constructorsDoc.lineAt(1);
    const semi = holeLine.text.indexOf(";");
    assert.ok(semi > 0, "the fixture's initializer hole is on line 1");
    const typed = new vscode.WorkspaceEdit();
    typed.insert(constructorsUri, new vscode.Position(1, semi), "Map.");
    assert.ok(await vscode.workspace.applyEdit(typed), "typing `Map.` should apply");
    await until(
      "the server to see the typed `Map.`",
      () =>
        vscode.languages
          .getDiagnostics(constructorsUri)
          .some((d) => d.message.includes("expected field name")),
    );

    // The after-dot completion offers the sugar: `new()` as a snippet whose
    // insertion completes the call.
    const dotLine = constructorsDoc.lineAt(1);
    const dotChar = dotLine.text.indexOf("Map.") + "Map.".length;
    const sugar = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      constructorsUri,
      new vscode.Position(1, dotChar),
    );
    const sugarItems = Array.isArray(sugar) ? sugar : (sugar && sugar.items) || [];
    const newItem = sugarItems.find((item) => item.label === "new()");
    assert.ok(
      newItem,
      `the sugar's new() is offered after 'Map.' (got: ${sugarItems.map((i) => i.label).join(", ") || "nothing"})`,
    );
    assert.ok(newItem.insertText instanceof vscode.SnippetString, "new() completes as a snippet");

    // Accept it the way the suggest widget does: insertSnippet in the active
    // editor (a WorkspaceEdit cannot carry a SnippetString).
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor !== undefined && editor.document.uri.toString() === constructorsUri.toString(), "the constructors file is the active editor");
    await editor.insertSnippet(newItem.insertText, new vscode.Position(1, dotChar));
    assert.match(constructorsDoc.getText(), /= Map\.new\(\);/, "the accepted snippet completes the call");
    await until(
      "the completed program to compile clean",
      () => vscode.languages.getDiagnostics(constructorsUri).filter((d) => d.source === "rho").length === 0,
    );

    // ---------------------------------------------------------------------
    // Format-on-save: open a messy document, dirty it without typing (the
    // `type` command flakes on focus), save, and read the formatted file.
    // The messy program compiles clean, so there are no diagnostics to wait
    // for — the server has the document from the didOpen, and the save's
    // format participant runs against it.
    // ---------------------------------------------------------------------
    const messyPath = process.env.RHO_SMOKE_MESSY;
    const messyUri = vscode.Uri.file(messyPath);
    const messyDoc = await vscode.workspace.openTextDocument(messyUri);
    await vscode.window.showTextDocument(messyDoc);
    // Dirty the document without touching its meaning (the `type` command
    // flakes on focus): one extra newline at the end keeps the program
    // parseable, so the save-time formatter accepts it — and strips the
    // extra line along with normalizing the spacing.
    const dirty = new vscode.WorkspaceEdit();
    dirty.insert(messyUri, new vscode.Position(messyDoc.lineCount - 1, 0), "\n");
    assert.ok(await vscode.workspace.applyEdit(dirty), "the edit should apply");
    assert.ok(messyDoc.isDirty, "the document should be dirty before the save");
    assert.ok(await vscode.workspace.save(messyUri), "the save should go through");
    await until(
      "format-on-save to rewrite the messy file",
      () => readFileSync(messyPath, "utf8").includes("let total = 1;"),
    );
    const saved = readFileSync(messyPath, "utf8");
    assert.match(saved, FORMATTED_MATCH, "format-on-save should have written canonical spacing");
    assert.equal(
      saved,
      "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n",
      "the saved file is exactly the formatter's output",
    );

    // ---------------------------------------------------------------------
    // Tasks: the provider surfaces per-file builds for this manifest-less
    // workspace, and running one maps the real CLI's stderr onto Problems.
    // ---------------------------------------------------------------------
    const tasks = await vscode.tasks.fetchTasks({ type: "rho" });
    const buildTasks = tasks.filter((task) => task.definition.command === "build");
    assert.ok(
      buildTasks.some((task) => task.definition.file && task.definition.file.endsWith("unopened.rho")),
      `a build task for the unopened file should be provided (got: ${buildTasks.map((t) => t.definition.file ?? t.name).join(", ")})`,
    );

    const unopenedUri = vscode.Uri.file(unopenedFile);
    assert.equal(
      vscode.languages.getDiagnostics(unopenedUri).length,
      0,
      "the unopened file starts with no diagnostics",
    );
    const task =
      buildTasks.find((t) => t.definition.file?.endsWith("unopened.rho") && t.name.includes("tasks.json")) ??
      buildTasks.find((t) => t.definition.file?.endsWith("unopened.rho"));
    // The process exit event is the honest completion signal (the build is
    // expected to fail: exit 1); the executions list drains afterwards.
    const ended = new Promise((resolve) => {
      const disposable = vscode.tasks.onDidEndTaskProcess((event) => {
        disposable.dispose();
        resolve(event.exitCode);
      });
    });
    await vscode.tasks.executeTask(task);
    const exitCode = await Promise.race([
      ended,
      delay(TASK_TIMEOUT_MS).then(() => undefined),
    ]);
    assert.equal(exitCode, 1, `the build of the broken file must fail (got exit ${exitCode})`);
    await until(
      "the build task to finish",
      () => vscode.tasks.taskExecutions.length === 0,
      TASK_TIMEOUT_MS,
    );
    await until(
      "matcher diagnostics on the unopened file",
      () => vscode.languages.getDiagnostics(unopenedUri).length > 0,
      TASK_TIMEOUT_MS,
    );
    const matcherDiags = vscode.languages.getDiagnostics(unopenedUri);
    assert.ok(
      matcherDiags.every((d) => d.source === "rho" && d.severity === vscode.DiagnosticSeverity.Error),
      `the matcher's problems are rho errors: ${JSON.stringify(matcherDiags.map((d) => [d.source, d.message]))}`,
    );
    assert.match(matcherDiags[0].message, /expected 'i32', found 'string'/);

    // ---------------------------------------------------------------------
    // The status bar, through the extension's exported test surface.
    // ---------------------------------------------------------------------
    await extension.exports.refreshToolchain();
    const status = extension.exports.statusBarState();
    assert.match(status.text, /^rho \d+\.\d+\.\d+$/, `the status bar should name the toolchain version (got ${status.text})`);
    assert.equal(status.command, "rho.showToolchainMenu");
  })();
}

module.exports = { run };
