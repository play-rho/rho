/**
 * The extension's language-server client, exercised against the real
 * `@play-rho/lsp` server over stdio. VS Code itself is replaced by a small
 * stand-in that offers just the API the extension uses, so these tests prove
 * the client protocol and the provider wiring, not the editor integration.
 *
 * Run `pnpm build` first: the extension and the language server are loaded
 * from their build output.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, what, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The parts of the VS Code API the extension calls, with hooks for the test. */
function fakeVscode() {
  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }
  class Range {
    constructor(startLine, startCharacter, endLine, endCharacter) {
      // Both real signatures: four numbers, or a (start, end) pair of
      // Positions -- the extension builds ranges the second way.
      if (typeof startLine === "number") {
        this.start = new Position(startLine, startCharacter);
        this.end = new Position(endLine ?? startLine, endCharacter ?? startCharacter);
      } else {
        this.start = startLine;
        this.end = startCharacter ?? startLine;
      }
    }
  }
  class Uri {
    constructor(value) {
      this.value = value;
    }
    toString() {
      return this.value;
    }
    static parse(value) {
      return new Uri(value);
    }
  }
  class Location {
    constructor(uri, range) {
      this.uri = uri;
      this.range = range;
    }
  }
  class Diagnostic {
    constructor(range, message, severity) {
      Object.assign(this, { range, message, severity });
    }
  }
  class MarkdownString {
    constructor(value) {
      this.value = value;
    }
  }
  class Hover {
    constructor(contents, range) {
      Object.assign(this, range === undefined ? { contents } : { contents, range });
    }
  }
  class CompletionItem {
    constructor(label, kind) {
      Object.assign(this, kind === undefined ? { label } : { label, kind });
    }
  }
  class DocumentHighlight {
    constructor(range, kind) {
      Object.assign(this, kind === undefined ? { range } : { range, kind });
    }
  }
  class WorkspaceEdit {
    constructor() {
      this.replacements = [];
    }
    replace(uri, range, newText) {
      this.replacements.push({ uri, range, newText });
    }
  }
  class TextEdit {
    static replace(range, newText) {
      return { range, newText };
    }
  }
  const disposable = () => ({ dispose() {} });
  const emitter = () => {
    const listeners = [];
    return {
      on: (listener) => {
        listeners.push(listener);
        return disposable();
      },
      emit: (event) => {
        for (const listener of [...listeners]) listener(event);
      },
    };
  };

  const diagnostics = new Map();
  const output = { lines: [] };
  const providers = {
    hover: [],
    completion: [],
    definition: [],
    documentHighlight: [],
    rename: [],
    formatting: [],
    completionTriggers: [],
  };
  const commands = new Map();
  const events = { open: emitter(), change: emitter(), save: emitter(), close: emitter() };
  const config = { enabled: true, path: "rho-lsp", args: [] };

  const vscode = {
    Position,
    Range,
    Uri,
    Location,
    Diagnostic,
    MarkdownString,
    Hover,
    CompletionItem,
    WorkspaceEdit,
    TextEdit,
    DocumentHighlight,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    DocumentHighlightKind: { Text: 0, Read: 1, Write: 2 },
    CompletionItemKind: Object.fromEntries(
      "Text Method Function Constructor Field Variable Class Interface Module Property Unit Value Enum Keyword Snippet Color File Reference Folder EnumMember Constant Struct Event Operator TypeParameter".split(" ").map((name, index) => [name, index]),
    ),
    window: {
      createOutputChannel: () => ({
        appendLine: (line) => output.lines.push(line),
        append: () => undefined,
        dispose() {},
      }),
    },
    workspace: {
      textDocuments: [],
      workspaceFolders: undefined,
      getConfiguration: () => ({
        get: (key, fallback) => (key in config ? config[key] : fallback),
      }),
      onDidOpenTextDocument: (listener) => events.open.on(listener),
      onDidChangeTextDocument: (listener) => events.change.on(listener),
      onDidSaveTextDocument: (listener) => events.save.on(listener),
      onDidCloseTextDocument: (listener) => events.close.on(listener),
    },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri, list) => diagnostics.set(uri.toString(), list),
        delete: (uri) => diagnostics.delete(uri.toString()),
        clear: () => diagnostics.clear(),
        dispose() {},
      }),
      registerHoverProvider: (_selector, provider) => {
        providers.hover.push(provider);
        return disposable();
      },
      registerCompletionItemProvider: (_selector, provider, ...triggers) => {
        providers.completion.push(provider);
        providers.completionTriggers = triggers;
        return disposable();
      },
      registerDefinitionProvider: (_selector, provider) => {
        providers.definition.push(provider);
        return disposable();
      },
      registerDocumentHighlightProvider: (_selector, provider) => {
        providers.documentHighlight.push(provider);
        return disposable();
      },
      registerRenameProvider: (_selector, provider) => {
        providers.rename.push(provider);
        return disposable();
      },
      registerDocumentFormattingEditProvider: (_selector, provider) => {
        providers.formatting.push(provider);
        return disposable();
      },
    },
    commands: {
      registerCommand: (id, callback) => {
        commands.set(id, callback);
        return disposable();
      },
    },
  };
  return { vscode, diagnostics, output, providers, commands, events, config };
}

