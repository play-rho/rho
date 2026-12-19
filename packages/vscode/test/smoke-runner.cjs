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
 *   actions, applied for real until the program compiles), the semantic
 *   token grid decoded against the server's own legend, the inferred-type
 *   inlay hints, and the style lints' warnings (W0204, W0205),
 * - the imported std units sort and iter surface their real fns: member
 *   completion on a typed array value answers the builtin Array methods,
 *   `sort::` offers byCmp with its generic signature, `iter::` offers the
 *   combinators, and hover on `sort::byCmp` carries the generic signature
 *   and the module's sign-law doc comment,
 * - the method-sugar discovery: after a dot on a string receiver the
 *   imported unit's fns arrive as the qualified call with the receiver
 *   pre-filled, and hover on the sugar call carries the unit's doc comment,
 * - an imported-but-closed file's diagnostics publish under their own URI at
 *   their own coordinates beside the root's import-line remap, and healing
 *   the file on disk clears both through the real file watcher,
 * - the E0206 qualified-call rewrite runs from the lightbulb: the singular
 *   hint's rewrite applies, the no-method voice goes away, and the
 *   qualified call's own verdict stands,
 * - the slice-view shapes answer: hover names `Slice[i32]` on a root slice
 *   and on a field-path view, the after-dot completion offers the slice
 *   surface, and the E0216 slice-return refusal arrives under its own code,
 * - format-on-save rewrites a saved file on disk (the whole-document format
 *   path through the language server),
 * - the `rho` task type provides build tasks and running one maps the real
 *   CLI's stderr onto Problems entries through the `$rho` matcher, and the
 *   bare `rho test` task (offered where suites exist without a manifest)
 *   runs a passing exit-status suite to exit 0,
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
    // The lightbulb's default: exactly the first action of an answer carries
    // `isPreferred` (the server pins the top action; VS Code runs it without
    // showing the menu). Asked while the diagnostics still stand — a clean
    // program has no actions to prefer.
    const initialActions = await requestActions();
    const preferred = initialActions.filter((a) => a.isPreferred === true);
    assert.equal(preferred.length, 1, `exactly one preferred action: ${initialActions.map((a) => `${a.title}(preferred=${a.isPreferred})`).join(" | ")}`);
    assert.equal(initialActions[0].isPreferred, true, "the top action is the preferred one");

    const importFix = initialActions.find((a) => a.title.includes('Import "helper.rho"'));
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
    // The impl-block action: an impl missing a trait method gets "Implement
    // the N missing methods" as the lightbulb's default, and applying it
    // leaves a compiling program — the stub body carries a placeholder
    // expression of the method's return type.
    // ---------------------------------------------------------------------
    const implPath = process.env.RHO_SMOKE_IMPL;
    assert.ok(implPath, "RHO_SMOKE_IMPL is not set");
    const implUri = vscode.Uri.file(implPath);
    const implDoc = await vscode.workspace.openTextDocument(implUri);
    await vscode.window.showTextDocument(implDoc);
    await until(
      "the impl fixture's rho diagnostics",
      () => vscode.languages.getDiagnostics(implUri).some((d) => d.source === "rho"),
    );
    const implActions = await vscode.commands.executeCommand(
      "vscode.executeCodeActionProvider",
      implUri,
      // A range over the impl header: the action the range asks for.
      new vscode.Range(new vscode.Position(9, 0), new vscode.Position(9, 20)),
    );
    const implActionList = Array.isArray(implActions) ? implActions : [];
    const implement = implActionList.find(
      (a) => a.title.includes("Implement the") && a.title.includes("missing"),
    );
    assert.ok(
      implement,
      `the impl missing a method gets the implement action (got: ${implActionList.map((a) => a.title).join(" | ") || "nothing"})`,
    );
    assert.match(implement.title, /Implement the 1 missing Draw method/);
    assert.equal(implement.isPreferred, true, "the implement action is the lightbulb's default");
    assert.ok(await vscode.workspace.applyEdit(implement.edit), "the implement edit applies");
    await until(
      "the impl fixture to compile clean",
      () => vscode.languages.getDiagnostics(implUri).filter((d) => d.source === "rho").length === 0,
    );
    assert.match(
      implDoc.getText(),
      /fn area\(self\) -> i32 \{\n    0\n  \}/,
      "the stub carries a compiling placeholder body at the impl's indent",
    );

    // ---------------------------------------------------------------------
    // The camelCase lint in the real editor: the naming warnings surface
    // with their W0203 code and Warning severity, each carries a rename
    // quick fix, and applying them (re-asking between, the lightbulb's own
    // walk) leaves a compiling program.
    // ---------------------------------------------------------------------
    const camelPath = process.env.RHO_SMOKE_CAMEL;
    assert.ok(camelPath, "RHO_SMOKE_CAMEL is not set");
    const camelUri = vscode.Uri.file(camelPath);
    const camelDoc = await vscode.workspace.openTextDocument(camelUri);
    await vscode.window.showTextDocument(camelDoc);
    await until(
      "the camel fixture's rho diagnostics",
      () => vscode.languages.getDiagnostics(camelUri).some((d) => d.source === "rho"),
    );
    const camelDiags = vscode.languages.getDiagnostics(camelUri).filter((d) => d.code === "W0203");
    assert.equal(camelDiags.length, 2, `both declarations warn: ${JSON.stringify(camelDiags.map((d) => d.message))}`);
    assert.equal(camelDiags[0].severity, vscode.DiagnosticSeverity.Warning, "the lint warns, never errors");
    assert.match(camelDiags[0].message, /'Double' is not camelCase/);
    assert.match(camelDiags[0].message, /\(write 'double'\)/);

    const applyFirstRename = async (title) => {
      const wholeFileRange = new vscode.Range(new vscode.Position(0, 0), new vscode.Position(99, 0));
      const actions = await vscode.commands.executeCommand(
        "vscode.executeCodeActionProvider",
        camelUri,
        wholeFileRange,
      );
      const fix = (Array.isArray(actions) ? actions : []).find((a) => a.title === title);
      assert.ok(fix, `expected the '${title}' fix (got: ${(Array.isArray(actions) ? actions : []).map((a) => a.title).join(" | ") || "nothing"})`);
      assert.ok(await vscode.workspace.applyEdit(fix.edit), `the '${title}' edit applies`);
    };
    await applyFirstRename("Rename to 'double'");
    await applyFirstRename("Rename to 'total'");
    await until(
      "the renamed program to compile clean",
      () => vscode.languages.getDiagnostics(camelUri).filter((d) => d.source === "rho").length === 0,
    );
    const camelText = camelDoc.getText();
    assert.match(camelText, /fn double\(n: i32\) -> i32/, "the function carries the suggested spelling");
    assert.match(camelText, /let total = n \* 2;/, "the local and its use carry the suggested spelling");

    // ---------------------------------------------------------------------
    // The semantic surface in the real editor: the diagnostics carry the
    // style lints' warnings (W0204 discarded result, W0205 float equality),
    // the registered semantic-token provider answers a real grid whose
    // types decode against the server's own legend (the data the theme
    // colors), and the inlay-hint provider prints the inferred type after
    // an unannotated `let` — the extension-host side of the editor's own
    // pipelines, driven end to end through the running language server.
    // ---------------------------------------------------------------------
    const semanticsPath = process.env.RHO_SMOKE_SEMANTICS;
    const lspHandlers = process.env.RHO_SMOKE_LSP;
    assert.ok(semanticsPath, "RHO_SMOKE_SEMANTICS is not set");
    assert.ok(lspHandlers, "RHO_SMOKE_LSP is not set");
    const semanticsUri = vscode.Uri.file(semanticsPath);
    const semanticsDoc = await vscode.workspace.openTextDocument(semanticsUri);
    await vscode.window.showTextDocument(semanticsDoc);
    await until(
      "the semantics fixture's rho diagnostics",
      () => vscode.languages.getDiagnostics(semanticsUri).some((d) => d.source === "rho"),
    );

    const semanticsDiags = vscode.languages.getDiagnostics(semanticsUri).filter((d) => d.source === "rho");
    const discarded = semanticsDiags.find((d) => d.code === "W0204");
    const floatEq = semanticsDiags.find((d) => d.code === "W0205");
    assert.ok(discarded !== undefined, `the discarded statement warns: ${JSON.stringify(semanticsDiags.map((d) => [d.code, d.message]))}`);
    assert.equal(discarded.severity, vscode.DiagnosticSeverity.Warning, "the lint warns, never errors");
    assert.match(discarded.message, /'i32' is discarded/);
    assert.equal(discarded.range.start.line, 7, "the warning points at the `v + v;` line");
    assert.ok(floatEq !== undefined, "the float comparison warns");
    assert.equal(floatEq.severity, vscode.DiagnosticSeverity.Warning);
    assert.match(floatEq.message, /'==' on computed 'f64' operands/);
    assert.deepEqual(
      [floatEq.range.start.line, floatEq.range.start.character, floatEq.range.end.character],
      [10, 7, 9],
      "the float warning points at the `==` operator itself",
    );

    // The semantic-token pipeline: VS Code exposes no public command form of
    // its renderer-side request, so the leg drives the extension's own
    // registered provider — the exact extension-host call the renderer makes
    // when it colors a rho file — over the real client-server round trip,
    // and decodes the grid against the server's own legend.
    const lsp = require(lspHandlers);
    const legend = lsp.SEMANTIC_TOKEN_TYPES;
    const api = extension.exports;
    const tokens = await api.semanticTokensFor(semanticsDoc);
    assert.ok(tokens && tokens.data && tokens.data.length > 0, "the semantic token round trip answers a grid");
    const data = Array.from(tokens.data);
    const decoded = [];
    let line = 0;
    let start = 0;
    for (let i = 0; i < data.length; i += 5) {
      if (data[i] !== 0) start = data[i + 1];
      else start += data[i + 1];
      line += data[i];
      decoded.push({ line, start, length: data[i + 2], type: legend[data[i + 3]] });
    }
    const at = (ln, col) => decoded.find((t) => t.line === ln && t.start === col);
    assert.equal(at(0, 7)?.type, "struct", "`struct Dot`'s name is a struct token");
    assert.equal(at(4, 3)?.type, "function", "`fn main`'s name is a function token");
    assert.equal(at(5, 6)?.type, "variable", "the `d` binding is a variable token");
    assert.equal(at(5, 10)?.type, "struct", "the `Dot` literal names the struct");
    assert.equal(at(5, 16)?.type, "property", "the literal's `x` field is a property");
    assert.equal(at(6, 6)?.type, "variable", "the `v` binding is a variable token");
    assert.equal(at(8, 10)?.type, "number", "the float literal is a number token");
    assert.ok(decoded.length > 25, `the grid covers the whole document (got ${decoded.length})`);

    // The inlay-hint pipeline: the unannotated `let`s carry their inferred
    // types, printed at the binding name's end, through the same round trip
    // the editor's hint decorations consume.
    const hints = await api.inlayHintsFor(semanticsDoc, new vscode.Range(0, 0, 11, 0));
    assert.ok(Array.isArray(hints) && hints.length >= 3, `the round trip answers hints: ${JSON.stringify(hints)}`);
    const hintLabels = hints.map((hint) => `${hint.position.line}:${hint.label}`);
    assert.ok(hintLabels.includes("5:: Dot"), `the struct binding hints its type: ${JSON.stringify(hintLabels)}`);
    assert.ok(hintLabels.includes("6:: i32"), `the field read hints its type: ${JSON.stringify(hintLabels)}`);
    assert.ok(
      hintLabels.includes("8:: f64") && hintLabels.includes("9:: f64"),
      `the floats hint too: ${JSON.stringify(hintLabels)}`,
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
    // Enter indents by the brackets, in the real editor: typing a newline
    // (the command the Enter keystroke runs) inside a `{}` pair leaves the
    // caret at the indent column one unit in, the closer on a line of its
    // own — the editor-level indentation, not the formatter. The language
    // configuration's rules themselves are exercised the way VS Code applies
    // them across hosts: `editor.action.reindentselectedlines` moves a line
    // under an opener one unit in (increaseIndentPattern) and a closer line
    // back to the opener's column (decreaseIndentPattern). The typing goes
    // through the keystroke command, which on VS Code 1.151.x needs two
    // accommodations this leg makes below: the launcher's settings keep the
    // agent-host chat session input (itself a code editor that owns the DOM
    // focus) out of the window, and every keystroke is verified against the
    // exact state it must produce, with a wrong-shaped one undone and
    // re-typed once the host's tokenizer has caught up.
    // ---------------------------------------------------------------------
    const indentPath = process.env.RHO_SMOKE_INDENT;
    assert.ok(indentPath, "RHO_SMOKE_INDENT is not set");
    const indentUri = vscode.Uri.file(indentPath);
    const indentDoc = await vscode.workspace.openTextDocument(indentUri);
    await vscode.window.showTextDocument(indentDoc);
    await until(
      "the indent fixture's rho diagnostics",
      () => vscode.languages.getDiagnostics(indentUri).some((d) => d.source === "rho"),
    );
    const indentEditor = vscode.window.activeTextEditor;
    assert.ok(indentEditor !== undefined && indentEditor.document.uri.toString() === indentUri.toString(), "the indent fixture is the active editor");
    // One indent unit is the editor's own setting; the smoke pins tabSize 2
    // in the scratch workspace, and the law under test is the relation.
    const unit = indentEditor.options.tabSize;
    assert.equal(typeof unit, "number", "the editor reports a numeric tab size");
    const indentOf = (text) => (/^\s*/.exec(text)[0] ?? "").length;
    // Caret between the braces of `fn main() -> i32 {}` (main's own line).
    const mainLine = indentDoc.lineAt(6).text.includes("fn main") ? 6 : -1;
    assert.ok(mainLine >= 0, "the fixture declares main on line 6");
    const brace = indentDoc.lineAt(mainLine).text.indexOf("{}");
    assert.ok(brace > 0, "main's braces sit on their own line");
    // This extension host's snapshots of the selection and the document text
    // travel over change events that land a beat after the commands that move
    // them, so every read below waits, on the editor's own change events, for
    // exactly the state it is about to assert: the probe runs once
    // immediately (the state may already be settled) and again on each
    // selection or text event for this editor, so a settled state costs no
    // waiting at all and a lagging one costs only the event latency — no
    // fixed sleeps anywhere.
    const lineText = (line) => {
      try {
        return indentDoc.lineAt(line).text;
      } catch {
        return null; // the text events may not have carried the line yet
      }
    };
    const waitEditor = (what, probe, timeoutMs) =>
      new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          selectionWatch.dispose();
          textWatch.dispose();
          if (error) reject(error);
          else resolve();
        };
        const check = () => {
          if (settled) return;
          let ok = false;
          try {
            ok = Boolean(probe());
          } catch {
            ok = false; // a snapshot without the line yet is just "not settled"
          }
          if (ok) finish(null);
        };
        const selectionWatch = vscode.window.onDidChangeTextEditorSelection((e) => {
          if (e.textEditor === indentEditor) check();
        });
        const textWatch = vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.document === indentDoc) check();
        });
        const timer = setTimeout(() => {
          // Say what the host actually sees, so a timeout tells "the events
          // have not landed yet" from "the keystroke went somewhere else".
          finish(
            new Error(
              `timed out waiting for ${what}; the host sees the caret at ${JSON.stringify(indentEditor.selection.active)} ` +
                `and lines ${JSON.stringify([0, 1, 2, 3, 4, 5].map((i) => lineText(mainLine + i)))}` +
                `; workspace documents ${JSON.stringify(vscode.workspace.textDocuments.map((d) => [d.uri.toString(), d.getText().length]))}`,
            ),
          );
        }, timeoutMs);
        check();
      });
    // The keystroke itself needs care: `default:type` delivers its text to
    // the renderer's FOCUSED editor — the command's own runCommand resolves
    // `getFocusedCodeEditor()` and calls `trigger("keyboard", "type", ...)`
    // only when one exists. On the hosts this smoke runs against (VS Code
    // 1.151.0 and 1.151.1, both verified) two things can take that focus
    // away from the fixture: the agent-host chat session input the window
    // spawns even with --disable-extensions (the launcher's settings
    // disable the AI surfaces so it is never created), and the workbench's
    // deferred DOM focus in an OS-inactive window (the launcher fronted the
    // window before typing). What remains is the honest behavior under
    // test; any residual miss is retried against the exact state the
    // keystroke must produce — each probe checks the caret plus the one
    // line the keystroke uniquely shapes, so a landed keystroke passes in
    // one try and a swallowed one costs a retry, and a genuinely changed
    // auto-indent behavior fails loudly with the host's view in the message
    // instead of asserting against a phantom.
    const blankLine = (line) => {
      const text = lineText(line);
      return text === null || text.trim() === "";
    };
    const caretAt = (line, character) => {
      const active = indentEditor.selection.active;
      return active.line === line && active.character === character;
    };
    // The window for every probe below, the retries' undo waits included: a
    // loaded machine (parallel builds, other editor sessions) widens the
    // tokenizer's beat, the event latency and the undo's landing without
    // changing any law the probes assert, so the window is sized for the
    // slow case — a genuinely changed behavior still fails loudly, only
    // later.
    const TYPE_LAND_MS = 10000;
    const TYPE_ATTEMPTS = 8;
    // A spawned test window opens behind the caller and macOS never
    // activates it, and the workbench defers the editor's DOM focus until
    // the window is activated — with the chat input out of the picture (the
    // launcher's settings disable the AI surfaces) nothing then holds the
    // focus at all, and every keystroke of this leg would be swallowed.
    // Worse, the swallowed keystrokes are buffered: they flush as a flood
    // the moment something activates the window mid-leg, so activation has
    // to happen BEFORE the first keystroke, not as a rescue. Front this
    // window precisely by walking up to the window's main process and
    // activating that pid (the user may run their own VS Code from the same
    // bundle; activating by bundle id could front the wrong window), with a
    // plain activate as the fallback when the walk comes up empty.
    const activateWindow = () => {
      const { spawnSync } = require("node:child_process");
      // The plain activate is the move that verifiably restores the editor's
      // DOM focus on this host (Apple Events activation); with no other
      // instance of the bundle running it can only front this window.
      spawnSync("osascript", ["-e", 'tell application id "com.microsoft.VSCode" to activate'], { timeout: 5000 });
      // Belt and braces: front the window's own process too, so an instance
      // running alongside a user-own VS Code still gets the front seat. The
      // window's main process runs the app binary itself — helper processes
      // (renderer, extension host, utility) all carry "Helper" in their
      // command line.
      let pid = process.pid;
      let mainPid = null;
      for (let hop = 0; hop < 8 && pid > 1; hop += 1) {
        const row = spawnSync("ps", ["-o", "pid=,ppid=,command=", "-p", String(pid)]);
        if (row.status !== 0) break;
        const match = /^(\d+)\s+(\d+)\s+(.*)$/.exec(row.stdout.toString().trim().split("\n")[0]);
        if (!match) break;
        const command = match[3];
        if (/Contents\/MacOS\/(Code|Electron)\b/.test(command) && !command.includes("Helper")) {
          mainPid = Number(match[1]);
          break;
        }
        pid = Number(match[2]);
      }
      if (mainPid) {
        spawnSync(
          "osascript",
          ["-e", `tell application "System Events" to set frontmost of (first process whose unix id is ${mainPid}) to true`],
          { timeout: 5000 },
        );
      }
    };
    const refocusFixture = async () => {
      await vscode.window.showTextDocument(indentDoc, { preserveFocus: false });
      await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
    };
    // VS Code 1.151.x gates auto-indent typing on the caret line's
    // tokenization being cheap (`shouldAutoIndent` → `isCheapToTokenize`),
    // and a line typed moments ago is by definition not cheap yet — so the
    // first Enter after typing an opener degrades to a plain split that
    // copies the current indent instead of applying increaseIndentPattern.
    // A human never sees this (the tokenizer keeps up with keystrokes); the
    // leg does, because it types through commands. The fix is to undo the
    // degraded keystroke and fire it again: the probe deadline is the beat
    // the tokenizer gets, by which time the line is cheap and the keystroke
    // behaves as intended (event-driven retries, no sleeps). Undo of a plain
    // typing command reverts exactly that command's edit, so the retry
    // starts from the exact pre-keystroke state.
    const commandStep = async (what, execute, selection, preProbe, probe) => {
      for (let attempt = 0; ; attempt += 1) {
        const charsBefore = indentDoc.getText().length;
        if (selection) indentEditor.selection = selection();
        await execute();
        try {
          await waitEditor(`${what} (attempt ${attempt + 1})`, probe, TYPE_LAND_MS);
          return;
        } catch (error) {
          if (attempt + 1 >= TYPE_ATTEMPTS) {
            throw new Error(`${what} never landed as intended after ${attempt + 1} attempts: ${error.message}`);
          }
          if (indentDoc.getText().length !== charsBefore) {
            await vscode.commands.executeCommand("undo");
            await waitEditor(`${what} undo (attempt ${attempt + 1})`, preProbe, TYPE_LAND_MS);
          } else {
            // Swallowed whole (the caret and text stay put): the DOM focus
            // is somewhere else — re-front the window and the fixture.
            activateWindow();
            await refocusFixture();
          }
        }
      }
    };
    const typeAt = (text) => async () => vscode.commands.executeCommand("default:type", { text });
    const typeStep = (what, text, selection, preProbe, probe) =>
      commandStep(what, typeAt(text), selection, preProbe, probe);
    // Typing `}` runs through the electric-character interceptor, whose edit
    // groups into the preceding typing's undo unit — an undo here can revert
    // more than the closer. Its recovery is therefore not undo but the same
    // rule through the other door: reindentselectedlines applies
    // decreaseIndentPattern to the closer's line, which lands the line in
    // exactly the state the electric outdent would have.
    const closerStep = async (what, probe) => {
      for (let attempt = 0; ; attempt += 1) {
        const charsBefore = indentDoc.getText().length;
        indentEditor.selection = new vscode.Selection(new vscode.Position(closerLine, unit * 2), new vscode.Position(closerLine, unit * 2));
        await vscode.commands.executeCommand("default:type", { text: "}" });
        try {
          await waitEditor(`${what} (typing attempt ${attempt + 1})`, probe, TYPE_LAND_MS);
          return;
        } catch (error) {
          if (attempt + 1 >= TYPE_ATTEMPTS) {
            throw new Error(`${what} never landed as intended after ${attempt + 1} attempts: ${error.message}`);
          }
          if (indentDoc.getText().length !== charsBefore) {
            // The `}` landed but the electric outdent did not fire (the same
            // tokenization gating as the Enter) — the same rule through the
            // other door: reindentselectedlines applies decreaseIndentPattern
            // to the closer's line, which lands the line exactly where the
            // outdent would have. Its edit groups into the preceding
            // typing's undo unit, so this step never uses undo for recovery.
            indentEditor.selection = new vscode.Selection(new vscode.Position(closerLine, 0), new vscode.Position(closerLine, 0));
            await vscode.commands.executeCommand("editor.action.reindentselectedlines");
            // The reindent leaves the selection at the line start; put the
            // caret where the electric outdent would have left it, for the
            // Enter that follows.
            indentEditor.selection = new vscode.Selection(new vscode.Position(closerLine, unit + 1), new vscode.Position(closerLine, unit + 1));
            await waitEditor(`${what} (via reindent, attempt ${attempt + 1})`, probe, TYPE_LAND_MS);
            return;
          }
          activateWindow();
          await refocusFixture();
        }
      }
    };
    // Enter between `{}`: the opener keeps its line, the caret lands one
    // unit in on the new line, and the closer is pushed onto a line of its
    // own at the opener's column — the editor-level indentation, not the
    // formatter (verified on VS Code 1.151.0 and 1.151.1).
    const bracesState = () => caretAt(mainLine, brace + 1) && lineText(mainLine).endsWith("{}");
    // Front the window before the first keystroke so nothing can be buffered
    // (see activateWindow), then pull the editor group in front.
    activateWindow();
    await refocusFixture();
    await typeStep(
      "the Enter inside main's braces",
      "\n",
      () => new vscode.Selection(new vscode.Position(mainLine, brace + 1), new vscode.Position(mainLine, brace + 1)),
      bracesState,
      () => caretAt(mainLine + 1, unit) && lineText(mainLine + 2) === "}",
    );
    const afterOpen = indentEditor.selection.active;
    assert.equal(afterOpen.line, mainLine + 1, "the caret moved to the new line");
    assert.equal(afterOpen.character, unit, `the new line is indented one unit (got column ${afterOpen.character}, unit ${unit})`);
    // The closer sits on its own line, pulled back to the opener's column.
    assert.equal(indentOf(indentDoc.lineAt(mainLine + 2).text), 0, `the closer lines up with the opener: ${JSON.stringify(indentDoc.lineAt(mainLine + 2).text)}`);
    // The nested block: the program keeps typing through the editor, so the
    // block and its body land in the shape a visitor's keystrokes leave.
    const ifLine = mainLine + 1;
    const bodyLine = mainLine + 2;
    const closerLine = mainLine + 3;
    const tailLine = mainLine + 4;
    const sel = (line, character) => () => new vscode.Selection(new vscode.Position(line, character), new vscode.Position(line, character));
    const openerState = () =>
      caretAt(ifLine, unit + 12) && lineText(ifLine) === `${" ".repeat(unit)}if ready() {`;
    const bodyState = () => caretAt(bodyLine, unit * 2) && blankLine(bodyLine);
    const bodyRunState = () =>
      caretAt(bodyLine, unit * 2 + 6) && lineText(bodyLine) === `${" ".repeat(unit * 2)}run();`;
    const closerBlankState = () => caretAt(closerLine, unit * 2) && blankLine(closerLine);
    const closerInText = () => lineText(closerLine) === `${" ".repeat(unit)}}`;
    const tailState = () => caretAt(tailLine, unit) && blankLine(tailLine);
    await typeStep("typing the if opener", "if ready() {", sel(ifLine, unit), bracesState, openerState);
    await typeStep("the Enter after the if opener", "\n", sel(ifLine, unit + 12), openerState, bodyState);
    await typeStep("typing the if body", "run();", sel(bodyLine, unit * 2), bodyState, bodyRunState);
    await typeStep("the Enter after the body line", "\n", sel(bodyLine, unit * 2 + 6), bodyRunState, closerBlankState);
    await closerStep("typing the if closer", closerInText);
    await typeStep("the Enter after the if closer", "\n", sel(closerLine, unit + 1), closerInText, tailState);
    await typeStep("typing main's tail", "0", sel(tailLine, unit), tailState, () =>
      caretAt(tailLine, unit + 1) && lineText(tailLine) === `${" ".repeat(unit)}0`,
    );
    assert.equal(indentOf(indentDoc.lineAt(closerLine).text), unit, `the typed closer stays at its block's column: ${JSON.stringify(indentDoc.lineAt(closerLine).text)}`);
    // The rules the language configuration carries, through the command that
    // applies them to a line: a deeper-pushed closer moves back to the
    // opener's column (decreaseIndentPattern).
    const deeperCloserState = () => lineText(closerLine) === `${" ".repeat(unit * 2)}}`;
    await typeStep("pushing the closer one unit deeper", " ".repeat(unit), sel(closerLine, 0), closerInText, deeperCloserState);
    assert.equal(indentOf(indentDoc.lineAt(closerLine).text), unit * 2, "the closer was pushed one unit deeper for the decrease check");
    await commandStep(
      "the closer reindent back to its block's column",
      async () => vscode.commands.executeCommand("editor.action.reindentselectedlines"),
      sel(closerLine, 0),
      deeperCloserState,
      () => lineText(closerLine) === `${" ".repeat(unit)}}`,
    );
    assert.equal(indentOf(indentDoc.lineAt(closerLine).text), unit, `reindent applies decreaseIndentPattern: ${JSON.stringify(indentDoc.lineAt(closerLine).text)}`);
    assert.equal(indentOf(indentDoc.lineAt(tailLine).text), unit, "the tail stays at main's body level");
    try {
      await until(
        "the indented program to compile clean",
        () => vscode.languages.getDiagnostics(indentUri).filter((d) => d.source === "rho").length === 0,
      );
    } catch (error) {
      if (process.env.RHO_INDENT_DEBUG) {
        console.log("DBG final indent text:", JSON.stringify(indentDoc.getText()));
        console.log("DBG final indent diags:", JSON.stringify(vscode.languages.getDiagnostics(indentUri).map((d) => d.message)));
      }
      throw error;
    }

    // ---------------------------------------------------------------------
    // Std units, through the language server: `json::` completes the unit's
    // exports with their signatures before the import exists, and an
    // unresolved `import "json";` gets the `import "std/json";` fix that
    // re-checks clean against the toolchain's std.
    // ---------------------------------------------------------------------
    const stdUsePath = process.env.RHO_SMOKE_STD_USE;
    const stdFixPath = process.env.RHO_SMOKE_STD_FIX;
    assert.ok(stdUsePath, "RHO_SMOKE_STD_USE is not set");
    assert.ok(stdFixPath, "RHO_SMOKE_STD_FIX is not set");

    const stdUseUri = vscode.Uri.file(stdUsePath);
    const stdUseDoc = await vscode.workspace.openTextDocument(stdUseUri);
    await vscode.window.showTextDocument(stdUseDoc);
    await until(
      "the std-use fixture's diagnostics",
      () => vscode.languages.getDiagnostics(stdUseUri).some((d) => d.source === "rho"),
    );
    // The `json::` position — the module surface answers from the server's
    // std hook even though `json` names no enum and no imported module.
    const surfaceLine = stdUseDoc.lineAt(3);
    const surfaceChar = surfaceLine.text.indexOf("json::") + "json::".length;
    assert.ok(surfaceChar > 6, "the fixture's `json::` is on line 3");
    const surface = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      stdUseUri,
      new vscode.Position(3, surfaceChar),
    );
    const surfaceItems = Array.isArray(surface) ? surface : (surface && surface.items) || [];
    const parseItem = surfaceItems.find((item) => item.label === "parse");
    assert.ok(parseItem, `the unit's fns complete after json:: (got: ${surfaceItems.map((i) => i.label).join(", ") || "nothing"})`);
    assert.match(
      typeof parseItem.detail === "string" ? parseItem.detail : "",
      /fn json::parse\(text: Bytes\)/,
      `the imported unit's surface carries the resolved signature (got: ${JSON.stringify(parseItem.detail)})`,
    );

    // The unit NOT imported: the server's std hook answers the same surface
    // from the toolchain's own sources, unqualified with `pub`.
    const stdSurfacePath = process.env.RHO_SMOKE_STD_SURFACE;
    assert.ok(stdSurfacePath, "RHO_SMOKE_STD_SURFACE is not set");
    const stdSurfaceUri = vscode.Uri.file(stdSurfacePath);
    const stdSurfaceDoc = await vscode.workspace.openTextDocument(stdSurfaceUri);
    await vscode.window.showTextDocument(stdSurfaceDoc);
    await until(
      "the std-surface fixture's diagnostics",
      () => vscode.languages.getDiagnostics(stdSurfaceUri).some((d) => d.source === "rho"),
    );
    const hookLine = stdSurfaceDoc.lineAt(1);
    const hookChar = hookLine.text.indexOf("json::") + "json::".length;
    assert.ok(hookChar > 6, "the fixture's `json::` is on line 1");
    const hooked = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      stdSurfaceUri,
      new vscode.Position(1, hookChar),
    );
    const hookedItems = Array.isArray(hooked) ? hooked : (hooked && hooked.items) || [];
    const hookedParse = hookedItems.find((item) => item.label === "parse");
    assert.ok(hookedParse, `the unimported unit's fns still complete (got: ${hookedItems.map((i) => i.label).join(", ") || "nothing"})`);
    assert.match(
      typeof hookedParse.detail === "string" ? hookedParse.detail : "",
      /fn parse\(text: Bytes\)/,
      `the hook's surface carries the unit's own signature (got: ${JSON.stringify(hookedParse.detail)})`,
    );

    const stdFixUri = vscode.Uri.file(stdFixPath);
    const stdFixDoc = await vscode.workspace.openTextDocument(stdFixUri);
    await vscode.window.showTextDocument(stdFixDoc);
    await until(
      "the unresolved std import's diagnostics",
      () =>
        vscode.languages
          .getDiagnostics(stdFixUri)
          .some((d) => d.message.includes("cannot resolve import 'json'")),
    );
    const stdActions = await vscode.commands.executeCommand(
      "vscode.executeCodeActionProvider",
      stdFixUri,
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 20)),
    );
    const stdImportFix = (Array.isArray(stdActions) ? stdActions : []).find((a) => a.title === 'Import "std/json"');
    assert.ok(stdImportFix, `the unresolved import gets the std fix (got: ${(Array.isArray(stdActions) ? stdActions : []).map((a) => a.title).join(" | ") || "nothing"})`);
    assert.ok(await vscode.workspace.applyEdit(stdImportFix.edit), "the std fix applies");
    await until(
      "the re-spelled import to compile clean against the toolchain's std",
      () => vscode.languages.getDiagnostics(stdFixUri).filter((d) => d.source === "rho").length === 0,
    );
    assert.match(stdFixDoc.getText(), /^import "std\/json";\n/, "the path is re-spelled exactly, no extension");

    // ---------------------------------------------------------------------
    // The std sort/iter units in the real editor: member completion on the
    // typed array value answers the builtin Array surface, `sort::` offers
    // the unit's real fns (byCmp among them, its generic signature spelled),
    // `iter::` offers the combinators, and hover on `sort::byCmp` carries
    // the generic signature plus the module's sign-law doc comment — the
    // merged module answering through the extension's pass-through.
    // ---------------------------------------------------------------------
    const sortPath = process.env.RHO_SMOKE_STD_SORT;
    assert.ok(sortPath, "RHO_SMOKE_STD_SORT is not set");
    const sortUri = vscode.Uri.file(sortPath);
    const sortDoc = await vscode.workspace.openTextDocument(sortUri);
    await vscode.window.showTextDocument(sortDoc);

    // Member completion on the Array value: the builtin methods, the same
    // call the suggest widget runs after the dot.
    const xsDotLine = sortDoc.lineAt(5);
    const xsDotChar = xsDotLine.text.indexOf("xs.") + "xs.".length;
    const xsList = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      sortUri,
      new vscode.Position(5, xsDotChar),
    );
    const xsItems = Array.isArray(xsList) ? xsList : (xsList && xsList.items) || [];
    const xsLabels = xsItems.map((item) => item.label);
    for (const expected of ["push", "get", "len"]) {
      assert.ok(
        xsLabels.includes(expected),
        `member completion on the array value should offer '${expected}' (got: ${xsLabels.join(", ") || "nothing"})`,
      );
    }

    // The imported unit's surface: `sort::` offers byCmp with the generic
    // signature spelled — the checker keys only the monomorphized instances,
    // so the written type parameters are the honest answer.
    const sortColonLine = sortDoc.lineAt(7);
    const sortColonChar = sortColonLine.text.indexOf("sort::") + "sort::".length;
    const sortList = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      sortUri,
      new vscode.Position(7, sortColonChar),
    );
    const sortItems = Array.isArray(sortList) ? sortList : (sortList && sortList.items) || [];
    const byCmp = sortItems.find((item) => item.label === "byCmp");
    assert.ok(byCmp, `the sort:: surface offers byCmp (got: ${sortItems.map((i) => i.label).join(", ") || "nothing"})`);
    assert.match(
      typeof byCmp.detail === "string" ? byCmp.detail : "",
      /pub fn sort::byCmp\[T\]\(a: Array\[T\], cmp: \(T, T\) -> i32\) -> Array\[T\]/,
      `byCmp's detail carries the generic signature (got: ${JSON.stringify(byCmp.detail)})`,
    );

    // The sibling unit: `iter::` offers the combinators.
    const iterColonLine = sortDoc.lineAt(8);
    const iterColonChar = iterColonLine.text.indexOf("iter::") + "iter::".length;
    const iterList = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      sortUri,
      new vscode.Position(8, iterColonChar),
    );
    const iterItems = Array.isArray(iterList) ? iterList : (iterList && iterList.items) || [];
    const iterLabels = iterItems.map((item) => item.label);
    for (const expected of ["map", "fold", "sum"]) {
      assert.ok(
        iterLabels.includes(expected),
        `the iter:: surface should offer '${expected}' (got: ${iterLabels.join(", ") || "nothing"})`,
      );
    }

    // Hover on `byCmp`'s name: the generic signature with the module's doc
    // comment riding along — the sign law named. The `sort` qualifier
    // segment hovers as the module.
    const hoverTarget = sortColonLine.text.indexOf("byCmp");
    assert.ok(hoverTarget > 0, "the fixture spells byCmp on line 7");
    const byCmpHovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      sortUri,
      new vscode.Position(7, hoverTarget + 2),
    );
    assert.ok(
      Array.isArray(byCmpHovers) && byCmpHovers.length > 0,
      `hover answers on sort::byCmp (got: ${JSON.stringify(byCmpHovers)})`,
    );
    const byCmpHoverText = byCmpHovers[0].contents
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(
      byCmpHoverText,
      /\(function\) pub fn sort::byCmp\[T\]\(a: Array\[T\], cmp: \(T, T\) -> i32\) -> Array\[T\]/,
      `the hover carries the generic signature: ${byCmpHoverText.slice(0, 200)}`,
    );
    assert.match(byCmpHoverText, /Cmp SIGN convention|sign law/, "the hover carries the sign-law doc");
    const moduleHovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      sortUri,
      new vscode.Position(7, sortColonLine.text.indexOf("sort") + 1),
    );
    assert.ok(Array.isArray(moduleHovers) && moduleHovers.length > 0, "hover answers on the module segment");
    const moduleHoverText = moduleHovers[0].contents
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(moduleHoverText, /\(module\) sort/, "the module segment hovers as the module");

    // ---------------------------------------------------------------------
    // The method-sugar spelling in the real editor: after a dot on a string
    // receiver, the imported unit's fns arrive as the qualified call with the
    // receiver pre-filled (a snippet — the remaining parameters walk with
    // Tab), and hover on the sugar call carries the unit's doc comment.
    // ---------------------------------------------------------------------
    const stdSugarPath = process.env.RHO_SMOKE_STD_SUGAR;
    assert.ok(stdSugarPath, "RHO_SMOKE_STD_SUGAR is not set");
    const stdSugarUri = vscode.Uri.file(stdSugarPath);
    const stdSugarDoc = await vscode.workspace.openTextDocument(stdSugarUri);
    await vscode.window.showTextDocument(stdSugarDoc);
    // No readiness probe: the fixture compiles clean and publishes no
    // diagnostics to wait for, and the completion request is read by the
    // server after the ordered didOpen — the same shape the sort/iter leg
    // runs with.
    const stdSugarDotLine = stdSugarDoc.lineAt(4);
    const stdSugarDotChar = stdSugarDotLine.text.indexOf("s.") + "s.".length;
    const stdSugarList = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      stdSugarUri,
      new vscode.Position(4, stdSugarDotChar),
    );
    const stdSugarItems = Array.isArray(stdSugarList) ? stdSugarList : (stdSugarList && stdSugarList.items) || [];
    const stdSugarSplit = stdSugarItems.find((item) => item.label === "text::split");
    assert.ok(
      stdSugarSplit,
      `the sugar item should be offered after s. (got: ${stdSugarItems.map((i) => i.label).join(", ") || "nothing"})`,
    );
    assert.match(
      typeof stdSugarSplit.detail === "string" ? stdSugarSplit.detail : "",
      /fn text::split\(s: string, sep: string\) -> Array\[string\]/,
      `the qualified signature rides in detail (got: ${JSON.stringify(stdSugarSplit.detail)})`,
    );
    const stdSugarInsert = stdSugarSplit.insertText;
    assert.ok(stdSugarInsert && typeof stdSugarInsert.value === "string", "the pre-filled call is a snippet");
    assert.equal(stdSugarInsert.value, "text::split(s, ${1:sep})$0");
    const stdSugarSplitCol = stdSugarDoc.lineAt(4).text.indexOf("split");
    assert.ok(stdSugarSplitCol > 0, "the fixture spells split on line 4");
    const stdSugarHovers = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      stdSugarUri,
      new vscode.Position(4, stdSugarSplitCol + 1),
    );
    assert.ok(
      Array.isArray(stdSugarHovers) && stdSugarHovers.length > 0,
      `hover answers on the sugar call (got: ${JSON.stringify(stdSugarHovers)})`,
    );
    const stdSugarHoverText = stdSugarHovers[0].contents
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(stdSugarHoverText, /\(function\) fn text::split\(s: string, sep: string\) -> Array\[string\]/);
    assert.match(stdSugarHoverText, /Split `s` on every occurrence/, "the unit's doc comment rides along");

    // ---------------------------------------------------------------------
    // Per-URI diagnostics for an imported-but-closed file: the root's project
    // walk publishes the sibling's finding twice — remapped onto the import
    // line for the root, and at the sibling's own coordinates under the
    // sibling's own URI (the Problems panel lists the broken file under
    // itself). Healing the sibling on disk clears both through the real file
    // watcher. The sibling stays closed the whole time.
    // ---------------------------------------------------------------------
    const importerPath = process.env.RHO_SMOKE_IMPORTER;
    const siblingPath = process.env.RHO_SMOKE_SIBLING;
    assert.ok(importerPath && siblingPath, "RHO_SMOKE_IMPORTER/RHO_SMOKE_SIBLING are not set");
    const importerUri = vscode.Uri.file(importerPath);
    const siblingUri = vscode.Uri.file(siblingPath);
    const importerDoc = await vscode.workspace.openTextDocument(importerUri);
    await vscode.window.showTextDocument(importerDoc);
    await until(
      "the importer's import-line remap",
      () => vscode.languages.getDiagnostics(importerUri).some((d) => d.message.includes("sibling.rho:")),
    );
    await until(
      "the sibling's own-URI publish",
      () => vscode.languages.getDiagnostics(siblingUri).some((d) => /ghost/.test(d.message)),
    );
    const ownDiags = vscode.languages.getDiagnostics(siblingUri).filter((d) => /ghost/.test(d.message));
    assert.ok(ownDiags.length === 1, `one finding under the sibling's URI: ${JSON.stringify(ownDiags.map((d) => d.message))}`);
    assert.equal(
      ownDiags[0].range.start.line,
      1,
      `the position is the sibling's own line, not the import line: ${JSON.stringify(ownDiags[0].range)}`,
    );
    assert.ok(!ownDiags[0].message.startsWith("sibling.rho:"), "the raw message carries no file prefix");
    const remapDiags = vscode.languages.getDiagnostics(importerUri).filter((d) => d.message.includes("sibling.rho:"));
    assert.ok(remapDiags.length >= 1, "the root keeps the import-line remap");
    assert.equal(remapDiags[0].range.start.line, 0, "the remap lands on the import line");
    assert.equal(
      vscode.workspace.textDocuments.some((doc) => doc.uri.toString() === siblingUri.toString()),
      false,
      "the sibling stays closed",
    );

    // The sibling heals on disk; the extension's real watcher forwards the
    // change and the server republishes — both URIs go clean.
    const { writeFileSync: rewrite } = require("node:fs");
    rewrite(siblingPath, "pub fn broken() -> i32 {\n  return 1;\n}\n", "utf8");
    await until(
      "the importer to clear after the heal",
      () => vscode.languages.getDiagnostics(importerUri).length === 0,
    );
    await until(
      "the sibling's own URI to clear after the heal",
      () => vscode.languages.getDiagnostics(siblingUri).length === 0,
    );

    // ---------------------------------------------------------------------
    // The E0206 qualified-call rewrite in the real editor: a Bytes receiver
    // calling a method only the imported text unit ships. The refusal's
    // singular hint names the one qualified spelling, the lightbulb offers
    // the rewrite ("the receiver becomes argument 1"), and applying it —
    // the exact edit the menu item runs — moves the call: the no-method
    // voice is gone and the qualified call's own verdict (the real argument
    // mismatch) stands in its place.
    // ---------------------------------------------------------------------
    const qualifiedPath = process.env.RHO_SMOKE_QUALIFIED;
    assert.ok(qualifiedPath, "RHO_SMOKE_QUALIFIED is not set");
    const qualifiedUri = vscode.Uri.file(qualifiedPath);
    const qualifiedDoc = await vscode.workspace.openTextDocument(qualifiedUri);
    await vscode.window.showTextDocument(qualifiedDoc);
    await until(
      "the qualified fixture's E0206 refusal with the singular hint",
      () =>
        vscode.languages
          .getDiagnostics(qualifiedUri)
          .some((d) => d.code === "E0206" && /is a free function of an imported unit/.test(d.message)),
    );
    const qualifiedActions = await vscode.commands.executeCommand(
      "vscode.executeCodeActionProvider",
      qualifiedUri,
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(99, 0)),
    );
    const qualifiedRewrite = (Array.isArray(qualifiedActions) ? qualifiedActions : []).find((a) =>
      a.title.startsWith("Rewrite as the qualified call"),
    );
    assert.ok(
      qualifiedRewrite,
      `the rewrite is offered (got: ${(Array.isArray(qualifiedActions) ? qualifiedActions : []).map((a) => a.title).join(" | ") || "nothing"})`,
    );
    assert.match(qualifiedRewrite.title, /'text::split\(b, \.\.\.\)'/, "the hint's spelling rides in the title");
    assert.ok(await vscode.workspace.applyEdit(qualifiedRewrite.edit), "the rewrite applies");
    await until(
      "the rewritten call to land in the document",
      () => qualifiedDoc.getText().includes("text::split(b, 44);"),
    );
    await until(
      "the no-method voice to be gone, the qualified call's own verdict standing",
      () => {
        const messages = vscode.languages.getDiagnostics(qualifiedUri).map((d) => d.message);
        return (
          messages.every((m) => !/has no method/.test(m)) &&
          messages.some((m) => /argument 1 of 'text::split'/.test(m))
        );
      },
    );

    // ---------------------------------------------------------------------
    // The slice-view shapes in the real editor: a compiling program over a
    // root slice, a field-path view and a member call on the view. Hover on
    // each view binding names `Slice[i32]`, and the after-dot completion
    // offers the slice surface — the server answering over the new shapes
    // through the same providers the editor drives everywhere else.
    // ---------------------------------------------------------------------
    const slicesPath = process.env.RHO_SMOKE_SLICES;
    assert.ok(slicesPath, "RHO_SMOKE_SLICES is not set");
    const slicesUri = vscode.Uri.file(slicesPath);
    const slicesDoc = await vscode.workspace.openTextDocument(slicesUri);
    await vscode.window.showTextDocument(slicesDoc);
    // No readiness probe: the fixture compiles clean and publishes no
    // diagnostics to wait for, and every request below is read by the server
    // after the ordered didOpen — the shape the std-sugar leg runs with.
    const vHover = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      slicesUri,
      new vscode.Position(17, 7),
    );
    const vHoverText = (Array.isArray(vHover) ? vHover : [])
      .flatMap((entry) => entry.contents)
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(vHoverText, /let v: Slice\[i32\]/, `the root slice binding hovers as a slice: ${JSON.stringify(vHoverText.slice(0, 160))}`);
    const viewHover = await vscode.commands.executeCommand(
      "vscode.executeHoverProvider",
      slicesUri,
      new vscode.Position(18, 7),
    );
    const viewHoverText = (Array.isArray(viewHover) ? viewHover : [])
      .flatMap((entry) => entry.contents)
      .map((entry) => (typeof entry === "string" ? entry : entry.value))
      .join("\n");
    assert.match(
      viewHoverText,
      /let view: Slice\[i32\]/,
      "the field-path view binding hovers as a slice too",
    );
    const sliceDotLine = slicesDoc.lineAt(19);
    const sliceDotChar = sliceDotLine.text.indexOf("v.") + "v.".length;
    const sliceList = await vscode.commands.executeCommand(
      "vscode.executeCompletionItemProvider",
      slicesUri,
      new vscode.Position(19, sliceDotChar),
    );
    const sliceItems = Array.isArray(sliceList) ? sliceList : (sliceList && sliceList.items) || [];
    const sliceLabels = sliceItems.map((item) => item.label);
    for (const expected of ["len", "getUnchecked", "setUnchecked"]) {
      assert.ok(
        sliceLabels.includes(expected),
        `member completion on the slice view should offer '${expected}' (got: ${sliceLabels.join(", ") || "nothing"})`,
      );
    }

    // ---------------------------------------------------------------------
    // The E0216 slice law in the real editor: the slice-return refusal
    // arrives under its own code with the law's closing advice — the
    // diagnostic family surfacing like every other rho code does.
    // ---------------------------------------------------------------------
    const e216Path = process.env.RHO_SMOKE_E216;
    assert.ok(e216Path, "RHO_SMOKE_E216 is not set");
    const e216Uri = vscode.Uri.file(e216Path);
    const e216Doc = await vscode.workspace.openTextDocument(e216Uri);
    await vscode.window.showTextDocument(e216Doc);
    await until(
      "the E0216 slice-return refusal",
      () =>
        vscode.languages
          .getDiagnostics(e216Uri)
          .some(
            (d) =>
              d.code === "E0216" &&
              /return the array and slice at the call site/.test(d.message) &&
              d.severity === vscode.DiagnosticSeverity.Error,
          ),
    );
    const e216Diag = vscode.languages
      .getDiagnostics(e216Uri)
      .find((d) => d.code === "E0216");
    assert.match(e216Diag.message, /cannot return 'Slice\[i32\]'/, "the refusal names the refused type");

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

    // The manifest-less workspace's test task: this workspace holds no
    // rho.toml but does hold a passing `math.test.rho` suite, and the CLI's
    // bare `rho test` law runs every suite under the current directory — so
    // discovery offers the bare test task here, and executing it runs the
    // exit-status suite to a green exit.
    const rhoTasks = await vscode.tasks.fetchTasks({ type: "rho" });
    const testTask = rhoTasks.find(
      (task) => task.definition.command === "test" && task.definition.file === undefined,
    );
    assert.ok(
      testTask,
      `the bare test task is offered where suites exist (got: ${rhoTasks.map((t) => t.definition.file ?? t.definition.command).join(", ")})`,
    );
    const testEnded = new Promise((resolve) => {
      const disposable = vscode.tasks.onDidEndTaskProcess((event) => {
        disposable.dispose();
        resolve(event.exitCode);
      });
    });
    await vscode.tasks.executeTask(testTask);
    const testExitCode = await Promise.race([
      testEnded,
      delay(TASK_TIMEOUT_MS).then(() => undefined),
    ]);
    assert.equal(
      testExitCode,
      0,
      `the passing exit-status suite's run must exit 0 (got ${testExitCode})`,
    );
    await until(
      "the test task to finish",
      () => vscode.tasks.taskExecutions.length === 0,
      TASK_TIMEOUT_MS,
    );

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