/** A text document the way the editor hands them to the extension. */
function document(uri, text, languageId = "rho", version = 1) {
  return { uri: { toString: () => uri, fsPath: uri }, languageId, version, getText: () => text };
}

describe("VS Code extension against the real language server", () => {
  const source = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
  const uri = "file:///workspace/examples/main.rho";
  let fake;
  let extension;
  let context;

  const initialized = () => fake.output.lines.filter((line) => line === "rho-lsp initialized.").length;

  before(() => {
    const server = `${HERE}../lsp/dist/src/server.js`;
    assert.ok(existsSync(server), "the language server is not built: run `pnpm build` first");
    fake = fakeVscode();

    // The compiled extension is CommonJS and asks for "vscode" with require().
    const originalLoad = Module._load;
    Module._load = function patched(request, ...rest) {
      return request === "vscode" ? fake.vscode : originalLoad.call(this, request, ...rest);
    };
    try {
      extension = require("../dist/extension.js");
    } finally {
      Module._load = originalLoad;
    }
    context = { subscriptions: [], extensionPath: HERE };
  });

  after(async () => {
    if (extension !== undefined && context.subscriptions.length > 0) {
      await extension.deactivate();
    }
    assert.ok(fake.output.lines.some((line) => line.startsWith("rho-lsp exited")), "the server should be stopped");
  });

  it("starts the built language server from the checkout and completes the handshake", async () => {
    extension.activate(context);
    await waitFor(() => initialized() === 1, "the initialize handshake");
    assert.equal(fake.providers.hover.length, 1);
    assert.equal(fake.providers.definition.length, 1);
    assert.equal(fake.providers.completion.length, 1);
    assert.equal(fake.providers.documentHighlight.length, 1);
    assert.equal(fake.providers.rename.length, 1);
    assert.equal(fake.providers.formatting.length, 1);
    assert.deepEqual(fake.providers.completionTriggers, [".", ":"]);
    assert.ok(fake.commands.has("rho.restartServer"));
  });

  it("publishes the server's diagnostics for an opened document", async () => {
    fake.events.open.emit(document(uri, source));
    await waitFor(() => fake.diagnostics.has(uri), "published diagnostics");
    const published = fake.diagnostics.get(uri);
    assert.equal(published.length, 1);
    assert.equal(published[0].message, "initializing 'x': expected 'i32', found 'string'");
    assert.equal(published[0].severity, fake.vscode.DiagnosticSeverity.Error);
    assert.deepEqual([published[0].range.start.line, published[0].range.start.character], [1, 15]);
  });

  it("clears the diagnostics once the document is fixed", async () => {
    const fixed = source.replace('"text"', "4");
    fake.events.change.emit({ document: document(uri, fixed, "rho", 2) });
    await waitFor(() => (fake.diagnostics.get(uri) ?? []).length === 0, "cleared diagnostics");
  });

  it("answers hover with the signature under the cursor", async () => {
    const doc = document(uri, source);
    const hover = await fake.providers.hover[0].provideHover(doc, new fake.vscode.Position(0, 4), {});
    const text = JSON.stringify(hover.contents);
    assert.match(text, /fn main\(\) -> i32/);
  });

  it("jumps from a use to the declaration", async () => {
    const doc = document(uri, source);
    const found = await fake.providers.definition[0].provideDefinition(
      doc,
      new fake.vscode.Position(2, 2),
      {},
    );
    const locations = Array.isArray(found) ? found : [found];
    assert.equal(locations.length, 1);
    assert.equal(locations[0].uri.toString(), uri);
    assert.deepEqual(
      [locations[0].range.start.line, locations[0].range.start.character],
      [1, 6],
      "the range should start at `x` in `let x`",
    );
  });

  it("highlights every occurrence of the symbol under the cursor, reads and writes apart", async () => {
    const hlUri = "file:///workspace/examples/highlight.rho";
    const program = "fn main() -> i32 {\n  let mut n = 0;\n  n += 1;\n  n\n}\n";
    fake.events.open.emit(document(hlUri, program));
    await waitFor(() => fake.diagnostics.has(hlUri), "the highlighted document's diagnostics");

    const provider = fake.providers.documentHighlight[0];
    const highlights = await provider.provideDocumentHighlights(
      document(hlUri, program),
      new fake.vscode.Position(2, 2), // the `n` of `n += 1`
      {},
    );
    assert.ok(Array.isArray(highlights));
    assert.equal(highlights.length, 3, "the declaration and both uses");
    assert.equal(highlights[0].kind, fake.vscode.DocumentHighlightKind.Write, "the let binding is a write");
    assert.equal(highlights[1].kind, fake.vscode.DocumentHighlightKind.Write, "the += target is a write");
    assert.equal(highlights[2].kind, fake.vscode.DocumentHighlightKind.Read, "the tail use is a read");
    assert.deepEqual(
      [highlights[1].range.start.line, highlights[1].range.start.character],
      [2, 2],
      "the write occurrence covers `n` in `n += 1`",
    );

    // A keyword is not a symbol: undefined keeps the editor quiet.
    const none = await provider.provideDocumentHighlights(
      document(hlUri, program),
      new fake.vscode.Position(0, 1), // the `fn` keyword
      {},
    );
    assert.equal(none, undefined);
  });

  it("advertises rename preparation, highlights and formatting in the client capabilities", () => {
    const capabilities = extension.clientCapabilities();
    assert.equal(capabilities.textDocument.rename.prepareSupport, true);
    assert.ok("formatting" in capabilities.textDocument, "formatting must be declared");
    assert.ok("references" in capabilities.textDocument, "references must be declared");
    assert.ok("documentHighlight" in capabilities.textDocument, "documentHighlight must be declared");
  });

  it("prepares a rename at a symbol and refuses a non-symbol", async () => {
    const doc = document(uri, source);
    const prepared = await fake.providers.rename[0].prepareRename(
      doc,
      new fake.vscode.Position(2, 2),
      {},
    );
    assert.ok(prepared !== undefined);
    assert.equal(prepared.placeholder, "x");
    assert.deepEqual(
      [prepared.range.start.line, prepared.range.start.character],
      [1, 6],
      "the range is the declaration's name",
    );
    // The string literal is not a symbol; undefined keeps the command inert.
    const refused = await fake.providers.rename[0].prepareRename(
      doc,
      new fake.vscode.Position(1, 15),
      {},
    );
    assert.equal(refused, undefined);
  });

  it("answers a rename with a workspace edit covering every occurrence", async () => {
    const fixed = source.replace('"text"', "4");
    const doc = document(uri, fixed);
    const edit = await fake.providers.rename[0].provideRenameEdits(
      doc,
      new fake.vscode.Position(2, 2),
      "value",
      {},
    );
    assert.ok(edit !== undefined);
    assert.equal(edit.replacements.length, 2, "the declaration and the use");
    let renamed = fixed;
    for (const replacement of [...edit.replacements].reverse()) {
      const { range } = replacement;
      const at = (line, character) => {
        let offset = 0;
        for (let l = 0; l < line; l++) offset = fixed.indexOf("\n", offset) + 1;
        return offset + character;
      };
      const start = at(range.start.line, range.start.character);
      const end = at(range.end.line, range.end.character);
      renamed = renamed.slice(0, start) + replacement.newText + renamed.slice(end);
    }
    assert.match(renamed, /let value: i32 = 4;/);
    assert.match(renamed, /  value\n\}/);

    // An unusable new name surfaces as undefined: the server refused the
    // request, and the provider keeps the editor quiet.
    const refused = await fake.providers.rename[0].provideRenameEdits(
      doc,
      new fake.vscode.Position(2, 2),
      "fn",
      {},
    );
    assert.equal(refused, undefined);
  });

  it("formats with one whole-document replacement and refuses unplaceable comments", async () => {
    const messyUri = "file:///workspace/examples/messy.rho";
    const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
    // The server formats documents it has seen, like any LSP server.
    fake.events.open.emit(document(messyUri, messy));
    await waitFor(() => fake.diagnostics.has(messyUri), "the opened document's diagnostics");
    const edits = await fake.providers.formatting[0].provideDocumentFormattingEdits(
      document(messyUri, messy),
      {},
    );
    assert.ok(Array.isArray(edits));
    assert.equal(edits.length, 1);
    assert.deepEqual(
      [edits[0].range.start.line, edits[0].range.start.character],
      [0, 0],
      "the replacement covers the whole document",
    );
    assert.match(edits[0].newText, /let total = 1;/);
    assert.match(edits[0].newText, /total \+ 0/);

    const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
    fake.events.change.emit({ document: document(messyUri, unplaceable, "rho", 2) });
    await waitFor(
      () => (fake.diagnostics.get(messyUri) ?? []).length === 0,
      "the changed document's diagnostics",
    );
    const refused = await fake.providers.formatting[0].provideDocumentFormattingEdits(
      document(messyUri, unplaceable),
      {},
    );
    assert.equal(refused, undefined, "a comment must never be dropped by a format");
  });

  it("completes keywords, built-in types and the document's own symbols", async () => {
    const items = await fake.providers.completion[0].provideCompletionItems(
      document(uri, source),
      new fake.vscode.Position(2, 0),
      {},
    );
    const labels = items.map((item) => item.label);
    for (const expected of ["fn", "let", "as", "i32", "i64", "Result", "read_line", "main"]) {
      assert.ok(labels.includes(expected), `completion should offer '${expected}'`);
    }
    const keyword = items.find((item) => item.label === "fn");
    assert.equal(keyword.kind, fake.vscode.CompletionItemKind.Keyword);
    const builtin = items.find((item) => item.label === "read_line");
    assert.equal(builtin.kind, fake.vscode.CompletionItemKind.Function);
  });

  it("offers a trait where a type is written as a dyn Trait item carrying its text to insert and to match", async () => {
    const traitUri = "file:///workspace/examples/payable.rho";
    const traitSource = [
      "trait Payable {",
      "  fn total(self) -> i32;",
      "}",
      "struct Order {",
      "  id: i32,",
      "}",
      "impl Payable for Order {",
      "  fn total(self) -> i32 {",
      "    self.id",
      "  }",
      "}",
      "fn charge(p: Pay) -> i32 {",
      "  p.total()",
      "}",
      "",
    ].join("\n");
    fake.events.open.emit(document(traitUri, traitSource));
    await waitFor(() => fake.diagnostics.has(traitUri), "the opened document's diagnostics");

    // The caret right after the half-written parameter type.
    const items = await fake.providers.completion[0].provideCompletionItems(
      document(traitUri, traitSource),
      new fake.vscode.Position(11, 16),
      {},
    );
    const labels = items.map((item) => item.label);
    const item = items.find((entry) => entry.label === "dyn Payable");
    assert.ok(item !== undefined, `the trait should be offered as dyn Payable: ${labels.join(", ")}`);
    assert.equal(item.kind, fake.vscode.CompletionItemKind.Interface);
    assert.equal(item.insertText, "dyn Payable");
    assert.equal(item.filterText, "Payable");

    // Only types belong there: no bare trait name, no function, no keyword but dyn.
    assert.equal(labels.includes("Payable"), false);
    assert.equal(labels.includes("charge"), false);
    assert.deepEqual(labels.filter((label) => ["fn", "let", "dyn"].includes(label)), ["dyn"]);
  });

  it("ignores documents in other languages", async () => {
    fake.events.open.emit(document("file:///workspace/readme.md", "# rho\n", "markdown"));
    await delay(150);
    assert.equal(fake.diagnostics.has("file:///workspace/readme.md"), false);
  });

  it("restarts the server on command", async () => {
    const before = initialized();
    await fake.commands.get("rho.restartServer")();
    await waitFor(() => initialized() === before + 1, "the server to start again");
  });
});
